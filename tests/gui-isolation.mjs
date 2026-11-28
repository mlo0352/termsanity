import { execFileSync } from "node:child_process";
import { join } from "node:path";
export function requireGuiIsolation({ physicalInput = false } = {}) {
  if (
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.CI &&
    process.env.RUNNER_ENVIRONMENT === "github-hosted"
  )
    return;
  const desktop = process.env.TERMSANITY_TEST_DESKTOP;
  if (
    !physicalInput &&
    process.platform === "win32" &&
    desktop?.startsWith("TermSanityTests")
  ) {
    const script = `Add-Type -TypeDefinition 'using System;using System.Text;using System.Runtime.InteropServices;public static class TestDesktop{[DllImport("kernel32.dll")]public static extern uint GetCurrentThreadId();[DllImport("user32.dll")]public static extern IntPtr GetThreadDesktop(uint id);[DllImport("user32.dll")]public static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);[DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern bool GetUserObjectInformation(IntPtr h,int i,StringBuilder b,int n,out int used);[DllImport("user32.dll")]public static extern bool CloseDesktop(IntPtr h);public static string Name(IntPtr h){var b=new StringBuilder(512);int used;if(h==IntPtr.Zero||!GetUserObjectInformation(h,2,b,1024,out used))throw new Exception("Desktop could not be verified");return b.ToString();}}';$inputDesk=[TestDesktop]::OpenInputDesktop(0,$false,1);try{[pscustomobject]@{current=[TestDesktop]::Name([TestDesktop]::GetThreadDesktop([TestDesktop]::GetCurrentThreadId()));active=[TestDesktop]::Name($inputDesk)}|ConvertTo-Json -Compress}finally{if($inputDesk -ne [IntPtr]::Zero){$null=[TestDesktop]::CloseDesktop($inputDesk)}}`;
    const shell = join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const actual = JSON.parse(
      execFileSync(
        shell,
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { encoding: "utf8", windowsHide: true, timeout: 10000 },
      ),
    );
    if (actual.current === desktop && actual.current !== actual.active) return;
  }
  throw Error(
    "GUI test blocked: use GitHub-hosted Windows CI or a verified inactive TermSanityTests desktop. Never open test windows on the work desktop or spoof isolation markers. Physical input/clipboard tests require hosted CI.",
  );
}
