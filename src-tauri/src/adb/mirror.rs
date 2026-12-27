use std::collections::HashMap;
use std::process::{Command as StdCommand, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use base64::Engine as _;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
use crate::adb::protocol::CREATE_NO_WINDOW;
use crate::adb::protocol::{
    open_exec_stream, open_shell_stream, open_transport, run_exec_bytes, send_request,
};
use crate::adb::shell::run_shell;
use crate::error::{AppError, AppResult};
use crate::models::{DisplayInfo, MirrorFrameEvent};

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

pub const FLAG_KEY_FRAME: u8 = 0x01;
pub const FLAG_PNG: u8 = 0x02;
pub const FLAG_DONE: u8 = 0x04;
pub const FLAG_ERROR: u8 = 0x08;

pub fn build_binary_frame(
    flags: u8,
    width: u32,
    height: u32,
    timestamp_ms: u64,
    payload: &[u8],
) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(17 + payload.len());
    pkt.push(flags);
    pkt.extend_from_slice(&width.to_le_bytes());
    pkt.extend_from_slice(&height.to_le_bytes());
    pkt.extend_from_slice(&timestamp_ms.to_le_bytes());
    pkt.extend_from_slice(payload);
    pkt
}

pub async fn get_display_info(serial: &str) -> AppResult<DisplayInfo> {
    let raw = run_shell(
        serial,
        "wm size; wm density; dumpsys input 2>/dev/null | grep SurfaceOrientation | head -n 1",
        false,
    )
    .await?;
    Ok(parse_display_info(&raw))
}

async fn get_display_info_fast(serial: &str) -> AppResult<DisplayInfo> {
    let raw = run_shell(serial, "wm size; wm density", false).await?;
    Ok(parse_display_info(&raw))
}

pub fn parse_display_info(raw: &str) -> DisplayInfo {
    let mut physical_size: Option<(u32, u32)> = None;
    let mut override_size: Option<(u32, u32)> = None;
    let mut physical_density: Option<u32> = None;
    let mut override_density: Option<u32> = None;
    let mut rotation: u8 = 0;

    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Override size:") {
            if let Some(sz) = parse_wxh(rest.trim()) {
                override_size = Some(sz);
            }
        } else if let Some(rest) = trimmed.strip_prefix("Physical size:") {
            if let Some(sz) = parse_wxh(rest.trim()) {
                physical_size = Some(sz);
            }
        } else if let Some(rest) = trimmed.strip_prefix("Override density:") {
            if let Ok(d) = rest.trim().parse::<u32>() {
                if d > 0 {
                    override_density = Some(d);
                }
            }
        } else if let Some(rest) = trimmed.strip_prefix("Physical density:") {
            if let Ok(d) = rest.trim().parse::<u32>() {
                if d > 0 {
                    physical_density = Some(d);
                }
            }
        } else if let Some(idx) = trimmed.find("SurfaceOrientation:") {
            let after = trimmed[idx + "SurfaceOrientation:".len()..].trim();
            if let Some(tok) = after.split_whitespace().next() {
                if let Ok(rot) = tok.parse::<u8>() {
                    rotation = rot % 4;
                }
            }
        }
    }

    let (width, height) = override_size.or(physical_size).unwrap_or((1080, 2400));
    let density = override_density.or(physical_density).unwrap_or(420);

    DisplayInfo {
        width,
        height,
        density,
        rotation,
    }
}

fn parse_wxh(s: &str) -> Option<(u32, u32)> {
    let token = s.split_whitespace().next()?;
    let (w_str, h_str) = token.split_once('x').or_else(|| token.split_once('X'))?;
    let w = w_str.trim().parse::<u32>().ok()?;
    let h = h_str.trim().parse::<u32>().ok()?;
    if w > 0 && h > 0 {
        Some((w, h))
    } else {
        None
    }
}

pub fn compute_scaled_dimensions(orig_w: u32, orig_h: u32, max_size: u32) -> (u32, u32) {
    let base_w = if orig_w == 0 { 1080 } else { orig_w };
    let base_h = if orig_h == 0 { 2400 } else { orig_h };

    let (scaled_w, scaled_h) = if max_size > 0 && base_w.max(base_h) > max_size {
        let scale = max_size as f64 / base_w.max(base_h) as f64;
        (
            (base_w as f64 * scale).round() as u32,
            (base_h as f64 * scale).round() as u32,
        )
    } else {
        (base_w, base_h)
    };

    let align = |v: u32| -> u32 {
        if v < 16 {
            (v & !1).max(2)
        } else {
            ((v + 8) / 16).max(1) * 16
        }
    };

    (align(scaled_w), align(scaled_h))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct H264AccessUnit {
    pub data: Vec<u8>,
    pub is_key_frame: bool,
}

#[derive(Default)]
pub struct AnnexBExtractor {
    buf: Vec<u8>,
    cached_sps: Option<Vec<u8>>,
    cached_pps: Option<Vec<u8>>,
    pending_prefix: Vec<u8>,
}

impl AnnexBExtractor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn has_pending(&self) -> bool {
        !self.buf.is_empty()
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<H264AccessUnit> {
        self.buf.extend_from_slice(chunk);
        let mut units = Vec::new();

        let Some((first_pos, first_len)) = find_start_code(&self.buf, 0) else {
            if self.buf.len() > 3 {
                let keep = self.buf.len() - 3;
                self.buf.drain(..keep);
            }
            return units;
        };

        let mut cursor = first_pos;
        let mut sc_len = first_len;
        loop {
            let search_from = cursor + sc_len;
            let Some((next_pos, next_sc_len)) = find_start_code(&self.buf, search_from) else {
                break;
            };

            let nal = self.buf[cursor..next_pos].to_vec();
            if let Some(au) = self.process_nal(&nal, sc_len) {
                units.push(au);
            }
            cursor = next_pos;
            sc_len = next_sc_len;
        }

        if cursor > 0 {
            self.buf.drain(..cursor);
        }

        units
    }

    pub fn flush(&mut self) -> Vec<H264AccessUnit> {
        let mut units = Vec::new();
        if let Some((pos, sc_len)) = find_start_code(&self.buf, 0) {
            if self.buf.len() > pos + sc_len {
                let buf = std::mem::take(&mut self.buf);
                if let Some(au) = self.process_nal(&buf[pos..], sc_len) {
                    units.push(au);
                }
            }
        }
        self.buf.clear();
        units
    }

    pub fn flush_if_complete(&mut self) -> Vec<H264AccessUnit> {
        if self.buf.len() > 6 {
            self.flush()
        } else {
            Vec::new()
        }
    }

    fn process_nal(&mut self, nal: &[u8], start_code_len: usize) -> Option<H264AccessUnit> {
        if nal.len() <= start_code_len {
            return None;
        }
        let nal_type = nal[start_code_len] & 0x1F;
        match nal_type {
            7 => {
                self.cached_sps = Some(nal.to_vec());
                self.pending_prefix.extend_from_slice(nal);
                None
            }
            8 => {
                self.cached_pps = Some(nal.to_vec());
                self.pending_prefix.extend_from_slice(nal);
                None
            }
            6 | 9 => {
                self.pending_prefix.extend_from_slice(nal);
                None
            }
            5 => {
                let mut data = Vec::with_capacity(self.pending_prefix.len() + nal.len() + 64);
                if !self.pending_prefix.is_empty() {
                    data.extend_from_slice(&self.pending_prefix);
                    self.pending_prefix.clear();
                } else {
                    if let Some(sps) = &self.cached_sps {
                        data.extend_from_slice(sps);
                    }
                    if let Some(pps) = &self.cached_pps {
                        data.extend_from_slice(pps);
                    }
                }
                data.extend_from_slice(nal);
                Some(H264AccessUnit {
                    data,
                    is_key_frame: true,
                })
            }
            1 => {
                let mut data = Vec::with_capacity(self.pending_prefix.len() + nal.len());
                if !self.pending_prefix.is_empty() {
                    data.extend_from_slice(&self.pending_prefix);
                    self.pending_prefix.clear();
                }
                data.extend_from_slice(nal);
                Some(H264AccessUnit {
                    data,
                    is_key_frame: false,
                })
            }
            _ => None,
        }
    }
}

pub fn find_start_code(data: &[u8], from: usize) -> Option<(usize, usize)> {
    let len = data.len();
    if from + 3 > len {
        return None;
    }
    let mut i = from;
    while i + 2 < len {
        if data[i] == 0x00 && data[i + 1] == 0x00 {
            if i + 3 < len && data[i + 2] == 0x00 && data[i + 3] == 0x01 {
                return Some((i, 4));
            }
            if data[i + 2] == 0x01 {
                return Some((i, 3));
            }
        }
        i += 1;
    }
    None
}

pub async fn run_mirror_stream(
    app: AppHandle,
    serial: String,
    stream_id: String,
    mode: String,
    max_size: u32,
    bit_rate_mbps: u32,
    cancel_token: CancellationToken,
) {
    let started = Instant::now();
    let info = get_display_info(&serial).await.unwrap_or(DisplayInfo {
        width: 1080,
        height: 2400,
        density: 420,
        rotation: 0,
    });

    let (target_w, target_h) = compute_scaled_dimensions(info.width, info.height, max_size);
    let bps = bit_rate_mbps.clamp(1, 32) * 1_000_000;

    let mut use_png = mode != "h264";
    let mut final_error: Option<String> = None;

    if !use_png {
        let mut total_h264_frames: u64 = 0;
        let cmd = format!(
            "screenrecord --output-format=h264 --size {}x{} --bit-rate {} --time-limit 180 -",
            target_w, target_h, bps
        );

        while !cancel_token.is_cancelled() {
            let stream_res = tokio::select! {
                _ = cancel_token.cancelled() => break,
                res = open_exec_stream(&serial, &cmd) => res,
            };

            let mut stream = match stream_res {
                Ok(s) => s,
                Err(_) if total_h264_frames == 0 => {
                    use_png = true;
                    break;
                }
                Err(e) => {
                    final_error = Some(e.to_string());
                    break;
                }
            };

            let mut extractor = AnnexBExtractor::new();
            // Heap-allocated read buffer keeps the async future small on the stack.
            let mut buf = vec![0u8; 32_768];
            let mut session_frames: u64 = 0;

            loop {
                let read_res = tokio::select! {
                    _ = cancel_token.cancelled() => break,
                    res = stream.read(&mut buf) => res,
                };

                match read_res {
                    Ok(0) => {
                        for au in extractor.flush() {
                            session_frames += 1;
                            total_h264_frames += 1;
                            emit_frame(
                                &app,
                                &stream_id,
                                "h264",
                                &au.data,
                                target_w,
                                target_h,
                                au.is_key_frame,
                                started.elapsed().as_millis() as u64,
                            );
                        }
                        break;
                    }
                    Ok(n) => {
                        for au in extractor.push(&buf[..n]) {
                            session_frames += 1;
                            total_h264_frames += 1;
                            emit_frame(
                                &app,
                                &stream_id,
                                "h264",
                                &au.data,
                                target_w,
                                target_h,
                                au.is_key_frame,
                                started.elapsed().as_millis() as u64,
                            );
                        }
                    }
                    Err(e)
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::ConnectionAborted
                                | std::io::ErrorKind::BrokenPipe
                                | std::io::ErrorKind::UnexpectedEof
                        ) =>
                    {
                        break;
                    }
                    Err(_) => {
                        break;
                    }
                }
            }

            if cancel_token.is_cancelled() {
                break;
            }

            if total_h264_frames == 0 {
                use_png = true;
                break;
            }

            if session_frames == 0 {
                tokio::select! {
                    _ = cancel_token.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_millis(250)) => {}
                }
            }
        }
    }

    if use_png && !cancel_token.is_cancelled() {
        let mut consecutive_errors: u32 = 0;

        while !cancel_token.is_cancelled() {
            let cap_res = tokio::select! {
                _ = cancel_token.cancelled() => break,
                res = run_exec_bytes(&serial, "screencap -p") => res,
            };

            match cap_res {
                Ok(bytes) if bytes.len() >= PNG_MAGIC.len() && &bytes[..8] == PNG_MAGIC => {
                    consecutive_errors = 0;
                    emit_frame(
                        &app,
                        &stream_id,
                        "png",
                        &bytes,
                        info.width,
                        info.height,
                        true,
                        started.elapsed().as_millis() as u64,
                    );
                }
                Ok(_) => {
                    consecutive_errors += 1;
                    if consecutive_errors >= 5 {
                        final_error = Some("screencap did not return valid PNG data".to_string());
                        break;
                    }
                    tokio::select! {
                        _ = cancel_token.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_millis(150)) => {}
                    }
                }
                Err(e) => {
                    consecutive_errors += 1;
                    if consecutive_errors >= 5 {
                        final_error = Some(e.to_string());
                        break;
                    }
                    tokio::select! {
                        _ = cancel_token.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_millis(200)) => {}
                    }
                }
            }
        }
    }

    let _ = app.emit(
        "mirror-frame",
        MirrorFrameEvent {
            stream_id,
            codec: if use_png {
                "png".to_string()
            } else {
                "h264".to_string()
            },
            data: String::new(),
            width: if use_png { info.width } else { target_w },
            height: if use_png { info.height } else { target_h },
            is_key_frame: false,
            timestamp_ms: started.elapsed().as_millis() as u64,
            done: true,
            error: final_error,
        },
    );
}

#[allow(clippy::too_many_arguments)]
fn emit_frame(
    app: &AppHandle,
    stream_id: &str,
    codec: &str,
    payload: &[u8],
    width: u32,
    height: u32,
    is_key_frame: bool,
    timestamp_ms: u64,
) {
    let data = base64::engine::general_purpose::STANDARD.encode(payload);
    let _ = app.emit(
        "mirror-frame",
        MirrorFrameEvent {
            stream_id: stream_id.to_string(),
            codec: codec.to_string(),
            data,
            width,
            height,
            is_key_frame,
            timestamp_ms,
            done: false,
            error: None,
        },
    );
}

pub async fn run_mirror_stream_channel(
    serial: String,
    mode: String,
    max_size: u32,
    bit_rate_mbps: u32,
    on_frame: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
    cancel_token: CancellationToken,
) {
    let started = Instant::now();
    let info = get_display_info_fast(&serial).await.unwrap_or(DisplayInfo {
        width: 1080,
        height: 2400,
        density: 420,
        rotation: 0,
    });

    let (target_w, target_h) = compute_scaled_dimensions(info.width, info.height, max_size);
    let bps = bit_rate_mbps.clamp(1, 24) * 1_000_000;

    let mut use_png = mode != "h264";
    let mut final_error: Option<String> = None;

    if !use_png {
        let mut total_h264_frames: u64 = 0;
        let cmd = format!(
            "screenrecord --output-format=h264 --size {}x{} --bit-rate {} --time-limit 180 -",
            target_w, target_h, bps
        );

        while !cancel_token.is_cancelled() {
            let stream_res = tokio::select! {
                _ = cancel_token.cancelled() => break,
                res = open_exec_stream(&serial, &cmd) => res,
            };

            let mut stream = match stream_res {
                Ok(s) => s,
                Err(_) if total_h264_frames == 0 => {
                    use_png = true;
                    break;
                }
                Err(e) => {
                    final_error = Some(e.to_string());
                    break;
                }
            };

            let mut extractor = AnnexBExtractor::new();
            let mut buf = vec![0u8; 65_536];
            let mut session_frames: u64 = 0;

            loop {
                let read_res = if extractor.has_pending() {
                    tokio::select! {
                        _ = cancel_token.cancelled() => break,
                        timed = tokio::time::timeout(Duration::from_millis(22), stream.read(&mut buf)) => {
                            match timed {
                                Ok(r) => Some(r),
                                Err(_) => None,
                            }
                        }
                    }
                } else {
                    tokio::select! {
                        _ = cancel_token.cancelled() => break,
                        r = stream.read(&mut buf) => Some(r),
                    }
                };

                match read_res {
                    None => {
                        // 22 ms idle timeout with buffered NAL: flush without slicing mid-NAL on jitter
                        for au in extractor.flush_if_complete() {
                            session_frames += 1;
                            total_h264_frames += 1;
                            let flags = if au.is_key_frame { FLAG_KEY_FRAME } else { 0 };
                            let pkt = build_binary_frame(
                                flags,
                                target_w,
                                target_h,
                                started.elapsed().as_millis() as u64,
                                &au.data,
                            );
                            if on_frame.send(tauri::ipc::InvokeResponseBody::Raw(pkt)).is_err() {
                                cancel_token.cancel();
                                break;
                            }
                        }
                    }
                    Some(Ok(0)) => {
                        for au in extractor.flush() {
                            session_frames += 1;
                            total_h264_frames += 1;
                            let flags = if au.is_key_frame { FLAG_KEY_FRAME } else { 0 };
                            let pkt = build_binary_frame(
                                flags,
                                target_w,
                                target_h,
                                started.elapsed().as_millis() as u64,
                                &au.data,
                            );
                            let _ = on_frame.send(tauri::ipc::InvokeResponseBody::Raw(pkt));
                        }
                        break;
                    }
                    Some(Ok(n)) => {
                        for au in extractor.push(&buf[..n]) {
                            session_frames += 1;
                            total_h264_frames += 1;
                            let flags = if au.is_key_frame { FLAG_KEY_FRAME } else { 0 };
                            let pkt = build_binary_frame(
                                flags,
                                target_w,
                                target_h,
                                started.elapsed().as_millis() as u64,
                                &au.data,
                            );
                            if on_frame.send(tauri::ipc::InvokeResponseBody::Raw(pkt)).is_err() {
                                cancel_token.cancel();
                                break;
                            }
                        }
                    }
                    Some(Err(e))
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::ConnectionAborted
                                | std::io::ErrorKind::BrokenPipe
                                | std::io::ErrorKind::UnexpectedEof
                        ) =>
                    {
                        break;
                    }
                    Some(Err(_)) => {
                        break;
                    }
                }
            }

            if cancel_token.is_cancelled() {
                break;
            }

            if total_h264_frames == 0 {
                use_png = true;
                break;
            }

            if session_frames == 0 {
                tokio::select! {
                    _ = cancel_token.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_millis(250)) => {}
                }
            }
        }
    }

    if use_png && !cancel_token.is_cancelled() {
        let mut consecutive_errors: u32 = 0;

        while !cancel_token.is_cancelled() {
            let cap_res = tokio::select! {
                _ = cancel_token.cancelled() => break,
                res = run_exec_bytes(&serial, "screencap -p") => res,
            };

            match cap_res {
                Ok(bytes) if bytes.len() >= PNG_MAGIC.len() && &bytes[..8] == PNG_MAGIC => {
                    consecutive_errors = 0;
                    let pkt = build_binary_frame(
                        FLAG_KEY_FRAME | FLAG_PNG,
                        info.width,
                        info.height,
                        started.elapsed().as_millis() as u64,
                        &bytes,
                    );
                    if on_frame.send(tauri::ipc::InvokeResponseBody::Raw(pkt)).is_err() {
                        cancel_token.cancel();
                        break;
                    }
                }
                Ok(_) => {
                    consecutive_errors += 1;
                    if consecutive_errors >= 5 {
                        final_error = Some("screencap did not return valid PNG data".to_string());
                        break;
                    }
                    tokio::select! {
                        _ = cancel_token.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_millis(150)) => {}
                    }
                }
                Err(e) => {
                    consecutive_errors += 1;
                    if consecutive_errors >= 5 {
                        final_error = Some(e.to_string());
                        break;
                    }
                    tokio::select! {
                        _ = cancel_token.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_millis(200)) => {}
                    }
                }
            }
        }
    }

    let mut done_flags = FLAG_DONE;
    if use_png {
        done_flags |= FLAG_PNG;
    }
    let err_bytes: &[u8] = if let Some(ref err) = final_error {
        done_flags |= FLAG_ERROR;
        err.as_bytes()
    } else {
        &[]
    };
    let done_pkt = build_binary_frame(
        done_flags,
        if use_png { info.width } else { target_w },
        if use_png { info.height } else { target_h },
        started.elapsed().as_millis() as u64,
        err_bytes,
    );
    let _ = on_frame.send(tauri::ipc::InvokeResponseBody::Raw(done_pkt));
}

struct ControlSession {
    _daemon_stream: Option<TcpStream>,
    cmd_stream: TcpStream,
}

static CONTROL_MANAGER: OnceLock<Mutex<HashMap<String, ControlSession>>> = OnceLock::new();

fn control_manager() -> &'static Mutex<HashMap<String, ControlSession>> {
    CONTROL_MANAGER.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn connect_monkey_tcp(serial: &str) -> AppResult<TcpStream> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, "tcp:1080").await?;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

async fn ensure_control_session(serial: &str) -> AppResult<ControlSession> {
    if let Ok(cmd_stream) = connect_monkey_tcp(serial).await {
        return Ok(ControlSession {
            _daemon_stream: None,
            cmd_stream,
        });
    }

    let daemon_stream = open_shell_stream(serial, "monkey --port 1080").await?;
    for _ in 0..15 {
        tokio::time::sleep(Duration::from_millis(60)).await;
        if let Ok(cmd_stream) = connect_monkey_tcp(serial).await {
            return Ok(ControlSession {
                _daemon_stream: Some(daemon_stream),
                cmd_stream,
            });
        }
    }

    Err(AppError::Adb(
        "Timed out connecting to monkey --port 1080".into(),
    ))
}

async fn read_monkey_response_line(stream: &mut TcpStream) -> AppResult<String> {
    let mut acc = Vec::with_capacity(32);
    let mut tmp = [0u8; 64];
    loop {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Err(AppError::Adb("monkey control stream closed".into()));
        }
        acc.extend_from_slice(&tmp[..n]);
        if acc.contains(&b'\n') {
            break;
        }
        if acc.len() > 1024 {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&acc).into_owned())
}

async fn send_monkey_cmd(serial: &str, cmd_line: &str) -> AppResult<()> {
    let mut map = control_manager().lock().await;
    if !map.contains_key(serial) {
        let session = ensure_control_session(serial).await?;
        map.insert(serial.to_string(), session);
    }

    let res = {
        let session = map.get_mut(serial).expect("control session just inserted");
        let payload = format!("{}\n", cmd_line);
        tokio::time::timeout(Duration::from_millis(300), async {
            session.cmd_stream.write_all(payload.as_bytes()).await?;
            let resp = read_monkey_response_line(&mut session.cmd_stream).await?;
            if resp.trim_start().starts_with("ERROR") {
                return Err(AppError::Adb(format!("monkey error: {}", resp.trim())));
            }
            Ok(())
        })
        .await
    };

    match res {
        Ok(Ok(())) => Ok(()),
        Ok(Err(e)) => {
            map.remove(serial);
            Err(e)
        }
        Err(_) => {
            map.remove(serial);
            Err(AppError::Adb("monkey command timed out".into()))
        }
    }
}

pub async fn mirror_touch_event(serial: &str, action: &str, x: i32, y: i32) -> AppResult<()> {
    let cx = x.max(0);
    let cy = y.max(0);
    let cmd = match action {
        "down" => format!("touch down {} {}", cx, cy),
        "move" => format!("touch move {} {}", cx, cy),
        "up" => format!("touch up {} {}", cx, cy),
        "tap" => format!("tap {} {}", cx, cy),
        other => return Err(AppError::Other(format!("Unknown touch action: {}", other))),
    };

    match send_monkey_cmd(serial, &cmd).await {
        Ok(()) => Ok(()),
        Err(_) if action == "tap" => {
            let fallback = format!("input tap {} {}", cx, cy);
            run_shell(serial, &fallback, false).await?;
            Ok(())
        }
        Err(e) => Err(e),
    }
}

pub async fn mirror_type_text(serial: &str, text: &str) -> AppResult<()> {
    if text.is_empty() {
        return Ok(());
    }
    let sanitized = text.replace(['\r', '\n'], "");
    if sanitized.is_empty() {
        return Ok(());
    }
    if send_monkey_cmd(serial, &format!("type {}", sanitized))
        .await
        .is_ok()
    {
        return Ok(());
    }
    let escaped = sanitized.replace(' ', "%s").replace('\'', "'\\''");
    let fallback = format!("input text '{}'", escaped);
    run_shell(serial, &fallback, false).await?;
    Ok(())
}

pub async fn send_touch_tap(serial: &str, x: i32, y: i32) -> AppResult<()> {
    let cx = x.max(0);
    let cy = y.max(0);
    if send_monkey_cmd(serial, &format!("tap {} {}", cx, cy))
        .await
        .is_ok()
    {
        return Ok(());
    }
    let cmd = format!("input tap {} {}", cx, cy);
    run_shell(serial, &cmd, false).await?;
    Ok(())
}

pub async fn send_touch_swipe(
    serial: &str,
    x1: i32,
    y1: i32,
    x2: i32,
    y2: i32,
    duration_ms: u32,
) -> AppResult<()> {
    let dur = duration_ms.clamp(10, 10_000);
    let cmd = format!(
        "input swipe {} {} {} {} {}",
        x1.max(0),
        y1.max(0),
        x2.max(0),
        y2.max(0),
        dur
    );
    run_shell(serial, &cmd, false).await?;
    Ok(())
}

pub async fn send_key_event(serial: &str, key_code: i32) -> AppResult<()> {
    if send_monkey_cmd(serial, &format!("press {}", key_code))
        .await
        .is_ok()
    {
        return Ok(());
    }
    let cmd = format!("input keyevent {}", key_code);
    run_shell(serial, &cmd, false).await?;
    Ok(())
}

pub fn launch_scrcpy(serial: &str) -> AppResult<bool> {
    let mut cmd = StdCommand::new("scrcpy");
    cmd.arg("-s")
        .arg(serial)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    match cmd.spawn() {
        Ok(_child) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(AppError::Other(format!("Failed to launch scrcpy: {}", e))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_display_info_override_preferred() {
        let sample = "Physical size: 1440x3120\nOverride size: 1080x2340\nPhysical density: 560\nOverride density: 420\n  SurfaceOrientation: 1\n";
        let info = parse_display_info(sample);
        assert_eq!(
            info,
            DisplayInfo {
                width: 1080,
                height: 2340,
                density: 420,
                rotation: 1,
            }
        );
    }

    #[test]
    fn test_parse_display_info_defaults() {
        let info = parse_display_info("");
        assert_eq!(
            info,
            DisplayInfo {
                width: 1080,
                height: 2400,
                density: 420,
                rotation: 0,
            }
        );
    }

    #[test]
    fn test_compute_scaled_dimensions() {
        let (w, h) = compute_scaled_dimensions(1080, 2400, 1200);
        assert_eq!(h, 1200);
        assert_eq!(w % 16, 0);
        assert_eq!(h % 16, 0);
        assert!((w as i32 - 544).abs() <= 16);

        let (w2, h2) = compute_scaled_dimensions(1080, 2400, 0);
        assert_eq!(w2 % 16, 0);
        assert_eq!(h2 % 16, 0);
    }

    #[test]
    fn test_find_start_code_3_and_4_byte() {
        let data = [0xAA, 0x00, 0x00, 0x00, 0x01, 0x67, 0x00, 0x00, 0x01, 0x68];
        assert_eq!(find_start_code(&data, 0), Some((1, 4)));
        assert_eq!(find_start_code(&data, 5), Some((6, 3)));
        assert_eq!(find_start_code(&data, 9), None);
    }

    #[test]
    fn test_annex_b_sps_pps_idr_and_non_idr() {
        let mut ext = AnnexBExtractor::new();
        let mut stream = Vec::new();
        stream.extend_from_slice(&[0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1E]);
        stream.extend_from_slice(&[0x00, 0x00, 0x00, 0x01, 0x68, 0xCE, 0x3C, 0x80]);
        stream.extend_from_slice(&[0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21]);
        stream.extend_from_slice(&[0x00, 0x00, 0x01, 0x41, 0x9A, 0x01, 0x02]);
        stream.extend_from_slice(&[0x00, 0x00, 0x00, 0x01, 0x65, 0x11, 0x22]);

        let mut units = Vec::new();
        for b in stream.chunks(3) {
            units.extend(ext.push(b));
        }
        units.extend(ext.flush());

        assert_eq!(units.len(), 3);

        let u0 = units.first().unwrap();
        assert!(u0.is_key_frame);
        assert_eq!(
            u0.data,
            vec![
                0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1E,
                0x00, 0x00, 0x00, 0x01, 0x68, 0xCE, 0x3C, 0x80,
                0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21,
            ]
        );

        let u1 = units.get(1).unwrap();
        assert!(!u1.is_key_frame);
        assert_eq!(
            u1.data,
            vec![0x00, 0x00, 0x01, 0x41, 0x9A, 0x01, 0x02]
        );

        let u2 = units.get(2).unwrap();
        assert!(u2.is_key_frame);
        assert_eq!(
            u2.data,
            vec![
                0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1E,
                0x00, 0x00, 0x00, 0x01, 0x68, 0xCE, 0x3C, 0x80,
                0x00, 0x00, 0x00, 0x01, 0x65, 0x11, 0x22,
            ]
        );
    }

    #[test]
    fn test_build_binary_frame() {
        let payload = [0x00, 0x00, 0x00, 0x01, 0x65, 0x88];
        let pkt = build_binary_frame(FLAG_KEY_FRAME, 1080, 2400, 123_456, &payload);
        assert_eq!(pkt.len(), 17 + payload.len());
        assert_eq!(pkt[0], FLAG_KEY_FRAME);
        assert_eq!(u32::from_le_bytes(pkt[1..5].try_into().unwrap()), 1080);
        assert_eq!(u32::from_le_bytes(pkt[5..9].try_into().unwrap()), 2400);
        assert_eq!(u64::from_le_bytes(pkt[9..17].try_into().unwrap()), 123_456);
        assert_eq!(&pkt[17..], &payload);
    }
}
