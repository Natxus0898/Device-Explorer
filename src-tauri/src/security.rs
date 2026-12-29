use std::fmt;
use std::path::Path;
use std::sync::atomic::{compiler_fence, Ordering};
use std::time::Duration;

use crate::error::{AppError, AppResult};

const MAX_LOCK_RETRIES: usize = 15;
const LOCK_RETRY_DELAY: Duration = Duration::from_millis(60);

/// A sensitive UTF-8 string whose memory is redacted in `Debug` output
/// and overwritten with volatile zeros on `Drop`.
pub struct SecretString {
    bytes: Vec<u8>,
}

impl SecretString {
    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Self {
        Self {
            bytes: s.as_bytes().to_vec(),
        }
    }

    pub fn as_str(&self) -> &str {
        std::str::from_utf8(&self.bytes).unwrap_or("")
    }

    fn zeroize(&mut self) {
        for byte in &mut self.bytes {
            // SAFETY: `byte` is a valid, aligned mutable reference to owned heap memory.
            unsafe {
                std::ptr::write_volatile(byte, 0);
            }
        }
        compiler_fence(Ordering::SeqCst);
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretString([redacted])")
    }
}

impl Drop for SecretString {
    fn drop(&mut self) {
        self.zeroize();
    }
}

fn is_reparse_or_symlink(meta: &std::fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

/// Walks all existing non-root ancestors of `path` and returns an error if any
/// symlink or Windows reparse point (junction/mount) is encountered.
pub fn verify_no_reparse_ancestors(path: &Path) -> AppResult<()> {
    for ancestor in path.ancestors() {
        if ancestor.as_os_str().is_empty() || ancestor.parent().is_none() {
            // Skip drive roots (e.g., `C:\`, `G:\`, `/`) and empty relative roots.
            continue;
        }
        match std::fs::symlink_metadata(ancestor) {
            Ok(meta) => {
                if is_reparse_or_symlink(&meta) {
                    return Err(AppError::Other(format!(
                        "Refusing to access path through symlink or reparse point: {}",
                        ancestor.display()
                    )));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Non-existent child component; keep checking higher ancestors.
            }
            Err(e) => return Err(AppError::Io(e)),
        }
    }
    Ok(())
}

fn is_transient_lock_error(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(5) | Some(32))
}

/// Removes a file, retrying on transient Windows AV/sharing lock errors
/// (ERROR_ACCESS_DENIED = 5, ERROR_SHARING_VIOLATION = 32).
pub fn remove_file_retry(path: &Path) -> std::io::Result<()> {
    let mut last_err = None;
    for attempt in 0..MAX_LOCK_RETRIES {
        match std::fs::remove_file(path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) if is_transient_lock_error(&e) && attempt + 1 < MAX_LOCK_RETRIES => {
                last_err = Some(e);
                std::thread::sleep(LOCK_RETRY_DELAY);
            }
            Err(e) => return Err(e),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "Failed to remove file after retries",
        )
    }))
}

/// Atomically renames `tmp` to `dst`, retrying on transient Windows AV/sharing lock errors
/// (ERROR_ACCESS_DENIED = 5, ERROR_SHARING_VIOLATION = 32).
pub fn rename_atomic_retry(tmp: &Path, dst: &Path) -> std::io::Result<()> {
    let mut last_err = None;
    for attempt in 0..MAX_LOCK_RETRIES {
        match std::fs::rename(tmp, dst) {
            Ok(()) => return Ok(()),
            Err(e) if is_transient_lock_error(&e) && attempt + 1 < MAX_LOCK_RETRIES => {
                last_err = Some(e);
                std::thread::sleep(LOCK_RETRY_DELAY);
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::AlreadyExists
                    && attempt + 1 < MAX_LOCK_RETRIES =>
            {
                let _ = remove_file_retry(dst);
                last_err = Some(e);
                std::thread::sleep(LOCK_RETRY_DELAY);
            }
            Err(e) => return Err(e),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "Failed to rename file after retries",
        )
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn test_secret_string_debug_redacted() {
        let secret = SecretString::from_str("482910");
        assert_eq!(secret.as_str(), "482910");
        let dbg = format!("{:?}", secret);
        assert_eq!(dbg, "SecretString([redacted])");
        assert!(!dbg.contains("482910"));
    }

    #[test]
    fn test_secret_string_volatile_zeroing() {
        let mut secret = SecretString::from_str("pairing-code-999");
        assert_eq!(secret.as_str(), "pairing-code-999");
        assert!(secret.bytes.iter().any(|&b| b != 0));
        secret.zeroize();
        assert!(secret.bytes.iter().all(|&b| b == 0));
        drop(secret);
    }

    #[test]
    fn test_verify_no_reparse_ancestors_normal_temp_dir() {
        let dir = std::env::temp_dir().join(format!("de-sec-test-{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        let nested = dir.join("child").join("backup.apk");
        let res = verify_no_reparse_ancestors(&nested);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(res.is_ok(), "expected Ok for normal temp dir, got: {:?}", res);
    }
}
