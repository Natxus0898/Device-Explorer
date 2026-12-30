use std::fs::File;
use std::path::{Component, Path, PathBuf};
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufWriter};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::adb::protocol::{open_exec_stream, read_to_end_graceful, run_exec_bytes};
use crate::adb::shell::{create_folder, shell_escape};
use crate::adb::sync::push_file_sync;
use crate::error::{AppError, AppResult};
use crate::tasks::{ProgressReporter, TaskManager};

const APK_STREAM_CHUNK: usize = 256 * 1024;

pub async fn run_install_apk(
    app: AppHandle,
    tasks: TaskManager,
    task_id: String,
    serial: String,
    local_path: String,
) {
    let file_name = Path::new(&local_path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| local_path.clone());
    let file_size = tokio::fs::metadata(&local_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);

    let cancel_token = tasks.register_task(&task_id).await;
    let mut reporter = ProgressReporter::new(
        app,
        task_id.clone(),
        format!("Installing {}", file_name),
        file_size,
        1,
    );
    reporter.current_item = file_name.clone();
    reporter.emit_running(true);

    let res = install_single_apk_stream(&serial, Path::new(&local_path), &cancel_token, |delta| {
        reporter.bytes_done += delta;
        reporter.emit_running(false);
    })
    .await;

    match res {
        Ok(()) => {
            reporter.bytes_done = file_size;
            reporter.items_done = 1;
            reporter.emit_completed();
        }
        Err(AppError::Cancelled) => reporter.emit_cancelled(),
        Err(e) => reporter.emit_error(e.to_string()),
    }

    tasks.finish_task(&task_id).await;
}

pub async fn run_install_remote_apk(
    app: AppHandle,
    tasks: TaskManager,
    task_id: String,
    serial: String,
    remote_path: String,
) {
    let file_name = remote_path
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(&remote_path)
        .to_string();

    let cancel_token = tasks.register_task(&task_id).await;
    let mut reporter = ProgressReporter::new(
        app,
        task_id.clone(),
        format!("Installing {}", file_name),
        1,
        1,
    );
    reporter.current_item = file_name;
    reporter.emit_running(true);

    let res = install_remote_apk_inner(&serial, &remote_path, &cancel_token).await;

    match res {
        Ok(()) => {
            reporter.bytes_done = 1;
            reporter.items_done = 1;
            reporter.emit_completed();
        }
        Err(AppError::Cancelled) => reporter.emit_cancelled(),
        Err(e) => reporter.emit_error(e.to_string()),
    }

    tasks.finish_task(&task_id).await;
}

async fn install_remote_apk_inner(
    serial: &str,
    remote_path: &str,
    cancel_token: &CancellationToken,
) -> AppResult<()> {
    let escaped = shell_escape(remote_path);
    let cmd = format!("cmd package install -r {} 2>&1", escaped);
    let out_bytes = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
        res = run_exec_bytes(serial, &cmd) => res?,
    };
    let out = String::from_utf8_lossy(&out_bytes);
    if verify_pm_success(&out, "Remote APK installation").is_ok() {
        return Ok(());
    }
    if out.to_ascii_lowercase().contains("not found") {
        let fallback_cmd = format!("pm install -r {} 2>&1", escaped);
        let fallback_bytes = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            res = run_exec_bytes(serial, &fallback_cmd) => res?,
        };
        let fallback_out = String::from_utf8_lossy(&fallback_bytes);
        return verify_pm_success(&fallback_out, "Remote APK installation");
    }
    verify_pm_success(&out, "Remote APK installation")
}

pub async fn run_install_xapk(
    app: AppHandle,
    tasks: TaskManager,
    task_id: String,
    serial: String,
    local_path: String,
) {
    let file_name = Path::new(&local_path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| local_path.clone());

    let cancel_token = tasks.register_task(&task_id).await;
    let mut reporter = ProgressReporter::new(
        app,
        task_id.clone(),
        format!("Installing XAPK {}", file_name),
        100,
        1,
    );
    reporter.current_item = "Extracting XAPK archive...".to_string();
    reporter.emit_running(true);

    let temp_dir = std::env::temp_dir().join(format!("de-xapk-{}", Uuid::new_v4().simple()));
    let res = install_xapk_inner(
        &serial,
        Path::new(&local_path),
        &temp_dir,
        &cancel_token,
        &mut reporter,
    )
    .await;

    let _ = tokio::fs::remove_dir_all(&temp_dir).await;

    match res {
        Ok(()) => reporter.emit_completed(),
        Err(AppError::Cancelled) => reporter.emit_cancelled(),
        Err(e) => reporter.emit_error(e.to_string()),
    }

    tasks.finish_task(&task_id).await;
}

async fn install_xapk_inner(
    serial: &str,
    xapk_path: &Path,
    temp_dir: &Path,
    cancel_token: &CancellationToken,
    reporter: &mut ProgressReporter,
) -> AppResult<()> {
    let xapk_owned = xapk_path.to_path_buf();
    let temp_owned = temp_dir.to_path_buf();

    let (apks, obbs, package_name) = tokio::task::spawn_blocking(move || {
        extract_xapk_safely(&xapk_owned, &temp_owned)
    })
    .await
    .map_err(|e| AppError::Other(format!("XAPK extract join error: {}", e)))??;

    if cancel_token.is_cancelled() {
        return Err(AppError::Cancelled);
    }

    if apks.is_empty() {
        return Err(AppError::Other("No .apk files found inside XAPK archive".into()));
    }

    let obb_total_bytes: u64 = obbs
        .iter()
        .filter_map(|p| std::fs::metadata(p).ok().map(|m| m.len()))
        .sum();
    let apk_total_bytes: u64 = apks
        .iter()
        .filter_map(|p| std::fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    reporter.bytes_total = apk_total_bytes.saturating_add(obb_total_bytes).max(1);
    reporter.items_total = apks.len() as u64 + obbs.len() as u64;
    reporter.current_item = format!("Creating install session for {} APK(s)...", apks.len());
    reporter.emit_running(true);

    let create_bytes = run_exec_bytes(serial, "cmd package install-create -r 2>&1").await?;
    let create_out = String::from_utf8_lossy(&create_bytes);
    let session_id = parse_install_session_id(&create_out)?;

    let session_res: AppResult<()> = async {
        for (idx, apk_path) in apks.iter().enumerate() {
            if cancel_token.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let apk_name = apk_path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| format!("split_{}.apk", idx));
            reporter.current_item = format!("Streaming {}...", apk_name);
            reporter.emit_running(true);

            let apk_size = tokio::fs::metadata(apk_path).await?.len();
            let write_cmd = format!(
                "cmd package install-write -S {} {} split_{}.apk - 2>&1",
                apk_size, session_id, idx
            );
            let out = stream_file_to_exec(
                serial,
                &write_cmd,
                apk_path,
                apk_size,
                cancel_token,
                |delta| {
                    reporter.bytes_done += delta;
                    reporter.emit_running(false);
                },
            )
            .await?;
            verify_pm_success(&out, &format!("install-write ({})", apk_name))?;

            reporter.items_done += 1;
            reporter.emit_running(true);
        }

        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }

        reporter.current_item = "Committing APK install session...".to_string();
        reporter.emit_running(true);
        let commit_bytes = run_exec_bytes(
            serial,
            &format!("cmd package install-commit {} 2>&1", session_id),
        )
        .await?;
        let commit_out = String::from_utf8_lossy(&commit_bytes);
        verify_pm_success(&commit_out, "install-commit")?;
        Ok(())
    }
    .await;

    if session_res.is_err() {
        let _ = run_exec_bytes(
            serial,
            &format!("cmd package install-abandon {} 2>&1", session_id),
        )
        .await;
        return session_res;
    }

    reporter.bytes_done = apk_total_bytes;
    reporter.emit_running(true);

    if !obbs.is_empty() {
        let pkg = package_name.unwrap_or_else(|| {
            obbs[0]
                .parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        });
        if pkg.is_empty() {
            return Err(AppError::Other(
                "XAPK contains OBB files but package_name could not be determined".into(),
            ));
        }

        let remote_obb_dir = format!("/sdcard/Android/obb/{}", pkg);
        create_folder(serial, &remote_obb_dir, false).await?;

        for obb in &obbs {
            if cancel_token.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let obb_name = obb
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "main.obb".into());
            let remote_obb = format!("{}/{}", remote_obb_dir, obb_name);
            reporter.current_item = format!("Pushing OBB: {}", obb_name);
            reporter.emit_running(true);

            push_file_sync(serial, obb, &remote_obb, 0o644, cancel_token, |delta| {
                reporter.bytes_done += delta;
                reporter.emit_running(false);
            })
            .await?;

            reporter.items_done += 1;
            reporter.emit_running(true);
        }
    }

    Ok(())
}

fn extract_xapk_safely(
    xapk_path: &Path,
    dest_dir: &Path,
) -> AppResult<(Vec<PathBuf>, Vec<PathBuf>, Option<String>)> {
    std::fs::create_dir_all(dest_dir)?;
    let file = File::open(xapk_path)?;
    let mut archive = zip::ZipArchive::new(file)?;

    let mut apks: Vec<PathBuf> = Vec::new();
    let mut obbs: Vec<PathBuf> = Vec::new();
    let mut package_name: Option<String> = None;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err(AppError::Other(format!(
                "Unsafe path in XAPK archive: {}",
                entry.name()
            )));
        };

        if enclosed
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
        {
            return Err(AppError::Other(format!(
                "Path traversal detected in XAPK archive: {}",
                entry.name()
            )));
        }

        let out_path = dest_dir.join(&enclosed);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)?;
            continue;
        }
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let out_file = File::create(&out_path)?;
        let mut writer = std::io::BufWriter::with_capacity(256 * 1024, out_file);
        std::io::copy(&mut entry, &mut writer)?;
        std::io::Write::flush(&mut writer)?;
        drop(writer);

        let lower_name = enclosed
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();

        if lower_name == "manifest.json" {
            if let Ok(text) = std::fs::read_to_string(&out_path) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                    if let Some(pkg) = val.get("package_name").and_then(|v| v.as_str()) {
                        package_name = Some(pkg.to_string());
                    }
                }
            }
        } else if lower_name.ends_with(".apk") {
            apks.push(out_path);
        } else if lower_name.ends_with(".obb") {
            obbs.push(out_path);
        }
    }

    apks.sort_by_key(|p| {
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if name == "base.apk" {
            (0, name)
        } else {
            (1, name)
        }
    });

    Ok((apks, obbs, package_name))
}

/// Stream a single `.apk` directly into `cmd package install -r -S <size>` over binary-clean `exec:`,
/// automatically retrying once with `pm install -r -S <size>` on ROMs without `/system/bin/cmd`.
async fn install_single_apk_stream<F>(
    serial: &str,
    local_path: &Path,
    cancel_token: &CancellationToken,
    mut on_progress: F,
) -> AppResult<()>
where
    F: FnMut(u64),
{
    let file_size = tokio::fs::metadata(local_path).await?.len();
    let cmd = format!("cmd package install -r -S {} 2>&1", file_size);
    let out = stream_file_to_exec(
        serial,
        &cmd,
        local_path,
        file_size,
        cancel_token,
        &mut on_progress,
    )
    .await?;
    if verify_pm_success(&out, "APK installation").is_ok() {
        return Ok(());
    }
    if out.to_ascii_lowercase().contains("not found") {
        let fallback_cmd = format!("pm install -r -S {} 2>&1", file_size);
        let fallback_out = stream_file_to_exec(
            serial,
            &fallback_cmd,
            local_path,
            file_size,
            cancel_token,
            &mut on_progress,
        )
        .await?;
        return verify_pm_success(&fallback_out, "APK installation");
    }
    verify_pm_success(&out, "APK installation")
}

/// Stream `file_size` bytes from `local_path` into an `exec:` command's stdin in 256 KB chunks,
/// emitting live byte progress, then read and return the command's combined stdout/stderr.
async fn stream_file_to_exec<F>(
    serial: &str,
    cmd: &str,
    local_path: &Path,
    file_size: u64,
    cancel_token: &CancellationToken,
    mut on_progress: F,
) -> AppResult<String>
where
    F: FnMut(u64),
{
    let mut file = tokio::fs::File::open(local_path).await?;
    let raw_stream = open_exec_stream(serial, cmd).await?;
    let mut writer = BufWriter::with_capacity(APK_STREAM_CHUNK, raw_stream);
    let mut buf = vec![0u8; APK_STREAM_CHUNK];
    let mut total: u64 = 0;

    while total < file_size {
        let to_read = ((file_size - total) as usize).min(buf.len());
        let n = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            res = file.read(&mut buf[..to_read]) => res?,
        };
        if n == 0 {
            return Err(AppError::Adb(format!(
                "APK file '{}' shrank during streaming (expected {} bytes, read {})",
                local_path.display(),
                file_size,
                total
            )));
        }
        tokio::select! {
            biased;
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            res = writer.write_all(&buf[..n]) => res?,
        }
        total += n as u64;
        on_progress(n as u64);
    }

    tokio::select! {
        biased;
        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
        res = writer.flush() => res?,
    }

    let mut raw = writer.into_inner();
    let out_bytes = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
        res = read_to_end_graceful(&mut raw) => res?,
    };
    Ok(String::from_utf8_lossy(&out_bytes).into_owned())
}

fn verify_pm_success(output: &str, context: &str) -> AppResult<()> {
    let trimmed = output.trim();
    if trimmed.contains("Success") && !trimmed.contains("Failure [") {
        Ok(())
    } else {
        Err(AppError::Adb(if trimmed.is_empty() {
            format!("{} failed (empty device response)", context)
        } else {
            trimmed.to_string()
        }))
    }
}

/// Parse the numeric install session ID from `cmd package install-create` output,
/// e.g. `Success: created install session [12345]`.
pub(crate) fn parse_install_session_id(output: &str) -> AppResult<u64> {
    let trimmed = output.trim();
    if let Some(open) = trimmed.find('[') {
        if let Some(close_rel) = trimmed[open + 1..].find(']') {
            let inside = trimmed[open + 1..open + 1 + close_rel].trim();
            if let Ok(id) = inside.parse::<u64>() {
                return Ok(id);
            }
        }
    }
    Err(AppError::Adb(if trimmed.is_empty() {
        "Failed to create APK install session (empty device response)".into()
    } else {
        format!("Failed to parse APK install session ID: {}", trimmed)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_install_session_id() {
        assert_eq!(
            parse_install_session_id("Success: created install session [12345]\n").unwrap(),
            12345
        );
        assert_eq!(
            parse_install_session_id("Success: created install session [ 987654321 ]").unwrap(),
            987654321
        );
        assert!(parse_install_session_id("Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]").is_err());
        assert!(parse_install_session_id("").is_err());
    }
}
