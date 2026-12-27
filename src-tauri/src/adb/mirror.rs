use std::process::{Command as StdCommand, Stdio};
use std::time::{Duration, Instant};

use base64::Engine as _;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
use crate::adb::protocol::CREATE_NO_WINDOW;
use crate::adb::protocol::{open_exec_stream, run_exec_bytes};
use crate::adb::shell::run_shell;
use crate::error::{AppError, AppResult};
use crate::models::{DisplayInfo, MirrorFrameEvent};

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

pub async fn get_display_info(serial: &str) -> AppResult<DisplayInfo> {
    let raw = run_shell(
        serial,
        "wm size; wm density; dumpsys input 2>/dev/null | grep SurfaceOrientation | head -n 1",
        false,
    )
    .await?;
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

        if first_pos > 0 {
            self.buf.drain(..first_pos);
        }

        let mut sc_len = first_len;
        loop {
            let search_from = sc_len;
            let Some((next_pos, next_sc_len)) = find_start_code(&self.buf, search_from) else {
                break;
            };

            let nal: Vec<u8> = self.buf.drain(..next_pos).collect();
            if let Some(au) = self.process_nal(nal, sc_len) {
                units.push(au);
            }
            sc_len = next_sc_len;
        }

        units
    }

    pub fn flush(&mut self) -> Vec<H264AccessUnit> {
        let mut units = Vec::new();
        if let Some((pos, sc_len)) = find_start_code(&self.buf, 0) {
            if pos > 0 {
                self.buf.drain(..pos);
            }
            if self.buf.len() > sc_len {
                let nal = std::mem::take(&mut self.buf);
                if let Some(au) = self.process_nal(nal, sc_len) {
                    units.push(au);
                }
            }
        }
        self.buf.clear();
        units
    }

    fn process_nal(&mut self, nal: Vec<u8>, start_code_len: usize) -> Option<H264AccessUnit> {
        if nal.len() <= start_code_len {
            return None;
        }
        let nal_type = nal[start_code_len] & 0x1F;
        match nal_type {
            7 => {
                self.cached_sps = Some(nal.clone());
                self.pending_prefix.extend_from_slice(&nal);
                None
            }
            8 => {
                self.cached_pps = Some(nal.clone());
                self.pending_prefix.extend_from_slice(&nal);
                None
            }
            6 | 9 => {
                self.pending_prefix.extend_from_slice(&nal);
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
                data.extend_from_slice(&nal);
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
                data.extend_from_slice(&nal);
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

pub async fn send_touch_tap(serial: &str, x: i32, y: i32) -> AppResult<()> {
    let cmd = format!("input tap {} {}", x.max(0), y.max(0));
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
}
