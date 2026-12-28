use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufWriter};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::adb::mirror;
use crate::adb::protocol::{open_exec_stream, open_shell_stream, run_exec_bytes};
use crate::adb::shell::shell_escape;
use crate::adb::sync;
use crate::error::{AppError, AppResult};
use crate::models::DisplayInfo;
use crate::tasks::{ProgressReporter, TaskManager};

struct ActiveRecording {
    serial: String,
    remote_path: String,
    _stream: TcpStream,
}

static RECORDINGS: OnceLock<Mutex<HashMap<String, ActiveRecording>>> = OnceLock::new();

fn recordings_map() -> &'static Mutex<HashMap<String, ActiveRecording>> {
    RECORDINGS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Start an on-device MP4 screen recording via `screenrecord` and return its `record_id`.
pub async fn start_screen_record(
    serial: &str,
    max_size: u32,
    bit_rate_mbps: u32,
) -> AppResult<String> {
    let size_flag = if max_size > 0 {
        let info = mirror::get_display_info(serial)
            .await
            .unwrap_or(DisplayInfo {
                width: 1080,
                height: 2400,
                density: 420,
                rotation: 0,
            });
        let (w, h) = mirror::compute_scaled_dimensions(info.width, info.height, max_size);
        format!("--size {}x{}", w, h)
    } else {
        String::new()
    };

    let bps = (bit_rate_mbps.clamp(1, 32) as u64) * 1_000_000;
    let record_id = Uuid::new_v4().to_string();
    let remote_path = format!("/data/local/tmp/de_rec_{}.mp4", &record_id[..8]);

    let cmd = format!(
        "screenrecord --bit-rate {} --time-limit 180 {} {}",
        bps, size_flag, remote_path
    );
    let stream = open_shell_stream(serial, &cmd).await?;

    let mut guard = recordings_map().lock().await;
    guard.insert(
        record_id.clone(),
        ActiveRecording {
            serial: serial.to_string(),
            remote_path,
            _stream: stream,
        },
    );

    Ok(record_id)
}

/// Stop an active screen recording cleanly (`SIGINT` so `MediaMuxer` flushes the MP4 `moov` atom),
/// pull the `.mp4` to `local_dest_path` with task progress, and delete the temporary file on device.
pub async fn stop_screen_record(
    app: AppHandle,
    tasks: TaskManager,
    record_id: &str,
    local_dest_path: &str,
) -> AppResult<String> {
    let rec = {
        let mut guard = recordings_map().lock().await;
        guard.remove(record_id)
    }
    .ok_or_else(|| AppError::Other(format!("Active recording '{}' not found", record_id)))?;

    let task_id = Uuid::new_v4().to_string();
    let tid = task_id.clone();
    let dest = PathBuf::from(local_dest_path);

    tauri::async_runtime::spawn(async move {
        let cancel_token = tasks.register_task(&tid).await;
        let mut reporter = ProgressReporter::new(
            app,
            tid.clone(),
            "Saving screen recording".to_string(),
            0,
            1,
        );
        reporter.current_item = "Finalizing MP4 on device...".to_string();
        reporter.emit_running(true);

        let ActiveRecording {
            serial,
            remote_path,
            _stream,
        } = rec;

        // Send clean SIGINT so MediaMuxer writes the moov atom
        let kill_cmd = format!(
            "pkill -2 -f {} 2>/dev/null || killall -2 screenrecord 2>/dev/null",
            shell_escape(&remote_path)
        );
        let _ = run_exec_bytes(&serial, &kill_cmd).await;
        tokio::time::sleep(Duration::from_millis(600)).await;
        drop(_stream);

        let res: AppResult<()> = async {
            if cancel_token.is_cancelled() {
                return Err(AppError::Cancelled);
            }

            if let Ok(Some((_, size, _))) = sync::stat_sync(&serial, &remote_path).await {
                reporter.bytes_total = size;
            }
            reporter.current_item = dest
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "recording.mp4".into());
            reporter.emit_running(true);

            sync::pull_file_sync(&serial, &remote_path, &dest, &cancel_token, |delta| {
                reporter.bytes_done += delta;
                reporter.emit_running(false);
            })
            .await?;

            reporter.items_done = 1;
            Ok(())
        }
        .await;

        let _ = run_exec_bytes(&serial, &format!("rm -f {}", shell_escape(&remote_path))).await;

        match res {
            Ok(()) => reporter.emit_completed(),
            Err(AppError::Cancelled) => reporter.emit_cancelled(),
            Err(e) => reporter.emit_error(e.to_string()),
        }

        tasks.finish_task(&tid).await;
    });

    Ok(task_id)
}

/// Stream a zipped Android bugreport (`bugreportz -s`) directly into `local_dest_path`
/// with live byte/speed progress and cancellation support.
pub async fn capture_bugreport(
    app: AppHandle,
    tasks: TaskManager,
    serial: &str,
    local_dest_path: &str,
) -> AppResult<String> {
    let task_id = Uuid::new_v4().to_string();
    let tid = task_id.clone();
    let serial_owned = serial.to_string();
    let dest = PathBuf::from(local_dest_path);

    tauri::async_runtime::spawn(async move {
        let cancel_token = tasks.register_task(&tid).await;
        let mut reporter = ProgressReporter::new(
            app,
            tid.clone(),
            "Capturing bugreport (.zip)".to_string(),
            0,
            1,
        );
        reporter.current_item = "Running bugreportz -s on device...".to_string();
        reporter.emit_running(true);

        let res: AppResult<()> = async {
            if let Some(parent) = dest.parent() {
                if !parent.as_os_str().is_empty() {
                    tokio::fs::create_dir_all(parent).await?;
                }
            }

            let mut stream = open_exec_stream(&serial_owned, "bugreportz -s").await?;
            let file = tokio::fs::File::create(&dest).await?;
            let mut writer = BufWriter::with_capacity(64 * 1024, file);
            let mut buf = vec![0u8; 32 * 1024];

            reporter.current_item = dest
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "bugreport.zip".into());
            reporter.emit_running(true);

            loop {
                tokio::select! {
                    _ = cancel_token.cancelled() => {
                        drop(writer);
                        let _ = tokio::fs::remove_file(&dest).await;
                        return Err(AppError::Cancelled);
                    }
                    read_res = stream.read(&mut buf) => {
                        match read_res {
                            Ok(0) => break,
                            Ok(n) => {
                                writer.write_all(&buf[..n]).await?;
                                reporter.bytes_done += n as u64;
                                reporter.emit_running(false);
                            }
                            Err(e) if matches!(
                                e.kind(),
                                std::io::ErrorKind::ConnectionReset
                                    | std::io::ErrorKind::ConnectionAborted
                                    | std::io::ErrorKind::BrokenPipe
                                    | std::io::ErrorKind::UnexpectedEof
                            ) => {
                                break;
                            }
                            Err(e) => return Err(AppError::Io(e)),
                        }
                    }
                }
            }

            writer.flush().await?;
            reporter.items_done = 1;
            Ok(())
        }
        .await;

        match res {
            Ok(()) => reporter.emit_completed(),
            Err(AppError::Cancelled) => reporter.emit_cancelled(),
            Err(e) => reporter.emit_error(e.to_string()),
        }

        tasks.finish_task(&tid).await;
    });

    Ok(task_id)
}

/// Pull the latest ANR trace from dropbox (`data_app_anr`), falling back to `/data/anr`.
pub async fn pull_latest_anr(serial: &str) -> AppResult<String> {
    let dropbox_bytes = run_exec_bytes(
        serial,
        "dumpsys dropbox --print data_app_anr 2>/dev/null | tail -n 350",
    )
    .await
    .unwrap_or_default();
    let dropbox = String::from_utf8_lossy(&dropbox_bytes);

    if !dropbox.trim().is_empty() {
        return Ok(dropbox.replace('\r', ""));
    }

    let latest_bytes = run_exec_bytes(serial, "ls -t /data/anr 2>/dev/null | head -n 1")
        .await
        .unwrap_or_default();
    let latest_file = String::from_utf8_lossy(&latest_bytes);
    let latest_name = latest_file.trim();
    if !latest_name.is_empty() {
        let full_path = format!("/data/anr/{}", latest_name);
        let content_bytes = run_exec_bytes(
            serial,
            &format!("head -n 350 -- {} 2>/dev/null", shell_escape(&full_path)),
        )
        .await
        .unwrap_or_default();
        let content = String::from_utf8_lossy(&content_bytes);
        if !content.trim().is_empty() {
            return Ok(format!(
                "=== {} ===\n{}",
                full_path,
                content.replace('\r', "")
            ));
        }
    }

    Ok("No ANR traces found on this device (checked dropbox data_app_anr and /data/anr).".into())
}
