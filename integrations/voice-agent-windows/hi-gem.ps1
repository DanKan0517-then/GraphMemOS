# GraphMemOS Voice for Windows: say "Hi Gem" anywhere.
#
# A system-tray agent (HiGem.cs, compiled on first run by Windows PowerShell,
# no SDK or download needed) that listens for "Hi Gem" with Windows' built-in
# on-device speech recognizer, sends only the command after it to GraphMemOS
# on 127.0.0.1, and speaks the reply. Works with the Docker install: the
# microphone stays on Windows, only text goes to the container.
#
#   powershell -ExecutionPolicy Bypass -File hi-gem.ps1             run it (tray icon)
#   powershell -ExecutionPolicy Bypass -File hi-gem.ps1 -Install    start it now and at every sign-in
#   powershell -ExecutionPolicy Bypass -File hi-gem.ps1 -Uninstall  stop it and remove it from sign-in
#   powershell -ExecutionPolicy Bypass -File hi-gem.ps1 -Check      microphone / recognizer / API check
#   powershell -ExecutionPolicy Bypass -File hi-gem.ps1 -SelfTest   wake-word parsing tests
#   powershell -ExecutionPolicy Bypass -File hi-gem.ps1 -Simulate "hi gem what was I working on" [-Silent]
#
# Options (environment variables):
#   GRAPHMEMOS_API_URL          default http://127.0.0.1:8765
#   GRAPHMEMOS_WAKE_CONFIDENCE  0.1-0.95, default 0.55; raise it if it wakes up by mistake
#
# Turn it off any time: tray icon > Pause listening, or the dashboard's
# Settings > Voice > Listen for "Hi Gem". Both release the microphone.
# Log: %LOCALAPPDATA%\GraphMemOS\logs\voice-agent.log (wake events, commands and
# errors only, never what was said while it waited for "Hi Gem").
[CmdletBinding()]
param(
  [switch]$Install,
  [switch]$Uninstall,
  [switch]$Check,
  [switch]$SelfTest,
  [string]$Simulate,
  [switch]$Silent
)
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Self = Join-Path $Here 'hi-gem.ps1'
$Source = Join-Path $Here 'HiGem.cs'
$Data = Join-Path $env:LOCALAPPDATA 'GraphMemOS'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'GraphMemOS Voice.lnk'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$RunArgs = "-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Self`""

function Stop-Agent {
  Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like "*hi-gem.ps1*" -and $_.CommandLine -notmatch '-(Install|Uninstall|Check|SelfTest|Simulate)' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Uninstall) {
  Stop-Agent
  if (Test-Path $Shortcut) { Remove-Item $Shortcut -Force }
  Write-Host 'GraphMemOS Voice stopped and removed from sign-in. The microphone is released.'
  return
}

if ($Install) {
  $ws = New-Object -ComObject WScript.Shell
  $lnk = $ws.CreateShortcut($Shortcut)
  $lnk.TargetPath = $PsExe
  $lnk.Arguments = $RunArgs
  $lnk.WorkingDirectory = $Here
  $lnk.WindowStyle = 7
  $lnk.Description = 'GraphMemOS Voice: the "Hi Gem" wake word'
  $lnk.Save()
  Stop-Agent
  Start-Process -FilePath $PsExe -ArgumentList $RunArgs -WindowStyle Hidden
  Write-Host 'GraphMemOS Voice is running (green waveform icon in the tray; it may be under the ^ arrow).'
  Write-Host 'It starts again each time you sign in. Remove it with:  hi-gem.ps1 -Uninstall'
  return
}

# System.Speech and WinForms need Windows PowerShell 5.1 (.NET Framework).
if ($PSVersionTable.PSEdition -eq 'Core') {
  $pass = @('-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', $Self)
  if ($Check) { $pass += '-Check' }
  if ($SelfTest) { $pass += '-SelfTest' }
  if ($Simulate) { $pass += @('-Simulate', $Simulate) }
  if ($Silent) { $pass += '-Silent' }
  & $PsExe @pass
  exit $LASTEXITCODE
}

# Compile HiGem.cs once per version and cache the DLL.
$Bin = Join-Path $Data 'bin'
New-Item -ItemType Directory -Force -Path $Bin | Out-Null
$hash = (Get-FileHash -Algorithm SHA256 $Source).Hash.Substring(0, 12)
$Dll = Join-Path $Bin "GraphMemOSVoice-$hash.dll"
$names = 'System.Core', 'System.Speech', 'System.Windows.Forms', 'System.Drawing', 'System.Web.Extensions'
$refs = foreach ($n in $names) { [System.Reflection.Assembly]::LoadWithPartialName($n).Location }
if (-not (Test-Path $Dll)) {
  Get-ChildItem $Bin -Filter 'GraphMemOSVoice-*.dll' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  Add-Type -Path $Source -ReferencedAssemblies $refs -OutputAssembly $Dll -OutputType Library
}
[void][System.Reflection.Assembly]::LoadFrom($Dll)

$argv = @()
if ($SelfTest) { $argv = @('--selftest') }
elseif ($Check) { $argv = @('--check') }
elseif ($Simulate) { $argv = @('--simulate', $Simulate); if ($Silent) { $argv += '--silent' } }
exit [GraphMemOSVoice.Program]::Main([string[]]$argv, $Data)
