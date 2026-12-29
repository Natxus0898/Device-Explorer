use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use chrono::{Datelike, NaiveDateTime, TimeZone, Utc};
use tauri::Emitter;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use crate::adb::protocol::run_exec_bytes;
use crate::adb::shell::{run_shell, shell_escape};
use crate::adb::sync;
use crate::error::{AppError, AppResult};
use crate::models::{
    AppCleanerEntry, AppCleanerScanResponse, CleanerAction, CleanerActionItemResult,
    CleanerBatchItem, CleanerBatchProgressEvent, InstallSource, SafetyTier,
};

const STREAM_A_CMD: &str = "echo __DE_ALL__; cmd package list packages -f -i 2>/dev/null || pm list packages -f -i 2>/dev/null; echo __DE_SYS__; cmd package list packages -s 2>/dev/null || pm list packages -s 2>/dev/null; echo __DE_DIS__; cmd package list packages -d 2>/dev/null || pm list packages -d 2>/dev/null; echo __DE_UNINST_SYS__; cmd package list packages -u -s 2>/dev/null || pm list packages -u -s 2>/dev/null; echo __DE_LAUNCHER__; cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER 2>/dev/null; echo __DE_DISK__; dumpsys diskstats 2>/dev/null";

const STREAM_B_CMD: &str = "dumpsys usagestats 2>/dev/null | grep -E 'In-memory (daily|weekly|monthly|yearly) stats|package=.*(lastTimeUsed=|lastTime=)'";

#[derive(Debug, Default, Clone)]
pub(crate) struct RawPackageRow {
    pub apk_path: String,
    pub installer: String,
}

#[derive(Debug, Default)]
pub(crate) struct ParsedStreamA {
    pub installed: HashMap<String, RawPackageRow>,
    pub system_pkgs: HashSet<String>,
    pub disabled_pkgs: HashSet<String>,
    pub uninstalled_system_pkgs: HashSet<String>,
    pub launcher_pkgs: HashSet<String>,
    pub diskstats: HashMap<String, (u64, u64, u64)>,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct UsageStatsEntry {
    pub last_used_epoch: Option<i64>,
    pub foreground_ms: u64,
}

/// Fast concurrent scan of all installed and uninstalled-for-user system apps,
/// their storage breakdown (`dumpsys diskstats` + batched `stat` fallback),
/// usage recency (`dumpsys usagestats`), and 4-tier safety classification.
pub async fn scan_apps(serial: &str) -> AppResult<AppCleanerScanResponse> {
    let started = Instant::now();

    let (stream_a_bytes, stream_b_bytes) = tokio::try_join!(
        run_exec_bytes(serial, STREAM_A_CMD),
        run_exec_bytes(serial, STREAM_B_CMD),
    )?;
    let stream_a_out = String::from_utf8_lossy(&stream_a_bytes).into_owned();
    let stream_b_out = String::from_utf8_lossy(&stream_b_bytes).into_owned();

    let parsed_a = parse_stream_a(&stream_a_out);
    let usage_map = parse_usagestats(&stream_b_out);
    let diskstats_available = !parsed_a.diskstats.is_empty();

    let mut entries: Vec<AppCleanerEntry> =
        Vec::with_capacity(parsed_a.installed.len() + parsed_a.uninstalled_system_pkgs.len());

    // 1. Installed packages
    for (pkg, row) in &parsed_a.installed {
        let is_system = parsed_a.system_pkgs.contains(pkg);
        let is_disabled = parsed_a.disabled_pkgs.contains(pkg);
        let has_launcher = parsed_a.launcher_pkgs.contains(pkg);
        let is_internal_module = is_internal_module_package(pkg, &row.apk_path, has_launcher);
        let (safety_tier, bloat_reason) = classify_package(pkg, &row.apk_path, is_system);
        let install_source = classify_install_source(&row.installer, is_system);
        let (apk_bytes, data_bytes, cache_bytes) =
            parsed_a.diskstats.get(pkg).copied().unwrap_or((0, 0, 0));
        let total_bytes = apk_bytes
            .saturating_add(data_bytes)
            .saturating_add(cache_bytes);
        let usage = usage_map.get(pkg).copied().unwrap_or_default();

        entries.push(AppCleanerEntry {
            package_name: pkg.clone(),
            display_name: resolve_display_name(pkg),
            apk_path: row.apk_path.clone(),
            is_system,
            is_disabled,
            is_uninstalled_for_user: false,
            has_launcher,
            is_internal_module,
            install_source,
            installer_package: row.installer.clone(),
            apk_bytes,
            data_bytes,
            cache_bytes,
            total_bytes,
            size_estimated: false,
            last_used_epoch: usage.last_used_epoch,
            foreground_ms: usage.foreground_ms,
            safety_tier,
            bloat_reason: bloat_reason.map(str::to_string),
        });
    }

    // 2. Uninstalled-for-user system packages (UNINST_SYS - SYS, and not currently installed)
    for pkg in &parsed_a.uninstalled_system_pkgs {
        if parsed_a.system_pkgs.contains(pkg) || parsed_a.installed.contains_key(pkg) {
            continue;
        }
        let is_disabled = parsed_a.disabled_pkgs.contains(pkg);
        let (safety_tier, bloat_reason) = classify_package(pkg, "", true);
        let usage = usage_map.get(pkg).copied().unwrap_or_default();

        entries.push(AppCleanerEntry {
            package_name: pkg.clone(),
            display_name: resolve_display_name(pkg),
            apk_path: String::new(),
            is_system: true,
            is_disabled,
            is_uninstalled_for_user: true,
            has_launcher: false,
            is_internal_module: is_internal_module_package(pkg, "", false),
            install_source: InstallSource::Preinstalled,
            installer_package: String::new(),
            apk_bytes: 0,
            data_bytes: 0,
            cache_bytes: 0,
            total_bytes: 0,
            size_estimated: false,
            last_used_epoch: usage.last_used_epoch,
            foreground_ms: usage.foreground_ms,
            safety_tier,
            bloat_reason: bloat_reason.map(str::to_string),
        });
    }

    // 3. Batched `stat` fallback for installed user/bloat apps missing from diskstats
    let missing_paths: Vec<String> = entries
        .iter()
        .filter(|e| {
            !e.is_uninstalled_for_user
                && e.apk_bytes == 0
                && !e.apk_path.is_empty()
                && matches!(
                    e.safety_tier,
                    SafetyTier::User | SafetyTier::RecommendedBloat
                )
        })
        .map(|e| e.apk_path.clone())
        .collect();

    if !missing_paths.is_empty() {
        let mut cmd_parts = Vec::new();
        for chunk in missing_paths.chunks(40) {
            let escaped: Vec<String> = chunk.iter().map(|p| shell_escape(p)).collect();
            cmd_parts.push(format!("stat -c '%s %n' {} 2>/dev/null", escaped.join(" ")));
        }
        let batched_cmd = cmd_parts.join("; ");
        if let Ok(stat_bytes) = run_exec_bytes(serial, &batched_cmd).await {
            let stat_out = String::from_utf8_lossy(&stat_bytes);
            let mut size_by_path: HashMap<String, u64> = HashMap::new();
            for line in stat_out.lines() {
                let clean = line.trim_end_matches('\r').trim();
                if let Some((sz_str, path)) = clean.split_once(' ') {
                    if let Ok(sz) = sz_str.trim().parse::<u64>() {
                        size_by_path.insert(path.trim().to_string(), sz);
                    }
                }
            }
            for entry in &mut entries {
                if !entry.is_uninstalled_for_user && entry.apk_bytes == 0 {
                    if let Some(&sz) = size_by_path.get(&entry.apk_path) {
                        entry.apk_bytes = sz;
                        entry.total_bytes = entry
                            .apk_bytes
                            .saturating_add(entry.data_bytes)
                            .saturating_add(entry.cache_bytes);
                        entry.size_estimated = true;
                    }
                }
            }
        }
    }

    // 4. Compute summary totals and sort largest-first
    let mut total_user_bytes: u64 = 0;
    let mut total_bloat_bytes: u64 = 0;
    let mut total_cache_bytes: u64 = 0;

    for e in &entries {
        total_cache_bytes = total_cache_bytes.saturating_add(e.cache_bytes);
        if !e.is_uninstalled_for_user {
            match e.safety_tier {
                SafetyTier::User => {
                    total_user_bytes = total_user_bytes.saturating_add(e.total_bytes);
                }
                SafetyTier::RecommendedBloat => {
                    total_bloat_bytes = total_bloat_bytes.saturating_add(e.total_bytes);
                }
                _ => {}
            }
        }
    }

    entries.sort_by(|a, b| {
        b.total_bytes
            .cmp(&a.total_bytes)
            .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
            .then_with(|| a.package_name.cmp(&b.package_name))
    });

    Ok(AppCleanerScanResponse {
        apps: entries,
        total_user_bytes,
        total_bloat_bytes,
        total_cache_bytes,
        diskstats_available,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// Parse Stream A output containing `__DE_ALL__`, `__DE_SYS__`, `__DE_DIS__`,
/// `__DE_UNINST_SYS__`, and `__DE_DISK__` sections.
pub(crate) fn parse_stream_a(output: &str) -> ParsedStreamA {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Section {
        None,
        All,
        Sys,
        Dis,
        UninstSys,
        Launcher,
        Disk,
    }

    let mut result = ParsedStreamA::default();
    let mut section = Section::None;
    let mut disk_lines = String::new();

    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        match trimmed {
            "__DE_ALL__" => {
                section = Section::All;
                continue;
            }
            "__DE_SYS__" => {
                section = Section::Sys;
                continue;
            }
            "__DE_DIS__" => {
                section = Section::Dis;
                continue;
            }
            "__DE_UNINST_SYS__" => {
                section = Section::UninstSys;
                continue;
            }
            "__DE_LAUNCHER__" => {
                section = Section::Launcher;
                continue;
            }
            "__DE_DISK__" => {
                section = Section::Disk;
                continue;
            }
            _ => {}
        }

        if trimmed.is_empty() {
            continue;
        }

        match section {
            Section::None => {}
            Section::All => {
                if let Some(rest) = trimmed.strip_prefix("package:") {
                    // Split `installer=` FIRST so Android 11+ `~~hash==/` APK paths never break.
                    let (lhs, installer_raw) = if let Some(idx) = rest.find("installer=") {
                        (
                            rest[..idx].trim(),
                            rest[idx + "installer=".len()..].trim(),
                        )
                    } else {
                        (rest.trim(), "")
                    };

                    let installer = if installer_raw.eq_ignore_ascii_case("null") {
                        String::new()
                    } else {
                        installer_raw.to_string()
                    };

                    let (apk_path, pkg) = if let Some((path, name)) = lhs.rsplit_once('=') {
                        (path.trim().to_string(), name.trim().to_string())
                    } else {
                        (String::new(), lhs.trim().to_string())
                    };

                    if !pkg.is_empty() {
                        result.installed.insert(
                            pkg,
                            RawPackageRow {
                                apk_path,
                                installer,
                            },
                        );
                    }
                }
            }
            Section::Sys => {
                if let Some(pkg) = trimmed.strip_prefix("package:") {
                    let pkg = pkg.trim();
                    if !pkg.is_empty() {
                        result.system_pkgs.insert(pkg.to_string());
                    }
                }
            }
            Section::Dis => {
                if let Some(pkg) = trimmed.strip_prefix("package:") {
                    let pkg = pkg.trim();
                    if !pkg.is_empty() {
                        result.disabled_pkgs.insert(pkg.to_string());
                    }
                }
            }
            Section::UninstSys => {
                if let Some(pkg) = trimmed.strip_prefix("package:") {
                    let pkg = pkg.trim();
                    if !pkg.is_empty() {
                        result.uninstalled_system_pkgs.insert(pkg.to_string());
                    }
                }
            }
            Section::Launcher => {
                if let Some((pkg, _activity)) = trimmed.split_once('/') {
                    let pkg = pkg.trim();
                    if !pkg.is_empty() && pkg.contains('.') && !pkg.contains(' ') {
                        result.launcher_pkgs.insert(pkg.to_string());
                    }
                }
            }
            Section::Disk => {
                disk_lines.push_str(trimmed);
                disk_lines.push('\n');
            }
        }
    }

    if !disk_lines.is_empty() {
        result.diskstats = parse_diskstats_arrays(&disk_lines);
    }

    result
}

/// Parse `dumpsys diskstats` parallel arrays:
/// `Package Names: [...]`, `App Sizes: [...]`, `App Data Sizes: [...]`, `Cache Sizes: [...]`.
pub(crate) fn parse_diskstats_arrays(output: &str) -> HashMap<String, (u64, u64, u64)> {
    let mut pkg_names: Vec<String> = Vec::new();
    let mut app_sizes: Vec<u64> = Vec::new();
    let mut data_sizes: Vec<u64> = Vec::new();
    let mut cache_sizes: Vec<u64> = Vec::new();

    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r').trim();
        if let Some(rest) = line.strip_prefix("Package Names:") {
            pkg_names = parse_bracketed_strings(rest);
        } else if let Some(rest) = line.strip_prefix("App Sizes:") {
            app_sizes = parse_bracketed_u64s(rest);
        } else if let Some(rest) = line.strip_prefix("App Data Sizes:") {
            data_sizes = parse_bracketed_u64s(rest);
        } else if let Some(rest) = line.strip_prefix("Cache Sizes:") {
            cache_sizes = parse_bracketed_u64s(rest);
        }
    }

    let mut map = HashMap::with_capacity(pkg_names.len());
    for (idx, pkg) in pkg_names.into_iter().enumerate() {
        if pkg.is_empty() {
            continue;
        }
        let apk = app_sizes.get(idx).copied().unwrap_or(0);
        let data = data_sizes.get(idx).copied().unwrap_or(0);
        let cache = cache_sizes.get(idx).copied().unwrap_or(0);
        map.insert(pkg, (apk, data, cache));
    }
    map
}

fn parse_bracketed_strings(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .unwrap_or(trimmed)
        .strip_suffix(']')
        .unwrap_or(trimmed)
        .trim();
    if inner.is_empty() {
        return Vec::new();
    }
    inner
        .split(',')
        .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
        .collect()
}

fn parse_bracketed_u64s(raw: &str) -> Vec<u64> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .unwrap_or(trimmed)
        .strip_suffix(']')
        .unwrap_or(trimmed)
        .trim();
    if inner.is_empty() {
        return Vec::new();
    }
    inner
        .split(',')
        .map(|s| s.trim().parse::<u64>().unwrap_or(0))
        .collect()
}

/// Parse filtered `dumpsys usagestats` output across Android 10 (`lastTime=` / `totalTime=`)
/// and Android 11–17 (`lastTimeUsed=` / `totalTimeUsed=`) formats.
pub(crate) fn parse_usagestats(output: &str) -> HashMap<String, UsageStatsEntry> {
    let mut map: HashMap<String, UsageStatsEntry> = HashMap::new();

    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r').trim();
        let pkg = match extract_kv_value(line, "package=") {
            Some(p) if !p.is_empty() => p,
            _ => continue,
        };

        let last_used = extract_kv_value(line, "lastTimeUsed=")
            .or_else(|| extract_kv_value(line, "lastTime="))
            .and_then(parse_usage_timestamp);

        let fg_ms = extract_kv_value(line, "totalTimeUsed=")
            .or_else(|| extract_kv_value(line, "totalTime="))
            .and_then(parse_usage_duration_ms)
            .unwrap_or(0);

        let entry = map.entry(pkg.to_string()).or_default();
        if let Some(ts) = last_used {
            entry.last_used_epoch = Some(match entry.last_used_epoch {
                Some(prev) => prev.max(ts),
                None => ts,
            });
        }
        if fg_ms > entry.foreground_ms {
            entry.foreground_ms = fg_ms;
        }
    }

    map
}

/// Extract a key=value or key="value with spaces" token from a `dumpsys usagestats` line.
fn extract_kv_value<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let mut search_from = 0;
    while let Some(rel) = line[search_from..].find(key) {
        let idx = search_from + rel;
        let boundary_ok = idx == 0 || line.as_bytes()[idx - 1].is_ascii_whitespace();
        if !boundary_ok {
            search_from = idx + key.len();
            continue;
        }
        let val_start = idx + key.len();
        let rest = &line[val_start..];
        if let Some(after_quote) = rest.strip_prefix('"') {
            let end = after_quote.find('"')?;
            return Some(&after_quote[..end]);
        } else {
            let end = rest
                .find(|c: char| c.is_ascii_whitespace())
                .unwrap_or(rest.len());
            return Some(&rest[..end]);
        }
    }
    None
}

fn parse_usage_timestamp(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() || s == "0" {
        return None;
    }

    // Format: "YYYY-MM-DD HH:MM:SS"
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
        if dt.year() <= 1970 {
            return None;
        }
        let ts = Utc.from_utc_datetime(&dt).timestamp();
        return if ts <= 86_400 { None } else { Some(ts) };
    }

    // Numeric epoch (seconds or milliseconds)
    if let Ok(n) = s.parse::<i64>() {
        let sec = if n > 10_000_000_000 { n / 1000 } else { n };
        return if sec <= 86_400 { None } else { Some(sec) };
    }

    None
}

/// Parse Android usage durations: `"MM:SS"`, `"HH:MM:SS"`, `"Dd HH:MM:SS"`, or raw ms.
fn parse_usage_duration_ms(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() || s == "0" || s == "<1s" {
        return Some(0);
    }

    // Plain numeric milliseconds
    if s.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse::<u64>().ok();
    }

    let (days, time_part) = if let Some((d_str, rest)) = s.split_once("d ") {
        let d = d_str.trim().parse::<u64>().ok()?;
        (d, rest.trim())
    } else if let Some((d_str, rest)) = s.split_once('d') {
        if !rest.is_empty() && rest.trim().contains(':') {
            let d = d_str.trim().parse::<u64>().ok()?;
            (d, rest.trim())
        } else {
            (0, s)
        }
    } else {
        (0, s)
    };

    let parts: Vec<&str> = time_part.split(':').collect();
    let (hours, mins, secs, ms) = match parts.as_slice() {
        [m_str, s_str] => {
            let m = m_str.trim().parse::<u64>().ok()?;
            let (sec, frac_ms) = split_secs_ms(s_str.trim())?;
            (0u64, m, sec, frac_ms)
        }
        [h_str, m_str, s_str] => {
            let h = h_str.trim().parse::<u64>().ok()?;
            let m = m_str.trim().parse::<u64>().ok()?;
            let (sec, frac_ms) = split_secs_ms(s_str.trim())?;
            (h, m, sec, frac_ms)
        }
        _ => return None,
    };

    let total_secs = days
        .saturating_mul(86_400)
        .saturating_add(hours.saturating_mul(3_600))
        .saturating_add(mins.saturating_mul(60))
        .saturating_add(secs);
    Some(total_secs.saturating_mul(1000).saturating_add(ms))
}

fn split_secs_ms(s: &str) -> Option<(u64, u64)> {
    if let Some((sec_str, frac_str)) = s.split_once('.') {
        let sec = sec_str.parse::<u64>().ok()?;
        let frac = frac_str.trim_end_matches('s');
        let ms = match frac.len() {
            0 => 0,
            1 => frac.parse::<u64>().ok()? * 100,
            2 => frac.parse::<u64>().ok()? * 10,
            _ => frac[..3].parse::<u64>().ok()?,
        };
        Some((sec, ms))
    } else {
        let sec = s.trim_end_matches('s').parse::<u64>().ok()?;
        Some((sec, 0))
    }
}

fn classify_install_source(installer: &str, is_system: bool) -> InstallSource {
    match installer {
        "com.android.vending" => InstallSource::PlayStore,
        "com.sec.android.app.samsungapps" => InstallSource::GalaxyStore,
        "com.amazon.venezia" => InstallSource::AmazonAppstore,
        "com.xiaomi.mipicks" | "com.xiaomi.market" => InstallSource::XiaomiGetApps,
        "com.huawei.appmarket" => InstallSource::HuaweiAppGallery,
        "org.fdroid.fdroid"
        | "org.fdroid.fdroid.privileged"
        | "com.looker.droidify"
        | "com.machiav3lli.fdroid" => InstallSource::FDroid,
        "com.oppo.market"
        | "com.heytap.market"
        | "com.vivo.appstore"
        | "com.oneplus.market"
        | "com.bbk.appstore"
        | "com.meizu.mstore"
        | "com.lenovo.leos.appstore"
        | "com.hihonor.appmarket" => InstallSource::OemStore,
        ""
        | "null"
        | "com.google.android.packageinstaller"
        | "com.android.packageinstaller"
        | "com.android.shell"
        | "com.samsung.android.packageinstaller"
        | "com.miui.packageinstaller"
        | "com.oplus.appdetail" => {
            if is_system {
                InstallSource::Preinstalled
            } else {
                InstallSource::Sideloaded
            }
        }
        other => InstallSource::Other(other.to_string()),
    }
}

/// 4-tier safety & bloatware classifier with strict bootloop guards.
pub fn classify_package(
    pkg: &str,
    apk_path: &str,
    is_system: bool,
) -> (SafetyTier, Option<&'static str>) {
    // Priority 1: Protected core OS, GMS, and OEM bootloop/UX guards
    if is_protected_package(pkg, apk_path) {
        return (SafetyTier::Protected, None);
    }

    // Priority 2: User-installed apps
    if !is_system {
        return (SafetyTier::User, None);
    }

    // Priority 3: Curated OEM / Carrier / Partner bloatware
    if let Some(reason) = recommended_bloat_reason(pkg) {
        return (SafetyTier::RecommendedBloat, Some(reason));
    }

    // Priority 4: Optional system apps
    (SafetyTier::OptionalSystem, None)
}

fn is_protected_package(pkg: &str, apk_path: &str) -> bool {
    if apk_path.starts_with("/apex/") || apk_path.starts_with("/system/framework/") {
        return true;
    }

    if pkg == "android"
        || pkg.starts_with("com.android.providers.")
        || pkg.starts_with("com.android.networkstack")
        || pkg.starts_with("com.google.android.networkstack")
        || pkg.starts_with("com.samsung.android.biometrics")
    {
        return true;
    }

    matches!(
        pkg,
        // Core AOSP
        "com.android.systemui"
            | "com.android.settings"
            | "com.android.phone"
            | "com.android.server.telecom"
            | "com.android.keychain"
            | "com.android.packageinstaller"
            | "com.android.permissioncontroller"
            | "com.android.shell"
            | "com.android.bluetooth"
            | "com.android.nfc"
            | "com.android.se"
            | "com.android.webview"
            | "com.android.externalstorage"
            | "com.android.documentsui"
            | "com.android.inputmethod.latin"
            | "com.android.localtransport"
            | "com.android.location.fused"
            | "com.android.certinstaller"
            | "com.android.vpndialogs"
            | "com.android.captiveportallogin"
            | "com.android.companiondevicemanager"
            | "com.android.launcher3"
            // Core GMS
            | "com.google.android.gms"
            | "com.google.android.gsf"
            | "com.android.vending"
            | "com.google.android.packageinstaller"
            | "com.google.android.permissioncontroller"
            | "com.google.android.webview"
            | "com.google.android.ext.services"
            | "com.google.android.inputmethod.latin"
            | "com.google.android.documentsui"
            | "com.google.android.providers.media.module"
            // Samsung bootloop / critical UX guards
            | "com.sec.android.app.launcher"
            | "com.samsung.android.honeyboard"
            | "com.sec.android.inputmethod"
            | "com.samsung.android.incallui"
            | "com.samsung.android.dialer"
            | "com.samsung.android.knox.containercore"
            | "com.samsung.android.packageinstaller"
            | "com.samsung.android.permissioncontroller"
            // Xiaomi bootloop / critical UX guards
            | "com.miui.securitycenter"
            | "com.miui.home"
            | "com.xiaomi.finddevice"
            | "com.miui.powerkeeper"
            | "com.lbe.security.miui"
            | "com.miui.packageinstaller"
            | "com.miui.rom"
            | "com.miui.core"
            | "com.miui.system"
            // Oplus / ColorOS / OnePlus guards
            | "com.oplus.launcher"
            | "com.coloros.safecenter"
            | "com.oplus.safecenter"
            | "com.oplus.battery"
            | "com.oneplus.launcher"
    )
}

fn recommended_bloat_reason(pkg: &str) -> Option<&'static str> {
    // Prefix-based carrier & ad-installer families
    if pkg.starts_with("com.dti.") {
        return Some("Digital Turbine carrier ad-installer");
    }
    if pkg.starts_with("com.ironsrc.aura.") {
        return Some("IronSource Aura app-recommendation adware");
    }
    if pkg.starts_with("com.aura.oobe.") {
        return Some("Aura OOBE promotional app installer");
    }
    if pkg.starts_with("com.verizon.")
        || pkg.starts_with("com.vzw.")
        || pkg.starts_with("com.vznavigator.")
    {
        return Some("Verizon carrier bloatware");
    }
    if pkg.starts_with("com.att.") {
        return Some("AT&T carrier bloatware");
    }
    if pkg.starts_with("com.tmobile.") || pkg.starts_with("com.sprint.") {
        return Some("T-Mobile carrier bloatware");
    }
    if pkg.starts_with("com.vodafone.") {
        return Some("Vodafone carrier bloatware");
    }

    match pkg {
        // Meta preloads
        "com.facebook.appmanager" => Some("Meta background app updater/installer"),
        "com.facebook.services" => Some("Meta background preload service"),
        "com.facebook.system" => Some("Meta system installer stub"),
        "com.facebook.katana" => Some("Preinstalled Facebook stub/app"),
        // Partner stubs
        "com.netflix.partner.activation" => Some("Netflix OEM partner activation stub"),
        "com.amazon.appmanager" => Some("Preinstalled Amazon app manager"),
        "com.amazon.mShop.android.shopping" => Some("Preinstalled Amazon Shopping"),
        "com.microsoft.appmanager" | "com.microsoft.skydrive" | "com.linkedin.android" => {
            Some("Preinstalled Microsoft/LinkedIn partner app")
        }
        // Samsung bloatware
        "com.samsung.android.arzone" => Some("Samsung AR Zone camera add-on"),
        "com.samsung.android.app.spage" => Some("Samsung Free news & ad feed"),
        "com.samsung.android.bixby.agent"
        | "com.samsung.android.bixby.wakeup"
        | "com.samsung.android.bixby.service"
        | "com.samsung.android.bixbyvision.framework"
        | "com.samsung.android.visionintelligence" => Some("Samsung Bixby assistant component"),
        "com.samsung.android.game.gamehome"
        | "com.samsung.android.game.gametools"
        | "com.samsung.android.game.gos" => Some("Samsung Game Launcher / Gaming Hub"),
        "com.samsung.android.kidsinstaller" | "com.sec.android.app.kidshome" => {
            Some("Samsung Kids promotional installer")
        }
        "com.samsung.sree" => Some("Samsung Global Goals promotional app"),
        "com.samsung.android.app.tips" => Some("Samsung Tips promotional guide"),
        "com.samsung.android.aremoji"
        | "com.samsung.android.aremojieditor"
        | "com.sec.android.mimage.avatarstickers" => Some("Samsung AR Emoji add-on"),
        "com.samsung.android.app.watchmanagerstub" => Some("Galaxy Wearable stub installer"),
        "com.samsung.android.mateagent" => Some("Samsung Galaxy Friends accessory agent"),
        // Xiaomi bloatware
        "com.miui.msa.global" | "com.miui.systemAdSolution" => {
            Some("Xiaomi MIUI System Ads (MSA) daemon")
        }
        "com.miui.analytics" => Some("Xiaomi telemetry & analytics tracker"),
        "com.miui.daemon" => Some("Xiaomi background telemetry daemon"),
        "com.xiaomi.mipicks" | "com.xiaomi.market" => Some("Xiaomi GetApps store"),
        "com.mfashiongallery.emag" | "com.miui.android.fashiongallery" => {
            Some("Xiaomi Wallpaper Carousel lockscreen ads")
        }
        "com.miui.hybrid" | "com.miui.hybrid.accessory" => {
            Some("Xiaomi Quick Apps ad framework")
        }
        "com.miui.yellowpage" => Some("Xiaomi Yellow Pages caller bloat"),
        "com.xiaomi.joyose" => Some("Xiaomi Joyose ad & gaming telemetry"),
        "com.xiaomi.glgm" => Some("Xiaomi Games promotional hub"),
        _ => None,
    }
}

/// Resolve a human-readable display name for an Android package.
/// Uses a curated lookup table for ~80 popular consumer + OEM packages and falls back
/// to a smart camelCase/underscore/acronym-preserving Title-Case heuristic.
pub fn resolve_display_name(pkg: &str) -> String {
    if let Some(known) = known_display_name(pkg) {
        return known.to_string();
    }

    let segments: Vec<&str> = pkg.split('.').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return pkg.to_string();
    }

    let is_generic = |s: &str| {
        matches!(
            s.to_ascii_lowercase().as_str(),
            "android"
                | "app"
                | "apps"
                | "mobile"
                | "client"
                | "main"
                | "global"
                | "gp"
                | "release"
                | "free"
                | "lite"
                | "pro"
                | "com"
                | "org"
                | "net"
                | "io"
                | "sec"
                | "google"
                | "samsung"
                | "xiaomi"
                | "miui"
                | "oplus"
        )
    };

    let last = *segments.last().unwrap();
    let chosen = if is_generic(last) && segments.len() >= 2 {
        let prev = segments[segments.len() - 2];
        if !is_generic(prev) {
            format!("{}_{}", prev, last)
        } else if segments.len() >= 3 && !is_generic(segments[segments.len() - 3]) {
            format!("{}_{}", segments[segments.len() - 3], last)
        } else {
            last.to_string()
        }
    } else {
        last.to_string()
    };

    humanize_identifier(&chosen)
}

fn known_display_name(pkg: &str) -> Option<&'static str> {
    Some(match pkg {
        // Messaging & Social
        "com.whatsapp" => "WhatsApp",
        "com.whatsapp.w4b" => "WhatsApp Business",
        "org.telegram.messenger" => "Telegram",
        "org.thoughtcrime.securesms" => "Signal",
        "com.discord" => "Discord",
        "com.instagram.android" => "Instagram",
        "com.facebook.katana" => "Facebook",
        "com.facebook.orca" => "Messenger",
        "com.facebook.lite" => "Facebook Lite",
        "com.facebook.appmanager" => "Meta App Manager",
        "com.facebook.services" => "Meta Services",
        "com.facebook.system" => "Meta App Installer",
        "com.twitter.android" => "X (Twitter)",
        "com.snapchat.android" => "Snapchat",
        "com.zhiliaoapp.musically" | "com.ss.android.ugc.trill" => "TikTok",
        "com.reddit.frontpage" => "Reddit",
        "com.linkedin.android" => "LinkedIn",
        "com.pinterest" => "Pinterest",
        "com.Slack" => "Slack",
        "com.microsoft.teams" => "Microsoft Teams",
        "us.zoom.videomeetings" => "Zoom",
        // Media & Entertainment
        "com.google.android.youtube" => "YouTube",
        "com.google.android.apps.youtube.music" => "YouTube Music",
        "com.spotify.music" => "Spotify",
        "com.netflix.mediaclient" => "Netflix",
        "com.netflix.partner.activation" => "Netflix Partner Activation",
        "com.amazon.avod.thirdpartyclient" => "Prime Video",
        "com.disney.disneyplus" => "Disney+",
        "tv.twitch.android.app" => "Twitch",
        "org.videolan.vlc" => "VLC Media Player",
        "com.mxtech.videoplayer.ad" => "MX Player",
        "com.shazam.android" => "Shazam",
        "com.audible.application" => "Audible",
        "com.amazon.kindle" => "Amazon Kindle",
        // Google Suite & Core
        "com.android.chrome" => "Google Chrome",
        "com.google.android.gm" => "Gmail",
        "com.google.android.apps.maps" => "Google Maps",
        "com.google.android.apps.docs" => "Google Drive",
        "com.google.android.apps.docs.editors.docs" => "Google Docs",
        "com.google.android.apps.docs.editors.sheets" => "Google Sheets",
        "com.google.android.apps.docs.editors.slides" => "Google Slides",
        "com.google.android.apps.photos" => "Google Photos",
        "com.google.android.calendar" => "Google Calendar",
        "com.google.android.keep" => "Google Keep",
        "com.google.android.apps.tachyon" => "Google Meet",
        "com.google.android.apps.messaging" => "Google Messages",
        "com.google.android.dialer" => "Google Phone",
        "com.google.android.contacts" => "Google Contacts",
        "com.google.android.deskclock" => "Google Clock",
        "com.google.android.inputmethod.latin" => "Gboard",
        "com.google.android.googlequicksearchbox" => "Google",
        "com.android.vending" => "Google Play Store",
        "com.google.android.gms" => "Google Play Services",
        "com.google.android.gsf" => "Google Services Framework",
        "com.google.android.webview" => "Android System WebView",
        // Browsers & Productivity
        "org.mozilla.firefox" => "Firefox",
        "com.brave.browser" => "Brave Browser",
        "com.microsoft.emmx" => "Microsoft Edge",
        "com.opera.browser" => "Opera Browser",
        "notion.id" => "Notion",
        "md.obsidian" => "Obsidian",
        "com.microsoft.skydrive" => "Microsoft OneDrive",
        "com.microsoft.office.outlook" => "Microsoft Outlook",
        "com.dropbox.android" => "Dropbox",
        "com.adobe.reader" => "Adobe Acrobat Reader",
        "com.duolingo" => "Duolingo",
        "com.ubercab" => "Uber",
        "com.amazon.mShop.android.shopping" => "Amazon Shopping",
        // AOSP System
        "android" => "Android System",
        "com.android.systemui" => "System UI",
        "com.android.settings" => "Settings",
        "com.android.phone" => "Phone Services",
        "com.android.packageinstaller" | "com.google.android.packageinstaller" => {
            "Package Installer"
        }
        "com.android.permissioncontroller" | "com.google.android.permissioncontroller" => {
            "Permission Controller"
        }
        // Samsung OEM
        "com.sec.android.app.launcher" => "One UI Home",
        "com.sec.android.app.sbrowser" => "Samsung Internet",
        "com.sec.android.gallery3d" => "Samsung Gallery",
        "com.sec.android.app.camera" => "Samsung Camera",
        "com.samsung.android.app.notes" => "Samsung Notes",
        "com.samsung.android.spay" => "Samsung Wallet",
        "com.sec.android.app.shealth" => "Samsung Health",
        "com.samsung.android.voc" => "Samsung Members",
        "com.sec.android.app.samsungapps" => "Galaxy Store",
        "com.samsung.android.honeyboard" => "Samsung Keyboard",
        "com.samsung.android.arzone" => "Samsung AR Zone",
        "com.samsung.android.app.spage" => "Samsung Free",
        "com.samsung.android.bixby.agent" => "Bixby Voice",
        "com.samsung.android.game.gamehome" => "Samsung Gaming Hub",
        "com.samsung.android.kidsinstaller" => "Samsung Kids Installer",
        "com.samsung.sree" => "Samsung Global Goals",
        "com.samsung.android.app.tips" => "Samsung Tips",
        "com.samsung.android.aremoji" => "Samsung AR Emoji",
        // Xiaomi OEM
        "com.miui.securitycenter" => "MIUI Security",
        "com.miui.home" => "MIUI System Launcher",
        "com.miui.msa.global" => "MIUI System Ads (MSA)",
        "com.miui.analytics" => "MIUI Analytics",
        "com.miui.daemon" => "MIUI Daemon",
        "com.xiaomi.mipicks" | "com.xiaomi.market" => "Xiaomi GetApps",
        "com.mfashiongallery.emag" | "com.miui.android.fashiongallery" => {
            "Xiaomi Wallpaper Carousel"
        }
        "com.miui.hybrid" => "Xiaomi Quick Apps",
        "com.miui.yellowpage" => "Xiaomi Yellow Pages",
        _ => return None,
    })
}

fn humanize_identifier(raw: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    for chunk in raw.split(|c: char| c == '_' || c == '-' || c.is_ascii_whitespace()) {
        if chunk.is_empty() {
            continue;
        }
        // Split camelCase / acronym boundaries
        let chars: Vec<char> = chunk.chars().collect();
        let mut current = String::new();
        for i in 0..chars.len() {
            let ch = chars[i];
            if i > 0 {
                let prev = chars[i - 1];
                let next_is_lower = chars.get(i + 1).is_some_and(|c| c.is_lowercase());
                let split = (prev.is_lowercase() && ch.is_uppercase())
                    || (prev.is_uppercase() && ch.is_uppercase() && next_is_lower)
                    || (prev.is_ascii_alphabetic() && ch.is_ascii_digit())
                    || (prev.is_ascii_digit() && ch.is_ascii_alphabetic());
                if split && !current.is_empty() {
                    words.push(format_word(&current));
                    current.clear();
                }
            }
            current.push(ch);
        }
        if !current.is_empty() {
            words.push(format_word(&current));
        }
    }

    if words.is_empty() {
        raw.to_string()
    } else {
        words.join(" ")
    }
}

fn format_word(word: &str) -> String {
    match word.to_ascii_lowercase().as_str() {
        "ui" => "UI".to_string(),
        "tv" => "TV".to_string(),
        "vpn" => "VPN".to_string(),
        "pdf" => "PDF".to_string(),
        "ai" => "AI".to_string(),
        "ar" => "AR".to_string(),
        "vr" => "VR".to_string(),
        "nfc" => "NFC".to_string(),
        "gps" => "GPS".to_string(),
        "sms" => "SMS".to_string(),
        "sim" => "SIM".to_string(),
        "wifi" => "WiFi".to_string(),
        "usb" => "USB".to_string(),
        "adb" => "ADB".to_string(),
        "ime" => "IME".to_string(),
        "mms" => "MMS".to_string(),
        "os" => "OS".to_string(),
        "hd" => "HD".to_string(),
        "sdk" => "SDK".to_string(),
        "dns" => "DNS".to_string(),
        _ => {
            let mut chars = word.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => {
                    let mut out = first.to_uppercase().to_string();
                    out.push_str(&chars.as_str().to_lowercase());
                    out
                }
            }
        }
    }
}

/// Execute a single cleaner action with hard-blocking on `Protected` packages
/// and optional APK backup before uninstalling.
pub async fn execute_cleaner_action(
    serial: &str,
    package_name: &str,
    action: CleanerAction,
    is_system: bool,
    is_uninstalled_for_user: bool,
    backup_dir: Option<&Path>,
    cancel_token: &CancellationToken,
) -> AppResult<CleanerActionItemResult> {
    let pkg = package_name.trim();
    if pkg.is_empty() {
        return Ok(CleanerActionItemResult {
            package_name: package_name.to_string(),
            action,
            ok: false,
            message: "Package name cannot be empty".to_string(),
            backup_paths: Vec::new(),
        });
    }

    // Hard-block destructive actions on Protected packages
    let (tier, _) = classify_package(pkg, "", is_system);
    let is_destructive = matches!(
        action,
        CleanerAction::Uninstall
            | CleanerAction::UninstallKeepData
            | CleanerAction::Disable
            | CleanerAction::ClearData
    );
    if is_destructive && tier == SafetyTier::Protected {
        return Ok(CleanerActionItemResult {
            package_name: pkg.to_string(),
            action,
            ok: false,
            message: format!("Blocked: '{}' is a protected core system package", pkg),
            backup_paths: Vec::new(),
        });
    }

    let escaped_pkg = shell_escape(pkg);
    let mut backup_paths: Vec<String> = Vec::new();

    // Backup all split APKs before uninstalling if requested
    if let Some(base_dir) = backup_dir {
        if matches!(
            action,
            CleanerAction::Uninstall | CleanerAction::UninstallKeepData
        ) && !is_uninstalled_for_user
        {
            let path_out = run_shell(serial, &format!("pm path {} 2>/dev/null", escaped_pkg), false)
                .await?;
            let remote_apks: Vec<String> = path_out
                .lines()
                .filter_map(|l| l.trim_end_matches('\r').trim().strip_prefix("package:"))
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty())
                .collect();

            // Extra guard: if any APK lives in /apex/ or /system/framework/, hard-block
            if remote_apks.iter().any(|p| is_protected_package(pkg, p)) {
                return Ok(CleanerActionItemResult {
                    package_name: pkg.to_string(),
                    action,
                    ok: false,
                    message: format!("Blocked: '{}' resides in a protected system partition", pkg),
                    backup_paths: Vec::new(),
                });
            }

            if !remote_apks.is_empty() {
                let pkg_dir = base_dir.join(pkg);
                crate::security::verify_no_reparse_ancestors(&pkg_dir)?;
                tokio::fs::create_dir_all(&pkg_dir).await?;
                let mut used_names: HashSet<String> = HashSet::new();

                for (idx, remote_apk) in remote_apks.iter().enumerate() {
                    if cancel_token.is_cancelled() {
                        return Err(AppError::Cancelled);
                    }
                    let raw_name = remote_apk
                        .rsplit('/')
                        .next()
                        .filter(|n| !n.is_empty())
                        .unwrap_or("base.apk");
                    let file_name = if used_names.insert(raw_name.to_string()) {
                        raw_name.to_string()
                    } else {
                        format!("{}_{}", idx, raw_name)
                    };
                    let local_file = pkg_dir.join(&file_name);
                    if let Err(e) =
                        sync::pull_file_sync(serial, remote_apk, &local_file, cancel_token, |_| {})
                            .await
                    {
                        return Ok(CleanerActionItemResult {
                            package_name: pkg.to_string(),
                            action,
                            ok: false,
                            message: format!("APK backup failed before uninstall: {}", e),
                            backup_paths,
                        });
                    }
                    backup_paths.push(local_file.to_string_lossy().into_owned());
                }
            }
        }
    }

    if cancel_token.is_cancelled() {
        return Err(AppError::Cancelled);
    }

    let run_exec_str = |cmd: String| async move {
        let bytes = run_exec_bytes(serial, &cmd).await?;
        Ok::<String, AppError>(String::from_utf8_lossy(&bytes).into_owned())
    };

    let raw_output = match action {
        CleanerAction::Uninstall => {
            let cmd = if is_system {
                format!("cmd package uninstall --user 0 {} 2>&1", escaped_pkg)
            } else {
                format!("cmd package uninstall {} 2>&1", escaped_pkg)
            };
            run_exec_str(cmd).await?
        }
        CleanerAction::UninstallKeepData => {
            let cmd = if is_system {
                format!("cmd package uninstall -k --user 0 {} 2>&1", escaped_pkg)
            } else {
                format!("cmd package uninstall -k {} 2>&1", escaped_pkg)
            };
            run_exec_str(cmd).await?
        }
        CleanerAction::Disable => {
            let cmd = format!("cmd package disable-user --user 0 {} 2>&1", escaped_pkg);
            run_exec_str(cmd).await?
        }
        CleanerAction::Restore => {
            if is_uninstalled_for_user {
                let first = run_exec_str(format!(
                    "cmd package install-existing --user 0 {} 2>&1",
                    escaped_pkg
                ))
                .await?;
                if is_pm_output_success(&first) {
                    first
                } else {
                    run_exec_str(format!("cmd package install-existing {} 2>&1", escaped_pkg))
                        .await?
                }
            } else {
                let first = run_exec_str(format!(
                    "cmd package enable --user 0 {} 2>&1",
                    escaped_pkg
                ))
                .await?;
                if is_pm_output_success(&first) {
                    first
                } else {
                    run_exec_str(format!("cmd package enable {} 2>&1", escaped_pkg)).await?
                }
            }
        }
        CleanerAction::ClearData => {
            let cmd = format!("cmd package clear --user 0 {} 2>&1", escaped_pkg);
            run_exec_str(cmd).await?
        }
    };

    let clean = raw_output.replace('\r', "").trim().to_string();
    let ok = is_pm_output_success(&clean);
    let message = if clean.is_empty() {
        if ok {
            "Success".to_string()
        } else {
            "Command returned empty output".to_string()
        }
    } else {
        clean
    };

    if ok {
        match action {
            CleanerAction::Uninstall
            | CleanerAction::UninstallKeepData
            | CleanerAction::Disable => {
                let kind = match action {
                    CleanerAction::Disable => crate::models::JournalActionKind::Disable,
                    _ => crate::models::JournalActionKind::Uninstall,
                };
                let entry = crate::models::DeviceJournalEntry {
                    id: uuid::Uuid::new_v4().to_string(),
                    serial: serial.to_string(),
                    timestamp_ms: Utc::now().timestamp_millis(),
                    package_name: pkg.to_string(),
                    display_name: resolve_display_name(pkg),
                    action: kind,
                    is_system,
                    is_uninstalled_for_user: is_system
                        && matches!(
                            action,
                            CleanerAction::Uninstall | CleanerAction::UninstallKeepData
                        ),
                    permission_name: None,
                    backup_paths: backup_paths.clone(),
                    total_bytes: 0,
                    restored: false,
                };
                let _ = crate::journal::append_entry(serial, &entry);
            }
            CleanerAction::Restore => {
                let _ = crate::journal::mark_restored(serial, &format!("pkg:{}", pkg));
            }
            CleanerAction::ClearData => {}
        }
    }

    Ok(CleanerActionItemResult {
        package_name: pkg.to_string(),
        action,
        ok,
        message,
        backup_paths,
    })
}

fn is_pm_output_success(output: &str) -> bool {
    output.contains("Success")
        || output.contains("new state:")
        || output.contains("installed for user")
}

/// Classify whether a package is an internal OEM/stack module, language pack, overlay, or plugin
/// that should not be mixed into normal user app triage buckets.
pub fn is_internal_module_package(pkg: &str, apk_path: &str, has_launcher: bool) -> bool {
    if !has_launcher {
        return true;
    }
    let lower = pkg.to_ascii_lowercase();
    let path_lower = apk_path.to_ascii_lowercase();

    if path_lower.contains("/overlay/") || path_lower.contains("/apex/") {
        return true;
    }

    // Language packs, TTS voices, on-device NMT/Bixby voice packs
    if lower.contains(".lang_")
        || lower.contains(".languagepack.")
        || lower.contains(".ondevice.")
        || lower.starts_with("com.samsung.smt.")
        || lower.starts_with("com.samsung.android.ptts.")
        || lower.starts_with("com.samsung.android.nmt.")
        || lower.starts_with("com.samsung.android.bixby.ondevice.")
        || lower.starts_with("com.google.android.tts.")
    {
        return true;
    }

    // RRO / Theme overlays
    if lower.contains(".overlay")
        || lower.contains(".rro")
        || lower.contains("auto_generated_rro")
    {
        return true;
    }

    // OEM stack plugins, Good Lock modules, wearable plugins, Google safety modules
    if lower.starts_with("com.samsung.accessory")
        || lower.starts_with("com.samsung.wearable.")
        || lower.starts_with("com.samsung.systemui.")
        || lower.starts_with("com.google.android.trichromelibrary")
        || matches!(
            lower.as_str(),
            "com.samsung.android.app.captureplugin"
                | "com.samsung.android.app.clockface"
                | "com.samsung.android.app.homestar"
                | "com.samsung.android.multistar"
                | "com.samsung.android.qstuner"
                | "com.samsung.android.app.edgetouch"
                | "com.samsung.android.sidegesturepad"
                | "com.google.android.safetycore"
                | "com.google.android.contactkeys"
        )
    {
        return true;
    }

    false
}

/// Execute a batch of cleaner actions with 4-way bounded concurrency when no APK backup
/// is requested (or sequentially when backing up APKs), emitting real-time
/// `cleaner-batch-progress` events after every completed package.
pub async fn execute_cleaner_batch(
    app: &tauri::AppHandle,
    serial: &str,
    items: Vec<CleanerBatchItem>,
    backup_dir: Option<&Path>,
    cancel_token: &CancellationToken,
) -> AppResult<Vec<CleanerActionItemResult>> {
    let total = items.len();
    if total == 0 {
        return Ok(Vec::new());
    }

    let mut ordered_results: Vec<Option<CleanerActionItemResult>> = vec![None; total];
    let mut completed = 0usize;

    if backup_dir.is_none() && total > 1 {
        let sem = Arc::new(Semaphore::new(4));
        let mut join_set: JoinSet<(usize, AppResult<CleanerActionItemResult>)> = JoinSet::new();

        for (idx, item) in items.into_iter().enumerate() {
            let permit = sem
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| AppError::Other("Batch semaphore closed".into()))?;
            let serial_owned = serial.to_string();
            let token = cancel_token.clone();
            join_set.spawn(async move {
                let _permit = permit;
                let res = execute_cleaner_action(
                    &serial_owned,
                    &item.package_name,
                    item.action,
                    item.is_system,
                    item.is_uninstalled_for_user,
                    None,
                    &token,
                )
                .await;
                let mapped = match res {
                    Ok(r) => Ok(r),
                    Err(AppError::Cancelled) => Err(AppError::Cancelled),
                    Err(err) => Ok(CleanerActionItemResult {
                        package_name: item.package_name,
                        action: item.action,
                        ok: false,
                        message: err.to_string(),
                        backup_paths: Vec::new(),
                    }),
                };
                (idx, mapped)
            });
        }

        while let Some(joined) = join_set.join_next().await {
            let (idx, res) = joined.map_err(|e| AppError::Other(e.to_string()))?;
            let item_res = res?;
            completed += 1;
            let _ = app.emit(
                "cleaner-batch-progress",
                CleanerBatchProgressEvent {
                    serial: serial.to_string(),
                    completed,
                    total,
                    package_name: item_res.package_name.clone(),
                    action: item_res.action,
                    ok: item_res.ok,
                    message: item_res.message.clone(),
                    phase: if completed >= total {
                        "done".to_string()
                    } else {
                        "running".to_string()
                    },
                },
            );
            ordered_results[idx] = Some(item_res);
        }
    } else {
        for (idx, item) in items.into_iter().enumerate() {
            if cancel_token.is_cancelled() {
                return Err(AppError::Cancelled);
            }

            let item_res = match execute_cleaner_action(
                serial,
                &item.package_name,
                item.action,
                item.is_system,
                item.is_uninstalled_for_user,
                backup_dir,
                cancel_token,
            )
            .await
            {
                Ok(res) => res,
                Err(AppError::Cancelled) => return Err(AppError::Cancelled),
                Err(err) => CleanerActionItemResult {
                    package_name: item.package_name,
                    action: item.action,
                    ok: false,
                    message: err.to_string(),
                    backup_paths: Vec::new(),
                },
            };

            completed += 1;
            let _ = app.emit(
                "cleaner-batch-progress",
                CleanerBatchProgressEvent {
                    serial: serial.to_string(),
                    completed,
                    total,
                    package_name: item_res.package_name.clone(),
                    action: item_res.action,
                    ok: item_res.ok,
                    message: item_res.message.clone(),
                    phase: if completed >= total {
                        "done".to_string()
                    } else {
                        "running".to_string()
                    },
                },
            );
            ordered_results[idx] = Some(item_res);
        }
    }

    Ok(ordered_results.into_iter().flatten().collect())
}

/// Trim all app caches across the device without root.
pub async fn trim_all_caches(serial: &str) -> AppResult<String> {
    let out = run_shell(serial, "pm trim-caches 999999999999 2>&1", false).await?;
    let clean = out.replace('\r', "").trim().to_string();
    if clean.is_empty() {
        Ok("Caches trimmed".to_string())
    } else {
        Ok(clean)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_stream_a_with_android11_hash_paths() {
        let sample = "\
__DE_ALL__
package:/data/app/~~abc123==/com.whatsapp-xyz789==/base.apk=com.whatsapp  installer=com.android.vending
package:/system/priv-app/SystemUI/SystemUI.apk=com.android.systemui  installer=null
package:/product/app/BloatApp/BloatApp.apk=com.facebook.appmanager
__DE_SYS__
package:com.android.systemui
package:com.facebook.appmanager
__DE_DIS__
package:com.facebook.appmanager
__DE_UNINST_SYS__
package:com.android.systemui
package:com.facebook.appmanager
package:com.samsung.android.arzone
__DE_DISK__
Latency: 1ms
Package Names: [\"com.whatsapp\",\"com.android.systemui\"]
App Sizes: [85000000,42000000]
App Data Sizes: [120000000,5000000]
Cache Sizes: [15000000,1000000]
";

        let parsed = parse_stream_a(sample);
        assert_eq!(parsed.installed.len(), 3);

        let wa = parsed.installed.get("com.whatsapp").unwrap();
        assert_eq!(
            wa.apk_path,
            "/data/app/~~abc123==/com.whatsapp-xyz789==/base.apk"
        );
        assert_eq!(wa.installer, "com.android.vending");

        let sysui = parsed.installed.get("com.android.systemui").unwrap();
        assert_eq!(sysui.installer, "");

        assert!(parsed.system_pkgs.contains("com.android.systemui"));
        assert!(parsed.disabled_pkgs.contains("com.facebook.appmanager"));
        assert!(parsed
            .uninstalled_system_pkgs
            .contains("com.samsung.android.arzone"));
        assert!(!parsed.system_pkgs.contains("com.samsung.android.arzone"));

        assert_eq!(
            parsed.diskstats.get("com.whatsapp"),
            Some(&(85_000_000, 120_000_000, 15_000_000))
        );
        assert_eq!(
            parsed.diskstats.get("com.android.systemui"),
            Some(&(42_000_000, 5_000_000, 1_000_000))
        );
    }

    #[test]
    fn test_parse_diskstats_arrays() {
        let raw = "\
Package Names: [\"com.a\", \"com.b\", \"com.c\"]
App Sizes: [100, 200, 300]
App Data Sizes: [10, 20, 30]
Cache Sizes: [11, 22, 33]
";
        let map = parse_diskstats_arrays(raw);
        assert_eq!(map.len(), 3);
        assert_eq!(map.get("com.a"), Some(&(100, 10, 11)));
        assert_eq!(map.get("com.b"), Some(&(200, 20, 22)));
        assert_eq!(map.get("com.c"), Some(&(300, 30, 33)));
    }

    #[test]
    fn test_parse_usagestats_android10_and_11_to_17() {
        let raw = "\
In-memory daily stats
  package=com.whatsapp totalTimeUsed=\"12:34\" lastTimeUsed=\"2026-12-20 14:22:10\"
  package=com.never.used totalTimeUsed=\"00:00\" lastTimeUsed=\"1970-01-01 00:00:00\"
In-memory yearly stats
  package=com.whatsapp totalTimeUsed=\"2d 03:14:05\" lastTimeUsed=\"2026-12-20 14:22:10\"
  package=com.legacy.app totalTime=\"01:02:03\" lastTime=\"2026-11-15 08:30:00\"
  package=com.epoch.zero totalTime=\"0\" lastTime=0
";
        let map = parse_usagestats(raw);

        let wa = map.get("com.whatsapp").unwrap();
        assert!(wa.last_used_epoch.is_some());
        // 2d 03:14:05 = (2*86400 + 3*3600 + 14*60 + 5) * 1000 = 184_445_000 ms
        assert_eq!(wa.foreground_ms, 184_445_000);

        let never = map.get("com.never.used").unwrap();
        assert_eq!(never.last_used_epoch, None);
        assert_eq!(never.foreground_ms, 0);

        let legacy = map.get("com.legacy.app").unwrap();
        assert!(legacy.last_used_epoch.is_some());
        // 01:02:03 = 3723 * 1000 = 3_723_000 ms
        assert_eq!(legacy.foreground_ms, 3_723_000);

        let zero = map.get("com.epoch.zero").unwrap();
        assert_eq!(zero.last_used_epoch, None);
        assert_eq!(zero.foreground_ms, 0);
    }

    #[test]
    fn test_classify_package_tiers_and_bootloop_guards() {
        // Protected: APEX & framework paths
        assert_eq!(
            classify_package("com.some.module", "/apex/com.android.art/app/foo.apk", true).0,
            SafetyTier::Protected
        );
        assert_eq!(
            classify_package("com.some.fw", "/system/framework/framework-res.apk", true).0,
            SafetyTier::Protected
        );
        // Protected: AOSP, GMS, Samsung, Xiaomi, Oplus bootloop guards
        assert_eq!(
            classify_package("com.android.systemui", "/system/priv-app/SystemUI/a.apk", true).0,
            SafetyTier::Protected
        );
        assert_eq!(
            classify_package("com.google.android.gms", "/product/priv-app/GmsCore/a.apk", true).0,
            SafetyTier::Protected
        );
        assert_eq!(
            classify_package("com.sec.android.app.launcher", "/system/priv-app/a.apk", true).0,
            SafetyTier::Protected
        );
        assert_eq!(
            classify_package("com.miui.securitycenter", "/system/priv-app/a.apk", true).0,
            SafetyTier::Protected
        );
        assert_eq!(
            classify_package("com.oplus.launcher", "/system_ext/priv-app/a.apk", true).0,
            SafetyTier::Protected
        );

        // User app
        assert_eq!(
            classify_package("com.whatsapp", "/data/app/~~abc==/com.whatsapp/base.apk", false),
            (SafetyTier::User, None)
        );

        // Recommended Bloat
        let (tier, reason) = classify_package(
            "com.facebook.appmanager",
            "/product/app/FBAppManager/base.apk",
            true,
        );
        assert_eq!(tier, SafetyTier::RecommendedBloat);
        assert!(reason.is_some());

        let (tier2, reason2) = classify_package(
            "com.dti.att",
            "/product/priv-app/DTIgnite/base.apk",
            true,
        );
        assert_eq!(tier2, SafetyTier::RecommendedBloat);
        assert!(reason2.is_some());

        let (tier3, _) = classify_package("com.miui.msa.global", "/product/app/msa/msa.apk", true);
        assert_eq!(tier3, SafetyTier::RecommendedBloat);

        // Optional System
        assert_eq!(
            classify_package("com.sec.android.app.clockpackage", "/system/app/Clock/a.apk", true),
            (SafetyTier::OptionalSystem, None)
        );
    }

    #[test]
    fn test_resolve_display_name() {
        assert_eq!(resolve_display_name("com.whatsapp"), "WhatsApp");
        assert_eq!(resolve_display_name("com.android.systemui"), "System UI");
        assert_eq!(resolve_display_name("com.sec.android.app.launcher"), "One UI Home");
        assert_eq!(
            resolve_display_name("com.example.myWifiVpnManager"),
            "My WiFi VPN Manager"
        );
        assert_eq!(
            resolve_display_name("com.vendor.pdf_reader_ui"),
            "PDF Reader UI"
        );
        assert_eq!(resolve_display_name("com.acme.weather.android"), "Weather Android");
    }
}
