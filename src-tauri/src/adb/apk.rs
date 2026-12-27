use std::fs::File;
use std::path::{Component, Path, PathBuf};
use tauri::AppHandle;
use tokio::process::Command;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::adb::protocol::configure_no_window;
use crate::adb::shell::create_folder;
use crate::adb::sync::push_file_sync;
use crate::error::{AppError, AppResult};
use crate::tasks::{ProgressReporter, TaskManager};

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

    let res = run_adb_install_cmd(&serial, &["install", "-r", &local_path], &cancel_token).await;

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
    reporter.items_total = 1 + obbs.len() as u64;
    reporter.current_item = format!("Installing {} APK(s)...", apks.len());
    reporter.emit_running(true);

    let mut args: Vec<String> = Vec::with_capacity(apks.len() + 2);
    if apks.len() > 1 {
        args.push("install-multiple".into());
    } else {
        args.push("install".into());
    }
    args.push("-r".into());
    for apk in &apks {
        args.push(apk.to_string_lossy().into_owned());
    }
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    run_adb_install_cmd(serial, &arg_refs, cancel_token).await?;

    reporter.bytes_done = apk_total_bytes;
    reporter.items_done = 1;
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

async fn run_adb_install_cmd(
    serial: &str,
    args: &[&str],
    cancel_token: &CancellationToken,
) -> AppResult<()> {
    let mut cmd = Command::new("adb");
    cmd.arg("-s").arg(serial).args(args);
    configure_no_window(&mut cmd);
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::Adb(format!("Failed to launch `adb install`: {}", e)))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut out, &mut buf).await;
        }
        buf
    });
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut err) = stderr_pipe {
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut err, &mut buf).await;
        }
        buf
    });

    let status = tokio::select! {
        _ = cancel_token.cancelled() => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stdout_task.abort();
            stderr_task.abort();
            return Err(AppError::Cancelled);
        }
        res = child.wait() => {
            res.map_err(|e| AppError::Adb(format!("Failed waiting for `adb install`: {}", e)))?
        }
    };

    let stdout_bytes = stdout_task.await.unwrap_or_default();
    let stderr_bytes = stderr_task.await.unwrap_or_default();

    let stdout = String::from_utf8_lossy(&stdout_bytes);
    let stderr = String::from_utf8_lossy(&stderr_bytes);
    if !status.success() || stderr.contains("Failure [") || stdout.contains("Failure [") {
        let msg = format!("{} {}", stdout.trim(), stderr.trim()).trim().to_string();
        return Err(AppError::Adb(if msg.is_empty() {
            "APK installation failed".into()
        } else {
            msg
        }));
    }

    Ok(())
}
