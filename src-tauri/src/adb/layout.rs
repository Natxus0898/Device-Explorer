use std::collections::HashMap;
use std::time::Instant;

use base64::Engine as _;

use crate::adb::mirror::parse_display_info;
use crate::adb::protocol::run_exec_bytes;
use crate::adb::shell::run_shell;
use crate::error::{AppError, AppResult};
use crate::models::{LayoutBounds, LayoutCaptureResponse, LayoutNode};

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
}
