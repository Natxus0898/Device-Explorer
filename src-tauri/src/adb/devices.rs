use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::adb::protocol::{connect_adb, host_command, read_hex_prefixed, send_request};
use crate::error::AppResult;
use crate::models::DeviceInfo;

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

pub async fn list_devices() -> AppResult<Vec<DeviceInfo>> {
    let raw = host_command("host:devices-l").await?;
    Ok(parse_devices_l(&raw))
}

/// Spawn a background Tokio task that listens on `host:track-devices-l`
/// and emits `devices-changed` whenever the device list updates.
pub fn spawn_device_tracker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last_emitted: Option<Vec<DeviceInfo>> = None;

        loop {
            match connect_adb().await {
                Ok(mut stream) => {
                    if let Err(e) = send_request(&mut stream, "host:track-devices-l").await {
                        tracing::warn!("Failed to start track-devices-l: {}", e);
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        continue;
                    }

                    loop {
                        match read_hex_prefixed(&mut stream).await {
                            Ok(payload) => {
                                let devices = parse_devices_l(&payload);
                                if last_emitted.as_ref() != Some(&devices) {
                                    last_emitted = Some(devices.clone());
                                    let _ = app.emit("devices-changed", devices);
                                }
                            }
                            Err(e) => {
                                tracing::debug!("track-devices-l stream ended: {}", e);
                                break;
                            }
                        }
                    }
                }
                Err(e) => {
                    tracing::debug!("ADB server not reachable for device tracker: {}", e);
                }
            }

            tokio::time::sleep(Duration::from_secs(2)).await;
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
}
