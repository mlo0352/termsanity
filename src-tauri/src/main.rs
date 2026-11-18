#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
#[cfg(not(debug_assertions))]
static RUNTIME_ZIP: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/runtime.zip"));

fn data_dir() -> PathBuf {
    std::env::var_os("TERMSANITY_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("TermSanity")
        })
}
#[cfg(debug_assertions)]
fn runtime(_app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("runtime"))
}

#[cfg(not(debug_assertions))]
fn runtime(_app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = data_dir().join("runtime");
    let target = base.join(env!("TERMSANITY_RUNTIME_ID"));
    if target.join(".ready").is_file() {
        return Ok(target);
    }
    fs::create_dir_all(&base)
        .map_err(|e| format!("Could not prepare TermSanity's runtime folder: {e}"))?;
    let temp = base.join(format!(
        ".{}-{}",
        env!("TERMSANITY_RUNTIME_ID"),
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&temp);
    fs::create_dir_all(&temp)
        .map_err(|e| format!("Could not create TermSanity's runtime folder: {e}"))?;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(RUNTIME_ZIP))
        .map_err(|e| format!("Could not read the embedded TermSanity runtime: {e}"))?;
    archive
        .extract(&temp)
        .map_err(|e| format!("Could not unpack TermSanity's runtime: {e}"))?;
    fs::write(temp.join(".ready"), b"ok")
        .map_err(|e| format!("Could not finish TermSanity's runtime: {e}"))?;
    if target.exists() {
        if target.join(".ready").is_file() {
            let _ = fs::remove_dir_all(&temp);
            return Ok(target);
        }
        fs::remove_dir_all(&target)
            .map_err(|e| format!("Could not replace TermSanity's runtime: {e}"))?;
    }
    match fs::rename(&temp, &target) {
        Ok(()) => Ok(target),
        Err(_) if target.join(".ready").is_file() => {
            let _ = fs::remove_dir_all(&temp);
            Ok(target)
        }
        Err(error) => Err(format!("Could not activate TermSanity's runtime: {error}")),
    }
}
fn healthy(v: &serde_json::Value) -> bool {
    let Some(port) = v["port"].as_u64() else {
        return false;
    };
    let Some(token) = v["token"].as_str() else {
        return false;
    };
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    if let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
        let req=format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n");
        if stream.write_all(req.as_bytes()).is_err() {
            return false;
        }
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        return response.contains("200 OK") && response.contains("\"ok\":true");
    }
    false
}
fn launch_service(app: &tauri::AppHandle) -> Result<(), String> {
    let root = runtime(app)?;
    let dir = data_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("supervisor.log"))
        .map_err(|e| e.to_string())?;
    let mut cmd = Command::new(root.join("node.exe"));
    cmd.arg(root.join("service.cjs"))
        .arg("--supervisor")
        .arg("--data")
        .arg(&dir)
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000 | 0x00000200 | 0x00000008);
    cmd.spawn()
        .map_err(|e| format!("Could not start background runtime: {e}"))?;
    Ok(())
}
fn shutdown_old_service(v: &serde_json::Value) -> Result<(), String> {
    let port = v["port"].as_u64().ok_or("Missing controller port")?;
    let token = v["token"].as_str().ok_or("Missing controller credential")?;
    let addr: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .map_err(|e| format!("Invalid controller address: {e}"))?;
    let mut stream =
        TcpStream::connect_timeout(&addr, Duration::from_secs(1)).map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .map_err(|e| e.to_string())?;
    let body = r#"{"method":"service.shutdown","params":{}}"#;
    let request = format!("POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    stream
        .write_all(request.as_bytes())
        .map_err(|e| e.to_string())?;
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .map_err(|e| e.to_string())?;
    if !response.contains("200 OK") {
        return Err("The previous controller could not shut down for the update".into());
    }
    // Only the controller/supervisor exit. Detached ConPTY hosts retain their processes.
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(100));
        if !healthy(v) {
            std::thread::sleep(Duration::from_millis(300));
            return Ok(());
        }
    }
    Err("The previous controller is still shutting down; retry shortly".into())
}
#[tauri::command]
async fn bootstrap(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = data_dir().join("service.json");
        let read = || {
            fs::read_to_string(&file)
                .ok()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        };
        if let Some(v) = read() {
            if healthy(&v) {
                if v["version"].as_str() == Some(env!("CARGO_PKG_VERSION")) {
                    return Ok(v);
                }
                shutdown_old_service(&v)?;
            }
        }
        launch_service(&app)?;
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(150));
            if let Some(v) = read() {
                if v["version"].as_str() == Some(env!("CARGO_PKG_VERSION")) && healthy(&v) {
                    return Ok(v);
                }
            }
        }
        Err(format!(
            "The service did not start. Check {}",
            data_dir().join("controller.log").display()
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn new_window(
    app: tauri::AppHandle,
    project_id: String,
    pane_id: String,
) -> Result<(), String> {
    if ![&project_id, &pane_id]
        .iter()
        .all(|s| s.chars().all(|c| c.is_ascii_hexdigit() || c == '-') && s.len() == 36)
    {
        return Err("Invalid workspace identity".into());
    }
    let label = format!("pane-{pane_id}");
    if let Some(window) = app.get_webview_window(&label) {
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(
        &app,
        label,
        WebviewUrl::App(format!("index.html?project={project_id}&pane={pane_id}").into()),
    )
    .title("TermSanity · Pane")
    .inner_size(1000.0, 720.0)
    .min_inner_size(800.0, 580.0)
    .decorations(false)
    .disable_drag_drop_handler()
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Only http and https links can be opened".into());
    }
    open::that(url).map_err(|e| e.to_string())
}
#[tauri::command]
fn window_identity(window: tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    #[cfg(windows)]
    let handle = window.hwnd().map_err(|e| e.to_string())?.0 as usize as u64;
    #[cfg(not(windows))]
    let handle = 0u64;
    Ok(serde_json::json!({"id":window.label(),"pid":std::process::id(),"handle":handle}))
}
#[tauri::command]
fn focus_self(window: tauri::WebviewWindow) -> Result<(), String> {
    window.show().map_err(|e| e.to_string())?;
    window.unminimize().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}
#[tauri::command]
fn autostart_status() -> bool {
    #[cfg(windows)]
    {
        let mut c = Command::new("reg.exe");
        c.args([
            "query",
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            "/v",
            "TermSanityService",
        ]);
        c.creation_flags(0x08000000);
        return c
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    {
        false
    }
}
#[tauri::command]
fn set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut c = Command::new("reg.exe");
        let path = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
        if enabled {
            let root = runtime(&app)?;
            let cmd = format!(
                "\"{}\" \"{}\" --supervisor --data \"{}\"",
                root.join("node.exe").display(),
                root.join("service.cjs").display(),
                data_dir().display()
            );
            // wscript provides a windowless login launch; Node itself is a console executable.
            let vbs = data_dir().join("autostart.vbs");
            fs::create_dir_all(data_dir()).map_err(|e| e.to_string())?;
            fs::write(
                &vbs,
                format!(
                    "CreateObject(\"WScript.Shell\").Run \"{}\", 0, False\r\n",
                    cmd.replace('"', "\"\"")
                ),
            )
            .map_err(|e| e.to_string())?;
            c.args([
                "add",
                path,
                "/v",
                "TermSanityService",
                "/t",
                "REG_SZ",
                "/d",
                &format!("wscript.exe \"{}\"", vbs.display()),
                "/f",
            ]);
        } else {
            c.args(["delete", path, "/v", "TermSanityService", "/f"]);
        }
        c.creation_flags(0x08000000);
        let out = c.output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).into_owned());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, enabled);
        Err("Autostart is implemented for Windows".into())
    }
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            new_window,
            window_identity,
            focus_self,
            open_external,
            autostart_status,
            set_autostart
        ])
        .setup(|app| {
            use tauri::{
                menu::{Menu, MenuItem},
                tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
            };
            let show = MenuItem::with_id(app, "show", "Open TermSanity", true, None::<&str>)?;
            let quit =
                MenuItem::with_id(app, "quit", "Quit UI (keep terminals)", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("TermSanity · terminals run independently")
                .menu(&menu)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = e
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;
            // Window-state restores position; clamp windows if a saved monitor is disconnected.
            if let Some(w) = app.get_webview_window("main") {
                if let (Ok(pos), Ok(monitors)) = (w.outer_position(), w.available_monitors()) {
                    if !monitors.iter().any(|m| {
                        let p = m.position();
                        let s = m.size();
                        pos.x + 100 > p.x
                            && pos.y + 50 > p.y
                            && pos.x < p.x + s.width as i32
                            && pos.y < p.y + s.height as i32
                    }) {
                        let _ = w.center();
                    }
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("TermSanity desktop failed");
}
