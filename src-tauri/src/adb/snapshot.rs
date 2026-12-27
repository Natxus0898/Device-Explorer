use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use chrono::{SecondsFormat, Utc};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::adb::layout;
use crate::adb::shell::run_shell;
use crate::error::{AppError, AppResult};
use crate::models::{DeviceCapabilities, LayoutCaptureResponse, SnapshotDetail, SnapshotMeta};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeviceBuildProps {
    pub device_model: String,
    pub android_version: String,
    pub api_level: String,
    pub build_display: String,
    pub build_type: String,
}

/// Returns the default root directory for saved device snapshots:
/// `<config_dir>/DeviceExplorer/snapshots`, creating it if missing.
pub fn snapshots_root_dir() -> AppResult<PathBuf> {
    let base = dirs::config_dir()
        .ok_or_else(|| AppError::Other("Unable to determine user config directory".into()))?;
    let dir = base.join("DeviceExplorer").join("snapshots");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Validate a snapshot ID to prevent path traversal or invalid directory names.
fn validate_snapshot_id(snapshot_id: &str) -> AppResult<()> {
    let trimmed = snapshot_id.trim();
    if trimmed.is_empty()
        || trimmed != snapshot_id
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
    {
        return Err(AppError::Other(format!(
            "Invalid snapshot ID: {}",
            snapshot_id
        )));
    }
    Ok(())
}

/// Sanitize a package name for safe inclusion in a snapshot folder ID.
fn sanitize_package_slug(package_name: &str) -> String {
    let cleaned: String = package_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-')
        .take(48)
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == '-');
    if trimmed.is_empty() {
        "device".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Atomically write bytes to `path` using a sibling `.tmp` file and rename.
fn write_bytes_atomic(path: &Path, data: &[u8]) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        "{}.tmp",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("snapshot")
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, data)?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp_path, path)?;
    Ok(())
}

/// Parse the output of the single-call device capability probe command.
pub fn parse_device_capabilities(raw: &str) -> DeviceCapabilities {
    let mut build_type = String::new();
    let mut debuggable = String::new();
    let mut uid = String::new();
    let mut su_path = String::new();

    for line in raw.lines() {
        let line = line.trim();
        if let Some(v) = line.strip_prefix("__BT__=") {
            build_type = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__DBG__=") {
            debuggable = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__ID__=") {
            uid = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__SU__=") {
            su_path = v.trim().to_string();
        }
    }

    let is_debuggable_build =
        debuggable == "1" || (!build_type.is_empty() && build_type != "user");
    let adbd_root = uid == "0";
    let has_su = !su_path.is_empty() && !su_path.to_ascii_lowercase().contains("not found");
    let is_rooted = adbd_root || has_su;

    DeviceCapabilities {
        build_type,
        is_debuggable_build,
        is_rooted,
        adbd_root,
    }
}

/// Detect whether the device is an unrooted production build, debuggable build, or rooted.
pub async fn get_device_capabilities(serial: &str) -> AppResult<DeviceCapabilities> {
    let cmd = "echo __BT__=$(getprop ro.build.type); echo __DBG__=$(getprop ro.debuggable); echo __ID__=$(id -u); echo __SU__=$(which su 2>/dev/null)";
    let output = run_shell(serial, cmd, false).await?;
    Ok(parse_device_capabilities(&output))
}

/// Parse the output of the single-call device build properties command.
pub fn parse_device_build_props(raw: &str) -> DeviceBuildProps {
    let mut props = DeviceBuildProps::default();
    for line in raw.lines() {
        let line = line.trim();
        if let Some(v) = line.strip_prefix("__MODEL__=") {
            props.device_model = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__REL__=") {
            props.android_version = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__SDK__=") {
            props.api_level = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__DISP__=") {
            props.build_display = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("__BT__=") {
            props.build_type = v.trim().to_string();
        }
    }
    props
}

/// Fetch device build properties in a single fast ADB shell call.
pub async fn fetch_device_build_props(serial: &str) -> AppResult<DeviceBuildProps> {
    let cmd = "echo __MODEL__=$(getprop ro.product.model); echo __REL__=$(getprop ro.build.version.release); echo __SDK__=$(getprop ro.build.version.sdk); echo __DISP__=$(getprop ro.build.display.id); echo __BT__=$(getprop ro.build.type)";
    let output = run_shell(serial, cmd, false).await?;
    Ok(parse_device_build_props(&output))
}

/// Internal helper that saves a snapshot under an arbitrary `base_dir` (used by unit tests too).
pub async fn save_layout_snapshot_in_dir(
    base_dir: &Path,
    serial: &str,
    label: &str,
    capture: &LayoutCaptureResponse,
    props: DeviceBuildProps,
) -> AppResult<SnapshotMeta> {
    let now = Utc::now();
    let timestamp_iso = now.to_rfc3339_opts(SecondsFormat::Secs, true);
    let timestamp_slug = now.format("%Y-%m-%dT%H-%M-%SZ").to_string();

    let short_pkg = sanitize_package_slug(&capture.active_package);
    let uid_full = Uuid::new_v4().simple().to_string();
    let id = format!("{}_{}_{}", timestamp_slug, short_pkg, &uid_full[..6]);

    let snapshot_dir = base_dir.join(&id);
    let folder_path = snapshot_dir.to_string_lossy().to_string();

    let meta = SnapshotMeta {
        id: id.clone(),
        timestamp_iso,
        timestamp_slug: timestamp_slug.clone(),
        label: label.trim().to_string(),
        serial: serial.to_string(),
        device_model: props.device_model,
        android_version: props.android_version,
        api_level: props.api_level,
        build_display: props.build_display,
        build_type: props.build_type,
        active_package: capture.active_package.clone(),
        active_activity: capture.active_activity.clone(),
        source: capture.source.clone(),
        screen_width: capture.screen_width,
        screen_height: capture.screen_height,
        density: capture.density,
        node_count: capture.node_count,
        folder_path,
    };

    let screenshot_b64 = capture.screenshot_base64.clone();
    let raw_xml = capture.raw_xml.clone();
    let mut lean_capture = capture.clone();
    lean_capture.screenshot_base64 = String::new();
    let meta_clone = meta.clone();

    tokio::task::spawn_blocking(move || -> AppResult<()> {
        fs::create_dir_all(&snapshot_dir)?;

        let write_result = (|| -> AppResult<()> {
            if !screenshot_b64.is_empty() {
                let png_bytes = base64::engine::general_purpose::STANDARD
                    .decode(screenshot_b64.as_bytes())
                    .map_err(|e| AppError::Other(format!("Invalid screenshot base64: {}", e)))?;
                let png_path = snapshot_dir.join(format!("{}_screenshot.png", timestamp_slug));
                write_bytes_atomic(&png_path, &png_bytes)?;
            }

            let xml_path = snapshot_dir.join(format!("{}_hierarchy.xml", timestamp_slug));
            write_bytes_atomic(&xml_path, raw_xml.as_bytes())?;

            let json_path = snapshot_dir.join(format!("{}_hierarchy.json", timestamp_slug));
            let json_bytes = serde_json::to_vec_pretty(&lean_capture)?;
            write_bytes_atomic(&json_path, &json_bytes)?;

            let meta_path = snapshot_dir.join(format!("{}_metadata.json", timestamp_slug));
            let meta_bytes = serde_json::to_vec_pretty(&meta_clone)?;
            write_bytes_atomic(&meta_path, &meta_bytes)?;

            Ok(())
        })();

        if write_result.is_err() {
            let _ = fs::remove_dir_all(&snapshot_dir);
        }
        write_result
    })
    .await
    .map_err(|e| AppError::Other(format!("Snapshot write task panicked: {}", e)))??;

    Ok(meta)
}

/// Save an already-captured `LayoutCaptureResponse` as a timestamped snapshot in the local library.
pub async fn save_layout_snapshot(
    serial: &str,
    label: &str,
    capture: &LayoutCaptureResponse,
) -> AppResult<SnapshotMeta> {
    let props = if serial.trim().is_empty() {
        DeviceBuildProps::default()
    } else {
        fetch_device_build_props(serial).await.unwrap_or_default()
    };
    let root = snapshots_root_dir()?;
    save_layout_snapshot_in_dir(&root, serial, label, capture, props).await
}

/// Immediately capture the current screen & view hierarchy and persist it as a timestamped snapshot.
pub async fn capture_and_save_snapshot(
    serial: &str,
    label: &str,
    prefer_source: &str,
) -> AppResult<SnapshotMeta> {
    let capture = if prefer_source == "uiautomator" {
        layout::capture_layout_hierarchy(serial).await?
    } else {
        match layout::capture_app_view_hierarchy(serial, "top").await {
            Ok(cap) => cap,
            Err(_) => layout::capture_layout_hierarchy(serial).await?,
        }
    };

    save_layout_snapshot(serial, label, &capture).await
}

fn find_file_with_suffix(dir: &Path, suffix: &str) -> AppResult<Option<PathBuf>> {
    if !dir.is_dir() {
        return Ok(None);
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.ends_with(suffix) {
                    return Ok(Some(path));
                }
            }
        }
    }
    Ok(None)
}

/// Internal helper that lists snapshots under `base_dir`, sorted newest-first.
pub async fn list_snapshots_in_dir(base_dir: &Path) -> AppResult<Vec<SnapshotMeta>> {
    let root = base_dir.to_path_buf();
    tokio::task::spawn_blocking(move || -> AppResult<Vec<SnapshotMeta>> {
        if !root.exists() {
            return Ok(Vec::new());
        }

        let mut metas = Vec::new();
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            if let Ok(Some(meta_path)) = find_file_with_suffix(&path, "_metadata.json") {
                if let Ok(content) = fs::read_to_string(&meta_path) {
                    if let Ok(meta) = serde_json::from_str::<SnapshotMeta>(&content) {
                        metas.push(meta);
                    }
                }
            }
        }

        metas.sort_by(|a, b| {
            b.timestamp_iso
                .cmp(&a.timestamp_iso)
                .then_with(|| b.id.cmp(&a.id))
        });
        Ok(metas)
    })
    .await
    .map_err(|e| AppError::Other(format!("List snapshots task panicked: {}", e)))?
}

/// List all saved snapshots in the local snapshot library, newest-first.
pub async fn list_snapshots() -> AppResult<Vec<SnapshotMeta>> {
    let root = snapshots_root_dir()?;
    list_snapshots_in_dir(&root).await
}

/// Internal helper that loads a snapshot by ID from `base_dir`.
pub async fn load_snapshot_in_dir(base_dir: &Path, snapshot_id: &str) -> AppResult<SnapshotDetail> {
    validate_snapshot_id(snapshot_id)?;
    let snapshot_dir = base_dir.join(snapshot_id);
    let sid = snapshot_id.to_string();

    tokio::task::spawn_blocking(move || -> AppResult<SnapshotDetail> {
        if !snapshot_dir.is_dir() {
            return Err(AppError::Other(format!("Snapshot not found: {}", sid)));
        }

        let meta_path = find_file_with_suffix(&snapshot_dir, "_metadata.json")?.ok_or_else(
            || AppError::Other(format!("Metadata file missing for snapshot: {}", sid)),
        )?;
        let meta_str = fs::read_to_string(&meta_path)?;
        let meta: SnapshotMeta = serde_json::from_str(&meta_str)?;

        let hier_path = snapshot_dir.join(format!("{}_hierarchy.json", meta.timestamp_slug));
        let hier_path = if hier_path.is_file() {
            hier_path
        } else {
            find_file_with_suffix(&snapshot_dir, "_hierarchy.json")?.ok_or_else(|| {
                AppError::Other(format!("Hierarchy JSON missing for snapshot: {}", sid))
            })?
        };
        let hier_str = fs::read_to_string(&hier_path)?;
        let mut capture: LayoutCaptureResponse = serde_json::from_str(&hier_str)?;

        let png_path = snapshot_dir.join(format!("{}_screenshot.png", meta.timestamp_slug));
        let png_path = if png_path.is_file() {
            Some(png_path)
        } else {
            find_file_with_suffix(&snapshot_dir, "_screenshot.png")?
        };
        if let Some(png_file) = png_path {
            let png_bytes = fs::read(&png_file)?;
            if !png_bytes.is_empty() {
                capture.screenshot_base64 =
                    base64::engine::general_purpose::STANDARD.encode(&png_bytes);
            }
        }

        Ok(SnapshotDetail { meta, capture })
    })
    .await
    .map_err(|e| AppError::Other(format!("Load snapshot task panicked: {}", e)))?
}

/// Load a saved snapshot's metadata, view hierarchy, and re-encoded screenshot PNG.
pub async fn load_snapshot(snapshot_id: &str) -> AppResult<SnapshotDetail> {
    let root = snapshots_root_dir()?;
    load_snapshot_in_dir(&root, snapshot_id).await
}

/// Internal helper that deletes a snapshot by ID from `base_dir`.
pub async fn delete_snapshot_in_dir(base_dir: &Path, snapshot_id: &str) -> AppResult<()> {
    validate_snapshot_id(snapshot_id)?;
    let snapshot_dir = base_dir.join(snapshot_id);
    let sid = snapshot_id.to_string();

    tokio::task::spawn_blocking(move || -> AppResult<()> {
        if !snapshot_dir.exists() {
            return Err(AppError::Other(format!("Snapshot not found: {}", sid)));
        }
        fs::remove_dir_all(&snapshot_dir)?;
        Ok(())
    })
    .await
    .map_err(|e| AppError::Other(format!("Delete snapshot task panicked: {}", e)))?
}

/// Delete a saved snapshot folder from the local snapshot library.
pub async fn delete_snapshot(snapshot_id: &str) -> AppResult<()> {
    let root = snapshots_root_dir()?;
    delete_snapshot_in_dir(&root, snapshot_id).await
}

/// Internal helper that exports a snapshot from `base_dir` to a `.zip` bundle.
pub async fn export_snapshot_bundle_in_dir(
    base_dir: &Path,
    snapshot_id: &str,
    dest_zip_path: &str,
) -> AppResult<String> {
    validate_snapshot_id(snapshot_id)?;
    let snapshot_dir = base_dir.join(snapshot_id);
    let sid = snapshot_id.to_string();
    let dest = PathBuf::from(dest_zip_path);
    let dest_str = dest_zip_path.to_string();

    tokio::task::spawn_blocking(move || -> AppResult<String> {
        if !snapshot_dir.is_dir() {
            return Err(AppError::Other(format!("Snapshot not found: {}", sid)));
        }

        let meta_path = find_file_with_suffix(&snapshot_dir, "_metadata.json")?.ok_or_else(
            || AppError::Other(format!("Metadata file missing for snapshot: {}", sid)),
        )?;
        let meta_str = fs::read_to_string(&meta_path)?;
        let meta: SnapshotMeta = serde_json::from_str(&meta_str)?;
        let ts = &meta.timestamp_slug;

        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }

        let file = File::create(&dest)?;
        let mut zip = ZipWriter::new(file);

        let entries = [
            (format!("{}_screenshot.png", ts), CompressionMethod::Stored),
            (
                format!("{}_hierarchy.xml", ts),
                CompressionMethod::Deflated,
            ),
            (
                format!("{}_hierarchy.json", ts),
                CompressionMethod::Deflated,
            ),
            (
                format!("{}_metadata.json", ts),
                CompressionMethod::Deflated,
            ),
        ];

        for (file_name, method) in entries {
            let full_path = snapshot_dir.join(&file_name);
            if full_path.is_file() {
                let bytes = fs::read(&full_path)?;
                let options = SimpleFileOptions::default().compression_method(method);
                zip.start_file(&file_name, options)?;
                zip.write_all(&bytes)?;
            }
        }

        zip.finish()?;
        Ok(dest_str)
    })
    .await
    .map_err(|e| AppError::Other(format!("Export snapshot bundle task panicked: {}", e)))?
}

/// Export a saved snapshot's matching-timestamp files into a `.zip` bundle.
pub async fn export_snapshot_bundle(snapshot_id: &str, dest_zip_path: &str) -> AppResult<String> {
    let root = snapshots_root_dir()?;
    export_snapshot_bundle_in_dir(&root, snapshot_id, dest_zip_path).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{LayoutBounds, LayoutNode};
    use std::collections::BTreeMap;
    use zip::ZipArchive;

    fn sample_capture() -> LayoutCaptureResponse {
        let root = LayoutNode {
            id: "n0".to_string(),
            index: 0,
            class_name: "android.widget.FrameLayout".to_string(),
            short_class: "FrameLayout".to_string(),
            resource_id: "android:id/content".to_string(),
            text: String::new(),
            content_desc: String::new(),
            package_name: "com.example.demo".to_string(),
            bounds: LayoutBounds {
                left: 0,
                top: 0,
                right: 1080,
                bottom: 2400,
                width: 1080,
                height: 2400,
            },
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
            xpath: "/FrameLayout".to_string(),
            view_hash: "abc123".to_string(),
            visibility: "VISIBLE".to_string(),
            view_flags: String::new(),
            view_count: 1,
            will_not_draw: false,
            padding: [0, 0, 0, 0],
            margin: None,
            baseline: -1,
            profile: None,
            properties: BTreeMap::new(),
            children: Vec::new(),
        };

        // Minimal PNG signature bytes for round-trip base64 verification
        let fake_png: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let screenshot_base64 = base64::engine::general_purpose::STANDARD.encode(fake_png);

        LayoutCaptureResponse {
            screenshot_base64,
            screen_width: 1080,
            screen_height: 2400,
            density: 420,
            active_activity: "com.example.demo.MainActivity".to_string(),
            active_package: "com.example.demo".to_string(),
            source: "dumpsys".to_string(),
            jdwp_pid: None,
            jdwp_view_root: None,
            node_count: 1,
            root,
            raw_xml: "<hierarchy><node class=\"android.widget.FrameLayout\"/></hierarchy>"
                .to_string(),
            elapsed_ms: 42,
        }
    }

    #[test]
    fn test_parse_device_capabilities_unrooted_user_build() {
        let raw = "__BT__=user\n__DBG__=0\n__ID__=2000\n__SU__=\n";
        let caps = parse_device_capabilities(raw);
        assert_eq!(caps.build_type, "user");
        assert!(!caps.is_debuggable_build);
        assert!(!caps.adbd_root);
        assert!(!caps.is_rooted);
    }

    #[test]
    fn test_parse_device_capabilities_userdebug_adbd_root() {
        let raw = "__BT__=userdebug\n__DBG__=1\n__ID__=0\n__SU__=/system/xbin/su\n";
        let caps = parse_device_capabilities(raw);
        assert_eq!(caps.build_type, "userdebug");
        assert!(caps.is_debuggable_build);
        assert!(caps.adbd_root);
        assert!(caps.is_rooted);
    }

    #[test]
    fn test_parse_device_capabilities_user_build_rooted_via_su() {
        let raw = "__BT__=user\n__DBG__=0\n__ID__=2000\n__SU__=/system/bin/su\n";
        let caps = parse_device_capabilities(raw);
        assert_eq!(caps.build_type, "user");
        assert!(!caps.is_debuggable_build);
        assert!(!caps.adbd_root);
        assert!(caps.is_rooted);
    }

    #[test]
    fn test_parse_device_capabilities_eng_build_without_root() {
        let raw = "__BT__=eng\n__DBG__=0\n__ID__=2000\n__SU__=\n";
        let caps = parse_device_capabilities(raw);
        assert_eq!(caps.build_type, "eng");
        assert!(caps.is_debuggable_build);
        assert!(!caps.adbd_root);
        assert!(!caps.is_rooted);
    }

    #[tokio::test]
    async fn test_snapshot_save_list_load_export_delete_roundtrip() {
        let temp_base = std::env::temp_dir().join(format!(
            "de_snapshot_test_{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&temp_base).expect("create temp base dir");

        let capture = sample_capture();
        let props = DeviceBuildProps {
            device_model: "SM-S928B".to_string(),
            android_version: "15".to_string(),
            api_level: "35".to_string(),
            build_display: "AP3A.240905.015".to_string(),
            build_type: "user".to_string(),
        };

        // 1. Save
        let meta = save_layout_snapshot_in_dir(
            &temp_base,
            "R5CT123456A",
            "Transient glitch",
            &capture,
            props,
        )
        .await
        .expect("save snapshot");

        assert_eq!(meta.label, "Transient glitch");
        assert_eq!(meta.serial, "R5CT123456A");
        assert_eq!(meta.device_model, "SM-S928B");
        assert_eq!(meta.active_package, "com.example.demo");
        assert!(meta.id.starts_with(&meta.timestamp_slug));

        // Verify hierarchy.json does NOT contain screenshot_base64
        let snap_dir = temp_base.join(&meta.id);
        let hier_json_path = snap_dir.join(format!("{}_hierarchy.json", meta.timestamp_slug));
        let hier_json_raw = fs::read_to_string(&hier_json_path).expect("read hierarchy.json");
        let saved_hier: LayoutCaptureResponse =
            serde_json::from_str(&hier_json_raw).expect("parse hierarchy.json");
        assert!(saved_hier.screenshot_base64.is_empty());

        // 2. List
        let listed = list_snapshots_in_dir(&temp_base)
            .await
            .expect("list snapshots");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0], meta);

        // 3. Load (re-encodes screenshot_base64 from PNG)
        let detail = load_snapshot_in_dir(&temp_base, &meta.id)
            .await
            .expect("load snapshot");
        assert_eq!(detail.meta, meta);
        assert_eq!(detail.capture.screenshot_base64, capture.screenshot_base64);
        assert_eq!(detail.capture.raw_xml, capture.raw_xml);
        assert_eq!(detail.capture.node_count, 1);

        // Reject path traversal IDs
        assert!(load_snapshot_in_dir(&temp_base, "../escape").await.is_err());
        assert!(delete_snapshot_in_dir(&temp_base, "a/b").await.is_err());
        assert!(delete_snapshot_in_dir(&temp_base, "a\\b").await.is_err());

        // 4. Export ZIP bundle
        let zip_path = temp_base.join("bundle.zip");
        let exported = export_snapshot_bundle_in_dir(
            &temp_base,
            &meta.id,
            zip_path.to_str().expect("zip path str"),
        )
        .await
        .expect("export zip bundle");
        assert_eq!(exported, zip_path.to_string_lossy());
        assert!(zip_path.is_file());

        {
            let zip_file = File::open(&zip_path).expect("open exported zip");
            let mut archive = ZipArchive::new(zip_file).expect("read zip archive");
            assert_eq!(archive.len(), 4);

            let png_name = format!("{}_screenshot.png", meta.timestamp_slug);
            let xml_name = format!("{}_hierarchy.xml", meta.timestamp_slug);
            let json_name = format!("{}_hierarchy.json", meta.timestamp_slug);
            let meta_name = format!("{}_metadata.json", meta.timestamp_slug);

            let png_entry = archive.by_name(&png_name).expect("png entry");
            assert_eq!(png_entry.compression(), CompressionMethod::Stored);
            drop(png_entry);

            let xml_entry = archive.by_name(&xml_name).expect("xml entry");
            assert_eq!(xml_entry.compression(), CompressionMethod::Deflated);
            drop(xml_entry);

            assert!(archive.by_name(&json_name).is_ok());
            assert!(archive.by_name(&meta_name).is_ok());
        }

        // 5. Delete
        delete_snapshot_in_dir(&temp_base, &meta.id)
            .await
            .expect("delete snapshot");
        assert!(!snap_dir.exists());

        let after_delete = list_snapshots_in_dir(&temp_base)
            .await
            .expect("list after delete");
        assert!(after_delete.is_empty());

        let _ = fs::remove_dir_all(&temp_base);
    }
}
