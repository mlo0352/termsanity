import { spawn } from "node:child_process";
import { extname } from "node:path";

const APP_ID =
  "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

function run(script: string) {
  if (process.platform !== "win32") return;
  try {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        script,
      ],
      { windowsHide: true, stdio: "ignore", detached: true },
    );
    child.on("error", () => {});
    child.unref();
  } catch {
    // Notifications are best-effort; never break the workspace over one.
  }
}

function xml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Show a real Windows toast for an event that needs a human. */
export function toast(title: string, body: string) {
  const safeTitle = xml(title.slice(0, 120));
  const safeBody = xml(body.slice(0, 400));
  run(`
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType=WindowsRuntime] > $null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${safeTitle}</text><text>${safeBody}</text></binding></visual></toast>')
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP_ID}').Show($toast)
`);
}

/** Play the default chime, or an audio file the user chose. */
export function playSound(path?: string) {
  if (!path) {
    run(`[System.Media.SystemSounds]::Asterisk.Play()`);
    return;
  }
  const safe = path.replace(/'/g, "''");
  if (extname(path).toLowerCase() === ".wav") {
    run(`(New-Object System.Media.SoundPlayer -ArgumentList '${safe}').PlaySync()`);
    return;
  }
  run(`
$player = New-Object -ComObject WMPlayer.OCX
$player.URL = '${safe}'
$player.controls.play()
Start-Sleep -Seconds 4
$player.close()
`);
}
