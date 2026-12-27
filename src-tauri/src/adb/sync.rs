use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, BufWriter};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

use crate::adb::protocol::open_sync_stream;
use crate::adb::shell::delete_items_quiet;
use crate::error::{AppError, AppResult};
use crate::models::FileEntry;

pub const SYNC_DATA_MAX: usize = 65_536;

pub const S_IFMT: u32 = 0o170000;
pub const S_IFIFO: u32 = 0o010000;
pub const S_IFCHR: u32 = 0o020000;
pub const S_IFDIR: u32 = 0o040000;
pub const S_IFBLK: u32 = 0o060000;
pub const S_IFREG: u32 = 0o100000;
pub const S_IFLNK: u32 = 0o120000;
pub const S_IFSOCK: u32 = 0o140000;

/// Format POSIX mode bits into an `ls -l` style permission string (e.g. `drwxr-xr-x`).
pub fn format_mode_permissions(mode: u32) -> String {
    let mut out = String::with_capacity(10);
    let ftype = mode & S_IFMT;
    out.push(match ftype {
        S_IFDIR => 'd',
        S_IFLNK => 'l',
        S_IFCHR => 'c',
        S_IFBLK => 'b',
        S_IFIFO => 'p',
        S_IFSOCK => 's',
        _ => '-',
    });

    // Owner
    out.push(if mode & 0o400 != 0 { 'r' } else { '-' });
    out.push(if mode & 0o200 != 0 { 'w' } else { '-' });
    out.push(match (mode & 0o100 != 0, mode & 0o4000 != 0) {
        (true, true) => 's',
        (false, true) => 'S',
        (true, false) => 'x',
        (false, false) => '-',
    });

    // Group
    out.push(if mode & 0o040 != 0 { 'r' } else { '-' });
    out.push(if mode & 0o020 != 0 { 'w' } else { '-' });
    out.push(match (mode & 0o010 != 0, mode & 0o2000 != 0) {
        (true, true) => 's',
        (false, true) => 'S',
        (true, false) => 'x',
        (false, false) => '-',
    });

    // Other
    out.push(if mode & 0o004 != 0 { 'r' } else { '-' });
    out.push(if mode & 0o002 != 0 { 'w' } else { '-' });
    out.push(match (mode & 0o001 != 0, mode & 0o1000 != 0) {
        (true, true) => 't',
        (false, true) => 'T',
        (true, false) => 'x',
        (false, false) => '-',
    });

    out
}

pub fn join_remote_path(dir: &str, name: &str) -> String {
    let trimmed = dir.trim_end_matches('/');
    if trimmed.is_empty() {
        format!("/{}", name.trim_start_matches('/'))
    } else {
        format!("{}/{}", trimmed, name.trim_start_matches('/'))
    }
}

fn is_known_dir_symlink(name: &str) -> bool {
    matches!(
        name,
        "sdcard" | "etc" | "bin" | "d" | "vendor" | "product" | "system_ext" | "odm" | "charger"
    )
}

async fn read_exact_cancellable<R: AsyncRead + Unpin>(
    reader: &mut R,
    buf: &mut [u8],
    cancel_token: &CancellationToken,
) -> AppResult<()> {
    tokio::select! {
        biased;
        _ = cancel_token.cancelled() => Err(AppError::Cancelled),
        res = reader.read_exact(buf) => {
            res?;
            Ok(())
        }
    }
}

async fn write_all_cancellable<W: AsyncWrite + Unpin>(
    writer: &mut W,
    buf: &[u8],
    cancel_token: &CancellationToken,
) -> AppResult<()> {
    tokio::select! {
        biased;
        _ = cancel_token.cancelled() => Err(AppError::Cancelled),
        res = writer.write_all(buf) => {
            res?;
            Ok(())
        }
    }
}

async fn send_sync_quit(stream: &mut TcpStream) {
    let _ = stream.write_all(b"QUIT\0\0\0\0").await;
}

async fn send_sync_req(stream: &mut TcpStream, id: &[u8; 4], arg: &str) -> AppResult<()> {
    let bytes = arg.as_bytes();
    let mut header = [0u8; 8];
    header[0..4].copy_from_slice(id);
    header[4..8].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
    stream.write_all(&header).await?;
    stream.write_all(bytes).await?;
    Ok(())
}

async fn read_sync_fail<R: AsyncRead + Unpin>(stream: &mut R) -> AppError {
    let mut len_buf = [0u8; 4];
    if stream.read_exact(&mut len_buf).await.is_err() {
        return AppError::Sync("ADB sync FAIL".into());
    }
    let len = u32::from_le_bytes(len_buf) as usize;
    let mut msg = vec![0u8; len.min(4096)];
    let _ = stream.read_exact(&mut msg).await;
    AppError::Sync(String::from_utf8_lossy(&msg).into_owned())
}

/// Binary `sync:STAT` — returns `Ok(Some((mode, size, mtime)))` if the remote path exists.
pub async fn stat_sync(serial: &str, path: &str) -> AppResult<Option<(u32, u64, i64)>> {
    let mut stream = open_sync_stream(serial).await?;
    send_sync_req(&mut stream, b"STAT", path).await?;

    let mut id = [0u8; 4];
    stream.read_exact(&mut id).await?;
    if &id != b"STAT" {
        if &id == b"FAIL" {
            return Err(read_sync_fail(&mut stream).await);
        }
        return Err(AppError::Sync(format!(
            "Unexpected STAT response: {:?}",
            String::from_utf8_lossy(&id)
        )));
    }

    let mut payload = [0u8; 12];
    stream.read_exact(&mut payload).await?;
    let mode = u32::from_le_bytes(payload[0..4].try_into().unwrap());
    let size = u32::from_le_bytes(payload[4..8].try_into().unwrap()) as u64;
    let mtime = u32::from_le_bytes(payload[8..12].try_into().unwrap()) as i64;

    send_sync_quit(&mut stream).await;

    if mode == 0 && size == 0 && mtime == 0 {
        Ok(None)
    } else {
        Ok(Some((mode, size, mtime)))
    }
}

/// Binary `sync:LIST` — reads all `DENT` entries in a directory without spawning any shell.
pub async fn list_directory_sync(serial: &str, path: &str) -> AppResult<Vec<FileEntry>> {
    let mut raw_stream = open_sync_stream(serial).await?;
    send_sync_req(&mut raw_stream, b"LIST", path).await?;
    let mut stream = BufReader::with_capacity(128 * 1024, raw_stream);

    let mut entries = Vec::with_capacity(64);
    let mut id = [0u8; 4];
    let mut dent_hdr = [0u8; 16];

    loop {
        stream.read_exact(&mut id).await?;
        match &id {
            b"DENT" => {
                stream.read_exact(&mut dent_hdr).await?;
                let mode = u32::from_le_bytes(dent_hdr[0..4].try_into().unwrap());
                let size = u32::from_le_bytes(dent_hdr[4..8].try_into().unwrap()) as u64;
                let mtime = u32::from_le_bytes(dent_hdr[8..12].try_into().unwrap()) as i64;
                let namelen = u32::from_le_bytes(dent_hdr[12..16].try_into().unwrap()) as usize;

                let mut name_buf = vec![0u8; namelen];
                if namelen > 0 {
                    stream.read_exact(&mut name_buf).await?;
                }
                let name = String::from_utf8_lossy(&name_buf).into_owned();
                if name == "." || name == ".." || name.is_empty() {
                    continue;
                }

                let ftype = mode & S_IFMT;
                let is_symlink = ftype == S_IFLNK;
                let is_dir = ftype == S_IFDIR || (is_symlink && is_known_dir_symlink(&name));
                let permissions = format_mode_permissions(mode);
                let full_path = join_remote_path(path, &name);

                entries.push(FileEntry {
                    name,
                    path: full_path,
                    is_dir,
                    is_symlink,
                    symlink_target: None,
                    size,
                    mode,
                    permissions,
                    modified: mtime,
                });
            }
            b"DONE" => {
                let _ = stream.read_exact(&mut dent_hdr).await;
                break;
            }
            b"FAIL" => {
                return Err(read_sync_fail(&mut stream).await);
            }
            _ => {
                return Err(AppError::Sync(format!(
                    "Unexpected LIST response id: {:?}",
                    String::from_utf8_lossy(&id)
                )));
            }
        }
    }

    let mut raw = stream.into_inner();
    send_sync_quit(&mut raw).await;

    Ok(entries)
}

/// Binary `sync:RECV` — streams remote file to a local file in 64KB chunks.
/// Deletes partial local file on cancellation or error.
pub async fn pull_file_sync<F>(
    serial: &str,
    remote_path: &str,
    local_path: &Path,
    cancel_token: &CancellationToken,
    mut progress_cb: F,
) -> AppResult<u64>
where
    F: FnMut(u64),
{
    if let Some(parent) = local_path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    let mut raw_stream = open_sync_stream(serial).await?;
    send_sync_req(&mut raw_stream, b"RECV", remote_path).await?;
    let mut stream = BufReader::with_capacity(128 * 1024, raw_stream);

    let raw_file = tokio::fs::File::create(local_path).await?;
    let mut file = BufWriter::with_capacity(256 * 1024, raw_file);
    let mut id = [0u8; 4];
    let mut len_buf = [0u8; 4];
    let mut chunk_buf = vec![0u8; SYNC_DATA_MAX];
    let mut total: u64 = 0;

    let res: AppResult<u64> = async {
        loop {
            read_exact_cancellable(&mut stream, &mut id, cancel_token).await?;
            match &id {
                b"DATA" => {
                    read_exact_cancellable(&mut stream, &mut len_buf, cancel_token).await?;
                    let len = u32::from_le_bytes(len_buf) as usize;
                    if len > chunk_buf.len() {
                        chunk_buf.resize(len, 0);
                    }
                    read_exact_cancellable(&mut stream, &mut chunk_buf[..len], cancel_token).await?;
                    write_all_cancellable(&mut file, &chunk_buf[..len], cancel_token).await?;
                    total += len as u64;
                    progress_cb(len as u64);
                }
                b"DONE" => {
                    let _ = read_exact_cancellable(&mut stream, &mut len_buf, cancel_token).await;
                    file.flush().await?;
                    return Ok(total);
                }
                b"FAIL" => {
                    return Err(read_sync_fail(&mut stream).await);
                }
                _ => {
                    return Err(AppError::Sync(format!(
                        "Unexpected RECV packet: {:?}",
                        String::from_utf8_lossy(&id)
                    )));
                }
            }
        }
    }
    .await;

    if res.is_ok() {
        let mut raw = stream.into_inner();
        send_sync_quit(&mut raw).await;
    } else {
        drop(file);
        let _ = tokio::fs::remove_file(local_path).await;
    }

    res
}

/// Binary `sync:RECV` directly into memory (up to `max_bytes`), zero temp files.
/// Returns `(bytes, truncated)`.
pub async fn pull_bytes_sync(
    serial: &str,
    remote_path: &str,
    max_bytes: usize,
) -> AppResult<(Vec<u8>, bool)> {
    let mut raw_stream = open_sync_stream(serial).await?;
    send_sync_req(&mut raw_stream, b"RECV", remote_path).await?;
    let mut stream = BufReader::with_capacity(128 * 1024, raw_stream);

    let mut out = Vec::with_capacity(max_bytes.min(65_536));
    let mut id = [0u8; 4];
    let mut len_buf = [0u8; 4];
    let mut chunk_buf = vec![0u8; SYNC_DATA_MAX];
    let mut truncated = false;

    loop {
        stream.read_exact(&mut id).await?;
        match &id {
            b"DATA" => {
                stream.read_exact(&mut len_buf).await?;
                let len = u32::from_le_bytes(len_buf) as usize;
                if len > chunk_buf.len() {
                    chunk_buf.resize(len, 0);
                }
                stream.read_exact(&mut chunk_buf[..len]).await?;
                let remaining = max_bytes.saturating_sub(out.len());
                if len <= remaining {
                    out.extend_from_slice(&chunk_buf[..len]);
                } else {
                    if remaining > 0 {
                        out.extend_from_slice(&chunk_buf[..remaining]);
                    }
                    truncated = true;
                    break;
                }
            }
            b"DONE" => {
                let _ = stream.read_exact(&mut len_buf).await;
                break;
            }
            b"FAIL" => {
                return Err(read_sync_fail(&mut stream).await);
            }
            _ => {
                return Err(AppError::Sync(format!(
                    "Unexpected RECV packet: {:?}",
                    String::from_utf8_lossy(&id)
                )));
            }
        }
    }

    let mut raw = stream.into_inner();
    send_sync_quit(&mut raw).await;

    Ok((out, truncated))
}

/// Binary `sync:SEND` — streams a local file to a remote device in 64KB chunks.
/// Removes remote partial file on cancellation or error.
pub async fn push_file_sync<F>(
    serial: &str,
    local_path: &Path,
    remote_path: &str,
    mode: u32,
    cancel_token: &CancellationToken,
    mut progress_cb: F,
) -> AppResult<u64>
where
    F: FnMut(u64),
{
    let mut file = tokio::fs::File::open(local_path).await?;
    let meta = file.metadata().await?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as u32)
        .unwrap_or_else(current_unix_u32);

    let mut stream = open_sync_stream(serial).await?;
    let send_mode = if mode & S_IFMT == 0 {
        S_IFREG | (mode & 0o7777)
    } else {
        mode
    };
    let send_spec = format!("{},{}", remote_path, send_mode);
    send_sync_req(&mut stream, b"SEND", &send_spec).await?;

    let mut buf = vec![0u8; 8 + SYNC_DATA_MAX];
    buf[0..4].copy_from_slice(b"DATA");
    let mut total: u64 = 0;

    let res: AppResult<u64> = async {
        loop {
            let n = tokio::select! {
                biased;
                _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
                res = file.read(&mut buf[8..]) => res?,
            };
            if n == 0 {
                break;
            }
            buf[4..8].copy_from_slice(&(n as u32).to_le_bytes());
            write_all_cancellable(&mut stream, &buf[..8 + n], cancel_token).await?;
            total += n as u64;
            progress_cb(n as u64);
        }

        let mut done = [0u8; 8];
        done[0..4].copy_from_slice(b"DONE");
        done[4..8].copy_from_slice(&mtime.to_le_bytes());
        write_all_cancellable(&mut stream, &done, cancel_token).await?;
        stream.flush().await?;

        let mut resp_id = [0u8; 4];
        read_exact_cancellable(&mut stream, &mut resp_id, cancel_token).await?;
        match &resp_id {
            b"OKAY" => {
                let mut zero = [0u8; 4];
                let _ = read_exact_cancellable(&mut stream, &mut zero, cancel_token).await;
                Ok(total)
            }
            b"FAIL" => Err(read_sync_fail(&mut stream).await),
            _ => Err(AppError::Sync(format!(
                "Unexpected SEND response: {:?}",
                String::from_utf8_lossy(&resp_id)
            ))),
        }
    }
    .await;

    if res.is_ok() {
        send_sync_quit(&mut stream).await;
    } else {
        drop(stream);
        delete_items_quiet(serial, &[remote_path.to_string()], false).await;
    }

    res
}

/// Stream a file directly from `src_serial` to `dst_serial` in memory (zero PC disk writes).
pub async fn stream_file_cross_device<F>(
    src_serial: &str,
    dst_serial: &str,
    src_path: &str,
    dst_path: &str,
    mode: u32,
    cancel_token: &CancellationToken,
    mut progress_cb: F,
) -> AppResult<u64>
where
    F: FnMut(u64),
{
    let mut raw_src_stream = open_sync_stream(src_serial).await?;
    send_sync_req(&mut raw_src_stream, b"RECV", src_path).await?;
    let mut src_stream = BufReader::with_capacity(128 * 1024, raw_src_stream);

    let mut dst_stream = open_sync_stream(dst_serial).await?;
    let send_mode = if mode & S_IFMT == 0 {
        S_IFREG | (mode & 0o7777)
    } else {
        mode
    };
    let send_spec = format!("{},{}", dst_path, send_mode);
    send_sync_req(&mut dst_stream, b"SEND", &send_spec).await?;

    let mut id = [0u8; 4];
    let mut len_buf = [0u8; 4];
    let mut packet_buf = vec![0u8; 8 + SYNC_DATA_MAX];
    packet_buf[0..4].copy_from_slice(b"DATA");
    let mut total: u64 = 0;

    let res: AppResult<u64> = async {
        loop {
            read_exact_cancellable(&mut src_stream, &mut id, cancel_token).await?;
            match &id {
                b"DATA" => {
                    read_exact_cancellable(&mut src_stream, &mut len_buf, cancel_token).await?;
                    let len = u32::from_le_bytes(len_buf) as usize;
                    let mut remaining = len;
                    while remaining > 0 {
                        let n = remaining.min(SYNC_DATA_MAX);
                        read_exact_cancellable(
                            &mut src_stream,
                            &mut packet_buf[8..8 + n],
                            cancel_token,
                        )
                        .await?;
                        packet_buf[4..8].copy_from_slice(&(n as u32).to_le_bytes());
                        write_all_cancellable(
                            &mut dst_stream,
                            &packet_buf[..8 + n],
                            cancel_token,
                        )
                        .await?;
                        remaining -= n;
                    }

                    total += len as u64;
                    progress_cb(len as u64);
                }
                b"DONE" => {
                    let _ = read_exact_cancellable(&mut src_stream, &mut len_buf, cancel_token).await;
                    let mut done = [0u8; 8];
                    done[0..4].copy_from_slice(b"DONE");
                    done[4..8].copy_from_slice(&current_unix_u32().to_le_bytes());
                    write_all_cancellable(&mut dst_stream, &done, cancel_token).await?;
                    dst_stream.flush().await?;

                    let mut resp_id = [0u8; 4];
                    read_exact_cancellable(&mut dst_stream, &mut resp_id, cancel_token).await?;
                    match &resp_id {
                        b"OKAY" => {
                            let mut zero = [0u8; 4];
                            let _ = read_exact_cancellable(&mut dst_stream, &mut zero, cancel_token).await;
                            return Ok(total);
                        }
                        b"FAIL" => return Err(read_sync_fail(&mut dst_stream).await),
                        _ => {
                            return Err(AppError::Sync(format!(
                                "Unexpected cross-device SEND response: {:?}",
                                String::from_utf8_lossy(&resp_id)
                            )));
                        }
                    }
                }
                b"FAIL" => return Err(read_sync_fail(&mut src_stream).await),
                _ => {
                    return Err(AppError::Sync(format!(
                        "Unexpected cross-device RECV packet: {:?}",
                        String::from_utf8_lossy(&id)
                    )));
                }
            }
        }
    }
    .await;

    if res.is_ok() {
        let mut raw_src = src_stream.into_inner();
        send_sync_quit(&mut raw_src).await;
        send_sync_quit(&mut dst_stream).await;
    } else {
        drop(dst_stream);
        delete_items_quiet(dst_serial, &[dst_path.to_string()], false).await;
    }

    res
}

/// Binary `sync:SEND` directly from in-memory bytes (used for inline file editing, zero temp files).
pub async fn push_bytes_sync(serial: &str, data: &[u8], remote_path: &str, mode: u32) -> AppResult<()> {
    let mut stream = open_sync_stream(serial).await?;
    let send_mode = if mode & S_IFMT == 0 {
        S_IFREG | (mode & 0o7777)
    } else {
        mode
    };
    let send_spec = format!("{},{}", remote_path, send_mode);
    send_sync_req(&mut stream, b"SEND", &send_spec).await?;

    let mut buf = vec![0u8; 8 + SYNC_DATA_MAX];
    buf[0..4].copy_from_slice(b"DATA");
    for chunk in data.chunks(SYNC_DATA_MAX) {
        let n = chunk.len();
        buf[4..8].copy_from_slice(&(n as u32).to_le_bytes());
        buf[8..8 + n].copy_from_slice(chunk);
        stream.write_all(&buf[..8 + n]).await?;
    }

    let mut done = [0u8; 8];
    done[0..4].copy_from_slice(b"DONE");
    done[4..8].copy_from_slice(&current_unix_u32().to_le_bytes());
    stream.write_all(&done).await?;
    stream.flush().await?;

    let mut resp_id = [0u8; 4];
    stream.read_exact(&mut resp_id).await?;
    match &resp_id {
        b"OKAY" => {
            let mut zero = [0u8; 4];
            let _ = stream.read_exact(&mut zero).await;
            send_sync_quit(&mut stream).await;
            Ok(())
        }
        b"FAIL" => Err(read_sync_fail(&mut stream).await),
        _ => Err(AppError::Sync(format!(
            "Unexpected SEND response: {:?}",
            String::from_utf8_lossy(&resp_id)
        ))),
    }
}

fn current_unix_u32() -> u32 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as u32)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_format_mode_permissions() {
        assert_eq!(format_mode_permissions(S_IFDIR | 0o755), "drwxr-xr-x");
        assert_eq!(format_mode_permissions(S_IFREG | 0o644), "-rw-r--r--");
        assert_eq!(format_mode_permissions(S_IFLNK | 0o777), "lrwxrwxrwx");
        assert_eq!(format_mode_permissions(S_IFREG | 0o4755), "-rwsr-xr-x");
        assert_eq!(format_mode_permissions(S_IFDIR | 0o1777), "drwxrwxrwt");
        assert_eq!(format_mode_permissions(S_IFREG | 0o4644), "-rwSr--r--");
    }

    #[test]
    fn test_join_remote_path() {
        assert_eq!(join_remote_path("/", "sdcard"), "/sdcard");
        assert_eq!(join_remote_path("/sdcard", "DCIM"), "/sdcard/DCIM");
        assert_eq!(join_remote_path("/sdcard/", "DCIM"), "/sdcard/DCIM");
    }
}
