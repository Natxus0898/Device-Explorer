use std::path::{Path, PathBuf};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::models::{AppSettings, BookmarkData, SavedWirelessEndpoint, WindowState};

fn config_dir() -> AppResult<PathBuf> {
    let base = dirs::config_dir()
        .ok_or_else(|| AppError::Other("Unable to determine user config directory".into()))?;
    let dir = base.join("DeviceExplorer");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> AppResult<T> {
    if !path.exists() {
        return Ok(T::default());
    }
    let content = std::fs::read_to_string(path)?;
    match serde_json::from_str::<T>(&content) {
        Ok(val) => Ok(val),
        Err(_) => Ok(T::default()),
    }
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let payload = serde_json::to_string_pretty(value)?;
    std::fs::write(&tmp_path, payload)?;
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&tmp_path, path)?;
    Ok(())
}

pub fn load_bookmarks() -> AppResult<BookmarkData> {
    let path = config_dir()?.join("bookmarks.json");
    read_json_or_default(&path)
}

pub fn save_bookmarks(data: &BookmarkData) -> AppResult<()> {
    let path = config_dir()?.join("bookmarks.json");
    write_json_atomic(&path, data)
}

pub fn load_settings() -> AppResult<AppSettings> {
    let path = config_dir()?.join("settings.json");
    read_json_or_default(&path)
}

pub fn save_settings(settings: &AppSettings) -> AppResult<()> {
    let path = config_dir()?.join("settings.json");
    write_json_atomic(&path, settings)
}

pub fn load_window_state() -> Option<WindowState> {
    let path = config_dir().ok()?.join("window_state.json");
    if !path.exists() {
        return None;
    }
    let content = std::fs::read_to_string(&path).ok()?;
    serde_json::from_str::<WindowState>(&content).ok()
}

pub fn save_window_state(state: &WindowState) -> AppResult<()> {
    let path = config_dir()?.join("window_state.json");
    write_json_atomic(&path, state)
}

pub fn load_wireless_endpoints() -> AppResult<Vec<SavedWirelessEndpoint>> {
    let path = config_dir()?.join("wireless_endpoints.json");
    read_json_or_default(&path)
}

pub fn save_wireless_endpoints(endpoints: &[SavedWirelessEndpoint]) -> AppResult<()> {
    let path = config_dir()?.join("wireless_endpoints.json");
    write_json_atomic(&path, &endpoints)
}
