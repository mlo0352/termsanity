# Isolated synthetic HTTPS backend for the unmodified Freebuff release TUI.
# Its session API origin is baked into the binary; SDK requests can use loopback.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or -not $env:CI) {
    throw 'Freebuff fixture certificates may only be created on GitHub-hosted CI.'
}
$fixtureRoot = Join-Path (Get-Location).Path '.test-data/freebuff-tls'
New-Item -ItemType Directory -Force -Path $fixtureRoot | Out-Null
$fixtureOpenSsl = (Get-Command openssl.exe -ErrorAction Stop).Source
& $fixtureOpenSsl req -x509 -newkey rsa:2048 -nodes -keyout (Join-Path $fixtureRoot 'key.pem') -out (Join-Path $fixtureRoot 'cert.pem') -days 1 -subj '/CN=codebuff.com' -addext 'subjectAltName=DNS:codebuff.com,DNS:freebuff.com,DNS:www.codebuff.com,DNS:www.freebuff.com'
if ($LASTEXITCODE -ne 0) { throw 'Fixture certificate generation failed.' }
Write-Host 'Created a one-day synthetic Freebuff CI certificate; no provider credentials used.'
