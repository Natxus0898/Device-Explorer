use crate::adb::protocol::run_exec_bytes;
use crate::adb::shell::shell_escape;
use crate::error::AppResult;
use crate::models::{GfxInfoSummary, MemInfoSummary, ProcessMetric};

/// Parse a memory size token such as `123M`, `45K`, `1.2G`, or raw KB integer into KB.
fn parse_size_kb(token: &str) -> u64 {
    let t = token.trim().trim_end_matches(|c| c == 'B' || c == 'b');
    let t = t.trim_end_matches(|c| c == 'i' || c == 'I');
    if t.is_empty() {
        return 0;
    }
    let last = t.chars().last().unwrap_or(' ');
    match last {
        'G' | 'g' => {
            let num: f64 = t[..t.len() - 1].parse().unwrap_or(0.0);
            (num * 1024.0 * 1024.0).round() as u64
        }
        'M' | 'm' => {
            let num: f64 = t[..t.len() - 1].parse().unwrap_or(0.0);
            (num * 1024.0).round() as u64
        }
        'K' | 'k' => {
            let num: f64 = t[..t.len() - 1].parse().unwrap_or(0.0);
            num.round() as u64
        }
        _ => t.parse::<f64>().unwrap_or(0.0).round() as u64,
    }
}

fn is_top_self(name: &str) -> bool {
    let trimmed = name.trim();
    trimmed == "top"
        || trimmed.starts_with("top ")
        || trimmed.ends_with("/top")
        || trimmed.contains("/top ")
}

/// Parse output of `top -b -n 1 -o PID,USER,%CPU,%MEM,RES,S,ARGS -s 3`.
pub fn parse_top_output(raw: &str) -> Vec<ProcessMetric> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut iter = trimmed.split_whitespace();
        let Some(pid_str) = iter.next() else { continue };
        let Ok(pid) = pid_str.parse::<u32>() else { continue };
        let Some(user) = iter.next() else { continue };
        let Some(cpu_str) = iter.next() else { continue };
        let Some(mem_str) = iter.next() else { continue };
        let Some(res_str) = iter.next() else { continue };
        let Some(state) = iter.next() else { continue };
        let name_parts: Vec<&str> = iter.collect();
        if name_parts.is_empty() {
            continue;
        }
        let name = name_parts.join(" ");
        if is_top_self(&name) {
            continue;
        }

        let cpu_percent = cpu_str.trim_end_matches('%').parse::<f64>().unwrap_or(0.0);
        let mem_percent = mem_str.trim_end_matches('%').parse::<f64>().unwrap_or(0.0);
        let rss_kb = parse_size_kb(res_str);

        out.push(ProcessMetric {
            pid,
            user: user.to_string(),
            cpu_percent,
            mem_percent,
            rss_kb,
            state: state.to_string(),
            name,
        });
    }
    out
}

/// Fallback parser for `ps -A -o PID,USER,RSS,S,NAME`.
fn parse_ps_output(raw: &str) -> Vec<ProcessMetric> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut iter = trimmed.split_whitespace();
        let Some(pid_str) = iter.next() else { continue };
        let Ok(pid) = pid_str.parse::<u32>() else { continue };
        let Some(user) = iter.next() else { continue };
        let Some(rss_str) = iter.next() else { continue };
        let Some(state) = iter.next() else { continue };
        let name_parts: Vec<&str> = iter.collect();
        if name_parts.is_empty() {
            continue;
        }
        let name = name_parts.join(" ");
        if is_top_self(&name) {
            continue;
        }
        out.push(ProcessMetric {
            pid,
            user: user.to_string(),
            cpu_percent: 0.0,
            mem_percent: 0.0,
            rss_kb: parse_size_kb(rss_str),
            state: state.to_string(),
            name,
        });
    }
    out
}

/// List live process CPU/memory metrics on the device.
pub async fn list_process_metrics(serial: &str) -> AppResult<Vec<ProcessMetric>> {
    let top_bytes = run_exec_bytes(
        serial,
        "top -b -n 1 -o PID,USER,%CPU,%MEM,RES,S,ARGS -s 3 2>/dev/null | head -n 80",
    )
    .await
    .unwrap_or_default();
    let top_out = String::from_utf8_lossy(&top_bytes);

    let metrics = parse_top_output(&top_out);
    if !metrics.is_empty() {
        return Ok(metrics);
    }

    let ps_bytes = run_exec_bytes(
        serial,
        "ps -A -o PID,USER,RSS,S,NAME 2>/dev/null | head -n 80",
    )
    .await?;
    let ps_out = String::from_utf8_lossy(&ps_bytes);
    Ok(parse_ps_output(&ps_out))
}

fn extract_first_u64(s: &str) -> Option<u64> {
    s.split_whitespace()
        .next()
        .and_then(|tok| tok.replace(',', "").parse::<u64>().ok())
}

fn extract_labeled_u32(line: &str, label: &str) -> Option<u32> {
    let idx = line.find(label)?;
    let rest = &line[idx + label.len()..];
    rest.split_whitespace()
        .next()
        .and_then(|tok| tok.replace(',', "").parse::<u32>().ok())
}

/// Parse `dumpsys meminfo <package>` output into `MemInfoSummary`.
pub fn parse_meminfo(package_name: &str, raw: &str) -> MemInfoSummary {
    let mut summary = MemInfoSummary {
        package_name: package_name.to_string(),
        ..Default::default()
    };

    let mut in_app_summary = false;
    let mut fallback_total_pss: u64 = 0;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("App Summary") {
            in_app_summary = true;
            continue;
        }
        if in_app_summary {
            if trimmed.starts_with("Objects") || trimmed.starts_with("SQL") {
                in_app_summary = false;
            } else if trimmed.is_empty() {
                continue;
            } else if let Some(rest) = trimmed.strip_prefix("Java Heap:") {
                if let Some(v) = extract_first_u64(rest) {
                    summary.java_heap_kb = v;
                }
            } else if let Some(rest) = trimmed.strip_prefix("Native Heap:") {
                if let Some(v) = extract_first_u64(rest) {
                    summary.native_heap_kb = v;
                }
            } else if let Some(rest) = trimmed.strip_prefix("Code:") {
                if let Some(v) = extract_first_u64(rest) {
                    summary.code_kb = v;
                }
            } else if let Some(rest) = trimmed.strip_prefix("Stack:") {
                if let Some(v) = extract_first_u64(rest) {
                    summary.stack_kb = v;
                }
            } else if let Some(rest) = trimmed.strip_prefix("Graphics:") {
                if let Some(v) = extract_first_u64(rest) {
                    summary.graphics_kb = v;
                }
            } else if let Some(rest) = trimmed.strip_prefix("Private Other:") {
                if let Some(v) = extract_first_u64(rest) {
                    summary.private_other_kb = v;
                }
            } else if let Some(rest) = trimmed.strip_prefix("TOTAL PSS:") {
                if let Some(v) = extract_first_u64(rest) {
                    summary.total_pss_kb = v;
                }
            } else if let Some(rest) = trimmed.strip_prefix("TOTAL:") {
                if let Some(v) = extract_first_u64(rest) {
                    fallback_total_pss = v;
                }
            }
        }

        if let Some(v) = extract_labeled_u32(trimmed, "Views:") {
            summary.views = v;
        }
        if let Some(v) = extract_labeled_u32(trimmed, "Activities:") {
            summary.activities = v;
        }
    }

    if summary.total_pss_kb == 0 && fallback_total_pss > 0 {
        summary.total_pss_kb = fallback_total_pss;
    }

    summary
}

/// Fetch `dumpsys meminfo <package_name>` summary.
pub async fn get_app_mem_info(serial: &str, package_name: &str) -> AppResult<MemInfoSummary> {
    let cmd = format!("dumpsys meminfo {} 2>/dev/null", shell_escape(package_name));
    let bytes = run_exec_bytes(serial, &cmd).await?;
    let raw = String::from_utf8_lossy(&bytes);
    Ok(parse_meminfo(package_name, &raw))
}

fn parse_ms_value(s: &str) -> Option<f64> {
    let tok = s.split_whitespace().next()?;
    tok.trim_end_matches("ms").parse::<f64>().ok()
}

/// Parse `dumpsys gfxinfo <package>` output into `GfxInfoSummary`.
pub fn parse_gfxinfo(package_name: &str, raw: &str) -> GfxInfoSummary {
    let mut summary = GfxInfoSummary {
        package_name: package_name.to_string(),
        ..Default::default()
    };

    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Total frames rendered:") {
            if let Some(v) = extract_first_u64(rest) {
                summary.total_frames = v;
            }
        } else if let Some(rest) = trimmed.strip_prefix("Janky frames:") {
            if let Some(v) = extract_first_u64(rest) {
                summary.janky_frames = v;
            }
            if let (Some(open), Some(close)) = (rest.find('('), rest.find(')')) {
                if close > open + 1 {
                    let pct = rest[open + 1..close].trim().trim_end_matches('%');
                    if let Ok(v) = pct.parse::<f64>() {
                        summary.janky_percent = v;
                    }
                }
            }
        } else if let Some(rest) = trimmed.strip_prefix("50th percentile:") {
            if let Some(v) = parse_ms_value(rest) {
                summary.p50_ms = v;
            }
        } else if let Some(rest) = trimmed.strip_prefix("90th percentile:") {
            if let Some(v) = parse_ms_value(rest) {
                summary.p90_ms = v;
            }
        } else if let Some(rest) = trimmed.strip_prefix("95th percentile:") {
            if let Some(v) = parse_ms_value(rest) {
                summary.p95_ms = v;
            }
        } else if let Some(rest) = trimmed.strip_prefix("99th percentile:") {
            if let Some(v) = parse_ms_value(rest) {
                summary.p99_ms = v;
            }
        }
    }

    summary
}

/// Fetch `dumpsys gfxinfo <package_name> [reset]` jank & frame-time percentile summary.
pub async fn get_app_gfx_info(
    serial: &str,
    package_name: &str,
    reset: bool,
) -> AppResult<GfxInfoSummary> {
    let cmd = if reset {
        format!(
            "dumpsys gfxinfo {} reset 2>/dev/null",
            shell_escape(package_name)
        )
    } else {
        format!("dumpsys gfxinfo {} 2>/dev/null", shell_escape(package_name))
    };
    let bytes = run_exec_bytes(serial, &cmd).await?;
    let raw = String::from_utf8_lossy(&bytes);
    Ok(parse_gfxinfo(package_name, &raw))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_top_output() {
        let sample = "\
Tasks: 412 total,   1 running, 411 sleeping,   0 stopped,   0 zombie
  PID USER         %CPU %MEM  RES S ARGS
 1234 system       18.5  2.4 245M S system_server
 5678 u0_a210      12.0  1.5 1.2G R com.example.app
 9999 shell         4.0  0.1 4096 R top -b -n 1
 4321 u0_a100       0.5  0.3 512K S com.android.systemui
";
        let res = parse_top_output(sample);
        assert_eq!(res.len(), 3);
        assert_eq!(res[0].pid, 1234);
        assert_eq!(res[0].user, "system");
        assert!((res[0].cpu_percent - 18.5).abs() < 0.01);
        assert!((res[0].mem_percent - 2.4).abs() < 0.01);
        assert_eq!(res[0].rss_kb, 245 * 1024);
        assert_eq!(res[0].state, "S");
        assert_eq!(res[0].name, "system_server");

        let second = res.get(1).expect("second process");
        assert_eq!(second.pid, 5678);
        assert_eq!(second.rss_kb, (1.2 * 1024.0 * 1024.0_f64).round() as u64);
        assert_eq!(second.name, "com.example.app");

        let third = res.get(2).expect("third process");
        assert_eq!(third.pid, 4321);
        assert_eq!(third.rss_kb, 512);
    }

    #[test]
    fn test_parse_meminfo() {
        let sample = "\
Applications Memory Usage (in Kilobytes):
Uptime: 123456 Realtime: 123456

** MEMINFO in pid 5678 [com.example.app] **

 App Summary
                       Pss(KB)                        Rss(KB)
                        ------                         ------
           Java Heap:    24576                          30000
         Native Heap:    40960                          45000
                Code:    15360                          50000
               Stack:     1024                           1024
            Graphics:    32768                          32768
       Private Other:     4096
              System:     8192
             Unknown:

           TOTAL PSS:   126976            TOTAL RSS:   160000

 Objects
               Views:      142         ViewRootImpl:        2
         AppContexts:        5           Activities:        3
";
        let info = parse_meminfo("com.example.app", sample);
        assert_eq!(info.package_name, "com.example.app");
        assert_eq!(info.java_heap_kb, 24576);
        assert_eq!(info.native_heap_kb, 40960);
        assert_eq!(info.code_kb, 15360);
        assert_eq!(info.stack_kb, 1024);
        assert_eq!(info.graphics_kb, 32768);
        assert_eq!(info.private_other_kb, 4096);
        assert_eq!(info.total_pss_kb, 126976);
        assert_eq!(info.views, 142);
        assert_eq!(info.activities, 3);
    }

    #[test]
    fn test_parse_gfxinfo() {
        let sample = "\
Applications Graphics Acceleration Info:
Uptime: 999999 Realtime: 999999

** Graphics info for pid 5678 [com.example.app] **

Stats since: 123456789ns
Total frames rendered: 480
Janky frames: 24 (5.00%)
Janky frames (legacy): 10 (2.08%)
50th percentile: 6ms
90th percentile: 12ms
95th percentile: 16ms
99th percentile: 28ms
";
        let gfx = parse_gfxinfo("com.example.app", sample);
        assert_eq!(gfx.package_name, "com.example.app");
        assert_eq!(gfx.total_frames, 480);
        assert_eq!(gfx.janky_frames, 24);
        assert!((gfx.janky_percent - 5.0).abs() < 0.01);
        assert!((gfx.p50_ms - 6.0).abs() < 0.01);
        assert!((gfx.p90_ms - 12.0).abs() < 0.01);
        assert!((gfx.p95_ms - 16.0).abs() < 0.01);
        assert!((gfx.p99_ms - 28.0).abs() < 0.01);
    }
}
