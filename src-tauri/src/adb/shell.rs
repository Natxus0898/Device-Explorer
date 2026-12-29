use std::collections::{HashMap, HashSet};
use std::time::Instant;
use chrono::{NaiveDate, NaiveDateTime, TimeZone, Utc};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::adb::protocol::{open_exec_stream, run_exec_bytes, run_root_service};
use crate::adb::sync::join_remote_path;
use crate::error::{AppError, AppResult};
use crate::models::{
    DashboardInfo, FileEntry, LintHit, LintIssueType, SearchHitEvent, StoragePartition,
};

/// Safe POSIX single-quote escaping: `'foo'` with internal `'` replaced by `'\''`.
pub fn shell_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for ch in s.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

pub fn wrap_root(cmd: &str, use_root: bool) -> String {
    if use_root {
        format!("su -c {}", shell_escape(cmd))
    } else {
        cmd.to_string()
    }
}

pub async fn run_shell(serial: &str, cmd: &str, use_root: bool) -> AppResult<String> {
    let full_cmd = wrap_root(cmd, use_root);
    let bytes = run_exec_bytes(serial, &full_cmd).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

const RC_MARKER: &str = "__DE_RC__:";

pub async fn run_shell_checked(serial: &str, cmd: &str, use_root: bool) -> AppResult<String> {
    let wrapped = format!("({}); printf '\\n{}:%d\\n' $?", cmd, RC_MARKER.trim_end_matches(':'));
    let output = run_shell(serial, &wrapped, use_root).await?;
    let clean = output.replace('\r', "");
    if let Some(idx) = clean.rfind(RC_MARKER) {
        let body = clean[..idx].trim().to_string();
        let rc_str = clean[idx + RC_MARKER.len()..].trim();
        let rc: i32 = rc_str.parse().unwrap_or(0);
        if rc != 0 {
            let msg = if body.is_empty() {
                format!("Shell command exited with code {}", rc)
            } else {
                body
            };
            return Err(AppError::Adb(msg));
        }
        Ok(body)
    } else {
        Ok(clean.trim().to_string())
    }
}

/// Convert a 10-char POSIX permission string (e.g. `drwxr-xr-x`) into numeric mode bits.
pub fn permissions_to_mode(perms: &str) -> u32 {
    let b = perms.as_bytes();
    if b.len() < 10 {
        return 0;
    }
    let mut mode: u32 = match b[0] {
        b'd' => 0o040000,
        b'l' => 0o120000,
        b'c' => 0o020000,
        b'b' => 0o060000,
        b'p' => 0o010000,
        b's' => 0o140000,
        _ => 0o100000,
    };
    if b.get(1) == Some(&b'r') { mode |= 0o400; }
    if b.get(2) == Some(&b'w') { mode |= 0o200; }
    match b.get(3).copied() {
        Some(b'x') => mode |= 0o100,
        Some(b's') => mode |= 0o4100,
        Some(b'S') => mode |= 0o4000,
        _ => {}
    }
    if b.get(4) == Some(&b'r') { mode |= 0o040; }
    if b.get(5) == Some(&b'w') { mode |= 0o020; }
    match b.get(6).copied() {
        Some(b'x') => mode |= 0o010,
        Some(b's') => mode |= 0o2010,
        Some(b'S') => mode |= 0o2000,
        _ => {}
    }
    if b.get(7) == Some(&b'r') { mode |= 0o004; }
    if b.get(8) == Some(&b'w') { mode |= 0o002; }
    match b.get(9).copied() {
        Some(b'x') => mode |= 0o001,
        Some(b't') => mode |= 0o1001,
        Some(b'T') => mode |= 0o1000,
        _ => {}
    }
    mode
}

/// Parse Android toybox / busybox `ls -la` output into `Vec<FileEntry>`.
pub fn parse_ls_la(output: &str, parent_dir: &str) -> Vec<FileEntry> {
    let mut entries = Vec::new();
    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r').trim();
        if line.is_empty() || line.starts_with("total ") {
            continue;
        }
        if let Some(entry) = parse_ls_line(line, parent_dir) {
            if entry.name != "." && entry.name != ".." {
                entries.push(entry);
            }
        }
    }
    entries
}

fn parse_ls_line(line: &str, parent_dir: &str) -> Option<FileEntry> {
    let first_byte = *line.as_bytes().first()?;
    if !matches!(first_byte, b'-' | b'd' | b'l' | b'c' | b'b' | b'p' | b's') {
        return None;
    }

    let mut tokens: Vec<(usize, usize, &str)> = Vec::with_capacity(10);
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        tokens.push((start, i, &line[start..i]));
        if tokens.len() >= 9 {
            break;
        }
    }

    if tokens.len() < 6 {
        return None;
    }

    let raw_perms = tokens[0].2;
    let perms = if raw_perms.len() >= 10 {
        &raw_perms[..10]
    } else {
        raw_perms
    };
    let is_symlink = perms.starts_with('l');
    let is_char_or_blk = perms.starts_with('c') || perms.starts_with('b');

    let mut date_idx: Option<usize> = None;
    let mut is_iso_date = false;
    for idx in 3..tokens.len().saturating_sub(1) {
        let tok = tokens[idx].2;
        let tb = tok.as_bytes();
        if tok.len() == 10 && tb.get(4) == Some(&b'-') && tb.get(7) == Some(&b'-') {
            date_idx = Some(idx);
            is_iso_date = true;
            break;
        }
        if tok.len() == 3 && is_month_abbr(tok) && idx + 2 < tokens.len() {
            date_idx = Some(idx);
            is_iso_date = false;
            break;
        }
    }

    let d_idx = date_idx?;
    let (modified, name_tok_idx) = if is_iso_date {
        let date_str = tokens[d_idx].2;
        let time_str = tokens.get(d_idx + 1)?.2;
        let ts = parse_iso_datetime(date_str, time_str).unwrap_or(0);
        (ts, d_idx + 2)
    } else {
        let mon = tokens[d_idx].2;
        let day = tokens.get(d_idx + 1)?.2;
        let ty = tokens.get(d_idx + 2)?.2;
        let ts = parse_bsd_datetime(mon, day, ty).unwrap_or(0);
        (ts, d_idx + 3)
    };

    if name_tok_idx >= tokens.len() {
        return None;
    }

    let size: u64 = if is_char_or_blk {
        0
    } else if d_idx >= 1 {
        tokens[d_idx - 1].2.parse::<u64>().unwrap_or(0)
    } else {
        0
    };

    let name_start = tokens[name_tok_idx].0;
    let raw_name = line[name_start..].trim();
    if raw_name.is_empty() {
        return None;
    }

    let (name, symlink_target) = if is_symlink {
        if let Some((n, t)) = raw_name.split_once(" -> ") {
            (n.to_string(), Some(t.to_string()))
        } else {
            (raw_name.to_string(), None)
        }
    } else {
        (raw_name.to_string(), None)
    };

    let is_dir = perms.starts_with('d')
        || (is_symlink && is_likely_dir_symlink(&name, symlink_target.as_deref()));
    let mode = permissions_to_mode(perms);
    let path = join_remote_path(parent_dir, &name);

    Some(FileEntry {
        name,
        path,
        is_dir,
        is_symlink,
        symlink_target,
        size,
        mode,
        permissions: perms.to_string(),
        modified,
    })
}

fn is_likely_dir_symlink(name: &str, target: Option<&str>) -> bool {
    if matches!(
        name,
        "sdcard" | "etc" | "bin" | "d" | "vendor" | "product" | "system_ext" | "odm" | "charger"
    ) {
        return true;
    }
    if let Some(t) = target {
        if t.ends_with('/') {
            return true;
        }
        if matches!(
            t,
            "/storage/emulated/0"
                | "/storage/self/primary"
                | "/system/etc"
                | "/system/bin"
                | "/sys/kernel/debug"
                | "/system/product"
                | "/system/system_ext"
                | "/system/vendor"
                | "/vendor/odm"
        ) {
            return true;
        }
        let last = t.rsplit('/').next().unwrap_or("");
        if !last.is_empty() && !last.contains('.') {
            return true;
        }
    }
    false
}

fn is_month_abbr(s: &str) -> bool {
    matches!(
        s,
        "Jan" | "Feb" | "Mar" | "Apr" | "May" | "Jun" | "Jul" | "Aug" | "Sep" | "Oct" | "Nov" | "Dec"
    )
}

fn parse_iso_datetime(date_str: &str, time_str: &str) -> Option<i64> {
    let fmt = if time_str.len() == 8 {
        "%Y-%m-%d %H:%M:%S"
    } else {
        "%Y-%m-%d %H:%M"
    };
    let combined = format!("{} {}", date_str, time_str);
    NaiveDateTime::parse_from_str(&combined, fmt)
        .ok()
        .map(|dt| Utc.from_utc_datetime(&dt).timestamp())
}

fn parse_bsd_datetime(mon: &str, day: &str, time_or_year: &str) -> Option<i64> {
    let m = match mon {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let d: u32 = day.parse().ok()?;
    if let Some((hh, mm)) = time_or_year.split_once(':') {
        let year = Utc::now().format("%Y").to_string().parse::<i32>().unwrap_or(2026);
        let h: u32 = hh.parse().ok()?;
        let min: u32 = mm.parse().ok()?;
        let dt = NaiveDate::from_ymd_opt(year, m, d)?.and_hms_opt(h, min, 0)?;
        Some(Utc.from_utc_datetime(&dt).timestamp())
    } else {
        let year: i32 = time_or_year.parse().ok()?;
        let dt = NaiveDate::from_ymd_opt(year, m, d)?.and_hms_opt(0, 0, 0)?;
        Some(Utc.from_utc_datetime(&dt).timestamp())
    }
}

pub async fn list_directory_shell(
    serial: &str,
    path: &str,
    use_root: bool,
) -> AppResult<Vec<FileEntry>> {
    let target = if path == "/" {
        "/".to_string()
    } else {
        format!("{}/", path.trim_end_matches('/'))
    };
    let cmd = format!("ls -la -- {} 2>&1", shell_escape(&target));
    let output = run_shell_checked(serial, &cmd, use_root).await?;
    Ok(parse_ls_la(&output, path))
}

pub async fn path_exists(serial: &str, path: &str, use_root: bool) -> AppResult<bool> {
    let cmd = format!("if [ -e {} ]; then echo 1; else echo 0; fi", shell_escape(path));
    let out = run_shell(serial, &cmd, use_root).await?;
    Ok(out.trim() == "1")
}

pub async fn create_file(serial: &str, path: &str, use_root: bool) -> AppResult<()> {
    let cmd = format!("touch -- {}", shell_escape(path));
    run_shell_checked(serial, &cmd, use_root).await?;
    Ok(())
}

pub async fn create_folder(serial: &str, path: &str, use_root: bool) -> AppResult<()> {
    let cmd = format!("mkdir -p -- {}", shell_escape(path));
    run_shell_checked(serial, &cmd, use_root).await?;
    Ok(())
}

pub async fn create_folders_batched(
    serial: &str,
    dirs: &[String],
    use_root: bool,
) -> AppResult<()> {
    if dirs.is_empty() {
        return Ok(());
    }
    for chunk in dirs.chunks(50) {
        let escaped: Vec<String> = chunk.iter().map(|p| shell_escape(p)).collect();
        let cmd = format!("mkdir -p -- {}", escaped.join(" "));
        run_shell_checked(serial, &cmd, use_root).await?;
    }
    Ok(())
}

pub async fn delete_items(serial: &str, paths: &[String], use_root: bool) -> AppResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    for chunk in paths.chunks(50) {
        let escaped: Vec<String> = chunk.iter().map(|p| shell_escape(p)).collect();
        let cmd = format!("rm -rf -- {}", escaped.join(" "));
        run_shell_checked(serial, &cmd, use_root).await?;
    }
    Ok(())
}

pub async fn delete_items_quiet(serial: &str, paths: &[String], use_root: bool) {
    let _ = delete_items(serial, paths, use_root).await;
}

pub async fn rename_item(
    serial: &str,
    old_path: &str,
    new_path: &str,
    use_root: bool,
) -> AppResult<()> {
    if old_path == new_path {
        return Ok(());
    }
    let is_case_only = old_path.eq_ignore_ascii_case(new_path);
    if is_case_only {
        let parent = old_path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
        let tmp_name = format!(".de-rename-{}", Uuid::new_v4().simple());
        let tmp_path = if parent.is_empty() {
            format!("/{}", tmp_name)
        } else {
            format!("{}/{}", parent, tmp_name)
        };
        let step1 = format!("mv -- {} {}", shell_escape(old_path), shell_escape(&tmp_path));
        run_shell_checked(serial, &step1, use_root).await?;

        let step2 = format!("mv -- {} {}", shell_escape(&tmp_path), shell_escape(new_path));
        if let Err(err) = run_shell_checked(serial, &step2, use_root).await {
            let rollback = format!("mv -- {} {}", shell_escape(&tmp_path), shell_escape(old_path));
            let _ = run_shell_checked(serial, &rollback, use_root).await;
            return Err(err);
        }
        Ok(())
    } else {
        let cmd = format!("mv -- {} {}", shell_escape(old_path), shell_escape(new_path));
        run_shell_checked(serial, &cmd, use_root).await?;
        Ok(())
    }
}

pub async fn batch_rename(
    serial: &str,
    renames: &[(String, String)],
    use_root: bool,
) -> AppResult<()> {
    if renames.is_empty() {
        return Ok(());
    }
    for chunk in renames.chunks(40) {
        let mut cmds = Vec::with_capacity(chunk.len() * 2);
        for (old_p, new_p) in chunk {
            if old_p == new_p {
                continue;
            }
            if old_p.eq_ignore_ascii_case(new_p) {
                let parent = old_p.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
                let tmp_name = format!(".de-rename-{}", Uuid::new_v4().simple());
                let tmp_path = if parent.is_empty() {
                    format!("/{}", tmp_name)
                } else {
                    format!("{}/{}", parent, tmp_name)
                };
                cmds.push(format!(
                    "mv -- {} {} && mv -- {} {}",
                    shell_escape(old_p),
                    shell_escape(&tmp_path),
                    shell_escape(&tmp_path),
                    shell_escape(new_p)
                ));
            } else {
                cmds.push(format!(
                    "mv -- {} {}",
                    shell_escape(old_p),
                    shell_escape(new_p)
                ));
            }
        }
        if !cmds.is_empty() {
            let script = cmds.join(" && ");
            run_shell_checked(serial, &script, use_root).await?;
        }
    }
    Ok(())
}

pub async fn copy_on_device(
    serial: &str,
    sources: &[String],
    dest_dir: &str,
    use_root: bool,
) -> AppResult<()> {
    if sources.is_empty() {
        return Ok(());
    }
    let dst = shell_escape(dest_dir);
    for chunk in sources.chunks(50) {
        let srcs: Vec<String> = chunk.iter().map(|s| shell_escape(s)).collect();
        let cmd = format!("cp -r -- {} {}", srcs.join(" "), dst);
        run_shell_checked(serial, &cmd, use_root).await?;
    }
    Ok(())
}

pub async fn move_on_device(
    serial: &str,
    sources: &[String],
    dest_dir: &str,
    use_root: bool,
) -> AppResult<()> {
    if sources.is_empty() {
        return Ok(());
    }
    let dst = shell_escape(dest_dir);
    for chunk in sources.chunks(50) {
        let srcs: Vec<String> = chunk.iter().map(|s| shell_escape(s)).collect();
        let cmd = format!("mv -- {} {}", srcs.join(" "), dst);
        run_shell_checked(serial, &cmd, use_root).await?;
    }
    Ok(())
}

pub async fn enable_root(serial: &str) -> AppResult<bool> {
    if let Ok(resp) = run_root_service(serial).await {
        let lower = resp.to_lowercase();
        if lower.contains("already running as root") {
            return Ok(true);
        }
        if lower.contains("restarting adbd as root") {
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            return Ok(true);
        }
    }

    if let Ok(out) = run_shell(serial, "su -c id", false).await {
        if out.contains("uid=0") {
            return Ok(true);
        }
    }
    Ok(false)
}

pub async fn get_dashboard_info(serial: &str) -> AppResult<DashboardInfo> {
    let started = Instant::now();
    // Query only the needed properties instead of dumping 800+ lines of `getprop`
    // for ~10x smaller payload and faster round-trip.
    let cmd = concat!(
        "echo __DE_PROP__; ",
        "for k in ro.product.model ro.product.vendor.model ro.product.device ro.product.name ",
        "ro.build.version.release ro.build.version.sdk ro.product.cpu.abi ro.build.version.security_patch; do ",
        "v=$(getprop $k 2>/dev/null); [ -n \"$v\" ] && echo \"[$k]: [$v]\"; done; ",
        "echo __DE_BATT__; dumpsys battery 2>/dev/null; ",
        "echo __DE_DF__; df -k 2>/dev/null; ",
        "echo __DE_MEM__; cat /proc/meminfo 2>/dev/null"
    );
    let raw = run_shell(serial, cmd, false).await?;
    let elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(parse_dashboard_output(serial, &raw, elapsed_ms))
}

pub fn parse_dashboard_output(serial: &str, raw: &str, elapsed_ms: u64) -> DashboardInfo {
    let clean = raw.replace('\r', "");
    let prop_sec = extract_section(&clean, "__DE_PROP__", Some("__DE_BATT__"));
    let batt_sec = extract_section(&clean, "__DE_BATT__", Some("__DE_DF__"));
    let df_sec = extract_section(&clean, "__DE_DF__", Some("__DE_MEM__"));
    let mem_sec = extract_section(&clean, "__DE_MEM__", None);

    let mut props: HashMap<String, String> = HashMap::new();
    for line in prop_sec.lines() {
        if let Some((k, v)) = line.split_once("]: [") {
            let key = k.trim().trim_start_matches('[').to_string();
            let val = v.trim().trim_end_matches(']').to_string();
            props.insert(key, val);
        }
    }

    let model = props
        .get("ro.product.model")
        .or_else(|| props.get("ro.product.vendor.model"))
        .cloned()
        .unwrap_or_else(|| "Unknown".into());
    let device = props
        .get("ro.product.device")
        .or_else(|| props.get("ro.product.name"))
        .cloned()
        .unwrap_or_else(|| "Unknown".into());
    let android_version = props
        .get("ro.build.version.release")
        .cloned()
        .unwrap_or_else(|| "Unknown".into());
    let api_level = props
        .get("ro.build.version.sdk")
        .cloned()
        .unwrap_or_else(|| "Unknown".into());
    let abi = props
        .get("ro.product.cpu.abi")
        .cloned()
        .unwrap_or_else(|| "Unknown".into());
    let security_patch = props
        .get("ro.build.version.security_patch")
        .cloned()
        .unwrap_or_else(|| "Unknown".into());

    let mut battery_level: i32 = 0;
    let mut battery_status = "Unknown".to_string();
    let mut battery_temp_c: f64 = 0.0;
    let mut battery_health = "Unknown".to_string();
    let mut battery_tech = "Unknown".to_string();

    for line in batt_sec.lines() {
        let trimmed = line.trim();
        if let Some((k, v)) = trimmed.split_once(':') {
            let val = v.trim();
            match k.trim() {
                "level" => battery_level = val.parse().unwrap_or(0),
                "status" => {
                    battery_status = match val {
                        "1" => "Unknown",
                        "2" => "Charging",
                        "3" => "Discharging",
                        "4" => "Not Charging",
                        "5" => "Full",
                        other => other,
                    }
                    .to_string();
                }
                "temperature" => {
                    if let Ok(t) = val.parse::<f64>() {
                        battery_temp_c = (t / 10.0 * 10.0).round() / 10.0;
                    }
                }
                "health" => {
                    battery_health = match val {
                        "1" => "Unknown",
                        "2" => "Good",
                        "3" => "Overheat",
                        "4" => "Dead",
                        "5" => "Over Voltage",
                        "6" => "Unspecified Failure",
                        "7" => "Cold",
                        other => other,
                    }
                    .to_string();
                }
                "technology" => battery_tech = val.to_string(),
                _ => {}
            }
        }
    }

    let mut mem_total_kb: u64 = 0;
    let mut mem_avail_kb: Option<u64> = None;
    let mut mem_free_kb: u64 = 0;
    let mut buffers_kb: u64 = 0;
    let mut cached_kb: u64 = 0;
    for line in mem_sec.lines() {
        if let Some((k, v)) = line.split_once(':') {
            let num = v
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            match k.trim() {
                "MemTotal" => mem_total_kb = num,
                "MemAvailable" => mem_avail_kb = Some(num),
                "MemFree" => mem_free_kb = num,
                "Buffers" => buffers_kb = num,
                "Cached" => cached_kb = num,
                _ => {}
            }
        }
    }
    let ram_total_bytes = mem_total_kb.saturating_mul(1024);
    let ram_available_bytes = mem_avail_kb
        .unwrap_or_else(|| mem_free_kb.saturating_add(buffers_kb).saturating_add(cached_kb))
        .saturating_mul(1024);
    let ram_used_bytes = ram_total_bytes.saturating_sub(ram_available_bytes);

    let storage = parse_df_k(df_sec);

    DashboardInfo {
        model,
        device,
        serial: serial.to_string(),
        android_version,
        api_level,
        abi,
        security_patch,
        battery_level,
        battery_status,
        battery_temp_c,
        battery_health,
        battery_tech,
        ram_total_bytes,
        ram_used_bytes,
        ram_available_bytes,
        storage,
        elapsed_ms,
    }
}

fn extract_section<'a>(text: &'a str, start_marker: &str, end_marker: Option<&str>) -> &'a str {
    let Some(start) = text.find(start_marker) else {
        return "";
    };
    let after = &text[start + start_marker.len()..];
    match end_marker.and_then(|m| after.find(m)) {
        Some(end) => &after[..end],
        None => after,
    }
}

fn parse_df_k(df_sec: &str) -> Vec<StoragePartition> {
    let mut all = Vec::new();
    let mut pending_fs: Option<String> = None;
    for line in df_sec.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("Filesystem") {
            pending_fs = None;
            continue;
        }
        let joined: String;
        let effective = if let Some(fs) = pending_fs.take() {
            joined = format!("{} {}", fs, trimmed);
            joined.as_str()
        } else {
            trimmed
        };
        let parts: Vec<&str> = effective.split_whitespace().collect();
        if parts.len() == 1 {
            pending_fs = Some(parts[0].to_string());
            continue;
        }
        if parts.len() < 6 {
            continue;
        }
        let filesystem = parts[0].to_string();
        let total_kb: u64 = match parts.get(1).and_then(|s| s.parse().ok()) {
            Some(v) if v > 0 => v,
            _ => continue,
        };
        let used_kb: u64 = parts.get(2).and_then(|s| s.parse().ok()).unwrap_or(0);
        let free_kb: u64 = parts.get(3).and_then(|s| s.parse().ok()).unwrap_or(0);
        let use_percent: f64 = parts
            .get(4)
            .map(|s| s.trim_end_matches('%'))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or_else(|| {
                if total_kb > 0 {
                    (used_kb as f64 / total_kb as f64) * 100.0
                } else {
                    0.0
                }
            });
        let mount = parts[5..].join(" ");

        if mount.starts_with("/apex/")
            || mount.starts_with("/dev")
            || mount.starts_with("/sys")
            || mount.starts_with("/proc")
            || filesystem == "tmpfs"
            || filesystem == "none"
        {
            continue;
        }

        all.push(StoragePartition {
            mount,
            filesystem,
            total_bytes: total_kb.saturating_mul(1024),
            used_bytes: used_kb.saturating_mul(1024),
            free_bytes: free_kb.saturating_mul(1024),
            use_percent,
        });
    }

    let priority = [
        "/data",
        "/storage/emulated/0",
        "/storage/emulated",
        "/sdcard",
        "/",
        "/system",
        "/vendor",
        "/product",
        "/cache",
    ];

    all.sort_by_key(|p| {
        priority
            .iter()
            .position(|m| *m == p.mount)
            .unwrap_or(priority.len() + 1)
    });

    let mut seen_mounts: HashSet<String> = HashSet::new();
    let mut result = Vec::new();
    for p in all {
        if seen_mounts.insert(p.mount.clone()) {
            result.push(p);
        }
    }
    result
}

#[allow(clippy::too_many_arguments)]
pub async fn run_device_search_stream(
    app: AppHandle,
    serial: String,
    search_id: String,
    root_path: String,
    name_query: String,
    content_query: String,
    use_root: bool,
    cancel_token: CancellationToken,
) {
    let root_clean = if root_path.is_empty() {
        "/".to_string()
    } else {
        root_path
    };
    let prune = if root_clean == "/" {
        "\\( -path /proc -o -path /sys -o -path /dev \\) -prune -o "
    } else {
        ""
    };

    let name_trimmed = name_query.trim();
    let content_trimmed = content_query.trim();

    let cmd = if !content_trimmed.is_empty() {
        let name_filter = if !name_trimmed.is_empty() {
            format!("-iname {} ", shell_escape(&format!("*{}*", name_trimmed)))
        } else {
            String::new()
        };
        format!(
            "find {} {}-type f {} -exec grep -l -i -F -- {} {{}} + 2>/dev/null",
            shell_escape(&root_clean),
            prune,
            name_filter,
            shell_escape(content_trimmed)
        )
    } else {
        let name_filter = if !name_trimmed.is_empty() {
            format!("-iname {} ", shell_escape(&format!("*{}*", name_trimmed)))
        } else {
            String::new()
        };
        format!(
            "find {} {}{}-print 2>/dev/null",
            shell_escape(&root_clean),
            prune,
            name_filter
        )
    };

    let full_cmd = wrap_root(&cmd, use_root);
    let stream = match open_exec_stream(&serial, &full_cmd).await {
        Ok(s) => s,
        Err(e) => {
            let _ = app.emit(
                "search-hit",
                SearchHitEvent {
                    search_id,
                    path: String::new(),
                    name: String::new(),
                    is_dir: false,
                    done: true,
                    error: Some(e.to_string()),
                },
            );
            return;
        }
    };

    let mut reader = BufReader::new(stream);
    let mut line_buf: Vec<u8> = Vec::with_capacity(512);
    let mut count = 0usize;
    let max_hits = 5000usize;

    loop {
        line_buf.clear();
        tokio::select! {
            _ = cancel_token.cancelled() => {
                break;
            }
            next = reader.read_until(b'\n', &mut line_buf) => {
                match next {
                    Ok(0) => break,
                    Ok(_) => {
                        let raw = String::from_utf8_lossy(&line_buf);
                        let line = raw.trim_end_matches(&['\r', '\n'][..]).trim();
                        if line.is_empty() {
                            continue;
                        }
                        let (is_dir, path) = if let Some(rest) = line.strip_prefix("D|") {
                            (true, rest.to_string())
                        } else if let Some(rest) = line.strip_prefix("F|") {
                            (false, rest.to_string())
                        } else {
                            (false, line.to_string())
                        };
                        if path == root_clean {
                            continue;
                        }
                        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
                        let _ = app.emit(
                            "search-hit",
                            SearchHitEvent {
                                search_id: search_id.clone(),
                                path,
                                name,
                                is_dir,
                                done: false,
                                error: None,
                            },
                        );
                        count += 1;
                        if count >= max_hits {
                            break;
                        }
                    }
                    Err(e) => {
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::ConnectionAborted
                                | std::io::ErrorKind::BrokenPipe
                                | std::io::ErrorKind::UnexpectedEof
                        ) {
                            break;
                        }
                        let _ = app.emit(
                            "search-hit",
                            SearchHitEvent {
                                search_id,
                                path: String::new(),
                                name: String::new(),
                                is_dir: false,
                                done: true,
                                error: Some(e.to_string()),
                            },
                        );
                        return;
                    }
                }
            }
        }
    }

    let _ = app.emit(
        "search-hit",
        SearchHitEvent {
            search_id,
            path: String::new(),
            name: String::new(),
            is_dir: false,
            done: true,
            error: None,
        },
    );
}

pub async fn run_permission_lint(
    serial: &str,
    root_path: &str,
    use_root: bool,
    ignore_system: bool,
) -> AppResult<Vec<LintHit>> {
    let root_clean = if root_path.is_empty() { "/" } else { root_path };
    let prune = if ignore_system {
        "\\( -path /system -o -path /vendor -o -path /product -o -path /apex -o -path /odm -o -path /system_ext -o -path /proc -o -path /sys -o -path /dev \\) -prune -o "
    } else if root_clean == "/" {
        "\\( -path /proc -o -path /sys -o -path /dev \\) -prune -o "
    } else {
        ""
    };

    let cmd = format!(
        "find {} {}\\( \\( -type f -perm -0002 \\) -o \\( -type d -perm -0002 ! -perm -1000 \\) -o \\( -type f -perm -4000 \\) \\) -exec ls -ld {{}} + 2>/dev/null | head -n 2000",
        shell_escape(root_clean),
        prune
    );

    let output = run_shell(serial, &cmd, use_root).await?;
    Ok(parse_lint_output(&output))
}

pub fn parse_lint_output(output: &str) -> Vec<LintHit> {
    let mut hits = Vec::new();
    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r').trim();
        if line.is_empty() {
            continue;
        }
        if let Some(entry) = parse_ls_line(line, "") {
            let perms = entry.permissions;
            let b = perms.as_bytes();
            if b.len() < 10 {
                continue;
            }
            let path = if entry.name.starts_with('/') {
                entry.name
            } else {
                entry.path
            };
            let issue_type = if b[0] == b'd' && b[8] == b'w' && b[9] != b't' && b[9] != b'T' {
                Some(LintIssueType::WorldWritableDir)
            } else if b[0] == b'-' && matches!(b.get(3), Some(b's') | Some(b'S')) {
                Some(LintIssueType::SuidBinary)
            } else if b[0] == b'-' && b[8] == b'w' {
                Some(LintIssueType::WorldWritableFile)
            } else {
                None
            };

            if let Some(issue_type) = issue_type {
                hits.push(LintHit {
                    path,
                    issue_type,
                    permissions: perms,
                });
            }
        }
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_shell_escape() {
        assert_eq!(shell_escape("/sdcard/My File.txt"), "'/sdcard/My File.txt'");
        assert_eq!(shell_escape("it's a test"), "'it'\\''s a test'");
        assert_eq!(shell_escape("$(rm -rf /)"), "'$(rm -rf /)'");
    }

    #[test]
    fn test_parse_ls_la_toybox() {
        let sample = "\
total 24
drwxrwx--x 21 root sdcard_rw 4096 2025-03-14 10:22 .
drwxr-xr-x  4 root root      4096 2025-03-14 10:20 ..
drwxrwx--x  3 root sdcard_rw 4096 2025-03-14 10:22 My Downloads
-rw-rw----  1 root sdcard_rw 12345 2025-03-14 11:05 report final.pdf
lrw-r--r--  1 root root        21 2025-01-01 00:00 sdcard -> /storage/emulated/0
";
        let entries = parse_ls_la(sample, "/");
        assert_eq!(entries.len(), 3);

        assert_eq!(entries[0].name, "My Downloads");
        assert_eq!(entries[0].path, "/My Downloads");
        assert!(entries[0].is_dir);
        assert_eq!(entries[0].permissions, "drwxrwx--x");

        let e1 = entries.get(1).unwrap();
        assert_eq!(e1.name, "report final.pdf");
        assert_eq!(e1.size, 12345);
        assert!(!e1.is_dir);

        let e2 = entries.get(2).unwrap();
        assert_eq!(e2.name, "sdcard");
        assert!(e2.is_symlink);
        assert!(e2.is_dir);
        assert_eq!(
            e2.symlink_target.as_deref(),
            Some("/storage/emulated/0")
        );
    }

    #[test]
    fn test_parse_dashboard_output() {
        let raw = "\
__DE_PROP__
[ro.product.model]: [SM-S928B]
[ro.product.device]: [e3q]
[ro.build.version.release]: [15]
[ro.build.version.sdk]: [35]
[ro.product.cpu.abi]: [arm64-v8a]
[ro.build.version.security_patch]: [2025-11-01]
__DE_BATT__
Current Battery Service state:
  status: 2
  health: 2
  level: 84
  temperature: 315
  technology: Li-ion
__DE_DF__
Filesystem     1K-blocks     Used Available Use% Mounted on
/dev/block/dm-5 240000000 60000000 180000000  25% /data
/dev/fuse       240000000 60000000 180000000  25% /storage/emulated
tmpfs             4000000      100   3999900   1% /dev
__DE_MEM__
MemTotal:       12000000 kB
MemFree:         2000000 kB
MemAvailable:    5000000 kB
";
        let info = parse_dashboard_output("ABC123", raw, 42);
        assert_eq!(info.model, "SM-S928B");
        assert_eq!(info.device, "e3q");
        assert_eq!(info.android_version, "15");
        assert_eq!(info.api_level, "35");
        assert_eq!(info.battery_level, 84);
        assert_eq!(info.battery_status, "Charging");
        assert_eq!(info.battery_health, "Good");
        assert!((info.battery_temp_c - 31.5).abs() < 0.01);
        assert_eq!(info.ram_total_bytes, 12_000_000 * 1024);
        assert_eq!(info.ram_available_bytes, 5_000_000 * 1024);
        assert_eq!(info.ram_used_bytes, 7_000_000 * 1024);
        assert_eq!(info.storage.len(), 2);
        assert_eq!(info.storage[0].mount, "/data");
        assert_eq!(info.storage.get(1).unwrap().mount, "/storage/emulated");
    }

    #[test]
    fn test_parse_lint_output() {
        let sample = "\
-rwsr-xr-x 1 root root 51200 2025-01-01 00:00 /system/bin/su
drwxrwxrwx 2 shell shell 4096 2025-01-01 00:00 /data/local/tmp/open_dir
-rw-rw-rw- 1 shell shell 128 2025-01-01 00:00 /data/local/tmp/world.txt
";
        let hits = parse_lint_output(sample);
        assert_eq!(hits.len(), 3);
        assert_eq!(hits[0].issue_type, LintIssueType::SuidBinary);
        assert_eq!(hits[0].path, "/system/bin/su");
        assert_eq!(hits.get(1).unwrap().issue_type, LintIssueType::WorldWritableDir);
        assert_eq!(hits.get(2).unwrap().issue_type, LintIssueType::WorldWritableFile);
    }

    #[test]
    fn test_parse_df_k_wrapped_lines() {
        let sample = "\
Filesystem     1K-blocks     Used Available Use% Mounted on
/dev/block/platform/soc/1d84000.ufshc/by-name/userdata
               240000000 60000000 180000000  25% /data
/dev/fuse       240000000 60000000 180000000  25% /storage/emulated
";
        let parts = parse_df_k(sample);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].mount, "/data");
        assert_eq!(
            parts[0].filesystem,
            "/dev/block/platform/soc/1d84000.ufshc/by-name/userdata"
        );
        assert_eq!(parts[0].total_bytes, 240_000_000 * 1024);
        assert_eq!(parts.get(1).unwrap().mount, "/storage/emulated");
    }
}
