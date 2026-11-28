use serde_json::Value;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

#[derive(Debug)]
pub struct RpcError {
    status: Option<u16>,
    message: String,
}
impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl From<std::io::Error> for RpcError {
    fn from(error: std::io::Error) -> Self {
        Self {
            status: None,
            message: format!("Could not contact the local service: {error}"),
        }
    }
}
impl RpcError {
    fn invalid(message: &str) -> Self {
        Self {
            status: None,
            message: message.into(),
        }
    }
    fn unknown_operation(&self) -> bool {
        self.status == Some(404) && self.message == "Unknown operation"
    }
}

fn address(v: &Value) -> Result<(SocketAddr, &str), RpcError> {
    let port = v["port"]
        .as_u64()
        .filter(|p| *p > 0 && *p <= 65535)
        .ok_or_else(|| RpcError::invalid("The local service has an invalid port."))?;
    let token = v["token"]
        .as_str()
        .filter(|t| t.len() == 64 && t.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or_else(|| RpcError::invalid("The local service has an invalid credential."))?;
    Ok((format!("127.0.0.1:{port}").parse().unwrap(), token))
}
pub fn healthy(v: &Value) -> bool {
    let Ok((addr, token)) = address(v) else {
        return false;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!("GET /health HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut response = String::new();
    if stream.take(65537).read_to_string(&mut response).is_err() {
        return false;
    }
    let Some((headers, body)) = response.split_once("\r\n\r\n") else {
        return false;
    };
    headers.split_whitespace().nth(1) == Some("200")
        && serde_json::from_str::<Value>(body)
            .ok()
            .is_some_and(|v| v["ok"] == true)
}

fn response(raw: &str) -> Result<Value, RpcError> {
    let (headers, body) = raw
        .split_once("\r\n\r\n")
        .ok_or_else(|| RpcError::invalid("The local service returned an incomplete response."))?;
    let status = headers
        .split_whitespace()
        .nth(1)
        .and_then(|v| v.parse::<u16>().ok())
        .ok_or_else(|| RpcError::invalid("The local service returned an invalid HTTP response."))?;
    let json: Value = serde_json::from_str(body)
        .map_err(|_| RpcError::invalid("The local service returned an unreadable response."))?;
    if status != 200 {
        return Err(RpcError {
            status: Some(status),
            message: json["error"]
                .as_str()
                .unwrap_or("The local service could not prepare for replacement.")
                .to_owned(),
        });
    }
    json.get("result")
        .cloned()
        .ok_or_else(|| RpcError::invalid("The local service returned no result."))
}
pub fn controller_rpc(v: &Value, method: &str) -> Result<Value, RpcError> {
    let (addr, token) = address(v)?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(1))?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let body = serde_json::json!({"method":method,"params":{}}).to_string();
    // HTTP/1.0 keeps JSON close-delimited, including responses from old Node services.
    let request = format!("POST /rpc HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    stream.write_all(request.as_bytes())?;
    let mut raw = String::new();
    stream.take(8 * 1024 * 1024 + 1).read_to_string(&mut raw)?;
    if raw.len() > 8 * 1024 * 1024 {
        return Err(RpcError::invalid(
            "The local service response is too large to verify safely.",
        ));
    }
    response(&raw)
}

fn legacy_idle(snapshot: &Value) -> Result<(), String> {
    // Known early controllers have no test runner/browser ownership. Require
    // their complete work inventory, rather than treating missing data as idle.
    for key in ["sessions", "agents", "tasks"] {
        if !snapshot[key].is_array() {
            return Err(
                "Could not verify the older service's active work. It has been left running."
                    .into(),
            );
        }
    }
    if snapshot["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["status"] == "running")
        || snapshot["agents"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["state"] == "working")
    {
        return Err("An agent task is still running in the older service. Finish or stop it before upgrading; terminals have been left running.".into());
    }
    for key in ["browsers", "testRuns"] {
        if let Some(values) = snapshot.get(key) {
            let rows = values
                .as_array()
                .ok_or("Could not verify the older service's active work.")?;
            if rows
                .iter()
                .any(|r| r["state"] == "running" || r["state"] == "starting")
            {
                return Err("Finish or stop browser panes and project tests before upgrading; terminals have been left running.".into());
            }
        }
    }
    Ok(())
}
fn known_legacy(version: &str) -> bool {
    version
        .strip_prefix("0.1.")
        .and_then(|v| v.parse::<u32>().ok())
        .is_some_and(|patch| patch <= 6)
}
fn prepare_with(
    version: &str,
    mut rpc: impl FnMut(&str) -> Result<Value, RpcError>,
) -> Result<(), String> {
    match rpc("update.prepare") {
        Ok(_) => Ok(()),
        Err(error) if error.unknown_operation() && known_legacy(version) => {
            let snapshot = rpc("snapshot").map_err(|e| e.to_string())?;
            legacy_idle(&snapshot)?;
            let backup = rpc("backup").map_err(|e| format!("Could not back up the older workspace: {e}"))?;
            if !backup.as_str().is_some_and(|s| !s.is_empty()) {
                return Err("The older service did not confirm a workspace backup. It has been left running.".into());
            }
            // Recheck after the online backup; never stop work that started during it.
            legacy_idle(&rpc("snapshot").map_err(|e| e.to_string())?)
        }
        Err(error) if error.unknown_operation() => Err(format!(
            "Service {version} does not support automatic upgrade preparation. Its work has been left running; open the matching app to back up and stop that service."
        )),
        Err(error) => Err(error.to_string()),
    }
}
pub fn shutdown_old_service(v: &Value) -> Result<(), String> {
    prepare_with(v["version"].as_str().unwrap_or("unknown"), |method| {
        controller_rpc(v, method)
    })?;
    controller_rpc(v, "service.shutdown").map_err(|e| e.to_string())?;
    // Detached ConPTY hosts retain their processes; no PID or process-name kills.
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(100));
        if !healthy(v) {
            std::thread::sleep(Duration::from_millis(300));
            return Ok(());
        }
    }
    Err("The previous service is still shutting down; retry shortly.".into())
}
pub fn autostart_command(exe: &std::path::Path, data: &std::path::Path) -> String {
    format!(
        "\"{}\" --background --data \"{}\"",
        exe.display(),
        data.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn unknown() -> RpcError {
        RpcError {
            status: Some(404),
            message: "Unknown operation".into(),
        }
    }
    fn idle() -> Value {
        json!({"sessions":[{"state":"running","pid":123}],"agents":[],"tasks":[]})
    }
    #[test]
    fn upgrades_real_legacy_protocol_with_backup_and_a_second_inventory() {
        let mut calls = vec![];
        prepare_with("0.1.6", |m| {
            calls.push(m.to_owned());
            match m {
                "update.prepare" => Err(unknown()),
                "snapshot" => Ok(idle()),
                "backup" => Ok(json!("backup.sqlite")),
                _ => panic!(),
            }
        })
        .unwrap();
        assert_eq!(calls, ["update.prepare", "snapshot", "backup", "snapshot"]);
    }
    #[test]
    fn legacy_work_and_missing_inventory_block_replacement() {
        for snapshot in [
            json!({}),
            json!({"sessions":[],"agents":[],"tasks":[{"status":"running"}]}),
            json!({"sessions":[],"agents":[{"state":"working"}],"tasks":[]}),
            json!({"sessions":[],"agents":[],"tasks":[],"browsers":[{"state":"starting"}]}),
        ] {
            assert!(legacy_idle(&snapshot).is_err());
        }
    }
    #[test]
    fn backup_failures_and_work_started_during_backup_block_replacement() {
        for bad in [true, false] {
            let mut snapshots = 0;
            let result = prepare_with("0.1.6", |m| match m {
                "update.prepare" => Err(unknown()),
                "backup" => {
                    if bad {
                        Err(RpcError::invalid("disk full"))
                    } else {
                        Ok(json!("backup.sqlite"))
                    }
                }
                "snapshot" => {
                    snapshots += 1;
                    let mut s = idle();
                    if snapshots > 1 {
                        s["tasks"] = json!([{"status":"running"}]);
                    }
                    Ok(s)
                }
                _ => panic!(),
            });
            assert!(result.is_err());
        }
    }
    #[test]
    fn modern_denials_and_unknown_protocols_do_not_bypass_preflight() {
        for version in ["0.1.7", "0.2.13", "unknown"] {
            let mut calls = 0;
            assert!(prepare_with(version, |_| {
                calls += 1;
                Err(unknown())
            })
            .is_err());
            assert_eq!(calls, 1);
        }
        assert_eq!(
            prepare_with("0.1.6", |_| Err(RpcError {
                status: Some(400),
                message: "Stop project tests before installing the update.".into()
            }))
            .unwrap_err(),
            "Stop project tests before installing the update."
        );
    }
    #[test]
    fn http_versions_and_specific_errors_are_preserved() {
        for protocol in ["HTTP/1.0", "HTTP/1.1"] {
            assert_eq!(
                response(&format!("{protocol} 200 OK\r\n\r\n{{\"result\":true}}")).unwrap(),
                true
            );
        }
        assert!(
            response("HTTP/1.1 404 Not Found\r\n\r\n{\"error\":\"Unknown operation\"}")
                .unwrap_err()
                .unknown_operation()
        );
        assert!(
            response("HTTP/1.1 401 Unauthorized\r\n\r\n{\"error\":\"Unknown operation\"}")
                .unwrap_err()
                .unknown_operation()
                == false
        );
        assert!(response("HTTP/1.1 200 OK\r\n\r\n{}").is_err());
    }
    #[test]
    fn login_command_uses_the_executable_and_quotes_paths_with_spaces() {
        assert_eq!(
            autostart_command(
                std::path::Path::new("C:/Some Folder/TermSanity.exe"),
                std::path::Path::new("C:/User Data/TermSanity")
            ),
            "\"C:/Some Folder/TermSanity.exe\" --background --data \"C:/User Data/TermSanity\""
        );
    }
}
