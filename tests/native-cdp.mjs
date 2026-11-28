// WebView2 150+ ignores the debug environment variable in elevated hosts.
// Scope the documented policy to this test executable on hosted CI only.
import { execFileSync } from "node:child_process";
import { basename, join, isAbsolute, relative, resolve } from "node:path";
const hosted = () =>
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.RUNNER_ENVIRONMENT === "github-hosted";
export function nativeCdpEnvironment(profile, port) {
  return {
    WEBVIEW2_USER_DATA_FOLDER: hosted() ? undefined : profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      hosted() || port === null ? undefined : "--remote-debugging-port=" + port,
  };
}
export function nativeCdp(executable, port, profile) {
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.RUNNER_ENVIRONMENT !== "github-hosted"
  )
    return () => {};
  const name = basename(executable);
  const scoped = relative(resolve(".test-data"), resolve(profile));
  if (
    !/^termsanity(?:[ ._-].*)?\.exe$/i.test(name) ||
    !isAbsolute(profile) ||
    scoped.startsWith("..") ||
    isAbsolute(scoped) ||
    (port !== null && (!Number.isInteger(port) || port < 1024 || port > 65535))
  )
    throw Error("Invalid native test debug endpoint/profile.");
  const script = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$base='SOFTWARE\Policies\Microsoft\Edge\WebView2\'
$areas=@(@{key='UserDataFolder';value=$r.profile})
if($r.arguments){$areas+=@{key='AdditionalBrowserArguments';value=$r.arguments}}
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
$scopes=@(@{hive='CurrentUser';view='Registry64'})
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){$scopes+=@{hive='LocalMachine';view='Registry64'}}
function Restore-TestPolicy($states){
 foreach($s in $states){
  $root=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]$s.hive,[Microsoft.Win32.RegistryView]$s.view)
  try{$key=$root.CreateSubKey($base+$s.area);try{
   if($key.GetValue($r.name) -ne $s.expected){throw 'The native test policy changed outside this test; it was retained.'}
   if($s.exists){$key.SetValue($r.name,[string]$s.value,[Microsoft.Win32.RegistryValueKind]::String)}else{$key.DeleteValue($r.name,$false)}
  }finally{$key.Dispose()}}finally{$root.Dispose()}
 }
}
if($r.op -eq 'restore'){Restore-TestPolicy $r.states;return}
$states=@()
try{
 foreach($s in $scopes){foreach($a in $areas){
  $root=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]$s.hive,[Microsoft.Win32.RegistryView]$s.view)
  try{$key=$root.CreateSubKey($base+$a.key);try{
   $exists=$key.GetValueNames() -contains $r.name
   $old=$key.GetValue($r.name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
   if($exists -and $key.GetValueKind($r.name) -ne [Microsoft.Win32.RegistryValueKind]::String){throw 'An unrelated policy value was retained.'}
   $key.SetValue($r.name,$a.value,[Microsoft.Win32.RegistryValueKind]::String)
   $states+=@{hive=$s.hive;view=$s.view;area=$a.key;expected=$a.value;exists=$exists;value=$old}
  }finally{$key.Dispose()}}finally{$root.Dispose()}
 }}
}catch{Restore-TestPolicy $states;throw}
ConvertTo-Json -InputObject @($states) -Compress
`;
  const command = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const request = {
    name,
    profile,
    arguments: port === null ? undefined : "--remote-debugging-port=" + port,
  };
  const call = (value) =>
    execFileSync(
      command,
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        input: JSON.stringify({ ...request, ...value }),
        encoding: "utf8",
        windowsHide: true,
        timeout: 15000,
      },
    );
  const states = JSON.parse(call({ op: "set" }));
  return () => call({ op: "restore", states });
}
