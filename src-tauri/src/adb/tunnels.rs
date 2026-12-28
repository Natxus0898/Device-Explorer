use crate::adb::protocol::{connect_adb, host_command, open_transport, read_hex_prefixed, send_request};
use crate::error::{AppError, AppResult};
use crate::models::TunnelEntry;

/// Parse output of `host:list-forward`: lines of `<serial> <local> <remote>`.
pub fn parse_forward_list(serial: &str, raw: &str) -> Vec<TunnelEntry> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let mut iter = line.split_whitespace();
        if let (Some(dev), Some(local), Some(remote)) = (iter.next(), iter.next(), iter.next()) {
            if dev == serial {
                out.push(TunnelEntry {
                    kind: "forward".to_string(),
                    local: local.to_string(),
                    remote: remote.to_string(),
                });
            }
        }
    }
    out
}

/// Parse output of `reverse:list-forward`: lines of `<serial_or_host> <remote> <local>`.
pub fn parse_reverse_list(raw: &str) -> Vec<TunnelEntry> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let mut iter = line.split_whitespace();
        if let (Some(_dev), Some(remote), Some(local)) = (iter.next(), iter.next(), iter.next()) {
            out.push(TunnelEntry {
                kind: "reverse".to_string(),
                local: local.to_string(),
                remote: remote.to_string(),
            });
        }
    }
    out
}

/// List all active forward and reverse ADB port tunnels for `serial` over native TCP `127.0.0.1:5037`.
pub async fn list_tunnels(serial: &str) -> AppResult<Vec<TunnelEntry>> {
    let fwd_fut = host_command("host:list-forward");
    let rev_fut = async {
        let mut stream = open_transport(serial).await?;
        send_request(&mut stream, "reverse:list-forward").await?;
        read_hex_prefixed(&mut stream).await
    };

    let (fwd_res, rev_res) = tokio::join!(fwd_fut, rev_fut);
    let fwd_raw = fwd_res?;
    let mut entries = parse_forward_list(serial, &fwd_raw);
    if let Ok(rev_raw) = rev_res {
        entries.extend(parse_reverse_list(&rev_raw));
    }

    Ok(entries)
}

/// Add a forward (`local` -> `remote`) or reverse (`remote` -> `local`) ADB tunnel.
pub async fn add_tunnel(serial: &str, kind: &str, local: &str, remote: &str) -> AppResult<()> {
    let local = local.trim();
    let remote = remote.trim();
    if local.is_empty() || remote.is_empty() {
        return Err(AppError::Other(
            "Both local and remote tunnel specs are required".into(),
        ));
    }

    match kind {
        "forward" => {
            let mut stream = connect_adb().await?;
            send_request(
                &mut stream,
                &format!("host-serial:{}:forward:{};{}", serial, local, remote),
            )
            .await
        }
        "reverse" => {
            let mut stream = open_transport(serial).await?;
            send_request(
                &mut stream,
                &format!("reverse:forward:{};{}", remote, local),
            )
            .await
        }
        other => Err(AppError::Other(format!(
            "Unsupported tunnel kind '{}': expected 'forward' or 'reverse'",
            other
        ))),
    }
}

/// Remove a single forward (by local spec) or reverse (by remote spec) ADB tunnel.
pub async fn remove_tunnel(serial: &str, kind: &str, spec: &str) -> AppResult<()> {
    let spec = spec.trim();
    if spec.is_empty() {
        return Err(AppError::Other("Tunnel spec cannot be empty".into()));
    }

    match kind {
        "forward" => {
            let mut stream = connect_adb().await?;
            send_request(
                &mut stream,
                &format!("host-serial:{}:killforward:{}", serial, spec),
            )
            .await
        }
        "reverse" => {
            let mut stream = open_transport(serial).await?;
            send_request(&mut stream, &format!("reverse:killforward:{}", spec)).await
        }
        other => Err(AppError::Other(format!(
            "Unsupported tunnel kind '{}': expected 'forward' or 'reverse'",
            other
        ))),
    }
}

/// Clear all forward or reverse tunnels for `serial`.
pub async fn clear_all_tunnels(serial: &str, kind: &str) -> AppResult<()> {
    match kind {
        "forward" => {
            let mut stream = connect_adb().await?;
            send_request(
                &mut stream,
                &format!("host-serial:{}:killforward-all", serial),
            )
            .await
        }
        "reverse" => {
            let mut stream = open_transport(serial).await?;
            send_request(&mut stream, "reverse:killforward-all").await
        }
        other => Err(AppError::Other(format!(
            "Unsupported tunnel kind '{}': expected 'forward' or 'reverse'",
            other
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_forward_list() {
        let raw = "R5CR1234 tcp:8080 tcp:8080\n\
                   emulator-5554 tcp:9222 localabstract:chrome_devtools_remote\n\
                   R5CR1234 tcp:5000 jdwp:12345\n";
        let res = parse_forward_list("R5CR1234", raw);
        assert_eq!(res.len(), 2);
        assert_eq!(
            res[0],
            TunnelEntry {
                kind: "forward".into(),
                local: "tcp:8080".into(),
                remote: "tcp:8080".into(),
            }
        );
        assert_eq!(
            res.get(1),
            Some(&TunnelEntry {
                kind: "forward".into(),
                local: "tcp:5000".into(),
                remote: "jdwp:12345".into(),
            })
        );
    }

    #[test]
    fn test_parse_reverse_list() {
        let raw = "(reverse) tcp:8081 tcp:8081\n\
                   host-14 tcp:3000 tcp:3001\n";
        let res = parse_reverse_list(raw);
        assert_eq!(res.len(), 2);
        assert_eq!(
            res.first(),
            Some(&TunnelEntry {
                kind: "reverse".into(),
                local: "tcp:8081".into(),
                remote: "tcp:8081".into(),
            })
        );
        assert_eq!(
            res.get(1),
            Some(&TunnelEntry {
                kind: "reverse".into(),
                local: "tcp:3001".into(),
                remote: "tcp:3000".into(),
            })
        );
    }
}
