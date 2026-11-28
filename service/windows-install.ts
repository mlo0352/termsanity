import { execFileSync } from "node:child_process";
import { join } from "node:path";

// Request data travels over stdin, never through interpolated PowerShell code.
const SCRIPT = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.Encoding]::UTF8
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
$out=@{}
switch($r.op){
 'inspect' {
   $info=$null
   if(Test-Path -LiteralPath $r.executable){$v=(Get-Item -LiteralPath $r.executable).VersionInfo;$info=@{version=$v.ProductVersion;product=$v.ProductName}}
   $uis=@(Get-Process -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $r.executable} | ForEach-Object {@{pid=$_.Id;created=$_.StartTime.ToUniversalTime().Ticks.ToString();path=$_.Path}})
   $runtime=@(Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='termsanity.exe'" | Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($r.data,[StringComparison]::OrdinalIgnoreCase)} | ForEach-Object {@{pid=$_.ProcessId;path=$_.ExecutablePath}})
   $out=@{info=$info;uis=$uis;processes=$runtime}
 }
 'close' {
   foreach($u in $r.uis){
     $p=Get-Process -Id $u.pid -ErrorAction SilentlyContinue
     if(!$p){continue}
     if($p.Path -ne $r.executable -or $p.StartTime.ToUniversalTime().Ticks.ToString() -ne $u.created){throw 'Application process identity changed; refusing to close it.'}
     $null=$p.CloseMainWindow()
     if(!$p.WaitForExit(3000)){
       $p=Get-Process -Id $u.pid -ErrorAction SilentlyContinue
       if($p -and $p.Path -eq $r.executable -and $p.StartTime.ToUniversalTime().Ticks.ToString() -eq $u.created){Stop-Process -Id $p.Id -Force;$null=$p.WaitForExit(5000)}
       elseif($p){throw 'Application process identity changed.'}
     }
   }
 }
 'links' {
   $shell=New-Object -ComObject WScript.Shell
   $removed=@();$warnings=@()
   foreach($file in $r.candidates){
     try {
       $link=$shell.CreateShortcut($file);$target=$link.TargetPath
       if([IO.Path]::GetFileName($target) -ine 'termsanity.exe'){continue}
       $owned=$false
       if(Test-Path -LiteralPath $target){$owned=(Get-Item -LiteralPath $target).VersionInfo.ProductName -eq 'TermSanity'}
       else{$owned=$target.StartsWith($r.data+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)}
       if($owned -and $link.Arguments){$link.TargetPath=$r.executable;$link.WorkingDirectory=[IO.Path]::GetDirectoryName($r.executable);$link.IconLocation=$r.executable+',0';$link.Save()}
       elseif($owned){Remove-Item -LiteralPath $file -Force;$removed+=$file}
     }catch{$warnings+='Could not remove an old TermSanity shortcut: '+$file}
   }
   $link=$shell.CreateShortcut($r.shortcut);$link.TargetPath=$r.executable;$link.Arguments='';$link.WorkingDirectory=[IO.Path]::GetDirectoryName($r.executable);$link.IconLocation=$r.executable+',0';$link.Description='TermSanity';$link.Save()
   if($r.registry){
     $desktopRoot=[Environment]::GetFolderPath('DesktopDirectory')
     if($desktopRoot){$desktop=Join-Path $desktopRoot 'TermSanity.lnk';if(Test-Path -LiteralPath $desktop){$d=$shell.CreateShortcut($desktop);if((Test-Path -LiteralPath $d.TargetPath) -and (Get-Item -LiteralPath $d.TargetPath).VersionInfo.ProductName -eq 'TermSanity'){$d.TargetPath=$r.executable;$d.WorkingDirectory=[IO.Path]::GetDirectoryName($r.executable);$d.IconLocation=$r.executable+',0';$d.Save()}}}
     $key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
     $value=(Get-ItemProperty -LiteralPath $key -Name TermSanityService -ErrorAction SilentlyContinue).TermSanityService
     if($value){$value='"'+$r.executable+'" --background --data "'+$r.data+'"';Set-ItemProperty -LiteralPath $key -Name TermSanityService -Value $value}
   }
   $out=@{removed=$removed;warnings=$warnings}
 }
 default {throw 'Unknown install operation.'}
}
$out | ConvertTo-Json -Depth 8 -Compress
`;
export function windowsInstall(
  op: string,
  request: Record<string, unknown>,
): any {
  if (process.platform !== "win32")
    throw new Error("Managed app installation currently requires Windows.");
  const shell = join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  try {
    return JSON.parse(
      execFileSync(
        shell,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", SCRIPT],
        {
          input: JSON.stringify({ ...request, op }),
          encoding: "utf8",
          windowsHide: true,
          timeout: 30000,
          maxBuffer: 2 * 1024 * 1024,
          stdio: ["pipe", "pipe", "pipe"],
        },
      ).replace(/^\uFEFF/, ""),
    );
  } catch (error: any) {
    throw new Error(
      "Windows could not complete app installation. " +
        (error.stderr
          ? String(error.stderr).split("\n")[0].slice(0, 300)
          : error.message),
    );
  }
}
