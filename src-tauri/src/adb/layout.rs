use std::collections::{BTreeMap, HashMap};
use std::time::Instant;

use base64::Engine as _;

use crate::adb::ddms;
use crate::adb::mirror::parse_display_info;
use crate::adb::protocol::run_exec_bytes;
use crate::adb::shell::{run_shell, shell_escape};
use crate::error::{AppError, AppResult};
use crate::models::{ActiveAppWindow, LayoutBounds, LayoutCaptureResponse, LayoutNode};

pub async fn capture_layout_hierarchy(serial: &str) -> AppResult<LayoutCaptureResponse> {
    let started = Instant::now();

    let (png_res, xml_res, meta_res) = tokio::join!(
        run_exec_bytes(serial, "screencap -p"),
        run_shell(
            serial,
            "(uiautomator dump --compressed /data/local/tmp/de_layout_dump.xml >/dev/null 2>&1 || uiautomator dump /data/local/tmp/de_layout_dump.xml >/dev/null 2>&1) && cat /data/local/tmp/de_layout_dump.xml && rm -f /data/local/tmp/de_layout_dump.xml",
            false,
        ),
        run_shell(
            serial,
            "wm size; wm density; dumpsys activity activities 2>/dev/null | grep -E 'mResumedActivity|topResumedActivity' | head -n 2",
            false,
        ),
    );

    let png_bytes = png_res?;
    if png_bytes.is_empty() {
        return Err(AppError::Adb(
            "screencap returned empty screenshot data".to_string(),
        ));
    }
    let screenshot_base64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);

    let raw_shell_xml = xml_res?;
    let raw_xml = extract_hierarchy_xml(&raw_shell_xml).ok_or_else(|| {
        let preview: String = raw_shell_xml.trim().chars().take(180).collect();
        AppError::Adb(format!(
            "Failed to dump UI hierarchy XML (device may be locked or screen off): {}",
            preview
        ))
    })?;

    let (root, node_count) = parse_uiautomator_xml(&raw_xml)?;

    let meta_raw = meta_res.unwrap_or_default();
    let display = parse_display_info(&meta_raw);
    let (active_package, active_activity) = parse_active_component(&meta_raw);

    let elapsed_ms = started.elapsed().as_millis() as u64;

    Ok(LayoutCaptureResponse {
        screenshot_base64,
        screen_width: display.width,
        screen_height: display.height,
        density: display.density,
        active_activity,
        active_package,
        source: "uiautomator".to_string(),
        jdwp_pid: None,
        jdwp_view_root: None,
        node_count,
        root,
        raw_xml,
        elapsed_ms,
    })
}

pub fn extract_hierarchy_xml(raw: &str) -> Option<String> {
    let start = raw.find("<hierarchy")?;
    let end_tag = "</hierarchy>";
    if let Some(end_rel) = raw[start..].rfind(end_tag) {
        let end = start + end_rel + end_tag.len();
        return Some(raw[start..end].to_string());
    }
    let after_start = &raw[start..];
    if let Some(close_idx) = after_start.find("/>") {
        return Some(after_start[..close_idx + 2].to_string());
    }
    None
}

pub fn parse_active_component(raw: &str) -> (String, String) {
    for line in raw.lines() {
        let trimmed = line.trim();
        if !trimmed.contains("ResumedActivity") {
            continue;
        }
        for token in trimmed.split(|c: char| c.is_whitespace() || c == '{' || c == '}') {
            if let Some((pkg, act)) = token.split_once('/') {
                if pkg.contains('.') && !act.is_empty() && !pkg.contains('=') {
                    let full_act = if act.starts_with('.') {
                        format!("{}{}", pkg, act)
                    } else {
                        act.to_string()
                    };
                    return (pkg.to_string(), full_act);
                }
            }
        }
    }
    (String::new(), String::new())
}

pub fn parse_bounds(raw: &str) -> LayoutBounds {
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix('[') else {
        return LayoutBounds::default();
    };
    let Some((first, second_part)) = rest.split_once("][") else {
        return LayoutBounds::default();
    };
    let Some(second) = second_part.strip_suffix(']') else {
        return LayoutBounds::default();
    };

    let Some((l_str, t_str)) = first.split_once(',') else {
        return LayoutBounds::default();
    };
    let Some((r_str, b_str)) = second.split_once(',') else {
        return LayoutBounds::default();
    };

    let left = l_str.trim().parse::<i32>().unwrap_or(0);
    let top = t_str.trim().parse::<i32>().unwrap_or(0);
    let right = r_str.trim().parse::<i32>().unwrap_or(0);
    let bottom = b_str.trim().parse::<i32>().unwrap_or(0);

    LayoutBounds {
        left,
        top,
        right,
        bottom,
        width: (right - left).max(0),
        height: (bottom - top).max(0),
    }
}

pub fn unescape_xml(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }

    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi_rel) = input[i..].find(';') {
                let entity = &input[i + 1..i + semi_rel];
                let decoded = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                    }
                    _ if entity.starts_with('#') => entity[1..]
                        .parse::<u32>()
                        .ok()
                        .and_then(char::from_u32),
                    _ => None,
                };

                if let Some(ch) = decoded {
                    out.push(ch);
                    i += semi_rel + 1;
                    continue;
                }
            }
        }

        if let Some(ch) = input[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    out
}

fn short_class_name(class_name: &str) -> String {
    class_name
        .rsplit('.')
        .next()
        .unwrap_or(class_name)
        .to_string()
}

struct RawNode {
    attrs: HashMap<String, String>,
    children: Vec<RawNode>,
}

pub fn parse_uiautomator_xml(xml: &str) -> AppResult<(LayoutNode, u32)> {
    let bytes = xml.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    let mut stack: Vec<RawNode> = Vec::new();
    let mut top_nodes: Vec<RawNode> = Vec::new();

    while i < len {
        let Some(lt_rel) = xml[i..].find('<') else {
            break;
        };
        i += lt_rel;

        if xml[i..].starts_with("<?") {
            if let Some(end_rel) = xml[i + 2..].find("?>") {
                i += 2 + end_rel + 2;
                continue;
            } else {
                break;
            }
        }

        if xml[i..].starts_with("<!--") {
            if let Some(end_rel) = xml[i + 4..].find("-->") {
                i += 4 + end_rel + 3;
                continue;
            } else {
                break;
            }
        }

        let Some(tag_end) = find_tag_end(xml, i + 1) else {
            break;
        };
        let tag_inner = xml[i + 1..tag_end].trim();
        i = tag_end + 1;

        if tag_inner.is_empty() {
            continue;
        }

        if let Some(close_name) = tag_inner.strip_prefix('/') {
            let name = close_name.trim();
            if name == "node" {
                if let Some(finished) = stack.pop() {
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(finished);
                    } else {
                        top_nodes.push(finished);
                    }
                }
            }
            continue;
        }

        let self_closing = tag_inner.ends_with('/');
        let tag_body = if self_closing {
            tag_inner[..tag_inner.len() - 1].trim_end()
        } else {
            tag_inner
        };

        let (tag_name, attr_str) = match tag_body.find(|c: char| c.is_whitespace()) {
            Some(ws) => (&tag_body[..ws], tag_body[ws..].trim()),
            None => (tag_body, ""),
        };

        if tag_name == "node" {
            let attrs = parse_xml_attributes(attr_str);
            let node = RawNode {
                attrs,
                children: Vec::new(),
            };
            if self_closing {
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else {
                    top_nodes.push(node);
                }
            } else {
                stack.push(node);
            }
        }
    }

    while let Some(finished) = stack.pop() {
        if let Some(parent) = stack.last_mut() {
            parent.children.push(finished);
        } else {
            top_nodes.push(finished);
        }
    }

    if top_nodes.is_empty() {
        return Err(AppError::Adb(
            "UI hierarchy XML contained no <node> elements".to_string(),
        ));
    }

    let mut total_count: u32 = 0;

    if top_nodes.len() == 1 {
        let single = top_nodes.pop().unwrap();
        let root = build_layout_node(single, "0", 0, "", 1, &mut total_count);
        Ok((root, total_count))
    } else {
        let mut children = Vec::with_capacity(top_nodes.len());
        let mut class_counts: HashMap<String, usize> = HashMap::new();
        for (idx, child_raw) in top_nodes.into_iter().enumerate() {
            let cls = child_raw
                .attrs
                .get("class")
                .cloned()
                .unwrap_or_else(|| "android.view.View".to_string());
            let entry = class_counts.entry(cls).or_insert(0);
            *entry += 1;
            let same_class_idx = *entry;
            let child_id = format!("0.{}", idx);
            children.push(build_layout_node(
                child_raw,
                &child_id,
                1,
                "/hierarchy",
                same_class_idx,
                &mut total_count,
            ));
        }

        let bounds = union_bounds(&children);
        let view_count: u32 = 1 + children.iter().map(|c| c.view_count).sum::<u32>();
        total_count += 1;
        let root = LayoutNode {
            id: "0".to_string(),
            index: 0,
            class_name: "hierarchy".to_string(),
            short_class: "hierarchy".to_string(),
            resource_id: String::new(),
            text: String::new(),
            content_desc: String::new(),
            package_name: children
                .first()
                .map(|c| c.package_name.clone())
                .unwrap_or_default(),
            bounds,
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
            xpath: "/hierarchy".to_string(),
            view_hash: String::new(),
            visibility: "VISIBLE".to_string(),
            view_flags: String::new(),
            view_count,
            will_not_draw: false,
            padding: [0, 0, 0, 0],
            margin: None,
            baseline: 0,
            profile: None,
            properties: BTreeMap::new(),
            children,
        };
        Ok((root, total_count))
    }
}

fn build_layout_node(
    raw: RawNode,
    id: &str,
    depth: u32,
    parent_xpath: &str,
    same_class_index: usize,
    total_count: &mut u32,
) -> LayoutNode {
    *total_count += 1;

    let get_str = |k: &str| raw.attrs.get(k).cloned().unwrap_or_default();
    let get_bool = |k: &str| raw.attrs.get(k).map(|v| v == "true").unwrap_or(false);

    let index = raw
        .attrs
        .get("index")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0);
    let class_name = {
        let c = get_str("class");
        if c.is_empty() {
            "android.view.View".to_string()
        } else {
            c
        }
    };
    let short_class = short_class_name(&class_name);
    let resource_id = get_str("resource-id");
    let text = get_str("text");
    let content_desc = get_str("content-desc");
    let package_name = get_str("package");
    let bounds = parse_bounds(&get_str("bounds"));

    let structural_xpath = if parent_xpath.is_empty() {
        format!("/{}[{}]", class_name, same_class_index)
    } else {
        format!("{}/{}[{}]", parent_xpath, class_name, same_class_index)
    };

    let xpath = if !resource_id.is_empty() {
        format!("//{}[@resource-id=\"{}\"]", class_name, resource_id)
    } else {
        structural_xpath.clone()
    };

    let mut class_counts: HashMap<String, usize> = HashMap::new();
    let mut children = Vec::with_capacity(raw.children.len());
    for (idx, child_raw) in raw.children.into_iter().enumerate() {
        let child_cls = child_raw
            .attrs
            .get("class")
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| "android.view.View".to_string());
        let entry = class_counts.entry(child_cls).or_insert(0);
        *entry += 1;
        let child_same_cls_idx = *entry;
        let child_id = format!("{}.{}", id, idx);
        children.push(build_layout_node(
            child_raw,
            &child_id,
            depth + 1,
            &structural_xpath,
            child_same_cls_idx,
            total_count,
        ));
    }

    let view_count: u32 = 1 + children.iter().map(|c| c.view_count).sum::<u32>();
    LayoutNode {
        id: id.to_string(),
        index,
        class_name,
        short_class,
        resource_id,
        text,
        content_desc,
        package_name,
        bounds,
        clickable: get_bool("clickable"),
        enabled: raw.attrs.get("enabled").map(|v| v == "true").unwrap_or(true),
        focusable: get_bool("focusable"),
        focused: get_bool("focused"),
        scrollable: get_bool("scrollable"),
        long_clickable: get_bool("long-clickable"),
        checkable: get_bool("checkable"),
        checked: get_bool("checked"),
        selected: get_bool("selected"),
        password: get_bool("password"),
        depth,
        xpath,
        view_hash: String::new(),
        visibility: "VISIBLE".to_string(),
        view_flags: String::new(),
        view_count,
        will_not_draw: false,
        padding: [0, 0, 0, 0],
        margin: None,
        baseline: 0,
        profile: None,
        properties: BTreeMap::new(),
        children,
    }
}

fn union_bounds(nodes: &[LayoutNode]) -> LayoutBounds {
    let mut iter = nodes.iter().filter(|n| n.bounds.width > 0 || n.bounds.height > 0);
    let Some(first) = iter.next() else {
        return LayoutBounds::default();
    };
    let mut left = first.bounds.left;
    let mut top = first.bounds.top;
    let mut right = first.bounds.right;
    let mut bottom = first.bounds.bottom;

    for n in iter {
        left = left.min(n.bounds.left);
        top = top.min(n.bounds.top);
        right = right.max(n.bounds.right);
        bottom = bottom.max(n.bounds.bottom);
    }

    LayoutBounds {
        left,
        top,
        right,
        bottom,
        width: (right - left).max(0),
        height: (bottom - top).max(0),
    }
}

fn find_tag_end(xml: &str, start: usize) -> Option<usize> {
    let bytes = xml.as_bytes();
    let mut i = start;
    let mut quote: Option<u8> = None;

    while i < bytes.len() {
        let b = bytes[i];
        match quote {
            Some(q) => {
                if b == q {
                    quote = None;
                }
            }
            None => {
                if b == b'"' || b == b'\'' {
                    quote = Some(b);
                } else if b == b'>' {
                    return Some(i);
                }
            }
        }
        i += 1;
    }
    None
}

fn parse_xml_attributes(input: &str) -> HashMap<String, String> {
    let mut attrs = HashMap::new();
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= len {
            break;
        }

        let key_start = i;
        while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' {
            i += 1;
        }
        let key = &input[key_start..i];

        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= len || bytes[i] != b'=' {
            continue;
        }
        i += 1;

        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= len {
            break;
        }

        let quote = bytes[i];
        if quote == b'"' || quote == b'\'' {
            i += 1;
            let val_start = i;
            while i < len && bytes[i] != quote {
                i += 1;
            }
            let raw_val = &input[val_start..i];
            if i < len {
                i += 1;
            }
            if !key.is_empty() {
                attrs.insert(key.to_string(), unescape_xml(raw_val));
            }
        } else {
            let val_start = i;
            while i < len && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let raw_val = &input[val_start..i];
            if !key.is_empty() {
                attrs.insert(key.to_string(), unescape_xml(raw_val));
            }
        }
    }

    attrs
}

/// List active Android application Activities / Windows for DDMS app-specific inspection.
/// Runs JDWP debuggable window discovery and `dumpsys` activity discovery in parallel,
/// placing JDWP debuggable windows first and merging non-duplicate `dumpsys` windows below.
pub async fn list_active_windows(serial: &str) -> AppResult<Vec<ActiveAppWindow>> {
    let (jdwp_res, dumpsys_res) = tokio::join!(
        ddms::list_jdwp_windows(serial),
        run_shell(
            serial,
            "dumpsys activity activities 2>/dev/null | grep -E 'ACTIVITY |mResumedActivity|topResumedActivity|Hist #'; dumpsys window windows 2>/dev/null | grep -E 'Window #' | head -n 40",
            false,
        ),
    );

    let mut jdwp_windows = jdwp_res.unwrap_or_default();
    let dumpsys_windows = match dumpsys_res {
        Ok(raw) => parse_active_windows(&raw),
        Err(e) => {
            if jdwp_windows.is_empty() {
                return Err(e);
            }
            Vec::new()
        }
    };

    let top_pkg = dumpsys_windows
        .iter()
        .find(|w| w.is_top)
        .map(|w| w.package_name.clone())
        .unwrap_or_default();

    let mut seen_keys: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    let mut jdwp_pkgs: std::collections::HashSet<String> = std::collections::HashSet::new();
    for w in &mut jdwp_windows {
        if !top_pkg.is_empty() && w.package_name == top_pkg {
            w.is_top = true;
        }
        jdwp_pkgs.insert(w.package_name.clone());
        seen_keys.insert((w.package_name.clone(), w.activity_name.clone()));
    }

    let mut merged = jdwp_windows;
    for w in dumpsys_windows {
        let key = (w.package_name.clone(), w.activity_name.clone());
        if seen_keys.contains(&key) || jdwp_pkgs.contains(&w.package_name) {
            continue;
        }
        seen_keys.insert(key);
        merged.push(w);
    }

    Ok(merged)
}

pub fn parse_active_windows(raw: &str) -> Vec<ActiveAppWindow> {
    let (top_pkg, top_act) = parse_active_component(raw);
    let mut seen: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    let mut pkg_pids: HashMap<String, String> = HashMap::new();
    let mut windows: Vec<ActiveAppWindow> = Vec::new();

    if !top_pkg.is_empty() {
        seen.insert((top_pkg.clone(), top_act.clone()));
        windows.push(ActiveAppWindow {
            package_name: top_pkg.clone(),
            activity_name: top_act.clone(),
            pid: String::new(),
            is_top: true,
            jdwp_view_root: None,
        });
    }

    for line in raw.lines() {
        let trimmed = line.trim();
        let mut pid = String::new();
        for tok in trimmed.split_whitespace() {
            if let Some(p) = tok.strip_prefix("pid=") {
                pid = p
                    .trim_end_matches(|c: char| !c.is_ascii_digit())
                    .to_string();
            }
        }
        for tok in trimmed.split(|c: char| c.is_whitespace() || c == '{' || c == '}') {
            let cleaned = tok.trim_end_matches(|c: char| matches!(c, ':' | ',' | ')'));
            if let Some((pkg, act)) = cleaned.split_once('/') {
                if pkg.contains('.')
                    && !act.is_empty()
                    && !pkg.contains('=')
                    && !pkg.contains(':')
                    && pkg
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
                {
                    let full_act = if act.starts_with('.') {
                        format!("{}{}", pkg, act)
                    } else {
                        act.to_string()
                    };
                    if !pid.is_empty() {
                        pkg_pids.entry(pkg.to_string()).or_insert_with(|| pid.clone());
                    }
                    let resolved_pid = if !pid.is_empty() {
                        pid.clone()
                    } else {
                        pkg_pids.get(pkg).cloned().unwrap_or_default()
                    };
                    let key = (pkg.to_string(), full_act.clone());
                    if seen.insert(key) {
                        windows.push(ActiveAppWindow {
                            package_name: pkg.to_string(),
                            activity_name: full_act,
                            pid: resolved_pid,
                            is_top: false,
                            jdwp_view_root: None,
                        });
                    } else if !pid.is_empty() {
                        if let Some(existing) = windows.iter_mut().find(|w| {
                            w.package_name == pkg && w.activity_name == full_act && w.pid.is_empty()
                        }) {
                            existing.pid = pid.clone();
                        }
                    }
                    break;
                }
            }
        }
    }

    for w in &mut windows {
        if w.pid.is_empty() {
            if let Some(p) = pkg_pids.get(&w.package_name) {
                w.pid = p.clone();
            }
        }
    }

    windows
}

/// Capture the real DDMS Application View Hierarchy via `dumpsys activity top` or `dumpsys activity <package>`.
pub async fn capture_app_view_hierarchy(
    serial: &str,
    package_name: &str,
) -> AppResult<LayoutCaptureResponse> {
    let started = Instant::now();
    let target_pkg = package_name.trim();
    let dump_cmd = if target_pkg.is_empty() || target_pkg == "top" {
        "dumpsys activity top 2>/dev/null".to_string()
    } else {
        format!("dumpsys activity {} 2>/dev/null", shell_escape(target_pkg))
    };

    let (png_res, dump_res, meta_res) = tokio::join!(
        run_exec_bytes(serial, "screencap -p"),
        run_shell(serial, &dump_cmd, false),
        run_shell(serial, "wm size; wm density", false),
    );

    let png_bytes = png_res.unwrap_or_default();
    let screenshot_base64 = if png_bytes.is_empty() {
        String::new()
    } else {
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    };

    let raw_dump = dump_res?;
    let meta_raw = meta_res.unwrap_or_default();
    let display = parse_display_info(&meta_raw);

    let (active_package, active_activity, root, node_count, hierarchy_text) =
        parse_dumpsys_view_hierarchy(&raw_dump, target_pkg, display.width, display.height)?;

    let elapsed_ms = started.elapsed().as_millis() as u64;

    Ok(LayoutCaptureResponse {
        screenshot_base64,
        screen_width: display.width,
        screen_height: display.height,
        density: display.density,
        active_activity,
        active_package,
        source: "dumpsys".to_string(),
        jdwp_pid: None,
        jdwp_view_root: None,
        node_count,
        root,
        raw_xml: hierarchy_text,
        elapsed_ms,
    })
}

struct DumpsysLine {
    indent: usize,
    node: LayoutNode,
    local_left: i32,
    local_top: i32,
    local_right: i32,
    local_bottom: i32,
    is_root_decor: bool,
}

pub fn parse_dumpsys_view_hierarchy(
    raw: &str,
    fallback_pkg: &str,
    screen_w: u32,
    screen_h: u32,
) -> AppResult<(String, String, LayoutNode, u32, String)> {
    let clean = raw.replace('\r', "");

    let mut active_pkg = if fallback_pkg != "top" && !fallback_pkg.is_empty() {
        fallback_pkg.to_string()
    } else {
        String::new()
    };
    let mut active_act = String::new();

    for line in clean.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("ACTIVITY ") {
            if let Some(comp) = rest.split_whitespace().next() {
                if let Some((pkg, act)) = comp.split_once('/') {
                    active_pkg = pkg.to_string();
                    active_act = if act.starts_with('.') {
                        format!("{}{}", pkg, act)
                    } else {
                        act.to_string()
                    };
                    break;
                }
            }
        }
    }

    let mut in_hierarchy = false;
    let mut header_indent: usize = 0;
    let mut raw_lines: Vec<String> = Vec::new();
    let mut parsed_lines: Vec<DumpsysLine> = Vec::new();

    for line in clean.lines() {
        let trimmed = line.trim();
        if !in_hierarchy {
            if trimmed == "View Hierarchy:" {
                in_hierarchy = true;
                header_indent = line.len() - line.trim_start().len();
                raw_lines.push(line.to_string());
            }
            continue;
        }

        if trimmed.is_empty() {
            if !parsed_lines.is_empty() {
                break;
            }
            continue;
        }

        let indent = line.len() - line.trim_start().len();
        if indent <= header_indent && !parsed_lines.is_empty() {
            break;
        }

        if trimmed.starts_with("Looper ")
            || trimmed.starts_with("Local ")
            || trimmed.starts_with("Active Fragments:")
            || trimmed.starts_with("ACTIVITY ")
        {
            break;
        }

        if let Some(dl) = parse_dumpsys_view_line(trimmed, indent, &active_pkg, screen_w, screen_h) {
            raw_lines.push(line.to_string());
            parsed_lines.push(dl);
        }
    }

    if parsed_lines.is_empty() {
        return Err(AppError::Adb(format!(
            "No View Hierarchy found in dumpsys output for '{}'. Make sure the app has an active visible Activity, or switch source to Screen (UIAutomator).",
            if active_pkg.is_empty() { "top" } else { &active_pkg }
        )));
    }

    let mut nodes: Vec<LayoutNode> = Vec::with_capacity(parsed_lines.len());
    let mut abs_origins: Vec<(i32, i32)> = Vec::with_capacity(parsed_lines.len());
    let mut children_idx: Vec<Vec<usize>> = vec![Vec::new(); parsed_lines.len()];
    let mut stack: Vec<(usize, usize)> = Vec::new();
    let mut roots: Vec<usize> = Vec::new();

    for (idx, mut dl) in parsed_lines.into_iter().enumerate() {
        while let Some(&(top_indent, _)) = stack.last() {
            if dl.indent <= top_indent {
                stack.pop();
            } else {
                break;
            }
        }

        let (parent_abs_x, parent_abs_y, depth) = if let Some(&(_, parent_idx)) = stack.last() {
            let (px, py) = abs_origins[parent_idx];
            children_idx[parent_idx].push(idx);
            (px, py, nodes[parent_idx].depth + 1)
        } else {
            roots.push(idx);
            (0, 0, 0)
        };

        let (abs_l, abs_t, abs_r, abs_b) = if dl.is_root_decor {
            (0, 0, screen_w as i32, screen_h as i32)
        } else {
            (
                parent_abs_x + dl.local_left,
                parent_abs_y + dl.local_top,
                parent_abs_x + dl.local_right,
                parent_abs_y + dl.local_bottom,
            )
        };

        dl.node.depth = depth;
        dl.node.bounds = LayoutBounds {
            left: abs_l,
            top: abs_t,
            right: abs_r,
            bottom: abs_b,
            width: (abs_r - abs_l).max(0),
            height: (abs_b - abs_t).max(0),
        };
        abs_origins.push((abs_l, abs_t));
        nodes.push(dl.node);
        stack.push((dl.indent, idx));
    }

    let total_count = nodes.len() as u32;
    let mut slots: Vec<Option<LayoutNode>> = nodes.into_iter().map(Some).collect();

    fn assemble(
        idx: usize,
        id_str: &str,
        order_in_parent: u32,
        parent_xpath: &str,
        children_idx: &[Vec<usize>],
        slots: &mut [Option<LayoutNode>],
    ) -> LayoutNode {
        let mut node = slots[idx].take().unwrap();
        node.id = id_str.to_string();
        node.index = order_in_parent;
        let structural = if parent_xpath.is_empty() {
            format!("/{}", node.class_name)
        } else {
            format!("{}/{}[{}]", parent_xpath, node.class_name, order_in_parent + 1)
        };
        node.xpath = if !node.resource_id.is_empty() {
            format!("//{}[@resource-id=\"{}\"]", node.class_name, node.resource_id)
        } else {
            structural.clone()
        };

        let kids = &children_idx[idx];
        let mut assembled_kids = Vec::with_capacity(kids.len());
        let mut view_count = 1u32;
        for (pos, &child_idx) in kids.iter().enumerate() {
            let cid = format!("{}.{}", id_str, pos);
            let child = assemble(
                child_idx,
                &cid,
                pos as u32,
                &structural,
                children_idx,
                slots,
            );
            view_count += child.view_count;
            assembled_kids.push(child);
        }
        node.view_count = view_count;
        node.children = assembled_kids;
        node
    }

    let root = if roots.len() == 1 {
        assemble(roots[0], "0", 0, "", &children_idx, &mut slots)
    } else {
        let mut kids = Vec::with_capacity(roots.len());
        for (pos, &r_idx) in roots.iter().enumerate() {
            let cid = format!("0.{}", pos);
            kids.push(assemble(r_idx, &cid, pos as u32, "/hierarchy", &children_idx, &mut slots));
        }
        let view_count: u32 = 1 + kids.iter().map(|c| c.view_count).sum::<u32>();
        LayoutNode {
            id: "0".to_string(),
            index: 0,
            class_name: "ViewRootImpl".to_string(),
            short_class: "ViewRootImpl".to_string(),
            resource_id: String::new(),
            text: String::new(),
            content_desc: String::new(),
            package_name: active_pkg.clone(),
            bounds: LayoutBounds {
                left: 0,
                top: 0,
                right: screen_w as i32,
                bottom: screen_h as i32,
                width: screen_w as i32,
                height: screen_h as i32,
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
            xpath: "/ViewRootImpl".to_string(),
            view_hash: String::new(),
            visibility: "VISIBLE".to_string(),
            view_flags: String::new(),
            view_count,
            will_not_draw: false,
            padding: [0, 0, 0, 0],
            margin: None,
            baseline: 0,
            profile: None,
            properties: BTreeMap::new(),
            children: kids,
        }
    };

    Ok((
        active_pkg,
        active_act,
        root,
        total_count,
        raw_lines.join("\n"),
    ))
}

fn parse_dumpsys_view_line(
    trimmed: &str,
    indent: usize,
    pkg: &str,
    screen_w: u32,
    screen_h: u32,
) -> Option<DumpsysLine> {
    if let Some((cls, rest)) = trimmed.split_once('@') {
        if !cls.contains(' ') && !trimmed.contains('{') {
            let (hash, label) = if let Some((h, b)) = rest.split_once('[') {
                (h.trim(), b.trim_end_matches(']').trim())
            } else {
                (rest.trim(), "")
            };
            let short = short_class_name(cls);
            return Some(DumpsysLine {
                indent,
                local_left: 0,
                local_top: 0,
                local_right: screen_w as i32,
                local_bottom: screen_h as i32,
                is_root_decor: true,
                node: LayoutNode {
                    id: String::new(),
                    index: 0,
                    class_name: cls.to_string(),
                    short_class: short,
                    resource_id: String::new(),
                    text: label.to_string(),
                    content_desc: String::new(),
                    package_name: pkg.to_string(),
                    bounds: LayoutBounds::default(),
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
                    xpath: String::new(),
                    view_hash: hash.to_string(),
                    visibility: "VISIBLE".to_string(),
                    view_flags: "V.E......".to_string(),
                    view_count: 1,
                    will_not_draw: false,
                    padding: [0, 0, 0, 0],
                    margin: None,
                    baseline: 0,
                    profile: None,
                    properties: BTreeMap::new(),
                    children: Vec::new(),
                },
            });
        }
    }

    let (cls, rest_with_brace) = trimmed.split_once('{')?;
    let inner = rest_with_brace.strip_suffix('}').unwrap_or(rest_with_brace);
    let tokens: Vec<&str> = inner.split_whitespace().collect();
    if tokens.len() < 4 {
        return None;
    }

    let view_hash = tokens[0].to_string();
    let flags1 = *tokens.get(1)?;
    let flags2 = *tokens.get(2)?;
    let f1 = flags1.as_bytes();
    let f2 = flags2.as_bytes();

    let visibility = match f1.first().copied() {
        Some(b'V') => "VISIBLE",
        Some(b'I') => "INVISIBLE",
        Some(b'G') => "GONE",
        _ => "VISIBLE",
    }
    .to_string();
    let focusable = f1.get(1) == Some(&b'F');
    let enabled = f1.get(2) == Some(&b'E');
    let scrollable = f1.get(4) == Some(&b'H') || f1.get(5) == Some(&b'V');
    let clickable = f1.get(6) == Some(&b'C');
    let long_clickable = f1.get(7) == Some(&b'L');
    let focused = f2.contains(&b'F');
    let selected = f2.contains(&b'S');

    let mut local_left = 0i32;
    let mut local_top = 0i32;
    let mut local_right = 0i32;
    let mut local_bottom = 0i32;
    let mut bounds_idx = 3usize;
    for (ti, tok) in tokens.iter().enumerate().skip(3) {
        if let Some((lt, rb)) = tok.split_once('-') {
            if let (Some((l, t)), Some((r, b))) = (lt.split_once(','), rb.split_once(',')) {
                if let (Ok(lv), Ok(tv), Ok(rv), Ok(bv)) = (
                    l.parse::<i32>(),
                    t.parse::<i32>(),
                    r.parse::<i32>(),
                    b.parse::<i32>(),
                ) {
                    local_left = lv;
                    local_top = tv;
                    local_right = rv;
                    local_bottom = bv;
                    bounds_idx = ti;
                    break;
                }
            }
        }
    }

    let mut resource_id = String::new();
    for tok in tokens.iter().skip(bounds_idx + 1) {
        if tok.contains(":id/") || tok.starts_with("id/") {
            resource_id = (*tok).to_string();
            break;
        }
    }

    let short = short_class_name(cls);
    Some(DumpsysLine {
        indent,
        local_left,
        local_top,
        local_right,
        local_bottom,
        is_root_decor: false,
        node: LayoutNode {
            id: String::new(),
            index: 0,
            class_name: cls.to_string(),
            short_class: short,
            resource_id,
            text: String::new(),
            content_desc: String::new(),
            package_name: pkg.to_string(),
            bounds: LayoutBounds::default(),
            clickable,
            enabled,
            focusable,
            focused,
            scrollable,
            long_clickable,
            checkable: false,
            checked: false,
            selected,
            password: false,
            depth: 0,
            xpath: String::new(),
            view_hash,
            visibility,
            view_flags: format!("{} {}", flags1, flags2),
            view_count: 1,
            will_not_draw: false,
            padding: [0, 0, 0, 0],
            margin: None,
            baseline: 0,
            profile: None,
            properties: BTreeMap::new(),
            children: Vec::new(),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_hierarchy_xml() {
        let raw = "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation=\"0\"><node index=\"0\" class=\"android.widget.FrameLayout\" bounds=\"[0,0][1080,2400]\" /></hierarchy>UI hierchary dumped to: /dev/tty\n";
        let extracted = extract_hierarchy_xml(raw).unwrap();
        assert!(extracted.starts_with("<hierarchy"));
        assert!(extracted.ends_with("</hierarchy>"));
        assert!(!extracted.contains("UI hierchary"));
    }

    #[test]
    fn test_parse_bounds() {
        assert_eq!(
            parse_bounds("[16,120][1064,260]"),
            LayoutBounds {
                left: 16,
                top: 120,
                right: 1064,
                bottom: 260,
                width: 1048,
                height: 140,
            }
        );
        assert_eq!(
            parse_bounds("[-10,0][100,50]"),
            LayoutBounds {
                left: -10,
                top: 0,
                right: 100,
                bottom: 50,
                width: 110,
                height: 50,
            }
        );
        assert_eq!(parse_bounds("invalid"), LayoutBounds::default());
    }

    #[test]
    fn test_unescape_xml() {
        assert_eq!(
            unescape_xml("Save &amp; Continue &lt;100%&gt; &quot;OK&quot; &apos;s &#65; &#x42;"),
            "Save & Continue <100%> \"OK\" 's A B"
        );
        assert_eq!(unescape_xml("Plain text"), "Plain text");
        assert_eq!(unescape_xml("Unknown &foo; stays"), "Unknown &foo; stays");
    }

    #[test]
    fn test_parse_active_component() {
        let sample = "Physical size: 1080x2400\n  mResumedActivity: ActivityRecord{a1b2c3 u0 com.android.settings/.Settings t42}\n";
        let (pkg, act) = parse_active_component(sample);
        assert_eq!(pkg, "com.android.settings");
        assert_eq!(act, "com.android.settings.Settings");
    }

    #[test]
    fn test_parse_uiautomator_xml_tree() {
        let xml = r#"<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.demo.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="Hello &amp; Welcome" resource-id="com.demo.app:id/title" class="android.widget.TextView" package="com.demo.app" content-desc="Title &lt;main&gt;" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[40,100][1040,200]" />
    <node index="1" text="Submit" resource-id="" class="android.widget.Button" package="com.demo.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="true" password="false" selected="false" bounds="[40,240][500,360]" />
    <node index="2" text="Cancel" resource-id="" class="android.widget.Button" package="com.demo.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[540,240][1040,360]" />
  </node>
</hierarchy>"#;

        let (root, count) = parse_uiautomator_xml(xml).unwrap();
        assert_eq!(count, 4);
        assert_eq!(root.id, "0");
        assert_eq!(root.depth, 0);
        assert_eq!(root.short_class, "FrameLayout");
        assert_eq!(root.children.len(), 3);

        let title = root.children.first().unwrap();
        assert_eq!(title.id, "0.0");
        assert_eq!(title.depth, 1);
        assert_eq!(title.text, "Hello & Welcome");
        assert_eq!(title.content_desc, "Title <main>");
        assert_eq!(title.short_class, "TextView");
        assert_eq!(
            title.xpath,
            "//android.widget.TextView[@resource-id=\"com.demo.app:id/title\"]"
        );

        let btn1 = root.children.get(1).unwrap();
        assert_eq!(btn1.id, "0.1");
        assert!(btn1.clickable);
        assert!(btn1.long_clickable);
        assert!(btn1.xpath.contains("android.widget.Button"));

        let btn2 = root.children.get(2).unwrap();
        assert_eq!(btn2.id, "0.2");
        assert_ne!(btn1.xpath, btn2.xpath);
    }

    #[test]
    fn test_parse_uiautomator_xml_multiple_roots() {
        let xml = r#"<hierarchy rotation="0">
            <node index="0" class="android.widget.FrameLayout" package="com.app" bounds="[0,0][1080,2200]" />
            <node index="1" class="android.widget.FrameLayout" package="com.android.systemui" bounds="[0,2200][1080,2400]" />
        </hierarchy>"#;

        let (root, count) = parse_uiautomator_xml(xml).unwrap();
        assert_eq!(count, 3);
        assert_eq!(root.class_name, "hierarchy");
        assert_eq!(root.children.len(), 2);
        assert_eq!(root.bounds.bottom, 2400);
        assert_eq!(root.bounds.height, 2400);
    }

    #[test]
    fn test_parse_dumpsys_view_hierarchy() {
        let sample = "\
TASK com.example.app id=42
  ACTIVITY com.example.app/.MainActivity 9f8e7d6 pid=4321
    View Hierarchy:
      DecorView@a1b2c3d[MainActivity]
        android.widget.LinearLayout{4e5f6a7 V.E...... ........ 0,0-1080,2400}
          android.view.ViewStub{8b9c0d1 G.E...... ......I. 0,0-0,0 #10201b2 android:id/action_mode_bar_stub}
          android.widget.FrameLayout{2c3d4e5 V.E...... ........ 0,100-1080,2400 #1020002 android:id/content}
            android.widget.TextView{1a2b3c4 V.ED..C.. ..F..... 40,60-540,140 #7f0a0456 app:id/title_text}
    Looper (main, tid 2) {12345}
";
        let (pkg, act, root, count, _raw) =
            parse_dumpsys_view_hierarchy(sample, "top", 1080, 2400).unwrap();
        assert_eq!(pkg, "com.example.app");
        assert_eq!(act, "com.example.app.MainActivity");
        assert_eq!(count, 5);
        assert_eq!(root.short_class, "DecorView");
        assert_eq!(root.view_hash, "a1b2c3d");
        let ll = root.children.first().unwrap();
        assert_eq!(ll.short_class, "LinearLayout");
        let stub = ll.children.first().unwrap();
        assert_eq!(stub.visibility, "GONE");
        let content = ll.children.get(1).unwrap();
        assert_eq!(content.resource_id, "android:id/content");
        let tv = content.children.first().unwrap();
        assert_eq!(tv.short_class, "TextView");
        assert_eq!(tv.view_hash, "1a2b3c4");
        assert!(tv.clickable);
        assert!(tv.focused);
        // Absolute bounds accumulate parent's top (100 + 60 = 160)
        assert_eq!(tv.bounds.left, 40);
        assert_eq!(tv.bounds.top, 160);
        assert_eq!(tv.bounds.width, 500);
        assert_eq!(tv.bounds.height, 80);
    }

    #[test]
    fn test_parse_active_windows() {
        let sample = "\
  mResumedActivity: ActivityRecord{abc u0 com.android.settings/.Settings t1}
  ACTIVITY com.android.settings/.Settings 123 pid=9001
  ACTIVITY com.sec.android.app.launcher/.Launcher 456 pid=2200
  Window #3 Window{a1b2c3d u0 com.android.settings/com.android.settings.SubSettings}:
";
        let wins = parse_active_windows(sample);
        assert_eq!(wins.len(), 3);
        assert_eq!(wins[0].package_name, "com.android.settings");
        assert_eq!(wins[0].activity_name, "com.android.settings.Settings");
        assert!(wins[0].is_top);
        assert_eq!(wins[0].pid, "9001");
        assert_eq!(wins.get(1).unwrap().package_name, "com.sec.android.app.launcher");
        assert_eq!(wins.get(2).unwrap().package_name, "com.android.settings");
        assert_eq!(wins.get(2).unwrap().activity_name, "com.android.settings.SubSettings");
        assert_eq!(wins.get(2).unwrap().pid, "9001");
    }
}
