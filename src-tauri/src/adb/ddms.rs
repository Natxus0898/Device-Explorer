use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};

use base64::Engine as _;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::task::JoinSet;

use crate::adb::mirror::parse_display_info;
use crate::adb::protocol::{open_transport, read_hex_prefixed, run_exec_bytes, send_request};
use crate::adb::shell::run_shell;
use crate::error::{AppError, AppResult};
use crate::models::{
    ActiveAppWindow, DdmsProcessInfo, LayoutBounds, LayoutCaptureResponse, LayoutNode,
    ProfileMetrics, ViewPropertyItem,
};

const JDWP_HANDSHAKE: &[u8; 14] = b"JDWP-Handshake";
const JDWP_HEADER_LEN: usize = 11;
const DDM_CHUNK_HEADER_LEN: usize = 8;
const JDWP_FLAG_REPLY: u8 = 0x80;
const JDWP_DDM_CMD_SET: u8 = 199; // 0xC7
const JDWP_DDM_CMD: u8 = 1;

const CHUNK_HELO: &[u8; 4] = b"HELO";
const CHUNK_FEAT: &[u8; 4] = b"FEAT";
const CHUNK_HPGC: &[u8; 4] = b"HPGC";
const CHUNK_VULW: &[u8; 4] = b"VULW";
const CHUNK_VURT: &[u8; 4] = b"VURT";
const CHUNK_VUOP: &[u8; 4] = b"VUOP";
const CHUNK_FAIL: &[u8; 4] = b"FAIL";

const VURT_DUMP_HIERARCHY: i32 = 1;
const VUOP_CAPTURE_VIEW: i32 = 1;
const VUOP_DUMP_DISPLAYLIST: i32 = 2;
const VUOP_PROFILE_VIEW: i32 = 3;
const VUOP_INVOKE_VIEW_METHOD: i32 = 4;

const MAX_CONCURRENT_JDWP_PROBES: usize = 24;
const MAX_DDMS_PROCESS_PROBES: usize = 32;

// --- ADB JDWP Transport ---

/// Fetch active debuggable JDWP PIDs via `track-jdwp` (reads a single snapshot with 1.5s timeout).
pub async fn list_jdwp_pids(serial: &str) -> AppResult<Vec<u32>> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, "track-jdwp").await?;

    let payload = tokio::time::timeout(Duration::from_millis(1500), read_hex_prefixed(&mut stream))
        .await
        .map_err(|_| AppError::Adb("Timed out waiting for track-jdwp PID list".to_string()))??;

    let pids = payload
        .lines()
        .filter_map(|line| line.trim().parse::<u32>().ok())
        .collect();
    Ok(pids)
}

/// Open a JDWP TCP stream to a specific PID and perform the 14-byte `JDWP-Handshake`.
pub async fn open_jdwp_stream(serial: &str, pid: u32) -> AppResult<TcpStream> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, &format!("jdwp:{}", pid)).await?;

    stream.write_all(JDWP_HANDSHAKE).await?;

    let mut reply = [0u8; 14];
    stream.read_exact(&mut reply).await?;
    if &reply != JDWP_HANDSHAKE {
        return Err(AppError::Adb(format!(
            "Invalid JDWP handshake reply for pid {}: {:?}",
            pid,
            String::from_utf8_lossy(&reply)
        )));
    }

    Ok(stream)
}

// --- JDWP + DDM Packet Framing (BIG_ENDIAN) ---

/// Encode a JDWP + DDM chunk request packet in BIG_ENDIAN format.
pub fn encode_ddm_packet(req_id: u32, chunk_type: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let total_len = (JDWP_HEADER_LEN + DDM_CHUNK_HEADER_LEN + data.len()) as u32;
    let mut buf = Vec::with_capacity(total_len as usize);

    // JDWP 11-byte request header
    buf.extend_from_slice(&total_len.to_be_bytes());
    buf.extend_from_slice(&req_id.to_be_bytes());
    buf.push(0x00); // flags = request
    buf.push(JDWP_DDM_CMD_SET); // 199 (0xC7)
    buf.push(JDWP_DDM_CMD); // 1

    // DDM 8-byte chunk header
    buf.extend_from_slice(chunk_type);
    buf.extend_from_slice(&(data.len() as u32).to_be_bytes());

    // Chunk payload
    buf.extend_from_slice(data);
    buf
}

/// Write a length-prefixed UTF-16BE string (`u32 char_count` + UTF-16BE code units).
pub fn put_utf16be_str(buf: &mut Vec<u8>, s: &str) {
    let units: Vec<u16> = s.encode_utf16().collect();
    buf.extend_from_slice(&(units.len() as u32).to_be_bytes());
    for unit in units {
        buf.extend_from_slice(&unit.to_be_bytes());
    }
}

/// Read a length-prefixed UTF-16BE string (`u32 char_count` + `char_count * 2` bytes).
pub fn read_utf16be_str(data: &[u8], cursor: &mut usize) -> AppResult<String> {
    let char_count = read_u32_be(data, cursor)? as usize;
    read_utf16be_chars(data, cursor, char_count)
}

fn read_utf16be_chars(data: &[u8], cursor: &mut usize, char_count: usize) -> AppResult<String> {
    let byte_len = char_count
        .checked_mul(2)
        .ok_or_else(|| AppError::Adb("UTF-16BE string length overflow".to_string()))?;
    if *cursor + byte_len > data.len() {
        return Err(AppError::Adb(format!(
            "Unexpected EOF reading UTF-16BE string (need {} bytes, have {})",
            byte_len,
            data.len().saturating_sub(*cursor)
        )));
    }
    let mut units = Vec::with_capacity(char_count);
    for pair in data[*cursor..*cursor + byte_len].chunks_exact(2) {
        let lo = *pair.get(1).unwrap_or(&0);
        units.push(u16::from_be_bytes([pair[0], lo]));
    }
    *cursor += byte_len;
    Ok(String::from_utf16_lossy(&units))
}

fn read_u32_be(data: &[u8], cursor: &mut usize) -> AppResult<u32> {
    if *cursor + 4 > data.len() {
        return Err(AppError::Adb("Unexpected EOF reading u32".to_string()));
    }
    let v = u32::from_be_bytes([
        data[*cursor],
        data[*cursor + 1],
        data[*cursor + 2],
        data[*cursor + 3],
    ]);
    *cursor += 4;
    Ok(v)
}

fn read_i32_be(data: &[u8], cursor: &mut usize) -> AppResult<i32> {
    Ok(read_u32_be(data, cursor)? as i32)
}

struct JdwpClient {
    stream: TcpStream,
    next_id: u32,
}

impl JdwpClient {
    async fn connect(serial: &str, pid: u32) -> AppResult<Self> {
        let stream = open_jdwp_stream(serial, pid).await?;
        Ok(Self {
            stream,
            next_id: 0x4000_0001,
        })
    }

    async fn send_chunk(
        &mut self,
        chunk_type: &[u8; 4],
        data: &[u8],
        timeout: Duration,
    ) -> AppResult<([u8; 4], Vec<u8>)> {
        let req_id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        let packet = encode_ddm_packet(req_id, chunk_type, data);

        tokio::time::timeout(timeout, async {
            self.stream.write_all(&packet).await?;

            loop {
                let mut hdr = [0u8; JDWP_HEADER_LEN];
                self.stream.read_exact(&mut hdr).await?;

                let pkt_len = u32::from_be_bytes(hdr[0..4].try_into().unwrap()) as usize;
                let reply_id = u32::from_be_bytes(hdr[4..8].try_into().unwrap());
                let flags = hdr[8];
                let error_code = u16::from_be_bytes([hdr[9], hdr[10]]);

                if pkt_len < JDWP_HEADER_LEN {
                    return Err(AppError::Adb(format!(
                        "Malformed JDWP packet length: {}",
                        pkt_len
                    )));
                }

                let body_len = pkt_len - JDWP_HEADER_LEN;
                let mut body = vec![0u8; body_len];
                if body_len > 0 {
                    self.stream.read_exact(&mut body).await?;
                }

                // Skip unsolicited JDWP event/command packets (e.g. APNM, WAIT)
                if flags != JDWP_FLAG_REPLY || reply_id != req_id {
                    continue;
                }

                if error_code != 0 {
                    return Err(AppError::Adb(format!(
                        "JDWP reply error {} for chunk {}",
                        error_code,
                        String::from_utf8_lossy(chunk_type)
                    )));
                }

                if body.is_empty() {
                    return Ok((*b"\0\0\0\0", Vec::new()));
                }

                if body.len() < DDM_CHUNK_HEADER_LEN {
                    return Err(AppError::Adb(format!(
                        "Truncated DDM chunk header ({} bytes)",
                        body.len()
                    )));
                }

                let mut rtype = [0u8; 4];
                rtype.copy_from_slice(&body[0..4]);
                let rlen = u32::from_be_bytes(body[4..8].try_into().unwrap()) as usize;
                let payload_end = (DDM_CHUNK_HEADER_LEN + rlen).min(body.len());
                let payload = body[DDM_CHUNK_HEADER_LEN..payload_end].to_vec();

                if &rtype == CHUNK_FAIL {
                    let mut cursor = 0usize;
                    let err_code = read_i32_be(&payload, &mut cursor).unwrap_or(-1);
                    let err_msg = read_utf16be_str(&payload, &mut cursor)
                        .unwrap_or_else(|_| "Unknown DDMS failure".to_string());
                    return Err(AppError::Adb(format!(
                        "DDMS FAIL (code {}): {}",
                        err_code, err_msg
                    )));
                }

                return Ok((rtype, payload));
            }
        })
        .await
        .map_err(|_| {
            AppError::Adb(format!(
                "Timed out waiting for DDMS {} reply",
                String::from_utf8_lossy(chunk_type)
            ))
        })?
    }

    async fn helo(&mut self, timeout: Duration) -> AppResult<String> {
        let (_rtype, payload) = self
            .send_chunk(CHUNK_HELO, &1i32.to_be_bytes(), timeout)
            .await?;

        let mut cursor = 0usize;
        let _server_ver = read_i32_be(&payload, &mut cursor)?;
        let _pid = read_i32_be(&payload, &mut cursor)?;
        let vm_ident_len = read_u32_be(&payload, &mut cursor)? as usize;
        let app_name_len = read_u32_be(&payload, &mut cursor)? as usize;
        let _vm_ident = read_utf16be_chars(&payload, &mut cursor, vm_ident_len)?;
        let app_name = read_utf16be_chars(&payload, &mut cursor, app_name_len)?;
        Ok(app_name)
    }

    async fn feat(&mut self, timeout: Duration) -> AppResult<Vec<String>> {
        let (_rtype, payload) = self.send_chunk(CHUNK_FEAT, &[], timeout).await?;

        let mut cursor = 0usize;
        let count = read_u32_be(&payload, &mut cursor)? as usize;
        let mut features = Vec::with_capacity(count);
        for _ in 0..count {
            features.push(read_utf16be_str(&payload, &mut cursor)?);
        }
        Ok(features)
    }

    async fn vulw(&mut self, timeout: Duration) -> AppResult<Vec<String>> {
        let (_rtype, payload) = self
            .send_chunk(CHUNK_VULW, &1i32.to_be_bytes(), timeout)
            .await?;

        let mut cursor = 0usize;
        let count = read_u32_be(&payload, &mut cursor)? as usize;
        let mut roots = Vec::with_capacity(count);
        for _ in 0..count {
            roots.push(read_utf16be_str(&payload, &mut cursor)?);
        }
        Ok(roots)
    }
}

// --- High-level DDMS ViewDebug Operations ---

fn extract_activity_from_view_root(view_root: &str) -> String {
    let mut iter = view_root.split('/');
    let first = iter.next().unwrap_or("");
    if let Some(act) = iter.next() {
        if !act.is_empty() {
            if act.starts_with('.') && !first.is_empty() {
                return format!("{}{}", first, act);
            }
            return act.to_string();
        }
    }
    view_root.to_string()
}

async fn probe_jdwp_pid(serial: String, pid: u32) -> AppResult<Vec<ActiveAppWindow>> {
    let step_timeout = Duration::from_millis(900);
    let mut client = JdwpClient::connect(&serial, pid).await?;
    let app_name = client.helo(step_timeout).await.unwrap_or_default();
    let features = client.feat(step_timeout).await?;
    if !features.iter().any(|f| f == "view-hierarchy") {
        return Ok(Vec::new());
    }
    let view_roots = client.vulw(step_timeout).await?;
    let pkg = if app_name.is_empty() {
        format!("pid:{}", pid)
    } else {
        app_name
    };

    let mut windows = Vec::with_capacity(view_roots.len());
    for vr in view_roots {
        if vr.trim().is_empty() {
            continue;
        }
        let activity_name = extract_activity_from_view_root(&vr);
        windows.push(ActiveAppWindow {
            package_name: pkg.clone(),
            activity_name,
            pid: pid.to_string(),
            is_top: false,
            jdwp_view_root: Some(vr),
        });
    }
    Ok(windows)
}

/// Discover debuggable Android windows over JDWP (`track-jdwp` + concurrent `HELO`/`FEAT`/`VULW`).
pub async fn list_jdwp_windows(serial: &str) -> AppResult<Vec<ActiveAppWindow>> {
    let pids = list_jdwp_pids(serial).await?;
    if pids.is_empty() {
        return Ok(Vec::new());
    }

    // Probe up to 24 most recent PIDs concurrently with a 1200ms per-PID timeout.
    let mut set = JoinSet::new();
    for pid in pids.into_iter().rev().take(MAX_CONCURRENT_JDWP_PROBES) {
        let serial_owned = serial.to_string();
        set.spawn(async move {
            tokio::time::timeout(
                Duration::from_millis(1200),
                probe_jdwp_pid(serial_owned, pid),
            )
            .await
        });
    }

    let mut windows = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(Ok(Ok(mut pid_wins))) = res {
            windows.append(&mut pid_wins);
        }
    }

    Ok(windows)
}

struct JdwpProbeDetails {
    #[allow(dead_code)]
    pid: u32,
    app_name: String,
    features: Vec<String>,
    windows: Vec<String>,
}

async fn probe_jdwp_process(serial: String, pid: u32) -> AppResult<JdwpProbeDetails> {
    let step_timeout = Duration::from_millis(900);
    let mut client = JdwpClient::connect(&serial, pid).await?;
    let app_name = client.helo(step_timeout).await.unwrap_or_default();
    let features = client.feat(step_timeout).await.unwrap_or_default();
    let windows = if features.iter().any(|f| f == "view-hierarchy") {
        client
            .vulw(step_timeout)
            .await
            .unwrap_or_default()
            .into_iter()
            .filter(|w| !w.trim().is_empty())
            .collect()
    } else {
        Vec::new()
    };
    Ok(JdwpProbeDetails {
        pid,
        app_name,
        features,
        windows,
    })
}

fn parse_ps_processes(raw: &str) -> (HashMap<u32, (String, u64, String)>, HashMap<String, (u32, String, u64)>) {
    let mut by_pid: HashMap<u32, (String, u64, String)> = HashMap::new();
    let mut by_name: HashMap<String, (u32, String, u64)> = HashMap::new();

    for line in raw.replace('\r', "").lines() {
        let mut parts = line.split_whitespace();
        let Some(pid_str) = parts.next() else {
            continue;
        };
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        let Some(user) = parts.next() else {
            continue;
        };
        let Some(rss_str) = parts.next() else {
            continue;
        };
        let rss_kb = rss_str.parse::<u64>().unwrap_or(0);
        let name_parts: Vec<&str> = parts.collect();
        let name = name_parts.join(" ");
        if name.is_empty() {
            continue;
        }
        by_pid.insert(pid, (user.to_string(), rss_kb, name.clone()));
        by_name
            .entry(name)
            .or_insert_with(|| (pid, user.to_string(), rss_kb));
    }

    (by_pid, by_name)
}

fn parse_window_manager_packages(raw: &str) -> Vec<(String, Vec<String>)> {
    let mut pkg_order: Vec<String> = Vec::new();
    let mut pkg_windows: HashMap<String, Vec<String>> = HashMap::new();

    for line in raw.replace('\r', "").lines() {
        let Some(win_start) = line.find("Window{") else {
            continue;
        };
        let after = &line[win_start + "Window{".len()..];
        let inner = after.split('}').next().unwrap_or(after);
        for tok in inner.split_whitespace() {
            let cleaned = tok.trim_end_matches(|c: char| matches!(c, ':' | ','));
            if let Some((pkg, act)) = cleaned.split_once('/') {
                if pkg.contains('.')
                    && !act.is_empty()
                    && !pkg.contains('=')
                    && !pkg.contains(':')
                    && pkg
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
                {
                    let full_act = if act.starts_with('.') {
                        format!("{}{}", pkg, act)
                    } else {
                        act.to_string()
                    };
                    let label = format!("{}/{}", pkg, full_act);
                    let entry = pkg_windows.entry(pkg.to_string()).or_insert_with(|| {
                        pkg_order.push(pkg.to_string());
                        Vec::new()
                    });
                    if !entry.contains(&label) {
                        entry.push(label);
                    }
                    break;
                }
            }
        }
    }

    pkg_order
        .into_iter()
        .filter_map(|pkg| pkg_windows.remove(&pkg).map(|wins| (pkg, wins)))
        .collect()
}

/// Authentic `monitor.bat` DDMS Process & Window Explorer backend.
/// Combines live JDWP `HELO`/`FEAT`/`VULW` probes with `ps` metrics and `dumpsys window windows`.
pub async fn list_ddms_processes(serial: &str) -> AppResult<Vec<DdmsProcessInfo>> {
    let (jdwp_res, ps_res, win_res) = tokio::join!(
        list_jdwp_pids(serial),
        run_shell(
            serial,
            "ps -A -o PID,USER,RSS,NAME 2>/dev/null || ps -o PID,USER,RSS,NAME 2>/dev/null",
            false,
        ),
        run_shell(
            serial,
            "dumpsys window windows 2>/dev/null | grep -E 'Window #' | head -n 60",
            false,
        ),
    );

    let jdwp_pids = jdwp_res.unwrap_or_default();
    let ps_raw = ps_res.unwrap_or_default();
    let win_raw = win_res.unwrap_or_default();

    let (ps_by_pid, ps_by_name) = parse_ps_processes(&ps_raw);
    let gui_packages = parse_window_manager_packages(&win_raw);

    let probed_pids: Vec<u32> = jdwp_pids
        .into_iter()
        .rev()
        .take(MAX_DDMS_PROCESS_PROBES)
        .collect();

    let mut set = JoinSet::new();
    for &pid in &probed_pids {
        let serial_owned = serial.to_string();
        set.spawn(async move {
            let res = tokio::time::timeout(
                Duration::from_millis(1200),
                probe_jdwp_process(serial_owned, pid),
            )
            .await;
            (pid, res)
        });
    }

    let mut probed_map: HashMap<u32, JdwpProbeDetails> = HashMap::new();
    while let Some(joined) = set.join_next().await {
        if let Ok((pid, Ok(Ok(details)))) = joined {
            probed_map.insert(pid, details);
        }
    }

    let mut processes: Vec<DdmsProcessInfo> = Vec::new();
    let mut seen_pids: HashSet<u32> = HashSet::new();
    let mut seen_pkgs: HashSet<String> = HashSet::new();

    for pid in probed_pids {
        let (user, rss_kb, ps_name) = ps_by_pid
            .get(&pid)
            .cloned()
            .unwrap_or_else(|| (String::new(), 0, String::new()));

        let (package_name, features, windows) = if let Some(details) = probed_map.remove(&pid) {
            let pkg = if !details.app_name.is_empty() {
                details.app_name
            } else if !ps_name.is_empty() {
                ps_name
            } else {
                format!("pid:{}", pid)
            };
            (pkg, details.features, details.windows)
        } else {
            let pkg = if !ps_name.is_empty() {
                ps_name
            } else {
                format!("pid:{}", pid)
            };
            (pkg, Vec::new(), Vec::new())
        };

        seen_pids.insert(pid);
        seen_pkgs.insert(package_name.clone());
        processes.push(DdmsProcessInfo {
            pid,
            package_name,
            user,
            rss_kb,
            is_debuggable: true,
            features,
            windows,
        });
    }

    for (pkg, windows) in gui_packages {
        if seen_pkgs.contains(&pkg) {
            continue;
        }
        let (pid, user, rss_kb) = ps_by_name
            .get(&pkg)
            .cloned()
            .unwrap_or_else(|| (0, String::new(), 0));
        if pid != 0 && seen_pids.contains(&pid) {
            continue;
        }
        seen_pkgs.insert(pkg.clone());
        if pid != 0 {
            seen_pids.insert(pid);
        }
        processes.push(DdmsProcessInfo {
            pid,
            package_name: pkg,
            user,
            rss_kb,
            is_debuggable: false,
            features: Vec::new(),
            windows,
        });
    }

    processes.sort_by(|a, b| {
        b.is_debuggable
            .cmp(&a.is_debuggable)
            .then_with(|| (!b.windows.is_empty()).cmp(&(!a.windows.is_empty())))
            .then_with(|| b.rss_kb.cmp(&a.rss_kb))
            .then_with(|| a.package_name.cmp(&b.package_name))
    });

    Ok(processes)
}

/// Trigger an explicit Dalvik/ART garbage collection via DDMS `HPGC` chunk.
pub async fn ddms_force_gc(serial: &str, pid: u32) -> AppResult<()> {
    let mut client = JdwpClient::connect(serial, pid).await?;
    let _ = client.helo(Duration::from_secs(3)).await;
    let _ = client
        .send_chunk(CHUNK_HPGC, &[], Duration::from_secs(5))
        .await?;
    Ok(())
}

async fn dump_vurt_hierarchy(
    serial: &str,
    pid: u32,
    view_root: &str,
) -> AppResult<(String, String)> {
    let mut client = JdwpClient::connect(serial, pid).await?;
    let app_name = client
        .helo(Duration::from_secs(3))
        .await
        .unwrap_or_default();

    let mut req = Vec::new();
    req.extend_from_slice(&VURT_DUMP_HIERARCHY.to_be_bytes());
    put_utf16be_str(&mut req, view_root);
    req.extend_from_slice(&0i32.to_be_bytes()); // skipChildren = false
    req.extend_from_slice(&1i32.to_be_bytes()); // includeProperties = true

    let (_rtype, payload) = client
        .send_chunk(CHUNK_VURT, &req, Duration::from_secs(15))
        .await?;

    let text = String::from_utf8_lossy(&payload).into_owned();
    Ok((app_name, text))
}

/// Capture an authentic DDMS ViewDebug hierarchy via JDWP `VURT` with optional screenshot capture.
pub async fn ddms_dump_hierarchy_ex(
    serial: &str,
    pid: u32,
    view_root: &str,
    include_screenshot: bool,
) -> AppResult<LayoutCaptureResponse> {
    let started = Instant::now();

    let (png_bytes, meta_res, vurt_res) = if include_screenshot {
        let (png_res, meta_res, vurt_res) = tokio::join!(
            run_exec_bytes(serial, "screencap -p"),
            run_shell(serial, "wm size; wm density", false),
            dump_vurt_hierarchy(serial, pid, view_root),
        );
        (png_res.unwrap_or_default(), meta_res, vurt_res)
    } else {
        let (meta_res, vurt_res) = tokio::join!(
            run_shell(serial, "wm size; wm density", false),
            dump_vurt_hierarchy(serial, pid, view_root),
        );
        (Vec::new(), meta_res, vurt_res)
    };

    let screenshot_base64 = if png_bytes.is_empty() {
        String::new()
    } else {
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    };

    let meta_raw = meta_res.unwrap_or_default();
    let display = parse_display_info(&meta_raw);

    let (app_name, raw_text) = vurt_res?;
    let (root, node_count) = parse_ddms_view_hierarchy(&raw_text, &app_name)?;

    let active_activity = extract_activity_from_view_root(view_root);
    let elapsed_ms = started.elapsed().as_millis() as u64;

    Ok(LayoutCaptureResponse {
        screenshot_base64,
        screen_width: display.width,
        screen_height: display.height,
        density: display.density,
        active_activity,
        active_package: app_name,
        source: "ddms-jdwp".to_string(),
        jdwp_pid: Some(pid),
        jdwp_view_root: Some(view_root.to_string()),
        node_count,
        root,
        raw_xml: raw_text,
        elapsed_ms,
    })
}

/// Capture an authentic DDMS ViewDebug hierarchy via JDWP `VURT` in parallel with screenshot + display info.
pub async fn ddms_dump_hierarchy(
    serial: &str,
    pid: u32,
    view_root: &str,
) -> AppResult<LayoutCaptureResponse> {
    ddms_dump_hierarchy_ex(serial, pid, view_root, true).await
}

/// Profile a view subtree via JDWP `VUOP` (`VUOP_PROFILE_VIEW`) and compute sibling-relative traffic-light ratings.
pub async fn ddms_profile_view(
    serial: &str,
    pid: u32,
    view_root: &str,
    view_node: &str,
    mut root_node: LayoutNode,
) -> AppResult<LayoutNode> {
    let mut client = JdwpClient::connect(serial, pid).await?;
    let _ = client.helo(Duration::from_secs(3)).await;

    let mut req = Vec::new();
    req.extend_from_slice(&VUOP_PROFILE_VIEW.to_be_bytes());
    put_utf16be_str(&mut req, view_root);
    put_utf16be_str(&mut req, view_node);

    let (_rtype, payload) = client
        .send_chunk(CHUNK_VUOP, &req, Duration::from_secs(20))
        .await?;

    let text = String::from_utf8_lossy(&payload);
    let timings = parse_profile_timings(&text);
    if timings.is_empty() {
        return Err(AppError::Adb(
            "VUOP_PROFILE_VIEW returned no timing lines".to_string(),
        ));
    }

    let mut cursor = 0usize;
    if let Some(target) = find_view_node_mut(&mut root_node, view_node) {
        attach_profile_timings_dfs(target, &timings, &mut cursor);
        if let Some(ref mut p) = target.profile {
            p.measure_rating = "none".to_string();
            p.layout_rating = "none".to_string();
            p.draw_rating = "none".to_string();
        }
        set_profile_ratings(target);
    } else {
        attach_profile_timings_dfs(&mut root_node, &timings, &mut cursor);
        if let Some(ref mut p) = root_node.profile {
            p.measure_rating = "none".to_string();
            p.layout_rating = "none".to_string();
            p.draw_rating = "none".to_string();
        }
        set_profile_ratings(&mut root_node);
    }

    Ok(root_node)
}

/// Capture an individual view's PNG bitmap via JDWP `VUOP` (`VUOP_CAPTURE_VIEW`).
pub async fn ddms_capture_view(
    serial: &str,
    pid: u32,
    view_root: &str,
    view_node: &str,
) -> AppResult<String> {
    let mut client = JdwpClient::connect(serial, pid).await?;
    let _ = client.helo(Duration::from_secs(3)).await;

    let mut req = Vec::new();
    req.extend_from_slice(&VUOP_CAPTURE_VIEW.to_be_bytes());
    put_utf16be_str(&mut req, view_root);
    put_utf16be_str(&mut req, view_node);

    let (_rtype, payload) = client
        .send_chunk(CHUNK_VUOP, &req, Duration::from_secs(10))
        .await?;

    if payload.is_empty() {
        return Err(AppError::Adb(
            "VUOP_CAPTURE_VIEW returned empty PNG data".to_string(),
        ));
    }

    Ok(base64::engine::general_purpose::STANDARD.encode(&payload))
}

/// Execute a ViewDebug action (`invalidate`, `request_layout`, or `dump_displaylist`) via JDWP `VUOP`.
pub async fn ddms_view_action(
    serial: &str,
    pid: u32,
    view_root: &str,
    view_node: &str,
    action: &str,
) -> AppResult<String> {
    let mut client = JdwpClient::connect(serial, pid).await?;
    let _ = client.helo(Duration::from_secs(3)).await;

    let mut req = Vec::new();
    match action {
        "invalidate" => {
            req.extend_from_slice(&VUOP_INVOKE_VIEW_METHOD.to_be_bytes());
            put_utf16be_str(&mut req, view_root);
            put_utf16be_str(&mut req, view_node);
            put_utf16be_str(&mut req, "invalidate");
            req.extend_from_slice(&0i32.to_be_bytes());
        }
        "request_layout" => {
            req.extend_from_slice(&VUOP_INVOKE_VIEW_METHOD.to_be_bytes());
            put_utf16be_str(&mut req, view_root);
            put_utf16be_str(&mut req, view_node);
            put_utf16be_str(&mut req, "requestLayout");
            req.extend_from_slice(&0i32.to_be_bytes());
        }
        "dump_displaylist" => {
            req.extend_from_slice(&VUOP_DUMP_DISPLAYLIST.to_be_bytes());
            put_utf16be_str(&mut req, view_root);
            put_utf16be_str(&mut req, view_node);
        }
        other => {
            return Err(AppError::Adb(format!("Unknown DDMS view action: {}", other)));
        }
    }

    let (_rtype, payload) = client
        .send_chunk(CHUNK_VUOP, &req, Duration::from_secs(10))
        .await?;

    if payload.is_empty() {
        Ok("ok".to_string())
    } else {
        Ok(String::from_utf8_lossy(&payload).into_owned())
    }
}

// --- Exact ViewNode Parser (hierarchyviewer2lib) ---

/// Parse Android `ViewDebug` length-prefixed `key=len,value` properties (exact `ViewNode.loadProperties` algorithm).
pub fn parse_view_node_properties(data: &str) -> Vec<(String, String)> {
    let mut props = Vec::new();
    let bytes = data.as_bytes();
    let len = bytes.len();
    let mut start = 0usize;

    while start < len {
        while start < len && bytes[start] == b' ' {
            start += 1;
        }
        if start >= len {
            break;
        }

        let Some(eq_rel) = data[start..].find('=') else {
            break;
        };
        let key = &data[start..start + eq_rel];
        let after_eq = start + eq_rel + 1;

        let Some(comma_rel) = data[after_eq..].find(',') else {
            break;
        };
        let len_str = &data[after_eq..after_eq + comma_rel];
        let Ok(char_len) = len_str.parse::<usize>() else {
            break;
        };

        let val_start = after_eq + comma_rel + 1;
        let mut val_end = val_start;
        let mut utf16_seen = 0usize;
        for ch in data[val_start..].chars() {
            if utf16_seen >= char_len {
                break;
            }
            utf16_seen += ch.len_utf16();
            val_end += ch.len_utf8();
        }

        let value = &data[val_start..val_end];
        props.push((key.to_string(), value.to_string()));

        start = val_end;
        if start < len && bytes[start] == b' ' {
            start += 1;
        }
    }

    props
}

/// Group `ViewNode` properties dynamically by prefix before `:` (plus `"miscellaneous"`), sorted alphabetically.
pub fn group_view_properties(
    props: &[(String, String)],
) -> BTreeMap<String, Vec<ViewPropertyItem>> {
    let mut grouped: BTreeMap<String, Vec<ViewPropertyItem>> = BTreeMap::new();
    for (key, value) in props {
        let (category, name) = match key.split_once(':') {
            Some((cat, rest)) => (cat.to_string(), rest.to_string()),
            None => ("miscellaneous".to_string(), key.clone()),
        };
        grouped.entry(category).or_default().push(ViewPropertyItem {
            name,
            value: value.clone(),
        });
    }
    for items in grouped.values_mut() {
        items.sort_by(|a, b| a.name.cmp(&b.name));
    }
    grouped
}

fn short_class_name(class_name: &str) -> String {
    class_name
        .rsplit('.')
        .next()
        .unwrap_or(class_name)
        .to_string()
}

fn get_dual<'a>(map: &HashMap<&'a str, &'a str>, k1: &str, k2: &str) -> Option<&'a str> {
    map.get(k1).or_else(|| map.get(k2)).copied()
}

fn get_dual_i32(map: &HashMap<&str, &str>, k1: &str, k2: &str, default: i32) -> i32 {
    get_dual(map, k1, k2)
        .and_then(|v| v.trim().parse::<i32>().ok())
        .unwrap_or(default)
}

fn get_dual_bool(map: &HashMap<&str, &str>, k1: &str, k2: &str, default: bool) -> bool {
    match get_dual(map, k1, k2).map(|v| v.trim()) {
        Some("true") | Some("TRUE") | Some("1") => true,
        Some("false") | Some("FALSE") | Some("0") => false,
        _ => default,
    }
}

fn normalize_visibility(raw: Option<&str>) -> String {
    match raw.map(|s| s.trim()) {
        Some("0") | Some("VISIBLE") => "VISIBLE".to_string(),
        Some("4") | Some("INVISIBLE") => "INVISIBLE".to_string(),
        Some("8") | Some("GONE") => "GONE".to_string(),
        Some(other) if !other.is_empty() => other.to_string(),
        _ => "VISIBLE".to_string(),
    }
}

struct ParsedViewLine {
    depth: usize,
    node: LayoutNode,
    local_left: i32,
    local_top: i32,
    width: i32,
    height: i32,
    scroll_x: i32,
    scroll_y: i32,
}

/// Parse raw UTF-8 `VURT_DUMP_HIERARCHY` text into a `LayoutNode` tree with exact coordinates, properties, and `view_count`.
pub fn parse_ddms_view_hierarchy(raw: &str, app_name: &str) -> AppResult<(LayoutNode, u32)> {
    let mut parsed_lines: Vec<ParsedViewLine> = Vec::new();

    for raw_line in raw.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("DONE.") || trimmed.eq_ignore_ascii_case("DONE") {
            break;
        }

        let depth = line.bytes().take_while(|&b| b == b' ').count();
        let rest = &line[depth..];

        let (head, props_str) = match rest.find(' ') {
            Some(sp) => (&rest[..sp], &rest[sp + 1..]),
            None => (rest, ""),
        };

        let (class_name, view_hash) = match head.split_once('@') {
            Some((cls, hash)) => (cls.to_string(), hash.to_string()),
            None => (head.to_string(), String::new()),
        };
        if class_name.is_empty() {
            continue;
        }

        let props_vec = parse_view_node_properties(props_str);
        let properties = group_view_properties(&props_vec);

        let prop_map: HashMap<&str, &str> = props_vec
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();

        let resource_id = match prop_map.get("mID").copied() {
            Some("NO_ID") | Some("id/NO_ID") | Some("") | None => String::new(),
            Some(id) => id.to_string(),
        };

        let local_left = get_dual_i32(&prop_map, "mLeft", "layout:mLeft", 0);
        let local_top = get_dual_i32(&prop_map, "mTop", "layout:mTop", 0);
        let width = get_dual_i32(&prop_map, "getWidth()", "layout:getWidth()", 0);
        let height = get_dual_i32(&prop_map, "getHeight()", "layout:getHeight()", 0);
        let scroll_x = get_dual_i32(&prop_map, "mScrollX", "scrolling:mScrollX", 0);
        let scroll_y = get_dual_i32(&prop_map, "mScrollY", "scrolling:mScrollY", 0);

        let padding = [
            get_dual_i32(&prop_map, "mPaddingLeft", "padding:mPaddingLeft", 0),
            get_dual_i32(&prop_map, "mPaddingTop", "padding:mPaddingTop", 0),
            get_dual_i32(&prop_map, "mPaddingRight", "padding:mPaddingRight", 0),
            get_dual_i32(&prop_map, "mPaddingBottom", "padding:mPaddingBottom", 0),
        ];

        let has_margin = get_dual(&prop_map, "layout_leftMargin", "layout:layout_leftMargin")
            .is_some()
            || get_dual(&prop_map, "layout_topMargin", "layout:layout_topMargin").is_some()
            || get_dual(&prop_map, "layout_rightMargin", "layout:layout_rightMargin").is_some()
            || get_dual(&prop_map, "layout_bottomMargin", "layout:layout_bottomMargin").is_some();

        let margin = if has_margin {
            Some([
                get_dual_i32(
                    &prop_map,
                    "layout_leftMargin",
                    "layout:layout_leftMargin",
                    0,
                ),
                get_dual_i32(&prop_map, "layout_topMargin", "layout:layout_topMargin", 0),
                get_dual_i32(
                    &prop_map,
                    "layout_rightMargin",
                    "layout:layout_rightMargin",
                    0,
                ),
                get_dual_i32(
                    &prop_map,
                    "layout_bottomMargin",
                    "layout:layout_bottomMargin",
                    0,
                ),
            ])
        } else {
            None
        };

        let baseline = get_dual_i32(&prop_map, "getBaseline()", "layout:getBaseline()", -1);
        let will_not_draw = get_dual_bool(&prop_map, "willNotDraw()", "drawing:willNotDraw()", false);
        let focused = get_dual_bool(&prop_map, "hasFocus()", "focus:hasFocus()", false);
        let visibility = normalize_visibility(get_dual(
            &prop_map,
            "getVisibility()",
            "misc:getVisibility()",
        ));
        let text = get_dual(&prop_map, "mText", "text:mText")
            .filter(|&s| s != "null")
            .unwrap_or("")
            .to_string();
        let content_desc = get_dual(
            &prop_map,
            "getContentDescription()",
            "accessibility:getContentDescription()",
        )
        .filter(|&s| s != "null")
        .unwrap_or("")
        .to_string();
        let clickable = get_dual_bool(&prop_map, "isClickable()", "misc:isClickable()", false);
        let enabled = get_dual_bool(&prop_map, "isEnabled()", "misc:isEnabled()", true);
        let focusable = get_dual_bool(&prop_map, "isFocusable()", "focus:isFocusable()", false);
        let selected = get_dual_bool(&prop_map, "isSelected()", "misc:isSelected()", false);
        let long_clickable =
            get_dual_bool(&prop_map, "isLongClickable()", "misc:isLongClickable()", false);
        let checkable = get_dual_bool(&prop_map, "isCheckable()", "misc:isCheckable()", false);
        let checked = get_dual_bool(&prop_map, "isChecked()", "misc:isChecked()", false);

        let short_class = short_class_name(&class_name);

        let node = LayoutNode {
            id: String::new(),
            index: 0,
            class_name,
            short_class,
            resource_id,
            text,
            content_desc,
            package_name: app_name.to_string(),
            bounds: LayoutBounds::default(),
            clickable,
            enabled,
            focusable,
            focused,
            scrollable: false,
            long_clickable,
            checkable,
            checked,
            selected,
            password: false,
            depth: depth as u32,
            xpath: String::new(),
            view_hash,
            visibility,
            view_flags: String::new(),
            view_count: 1,
            will_not_draw,
            padding,
            margin,
            baseline,
            profile: None,
            properties,
            children: Vec::new(),
        };

        parsed_lines.push(ParsedViewLine {
            depth,
            node,
            local_left,
            local_top,
            width,
            height,
            scroll_x,
            scroll_y,
        });
    }

    if parsed_lines.is_empty() {
        return Err(AppError::Adb(
            "DDMS VURT_DUMP_HIERARCHY returned no view nodes".to_string(),
        ));
    }

    let n = parsed_lines.len();
    let mut nodes: Vec<LayoutNode> = Vec::with_capacity(n);
    let mut abs_origins: Vec<(i32, i32)> = Vec::with_capacity(n);
    let mut scrolls: Vec<(i32, i32)> = Vec::with_capacity(n);
    let mut children_idx: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut stack: Vec<(usize, usize)> = Vec::new();
    let mut roots: Vec<usize> = Vec::new();

    for (idx, mut pl) in parsed_lines.into_iter().enumerate() {
        while let Some(&(top_depth, _)) = stack.last() {
            if pl.depth <= top_depth {
                stack.pop();
            } else {
                break;
            }
        }

        let (abs_x, abs_y, node_depth) = if let Some(&(_, parent_idx)) = stack.last() {
            let (px, py) = abs_origins[parent_idx];
            let (psx, psy) = scrolls[parent_idx];
            children_idx[parent_idx].push(idx);
            (
                px + pl.local_left - psx,
                py + pl.local_top - psy,
                nodes[parent_idx].depth + 1,
            )
        } else {
            roots.push(idx);
            (pl.local_left, pl.local_top, 0)
        };

        let w = pl.width.max(0);
        let h = pl.height.max(0);
        pl.node.depth = node_depth;
        pl.node.bounds = LayoutBounds {
            left: abs_x,
            top: abs_y,
            right: abs_x + w,
            bottom: abs_y + h,
            width: w,
            height: h,
        };

        abs_origins.push((abs_x, abs_y));
        scrolls.push((pl.scroll_x, pl.scroll_y));
        nodes.push(pl.node);
        stack.push((pl.depth, idx));
    }

    let total_count = nodes.len() as u32;
    let mut slots: Vec<Option<LayoutNode>> = nodes.into_iter().map(Some).collect();

    fn assemble(
        idx: usize,
        id_str: &str,
        order_in_parent: u32,
        parent_xpath: &str,
        children_idx: &[Vec<usize>],
        slots: &mut [Option<LayoutNode>],
    ) -> LayoutNode {
        let mut node = slots[idx].take().unwrap();
        node.id = id_str.to_string();
        node.index = order_in_parent;
        let structural = if parent_xpath.is_empty() {
            format!("/{}", node.class_name)
        } else {
            format!(
                "{}/{}[{}]",
                parent_xpath,
                node.class_name,
                order_in_parent + 1
            )
        };
        node.xpath = if !node.resource_id.is_empty() {
            format!("//{}[@resource-id=\"{}\"]", node.class_name, node.resource_id)
        } else {
            structural.clone()
        };

        let kids = &children_idx[idx];
        let mut assembled_kids = Vec::with_capacity(kids.len());
        let mut view_count = 1u32;
        for (pos, &child_idx) in kids.iter().enumerate() {
            let cid = format!("{}.{}", id_str, pos);
            let child = assemble(
                child_idx,
                &cid,
                pos as u32,
                &structural,
                children_idx,
                slots,
            );
            view_count += child.view_count;
            assembled_kids.push(child);
        }
        node.view_count = view_count;
        node.children = assembled_kids;
        node
    }

    let root = if roots.len() == 1 {
        assemble(roots[0], "0", 0, "", &children_idx, &mut slots)
    } else {
        let mut kids = Vec::with_capacity(roots.len());
        let mut view_count = 1u32;
        for (pos, &r_idx) in roots.iter().enumerate() {
            let cid = format!("0.{}", pos);
            let child = assemble(
                r_idx,
                &cid,
                pos as u32,
                "/ViewRootImpl",
                &children_idx,
                &mut slots,
            );
            view_count += child.view_count;
            kids.push(child);
        }
        LayoutNode {
            id: "0".to_string(),
            index: 0,
            class_name: "ViewRootImpl".to_string(),
            short_class: "ViewRootImpl".to_string(),
            resource_id: String::new(),
            text: String::new(),
            content_desc: String::new(),
            package_name: app_name.to_string(),
            bounds: LayoutBounds::default(),
            clickable: false,
            enabled: true,
            focusable: false,
            focused: false,
            scrollable: false,
            long_clickable: false,
            checkable: false,
            checked: false,
            selected: false,
            password: false,
            depth: 0,
            xpath: "/ViewRootImpl".to_string(),
            view_hash: String::new(),
            visibility: "VISIBLE".to_string(),
            view_flags: String::new(),
            view_count,
            will_not_draw: false,
            padding: [0, 0, 0, 0],
            margin: None,
            baseline: -1,
            profile: None,
            properties: BTreeMap::new(),
            children: kids,
        }
    };

    Ok((root, total_count))
}

// --- View Profiling & Sibling-Relative Traffic-Light Ratings ---

fn parse_profile_timings(raw: &str) -> Vec<(f64, f64, f64)> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("DONE.") || trimmed.eq_ignore_ascii_case("DONE") {
            break;
        }
        let mut parts = trimmed.split_whitespace();
        if let (Some(m), Some(l), Some(d)) = (parts.next(), parts.next(), parts.next()) {
            if let (Ok(m_ns), Ok(l_ns), Ok(d_ns)) =
                (m.parse::<f64>(), l.parse::<f64>(), d.parse::<f64>())
            {
                out.push((
                    m_ns / 1_000_000.0,
                    l_ns / 1_000_000.0,
                    d_ns / 1_000_000.0,
                ));
            }
        }
    }
    out
}

fn find_view_node_mut<'a>(
    node: &'a mut LayoutNode,
    view_node: &str,
) -> Option<&'a mut LayoutNode> {
    let target = view_node.trim();
    if target.is_empty() {
        return Some(node);
    }
    let full_id = format!("{}@{}", node.class_name, node.view_hash);
    if full_id == target || (!node.view_hash.is_empty() && node.view_hash == target) {
        return Some(node);
    }
    for child in &mut node.children {
        if let Some(found) = find_view_node_mut(child, target) {
            return Some(found);
        }
    }
    None
}

fn attach_profile_timings_dfs(
    node: &mut LayoutNode,
    timings: &[(f64, f64, f64)],
    cursor: &mut usize,
) {
    if let Some(&(measure_ms, layout_ms, draw_ms)) = timings.get(*cursor) {
        *cursor += 1;
        node.profile = Some(ProfileMetrics {
            measure_ms,
            layout_ms,
            draw_ms,
            measure_rating: "none".to_string(),
            layout_rating: "none".to_string(),
            draw_rating: "none".to_string(),
        });
    }
    for child in &mut node.children {
        attach_profile_timings_dfs(child, timings, cursor);
    }
}

fn rate_sibling_ratio(val: f64, total: f64) -> String {
    if total <= 0.0 {
        return "none".to_string();
    }
    let ratio = val / total;
    if ratio >= 0.8 {
        "red".to_string()
    } else if ratio >= 0.5 {
        "yellow".to_string()
    } else {
        "green".to_string()
    }
}

/// Compute exact `hierarchyviewer2lib` sibling-relative traffic-light ratings (`red`, `yellow`, `green`, `none`).
pub fn set_profile_ratings(node: &mut LayoutNode) {
    let child_count = node.children.len();
    if child_count <= 1 {
        for child in &mut node.children {
            if let Some(ref mut p) = child.profile {
                p.measure_rating = "none".to_string();
                p.layout_rating = "none".to_string();
                p.draw_rating = "none".to_string();
            }
        }
    } else {
        let mut total_measure = 0.0f64;
        let mut total_layout = 0.0f64;
        let mut total_draw = 0.0f64;

        for child in &node.children {
            if let Some(ref p) = child.profile {
                total_measure += p.measure_ms;
                total_layout += p.layout_ms;
                total_draw += p.draw_ms;
            }
        }

        for child in &mut node.children {
            if let Some(ref mut p) = child.profile {
                p.measure_rating = rate_sibling_ratio(p.measure_ms, total_measure);
                p.layout_rating = rate_sibling_ratio(p.layout_ms, total_layout);
                p.draw_rating = rate_sibling_ratio(p.draw_ms, total_draw);
            }
        }
    }

    for child in &mut node.children {
        set_profile_ratings(child);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_ddm_packet() {
        let payload = 1i32.to_be_bytes();
        let pkt = encode_ddm_packet(0x4000_0001, CHUNK_HELO, &payload);

        // Total length = 11 (JDWP) + 8 (DDM) + 4 (payload) = 23
        assert_eq!(pkt.len(), 23);
        assert_eq!(u32::from_be_bytes(pkt[0..4].try_into().unwrap()), 23);
        assert_eq!(
            u32::from_be_bytes(pkt[4..8].try_into().unwrap()),
            0x4000_0001
        );
        assert_eq!(pkt[8], 0x00); // flags
        assert_eq!(pkt[9], 199); // cmd_set 0xC7
        assert_eq!(pkt[10], 1); // cmd 1
        assert_eq!(&pkt[11..15], b"HELO");
        assert_eq!(u32::from_be_bytes([pkt[15], pkt[16], pkt[17], pkt[18]]), 4);
        assert_eq!(&pkt[19..23], &1i32.to_be_bytes());
    }

    #[test]
    fn test_utf16be_str_round_trip() {
        let samples = [
            "",
            "com.example.app/com.example.app.MainActivity/android.view.ViewRootImpl@a1b2c3",
            "Hello 世界 🚀",
        ];

        for s in samples {
            let mut buf = Vec::new();
            put_utf16be_str(&mut buf, s);
            let mut cursor = 0usize;
            let decoded = read_utf16be_str(&buf, &mut cursor).unwrap();
            assert_eq!(decoded, s);
            assert_eq!(cursor, buf.len());
        }
    }

    #[test]
    fn test_parse_view_node_properties_and_grouping() {
        let raw_props = "mID=8,id/title text:mText=24,Hello, world = 100% done layout:mLeft=2,40 layout:mTop=2,60 layout:getWidth()=3,500 layout:getHeight()=2,80 drawing:willNotDraw()=5,false focus:hasFocus()=4,true misc:isClickable()=4,true";
        let props = parse_view_node_properties(raw_props);

        assert_eq!(props.len(), 9);
        assert_eq!(props.first().unwrap(), &("mID".to_string(), "id/title".to_string()));
        assert_eq!(
            props.get(1).unwrap(),
            &("text:mText".to_string(), "Hello, world = 100% done".to_string())
        );
        assert_eq!(props.get(2).unwrap(), &("layout:mLeft".to_string(), "40".to_string()));

        let grouped = group_view_properties(&props);
        let categories: Vec<&String> = grouped.keys().collect();
        assert_eq!(
            categories,
            vec!["drawing", "focus", "layout", "misc", "miscellaneous", "text"]
        );
        assert_eq!(
            grouped["miscellaneous"],
            vec![ViewPropertyItem {
                name: "mID".to_string(),
                value: "id/title".to_string(),
            }]
        );
        assert_eq!(
            grouped["layout"]
                .iter()
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>(),
            vec!["getHeight()", "getWidth()", "mLeft", "mTop"]
        );
    }

    #[test]
    fn test_parse_ddms_view_hierarchy_coordinates_and_view_count() {
        let dump = "\
com.android.internal.policy.DecorView@a1b2c3 mID=5,NO_ID layout:mLeft=1,0 layout:mTop=1,0 layout:getWidth()=4,1080 layout:getHeight()=4,2400 scrolling:mScrollX=1,0 scrolling:mScrollY=2,50 drawing:willNotDraw()=4,true
 android.widget.LinearLayout@d4e5f6 mID=10,id/content layout:mLeft=2,20 layout:mTop=3,100 layout:getWidth()=4,1040 layout:getHeight()=4,2000 padding:mPaddingLeft=2,16 padding:mPaddingTop=1,8 padding:mPaddingRight=2,16 padding:mPaddingBottom=1,8 layout:layout_leftMargin=1,4 layout:layout_topMargin=1,6 layout:layout_rightMargin=1,4 layout:layout_bottomMargin=1,6
  android.widget.TextView@112233 mID=8,id/label text:mText=11,Hello World layout:mLeft=2,10 layout:mTop=2,30 layout:getWidth()=3,300 layout:getHeight()=2,60 layout:getBaseline()=2,42 misc:isClickable()=4,true focus:hasFocus()=4,true misc:getVisibility()=7,VISIBLE
DONE.
";
        let (root, count) = parse_ddms_view_hierarchy(dump, "com.demo.app").unwrap();
        assert_eq!(count, 3);
        assert_eq!(root.view_count, 3);
        assert!(root.will_not_draw);
        assert_eq!(root.view_hash, "a1b2c3");

        let ll = &root.children[0];
        assert_eq!(ll.view_count, 2);
        // parent abs (0,0) + local (20,100) - parent scroll (0,50) = (20, 50)
        assert_eq!(ll.bounds.left, 20);
        assert_eq!(ll.bounds.top, 50);
        assert_eq!(ll.padding, [16, 8, 16, 8]);
        assert_eq!(ll.margin, Some([4i32, 6i32, 4i32, 6i32]));

        let tv = &ll.children[0];
        assert_eq!(tv.view_count, 1);
        assert_eq!(tv.text, "Hello World");
        assert_eq!(tv.resource_id, "id/label");
        assert_eq!(tv.baseline, 42);
        assert!(tv.clickable);
        assert!(tv.focused);
        // parent abs (20,50) + local (10,30) - parent scroll (0,0) = (30, 80)
        assert_eq!(tv.bounds.left, 30);
        assert_eq!(tv.bounds.top, 80);
        assert_eq!(tv.bounds.width, 300);
        assert_eq!(tv.bounds.height, 60);
    }

    #[test]
    fn test_set_profile_ratings_sibling_relative() {
        let make_node = |id: &str, m: f64, l: f64, d: f64, children: Vec<LayoutNode>| LayoutNode {
            id: id.to_string(),
            index: 0,
            class_name: "android.view.View".to_string(),
            short_class: "View".to_string(),
            resource_id: String::new(),
            text: String::new(),
            content_desc: String::new(),
            package_name: String::new(),
            bounds: LayoutBounds::default(),
            clickable: false,
            enabled: true,
            focusable: false,
            focused: false,
            scrollable: false,
            long_clickable: false,
            checkable: false,
            checked: false,
            selected: false,
            password: false,
            depth: 0,
            xpath: String::new(),
            view_hash: String::new(),
            visibility: "VISIBLE".to_string(),
            view_flags: String::new(),
            view_count: 1,
            will_not_draw: false,
            padding: [0, 0, 0, 0],
            margin: None,
            baseline: -1,
            profile: Some(ProfileMetrics {
                measure_ms: m,
                layout_ms: l,
                draw_ms: d,
                measure_rating: String::new(),
                layout_rating: String::new(),
                draw_rating: String::new(),
            }),
            properties: BTreeMap::new(),
            children,
        };

        // Single child -> all ratings "none"
        let single_child = make_node("0.0.0", 5.0, 2.0, 3.0, vec![]);

        // Siblings under root:
        // measure: 8.5 + 1.5 = 10.0 -> 0.85 (red), 0.15 (green)
        // layout:  6.0 + 4.0 = 10.0 -> 0.60 (yellow), 0.40 (green)
        // draw:    0.0 + 0.0 = 0.0  -> none, none
        let child_a = make_node("0.0", 8.5, 6.0, 0.0, vec![single_child]);
        let child_b = make_node("0.1", 1.5, 4.0, 0.0, vec![]);
        let mut root = make_node("0", 12.0, 12.0, 0.0, vec![child_a, child_b]);

        set_profile_ratings(&mut root);

        let pa = root.children[0].profile.as_ref().unwrap();
        assert_eq!(pa.measure_rating, "red");
        assert_eq!(pa.layout_rating, "yellow");
        assert_eq!(pa.draw_rating, "none");

        let pb = root.children.get(1).unwrap().profile.as_ref().unwrap();
        assert_eq!(pb.measure_rating, "green");
        assert_eq!(pb.layout_rating, "green");
        assert_eq!(pb.draw_rating, "none");

        let p_only = root.children[0].children[0].profile.as_ref().unwrap();
        assert_eq!(p_only.measure_rating, "none");
        assert_eq!(p_only.layout_rating, "none");
        assert_eq!(p_only.draw_rating, "none");
    }
}
