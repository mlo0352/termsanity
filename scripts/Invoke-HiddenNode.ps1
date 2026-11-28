# Local maintenance commands only. Process-spawning test suites run on hosted CI.
#Requires -Version 7.0
param(
    [Parameter(Mandatory=$true)][string]$Script,
    [string[]]$ScriptArguments = @(),
    [string]$LogName = 'hidden-node'
)
$ErrorActionPreference = 'Stop'
if ($LogName -notmatch '^[A-Za-z0-9._-]+$') { throw 'Use a log filename, not a path.' }
$taskLogRoot = Join-Path (Get-Location).Path '.test-data'
New-Item -ItemType Directory -Path $taskLogRoot -Force | Out-Null
$taskNodePath = (Get-Command node.exe -ErrorAction Stop).Source
$taskInfo = [Diagnostics.ProcessStartInfo]::new($taskNodePath)
$taskInfo.UseShellExecute = $false
$taskInfo.CreateNoWindow = $true
$taskInfo.RedirectStandardOutput = $true
$taskInfo.RedirectStandardError = $true
$taskInfo.WorkingDirectory = (Get-Location).Path
$taskInfo.ArgumentList.Add($Script)
foreach ($taskArg in $ScriptArguments) { $taskInfo.ArgumentList.Add($taskArg) }
$taskOutPath = Join-Path $taskLogRoot ($LogName + '.stdout.log')
$taskErrPath = Join-Path $taskLogRoot ($LogName + '.stderr.log')
$taskOut = [IO.FileStream]::new($taskOutPath,[IO.FileMode]::Create,[IO.FileAccess]::Write,[IO.FileShare]::ReadWrite)
$taskErr = [IO.FileStream]::new($taskErrPath,[IO.FileMode]::Create,[IO.FileAccess]::Write,[IO.FileShare]::ReadWrite)
try {
    $taskProcess = [Diagnostics.Process]::Start($taskInfo)
    $taskOutCopy = $taskProcess.StandardOutput.BaseStream.CopyToAsync($taskOut)
    $taskErrCopy = $taskProcess.StandardError.BaseStream.CopyToAsync($taskErr)
    $taskProcess.WaitForExit()
    $null = $taskOutCopy.GetAwaiter().GetResult()
    $null = $taskErrCopy.GetAwaiter().GetResult()
    $taskCode = $taskProcess.ExitCode
} finally { $taskOut.Dispose(); $taskErr.Dispose() }
Get-Content -LiteralPath $taskOutPath -Tail 18
if ($taskCode -ne 0) { Get-Content -LiteralPath $taskErrPath -Tail 18 }
exit $taskCode
