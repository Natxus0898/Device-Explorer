use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;

use crate::adb::protocol::run_exec_bytes;
use crate::adb::shell::{run_shell, shell_escape};
use crate::error::{AppError, AppResult};
use crate::models::AppPreviewInfo;

const CHUNK_STRING_POOL: u16 = 0x0001;
const CHUNK_TABLE: u16 = 0x0002;
const CHUNK_XML: u16 = 0x0003;
const CHUNK_XML_RESOURCE_MAP: u16 = 0x0180;
const CHUNK_XML_START_ELEMENT: u16 = 0x0102;
const CHUNK_TABLE_PACKAGE: u16 = 0x0200;
const CHUNK_TABLE_TYPE: u16 = 0x0201;

const STRING_POOL_UTF8_FLAG: u32 = 0x0100;

const TYPE_REFERENCE: u8 = 0x01;
const TYPE_STRING: u8 = 0x03;
const TYPE_FLOAT: u8 = 0x04;
const TYPE_INT_COLOR_MIN: u8 = 0x1c;
const TYPE_INT_COLOR_MAX: u8 = 0x1f;

// Standard Android framework attribute resource IDs
const ATTR_LABEL: u32 = 0x0101_0001;
const ATTR_ICON: u32 = 0x0101_0002;
const ATTR_DRAWABLE: u32 = 0x0101_0199;
const ATTR_VERSION_NAME: u32 = 0x0101_021c;
const ATTR_VIEWPORT_WIDTH: u32 = 0x0101_0402;
const ATTR_VIEWPORT_HEIGHT: u32 = 0x0101_0403;
const ATTR_FILL_COLOR: u32 = 0x0101_0404;
const ATTR_PATH_DATA: u32 = 0x0101_0405;
const ATTR_STROKE_COLOR: u32 = 0x0101_0406;
const ATTR_STROKE_WIDTH: u32 = 0x0101_0407;
const ATTR_FILL_ALPHA: u32 = 0x0101_04cb;
const ATTR_ROUND_ICON: u32 = 0x0101_052c;

const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";

static PREVIEW_CACHE: OnceLock<Mutex<HashMap<(String, String), AppPreviewInfo>>> = OnceLock::new();

fn preview_cache() -> &'static Mutex<HashMap<(String, String), AppPreviewInfo>> {
    PREVIEW_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Run an `exec:<command>` stream over ADB TCP without PTY newline mangling.
pub async fn run_exec_binary(serial: &str, command: &str) -> AppResult<Vec<u8>> {
    run_exec_bytes(serial, command).await
}

/// Fast on-device APK metadata + icon extractor with in-memory `(serial, package)` cache.
pub async fn get_app_preview(
    serial: &str,
    package_name: &str,
    apk_path: &str,
) -> AppResult<AppPreviewInfo> {
    let pkg = package_name.trim();
    if pkg.is_empty() {
        return Err(AppError::Other("Package name cannot be empty".into()));
    }

    let cache_key = (serial.to_string(), pkg.to_string());
    if let Ok(guard) = preview_cache().lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return Ok(cached.clone());
        }
    }

    let mut base_apk = apk_path.trim().to_string();
    if base_apk.is_empty() {
        if let Ok(out) = run_shell(
            serial,
            &format!("pm path {} 2>/dev/null", shell_escape(pkg)),
            false,
        )
        .await
        {
            let mut first: Option<String> = None;
            for line in out.lines() {
                if let Some(p) = line.trim_end_matches('\r').trim().strip_prefix("package:") {
                    let p = p.trim();
                    if p.is_empty() {
                        continue;
                    }
                    if first.is_none() {
                        first = Some(p.to_string());
                    }
                    if p.ends_with("/base.apk") {
                        base_apk = p.to_string();
                        break;
                    }
                }
            }
            if base_apk.is_empty() {
                if let Some(p) = first {
                    base_apk = p;
                }
            }
        }
    }

    let escaped_pkg = shell_escape(pkg);
    let dumpsys_cmd = format!(
        "dumpsys package {} 2>/dev/null | grep -E 'versionName=|firstInstallTime=|lastUpdateTime=' | head -n 6",
        escaped_pkg
    );

    let manifest_fut = async {
        if base_apk.is_empty() {
            Ok(Vec::new())
        } else {
            let cmd = format!(
                "unzip -p {} AndroidManifest.xml 2>/dev/null",
                shell_escape(&base_apk)
            );
            run_exec_binary(serial, &cmd).await
        }
    };
    let dumpsys_fut = run_shell(serial, &dumpsys_cmd, false);

    let (manifest_res, dumpsys_res) = tokio::join!(manifest_fut, dumpsys_fut);

    let mut version_name: Option<String> = None;
    let mut first_install_time: Option<String> = None;
    let mut last_update_time: Option<String> = None;

    if let Ok(dumpsys_out) = dumpsys_res {
        parse_dumpsys_meta(
            &dumpsys_out,
            &mut version_name,
            &mut first_install_time,
            &mut last_update_time,
        );
    }

    let mut app_name: Option<String> = None;
    let mut icon_data_url: Option<String> = None;

    if let Ok(manifest_bytes) = manifest_res {
        if !manifest_bytes.is_empty() {
            let manifest = parse_manifest_axml(&manifest_bytes);

            if let Some(AttrVal::Str(v)) = &manifest.version_name {
                if !v.trim().is_empty() {
                    version_name = Some(v.trim().to_string());
                }
            }
            if let Some(AttrVal::Str(lbl)) = &manifest.label {
                if !lbl.trim().is_empty() {
                    app_name = Some(lbl.trim().to_string());
                }
            }

            let mut target_ids: HashSet<u32> = HashSet::new();
            if let Some(AttrVal::Ref(id)) = manifest.label {
                target_ids.insert(id);
            }
            if let Some(AttrVal::Ref(id)) = manifest.icon {
                target_ids.insert(id);
            }
            if let Some(AttrVal::Ref(id)) = manifest.round_icon {
                target_ids.insert(id);
            }
            if version_name.is_none() {
                if let Some(AttrVal::Ref(id)) = manifest.version_name {
                    target_ids.insert(id);
                }
            }

            let mut arsc_bytes: Vec<u8> = Vec::new();
            let mut resolved: HashMap<u32, Vec<ArscEntry>> = HashMap::new();

            if !target_ids.is_empty() && !base_apk.is_empty() {
                let arsc_cmd = format!(
                    "unzip -p {} resources.arsc 2>/dev/null",
                    shell_escape(&base_apk)
                );
                if let Ok(bytes) = run_exec_binary(serial, &arsc_cmd).await {
                    if !bytes.is_empty() {
                        resolved = resolve_arsc_with_aliases(&bytes, &target_ids);
                        arsc_bytes = bytes;
                    }
                }
            }

            if app_name.is_none() {
                if let Some(AttrVal::Ref(id)) = manifest.label {
                    if let Some(entries) = resolved.get(&id) {
                        app_name = pick_best_label(entries);
                    }
                }
            }

            if version_name.is_none() {
                if let Some(AttrVal::Ref(id)) = manifest.version_name {
                    if let Some(entries) = resolved.get(&id) {
                        version_name = pick_best_label(entries);
                    }
                }
            }

            let mut icon_candidates: Vec<IconCandidate> = Vec::new();
            if let Some(AttrVal::Str(p)) = &manifest.round_icon {
                push_icon_candidate(&mut icon_candidates, p, 0, true);
            }
            if let Some(AttrVal::Str(p)) = &manifest.icon {
                push_icon_candidate(&mut icon_candidates, p, 0, false);
            }
            if let Some(AttrVal::Ref(id)) = manifest.round_icon {
                if let Some(entries) = resolved.get(&id) {
                    for e in entries {
                        if let ArscValue::Str(p) = &e.value {
                            push_icon_candidate(&mut icon_candidates, p, e.density, true);
                        }
                    }
                }
            }
            if let Some(AttrVal::Ref(id)) = manifest.icon {
                if let Some(entries) = resolved.get(&id) {
                    for e in entries {
                        if let ArscValue::Str(p) = &e.value {
                            push_icon_candidate(&mut icon_candidates, p, e.density, false);
                        }
                    }
                }
            }

            if !icon_candidates.is_empty() && !base_apk.is_empty() {
                icon_data_url =
                    extract_best_icon(serial, &base_apk, &arsc_bytes, &mut icon_candidates).await;
            }
        }
    }

    let info = AppPreviewInfo {
        package_name: pkg.to_string(),
        app_name,
        icon_data_url,
        version_name,
        first_install_time,
        last_update_time,
    };

    if let Ok(mut guard) = preview_cache().lock() {
        guard.insert(cache_key, info.clone());
    }

    Ok(info)
}

/// Launch an app briefly via `monkey`, wait for its first frame, and capture a PNG screenshot.
pub async fn peek_app_screen(serial: &str, package_name: &str) -> AppResult<String> {
    let pkg = package_name.trim();
    if pkg.is_empty() {
        return Err(AppError::Other("Package name cannot be empty".into()));
    }

    let launch_cmd = format!(
        "monkey -p {} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1",
        shell_escape(pkg)
    );
    run_shell(serial, &launch_cmd, false).await?;
    tokio::time::sleep(Duration::from_millis(850)).await;

    let bytes = run_exec_binary(serial, "screencap -p").await?;
    if !bytes.starts_with(PNG_MAGIC) {
        return Err(AppError::Adb(
            "screencap did not return a valid PNG image".into(),
        ));
    }

    Ok(format!("data:image/png;base64,{}", BASE64.encode(&bytes)))
}

fn parse_dumpsys_meta(
    output: &str,
    version_name: &mut Option<String>,
    first_install_time: &mut Option<String>,
    last_update_time: &mut Option<String>,
) {
    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r').trim();
        if version_name.is_none() {
            if let Some(val) = line.strip_prefix("versionName=") {
                let v = val.trim();
                if !v.is_empty() && v != "null" {
                    *version_name = Some(v.to_string());
                }
            }
        }
        if first_install_time.is_none() {
            if let Some(val) = line.strip_prefix("firstInstallTime=") {
                let v = val.trim();
                if !v.is_empty() && v != "null" {
                    *first_install_time = Some(v.to_string());
                }
            }
        }
        if last_update_time.is_none() {
            if let Some(val) = line.strip_prefix("lastUpdateTime=") {
                let v = val.trim();
                if !v.is_empty() && v != "null" {
                    *last_update_time = Some(v.to_string());
                }
            }
        }
    }
}

#[inline]
fn read_u16_le(data: &[u8], off: usize) -> Option<u16> {
    let arr: [u8; 2] = data.get(off..off + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(arr))
}

#[inline]
fn read_u32_le(data: &[u8], off: usize) -> Option<u32> {
    let arr: [u8; 4] = data.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(arr))
}

#[inline]
fn read_i32_le(data: &[u8], off: usize) -> Option<i32> {
    read_u32_le(data, off).map(|v| v as i32)
}

pub(crate) fn parse_string_pool(data: &[u8], chunk_start: usize, chunk_size: usize) -> Vec<String> {
    let chunk_end = chunk_start.saturating_add(chunk_size).min(data.len());
    if chunk_end < chunk_start + 28 {
        return Vec::new();
    }

    let header_size = match read_u16_le(data, chunk_start + 2) {
        Some(v) => v as usize,
        None => return Vec::new(),
    };
    let string_count = match read_u32_le(data, chunk_start + 8) {
        Some(v) => v as usize,
        None => return Vec::new(),
    };
    let flags = read_u32_le(data, chunk_start + 16).unwrap_or(0);
    let strings_start = match read_u32_le(data, chunk_start + 20) {
        Some(v) => chunk_start.saturating_add(v as usize),
        None => return Vec::new(),
    };
    let is_utf8 = (flags & STRING_POOL_UTF8_FLAG) != 0;

    let offsets_base = chunk_start.saturating_add(header_size);
    let max_offsets = chunk_end.saturating_sub(offsets_base) / 4;
    let count = string_count.min(max_offsets);

    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let rel = match read_u32_le(data, offsets_base + i * 4) {
            Some(v) => v as usize,
            None => {
                out.push(String::new());
                continue;
            }
        };
        let pos = strings_start.saturating_add(rel);
        let decoded = if is_utf8 {
            decode_utf8_pool_string(data, pos, chunk_end)
        } else {
            decode_utf16_pool_string(data, pos, chunk_end)
        };
        out.push(decoded.unwrap_or_default());
    }
    out
}

fn decode_utf8_pool_string(data: &[u8], mut pos: usize, limit: usize) -> Option<String> {
    let b0 = *data.get(pos)?;
    pos += 1;
    if (b0 & 0x80) != 0 {
        let _b1 = *data.get(pos)?;
        pos += 1;
    }
    let lb0 = *data.get(pos)?;
    pos += 1;
    let byte_len = if (lb0 & 0x80) != 0 {
        let lb1 = *data.get(pos)?;
        pos += 1;
        (((lb0 & 0x7f) as usize) << 8) | (lb1 as usize)
    } else {
        lb0 as usize
    };
    let end = pos.checked_add(byte_len)?.min(limit);
    let slice = data.get(pos..end)?;
    Some(String::from_utf8_lossy(slice).into_owned())
}

fn decode_utf16_pool_string(data: &[u8], mut pos: usize, limit: usize) -> Option<String> {
    let first = read_u16_le(data, pos)?;
    pos += 2;
    let char_len = if (first & 0x8000) != 0 {
        let second = read_u16_le(data, pos)?;
        pos += 2;
        (((first & 0x7fff) as usize) << 16) | (second as usize)
    } else {
        first as usize
    };
    let byte_len = char_len.checked_mul(2)?;
    let end = pos.checked_add(byte_len)?.min(limit);
    let actual_chars = (end.saturating_sub(pos)) / 2;
    let mut units = Vec::with_capacity(actual_chars);
    for i in 0..actual_chars {
        if let Some(u) = read_u16_le(data, pos + i * 2) {
            units.push(u);
        }
    }
    Some(String::from_utf16_lossy(&units))
}

#[derive(Debug, Clone)]
enum AttrVal {
    Str(String),
    Ref(u32),
    Float(f32),
    Color(u32),
}

#[derive(Debug, Default)]
struct ParsedManifest {
    version_name: Option<AttrVal>,
    label: Option<AttrVal>,
    icon: Option<AttrVal>,
    round_icon: Option<AttrVal>,
}

#[derive(Debug, Clone)]
struct XmlElement {
    name: String,
    attrs: Vec<XmlAttr>,
}

#[derive(Debug, Clone)]
struct XmlAttr {
    res_id: u32,
    name: String,
    value: AttrVal,
}

fn parse_axml_elements(data: &[u8]) -> Vec<XmlElement> {
    if data.len() < 8 {
        return Vec::new();
    }
    if read_u16_le(data, 0) != Some(CHUNK_XML) {
        return Vec::new();
    }
    let root_header = read_u16_le(data, 2).unwrap_or(8) as usize;
    let root_size = read_u32_le(data, 4)
        .map(|s| (s as usize).min(data.len()))
        .unwrap_or(data.len());

    let mut strings: Vec<String> = Vec::new();
    let mut res_ids: Vec<u32> = Vec::new();
    let mut elements: Vec<XmlElement> = Vec::new();

    let mut offset = root_header;
    while offset + 8 <= root_size {
        let ctype = match read_u16_le(data, offset) {
            Some(v) => v,
            None => break,
        };
        let cheader = match read_u16_le(data, offset + 2) {
            Some(v) => v as usize,
            None => break,
        };
        let csize = match read_u32_le(data, offset + 4) {
            Some(v) if v >= 8 => v as usize,
            _ => break,
        };
        let cend = offset.saturating_add(csize).min(root_size);

        match ctype {
            CHUNK_STRING_POOL => {
                strings = parse_string_pool(data, offset, csize);
            }
            CHUNK_XML_RESOURCE_MAP => {
                let body = offset.saturating_add(cheader);
                let count = cend.saturating_sub(body) / 4;
                res_ids.clear();
                res_ids.reserve(count);
                for i in 0..count {
                    if let Some(id) = read_u32_le(data, body + i * 4) {
                        res_ids.push(id);
                    }
                }
            }
            CHUNK_XML_START_ELEMENT => {
                let body = offset.saturating_add(cheader);
                if body + 20 <= cend {
                    let name_idx = read_u32_le(data, body + 4).unwrap_or(u32::MAX) as usize;
                    let attr_start = read_u16_le(data, body + 8).unwrap_or(20) as usize;
                    let attr_size = read_u16_le(data, body + 10).unwrap_or(20) as usize;
                    let attr_count = read_u16_le(data, body + 12).unwrap_or(0) as usize;

                    let elem_name = strings.get(name_idx).cloned().unwrap_or_default();
                    let mut attrs = Vec::with_capacity(attr_count);

                    if attr_size >= 20 {
                        let first_attr = body.saturating_add(attr_start);
                        for i in 0..attr_count {
                            let aoff = first_attr.saturating_add(i.saturating_mul(attr_size));
                            if aoff + 20 > cend {
                                break;
                            }
                            let aname_idx =
                                read_u32_le(data, aoff + 4).unwrap_or(u32::MAX) as usize;
                            let raw_val_idx = read_i32_le(data, aoff + 8).unwrap_or(-1);
                            let vtype = data[aoff + 15];
                            let vdata = read_u32_le(data, aoff + 16).unwrap_or(0);

                            let attr_res_id = res_ids.get(aname_idx).copied().unwrap_or(0);
                            let attr_name = strings.get(aname_idx).cloned().unwrap_or_default();

                            let val = match vtype {
                                TYPE_STRING => {
                                    let s = strings
                                        .get(vdata as usize)
                                        .or_else(|| {
                                            if raw_val_idx >= 0 {
                                                strings.get(raw_val_idx as usize)
                                            } else {
                                                None
                                            }
                                        })
                                        .cloned()
                                        .unwrap_or_default();
                                    Some(AttrVal::Str(s))
                                }
                                TYPE_REFERENCE if vdata != 0 => Some(AttrVal::Ref(vdata)),
                                TYPE_FLOAT => Some(AttrVal::Float(f32::from_bits(vdata))),
                                TYPE_INT_COLOR_MIN..=TYPE_INT_COLOR_MAX => {
                                    Some(AttrVal::Color(vdata))
                                }
                                _ if raw_val_idx >= 0 => strings
                                    .get(raw_val_idx as usize)
                                    .cloned()
                                    .map(AttrVal::Str),
                                _ => None,
                            };

                            if let Some(value) = val {
                                attrs.push(XmlAttr {
                                    res_id: attr_res_id,
                                    name: attr_name,
                                    value,
                                });
                            }
                        }
                    }

                    elements.push(XmlElement {
                        name: elem_name,
                        attrs,
                    });
                }
            }
            _ => {}
        }

        offset = cend;
    }

    elements
}

fn parse_manifest_axml(data: &[u8]) -> ParsedManifest {
    let mut parsed = ParsedManifest::default();
    for elem in parse_axml_elements(data) {
        if elem.name == "manifest" {
            for attr in elem.attrs {
                if attr.res_id == ATTR_VERSION_NAME || attr.name == "versionName" {
                    parsed.version_name = Some(attr.value);
                }
            }
        } else if elem.name == "application" {
            for attr in elem.attrs {
                if attr.res_id == ATTR_LABEL || attr.name == "label" {
                    parsed.label = Some(attr.value);
                } else if attr.res_id == ATTR_ICON || attr.name == "icon" {
                    parsed.icon = Some(attr.value);
                } else if attr.res_id == ATTR_ROUND_ICON || attr.name == "roundIcon" {
                    parsed.round_icon = Some(attr.value);
                }
            }
        }
    }
    parsed
}

#[derive(Debug, Clone)]
enum ArscValue {
    Str(String),
    Ref(u32),
    Color(u32),
}

#[derive(Debug, Clone)]
struct ArscEntry {
    language: [u8; 2],
    density: u16,
    value: ArscValue,
}

fn resolve_arsc_with_aliases(
    data: &[u8],
    initial_ids: &HashSet<u32>,
) -> HashMap<u32, Vec<ArscEntry>> {
    let mut map = parse_arsc_for_ids(data, initial_ids);

    for _ in 0..2 {
        let mut alias_ids: HashSet<u32> = HashSet::new();
        for entries in map.values() {
            for e in entries {
                if let ArscValue::Ref(target) = e.value {
                    if target != 0 && !map.contains_key(&target) {
                        alias_ids.insert(target);
                    }
                }
            }
        }
        if alias_ids.is_empty() {
            break;
        }
        let extra = parse_arsc_for_ids(data, &alias_ids);
        if extra.is_empty() {
            break;
        }
        for (k, v) in extra {
            map.entry(k).or_default().extend(v);
        }
    }

    let snapshot = map.clone();
    for &id in initial_ids {
        let mut expanded: Vec<ArscEntry> = Vec::new();
        if let Some(entries) = snapshot.get(&id) {
            for e in entries {
                match e.value {
                    ArscValue::Ref(target) => {
                        if let Some(sub) = snapshot.get(&target) {
                            for se in sub {
                                match se.value {
                                    ArscValue::Ref(target2) => {
                                        if let Some(sub2) = snapshot.get(&target2) {
                                            expanded.extend(sub2.iter().cloned());
                                        }
                                    }
                                    _ => expanded.push(se.clone()),
                                }
                            }
                        }
                    }
                    _ => expanded.push(e.clone()),
                }
            }
        }
        if !expanded.is_empty() {
            map.insert(id, expanded);
        }
    }

    map
}

fn parse_arsc_for_ids(data: &[u8], target_ids: &HashSet<u32>) -> HashMap<u32, Vec<ArscEntry>> {
    let mut results: HashMap<u32, Vec<ArscEntry>> = HashMap::new();
    if data.len() < 12 || target_ids.is_empty() {
        return results;
    }
    if read_u16_le(data, 0) != Some(CHUNK_TABLE) {
        return results;
    }
    let root_header = read_u16_le(data, 2).unwrap_or(12) as usize;
    let root_size = read_u32_le(data, 4)
        .map(|s| (s as usize).min(data.len()))
        .unwrap_or(data.len());

    let mut global_strings: Vec<String> = Vec::new();
    let mut offset = root_header;

    while offset + 8 <= root_size {
        let ctype = match read_u16_le(data, offset) {
            Some(v) => v,
            None => break,
        };
        let cheader = match read_u16_le(data, offset + 2) {
            Some(v) => v as usize,
            None => break,
        };
        let csize = match read_u32_le(data, offset + 4) {
            Some(v) if v >= 8 => v as usize,
            _ => break,
        };
        let cend = offset.saturating_add(csize).min(root_size);

        match ctype {
            CHUNK_STRING_POOL => {
                global_strings = parse_string_pool(data, offset, csize);
            }
            CHUNK_TABLE_PACKAGE => {
                if offset + 12 <= cend {
                    let pkg_id = read_u32_le(data, offset + 8).unwrap_or(0) & 0xFF;
                    let has_pkg_target = target_ids.iter().any(|id| ((id >> 24) & 0xFF) == pkg_id);
                    if has_pkg_target {
                        parse_arsc_package(
                            data,
                            offset.saturating_add(cheader),
                            cend,
                            pkg_id,
                            &global_strings,
                            target_ids,
                            &mut results,
                        );
                    }
                }
            }
            _ => {}
        }

        offset = cend;
    }

    results
}

fn parse_arsc_package(
    data: &[u8],
    mut offset: usize,
    pkg_end: usize,
    pkg_id: u32,
    global_strings: &[String],
    target_ids: &HashSet<u32>,
    results: &mut HashMap<u32, Vec<ArscEntry>>,
) {
    while offset + 8 <= pkg_end {
        let ctype = match read_u16_le(data, offset) {
            Some(v) => v,
            None => break,
        };
        let cheader = match read_u16_le(data, offset + 2) {
            Some(v) => v as usize,
            None => break,
        };
        let csize = match read_u32_le(data, offset + 4) {
            Some(v) if v >= 8 => v as usize,
            _ => break,
        };
        let cend = offset.saturating_add(csize).min(pkg_end);

        if ctype == CHUNK_TABLE_TYPE && offset + 20 <= cend {
            let type_id = data[offset + 8] as u32;
            let flags = data[offset + 9];
            let has_type_target = target_ids
                .iter()
                .any(|id| ((id >> 24) & 0xFF) == pkg_id && ((id >> 16) & 0xFF) == type_id);

            if has_type_target {
                let entry_count = read_u32_le(data, offset + 12).unwrap_or(0) as usize;
                let entries_start_rel = read_u32_le(data, offset + 16).unwrap_or(0) as usize;
                let entries_base = offset.saturating_add(entries_start_rel);

                let config_pos = offset + 20;
                let config_size = read_u32_le(data, config_pos).unwrap_or(0) as usize;
                let language = if config_size >= 10 && config_pos + 10 <= cend {
                    [data[config_pos + 8], data[config_pos + 9]]
                } else {
                    [0, 0]
                };
                let density = if config_size >= 16 && config_pos + 16 <= cend {
                    read_u16_le(data, config_pos + 14).unwrap_or(0)
                } else {
                    0
                };

                let table_pos = offset.saturating_add(cheader);
                let is_sparse = (flags & 0x01) != 0;
                let is_offset16 = (flags & 0x02) != 0;

                if is_sparse {
                    for i in 0..entry_count {
                        let pair_pos = table_pos.saturating_add(i * 4);
                        if pair_pos + 4 > cend {
                            break;
                        }
                        let entry_id = read_u16_le(data, pair_pos).unwrap_or(0) as u32;
                        let off_div4 = read_u16_le(data, pair_pos + 2).unwrap_or(0xFFFF);
                        if off_div4 == 0xFFFF {
                            continue;
                        }
                        let res_id = (pkg_id << 24) | (type_id << 16) | entry_id;
                        if !target_ids.contains(&res_id) {
                            continue;
                        }
                        let epos = entries_base.saturating_add((off_div4 as usize) * 4);
                        if let Some(val) = read_arsc_entry_value(data, epos, cend, global_strings) {
                            results.entry(res_id).or_default().push(ArscEntry {
                                language,
                                density,
                                value: val,
                            });
                        }
                    }
                } else if is_offset16 {
                    for i in 0..entry_count {
                        let res_id = (pkg_id << 24) | (type_id << 16) | (i as u32);
                        if !target_ids.contains(&res_id) {
                            continue;
                        }
                        let off_pos = table_pos.saturating_add(i * 2);
                        let Some(off_div4) = read_u16_le(data, off_pos) else {
                            break;
                        };
                        if off_div4 == 0xFFFF {
                            continue;
                        }
                        let epos = entries_base.saturating_add((off_div4 as usize) * 4);
                        if let Some(val) = read_arsc_entry_value(data, epos, cend, global_strings) {
                            results.entry(res_id).or_default().push(ArscEntry {
                                language,
                                density,
                                value: val,
                            });
                        }
                    }
                } else {
                    for i in 0..entry_count {
                        let res_id = (pkg_id << 24) | (type_id << 16) | (i as u32);
                        if !target_ids.contains(&res_id) {
                            continue;
                        }
                        let off_pos = table_pos.saturating_add(i * 4);
                        let Some(rel_off) = read_u32_le(data, off_pos) else {
                            break;
                        };
                        if rel_off == 0xFFFF_FFFF {
                            continue;
                        }
                        let epos = entries_base.saturating_add(rel_off as usize);
                        if let Some(val) = read_arsc_entry_value(data, epos, cend, global_strings) {
                            results.entry(res_id).or_default().push(ArscEntry {
                                language,
                                density,
                                value: val,
                            });
                        }
                    }
                }
            }
        }

        offset = cend;
    }
}

fn read_arsc_entry_value(
    data: &[u8],
    entry_pos: usize,
    chunk_end: usize,
    global_strings: &[String],
) -> Option<ArscValue> {
    if entry_pos + 8 > chunk_end {
        return None;
    }
    let size_or_key = read_u16_le(data, entry_pos)?;
    let flags = read_u16_le(data, entry_pos + 2)?;

    let (vtype, vdata) = if (flags & 0x0008) != 0 {
        let dtype = (flags >> 8) as u8;
        let dval = read_u32_le(data, entry_pos + 4)?;
        (dtype, dval)
    } else {
        if (flags & 0x0001) != 0 {
            return None;
        }
        let val_pos = entry_pos.saturating_add(size_or_key as usize);
        if val_pos + 8 > chunk_end {
            return None;
        }
        let dtype = data[val_pos + 3];
        let dval = read_u32_le(data, val_pos + 4)?;
        (dtype, dval)
    };

    match vtype {
        TYPE_STRING => global_strings
            .get(vdata as usize)
            .cloned()
            .map(ArscValue::Str),
        TYPE_REFERENCE if vdata != 0 => Some(ArscValue::Ref(vdata)),
        TYPE_INT_COLOR_MIN..=TYPE_INT_COLOR_MAX => Some(ArscValue::Color(vdata)),
        _ => None,
    }
}

fn pick_best_label(entries: &[ArscEntry]) -> Option<String> {
    let mut best: Option<(i32, &str)> = None;
    for e in entries {
        let ArscValue::Str(s) = &e.value else {
            continue;
        };
        let trimmed = s.trim();
        if trimmed.is_empty() {
            continue;
        }
        let score = if e.language == [0, 0] {
            300
        } else if e.language == *b"en" {
            200
        } else {
            100
        };
        if best.map(|(bs, _)| score > bs).unwrap_or(true) {
            best = Some((score, trimmed));
        }
    }
    best.map(|(_, s)| s.to_string())
}

#[derive(Debug, Clone)]
struct IconCandidate {
    path: String,
    is_raster: bool,
    score: i32,
}

fn push_icon_candidate(out: &mut Vec<IconCandidate>, path: &str, density: u16, is_round: bool) {
    let p = path.trim();
    if p.is_empty() {
        return;
    }
    let lower = p.to_ascii_lowercase();
    let is_raster = lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg");
    let is_xml = lower.ends_with(".xml");
    if !is_raster && !is_xml {
        return;
    }

    let mut score: i32 = if is_raster { 1000 } else { 100 };
    if is_raster {
        if lower.contains("xxxhdpi") || density == 640 {
            score += 500;
        } else if lower.contains("xxhdpi") || density == 480 {
            score += 400;
        } else if lower.contains("xhdpi") || density == 320 {
            score += 300;
        } else if lower.contains("hdpi") || density == 240 {
            score += 200;
        } else if lower.contains("mdpi") || density == 160 {
            score += 100;
        } else {
            score += 50;
        }
        if lower.ends_with(".png") || lower.ends_with(".webp") {
            score += 10;
        }
    }
    if lower.contains("monochrome") {
        score -= 300;
    }
    if lower.contains("background") {
        score -= 200;
    }
    if is_round {
        score += 5;
    }

    if let Some(existing) = out.iter_mut().find(|c| c.path == p) {
        if score > existing.score {
            existing.score = score;
        }
    } else {
        out.push(IconCandidate {
            path: p.to_string(),
            is_raster,
            score,
        });
    }
}

async fn extract_zip_entry_with_split_fallback(
    serial: &str,
    base_apk: &str,
    entry_path: &str,
) -> Vec<u8> {
    let cmd = format!(
        "unzip -p {} {} 2>/dev/null",
        shell_escape(base_apk),
        shell_escape(entry_path)
    );
    if let Ok(bytes) = run_exec_binary(serial, &cmd).await {
        if !bytes.is_empty() {
            return bytes;
        }
    }

    if let Some((parent_dir, _)) = base_apk.rsplit_once('/') {
        if !parent_dir.is_empty() {
            let split_cmd = format!(
                "for f in {}/split_config.*dpi*.apk; do [ -f \"$f\" ] || continue; unzip -l \"$f\" {} >/dev/null 2>&1 && exec unzip -p \"$f\" {} 2>/dev/null; done",
                shell_escape(parent_dir),
                shell_escape(entry_path),
                shell_escape(entry_path)
            );
            if let Ok(bytes) = run_exec_binary(serial, &split_cmd).await {
                if !bytes.is_empty() {
                    return bytes;
                }
            }
        }
    }

    Vec::new()
}

fn encode_raster_data_url(bytes: &[u8]) -> Option<String> {
    if bytes.starts_with(PNG_MAGIC) {
        return Some(format!("data:image/png;base64,{}", BASE64.encode(bytes)));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(format!("data:image/webp;base64,{}", BASE64.encode(bytes)));
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(format!("data:image/jpeg;base64,{}", BASE64.encode(bytes)));
    }
    None
}

async fn extract_best_icon(
    serial: &str,
    base_apk: &str,
    arsc_bytes: &[u8],
    candidates: &mut [IconCandidate],
) -> Option<String> {
    candidates.sort_by(|a, b| b.score.cmp(&a.score));

    for cand in candidates.iter().filter(|c| c.is_raster).take(3) {
        let bytes = extract_zip_entry_with_split_fallback(serial, base_apk, &cand.path).await;
        if let Some(url) = encode_raster_data_url(&bytes) {
            return Some(url);
        }
    }

    for cand in candidates.iter().filter(|c| !c.is_raster).take(2) {
        let xml_bytes = extract_zip_entry_with_split_fallback(serial, base_apk, &cand.path).await;
        if xml_bytes.is_empty() {
            continue;
        }
        if let Some(url) =
            render_xml_icon_to_data_url(serial, base_apk, arsc_bytes, &xml_bytes).await
        {
            return Some(url);
        }
    }

    None
}

#[derive(Debug, Clone)]
pub(crate) struct VectorPath {
    pub path_data: String,
    pub fill_color: Option<String>,
    pub stroke_color: Option<String>,
    pub stroke_width: Option<f32>,
    pub fill_alpha: Option<f32>,
}

#[derive(Debug, Clone)]
pub(crate) struct VectorDrawable {
    pub viewport_width: f32,
    pub viewport_height: f32,
    pub background_color: Option<String>,
    pub paths: Vec<VectorPath>,
}

pub(crate) fn argb_to_css(argb: u32) -> String {
    let a = (argb >> 24) & 0xFF;
    let r = (argb >> 16) & 0xFF;
    let g = (argb >> 8) & 0xFF;
    let b = argb & 0xFF;
    if a == 0xFF {
        format!("#{:02x}{:02x}{:02x}", r, g, b)
    } else {
        let alpha = (a as f32) / 255.0;
        format!("rgba({},{},{},{:.3})", r, g, b, alpha)
    }
}

fn escape_xml_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(crate) fn render_vector_to_svg(vec_drawable: &VectorDrawable) -> Option<String> {
    if vec_drawable.paths.is_empty() && vec_drawable.background_color.is_none() {
        return None;
    }
    let vw = if vec_drawable.viewport_width > 0.0 {
        vec_drawable.viewport_width
    } else {
        108.0
    };
    let vh = if vec_drawable.viewport_height > 0.0 {
        vec_drawable.viewport_height
    } else {
        108.0
    };

    let mut svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {} {}\">",
        vw, vh
    );

    if let Some(bg) = &vec_drawable.background_color {
        svg.push_str(&format!(
            "<rect width=\"100%\" height=\"100%\" fill=\"{}\"/>",
            escape_xml_attr(bg)
        ));
    }

    for p in &vec_drawable.paths {
        if p.path_data.trim().is_empty() {
            continue;
        }
        svg.push_str(&format!("<path d=\"{}\"", escape_xml_attr(&p.path_data)));
        if let Some(fill) = &p.fill_color {
            svg.push_str(&format!(" fill=\"{}\"", escape_xml_attr(fill)));
        } else {
            svg.push_str(" fill=\"none\"");
        }
        if let Some(alpha) = p.fill_alpha {
            if (alpha - 1.0).abs() > 0.001 {
                svg.push_str(&format!(" fill-opacity=\"{:.3}\"", alpha.clamp(0.0, 1.0)));
            }
        }
        if let Some(stroke) = &p.stroke_color {
            svg.push_str(&format!(" stroke=\"{}\"", escape_xml_attr(stroke)));
            if let Some(sw) = p.stroke_width {
                svg.push_str(&format!(" stroke-width=\"{}\"", sw));
            }
        }
        svg.push_str("/>");
    }

    svg.push_str("</svg>");
    Some(svg)
}

async fn render_xml_icon_to_data_url(
    serial: &str,
    base_apk: &str,
    arsc_bytes: &[u8],
    xml_bytes: &[u8],
) -> Option<String> {
    let elements = parse_axml_elements(xml_bytes);
    let root_name = elements.first().map(|e| e.name.as_str()).unwrap_or("");

    if root_name == "vector" {
        let drawable = build_vector_drawable(&elements, None, arsc_bytes);
        let svg = render_vector_to_svg(&drawable)?;
        return Some(format!(
            "data:image/svg+xml;base64,{}",
            BASE64.encode(svg.as_bytes())
        ));
    }

    if root_name == "adaptive-icon" {
        let mut bg_val: Option<AttrVal> = None;
        let mut fg_val: Option<AttrVal> = None;
        for elem in &elements {
            if elem.name == "background" {
                for a in &elem.attrs {
                    if a.res_id == ATTR_DRAWABLE || a.name == "drawable" {
                        bg_val = Some(a.value.clone());
                    }
                }
            } else if elem.name == "foreground" {
                for a in &elem.attrs {
                    if a.res_id == ATTR_DRAWABLE || a.name == "drawable" {
                        fg_val = Some(a.value.clone());
                    }
                }
            }
        }

        let mut lookup_ids: HashSet<u32> = HashSet::new();
        if let Some(AttrVal::Ref(id)) = bg_val {
            lookup_ids.insert(id);
        }
        if let Some(AttrVal::Ref(id)) = fg_val {
            lookup_ids.insert(id);
        }
        let resolved = if !lookup_ids.is_empty() && !arsc_bytes.is_empty() {
            resolve_arsc_with_aliases(arsc_bytes, &lookup_ids)
        } else {
            HashMap::new()
        };

        let mut bg_color: Option<String> = None;
        match &bg_val {
            Some(AttrVal::Color(c)) => bg_color = Some(argb_to_css(*c)),
            Some(AttrVal::Ref(id)) => {
                if let Some(entries) = resolved.get(id) {
                    for e in entries {
                        if let ArscValue::Color(c) = e.value {
                            bg_color = Some(argb_to_css(c));
                            break;
                        }
                    }
                }
            }
            _ => {}
        }

        let mut fg_candidates: Vec<IconCandidate> = Vec::new();
        match &fg_val {
            Some(AttrVal::Str(p)) => push_icon_candidate(&mut fg_candidates, p, 0, false),
            Some(AttrVal::Ref(id)) => {
                if let Some(entries) = resolved.get(id) {
                    for e in entries {
                        if let ArscValue::Str(p) = &e.value {
                            push_icon_candidate(&mut fg_candidates, p, e.density, false);
                        }
                    }
                }
            }
            _ => {}
        }
        fg_candidates.sort_by(|a, b| b.score.cmp(&a.score));

        for cand in fg_candidates.iter().filter(|c| c.is_raster).take(2) {
            let bytes = extract_zip_entry_with_split_fallback(serial, base_apk, &cand.path).await;
            if let Some(url) = encode_raster_data_url(&bytes) {
                return Some(url);
            }
        }

        for cand in fg_candidates.iter().filter(|c| !c.is_raster).take(2) {
            let fg_xml = extract_zip_entry_with_split_fallback(serial, base_apk, &cand.path).await;
            if fg_xml.is_empty() {
                continue;
            }
            let fg_elems = parse_axml_elements(&fg_xml);
            if fg_elems.first().map(|e| e.name.as_str()) == Some("vector") {
                let drawable = build_vector_drawable(&fg_elems, bg_color.clone(), arsc_bytes);
                if let Some(svg) = render_vector_to_svg(&drawable) {
                    return Some(format!(
                        "data:image/svg+xml;base64,{}",
                        BASE64.encode(svg.as_bytes())
                    ));
                }
            }
        }
    }

    None
}

fn build_vector_drawable(
    elements: &[XmlElement],
    background_color: Option<String>,
    arsc_bytes: &[u8],
) -> VectorDrawable {
    let mut vw = 108.0_f32;
    let mut vh = 108.0_f32;

    let mut color_refs: HashSet<u32> = HashSet::new();
    for elem in elements {
        if elem.name == "path" {
            for a in &elem.attrs {
                if a.res_id == ATTR_FILL_COLOR
                    || a.name == "fillColor"
                    || a.res_id == ATTR_STROKE_COLOR
                    || a.name == "strokeColor"
                {
                    if let AttrVal::Ref(id) = a.value {
                        color_refs.insert(id);
                    }
                }
            }
        }
    }
    let resolved_colors = if !color_refs.is_empty() && !arsc_bytes.is_empty() {
        resolve_arsc_with_aliases(arsc_bytes, &color_refs)
    } else {
        HashMap::new()
    };

    let mut paths: Vec<VectorPath> = Vec::new();

    for elem in elements {
        if elem.name == "vector" {
            for a in &elem.attrs {
                if a.res_id == ATTR_VIEWPORT_WIDTH || a.name == "viewportWidth" {
                    if let AttrVal::Float(f) = a.value {
                        if f > 0.0 {
                            vw = f;
                        }
                    }
                } else if a.res_id == ATTR_VIEWPORT_HEIGHT || a.name == "viewportHeight" {
                    if let AttrVal::Float(f) = a.value {
                        if f > 0.0 {
                            vh = f;
                        }
                    }
                }
            }
        } else if elem.name == "path" {
            let mut path_data = String::new();
            let mut fill_color: Option<String> = None;
            let mut stroke_color: Option<String> = None;
            let mut stroke_width: Option<f32> = None;
            let mut fill_alpha: Option<f32> = None;

            for a in &elem.attrs {
                if a.res_id == ATTR_PATH_DATA || a.name == "pathData" {
                    if let AttrVal::Str(s) = &a.value {
                        path_data = s.clone();
                    }
                } else if a.res_id == ATTR_FILL_COLOR || a.name == "fillColor" {
                    fill_color = resolve_color_attr(&a.value, &resolved_colors);
                } else if a.res_id == ATTR_STROKE_COLOR || a.name == "strokeColor" {
                    stroke_color = resolve_color_attr(&a.value, &resolved_colors);
                } else if a.res_id == ATTR_STROKE_WIDTH || a.name == "strokeWidth" {
                    if let AttrVal::Float(f) = a.value {
                        stroke_width = Some(f);
                    }
                } else if a.res_id == ATTR_FILL_ALPHA || a.name == "fillAlpha" {
                    if let AttrVal::Float(f) = a.value {
                        fill_alpha = Some(f);
                    }
                }
            }

            if !path_data.is_empty() {
                paths.push(VectorPath {
                    path_data,
                    fill_color,
                    stroke_color,
                    stroke_width,
                    fill_alpha,
                });
            }
        }
    }

    VectorDrawable {
        viewport_width: vw,
        viewport_height: vh,
        background_color,
        paths,
    }
}

fn resolve_color_attr(
    val: &AttrVal,
    resolved: &HashMap<u32, Vec<ArscEntry>>,
) -> Option<String> {
    match val {
        AttrVal::Color(c) => Some(argb_to_css(*c)),
        AttrVal::Str(s) if s.starts_with('#') => Some(s.clone()),
        AttrVal::Ref(id) => resolved.get(id).and_then(|entries| {
            entries.iter().find_map(|e| match e.value {
                ArscValue::Color(c) => Some(argb_to_css(c)),
                _ => None,
            })
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_utf8_string_pool(items: &[&str]) -> Vec<u8> {
        let mut string_data = Vec::new();
        let mut offsets = Vec::new();
        for s in items {
            offsets.push(string_data.len() as u32);
            let utf16_len = s.encode_utf16().count();
            if utf16_len >= 0x80 {
                string_data.push(((utf16_len >> 8) as u8) | 0x80);
                string_data.push((utf16_len & 0xFF) as u8);
            } else {
                string_data.push(utf16_len as u8);
            }
            let bytes = s.as_bytes();
            if bytes.len() >= 0x80 {
                string_data.push(((bytes.len() >> 8) as u8) | 0x80);
                string_data.push((bytes.len() & 0xFF) as u8);
            } else {
                string_data.push(bytes.len() as u8);
            }
            string_data.extend_from_slice(bytes);
            string_data.push(0);
        }

        let header_size: u16 = 28;
        let strings_start: u32 = (header_size as u32) + (offsets.len() as u32) * 4;
        let chunk_size: u32 = strings_start + (string_data.len() as u32);

        let mut buf = Vec::with_capacity(chunk_size as usize);
        buf.extend_from_slice(&CHUNK_STRING_POOL.to_le_bytes());
        buf.extend_from_slice(&header_size.to_le_bytes());
        buf.extend_from_slice(&chunk_size.to_le_bytes());
        buf.extend_from_slice(&(items.len() as u32).to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&STRING_POOL_UTF8_FLAG.to_le_bytes());
        buf.extend_from_slice(&strings_start.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        for off in offsets {
            buf.extend_from_slice(&off.to_le_bytes());
        }
        buf.extend_from_slice(&string_data);
        buf
    }

    fn build_utf16_string_pool(items: &[&str]) -> Vec<u8> {
        let mut string_data = Vec::new();
        let mut offsets = Vec::new();
        for s in items {
            offsets.push(string_data.len() as u32);
            let units: Vec<u16> = s.encode_utf16().collect();
            let len = units.len();
            if len >= 0x8000 {
                string_data.extend_from_slice(&((((len >> 16) as u16) | 0x8000)).to_le_bytes());
                string_data.extend_from_slice(&((len & 0xFFFF) as u16).to_le_bytes());
            } else {
                string_data.extend_from_slice(&(len as u16).to_le_bytes());
            }
            for u in units {
                string_data.extend_from_slice(&u.to_le_bytes());
            }
            string_data.extend_from_slice(&0u16.to_le_bytes());
        }

        let header_size: u16 = 28;
        let strings_start: u32 = (header_size as u32) + (offsets.len() as u32) * 4;
        let chunk_size: u32 = strings_start + (string_data.len() as u32);

        let mut buf = Vec::with_capacity(chunk_size as usize);
        buf.extend_from_slice(&CHUNK_STRING_POOL.to_le_bytes());
        buf.extend_from_slice(&header_size.to_le_bytes());
        buf.extend_from_slice(&chunk_size.to_le_bytes());
        buf.extend_from_slice(&(items.len() as u32).to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&strings_start.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        for off in offsets {
            buf.extend_from_slice(&off.to_le_bytes());
        }
        buf.extend_from_slice(&string_data);
        buf
    }

    #[test]
    fn test_parse_string_pool_utf8() {
        let long_str = "a".repeat(140);
        let pool = build_utf8_string_pool(&["WhatsApp", "res/mipmap-xxhdpi/ic.png", &long_str]);
        let decoded = parse_string_pool(&pool, 0, pool.len());
        assert_eq!(decoded.len(), 3);
        assert_eq!(decoded, vec!["WhatsApp".to_string(), "res/mipmap-xxhdpi/ic.png".to_string(), long_str]);
    }

    #[test]
    fn test_parse_string_pool_utf16() {
        let pool = build_utf16_string_pool(&["Samsung Notes", "v2.4.1", "日本語テスト"]);
        let decoded = parse_string_pool(&pool, 0, pool.len());
        assert_eq!(decoded, vec!["Samsung Notes", "v2.4.1", "日本語テスト"]);
    }

    #[test]
    fn test_render_vector_to_svg() {
        let drawable = VectorDrawable {
            viewport_width: 108.0,
            viewport_height: 108.0,
            background_color: Some(argb_to_css(0xFF1A73E8)),
            paths: vec![VectorPath {
                path_data: "M24,24 L84,24 L84,84 Z".to_string(),
                fill_color: Some(argb_to_css(0xFFFFFFFF)),
                stroke_color: None,
                stroke_width: None,
                fill_alpha: Some(1.0),
            }],
        };

        let svg = render_vector_to_svg(&drawable).expect("expected svg");
        assert!(svg.starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 108 108\">"));
        assert!(svg.contains("<rect width=\"100%\" height=\"100%\" fill=\"#1a73e8\"/>"));
        assert!(svg.contains("<path d=\"M24,24 L84,24 L84,84 Z\" fill=\"#ffffff\"/>"));
        assert!(svg.ends_with("</svg>"));
    }

}
