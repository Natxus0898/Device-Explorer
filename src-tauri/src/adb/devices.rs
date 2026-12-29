use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

use crate::adb::devtools::get_device_ip;
use crate::adb::protocol::{
    connect_adb, host_command, host_connect, host_disconnect, host_mdns_services, host_pair,
    read_hex_prefixed, run_tcpip_service, send_request,
};
use crate::error::{AppError, AppResult};
use crate::models::{DeviceInfo, MdnsServiceInfo, SavedWirelessEndpoint, WirelessStatusEvent};
use crate::storage::{load_wireless_endpoints, save_wireless_endpoints};

const MAX_RECONNECT_ATTEMPTS: u32 = 12;

static MANUAL_RECONNECT_RESETS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn manual_reconnect_resets() -> &'static Mutex<HashSet<String>> {
    MANUAL_RECONNECT_RESETS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn current_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn reconnect_backoff_delay(attempt: u32) -> Duration {
    match attempt {
        0 | 1 => Duration::from_secs(1),
        2 => Duration::from_secs(2),
        3 => Duration::from_secs(4),
        4 => Duration::from_secs(8),
        5 => Duration::from_secs(15),
        _ => Duration::from_secs(30),
    }
}

/// Parse `host:devices-l` / `host:track-devices-l` output into `Vec<DeviceInfo>`.
pub fn parse_devices_l(raw: &str) -> Vec<DeviceInfo> {
    let mut devices = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(serial) = parts.next() else { continue };
        let Some(state) = parts.next() else { continue };

        let mut model = String::new();
        let mut product = String::new();
        let mut device = String::new();
        let mut transport_id = String::new();

        for token in parts {
            if let Some((k, v)) = token.split_once(':') {
                match k {
                    "model" => model = v.replace('_', " "),
                    "product" => product = v.to_string(),
                    "device" => device = v.to_string(),
                    "transport_id" => transport_id = v.to_string(),
                    _ => {}
                }
            }
        }

        let is_wifi = serial.contains(':') || serial.contains("._adb");
        let physical_serial = if is_wifi {
            serial.split(':').next().unwrap_or(serial).to_string()
        } else {
            serial.to_string()
        };

        if model.is_empty() {
            model = if !device.is_empty() {
                device.clone()
            } else {
                serial.to_string()
            };
        }

        devices.push(DeviceInfo {
            serial: serial.to_string(),
            state: state.to_string(),
            model,
            product,
            device,
            transport_id,
            is_wifi,
            physical_serial,
        });
    }
    devices
}

/// Parse `host:mdns:services` output lines (`<name>\t<service_type>\t<ip:port>`).
pub fn parse_mdns_services(raw: &str) -> Vec<MdnsServiceInfo> {
    let mut services = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("List of") {
            continue;
        }
        let cols: Vec<&str> = if trimmed.contains('\t') {
            trimmed
                .split('\t')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect()
        } else {
            trimmed.split_whitespace().collect()
        };
        let (Some(&name), Some(&service_type), Some(&addr)) = (cols.first(), cols.get(1), cols.get(2)) else {
            continue;
        };
        services.push(MdnsServiceInfo {
            name: name.to_string(),
            service_type: service_type.to_string(),
            addr: addr.to_string(),
        });
    }
    services
}

pub async fn list_devices() -> AppResult<Vec<DeviceInfo>> {
    let raw = host_command("host:devices-l").await?;
    Ok(parse_devices_l(&raw))
}

pub async fn list_mdns_services() -> AppResult<Vec<MdnsServiceInfo>> {
    let raw = host_mdns_services().await?;
    Ok(parse_mdns_services(&raw))
}

pub async fn wireless_adb_pair(addr: &str, code: &str) -> AppResult<String> {
    let secret_code = crate::security::SecretString::from_str(code);
    host_pair(addr, secret_code.as_str()).await
}

/// Disconnect any stale offline transport for `addr`, then perform a fresh `host:connect`.
pub async fn reconnect_wireless_endpoint(addr: &str) -> AppResult<String> {
    let trimmed = addr.trim();
    if trimmed.is_empty() {
        return Err(AppError::Adb("Wireless endpoint address cannot be empty".into()));
    }
    {
        let mut resets = manual_reconnect_resets().lock().await;
        resets.insert(trimmed.to_string());
    }
    let _ = host_disconnect(trimmed).await;
    let resp = host_connect(trimmed).await?;
    update_endpoint_last_seen(trimmed);
    Ok(resp)
}

/// Promote a USB-connected device to wireless ADB over TCP/IP, connect to it,
/// and persist it in `wireless_endpoints.json` with `auto_reconnect: true`.
pub async fn promote_usb_to_wifi(serial: &str, port: u16) -> AppResult<String> {
    let p = if port == 0 { 5555 } else { port };
    let ip = get_device_ip(serial).await?;
    let ip_trimmed = ip.trim();
    if ip_trimmed.is_empty() {
        return Err(AppError::Adb(
            "Could not determine device Wi-Fi IP address (is Wi-Fi enabled and connected?)".into(),
        ));
    }

    let label = list_devices()
        .await
        .ok()
        .and_then(|devs| devs.into_iter().find(|d| d.serial == serial).map(|d| d.model))
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| serial.to_string());

    run_tcpip_service(serial, p).await?;
    tokio::time::sleep(Duration::from_millis(900)).await;

    let addr = format!("{}:{}", ip_trimmed, p);
    let _ = host_disconnect(&addr).await;
    host_connect(&addr).await?;

    let mut endpoints = load_wireless_endpoints().unwrap_or_default();
    let now = current_epoch_secs();
    if let Some(existing) = endpoints.iter_mut().find(|ep| ep.addr == addr) {
        existing.label = label;
        existing.physical_serial = serial.to_string();
        existing.auto_reconnect = true;
        existing.last_seen_epoch = now;
        existing.mode = "tcpip".to_string();
    } else {
        endpoints.push(SavedWirelessEndpoint {
            addr: addr.clone(),
            label,
            physical_serial: serial.to_string(),
            auto_reconnect: true,
            last_seen_epoch: now,
            mode: "tcpip".to_string(),
        });
    }
    save_wireless_endpoints(&endpoints)?;

    Ok(addr)
}

fn update_endpoint_last_seen(addr: &str) {
    if let Ok(mut endpoints) = load_wireless_endpoints() {
        let now = current_epoch_secs();
        let mut changed = false;
        for ep in &mut endpoints {
            if ep.addr == addr && (now - ep.last_seen_epoch).abs() >= 30 {
                ep.last_seen_epoch = now;
                changed = true;
            }
        }
        if changed {
            let _ = save_wireless_endpoints(&endpoints);
        }
    }
}

struct EndpointBackoff {
    attempts: u32,
    next_retry_at: Instant,
    exhausted: bool,
}

fn emit_wireless_status(
    app: &AppHandle,
    last_states: &mut HashMap<String, String>,
    addr: &str,
    state: &str,
    attempt: u32,
    message: String,
) {
    let should_emit = match last_states.get(addr) {
        Some(prev) => prev != state || state == "reconnecting",
        None => true,
    };
    if should_emit {
        last_states.insert(addr.to_string(), state.to_string());
        let _ = app.emit(
            "wireless-status",
            WirelessStatusEvent {
                addr: addr.to_string(),
                state: state.to_string(),
                attempt,
                message,
            },
        );
    }
}

/// Spawn a background Tokio task that listens on `host:track-devices-l`,
/// emits `devices-changed` whenever the device list updates, and runs a companion
/// Wireless Reconnect Watchdog task.
pub fn spawn_device_tracker(app: AppHandle) {
    let snapshot: Arc<Mutex<Vec<DeviceInfo>>> = Arc::new(Mutex::new(Vec::new()));

    let tracker_app = app.clone();
    let tracker_snapshot = Arc::clone(&snapshot);
    tauri::async_runtime::spawn(async move {
        let mut last_emitted: Option<Vec<DeviceInfo>> = None;

        loop {
            match connect_adb().await {
                Ok(mut stream) => {
                    if let Err(e) = send_request(&mut stream, "host:track-devices-l").await {
                        tracing::warn!("Failed to start track-devices-l: {}", e);
                        emit_empty_if_needed(&tracker_app, &tracker_snapshot, &mut last_emitted)
                            .await;
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        continue;
                    }

                    loop {
                        match read_hex_prefixed(&mut stream).await {
                            Ok(payload) => {
                                let devices = parse_devices_l(&payload);
                                {
                                    let mut guard = tracker_snapshot.lock().await;
                                    *guard = devices.clone();
                                }
                                if last_emitted.as_ref() != Some(&devices) {
                                    last_emitted = Some(devices.clone());
                                    let _ = tracker_app.emit("devices-changed", devices);
                                }
                            }
                            Err(e) => {
                                tracing::debug!("track-devices-l stream ended: {}", e);
                                emit_empty_if_needed(
                                    &tracker_app,
                                    &tracker_snapshot,
                                    &mut last_emitted,
                                )
                                .await;
                                break;
                            }
                        }
                    }
                }
                Err(e) => {
                    tracing::debug!("ADB server not reachable for device tracker: {}", e);
                    emit_empty_if_needed(&tracker_app, &tracker_snapshot, &mut last_emitted).await;
                }
            }

            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });

    spawn_wireless_watchdog(app, snapshot);
}

async fn emit_empty_if_needed(
    app: &AppHandle,
    snapshot: &Arc<Mutex<Vec<DeviceInfo>>>,
    last_emitted: &mut Option<Vec<DeviceInfo>>,
) {
    {
        let mut guard = snapshot.lock().await;
        guard.clear();
    }
    if last_emitted.as_ref().map(|v| !v.is_empty()).unwrap_or(false) {
        *last_emitted = Some(Vec::new());
        let _ = app.emit("devices-changed", Vec::<DeviceInfo>::new());
    }
}

fn spawn_wireless_watchdog(app: AppHandle, snapshot: Arc<Mutex<Vec<DeviceInfo>>>) {
    tauri::async_runtime::spawn(async move {
        let mut backoffs: HashMap<String, EndpointBackoff> = HashMap::new();
        let mut last_states: HashMap<String, String> = HashMap::new();

        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;

            // Apply any manual reconnect backoff resets.
            {
                let mut resets = manual_reconnect_resets().lock().await;
                for addr in resets.drain() {
                    backoffs.remove(&addr);
                }
            }

            let devices = {
                let guard = snapshot.lock().await;
                guard.clone()
            };

            let online_usb_serials: HashSet<String> = devices
                .iter()
                .filter(|d| !d.is_wifi && d.state == "device")
                .flat_map(|d| [d.serial.clone(), d.physical_serial.clone()])
                .collect();

            let mut online_wifi: HashSet<String> = HashSet::new();
            let mut offline_wifi: Vec<String> = Vec::new();

            for dev in &devices {
                if !dev.is_wifi {
                    continue;
                }
                if dev.state == "device" {
                    online_wifi.insert(dev.serial.clone());
                    let was_tracking = backoffs.remove(&dev.serial).is_some();
                    let prev_not_connected = last_states
                        .get(&dev.serial)
                        .map(|s| s != "connected")
                        .unwrap_or(false);
                    if was_tracking || prev_not_connected {
                        emit_wireless_status(
                            &app,
                            &mut last_states,
                            &dev.serial,
                            "connected",
                            0,
                            "Wireless device online".to_string(),
                        );
                    } else {
                        last_states
                            .entry(dev.serial.clone())
                            .or_insert_with(|| "connected".to_string());
                    }
                    update_endpoint_last_seen(&dev.serial);
                } else if dev.state == "offline" {
                    offline_wifi.push(dev.serial.clone());
                    if !matches!(
                        last_states.get(&dev.serial).map(String::as_str),
                        Some("offline" | "reconnecting" | "failed")
                    ) {
                        emit_wireless_status(
                            &app,
                            &mut last_states,
                            &dev.serial,
                            "offline",
                            0,
                            "Wireless device went offline".to_string(),
                        );
                    }
                }
            }

            // Build candidate reconnect list: (a) offline Wi-Fi devices, (b) saved auto_reconnect endpoints.
            let mut candidates: Vec<String> = offline_wifi;
            let mut seen_candidates: HashSet<String> = candidates.iter().cloned().collect();

            if let Ok(saved) = load_wireless_endpoints() {
                for ep in saved {
                    if !ep.auto_reconnect || ep.addr.trim().is_empty() {
                        continue;
                    }
                    if online_wifi.contains(&ep.addr) || seen_candidates.contains(&ep.addr) {
                        continue;
                    }
                    if !ep.physical_serial.is_empty()
                        && online_usb_serials.contains(&ep.physical_serial)
                    {
                        // Device is already online over USB; skip wireless reconnect.
                        continue;
                    }
                    seen_candidates.insert(ep.addr.clone());
                    candidates.push(ep.addr);
                }
            }

            let now = Instant::now();
            for addr in candidates {
                let entry = backoffs.entry(addr.clone()).or_insert(EndpointBackoff {
                    attempts: 0,
                    next_retry_at: now,
                    exhausted: false,
                });

                if entry.exhausted || now < entry.next_retry_at {
                    continue;
                }

                entry.attempts += 1;
                let attempt = entry.attempts;

                emit_wireless_status(
                    &app,
                    &mut last_states,
                    &addr,
                    "reconnecting",
                    attempt,
                    format!("Reconnecting ({}/{})...", attempt, MAX_RECONNECT_ATTEMPTS),
                );

                let _ = host_disconnect(&addr).await;
                match host_connect(&addr).await {
                    Ok(msg) => {
                        backoffs.remove(&addr);
                        emit_wireless_status(
                            &app,
                            &mut last_states,
                            &addr,
                            "connected",
                            0,
                            msg,
                        );
                        update_endpoint_last_seen(&addr);
                    }
                    Err(e) => {
                        if attempt >= MAX_RECONNECT_ATTEMPTS {
                            if let Some(st) = backoffs.get_mut(&addr) {
                                st.exhausted = true;
                            }
                            emit_wireless_status(
                                &app,
                                &mut last_states,
                                &addr,
                                "failed",
                                attempt,
                                format!(
                                    "Auto-reconnect failed after {} attempts: {}",
                                    MAX_RECONNECT_ATTEMPTS, e
                                ),
                            );
                        } else if let Some(st) = backoffs.get_mut(&addr) {
                            st.next_retry_at = Instant::now() + reconnect_backoff_delay(attempt);
                        }
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_devices_l() {
        let raw = "\
R5CX123456A            device product:e3qxxx model:SM_S928B device:e3q transport_id:1
192.168.1.42:5555      device product:panther model:Pixel_7 device:panther transport_id:2
emulator-5554          offline transport_id:3
";
        let devs = parse_devices_l(raw);
        assert_eq!(devs.len(), 3);

        assert_eq!(devs[0].serial, "R5CX123456A");
        assert_eq!(devs[0].state, "device");
        assert_eq!(devs[0].model, "SM S928B");
        assert_eq!(devs[0].transport_id, "1");
        assert!(!devs[0].is_wifi);

        let d1 = devs.get(1).unwrap();
        assert_eq!(d1.serial, "192.168.1.42:5555");
        assert_eq!(d1.model, "Pixel 7");
        assert!(d1.is_wifi);
        assert_eq!(d1.physical_serial, "192.168.1.42");

        let d2 = devs.get(2).unwrap();
        assert_eq!(d2.state, "offline");
        assert_eq!(d2.model, "emulator-5554");
    }

    #[test]
    fn test_parse_mdns_services() {
        let raw = "\
List of discovered mdns services
adb-R5CX123456A-a1b2c3\t_adb-tls-connect._tcp\t192.168.1.50:41235
adb-R5CX123456A-a1b2c3\t_adb-tls-pairing._tcp\t192.168.1.50:37891
malformed-line
";
        let services = parse_mdns_services(raw);
        assert_eq!(services.len(), 2);
        assert_eq!(services[0].name, "adb-R5CX123456A-a1b2c3");
        assert_eq!(services[0].service_type, "_adb-tls-connect._tcp");
        assert_eq!(services[0].addr, "192.168.1.50:41235");
        let s1 = services.get(1).unwrap();
        assert_eq!(s1.service_type, "_adb-tls-pairing._tcp");
        assert_eq!(s1.addr, "192.168.1.50:37891");
    }
}
