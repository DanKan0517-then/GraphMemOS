# GraphMemOS one-line installer for Windows (runs the published Docker image).
#   irm https://<this site>/install.ps1 | iex
# Installs Docker Desktop with winget if it is missing, writes a .env with your
# time zone and projects folder, starts GraphMemOS and opens the dashboard.
$ErrorActionPreference = 'Stop'
$Dir  = if ($env:GRAPHMEMOS_DIR) { $env:GRAPHMEMOS_DIR } else { Join-Path $HOME 'GraphMemOS' }
$Port = 8765
$ComposeUrl = 'https://raw.githubusercontent.com/DanKan0517-then/GraphMemOS/main/docker-compose.hub.yml'

function Say($m)  { Write-Host "==> $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "!  $m" -ForegroundColor Yellow }

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Say 'Installing Docker Desktop (this can take a few minutes)'
    winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
    Warn 'Docker Desktop was installed. Start it once (you may need to sign out or restart), then run this installer again.'
    return
  }
  throw 'Docker Desktop is required: https://www.docker.com/products/docker-desktop/'
}

docker info *> $null
if ($LASTEXITCODE -ne 0) {
  $dd = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if (Test-Path $dd) { Say 'Starting Docker Desktop'; Start-Process $dd }
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep 3; docker info *> $null; if ($LASTEXITCODE -eq 0) { break } }
  if ($LASTEXITCODE -ne 0) { throw 'Docker is not running. Start Docker Desktop, then run this again.' }
}

New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Set-Location $Dir
$Groq = $env:GROQ_API_KEY
if (-not $Groq) {
  Write-Host ''
  Write-Host 'Optional: Groq API key (free at https://console.groq.com/keys)'
  Write-Host 'It turns on AI answers and Whisper speech. Press Enter to skip.'
  $sec = Read-Host -AsSecureString 'Key'
  $Groq = ([System.Net.NetworkCredential]::new('', $sec).Password).Trim()
  if ($Groq) { Say 'Groq key saved for GraphMemOS only (it stays on this computer).' } else { Say 'Skipped. Run this installer again to add a key later.' }
}
Say "Downloading docker-compose.hub.yml into $Dir"
Invoke-WebRequest -UseBasicParsing $ComposeUrl -OutFile 'docker-compose.hub.yml'

if (-not (Test-Path '.env')) {
  $tz = 'UTC'
  try { $iana = $null; [System.TimeZoneInfo]::TryConvertWindowsIdToIanaId((Get-TimeZone).Id, [ref]$iana) | Out-Null; if ($iana) { $tz = $iana } } catch {}
  $ws = $null
  foreach ($d in 'code','projects','dev','source\repos','repos','src','Documents\GitHub') { $c = Join-Path $HOME $d; if (Test-Path $c) { $ws = $c; break } }
  $shown = if ($ws) { $ws } else { 'none found' }
  $ans = Read-Host "Folder that holds your code projects [$shown]"
  if ($ans) { $ws = $ans.Trim('"') }
  if (-not $ws -or -not (Test-Path $ws)) {
    $ws = Join-Path $Dir 'projects'; New-Item -ItemType Directory -Force -Path $ws | Out-Null
    Warn "No projects folder set. Git and file activity will only be seen in $ws until you set GRAPHMEMOS_WORKSPACE in $Dir\.env"
  }
  "GRAPHMEMOS_WORKSPACE=$ws`nTZ=$tz`nGRAPHMEMOS_PORT=$Port`nGROQ_API_KEY=`n" | Set-Content -Encoding ascii '.env'
  Say "Wrote $Dir\.env (projects folder: $ws, time zone: $tz). Edit it any time."
}

if ($Groq) {
  $lines = @(Get-Content '.env' | Where-Object { $_ -notmatch '^GROQ_API_KEY=' }) + "GROQ_API_KEY=$Groq"
  $lines | Set-Content -Encoding ascii '.env'
}

Say 'Pulling and starting the GraphMemOS container'
docker compose -f docker-compose.hub.yml up -d
if ($LASTEXITCODE -ne 0) { throw 'docker compose failed.' }

$ok = $false
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$Port/health" -TimeoutSec 2 | Out-Null; $ok = $true; break } catch { Start-Sleep 2 }
}
if (-not $ok) { Warn 'The API has not answered yet. Check: docker logs graphmemos' }
Start-Process "http://127.0.0.1:$Port/app"
Say "GraphMemOS is running: http://127.0.0.1:$Port/app"
Write-Host "Stop it with:  cd `"$Dir`"; docker compose -f docker-compose.hub.yml down"
