#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    fs,
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
#[cfg(not(debug_assertions))]
static RUNTIME_ZIP: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/runtime.zip"));
#[cfg(not(debug_assertions))]
static RUNTIME_MANIFEST: &str = include_str!(concat!(env!("OUT_DIR"), "/runtime-manifest.json"));
mod runtime_integrity;
mod startup;
use startup::{healthy, shutdown_old_service};
static BOOTSTRAP_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn data_dir() -> PathBuf {
    #[cfg(feature = "updater-test")]
    if let Some(path) = option_env!("TERMSANITY_UPDATE_TEST_DATA") {
        return PathBuf::from(path);
    }
    let args: Vec<_> = std::env::args_os().collect();
    if let Some(pair) = args.windows(2).find(|p| p[0] == "--data") {
        return PathBuf::from(&pair[1]);
    }
    std::env::var_os("TERMSANITY_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("TermSanity")
        })
}
#[cfg(debug_assertions)]
fn runtime() -> Result<PathBuf, String> {
    Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("runtime"))
}

#[cfg(not(debug_assertions))]
fn runtime() -> Result<PathBuf, String> {
    let base = data_dir().join("runtime");
    let target = base.join(env!("TERMSANITY_RUNTIME_ID"));
    if target.join(".ready").is_file() && runtime_integrity::valid(&target, RUNTIME_MANIFEST) {
        return Ok(target);
    }
    // A repaired copy can coexist with a damaged cache still used by detached
    // hosts. Never overwrite or delete a runtime beneath a running process.
    if let Ok(entries) = fs::read_dir(&base) {
        let prefix = format!("{}-repair-", env!("TERMSANITY_RUNTIME_ID"));
        for entry in entries.flatten().take(1000) {
            if entry.file_name().to_string_lossy().starts_with(&prefix)
                && entry.path().join(".ready").is_file()
                && runtime_integrity::valid(&entry.path(), RUNTIME_MANIFEST)
            {
                return Ok(entry.path());
            }
        }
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
    if !runtime_integrity::valid(&temp, RUNTIME_MANIFEST) {
        return Err(
            "The extracted runtime did not pass its integrity check. Download TermSanity again."
                .into(),
        );
    }
    fs::write(temp.join(".ready"), b"ok")
        .map_err(|e| format!("Could not finish TermSanity's runtime: {e}"))?;
    if target.exists() {
        if target.join(".ready").is_file() && runtime_integrity::valid(&target, RUNTIME_MANIFEST) {
            let _ = fs::remove_dir_all(&temp);
            return Ok(target);
        }
        let repair = base.join(format!(
            "{}-repair-{}-{}",
            env!("TERMSANITY_RUNTIME_ID"),
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        ));
        fs::rename(&temp, &repair)
            .map_err(|e| format!("Could not activate the repaired runtime: {e}"))?;
        return Ok(repair);
    }
    match fs::rename(&temp, &target) {
        Ok(()) => Ok(target),
        Err(_)
            if target.join(".ready").is_file()
                && runtime_integrity::valid(&target, RUNTIME_MANIFEST) =>
        {
            let _ = fs::remove_dir_all(&temp);
            Ok(target)
        }
        Err(error) => Err(format!("Could not activate TermSanity's runtime: {error}")),
    }
}
static INSTALL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static INSTALL_DONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn managed_install() -> Result<Option<PathBuf>, String> {
    #[cfg(debug_assertions)]
    {
        return Ok(None);
    }
    #[cfg(not(debug_assertions))]
    {
        use std::io::Write;
        use std::sync::atomic::Ordering;
        let _guard = INSTALL_LOCK
            .lock()
            .map_err(|_| "App installation failed; reopen the download.".to_owned())?;
        if INSTALL_DONE.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let args: Vec<_> = std::env::args_os().collect();
        let default =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("TermSanity");
        let custom = std::env::var_os("TERMSANITY_DATA").is_some() || data_dir() != default;
        if args.iter().any(|a| a == "--portable")
            || (custom && !args.iter().any(|a| a == "--managed"))
        {
            return Ok(None);
        }
        let source = std::env::current_exe().map_err(|e| e.to_string())?;
        let root = runtime()?;
        let mut command = Command::new(root.join("node.exe"));
        command
            .arg(root.join("service.cjs"))
            .arg("--install-app")
            .arg("--data")
            .arg(data_dir())
            .current_dir(data_dir())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|e| format!("Could not prepare this app version: {e}"))?;
        let body = serde_json::json!({"source":source,"version":env!("CARGO_PKG_VERSION"),"data":data_dir()});
        child
            .stdin
            .take()
            .ok_or("Could not contact the app installer.")?
            .write_all(body.to_string().as_bytes())
            .map_err(|e| e.to_string())?;
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        let result: serde_json::Value = serde_json::from_slice(&output.stdout).map_err(|_| {
            "The app installer did not finish correctly. Retry connection.".to_owned()
        })?;
        if !output.status.success() || result["ok"] != true {
            return Err(result["error"]
                .as_str()
                .unwrap_or("The app installation could not finish. Retry shortly.")
                .to_owned());
        }
        INSTALL_DONE.store(true, Ordering::SeqCst);
        if result["handoff"] == true {
            let target = result["executable"]
                .as_str()
                .ok_or("Missing installed app path.")?;
            if PathBuf::from(target) != data_dir().join("termsanity.exe") {
                return Err("Unexpected installed app path.".into());
            }
            return Ok(Some(PathBuf::from(target)));
        }
        Ok(None)
    }
}
fn launch_managed(target: PathBuf) -> Result<(), String> {
    let mut command = Command::new(target);
    command
        .args(std::env::args_os().skip(1))
        .current_dir(data_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
        .spawn()
        .map_err(|e| format!("Could not open the installed app: {e}"))?;
    Ok(())
}
fn launch_service(root: &std::path::Path) -> Result<(), String> {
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
struct StartupGuard(fs::File);
impl Drop for StartupGuard {
    fn drop(&mut self) {
        // Explicitly unlock before closing: child processes or duplicated handles
        // must never extend ownership of a completed startup operation.
        let _ = self.0.unlock();
    }
}
fn startup_lock() -> Result<StartupGuard, String> {
    fs::create_dir_all(data_dir()).map_err(|e| e.to_string())?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(data_dir().join("bootstrap.guard"))
        .map_err(|e| e.to_string())?;
    for _ in 0..600 {
        match lock.try_lock() {
            Ok(()) => return Ok(StartupGuard(lock)),
            Err(std::fs::TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => return Err(format!("Could not coordinate workspace startup: {error}")),
        }
    }
    Err("TermSanity is still starting in another process. Retry connection shortly.".into())
}
fn startup_log(message: &str) {
    use std::io::Write;
    let dir = data_dir();
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("startup.log"))
    {
        let _ = writeln!(file, "{message}");
    }
}
fn ensure_service() -> Result<serde_json::Value, String> {
    let _process_guard = BOOTSTRAP_LOCK
        .lock()
        .map_err(|_| "The startup coordinator failed. Reopen the application.".to_owned())?;
    let _guard = startup_lock()?;
    refresh_autostart();
    // Verify even when a controller is healthy: a .ready marker alone does
    // not prove that the runtime survived a disk error or interrupted write.
    let root = runtime()?;
    let same_runtime = |v: &serde_json::Value| {
        #[cfg(debug_assertions)]
        {
            let _ = v;
            true
        }
        #[cfg(not(debug_assertions))]
        {
            v["runtimeRoot"]
                .as_str()
                .and_then(|p| fs::canonicalize(p).ok())
                == fs::canonicalize(&root).ok()
        }
    };
    let file = data_dir().join("service.json");
    let read = || {
        fs::read_to_string(&file)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
    };
    if let Some(v) = read() {
        if healthy(&v) {
            if let (Some(version), Ok(current)) = (
                v["version"].as_str(),
                semver::Version::parse(env!("CARGO_PKG_VERSION")),
            ) {
                if semver::Version::parse(version).is_ok_and(|version| version > current) {
                    return Err("A newer TermSanity service is already running. Open the current app from the Start menu.".into());
                }
            }
            if v["version"].as_str() == Some(env!("CARGO_PKG_VERSION")) && same_runtime(&v) {
                return Ok(v);
            }
            startup_log(&format!(
                "Replacing service {} (PID {}).",
                v["version"].as_str().unwrap_or("unknown"),
                v["pid"]
            ));
            shutdown_old_service(&v)?;
        }
    }
    startup_log("Starting the bundled background service.");
    launch_service(&root)?;
    for attempt in 0..100 {
        std::thread::sleep(Duration::from_millis(150));
        if let Some(v) = read() {
            if v["version"].as_str() == Some(env!("CARGO_PKG_VERSION"))
                && same_runtime(&v)
                && healthy(&v)
            {
                return Ok(v);
            }
        }
        // A controller can close its HTTP listener just before its supervisor
        // releases ownership. An early new supervisor then exits cleanly because
        // the old lock still exists. Retry the launch; supervisor/controller
        // locks prevent duplicate owners. Never delete locks or kill their PIDs.
        if [10, 30, 60].contains(&attempt) {
            startup_log("Retrying background launch after startup handoff.");
            launch_service(&root)?;
        }
    }
    Err(format!(
        "The service did not start. Check {}",
        data_dir().join("controller.log").display()
    ))
}
#[tauri::command]
async fn bootstrap(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(target) = managed_install()? {
            launch_managed(target)?;
            app.exit(0);
            return Err("Opening the updated app…".into());
        }
        let result = ensure_service();
        if let Err(error) = &result {
            startup_log(error);
        }
        result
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
fn reveal_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(path);
    if !p.exists() {
        return Err("This file is no longer available".into());
    }
    open::that(if p.is_dir() {
        p
    } else {
        p.parent().ok_or("No parent folder")?.to_path_buf()
    })
    .map_err(|e| e.to_string())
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
fn refresh_autostart() {
    // Isolated test/custom data must never change the signed-in user's login entry.
    let default =
        PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("TermSanity");
    if std::env::var_os("TERMSANITY_DATA").is_some()
        || fs::canonicalize(data_dir()).ok() != fs::canonicalize(default).ok()
    {
        return;
    }
    if autostart_status() {
        if let Err(error) = set_autostart(true) {
            startup_log(&format!("Could not refresh login startup: {error}"));
        }
    }
}
#[tauri::command]
fn set_autostart(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut c = Command::new("reg.exe");
        let path = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let cmd = startup::autostart_command(&exe, &data_dir());
            // The installed GUI-subsystem executable is a stable windowless launcher.
            // It verifies/extracts its own current runtime, rather than pinning cached Node.
            c.args([
                "add",
                path,
                "/v",
                "TermSanityService",
                "/t",
                "REG_SZ",
                "/d",
                &cmd,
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
        let _ = enabled;
        Err("Autostart is implemented for Windows".into())
    }
}
#[tauri::command]
fn update_channel(app: tauri::AppHandle) -> serde_json::Value {
    let config = app.config();
    let updater = config.plugins.0.get("updater");
    let configured = updater
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .is_some_and(|v| !v.is_empty())
        && updater
            .and_then(|v| v.get("endpoints"))
            .and_then(|v| v.as_array())
            .is_some_and(|v| !v.is_empty());
    serde_json::json!({"version":app.package_info().version.to_string(),"configured":configured,"endpoint":updater.and_then(|v|v.get("endpoints")).and_then(|v|v.get(0))})
}
fn main() {
    let default_panic = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        startup_log(&format!("Desktop failure: {info}"));
        default_panic(info);
    }));
    if std::env::args_os().any(|arg| arg == "--background") {
        match managed_install() {
            Ok(Some(target)) => {
                if let Err(error) = launch_managed(target) {
                    startup_log(&error);
                    std::process::exit(1);
                }
                return;
            }
            Ok(None) => {}
            Err(error) => {
                startup_log(&error);
                std::process::exit(1);
            }
        }
        if let Err(error) = ensure_service() {
            startup_log(&error);
            std::process::exit(1);
        }
        return;
    }
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            new_window,
            window_identity,
            focus_self,
            open_external,
            reveal_path,
            autostart_status,
            set_autostart,
            update_channel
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
        .run(tauri::generate_context!());
    if let Err(error) = result {
        startup_log(&format!("Could not start the desktop UI: {error}"));
        std::process::exit(1);
    }
}
