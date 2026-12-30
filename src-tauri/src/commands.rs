use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};
use base64::Engine as _;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use walkdir::WalkDir;

use crate::adb::{
    apk, app_meta, capture, cleaner, ddms, devices, devtools, layout, mirror, profiler, shell,
    snapshot, sync, tunnels,
};
use crate::error::{AppError, AppResult};
use crate::journal;
use crate::models::{
    ActiveAppWindow, AppCleanerScanResponse, AppPreviewInfo, AppSettings, BookmarkData,
    CleanerAction, CleanerActionItemResult, CleanerBatchItem, ConflictAction, ConflictItem,
    DashboardInfo,
    DdmsProcessInfo, DeviceCapabilities, DeviceInfo, DeviceJournalEntry, DisplayInfo, FileEntry,
    FilePreviewKind, FilePreviewResponse, GfxInfoSummary, IntentRequest, LayoutCaptureResponse,
    LayoutNode, LintHit, ListDirResponse, MdnsServiceInfo, MemInfoSummary, PackageDetails,
    PackageInfo, PackagePermission, ProcessMetric, SavedWirelessEndpoint, ScreenshotResponse,
    ShellCommandResult, SnapshotDetail, SnapshotMeta, TunnelEntry, UploadPlanItem,
};
use crate::storage;
use crate::tasks::{ProgressReporter, TaskManager};

async fn list_directory_fast(
    serial: &str,
    path: &str,
    use_root: bool,
) -> AppResult<Vec<FileEntry>> {
    if use_root || path == "/" {
        return shell::list_directory_shell(serial, path, use_root).await;
    }

    // Trust native binary `sync:LIST` directly (~25ms) without a redundant `shell ls -la` round-trip.
    match sync::list_directory_sync(serial, path).await {
        Ok(entries) => Ok(entries),
        Err(_) => shell::list_directory_shell(serial, path, false).await,
    }
}

#[tauri::command]
pub async fn list_devices() -> Result<Vec<DeviceInfo>, String> {
    devices::list_devices().await.map_err(Into::into)
}

#[tauri::command]
pub async fn enable_root(serial: String) -> Result<bool, String> {
    shell::enable_root(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn list_directory(
    serial: String,
    path: String,
    use_root: bool,
) -> Result<ListDirResponse, String> {
    let started = Instant::now();
    let entries = list_directory_fast(&serial, &path, use_root)
        .await
        .map_err(String::from)?;
    let elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(ListDirResponse {
        path,
        entries,
        elapsed_ms,
        used_root: use_root,
    })
}

#[tauri::command]
pub async fn path_exists(serial: String, path: String, use_root: bool) -> Result<bool, String> {
    if !use_root {
        if let Ok(stat) = sync::stat_sync(&serial, &path).await {
            return Ok(stat.is_some());
        }
    }
    shell::path_exists(&serial, &path, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn create_file(serial: String, path: String, use_root: bool) -> Result<(), String> {
    shell::create_file(&serial, &path, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn create_folder(serial: String, path: String, use_root: bool) -> Result<(), String> {
    shell::create_folder(&serial, &path, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn delete_items(
    serial: String,
    paths: Vec<String>,
    use_root: bool,
) -> Result<(), String> {
    shell::delete_items(&serial, &paths, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn rename_item(
    serial: String,
    old_path: String,
    new_path: String,
    use_root: bool,
) -> Result<(), String> {
    shell::rename_item(&serial, &old_path, &new_path, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn batch_rename(
    serial: String,
    renames: Vec<(String, String)>,
    use_root: bool,
) -> Result<(), String> {
    shell::batch_rename(&serial, &renames, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn copy_on_device(
    serial: String,
    sources: Vec<String>,
    dest_dir: String,
    use_root: bool,
) -> Result<(), String> {
    shell::copy_on_device(&serial, &sources, &dest_dir, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn move_on_device(
    serial: String,
    sources: Vec<String>,
    dest_dir: String,
    use_root: bool,
) -> Result<(), String> {
    shell::move_on_device(&serial, &sources, &dest_dir, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn inspect_upload_conflicts(
    serial: String,
    local_paths: Vec<String>,
    remote_dest_dir: String,
    use_root: bool,
) -> Result<Vec<ConflictItem>, String> {
    let remote_entries = list_directory_fast(&serial, &remote_dest_dir, use_root)
        .await
        .unwrap_or_default();
    let remote_map: HashMap<String, FileEntry> = remote_entries
        .into_iter()
        .map(|e| (e.name.clone(), e))
        .collect();

    tokio::task::spawn_blocking(move || {
        let mut conflicts = Vec::new();
        for local_str in local_paths {
            let local = Path::new(&local_str);
            let Some(name_os) = local.file_name() else {
                continue;
            };
            let name = name_os.to_string_lossy().into_owned();
            if let Some(remote_entry) = remote_map.get(&name) {
                let meta = std::fs::metadata(local).ok();
                let local_size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                let local_modified = meta
                    .as_ref()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);

                conflicts.push(ConflictItem {
                    local_path: local_str,
                    remote_path: sync::join_remote_path(&remote_dest_dir, &name),
                    name,
                    is_dir,
                    local_size,
                    local_modified,
                    remote_size: remote_entry.size,
                    remote_modified: remote_entry.modified,
                });
            }
        }
        conflicts
    })
    .await
    .map_err(|e| format!("Conflict inspection join error: {}", e))
}

#[tauri::command]
pub async fn upload_items(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    local_paths: Vec<String>,
    remote_dest_dir: String,
    plan: Vec<UploadPlanItem>,
    use_root: bool,
) -> Result<String, String> {
    let task_id = Uuid::new_v4().to_string();
    let tasks_clone = tasks.inner().clone();
    let tid = task_id.clone();

    tauri::async_runtime::spawn(async move {
        run_upload_task(
            app,
            tasks_clone,
            tid,
            serial,
            local_paths,
            remote_dest_dir,
            plan,
            use_root,
        )
        .await;
    });

    Ok(task_id)
}

#[allow(clippy::too_many_arguments)]
async fn run_upload_task(
    app: AppHandle,
    tasks: TaskManager,
    task_id: String,
    serial: String,
    local_paths: Vec<String>,
    remote_dest_dir: String,
    plan: Vec<UploadPlanItem>,
    use_root: bool,
) {
    let cancel_token = tasks.register_task(&task_id).await;
    let label = format!("Uploading {} item(s)", local_paths.len());
    let mut reporter = ProgressReporter::new(app, task_id.clone(), label, 0, 0);
    reporter.current_item = "Scanning local files...".to_string();
    reporter.emit_running(true);

    let res = upload_items_inner(
        &serial,
        &local_paths,
        &remote_dest_dir,
        &plan,
        use_root,
        &cancel_token,
        &mut reporter,
    )
    .await;

    match res {
        Ok(()) => reporter.emit_completed(),
        Err(AppError::Cancelled) => reporter.emit_cancelled(),
        Err(e) => reporter.emit_error(e.to_string()),
    }

    tasks.finish_task(&task_id).await;
}

fn split_name_ext(name: &str) -> (&str, &str) {
    if let Some(idx) = name.rfind('.') {
        if idx > 0 {
            return (&name[..idx], &name[idx..]);
        }
    }
    (name, "")
}

async fn make_unique_remote_rename_target(
    serial: &str,
    remote_path: &str,
    use_root: bool,
) -> String {
    let (parent, name) = remote_path
        .rsplit_once('/')
        .map(|(p, n)| (if p.is_empty() { "/" } else { p }, n))
        .unwrap_or(("/", remote_path));
    let (stem, ext) = split_name_ext(name);

    let existing: HashSet<String> = list_directory_fast(serial, parent, use_root)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|e| e.name)
        .collect();

    for n in 1..10_000 {
        let candidate = format!("{} ({}){}", stem, n, ext);
        if !existing.contains(&candidate) {
            return sync::join_remote_path(parent, &candidate);
        }
    }
    sync::join_remote_path(
        parent,
        &format!("{} ({}){}", stem, Uuid::new_v4().simple(), ext),
    )
}

async fn upload_items_inner(
    serial: &str,
    local_paths: &[String],
    remote_dest_dir: &str,
    plan: &[UploadPlanItem],
    use_root: bool,
    cancel_token: &CancellationToken,
    reporter: &mut ProgressReporter,
) -> AppResult<()> {
    let mut action_by_local: HashMap<String, ConflictAction> = HashMap::new();
    let mut action_by_remote: HashMap<String, ConflictAction> = HashMap::new();
    for item in plan {
        action_by_local.insert(item.local_path.clone(), item.action);
        action_by_remote.insert(item.remote_path.clone(), item.action);
    }

    let local_paths_owned = local_paths.to_vec();
    let remote_dest_owned = remote_dest_dir.to_string();
    let cancel_for_scan = cancel_token.clone();

    let (rel_dirs, tar_files, targets_to_rename) = tokio::task::spawn_blocking(move || {
        let mut rel_dirs: Vec<String> = Vec::new();
        let mut dir_set: HashSet<String> = HashSet::new();
        let mut tar_files: Vec<sync::TarUploadFile> = Vec::new();
        let mut targets_to_rename: Vec<String> = Vec::new();

        let mtime_secs = |meta: &std::fs::Metadata| -> u64 {
            meta.modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0)
        };

        for local_str in &local_paths_owned {
            if cancel_for_scan.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let local_root = Path::new(local_str);
            if !local_root.exists() {
                continue;
            }
            let root_name = local_root
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "item".into());
            let target_root = sync::join_remote_path(&remote_dest_owned, &root_name);

            let action = action_by_local
                .get(local_str)
                .or_else(|| action_by_remote.get(&target_root))
                .copied()
                .unwrap_or(ConflictAction::Overwrite);

            if action == ConflictAction::Skip {
                continue;
            }

            if action == ConflictAction::Rename {
                targets_to_rename.push(target_root.clone());
            }

            if local_root.is_dir() {
                if dir_set.insert(root_name.clone()) {
                    rel_dirs.push(root_name.clone());
                }
                for entry in WalkDir::new(local_root).into_iter().filter_map(|e| e.ok()) {
                    if cancel_for_scan.is_cancelled() {
                        return Err(AppError::Cancelled);
                    }
                    let p = entry.path();
                    if p == local_root {
                        continue;
                    }
                    let rel = p.strip_prefix(local_root).unwrap_or(p);
                    let rel_posix = rel
                        .components()
                        .map(|c| c.as_os_str().to_string_lossy().into_owned())
                        .collect::<Vec<_>>()
                        .join("/");
                    let rel_from_dest = format!("{}/{}", root_name, rel_posix);

                    if entry.file_type().is_dir() {
                        if dir_set.insert(rel_from_dest.clone()) {
                            rel_dirs.push(rel_from_dest);
                        }
                    } else if entry.file_type().is_file() {
                        let (size, mtime) = entry
                            .metadata()
                            .map(|m| (m.len(), mtime_secs(&m)))
                            .unwrap_or((0, 0));
                        tar_files.push(sync::TarUploadFile {
                            local_path: p.to_path_buf(),
                            rel_path: rel_from_dest,
                            size,
                            mtime,
                        });
                    }
                }
            } else if local_root.is_file() {
                let (size, mtime) = std::fs::metadata(local_root)
                    .map(|m| (m.len(), mtime_secs(&m)))
                    .unwrap_or((0, 0));
                tar_files.push(sync::TarUploadFile {
                    local_path: local_root.to_path_buf(),
                    rel_path: root_name,
                    size,
                    mtime,
                });
            }
        }

        Ok((rel_dirs, tar_files, targets_to_rename))
    })
    .await
    .map_err(|e| AppError::Other(format!("Upload scan join error: {}", e)))??;

    let mut renames_before_push: Vec<(String, String)> = Vec::with_capacity(targets_to_rename.len());
    for target_root in targets_to_rename {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let renamed = make_unique_remote_rename_target(serial, &target_root, use_root).await;
        renames_before_push.push((target_root, renamed));
    }

    for (old_p, new_p) in &renames_before_push {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        shell::rename_item(serial, old_p, new_p, use_root).await?;
    }

    if rel_dirs.is_empty() && tar_files.is_empty() {
        return Ok(());
    }

    let total_bytes: u64 = tar_files.iter().map(|f| f.size).sum();
    reporter.bytes_total = total_bytes;
    reporter.items_total = tar_files.len().max(1) as u64;
    reporter.emit_running(true);

    if rel_dirs.is_empty() && tar_files.len() == 1 && !use_root {
        let f = &tar_files[0];
        let remote_file = sync::join_remote_path(remote_dest_dir, &f.rel_path);
        reporter.current_item = f.rel_path.clone();
        reporter.emit_running(false);

        sync::push_file_sync(
            serial,
            &f.local_path,
            &remote_file,
            0o644,
            cancel_token,
            |delta| {
                reporter.bytes_done += delta;
                reporter.emit_running(false);
            },
        )
        .await?;

        reporter.items_done = 1;
        reporter.emit_running(true);
    } else {
        // Single-stream PAX/USTAR tar pipe over `exec:` — zero per-file round-trips,
        // zero temp files, immune to Android 17 / ADB 37 `sync:SEND` 128 KB resets.
        sync::push_tree_tar_stream(
            serial,
            remote_dest_dir,
            &rel_dirs,
            &tar_files,
            use_root,
            cancel_token,
            |ev| match ev {
                sync::TarProgressEvent::FileStart(rel_path) => {
                    reporter.current_item = rel_path
                        .rsplit('/')
                        .next()
                        .unwrap_or(rel_path)
                        .to_string();
                    reporter.emit_running(false);
                }
                sync::TarProgressEvent::Bytes(delta) => {
                    reporter.bytes_done += delta;
                    reporter.emit_running(false);
                }
                sync::TarProgressEvent::FileDone => {
                    reporter.items_done += 1;
                    reporter.emit_running(false);
                }
            },
        )
        .await?;
        reporter.emit_running(true);
    }

    Ok(())
}

#[tauri::command]
pub async fn download_items(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    remote_paths: Vec<String>,
    local_dest_dir: String,
    use_root: bool,
) -> Result<String, String> {
    let task_id = Uuid::new_v4().to_string();
    let tasks_clone = tasks.inner().clone();
    let tid = task_id.clone();

    tauri::async_runtime::spawn(async move {
        run_download_task(
            app,
            tasks_clone,
            tid,
            serial,
            remote_paths,
            local_dest_dir,
            use_root,
        )
        .await;
    });

    Ok(task_id)
}

async fn collect_remote_tree(
    serial: &str,
    remote_root: &str,
    use_root: bool,
    cancel_token: &CancellationToken,
) -> AppResult<(Vec<String>, Vec<(String, String, u64)>)> {
    let root_name = remote_root
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("item")
        .to_string();

    let (is_dir, stat_size) = if !use_root {
        match sync::stat_sync(serial, remote_root).await {
            Ok(Some((mode, size, _))) => ((mode & sync::S_IFMT) == sync::S_IFDIR, Some(size)),
            _ => (false, None),
        }
    } else {
        let out = shell::run_shell(
            serial,
            &format!("if [ -d {} ]; then echo 1; else echo 0; fi", shell::shell_escape(remote_root)),
            true,
        )
        .await
        .unwrap_or_default();
        (out.trim() == "1", None)
    };

    if !is_dir {
        let size = match stat_size {
            Some(s) => s,
            None => sync::stat_sync(serial, remote_root)
                .await
                .ok()
                .flatten()
                .map(|(_, s, _)| s)
                .unwrap_or(0),
        };
        return Ok((Vec::new(), vec![(remote_root.to_string(), root_name, size)]));
    }

    let mut dirs = vec![root_name.clone()];
    let mut files = Vec::new();
    let mut stack = vec![(remote_root.to_string(), root_name)];

    while let Some((cur_remote, cur_rel)) = stack.pop() {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let entries = list_directory_fast(serial, &cur_remote, use_root).await?;
        for entry in entries {
            let child_rel = format!("{}/{}", cur_rel, entry.name);
            if entry.is_dir && !entry.is_symlink {
                dirs.push(child_rel.clone());
                stack.push((entry.path, child_rel));
            } else if !entry.is_dir {
                files.push((entry.path, child_rel, entry.size));
            }
        }
    }

    Ok((dirs, files))
}

async fn run_download_task(
    app: AppHandle,
    tasks: TaskManager,
    task_id: String,
    serial: String,
    remote_paths: Vec<String>,
    local_dest_dir: String,
    use_root: bool,
) {
    let cancel_token = tasks.register_task(&task_id).await;
    let label = format!("Downloading {} item(s)", remote_paths.len());
    let mut reporter = ProgressReporter::new(app, task_id.clone(), label, 0, 0);
    reporter.current_item = "Scanning remote files...".to_string();
    reporter.emit_running(true);

    let res = download_items_inner(
        &serial,
        &remote_paths,
        Path::new(&local_dest_dir),
        use_root,
        &cancel_token,
        &mut reporter,
    )
    .await;

    match res {
        Ok(()) => reporter.emit_completed(),
        Err(AppError::Cancelled) => reporter.emit_cancelled(),
        Err(e) => reporter.emit_error(e.to_string()),
    }

    tasks.finish_task(&task_id).await;
}

async fn download_items_inner(
    serial: &str,
    remote_paths: &[String],
    local_dest_dir: &Path,
    use_root: bool,
    cancel_token: &CancellationToken,
    reporter: &mut ProgressReporter,
) -> AppResult<()> {
    let mut all_dirs = Vec::new();
    let mut all_files = Vec::new();

    for rp in remote_paths {
        let (dirs, files) = collect_remote_tree(serial, rp, use_root, cancel_token).await?;
        all_dirs.extend(dirs);
        all_files.extend(files);
    }

    for rel_dir in &all_dirs {
        tokio::fs::create_dir_all(local_dest_dir.join(rel_dir)).await?;
    }

    let total_bytes: u64 = all_files.iter().map(|(_, _, s)| *s).sum();
    reporter.bytes_total = total_bytes;
    reporter.items_total = all_files.len() as u64;
    reporter.emit_running(true);

    if !all_files.is_empty() {
        let mut session = sync::SyncPullSession::connect(serial).await?;
        for (remote_file, rel_path, _) in &all_files {
            if cancel_token.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let local_target = local_dest_dir.join(rel_path);
            reporter.current_item = rel_path.clone();
            reporter.emit_running(false);

            session
                .pull_file(remote_file, &local_target, cancel_token, |delta| {
                    reporter.bytes_done += delta;
                    reporter.emit_running(false);
                })
                .await?;

            reporter.items_done += 1;
            reporter.emit_running(false);
        }
        session.close().await;
    }

    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn stream_cross_device(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    source_serial: String,
    dest_serial: String,
    source_paths: Vec<String>,
    dest_dir: String,
    source_root: bool,
    dest_root: bool,
) -> Result<String, String> {
    let task_id = Uuid::new_v4().to_string();
    let tasks_clone = tasks.inner().clone();
    let tid = task_id.clone();

    tauri::async_runtime::spawn(async move {
        run_cross_device_task(
            app,
            tasks_clone,
            tid,
            source_serial,
            dest_serial,
            source_paths,
            dest_dir,
            source_root,
            dest_root,
        )
        .await;
    });

    Ok(task_id)
}

#[allow(clippy::too_many_arguments)]
async fn run_cross_device_task(
    app: AppHandle,
    tasks: TaskManager,
    task_id: String,
    source_serial: String,
    dest_serial: String,
    source_paths: Vec<String>,
    dest_dir: String,
    source_root: bool,
    dest_root: bool,
) {
    let cancel_token = tasks.register_task(&task_id).await;
    let label = format!("Streaming {} item(s) between devices", source_paths.len());
    let mut reporter = ProgressReporter::new(app, task_id.clone(), label, 0, 0);
    reporter.current_item = "Scanning source device...".to_string();
    reporter.emit_running(true);

    let res: AppResult<()> = async {
        let mut remote_dirs = Vec::new();
        let mut all_files = Vec::new();

        for sp in &source_paths {
            let (dirs, files) =
                collect_remote_tree(&source_serial, sp, source_root, &cancel_token).await?;
            for d in dirs {
                remote_dirs.push(sync::join_remote_path(&dest_dir, &d));
            }
            all_files.extend(files);
        }

        if !remote_dirs.is_empty() {
            shell::create_folders_batched(&dest_serial, &remote_dirs, dest_root).await?;
        }

        let total_bytes: u64 = all_files.iter().map(|(_, _, s)| *s).sum();
        reporter.bytes_total = total_bytes;
        reporter.items_total = all_files.len() as u64;
        reporter.emit_running(true);

        for (src_file, rel_path, _) in &all_files {
            if cancel_token.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let dst_file = sync::join_remote_path(&dest_dir, rel_path);
            reporter.current_item = rel_path.clone();
            reporter.emit_running(false);

            sync::stream_file_cross_device(
                &source_serial,
                &dest_serial,
                src_file,
                &dst_file,
                0o644,
                &cancel_token,
                |delta| {
                    reporter.bytes_done += delta;
                    reporter.emit_running(false);
                },
            )
            .await?;

            reporter.items_done += 1;
            reporter.emit_running(false);
        }

        Ok(())
    }
    .await;

    match res {
        Ok(()) => reporter.emit_completed(),
        Err(AppError::Cancelled) => reporter.emit_cancelled(),
        Err(e) => reporter.emit_error(e.to_string()),
    }

    tasks.finish_task(&task_id).await;
}

#[tauri::command]
pub async fn open_on_host(
    app: AppHandle,
    serial: String,
    remote_path: String,
    use_root: bool,
) -> Result<String, String> {
    let _ = use_root;
    let file_name = remote_path
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("file");
    let open_dir = std::env::temp_dir().join("device-explorer-open");
    tokio::fs::create_dir_all(&open_dir)
        .await
        .map_err(|e| e.to_string())?;
    let serial_safe: String = serial
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let unique_name = format!(
        "{}_{}_{}",
        serial_safe,
        &Uuid::new_v4().simple().to_string()[..6],
        file_name
    );
    let local_path = open_dir.join(unique_name);

    let token = CancellationToken::new();
    sync::pull_file_sync(&serial, &remote_path, &local_path, &token, |_| {})
        .await
        .map_err(String::from)?;

    let local_str = local_path.to_string_lossy().into_owned();
    app.opener()
        .open_path(&local_str, None::<&str>)
        .map_err(|e| e.to_string())?;

    Ok(local_str)
}

async fn pull_preview_bytes(
    serial: &str,
    remote_path: &str,
    max_bytes: usize,
    use_root: bool,
) -> AppResult<(Vec<u8>, bool)> {
    match sync::pull_bytes_sync(serial, remote_path, max_bytes).await {
        Ok(res) => Ok(res),
        Err(err) => {
            if !use_root {
                return Err(err);
            }
            let cmd = format!(
                "head -c {} -- {}",
                max_bytes + 1,
                shell::shell_escape(remote_path)
            );
            let out = shell::run_shell(serial, &cmd, true).await?;
            let mut bytes = out.into_bytes();
            let truncated = bytes.len() > max_bytes;
            if truncated {
                bytes.truncate(max_bytes);
            }
            Ok((bytes, truncated))
        }
    }
}

#[tauri::command]
pub async fn preview_file(
    serial: String,
    remote_path: String,
    use_root: bool,
) -> Result<FilePreviewResponse, String> {
    let ext = remote_path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase();

    if let Some(mime) = image_mime_for_ext(&ext) {
        let max_image_bytes = 10 * 1024 * 1024;
        let (bytes, truncated) =
            pull_preview_bytes(&serial, &remote_path, max_image_bytes, use_root)
                .await
                .map_err(String::from)?;
        let size = if truncated {
            sync::stat_sync(&serial, &remote_path)
                .await
                .ok()
                .flatten()
                .map(|(_, s, _)| s)
                .unwrap_or(0)
                .max(bytes.len() as u64)
        } else {
            bytes.len() as u64
        };
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(FilePreviewResponse {
            kind: FilePreviewKind::Image,
            mime: mime.to_string(),
            content: b64,
            size,
            truncated,
        });
    }

    let max_text_bytes = 512 * 1024;
    let (bytes, truncated) = pull_preview_bytes(&serial, &remote_path, max_text_bytes, use_root)
        .await
        .map_err(String::from)?;
    let size = if truncated {
        sync::stat_sync(&serial, &remote_path)
            .await
            .ok()
            .flatten()
            .map(|(_, s, _)| s)
            .unwrap_or(0)
            .max(bytes.len() as u64)
    } else {
        bytes.len() as u64
    };

    let looks_binary = bytes.iter().take(8192).any(|&b| b == 0);
    if !looks_binary {
        if let Ok(text) = String::from_utf8(bytes.clone()) {
            return Ok(FilePreviewResponse {
                kind: FilePreviewKind::Text,
                mime: text_mime_for_ext(&ext).to_string(),
                content: text,
                size,
                truncated,
            });
        }
    }

    let hex_preview = format_hex_preview(&bytes[..bytes.len().min(4096)]);
    Ok(FilePreviewResponse {
        kind: FilePreviewKind::Binary,
        mime: "application/octet-stream".to_string(),
        content: hex_preview,
        size,
        truncated: truncated || bytes.len() > 4096,
    })
}

fn image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

fn text_mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "json" => "application/json",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" | "cjs" => "text/javascript",
        "ts" | "tsx" => "text/typescript",
        "md" => "text/markdown",
        "csv" => "text/csv",
        _ => "text/plain",
    }
}

fn format_hex_preview(bytes: &[u8]) -> String {
    let mut out = String::new();
    for (i, chunk) in bytes.chunks(16).enumerate() {
        out.push_str(&format!("{:08x}  ", i * 16));
        for j in 0..16 {
            if let Some(b) = chunk.get(j) {
                out.push_str(&format!("{:02x} ", b));
            } else {
                out.push_str("   ");
            }
            if j == 7 {
                out.push(' ');
            }
        }
        out.push_str(" |");
        for &b in chunk {
            let ch = if b.is_ascii_graphic() || b == b' ' {
                b as char
            } else {
                '.'
            };
            out.push(ch);
        }
        out.push_str("|\n");
    }
    out
}

#[tauri::command]
pub async fn cancel_task(tasks: State<'_, TaskManager>, task_id: String) -> Result<(), String> {
    tasks.cancel_task(&task_id).await;
    Ok(())
}

#[tauri::command]
pub async fn install_apk(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    local_path: String,
) -> Result<String, String> {
    let task_id = Uuid::new_v4().to_string();
    let tasks_clone = tasks.inner().clone();
    let tid = task_id.clone();

    tauri::async_runtime::spawn(async move {
        apk::run_install_apk(app, tasks_clone, tid, serial, local_path).await;
    });

    Ok(task_id)
}

#[tauri::command]
pub async fn install_xapk(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    local_path: String,
) -> Result<String, String> {
    let task_id = Uuid::new_v4().to_string();
    let tasks_clone = tasks.inner().clone();
    let tid = task_id.clone();

    tauri::async_runtime::spawn(async move {
        apk::run_install_xapk(app, tasks_clone, tid, serial, local_path).await;
    });

    Ok(task_id)
}

#[tauri::command]
pub async fn install_remote_apk(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    remote_path: String,
) -> Result<String, String> {
    let task_id = Uuid::new_v4().to_string();
    let tasks_clone = tasks.inner().clone();
    let tid = task_id.clone();

    tauri::async_runtime::spawn(async move {
        apk::run_install_remote_apk(app, tasks_clone, tid, serial, remote_path).await;
    });

    Ok(task_id)
}

#[tauri::command]
pub async fn get_dashboard_info(serial: String) -> Result<DashboardInfo, String> {
    shell::get_dashboard_info(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn start_device_search(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    root_path: String,
    name_query: String,
    content_query: String,
    use_root: bool,
) -> Result<String, String> {
    let search_id = Uuid::new_v4().to_string();
    let cancel_token = tasks.register_search(&search_id).await;
    let tasks_clone = tasks.inner().clone();
    let sid = search_id.clone();

    tauri::async_runtime::spawn(async move {
        shell::run_device_search_stream(
            app,
            serial,
            sid.clone(),
            root_path,
            name_query,
            content_query,
            use_root,
            cancel_token,
        )
        .await;
        tasks_clone.finish_search(&sid).await;
    });

    Ok(search_id)
}

#[tauri::command]
pub async fn stop_device_search(
    tasks: State<'_, TaskManager>,
    search_id: String,
) -> Result<(), String> {
    tasks.cancel_search(&search_id).await;
    Ok(())
}

#[tauri::command]
pub async fn run_permission_lint(
    serial: String,
    root_path: String,
    use_root: bool,
    ignore_system: bool,
) -> Result<Vec<LintHit>, String> {
    shell::run_permission_lint(&serial, &root_path, use_root, ignore_system)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn load_bookmarks() -> Result<BookmarkData, String> {
    storage::load_bookmarks().map_err(Into::into)
}

#[tauri::command]
pub async fn save_bookmarks(data: BookmarkData) -> Result<(), String> {
    storage::save_bookmarks(&data).map_err(Into::into)
}

#[tauri::command]
pub async fn load_settings() -> Result<AppSettings, String> {
    storage::load_settings().map_err(Into::into)
}

#[tauri::command]
pub async fn save_settings(settings: AppSettings) -> Result<(), String> {
    storage::save_settings(&settings).map_err(Into::into)
}

// --- Android Developer Toolkit Commands ---

#[tauri::command]
pub async fn write_text_file(
    serial: String,
    remote_path: String,
    content: String,
    use_root: bool,
) -> Result<(), String> {
    devtools::write_text_file(&serial, &remote_path, &content, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn chmod_item(
    serial: String,
    remote_path: String,
    mode: String,
    recursive: bool,
    use_root: bool,
) -> Result<(), String> {
    devtools::chmod_item(&serial, &remote_path, &mode, recursive, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn run_shell_command(
    serial: String,
    command: String,
    use_root: bool,
) -> Result<ShellCommandResult, String> {
    devtools::run_shell_command(&serial, &command, use_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn start_logcat(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    buffer: String,
) -> Result<String, String> {
    let stream_id = Uuid::new_v4().to_string();
    let cancel_token = tasks.register_search(&stream_id).await;
    let tasks_clone = tasks.inner().clone();
    let sid = stream_id.clone();

    tauri::async_runtime::spawn(async move {
        devtools::run_logcat_stream(app, serial, sid.clone(), buffer, cancel_token).await;
        tasks_clone.finish_search(&sid).await;
    });

    Ok(stream_id)
}

#[tauri::command]
pub async fn stop_logcat(
    tasks: State<'_, TaskManager>,
    stream_id: String,
) -> Result<(), String> {
    tasks.cancel_search(&stream_id).await;
    Ok(())
}

#[tauri::command]
pub async fn clear_logcat(serial: String, buffer: Option<String>) -> Result<(), String> {
    devtools::clear_logcat(&serial, buffer.as_deref().unwrap_or("main"))
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn list_packages(
    serial: String,
    filter: String,
) -> Result<Vec<PackageInfo>, String> {
    devtools::list_packages(&serial, &filter)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn package_action(
    serial: String,
    package_name: String,
    action: String,
) -> Result<String, String> {
    devtools::package_action(&serial, &package_name, &action)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn get_package_details(
    serial: String,
    package_name: String,
) -> Result<PackageDetails, String> {
    devtools::get_package_details(&serial, &package_name)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn take_screenshot(serial: String) -> Result<ScreenshotResponse, String> {
    devtools::take_screenshot(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn save_screenshot(base64_png: String, local_path: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_png.as_bytes())
        .map_err(|e| e.to_string())?;
    tokio::fs::write(&local_path, &bytes)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn device_control(
    serial: String,
    action: String,
    arg: String,
) -> Result<String, String> {
    devtools::device_control(&serial, &action, &arg)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn reboot_device(serial: String, mode: String) -> Result<(), String> {
    devtools::reboot_device(&serial, &mode)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn get_device_ip(serial: String) -> Result<String, String> {
    devtools::get_device_ip(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn wireless_adb_enable(serial: String, port: u16) -> Result<String, String> {
    devtools::wireless_adb_enable(&serial, port)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn wireless_adb_connect(addr: String) -> Result<String, String> {
    devtools::wireless_adb_connect(&addr)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn wireless_adb_disconnect(addr: String) -> Result<String, String> {
    devtools::wireless_adb_disconnect(&addr)
        .await
        .map_err(Into::into)
}

// --- Live Device Mirroring & Layout Inspector Commands ---

#[tauri::command]
pub async fn get_display_info(serial: String) -> Result<DisplayInfo, String> {
    mirror::get_display_info(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn start_mirror(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    mode: String,
    max_size: u32,
    bit_rate_mbps: u32,
) -> Result<String, String> {
    let stream_id = Uuid::new_v4().to_string();
    let cancel_token = tasks.register_search(&stream_id).await;
    let tasks_clone = tasks.inner().clone();
    let sid = stream_id.clone();

    tauri::async_runtime::spawn(async move {
        mirror::run_mirror_stream(
            app,
            serial,
            sid.clone(),
            mode,
            max_size,
            bit_rate_mbps,
            cancel_token,
        )
        .await;
        tasks_clone.finish_search(&sid).await;
    });

    Ok(stream_id)
}

#[tauri::command]
pub async fn start_mirror_channel(
    tasks: State<'_, TaskManager>,
    serial: String,
    mode: String,
    max_size: u32,
    bit_rate_mbps: u32,
    on_frame: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
) -> Result<String, String> {
    let stream_id = Uuid::new_v4().to_string();
    let cancel_token = tasks.register_search(&stream_id).await;
    let tasks_clone = tasks.inner().clone();
    let sid = stream_id.clone();

    tauri::async_runtime::spawn(async move {
        mirror::run_mirror_stream_channel(
            serial,
            mode,
            max_size,
            bit_rate_mbps,
            on_frame,
            cancel_token,
        )
        .await;
        tasks_clone.finish_search(&sid).await;
    });

    Ok(stream_id)
}

#[tauri::command]
pub async fn stop_mirror(
    tasks: State<'_, TaskManager>,
    stream_id: String,
) -> Result<(), String> {
    tasks.cancel_search(&stream_id).await;
    Ok(())
}

#[tauri::command]
pub async fn mirror_touch_event(
    serial: String,
    action: String,
    x: i32,
    y: i32,
) -> Result<(), String> {
    mirror::mirror_touch_event(&serial, &action, x, y)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn mirror_type_text(serial: String, text: String) -> Result<(), String> {
    mirror::mirror_type_text(&serial, &text)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn send_touch_tap(serial: String, x: i32, y: i32) -> Result<(), String> {
    mirror::send_touch_tap(&serial, x, y)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn send_touch_swipe(
    serial: String,
    x1: i32,
    y1: i32,
    x2: i32,
    y2: i32,
    duration_ms: u32,
) -> Result<(), String> {
    mirror::send_touch_swipe(&serial, x1, y1, x2, y2, duration_ms)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn send_key_event(serial: String, key_code: i32) -> Result<(), String> {
    mirror::send_key_event(&serial, key_code)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn launch_scrcpy(serial: String) -> Result<bool, String> {
    mirror::launch_scrcpy(&serial).map_err(Into::into)
}

#[tauri::command]
pub async fn capture_layout_hierarchy(serial: String) -> Result<LayoutCaptureResponse, String> {
    layout::capture_layout_hierarchy(&serial)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn list_active_windows(serial: String) -> Result<Vec<ActiveAppWindow>, String> {
    layout::list_active_windows(&serial)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn capture_app_view_hierarchy(
    serial: String,
    package_name: String,
) -> Result<LayoutCaptureResponse, String> {
    layout::capture_app_view_hierarchy(&serial, &package_name)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn ddms_dump_hierarchy(
    serial: String,
    pid: u32,
    view_root: String,
) -> Result<LayoutCaptureResponse, String> {
    ddms::ddms_dump_hierarchy(&serial, pid, &view_root)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn ddms_profile_view(
    serial: String,
    pid: u32,
    view_root: String,
    view_node: String,
    root_node: LayoutNode,
) -> Result<LayoutNode, String> {
    ddms::ddms_profile_view(&serial, pid, &view_root, &view_node, root_node)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn ddms_capture_view(
    serial: String,
    pid: u32,
    view_root: String,
    view_node: String,
) -> Result<String, String> {
    ddms::ddms_capture_view(&serial, pid, &view_root, &view_node)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn ddms_view_action(
    serial: String,
    pid: u32,
    view_root: String,
    view_node: String,
    action: String,
) -> Result<String, String> {
    ddms::ddms_view_action(&serial, pid, &view_root, &view_node, &action)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn export_text_file(content: String, local_path: String) -> Result<(), String> {
    tokio::fs::write(&local_path, content.as_bytes())
        .await
        .map_err(|e| e.to_string())
}

// --- Timestamped Device Snapshots & Capabilities Commands ---

#[tauri::command]
pub async fn capture_and_save_snapshot(
    serial: String,
    label: String,
    prefer_source: String,
) -> Result<SnapshotMeta, String> {
    snapshot::capture_and_save_snapshot(&serial, &label, &prefer_source)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn save_layout_snapshot(
    serial: String,
    label: String,
    capture: LayoutCaptureResponse,
) -> Result<SnapshotMeta, String> {
    snapshot::save_layout_snapshot(&serial, &label, &capture)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn list_snapshots() -> Result<Vec<SnapshotMeta>, String> {
    snapshot::list_snapshots().await.map_err(Into::into)
}

#[tauri::command]
pub async fn load_snapshot(snapshot_id: String) -> Result<SnapshotDetail, String> {
    snapshot::load_snapshot(&snapshot_id)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn delete_snapshot(snapshot_id: String) -> Result<(), String> {
    snapshot::delete_snapshot(&snapshot_id)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn export_snapshot_bundle(
    snapshot_id: String,
    dest_zip_path: String,
) -> Result<String, String> {
    snapshot::export_snapshot_bundle(&snapshot_id, &dest_zip_path)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn get_device_capabilities(serial: String) -> Result<DeviceCapabilities, String> {
    snapshot::get_device_capabilities(&serial)
        .await
        .map_err(Into::into)
}

// --- Permissions, Wireless ADB Pro, DDMS Pro, Tunnels, Profiler, Intent & Capture Commands ---

#[tauri::command]
pub async fn get_package_permissions(
    serial: String,
    package_name: String,
) -> Result<Vec<PackagePermission>, String> {
    devtools::get_package_permissions(&serial, &package_name)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn set_package_permission(
    serial: String,
    package_name: String,
    permission: String,
    grant: bool,
) -> Result<(), String> {
    devtools::set_package_permission(&serial, &package_name, &permission, grant)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn wireless_adb_pair(addr: String, pairing_code: String) -> Result<String, String> {
    devices::wireless_adb_pair(&addr, &pairing_code)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn list_mdns_services() -> Result<Vec<MdnsServiceInfo>, String> {
    devices::list_mdns_services().await.map_err(Into::into)
}

#[tauri::command]
pub async fn list_wireless_endpoints() -> Result<Vec<SavedWirelessEndpoint>, String> {
    storage::load_wireless_endpoints().map_err(Into::into)
}

#[tauri::command]
pub async fn save_wireless_endpoint(
    endpoint: SavedWirelessEndpoint,
) -> Result<Vec<SavedWirelessEndpoint>, String> {
    let mut list = storage::load_wireless_endpoints().map_err(String::from)?;
    let target = endpoint.addr.trim().to_string();
    if let Some(existing) = list.iter_mut().find(|e| e.addr == target) {
        *existing = endpoint;
    } else {
        list.push(endpoint);
    }
    storage::save_wireless_endpoints(&list).map_err(String::from)?;
    Ok(list)
}

#[tauri::command]
pub async fn remove_wireless_endpoint(addr: String) -> Result<Vec<SavedWirelessEndpoint>, String> {
    let mut list = storage::load_wireless_endpoints().map_err(String::from)?;
    let target = addr.trim();
    list.retain(|e| e.addr != target);
    storage::save_wireless_endpoints(&list).map_err(String::from)?;
    Ok(list)
}

#[tauri::command]
pub async fn promote_usb_to_wifi(serial: String, port: u16) -> Result<String, String> {
    devices::promote_usb_to_wifi(&serial, port)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn reconnect_wireless_endpoint(addr: String) -> Result<String, String> {
    devices::reconnect_wireless_endpoint(&addr)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn list_ddms_processes(serial: String) -> Result<Vec<DdmsProcessInfo>, String> {
    ddms::list_ddms_processes(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn ddms_dump_hierarchy_ex(
    serial: String,
    pid: u32,
    view_root: String,
    include_screenshot: bool,
) -> Result<LayoutCaptureResponse, String> {
    ddms::ddms_dump_hierarchy_ex(&serial, pid, &view_root, include_screenshot)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn ddms_force_gc(serial: String, pid: u32) -> Result<(), String> {
    ddms::ddms_force_gc(&serial, pid).await.map_err(Into::into)
}

#[tauri::command]
pub async fn list_tunnels(serial: String) -> Result<Vec<TunnelEntry>, String> {
    tunnels::list_tunnels(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn add_tunnel(
    serial: String,
    kind: String,
    local: String,
    remote: String,
) -> Result<(), String> {
    tunnels::add_tunnel(&serial, &kind, &local, &remote)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn remove_tunnel(
    serial: String,
    kind: String,
    spec: String,
) -> Result<(), String> {
    tunnels::remove_tunnel(&serial, &kind, &spec)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn clear_all_tunnels(serial: String, kind: String) -> Result<(), String> {
    tunnels::clear_all_tunnels(&serial, &kind)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn list_process_metrics(serial: String) -> Result<Vec<ProcessMetric>, String> {
    profiler::list_process_metrics(&serial)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn get_app_mem_info(
    serial: String,
    package_name: String,
) -> Result<MemInfoSummary, String> {
    profiler::get_app_mem_info(&serial, &package_name)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn get_app_gfx_info(
    serial: String,
    package_name: String,
    reset: bool,
) -> Result<GfxInfoSummary, String> {
    profiler::get_app_gfx_info(&serial, &package_name, reset)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn send_intent(serial: String, req: IntentRequest) -> Result<String, String> {
    devtools::send_intent(&serial, &req)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn start_screen_record(
    serial: String,
    max_size: u32,
    bit_rate_mbps: u32,
) -> Result<String, String> {
    capture::start_screen_record(&serial, max_size, bit_rate_mbps)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn stop_screen_record(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    record_id: String,
    local_dest_path: String,
) -> Result<String, String> {
    capture::stop_screen_record(app, tasks.inner().clone(), &record_id, &local_dest_path)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn capture_bugreport(
    app: AppHandle,
    tasks: State<'_, TaskManager>,
    serial: String,
    local_dest_path: String,
) -> Result<String, String> {
    capture::capture_bugreport(app, tasks.inner().clone(), &serial, &local_dest_path)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn pull_latest_anr(serial: String) -> Result<String, String> {
    capture::pull_latest_anr(&serial).await.map_err(Into::into)
}

// --- Interactive App Cleaner / Uninstaller Commands ---

#[tauri::command]
pub async fn cleaner_scan_apps(serial: String) -> Result<AppCleanerScanResponse, String> {
    cleaner::scan_apps(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn cleaner_execute_action(
    serial: String,
    package_name: String,
    action: CleanerAction,
    is_system: bool,
    is_uninstalled_for_user: bool,
    backup_dir: Option<String>,
) -> Result<CleanerActionItemResult, String> {
    let backup_path = backup_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let cancel_token = CancellationToken::new();
    cleaner::execute_cleaner_action(
        &serial,
        &package_name,
        action,
        is_system,
        is_uninstalled_for_user,
        backup_path.as_deref(),
        &cancel_token,
    )
    .await
    .map_err(Into::into)
}

#[tauri::command]
pub async fn cleaner_execute_batch(
    app: AppHandle,
    serial: String,
    items: Vec<CleanerBatchItem>,
    backup_dir: Option<String>,
) -> Result<Vec<CleanerActionItemResult>, String> {
    let backup_path = backup_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let cancel_token = CancellationToken::new();
    cleaner::execute_cleaner_batch(&app, &serial, items, backup_path.as_deref(), &cancel_token)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn cleaner_trim_caches(serial: String) -> Result<String, String> {
    cleaner::trim_all_caches(&serial).await.map_err(Into::into)
}

#[tauri::command]
pub async fn cleaner_get_app_preview(
    serial: String,
    package_name: String,
    apk_path: String,
) -> Result<AppPreviewInfo, String> {
    app_meta::get_app_preview(&serial, &package_name, &apk_path)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn cleaner_peek_app_screen(
    serial: String,
    package_name: String,
) -> Result<String, String> {
    app_meta::peek_app_screen(&serial, &package_name)
        .await
        .map_err(Into::into)
}

// --- Persistent Reversible Device Action Journal Commands ---

#[tauri::command]
pub async fn journal_list_entries(serial: String) -> Result<Vec<DeviceJournalEntry>, String> {
    journal::list_entries(&serial).map_err(Into::into)
}

#[tauri::command]
pub async fn journal_mark_restored(serial: String, entry_id: String) -> Result<(), String> {
    journal::mark_restored(&serial, &entry_id).map_err(Into::into)
}

#[tauri::command]
pub async fn journal_clear(serial: String) -> Result<(), String> {
    journal::clear_journal(&serial).map_err(Into::into)
}
