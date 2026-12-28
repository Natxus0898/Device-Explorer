use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, BufWriter};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

use crate::adb::protocol::{open_exec_stream, open_sync_stream, read_to_end_graceful};
use crate::adb::shell::{delete_items_quiet, shell_escape};
use crate::error::{AppError, AppResult};
use crate::models::FileEntry;

pub const SYNC_DATA_MAX: usize = 65_536;
const EXEC_STREAM_CHUNK: usize = 256 * 1024;
const TAR_BLOCK: usize = 512;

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

/// Persistent binary `sync:` connection for high-speed multi-file downloads.
/// Reuses a single TCP + `host:transport` + `sync:` stream across sequential `RECV` requests,
/// automatically reconnecting if the stream unexpectedly EOFs between files.
pub struct SyncPullSession {
    serial: String,
    stream: Option<BufReader<TcpStream>>,
    chunk_buf: Vec<u8>,
}

impl SyncPullSession {
    pub async fn connect(serial: &str) -> AppResult<Self> {
        let raw_stream = open_sync_stream(serial).await?;
        Ok(Self {
            serial: serial.to_string(),
            stream: Some(BufReader::with_capacity(128 * 1024, raw_stream)),
            chunk_buf: vec![0u8; SYNC_DATA_MAX],
        })
    }

    async fn ensure_stream(&mut self) -> AppResult<&mut BufReader<TcpStream>> {
        if self.stream.is_none() {
            let raw = open_sync_stream(&self.serial).await?;
            self.stream = Some(BufReader::with_capacity(128 * 1024, raw));
        }
        Ok(self.stream.as_mut().unwrap())
    }

    fn is_transient_disconnect(err: &AppError) -> bool {
        matches!(
            err,
            AppError::Io(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::UnexpectedEof
                        | std::io::ErrorKind::ConnectionReset
                        | std::io::ErrorKind::ConnectionAborted
                        | std::io::ErrorKind::BrokenPipe
                )
        )
    }

    /// Pull one remote file to `local_path` over the persistent `sync:` session.
    /// Automatically reconnects once if the previous stream closed between files.
    pub async fn pull_file<F>(
        &mut self,
        remote_path: &str,
        local_path: &Path,
        cancel_token: &CancellationToken,
        mut progress_cb: F,
    ) -> AppResult<u64>
    where
        F: FnMut(u64),
    {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        if let Some(parent) = local_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }

        // Send RECV and read the first 4-byte response packet ID; if the idle stream closed
        // between files, transparently reconnect once and retry RECV before touching disk.
        let mut id = [0u8; 4];
        let mut first_attempt = true;
        loop {
            let send_and_peek: AppResult<()> = async {
                let stream = self.ensure_stream().await?;
                send_sync_req(stream.get_mut(), b"RECV", remote_path).await?;
                read_exact_cancellable(stream, &mut id, cancel_token).await?;
                Ok(())
            }
            .await;

            match send_and_peek {
                Ok(()) => break,
                Err(e) if first_attempt && Self::is_transient_disconnect(&e) => {
                    first_attempt = false;
                    self.stream = None;
                    continue;
                }
                Err(e) => {
                    self.stream = None;
                    return Err(e);
                }
            }
        }

        let raw_file = tokio::fs::File::create(local_path).await?;
        let mut file = BufWriter::with_capacity(256 * 1024, raw_file);
        let mut len_buf = [0u8; 4];
        let mut total: u64 = 0;

        let stream = self.stream.as_mut().unwrap();
        let chunk_buf = &mut self.chunk_buf;

        let res: AppResult<u64> = async {
            loop {
                match &id {
                    b"DATA" => {
                        read_exact_cancellable(stream, &mut len_buf, cancel_token).await?;
                        let len = u32::from_le_bytes(len_buf) as usize;
                        if len > chunk_buf.len() {
                            chunk_buf.resize(len, 0);
                        }
                        read_exact_cancellable(stream, &mut chunk_buf[..len], cancel_token).await?;
                        write_all_cancellable(&mut file, &chunk_buf[..len], cancel_token).await?;
                        total += len as u64;
                        progress_cb(len as u64);
                    }
                    b"DONE" => {
                        let _ = read_exact_cancellable(stream, &mut len_buf, cancel_token).await;
                        file.flush().await?;
                        return Ok(total);
                    }
                    b"FAIL" => {
                        return Err(read_sync_fail(stream).await);
                    }
                    _ => {
                        return Err(AppError::Sync(format!(
                            "Unexpected RECV packet: {:?}",
                            String::from_utf8_lossy(&id)
                        )));
                    }
                }
                read_exact_cancellable(stream, &mut id, cancel_token).await?;
            }
        }
        .await;

        if res.is_err() {
            drop(file);
            let _ = tokio::fs::remove_file(local_path).await;
            self.stream = None;
        }

        res
    }

    /// Gracefully send `QUIT` and close the persistent `sync:` connection.
    pub async fn close(mut self) {
        if let Some(stream) = self.stream.take() {
            let mut raw = stream.into_inner();
            send_sync_quit(&mut raw).await;
        }
    }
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

/// High-speed binary-clean single-file push over `exec:head -c <size> > <path>`.
/// Immune to the Android 17 / ADB 37.x `sync:SEND` 128 KB `WSAECONNRESET` bug,
/// streams in 256 KB chunks with zero temp files, and removes partial remote files on error/cancel.
pub async fn push_file_sync<F>(
    serial: &str,
    local_path: &Path,
    remote_path: &str,
    _mode: u32,
    cancel_token: &CancellationToken,
    mut progress_cb: F,
) -> AppResult<u64>
where
    F: FnMut(u64),
{
    let mut file = tokio::fs::File::open(local_path).await?;
    let meta = file.metadata().await?;
    let file_size = meta.len();

    let cmd = format!(
        "head -c {} > {} 2>&1 && echo __DE_OK__",
        file_size,
        shell_escape(remote_path)
    );
    let raw_stream = open_exec_stream(serial, &cmd).await?;
    let mut writer = BufWriter::with_capacity(EXEC_STREAM_CHUNK, raw_stream);
    let mut buf = vec![0u8; EXEC_STREAM_CHUNK];
    let mut total: u64 = 0;

    let res: AppResult<u64> = async {
        while total < file_size {
            let to_read = ((file_size - total) as usize).min(buf.len());
            let n = tokio::select! {
                biased;
                _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
                res = file.read(&mut buf[..to_read]) => res?,
            };
            if n == 0 {
                return Err(AppError::Sync(format!(
                    "Local file '{}' shrank during upload (expected {} bytes, read {})",
                    local_path.display(),
                    file_size,
                    total
                )));
            }
            write_all_cancellable(&mut writer, &buf[..n], cancel_token).await?;
            total += n as u64;
            progress_cb(n as u64);
        }

        tokio::select! {
            biased;
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            res = writer.flush() => res?,
        }

        let mut raw = writer.into_inner();
        let out_bytes = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            res = read_to_end_graceful(&mut raw) => res?,
        };
        let out_str = String::from_utf8_lossy(&out_bytes);
        if out_str.contains("__DE_OK__") {
            Ok(total)
        } else {
            let cleaned = out_str.trim();
            Err(AppError::Sync(if cleaned.is_empty() {
                format!("Remote write to '{}' did not complete cleanly", remote_path)
            } else {
                cleaned.to_string()
            }))
        }
    }
    .await;

    if res.is_err() {
        delete_items_quiet(serial, &[remote_path.to_string()], false).await;
    }

    res
}

/// Entry describing a local file to include in a single-stream PAX/USTAR tar upload.
#[derive(Debug, Clone)]
pub struct TarUploadFile {
    pub local_path: PathBuf,
    pub rel_path: String,
    pub size: u64,
    pub mtime: u64,
}

/// Progress event emitted while streaming a tar upload.
pub enum TarProgressEvent<'a> {
    FileStart(&'a str),
    Bytes(u64),
    FileDone,
}

fn encode_pax_record(key: &str, value: &str) -> Vec<u8> {
    let body = format!(" {}={}\n", key, value);
    let mut len = body.len() + 1;
    loop {
        let digits = len.to_string().len();
        if digits + body.len() == len {
            return format!("{}{}", len, body).into_bytes();
        }
        len = digits + body.len();
    }
}

fn write_octal_field(dst: &mut [u8], val: u64) {
    let width = dst.len().saturating_sub(1);
    let s = format!("{:0width$o}", val, width = width);
    let bytes = s.as_bytes();
    let copy_len = bytes.len().min(width);
    let start = bytes.len().saturating_sub(copy_len);
    dst[..copy_len].copy_from_slice(&bytes[start..]);
    dst[width] = 0;
}

fn build_ustar_header(
    name_bytes: &[u8],
    mode: u32,
    size: u64,
    mtime: u64,
    typeflag: u8,
) -> [u8; TAR_BLOCK] {
    let mut hdr = [0u8; TAR_BLOCK];
    let nlen = name_bytes.len().min(100);
    hdr[..nlen].copy_from_slice(&name_bytes[..nlen]);
    write_octal_field(&mut hdr[100..108], mode as u64);
    write_octal_field(&mut hdr[108..116], 0);
    write_octal_field(&mut hdr[116..124], 0);
    write_octal_field(&mut hdr[124..136], size.min(0o777_7777_7777));
    write_octal_field(&mut hdr[136..148], mtime);
    hdr[148..156].fill(b' ');
    hdr[156] = typeflag;
    hdr[257..263].copy_from_slice(b"ustar\0");
    hdr[263..265].copy_from_slice(b"00");

    let chksum: u32 = hdr.iter().map(|&b| b as u32).sum();
    let chk_str = format!("{:06o}\0 ", chksum);
    hdr[148..156].copy_from_slice(chk_str.as_bytes());
    hdr
}

/// Build the exact PAX (`'x'`, if needed) + USTAR header bytes for a tar entry.
pub(crate) fn build_tar_entry_headers(
    rel_path: &str,
    size: u64,
    is_dir: bool,
    mtime: u64,
) -> Vec<u8> {
    let normalized = rel_path.trim_start_matches('/');
    let entry_name = if is_dir && !normalized.ends_with('/') {
        format!("{}/", normalized)
    } else {
        normalized.to_string()
    };

    let needs_pax = entry_name.len() > 100 || !entry_name.is_ascii() || size > 0o777_7777_7777;
    let mut out = Vec::with_capacity(if needs_pax { TAR_BLOCK * 3 } else { TAR_BLOCK });

    if needs_pax {
        let mut pax_data = Vec::new();
        if entry_name.len() > 100 || !entry_name.is_ascii() {
            pax_data.extend_from_slice(&encode_pax_record("path", &entry_name));
        }
        if size > 0o777_7777_7777 {
            pax_data.extend_from_slice(&encode_pax_record("size", &size.to_string()));
        }
        let pax_hdr = build_ustar_header(
            b"PaxHeaders/entry",
            0o644,
            pax_data.len() as u64,
            mtime,
            b'x',
        );
        out.extend_from_slice(&pax_hdr);
        out.extend_from_slice(&pax_data);
        let rem = pax_data.len() % TAR_BLOCK;
        if rem != 0 {
            out.resize(out.len() + (TAR_BLOCK - rem), 0);
        }
    }

    let fallback_name: String = entry_name
        .chars()
        .map(|c| if c.is_ascii() { c } else { '_' })
        .take(100)
        .collect();
    let mode = if is_dir { 0o755 } else { 0o644 };
    let typeflag = if is_dir { b'5' } else { b'0' };
    let ustar_hdr = build_ustar_header(fallback_name.as_bytes(), mode, size, mtime, typeflag);
    out.extend_from_slice(&ustar_hdr);
    out
}

#[inline]
fn tar_padded_data_len(size: u64) -> u64 {
    let rem = size % (TAR_BLOCK as u64);
    if rem == 0 {
        size
    } else {
        size + (TAR_BLOCK as u64 - rem)
    }
}

/// Precompute the exact byte length of the streaming PAX/USTAR tar archive.
pub(crate) fn compute_tar_stream_size(
    dirs: &[String],
    files: &[TarUploadFile],
    dir_mtime: u64,
) -> u64 {
    let mut total: u64 = 0;
    for dir in dirs {
        total += build_tar_entry_headers(dir, 0, true, dir_mtime).len() as u64;
    }
    for f in files {
        total += build_tar_entry_headers(&f.rel_path, f.size, false, f.mtime).len() as u64;
        total += tar_padded_data_len(f.size);
    }
    total + (TAR_BLOCK as u64 * 2)
}

/// Stream an entire directory tree / multi-file batch over ONE binary-clean `exec:` TCP stream:
/// `head -c <exact_tar_len> | tar -xf - -C <remote_dest_dir> 2>&1 && echo __DE_OK__`.
/// Zero temp files on PC or device, constant 256 KB RAM, immune to `sync:SEND` 128 KB resets,
/// and eliminates per-file handshake latency for massive folders.
pub async fn push_tree_tar_stream<F>(
    serial: &str,
    remote_dest_dir: &str,
    dirs: &[String],
    files: &[TarUploadFile],
    use_root: bool,
    cancel_token: &CancellationToken,
    mut on_event: F,
) -> AppResult<u64>
where
    F: FnMut(TarProgressEvent<'_>),
{
    let dir_mtime = current_unix_u32() as u64;
    let tar_len = compute_tar_stream_size(dirs, files, dir_mtime);
    let inner_cmd = format!(
        "head -c {} | tar -xf - -C {} 2>&1 && echo __DE_OK__",
        tar_len,
        shell_escape(remote_dest_dir)
    );
    let cmd = if use_root {
        format!("su -c {}", shell_escape(&inner_cmd))
    } else {
        inner_cmd
    };

    let raw_stream = open_exec_stream(serial, &cmd).await?;
    let mut writer = BufWriter::with_capacity(EXEC_STREAM_CHUNK, raw_stream);
    let mut buf = vec![0u8; EXEC_STREAM_CHUNK];
    let zero_pad = [0u8; TAR_BLOCK];
    let mut total_file_bytes: u64 = 0;

    for dir in dirs {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let hdr = build_tar_entry_headers(dir, 0, true, dir_mtime);
        write_all_cancellable(&mut writer, &hdr, cancel_token).await?;
    }

    for f in files {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        on_event(TarProgressEvent::FileStart(&f.rel_path));
        let hdr = build_tar_entry_headers(&f.rel_path, f.size, false, f.mtime);
        write_all_cancellable(&mut writer, &hdr, cancel_token).await?;

        let mut file = tokio::fs::File::open(&f.local_path).await?;
        let mut sent_for_file: u64 = 0;
        while sent_for_file < f.size {
            let to_read = ((f.size - sent_for_file) as usize).min(buf.len());
            let n = tokio::select! {
                biased;
                _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
                res = file.read(&mut buf[..to_read]) => res?,
            };
            if n == 0 {
                let mut missing = f.size - sent_for_file;
                while missing > 0 {
                    let pad = (missing as usize).min(TAR_BLOCK);
                    write_all_cancellable(&mut writer, &zero_pad[..pad], cancel_token).await?;
                    missing -= pad as u64;
                }
                break;
            }
            write_all_cancellable(&mut writer, &buf[..n], cancel_token).await?;
            sent_for_file += n as u64;
            total_file_bytes += n as u64;
            on_event(TarProgressEvent::Bytes(n as u64));
        }

        let rem = (f.size % (TAR_BLOCK as u64)) as usize;
        if rem != 0 {
            let pad = TAR_BLOCK - rem;
            write_all_cancellable(&mut writer, &zero_pad[..pad], cancel_token).await?;
        }

        on_event(TarProgressEvent::FileDone);
    }

    write_all_cancellable(&mut writer, &zero_pad, cancel_token).await?;
    write_all_cancellable(&mut writer, &zero_pad, cancel_token).await?;
    tokio::select! {
        biased;
        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
        res = writer.flush() => res?,
    }

    let mut raw = writer.into_inner();
    let out_bytes = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
        res = read_to_end_graceful(&mut raw) => res?,
    };
    let out_str = String::from_utf8_lossy(&out_bytes);
    if out_str.contains("__DE_OK__") {
        Ok(total_file_bytes)
    } else {
        let cleaned = out_str.trim();
        Err(AppError::Sync(if cleaned.is_empty() {
            "Remote tar extraction did not complete cleanly".into()
        } else {
            cleaned.to_string()
        }))
    }
}

/// Stream a file directly from `src_serial` to `dst_serial` in memory (zero PC disk writes).
/// Reads from `src_serial` via binary `sync:RECV` and writes to `dst_serial` over binary-clean
/// `exec:` streaming (`head -c <size> > <dst>` when size is known, else `cat > <dst>`), avoiding
/// the ADB 37.x / Android 17 `sync:SEND` 128 KB `WSAECONNRESET` bug.
pub async fn stream_file_cross_device<F>(
    src_serial: &str,
    dst_serial: &str,
    src_path: &str,
    dst_path: &str,
    _mode: u32,
    cancel_token: &CancellationToken,
    mut progress_cb: F,
) -> AppResult<u64>
where
    F: FnMut(u64),
{
    let known_size = stat_sync(src_serial, src_path)
        .await
        .ok()
        .flatten()
        .map(|(_, sz, _)| sz);

    let dst_cmd = if let Some(sz) = known_size {
        format!(
            "head -c {} > {} 2>&1 && echo __DE_OK__",
            sz,
            shell_escape(dst_path)
        )
    } else {
        format!("cat > {} 2>&1", shell_escape(dst_path))
    };

    let mut raw_src_stream = open_sync_stream(src_serial).await?;
    send_sync_req(&mut raw_src_stream, b"RECV", src_path).await?;
    let mut src_stream = BufReader::with_capacity(128 * 1024, raw_src_stream);

    let dst_exec_stream = open_exec_stream(dst_serial, &dst_cmd).await?;
    let mut dst_writer = BufWriter::with_capacity(EXEC_STREAM_CHUNK, dst_exec_stream);

    let mut id = [0u8; 4];
    let mut len_buf = [0u8; 4];
    let mut chunk_buf = vec![0u8; SYNC_DATA_MAX];
    let mut total: u64 = 0;

    let res: AppResult<u64> = async {
        loop {
            read_exact_cancellable(&mut src_stream, &mut id, cancel_token).await?;
            match &id {
                b"DATA" => {
                    read_exact_cancellable(&mut src_stream, &mut len_buf, cancel_token).await?;
                    let len = u32::from_le_bytes(len_buf) as usize;
                    if len > chunk_buf.len() {
                        chunk_buf.resize(len, 0);
                    }
                    read_exact_cancellable(&mut src_stream, &mut chunk_buf[..len], cancel_token)
                        .await?;
                    write_all_cancellable(&mut dst_writer, &chunk_buf[..len], cancel_token).await?;
                    total += len as u64;
                    progress_cb(len as u64);
                }
                b"DONE" => {
                    let _ = read_exact_cancellable(&mut src_stream, &mut len_buf, cancel_token).await;
                    tokio::select! {
                        biased;
                        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
                        res = dst_writer.flush() => res?,
                    }

                    let mut raw_dst = dst_writer.into_inner();
                    if known_size.is_some() {
                        let out_bytes = tokio::select! {
                            biased;
                            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
                            res = read_to_end_graceful(&mut raw_dst) => res?,
                        };
                        let out_str = String::from_utf8_lossy(&out_bytes);
                        if out_str.contains("__DE_OK__") {
                            return Ok(total);
                        } else {
                            let cleaned = out_str.trim();
                            return Err(AppError::Sync(if cleaned.is_empty() {
                                format!(
                                    "Cross-device write to '{}' did not complete cleanly",
                                    dst_path
                                )
                            } else {
                                cleaned.to_string()
                            }));
                        }
                    } else {
                        raw_dst.shutdown().await?;
                        let out_bytes = tokio::select! {
                            biased;
                            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
                            res = read_to_end_graceful(&mut raw_dst) => res?,
                        };
                        let out_str = String::from_utf8_lossy(&out_bytes);
                        let cleaned = out_str.trim();
                        if !cleaned.is_empty() {
                            return Err(AppError::Sync(cleaned.to_string()));
                        }
                        return Ok(total);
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
    } else {
        delete_items_quiet(dst_serial, &[dst_path.to_string()], false).await;
    }

    res
}

/// Binary-clean push directly from in-memory bytes over `exec:head -c` (zero temp files).
pub async fn push_bytes_sync(serial: &str, data: &[u8], remote_path: &str, _mode: u32) -> AppResult<()> {
    let cmd = format!(
        "head -c {} > {} 2>&1 && echo __DE_OK__",
        data.len(),
        shell_escape(remote_path)
    );
    let mut stream = open_exec_stream(serial, &cmd).await?;
    if !data.is_empty() {
        stream.write_all(data).await?;
    }
    stream.flush().await?;

    let out_bytes = read_to_end_graceful(&mut stream).await?;
    let out_str = String::from_utf8_lossy(&out_bytes);
    if out_str.contains("__DE_OK__") {
        Ok(())
    } else {
        let cleaned = out_str.trim();
        Err(AppError::Sync(if cleaned.is_empty() {
            format!("Remote write to '{}' did not complete cleanly", remote_path)
        } else {
            cleaned.to_string()
        }))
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

    #[test]
    fn test_tar_ustar_and_pax_headers_and_size() {
        let short_hdr = build_tar_entry_headers("renders/video.mp4", 1024, false, 1_700_000_000);
        assert_eq!(short_hdr.len(), TAR_BLOCK);
        assert_eq!(&short_hdr[257..263], b"ustar\0");
        assert_eq!(short_hdr[156], b'0');

        let long_path = format!("renders/{}/video 日本語.mp4", "a".repeat(110));
        let pax_hdr = build_tar_entry_headers(&long_path, 500, false, 1_700_000_000);
        assert!(pax_hdr.len() >= TAR_BLOCK * 3);
        assert_eq!(pax_hdr.len() % TAR_BLOCK, 0);
        assert_eq!(pax_hdr[156], b'x');

        let dirs = vec!["renders".to_string()];
        let files = vec![
            TarUploadFile {
                local_path: PathBuf::from("a"),
                rel_path: "renders/a.bin".to_string(),
                size: 513,
                mtime: 1_700_000_000,
            },
            TarUploadFile {
                local_path: PathBuf::from("b"),
                rel_path: long_path.clone(),
                size: 500,
                mtime: 1_700_000_000,
            },
        ];
        let expected = build_tar_entry_headers("renders", 0, true, 1_700_000_000).len() as u64
            + build_tar_entry_headers("renders/a.bin", 513, false, 1_700_000_000).len() as u64
            + 1024
            + build_tar_entry_headers(&long_path, 500, false, 1_700_000_000).len() as u64
            + 512
            + 1024;
        assert_eq!(compute_tar_stream_size(&dirs, &files, 1_700_000_000), expected);
    }
}
