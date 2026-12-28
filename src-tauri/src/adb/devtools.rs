use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use base64::Engine as _;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio_util::sync::CancellationToken;

use crate::adb::protocol::{
    host_connect, host_disconnect, open_exec_stream, run_exec_bytes, run_reboot_service,
    run_tcpip_service,
};
use crate::adb::shell::{run_shell, run_shell_checked, shell_escape};
use crate::adb::sync::push_bytes_sync;
use crate::error::{AppError, AppResult};
use crate::models::{
    IntentRequest, LogcatBatchEvent, PackageDetails, PackageInfo, PackagePermission,
    ScreenshotResponse, ShellCommandResult,
};

const CMD_RC_MARKER: &str = "__DE_CMD_RC__:";

/// Execute an arbitrary shell command and return stdout, exit code, and elapsed ms.
pub async fn run_shell_command(
    serial: &str,
    command: &str,
    use_root: bool,
) -> AppResult<ShellCommandResult> {
    let started = Instant::now();
    let wrapped = format!(
        "({}); printf '\\n{}:%d\\n' $?",
        command,
        CMD_RC_MARKER.trim_end_matches(':')
    );
    let raw = run_shell(serial, &wrapped, use_root).await?;
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let clean = raw.replace('\r', "");

    if let Some(idx) = clean.rfind(CMD_RC_MARKER) {
        let stdout = clean[..idx].trim_end_matches('\n').to_string();
        let exit_code = clean[idx + CMD_RC_MARKER.len()..]
            .trim()
            .parse::<i32>()
            .unwrap_or(0);
        Ok(ShellCommandResult {
            stdout,
            exit_code,
            elapsed_ms,
        })
    } else {
        Ok(ShellCommandResult {
            stdout: clean,
            exit_code: 0,
            elapsed_ms,
        })
    }
}

/// Write text content back to a remote file (via binary `sync:SEND` or root shell fallback).
pub async fn write_text_file(
    serial: &str,
    remote_path: &str,
    content: &str,
    use_root: bool,
) -> AppResult<()> {
    if !use_root {
        if push_bytes_sync(serial, content.as_bytes(), remote_path, 0o644)
            .await
            .is_ok()
        {
            return Ok(());
        }
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(content.as_bytes());
    let cmd = format!(
        "printf '%s' {} | base64 -d > {}",
        shell_escape(&b64),
        shell_escape(remote_path)
    );
    run_shell_checked(serial, &cmd, use_root).await?;
    Ok(())
}

/// Change permissions on a remote file or directory (`chmod [-R] <mode> <path>`).
pub async fn chmod_item(
    serial: &str,
    remote_path: &str,
    mode: &str,
    recursive: bool,
    use_root: bool,
) -> AppResult<()> {
    let trimmed = mode.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '=' | ','))
    {
        return Err(AppError::Other(format!("Invalid chmod mode: '{}'.", mode)));
    }
    let flag = if recursive { "-R " } else { "" };
    let cmd = format!(
        "chmod {}{} {}",
        flag,
        shell_escape(trimmed),
        shell_escape(remote_path)
    );
    run_shell_checked(serial, &cmd, use_root).await?;
    Ok(())
}

/// Stream live `logcat` lines in throttled batches (~60ms or 100 lines) to keep UI at 60fps.
pub async fn run_logcat_stream(
    app: AppHandle,
    serial: String,
    stream_id: String,
    buffer: String,
    cancel_token: CancellationToken,
) {
    let buf_arg = match buffer.as_str() {
        "main" | "system" | "crash" | "events" | "radio" | "all" => buffer.as_str(),
        _ => "main",
    };
    let cmd = format!("logcat -v threadtime -b {} -T 300", buf_arg);
    let stream = match open_exec_stream(&serial, &cmd).await {
        Ok(s) => s,
        Err(e) => {
            let _ = app.emit(
                "logcat-batch",
                LogcatBatchEvent {
                    stream_id,
                    lines: Vec::new(),
                    done: true,
                    error: Some(e.to_string()),
                },
            );
            return;
        }
    };

    let mut reader = BufReader::new(stream);
    let mut line_buf: Vec<u8> = Vec::with_capacity(512);
    let mut batch: Vec<String> = Vec::with_capacity(128);
    let mut tick = tokio::time::interval(Duration::from_millis(75));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        line_buf.clear();
        tokio::select! {
            _ = cancel_token.cancelled() => {
                break;
            }
            _ = tick.tick() => {
                if !batch.is_empty() {
                    let outgoing = std::mem::take(&mut batch);
                    let _ = app.emit("logcat-batch", LogcatBatchEvent {
                        stream_id: stream_id.clone(),
                        lines: outgoing,
                        done: false,
                        error: None,
                    });
                }
            }
            next = reader.read_until(b'\n', &mut line_buf) => {
                match next {
                    Ok(0) => break,
                    Ok(_) => {
                        let raw = String::from_utf8_lossy(&line_buf);
                        let line = raw.trim_end_matches(&['\r', '\n'][..]).to_string();
                        if !line.is_empty() {
                            batch.push(line);
                            if batch.len() >= 120 {
                                let outgoing = std::mem::take(&mut batch);
                                let _ = app.emit("logcat-batch", LogcatBatchEvent {
                                    stream_id: stream_id.clone(),
                                    lines: outgoing,
                                    done: false,
                                    error: None,
                                });
                            }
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
                        let _ = app.emit("logcat-batch", LogcatBatchEvent {
                            stream_id,
                            lines: std::mem::take(&mut batch),
                            done: true,
                            error: Some(e.to_string()),
                        });
                        return;
                    }
                }
            }
        }
    }

    let _ = app.emit(
        "logcat-batch",
        LogcatBatchEvent {
            stream_id,
            lines: batch,
            done: true,
            error: None,
        },
    );
}

pub async fn clear_logcat(serial: &str, buffer: &str) -> AppResult<()> {
    let cmd = match buffer.trim() {
        "main" | "system" | "crash" | "events" | "radio" | "all" => {
            format!("logcat -b {} -c", buffer.trim())
        }
        _ => "logcat -c".to_string(),
    };
    run_shell(serial, &cmd, false).await?;
    Ok(())
}

/// List installed Android packages in ONE single round-trip.
pub async fn list_packages(serial: &str, filter: &str) -> AppResult<Vec<PackageInfo>> {
    let pm_flag = match filter {
        "user" => "-3",
        "system" => "-s",
        "disabled" => "-d",
        _ => "",
    };
    let cmd = format!(
        "echo __DE_PKGS__; pm list packages -f {} 2>/dev/null; echo __DE_DIS__; pm list packages -d 2>/dev/null; echo __DE_SYS__; pm list packages -s 2>/dev/null",
        pm_flag
    );
    let raw = run_shell(serial, &cmd, false).await?;
    Ok(parse_packages_output(&raw))
}

pub fn parse_packages_output(raw: &str) -> Vec<PackageInfo> {
    let clean = raw.replace('\r', "");
    let mut disabled: HashSet<String> = HashSet::new();
    let mut system: HashSet<String> = HashSet::new();

    if let Some(dis_start) = clean.find("__DE_DIS__") {
        let after = &clean[dis_start + "__DE_DIS__".len()..];
        let sec = after
            .find("__DE_SYS__")
            .map(|e| &after[..e])
            .unwrap_or(after);
        for line in sec.lines() {
            if let Some(pkg) = line.trim().strip_prefix("package:") {
                disabled.insert(pkg.trim().to_string());
            }
        }
    }

    if let Some(sys_start) = clean.find("__DE_SYS__") {
        let after = &clean[sys_start + "__DE_SYS__".len()..];
        for line in after.lines() {
            if let Some(pkg) = line.trim().strip_prefix("package:") {
                system.insert(pkg.trim().to_string());
            }
        }
    }

    let pkg_sec = if let Some(start) = clean.find("__DE_PKGS__") {
        let after = &clean[start + "__DE_PKGS__".len()..];
        after
            .find("__DE_DIS__")
            .map(|e| &after[..e])
            .unwrap_or(after)
    } else {
        &clean
    };

    let mut list = Vec::new();
    for line in pkg_sec.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("package:") else {
            continue;
        };
        // Format: `package:/data/app/.../base.apk=com.example.app`
        if let Some((apk_path, pkg_name)) = rest.rsplit_once('=') {
            let pkg = pkg_name.trim().to_string();
            if pkg.is_empty() {
                continue;
            }
            let is_system = system.contains(&pkg);
            let is_disabled = disabled.contains(&pkg);
            list.push(PackageInfo {
                package_name: pkg,
                apk_path: apk_path.trim().to_string(),
                is_system,
                is_disabled,
            });
        }
    }
    list.sort_by(|a, b| a.package_name.cmp(&b.package_name));
    list
}

pub async fn package_action(serial: &str, package_name: &str, action: &str) -> AppResult<String> {
    let pkg = shell_escape(package_name);
    let cmd = match action {
        "launch" => format!(
            "monkey -p {} -c android.intent.category.LAUNCHER 1 2>&1",
            pkg
        ),
        "force_stop" => format!("am force-stop {} 2>&1", pkg),
        "clear_data" => format!("cmd package clear {} 2>&1", pkg),
        "uninstall" => format!("cmd package uninstall {} 2>&1", pkg),
        "disable" => format!("cmd package disable-user --user 0 {} 2>&1", pkg),
        "enable" => format!("cmd package enable {} 2>&1", pkg),
        other => return Err(AppError::Other(format!("Unknown package action: {}", other))),
    };
    let out = run_shell(serial, &cmd, false).await?;
    if out.contains("Failure [") || out.contains("Exception") || out.contains("Error:") {
        return Err(AppError::Adb(out.trim().to_string()));
    }
    Ok(out)
}

pub async fn get_package_details(serial: &str, package_name: &str) -> AppResult<PackageDetails> {
    let cmd = format!(
        "dumpsys package {} 2>/dev/null | grep -E 'versionName=|versionCode=|userId=|appId=|codePath=|dataDir=|installerPackageName=' | head -n 40",
        shell_escape(package_name)
    );
    let raw = run_shell(serial, &cmd, false).await?;
    let mut details = PackageDetails {
        package_name: package_name.to_string(),
        version_name: String::new(),
        version_code: String::new(),
        uid: String::new(),
        apk_path: String::new(),
        data_dir: String::new(),
        target_sdk: String::new(),
        min_sdk: String::new(),
        installer: String::new(),
    };

    for line in raw.replace('\r', "").lines() {
        let t = line.trim();
        if details.version_name.is_empty() {
            if let Some(v) = t.strip_prefix("versionName=") {
                details.version_name = v.trim().to_string();
            }
        }
        if details.version_code.is_empty() && t.starts_with("versionCode=") {
            for tok in t.split_whitespace() {
                if let Some(v) = tok.strip_prefix("versionCode=") {
                    details.version_code = v.to_string();
                } else if let Some(v) = tok.strip_prefix("minSdk=") {
                    details.min_sdk = v.to_string();
                } else if let Some(v) = tok.strip_prefix("targetSdk=") {
                    details.target_sdk = v.to_string();
                }
            }
        }
        if details.uid.is_empty() {
            if let Some(v) = t.strip_prefix("userId=") {
                details.uid = v.trim().to_string();
            } else if let Some(v) = t.strip_prefix("appId=") {
                details.uid = v.trim().to_string();
            }
        }
        if details.apk_path.is_empty() {
            if let Some(v) = t.strip_prefix("codePath=") {
                details.apk_path = v.trim().to_string();
            }
        }
        if details.data_dir.is_empty() {
            if let Some(v) = t.strip_prefix("dataDir=") {
                details.data_dir = v.trim().to_string();
            }
        }
        if details.installer.is_empty() {
            if let Some(v) = t.strip_prefix("installerPackageName=") {
                details.installer = v.trim().to_string();
            }
        }
    }
    Ok(details)
}

pub fn parse_package_permissions(raw: &str) -> Vec<PackagePermission> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Section {
        None,
        Install(usize),
        Runtime(usize),
    }

    let mut section = Section::None;
    let mut by_name: HashMap<String, PackagePermission> = HashMap::new();

    for line in raw.replace('\r', "").lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let indent = line.len() - line.trim_start().len();

        if trimmed == "install permissions:" {
            section = Section::Install(indent);
            continue;
        }
        if trimmed == "runtime permissions:" {
            section = Section::Runtime(indent);
            continue;
        }

        let is_runtime = match section {
            Section::None => continue,
            Section::Install(sec_indent) => {
                if indent <= sec_indent {
                    section = Section::None;
                    continue;
                }
                false
            }
            Section::Runtime(sec_indent) => {
                if indent <= sec_indent {
                    section = Section::None;
                    continue;
                }
                true
            }
        };

        let Some((perm_part, rest)) = trimmed.split_once(':') else {
            continue;
        };
        let perm_name = perm_part.trim();
        if perm_name.is_empty() || !rest.contains("granted=") {
            continue;
        }

        let granted = rest
            .split("granted=")
            .nth(1)
            .map(|after| after.trim_start().starts_with("true"))
            .unwrap_or(false);

        let mut flags = Vec::new();
        if let Some(flag_start) = rest.find("flags=[") {
            let after_bracket = &rest[flag_start + "flags=[".len()..];
            let inside = after_bracket.split(']').next().unwrap_or(after_bracket);
            for tok in inside.split(|c: char| c == '|' || c == ',' || c.is_whitespace()) {
                let f = tok.trim();
                if !f.is_empty() {
                    flags.push(f.to_string());
                }
            }
        }

        let entry = PackagePermission {
            name: perm_name.to_string(),
            granted,
            is_runtime,
            flags,
        };
        by_name
            .entry(perm_name.to_string())
            .and_modify(|existing| {
                if is_runtime || !existing.is_runtime {
                    *existing = entry.clone();
                }
            })
            .or_insert(entry);
    }

    let mut perms: Vec<PackagePermission> = by_name.into_values().collect();
    perms.sort_by(|a, b| b.is_runtime.cmp(&a.is_runtime).then_with(|| a.name.cmp(&b.name)));
    perms
}

pub async fn get_package_permissions(
    serial: &str,
    package_name: &str,
) -> AppResult<Vec<PackagePermission>> {
    let cmd = format!("dumpsys package {} 2>/dev/null", shell_escape(package_name));
    let raw = run_shell(serial, &cmd, false).await?;
    Ok(parse_package_permissions(&raw))
}

pub async fn set_package_permission(
    serial: &str,
    package_name: &str,
    permission: &str,
    grant: bool,
) -> AppResult<()> {
    let subcmd = if grant { "grant" } else { "revoke" };
    let cmd = format!(
        "pm {} --user 0 {} {}",
        subcmd,
        shell_escape(package_name.trim()),
        shell_escape(permission.trim())
    );
    run_shell_checked(serial, &cmd, false).await?;
    Ok(())
}

/// Capture an instant PNG screenshot directly into memory over TCP `exec:screencap -p`.
pub async fn take_screenshot(serial: &str) -> AppResult<ScreenshotResponse> {
    let started = Instant::now();
    let png_bytes = run_exec_bytes(serial, "screencap -p").await?;
    if png_bytes.len() < 8 || &png_bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err(AppError::Adb(
            "Device returned invalid PNG data from screencap -p (screen may be secure/locked)"
                .into(),
        ));
    }
    let size_bytes = png_bytes.len() as u64;
    let base64_png = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    let elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(ScreenshotResponse {
        base64_png,
        size_bytes,
        elapsed_ms,
    })
}

/// Quick developer device actions: keyevents, text input, deep links, wm size/density, debug overlays.
pub async fn device_control(serial: &str, action: &str, arg: &str) -> AppResult<String> {
    let cmd = match action {
        "key_home" => "input keyevent 3".to_string(),
        "key_back" => "input keyevent 4".to_string(),
        "key_recents" => "input keyevent 187".to_string(),
        "key_power" => "input keyevent 26".to_string(),
        "key_vol_up" => "input keyevent 24".to_string(),
        "key_vol_down" => "input keyevent 25".to_string(),
        "key_wake" => "input keyevent 224".to_string(),
        "input_text" => {
            let sanitized = arg.replace(' ', "%s");
            format!("input text {}", shell_escape(&sanitized))
        }
        "open_url" => format!(
            "am start -a android.intent.action.VIEW -d {} 2>&1",
            shell_escape(arg.trim())
        ),
        "wm_info" => "wm size; wm density".to_string(),
        "wm_size" => {
            let v = arg.trim();
            if v.is_empty() || v == "reset" {
                "wm size reset".to_string()
            } else {
                format!("wm size {}", shell_escape(v))
            }
        }
        "wm_density" => {
            let v = arg.trim();
            if v.is_empty() || v == "reset" {
                "wm density reset".to_string()
            } else {
                format!("wm density {}", shell_escape(v))
            }
        }
        "layout_bounds_on" => {
            "setprop debug.layout true; service call activity 1599295570".to_string()
        }
        "layout_bounds_off" => {
            "setprop debug.layout false; service call activity 1599295570".to_string()
        }
        "stays_awake_on" => "svc power stayon usb".to_string(),
        "stays_awake_off" => "svc power stayon false".to_string(),
        "wifi_on" => "svc wifi enable".to_string(),
        "wifi_off" => "svc wifi disable".to_string(),
        other => return Err(AppError::Other(format!("Unknown device control: {}", other))),
    };
    run_shell(serial, &cmd, false).await
}

pub async fn reboot_device(serial: &str, mode: &str) -> AppResult<()> {
    run_reboot_service(serial, mode).await
}

pub async fn get_device_ip(serial: &str) -> AppResult<String> {
    let route_cmd = "ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i==\"src\") print $(i+1)}' | head -n 1";
    if let Ok(out) = run_shell(serial, route_cmd, false).await {
        let ip = out.lines().next().unwrap_or("").trim().to_string();
        if !ip.is_empty() && ip.contains('.') {
            return Ok(ip);
        }
    }
    let fallback_cmd = "(ip -4 addr show wlan0 2>/dev/null; ip -4 addr show wlan1 2>/dev/null; ip -4 addr show swlan0 2>/dev/null; ip -4 addr show eth0 2>/dev/null) | grep 'inet ' | awk '{print $2}' | cut -d/ -f1 | head -n 1";
    let out = run_shell(serial, fallback_cmd, false).await?;
    Ok(out.lines().next().unwrap_or("").trim().to_string())
}

pub fn build_intent_command(req: &IntentRequest) -> AppResult<String> {
    let subcmd = match req.mode.trim() {
        "start" | "activity" => "am start",
        "broadcast" => "am broadcast",
        "service" | "startservice" => "am startservice",
        "foreground_service" | "start-foreground-service" | "fg_service" => {
            "am start-foreground-service"
        }
        other => {
            return Err(AppError::Other(format!(
                "Unsupported intent mode: '{}'",
                other
            )))
        }
    };

    let mut parts: Vec<String> = vec![subcmd.to_string()];
    let mut has_target = false;

    if !req.action.trim().is_empty() {
        parts.push("-a".to_string());
        parts.push(shell_escape(req.action.trim()));
        has_target = true;
    }
    if !req.uri.trim().is_empty() {
        parts.push("-d".to_string());
        parts.push(shell_escape(req.uri.trim()));
        has_target = true;
    }
    if !req.mime_type.trim().is_empty() {
        parts.push("-t".to_string());
        parts.push(shell_escape(req.mime_type.trim()));
    }
    if !req.package_name.trim().is_empty() {
        parts.push("-p".to_string());
        parts.push(shell_escape(req.package_name.trim()));
        has_target = true;
    }
    if !req.component.trim().is_empty() {
        parts.push("-n".to_string());
        parts.push(shell_escape(req.component.trim()));
        has_target = true;
    }
    if !req.category.trim().is_empty() {
        parts.push("-c".to_string());
        parts.push(shell_escape(req.category.trim()));
    }

    if !has_target {
        return Err(AppError::Other(
            "Intent requires at least one of action, URI, package, or component".to_string(),
        ));
    }

    for extra in &req.extras {
        let key = extra.key.trim();
        if key.is_empty() {
            continue;
        }
        let flag = match extra.kind.trim().to_ascii_lowercase().as_str() {
            "string" | "s" | "es" => "--es",
            "int" | "integer" | "i" | "ei" => "--ei",
            "bool" | "boolean" | "z" | "ez" => "--ez",
            "float" | "f" | "ef" => "--ef",
            "long" | "l" | "el" => "--el",
            other => {
                return Err(AppError::Other(format!(
                    "Unsupported intent extra type: '{}'",
                    other
                )))
            }
        };
        parts.push(flag.to_string());
        parts.push(shell_escape(key));
        parts.push(shell_escape(&extra.value));
    }

    parts.push("2>&1".to_string());
    Ok(parts.join(" "))
}

pub async fn send_intent(serial: &str, req: &IntentRequest) -> AppResult<String> {
    let cmd = build_intent_command(req)?;
    run_shell(serial, &cmd, req.use_root).await
}

pub async fn wireless_adb_enable(serial: &str, port: u16) -> AppResult<String> {
    let p = if port == 0 { 5555 } else { port };
    run_tcpip_service(serial, p).await
}

pub async fn wireless_adb_connect(addr: &str) -> AppResult<String> {
    host_connect(addr.trim()).await
}

pub async fn wireless_adb_disconnect(addr: &str) -> AppResult<String> {
    host_disconnect(addr.trim()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_packages_output() {
        let raw = "\
__DE_PKGS__
package:/data/app/~~abc/com.example.demo/base.apk=com.example.demo
package:/system/priv-app/SystemUI/SystemUI.apk=com.android.systemui
__DE_DIS__
package:com.example.demo
__DE_SYS__
package:com.android.systemui
";
        let pkgs = parse_packages_output(raw);
        assert_eq!(pkgs.len(), 2);
        assert_eq!(pkgs[0].package_name, "com.android.systemui");
        assert!(pkgs[0].is_system);
        assert!(!pkgs[0].is_disabled);
        assert_eq!(pkgs.get(1).unwrap().package_name, "com.example.demo");
        assert!(!pkgs.get(1).unwrap().is_system);
        assert!(pkgs.get(1).unwrap().is_disabled);
    }

    #[test]
    fn test_parse_package_permissions() {
        let raw = "\
Package [com.example.demo] (1234):
    install permissions:
      android.permission.INTERNET: granted=true
      android.permission.ACCESS_NETWORK_STATE: granted=true
    User 0: ceDataInode=42
      runtime permissions:
        android.permission.CAMERA: granted=true, flags=[ USER_SET|USER_SENSITIVE_WHEN_GRANTED ]
        android.permission.READ_CONTACTS: granted=false, flags=[ USER_SENSITIVE_WHEN_DENIED ]
      Queries:
        something: granted=true
";
        let perms = parse_package_permissions(raw);
        assert_eq!(perms.len(), 4);
        // Runtime permissions sorted first, alphabetically
        assert_eq!(perms[0].name, "android.permission.CAMERA");
        assert!(perms[0].is_runtime);
        assert!(perms[0].granted);
        assert_eq!(
            perms[0].flags,
            vec!["USER_SET".to_string(), "USER_SENSITIVE_WHEN_GRANTED".to_string()]
        );
        let p1 = perms.get(1).unwrap();
        assert_eq!(p1.name, "android.permission.READ_CONTACTS");
        assert!(p1.is_runtime);
        assert!(!p1.granted);
        let p2 = perms.get(2).unwrap();
        assert_eq!(p2.name, "android.permission.ACCESS_NETWORK_STATE");
        assert!(!p2.is_runtime);
        assert!(p2.granted);
        let p3 = perms.get(3).unwrap();
        assert_eq!(p3.name, "android.permission.INTERNET");
        assert!(!p3.is_runtime);
    }

    #[test]
    fn test_build_intent_command() {
        use crate::models::IntentExtra;

        let req = IntentRequest {
            mode: "start".to_string(),
            action: "android.intent.action.VIEW".to_string(),
            uri: "https://example.com/item?id=1&a=b".to_string(),
            mime_type: String::new(),
            package_name: "com.example.demo".to_string(),
            component: "com.example.demo/.MainActivity".to_string(),
            category: "android.intent.category.DEFAULT".to_string(),
            extras: vec![
                IntentExtra {
                    kind: "string".to_string(),
                    key: "title".to_string(),
                    value: "Hello World".to_string(),
                },
                IntentExtra {
                    kind: "int".to_string(),
                    key: "count".to_string(),
                    value: "42".to_string(),
                },
                IntentExtra {
                    kind: "bool".to_string(),
                    key: "debug".to_string(),
                    value: "true".to_string(),
                },
                IntentExtra {
                    kind: "float".to_string(),
                    key: "scale".to_string(),
                    value: "1.5".to_string(),
                },
            ],
            use_root: false,
        };

        let cmd = build_intent_command(&req).unwrap();
        assert!(cmd.starts_with("am start "));
        assert!(cmd.contains("-a 'android.intent.action.VIEW'"));
        assert!(cmd.contains("-d 'https://example.com/item?id=1&a=b'"));
        assert!(cmd.contains("-p 'com.example.demo'"));
        assert!(cmd.contains("-n 'com.example.demo/.MainActivity'"));
        assert!(cmd.contains("-c 'android.intent.category.DEFAULT'"));
        assert!(cmd.contains("--es 'title' 'Hello World'"));
        assert!(cmd.contains("--ei 'count' '42'"));
        assert!(cmd.contains("--ez 'debug' 'true'"));
        assert!(cmd.contains("--ef 'scale' '1.5'"));
        assert!(cmd.ends_with("2>&1"));
    }
}
