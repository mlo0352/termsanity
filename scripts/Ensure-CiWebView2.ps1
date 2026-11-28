# Install the app runtime on the hosted test machine only.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'WebView2 test setup requires a GitHub-hosted Windows runner.'
}
function Get-TestWebViewVersion {
    foreach ($taskKey in @(
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    )) {
        $taskVersion = (Get-ItemProperty -LiteralPath $taskKey -Name pv -ErrorAction SilentlyContinue).pv
        if ($taskVersion -and [version]$taskVersion -gt [version]'0.0.0.0') { return $taskVersion }
    }
}
$taskWebViewVersion = Get-TestWebViewVersion
if (!$taskWebViewVersion) {
    $taskSetup = Join-Path $env:RUNNER_TEMP 'TermSanity-WebView2Setup.exe'
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $taskSetup
    $taskSignature = Get-AuthenticodeSignature -LiteralPath $taskSetup
    if ($taskSignature.Status -ne 'Valid' -or $taskSignature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
        throw 'The WebView2 bootstrapper does not have a valid Microsoft publisher signature.'
    }
    $taskInstaller = Start-Process -FilePath $taskSetup -ArgumentList @('/silent', '/install') -WindowStyle Hidden -Wait -PassThru
    if ($taskInstaller.ExitCode -notin @(0, 3010)) { throw "WebView2 setup exited $($taskInstaller.ExitCode)." }
    $taskWebViewVersion = Get-TestWebViewVersion
    if (!$taskWebViewVersion) { throw 'WebView2 installation was not confirmed.' }
}
Write-Output "WebView2 runtime verified: $taskWebViewVersion"
