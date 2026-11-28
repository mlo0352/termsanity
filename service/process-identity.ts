import { execFileSync } from "node:child_process";
export function windowsProcess(
  pid: number,
): { path: string; command: string; created: string } | undefined {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid < 1)
    return;
  try {
    const script = `$ownedProcess=Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}';if($ownedProcess){[pscustomobject]@{path=$ownedProcess.ExecutablePath;command=$ownedProcess.CommandLine;created=$ownedProcess.CreationDate.ToUniversalTime().ToString('o')}|ConvertTo-Json -Compress}`;
    return JSON.parse(
      execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 5000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ),
    );
  } catch {
    return;
  }
}
