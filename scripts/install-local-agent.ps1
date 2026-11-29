# Registers an owner-supplied private adapter. No binaries are downloaded and
# no provider credentials or existing conversations are changed.
param(
 [Parameter(Mandatory=$true)][string]$Manifest,
 [string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'TermSanity')
)
$ErrorActionPreference = 'Stop'
$adapterManifestPath = (Resolve-Path -LiteralPath $Manifest).Path
$adapterDefinition = Get-Content -LiteralPath $adapterManifestPath -Raw | ConvertFrom-Json
if ($adapterDefinition.id -notmatch '^[a-z0-9-]{1,60}$' -or $adapterDefinition.protocol -ne 'jsonl-chat-v1') { throw 'Unsupported adapter manifest' }
$adapterExecutable = (Resolve-Path -LiteralPath $adapterDefinition.executable).Path
if ([IO.Path]::GetExtension($adapterExecutable) -notin @('.exe','.com')) { throw 'Supply a native executable; shell launchers are not supported' }
if (-not $adapterDefinition.sha256 -or (Get-FileHash -LiteralPath $adapterExecutable -Algorithm SHA256).Hash -ine $adapterDefinition.sha256) { throw 'The adapter executable does not match its pinned SHA-256' }
if (-not $adapterDefinition.name -or -not $adapterDefinition.args -or -not $adapterDefinition.resumeArgs) { throw 'The adapter needs a name, launch arguments and exact resume arguments' }
$adapterDataPath = [IO.Path]::GetFullPath($DataDirectory)
New-Item -ItemType Directory -Path $adapterDataPath -Force | Out-Null
$adapterProfilesPath = Join-Path $adapterDataPath 'local-agent-profiles.json'
$adapterProfiles = @()
if (Test-Path -LiteralPath $adapterProfilesPath) { $adapterProfiles = @(Get-Content -LiteralPath $adapterProfilesPath -Raw | ConvertFrom-Json) }
if (@($adapterProfiles | Where-Object id -eq $adapterDefinition.id).Count) { throw 'An adapter with this identity is already registered. Review its existing manifest before replacing it.' }
$adapterProfile = [ordered]@{ id=$adapterDefinition.id; name=$adapterDefinition.name; executable=$adapterExecutable; args=@($adapterDefinition.args); resumeArgs=@($adapterDefinition.resumeArgs); protocol=$adapterDefinition.protocol }
$adapterProfiles += [pscustomobject]$adapterProfile
$adapterTemporaryPath = Join-Path $adapterDataPath ('local-agent-profiles.' + [guid]::NewGuid().ToString('N') + '.tmp')
[IO.File]::WriteAllText($adapterTemporaryPath, (ConvertTo-Json -InputObject @($adapterProfiles) -Depth 8), [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $adapterTemporaryPath -Destination $adapterProfilesPath -Force
Write-Output ('Registered ' + $adapterDefinition.name + '. It is available in New agent on the next dialog open. No running terminal was restarted.')
