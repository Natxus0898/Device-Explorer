use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::process::Command;

use crate::error::{AppError, AppResult};

pub const ADB_HOST_ADDR: &str = "127.0.0.1:5037";

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn configure_no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// Connect directly to the local ADB daemon over TCP (zero subprocesses).
/// If the daemon is not running yet, starts it once via `adb start-server` and retries.
pub async fn connect_adb() -> AppResult<TcpStream> {
    match TcpStream::connect(ADB_HOST_ADDR).await {
        Ok(stream) => {
            let _ = stream.set_nodelay(true);
            return Ok(stream);
        }
        Err(_) => {
            start_adb_server().await?;
        }
    }

    let mut last_err = None;
    for _ in 0..10 {
        match TcpStream::connect(ADB_HOST_ADDR).await {
            Ok(stream) => {
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Err(e) => {
                last_err = Some(e);
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        }
    }

    Err(AppError::Adb(format!(
        "Failed to connect to ADB server at {}: {}",
        ADB_HOST_ADDR,
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "unknown error".into())
    )))
}

async fn start_adb_server() -> AppResult<()> {
    let mut cmd = Command::new("adb");
    cmd.arg("start-server");
    configure_no_window(&mut cmd);
    let output = cmd
        .output()
        .await
        .map_err(|e| AppError::Adb(format!("Failed to launch `adb start-server`: {}", e)))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Adb(format!(
            "`adb start-server` failed: {}",
            stderr.trim()
        )));
    }
    Ok(())
}

/// Encode an ADB wire frame: 4-character lowercase hex length prefix + UTF-8 payload.
pub fn encode_frame(payload: &str) -> String {
    format!("{:04x}{}", payload.len(), payload)
}

/// Parse a 4-byte ASCII hex length prefix.
pub fn parse_hex_len(buf: &[u8; 4]) -> AppResult<usize> {
    let s = std::str::from_utf8(buf)
        .map_err(|_| AppError::Adb(format!("Invalid non-UTF8 hex length: {:?}", buf)))?;
    usize::from_str_radix(s, 16)
        .map_err(|e| AppError::Adb(format!("Invalid hex length '{}': {}", s, e)))
}

/// Send a framed ADB request and verify the 4-byte `OKAY` / `FAIL` response.
pub async fn send_request(stream: &mut TcpStream, req: &str) -> AppResult<()> {
    if req.len() > 0xFFFF {
        return Err(AppError::Adb(format!(
            "ADB request exceeds 65535 bytes ({})",
            req.len()
        )));
    }
    let frame = encode_frame(req);
    stream.write_all(frame.as_bytes()).await?;

    let mut status = [0u8; 4];
    stream.read_exact(&mut status).await?;

    match &status {
        b"OKAY" => Ok(()),
        b"FAIL" => {
            let msg = read_hex_prefixed(stream).await.unwrap_or_else(|_| "Unknown ADB error".into());
            Err(AppError::Adb(msg))
        }
        _ => Err(AppError::Adb(format!(
            "Unexpected ADB response status: {:?}",
            String::from_utf8_lossy(&status)
        ))),
    }
}

/// Read a 4-hex-digit length-prefixed UTF-8 payload from the ADB stream.
pub async fn read_hex_prefixed(stream: &mut TcpStream) -> AppResult<String> {
    let mut len_buf = [0u8; 4];
    stream.read_exact(&mut len_buf).await?;
    let len = parse_hex_len(&len_buf)?;
    let mut data = vec![0u8; len];
    if len > 0 {
        stream.read_exact(&mut data).await?;
    }
    Ok(String::from_utf8_lossy(&data).into_owned())
}

/// Execute a `host:*` command and return its hex-prefixed response string.
pub async fn host_command(req: &str) -> AppResult<String> {
    let mut stream = connect_adb().await?;
    send_request(&mut stream, req).await?;
    read_hex_prefixed(&mut stream).await
}

/// Open a TCP stream switched to `host:transport:<serial>`.
pub async fn open_transport(serial: &str) -> AppResult<TcpStream> {
    let mut stream = connect_adb().await?;
    send_request(&mut stream, &format!("host:transport:{}", serial)).await?;
    Ok(stream)
}

/// Open a `shell:<cmd>` stream for a specific device.
pub async fn open_shell_stream(serial: &str, cmd: &str) -> AppResult<TcpStream> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, &format!("shell:{}", cmd)).await?;
    Ok(stream)
}

/// Read all bytes from a stream until EOF, gracefully handling Windows `WSAECONNRESET`
/// (`os error 10054`) which `adbd` / the local ADB server frequently sends on Windows
/// when closing a completed `shell:` or `exec:` stream.
pub async fn read_to_end_graceful(stream: &mut TcpStream) -> AppResult<Vec<u8>> {
    let mut buf = Vec::with_capacity(8192);
    // Allocate read buffer on the heap so async state machines stay tiny on the stack.
    let mut chunk = vec![0u8; 16_384];
    loop {
        match stream.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::ConnectionReset
                        | std::io::ErrorKind::ConnectionAborted
                        | std::io::ErrorKind::BrokenPipe
                        | std::io::ErrorKind::UnexpectedEof
                ) =>
            {
                break;
            }
            Err(e) => return Err(AppError::Io(e)),
        }
    }
    Ok(buf)
}

/// Run a `shell:<cmd>` command over TCP and collect all stdout/stderr output.
pub async fn run_shell_raw(serial: &str, cmd: &str) -> AppResult<String> {
    let mut stream = open_shell_stream(serial, cmd).await?;
    let buf = read_to_end_graceful(&mut stream).await?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Open an `exec:<cmd>` stream (binary-clean, no PTY CR/LF mangling — equivalent to `adb exec-out`).
pub async fn open_exec_stream(serial: &str, cmd: &str) -> AppResult<TcpStream> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, &format!("exec:{}", cmd)).await?;
    Ok(stream)
}

/// Run an `exec:<cmd>` command over TCP and return raw binary bytes (e.g. `screencap -p`).
pub async fn run_exec_bytes(serial: &str, cmd: &str) -> AppResult<Vec<u8>> {
    let mut stream = open_exec_stream(serial, cmd).await?;
    read_to_end_graceful(&mut stream).await
}

/// Open a binary `sync:` stream for a specific device.
pub async fn open_sync_stream(serial: &str) -> AppResult<TcpStream> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, "sync:").await?;
    Ok(stream)
}

/// Invoke the `root:` ADB service on a device and return its response text.
pub async fn run_root_service(serial: &str) -> AppResult<String> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, "root:").await?;
    let buf = read_to_end_graceful(&mut stream).await?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Invoke a reboot service (`reboot:`, `reboot:recovery`, `reboot:bootloader`, etc.).
pub async fn run_reboot_service(serial: &str, target: &str) -> AppResult<()> {
    let mut stream = open_transport(serial).await?;
    let service = if target.is_empty() || target == "normal" {
        "reboot:".to_string()
    } else {
        format!("reboot:{}", target)
    };
    send_request(&mut stream, &service).await?;
    Ok(())
}

/// Enable TCP/IP ADB mode on port (e.g. 5555) via `tcpip:<port>`.
pub async fn run_tcpip_service(serial: &str, port: u16) -> AppResult<String> {
    let mut stream = open_transport(serial).await?;
    send_request(&mut stream, &format!("tcpip:{}", port)).await?;
    let buf = read_to_end_graceful(&mut stream).await?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Connect to a wireless ADB device (`host:connect:<addr>`).
pub async fn host_connect(addr: &str) -> AppResult<String> {
    let resp = host_command(&format!("host:connect:{}", addr.trim())).await?;
    let lower = resp.to_lowercase();
    if lower.contains("cannot connect")
        || lower.contains("failed to connect")
        || lower.contains("unable to connect")
        || lower.contains("bad port")
        || lower.contains("empty host")
    {
        return Err(AppError::Adb(resp));
    }
    Ok(resp)
}

/// Pair with a wireless ADB device (`host:pair:<pairing_code>:<addr>`).
pub async fn host_pair(addr: &str, pairing_code: &str) -> AppResult<String> {
    let resp = host_command(&format!(
        "host:pair:{}:{}",
        pairing_code.trim(),
        addr.trim()
    ))
    .await?;
    let lower = resp.to_lowercase();
    if lower.contains("failed") || lower.contains("cannot") || lower.contains("invalid") {
        return Err(AppError::Adb(resp));
    }
    Ok(resp)
}

/// Query mDNS-discovered ADB wireless services (`host:mdns:services`).
pub async fn host_mdns_services() -> AppResult<String> {
    host_command("host:mdns:services").await
}

/// Disconnect a wireless ADB device (`host:disconnect:<addr>`).
pub async fn host_disconnect(addr: &str) -> AppResult<String> {
    host_command(&format!("host:disconnect:{}", addr.trim())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_frame() {
        assert_eq!(encode_frame("host:devices-l"), "000ehost:devices-l");
        assert_eq!(encode_frame("sync:"), "0005sync:");
        assert_eq!(encode_frame(""), "0000");
    }

    #[test]
    fn test_parse_hex_len() {
        assert_eq!(parse_hex_len(b"000e").unwrap(), 14);
        assert_eq!(parse_hex_len(b"00ff").unwrap(), 255);
        assert_eq!(parse_hex_len(b"1000").unwrap(), 4096);
        assert!(parse_hex_len(b"zzzz").is_err());
    }
}
