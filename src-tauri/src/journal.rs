use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::models::DeviceJournalEntry;
use crate::security;

const MAX_LISTED_ENTRIES: usize = 200;

fn default_journals_dir() -> AppResult<PathBuf> {
    let base = dirs::config_dir()
        .ok_or_else(|| AppError::Other("Unable to determine user config directory".into()))?;
    Ok(base.join("DeviceExplorer").join("journals"))
}

pub fn sanitize_serial(serial: &str) -> String {
    let sanitized: String = serial
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() {
        "unknown".to_string()
    } else {
        sanitized
    }
}

fn journal_path(base_dir: &Path, serial: &str) -> PathBuf {
    base_dir.join(format!("{}.jsonl", sanitize_serial(serial)))
}

fn read_all_entries_chronological(path: &Path) -> AppResult<Vec<DeviceJournalEntry>> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let file = File::open(path)?;
    let reader = BufReader::new(file);
    let mut entries = Vec::new();
    for line in reader.lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(entry) = serde_json::from_str::<DeviceJournalEntry>(trimmed) {
            entries.push(entry);
        }
    }
    Ok(entries)
}

pub fn append_entry_in(
    base_dir: &Path,
    serial: &str,
    entry: &DeviceJournalEntry,
) -> AppResult<()> {
    std::fs::create_dir_all(base_dir)?;
    let path = journal_path(base_dir, serial);
    security::verify_no_reparse_ancestors(&path)?;

    let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
    let line = serde_json::to_string(entry)?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    Ok(())
}

pub fn append_entry(serial: &str, entry: &DeviceJournalEntry) -> AppResult<()> {
    let dir = default_journals_dir()?;
    append_entry_in(&dir, serial, entry)
}

pub fn list_entries_in(base_dir: &Path, serial: &str) -> AppResult<Vec<DeviceJournalEntry>> {
    let path = journal_path(base_dir, serial);
    let mut entries = read_all_entries_chronological(&path)?;
    entries.reverse();
    entries.truncate(MAX_LISTED_ENTRIES);
    Ok(entries)
}

pub fn list_entries(serial: &str) -> AppResult<Vec<DeviceJournalEntry>> {
    let dir = default_journals_dir()?;
    list_entries_in(&dir, serial)
}

pub fn mark_restored_in(base_dir: &Path, serial: &str, entry_id: &str) -> AppResult<()> {
    let path = journal_path(base_dir, serial);
    if !path.exists() {
        return Ok(());
    }
    security::verify_no_reparse_ancestors(&path)?;

    let mut entries = read_all_entries_chronological(&path)?;
    if let Some(pkg) = entry_id.strip_prefix("pkg:") {
        for entry in &mut entries {
            if entry.package_name == pkg {
                entry.restored = true;
            }
        }
    } else {
        for entry in &mut entries {
            if entry.id == entry_id {
                entry.restored = true;
            }
        }
    }

    let tmp_path = path.with_extension("jsonl.tmp");
    {
        let mut tmp_file = File::create(&tmp_path)?;
        for entry in &entries {
            let line = serde_json::to_string(entry)?;
            tmp_file.write_all(line.as_bytes())?;
            tmp_file.write_all(b"\n")?;
        }
        tmp_file.sync_all()?;
    }
    security::rename_atomic_retry(&tmp_path, &path)?;
    Ok(())
}

pub fn mark_restored(serial: &str, entry_id: &str) -> AppResult<()> {
    let dir = default_journals_dir()?;
    mark_restored_in(&dir, serial, entry_id)
}

pub fn clear_journal_in(base_dir: &Path, serial: &str) -> AppResult<()> {
    let path = journal_path(base_dir, serial);
    security::remove_file_retry(&path)?;
    Ok(())
}

pub fn clear_journal(serial: &str) -> AppResult<()> {
    let dir = default_journals_dir()?;
    clear_journal_in(&dir, serial)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::JournalActionKind;
    use uuid::Uuid;

    fn make_entry(id: &str, serial: &str, pkg: &str, ts: i64) -> DeviceJournalEntry {
        DeviceJournalEntry {
            id: id.to_string(),
            serial: serial.to_string(),
            timestamp_ms: ts,
            package_name: pkg.to_string(),
            display_name: pkg.to_string(),
            action: JournalActionKind::Uninstall,
            is_system: true,
            is_uninstalled_for_user: true,
            permission_name: None,
            backup_paths: Vec::new(),
            total_bytes: 1024,
            restored: false,
        }
    }

    #[test]
    fn test_journal_roundtrip_append_list_mark_clear() {
        let base_dir =
            std::env::temp_dir().join(format!("de-journal-test-{}", Uuid::new_v4().simple()));
        let serial = "192.168.1.42:5555";

        // Missing file returns empty list
        assert!(list_entries_in(&base_dir, serial).unwrap().is_empty());

        let e1 = make_entry("id-1", serial, "com.example.one", 1000);
        let e2 = make_entry("id-2", serial, "com.example.two", 2000);
        append_entry_in(&base_dir, serial, &e1).unwrap();
        append_entry_in(&base_dir, serial, &e2).unwrap();

        // Newest-first ordering
        let listed = list_entries_in(&base_dir, serial).unwrap();
        assert_eq!(listed.len(), 2);
        let first = listed.first().unwrap();
        let second = listed.get(1).unwrap();
        assert_eq!(first.id, "id-2");
        assert_eq!(second.id, "id-1");
        assert!(!first.restored);
        assert!(!second.restored);

        // Mark restored by exact entry id
        mark_restored_in(&base_dir, serial, "id-1").unwrap();
        let listed = list_entries_in(&base_dir, serial).unwrap();
        assert!(!listed.first().unwrap().restored);
        assert!(listed.get(1).unwrap().restored);

        // Mark restored by `pkg:` prefix
        mark_restored_in(&base_dir, serial, "pkg:com.example.two").unwrap();
        let listed = list_entries_in(&base_dir, serial).unwrap();
        assert!(listed.first().unwrap().restored);
        assert!(listed.get(1).unwrap().restored);

        // Clear journal
        clear_journal_in(&base_dir, serial).unwrap();
        assert!(list_entries_in(&base_dir, serial).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&base_dir);
    }
}
