# GraphMemOS terminal connector for PowerShell (Windows PowerShell 5.1,
# PowerShell 7 on Windows / macOS / Linux).
#
# Records each command you run (text, folder, project, exit status) and
# posts it to GraphMemOS — the PowerShell twin of terminal_hook.zsh. Load
# it from your profile (`notepad $PROFILE`):
#
#     . "C:\path\to\GraphMemOS\integrations\terminal_hook.ps1"
#
# Options (environment variables):
#   GRAPHMEMOS_API_URL           default http://127.0.0.1:8765
#   GRAPHMEMOS_TERMINAL_DISABLE  set to anything to stop recording
#   GRAPHMEMOS_TERMINAL_IGNORE   regex; matching commands are never sent
#
# Posting is fire-and-forget with a 2-second timeout, so a stopped
# GraphMemOS never slows down your prompt.

if (-not $env:GRAPHMEMOS_API_URL) { $env:GRAPHMEMOS_API_URL = "http://127.0.0.1:8765" }

Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
$global:GraphMemOSHttp = [System.Net.Http.HttpClient]::new()
$global:GraphMemOSHttp.Timeout = [TimeSpan]::FromSeconds(2)
# pid + start time: unique per session, so (session, history id) identifies a command
$global:GraphMemOSSession = "$PID-$([DateTimeOffset]::Now.ToUnixTimeSeconds())"
# Prime with the current last history entry so old history is never posted.
$global:GraphMemOSLastId = (Get-History -Count 1).Id
$global:GraphMemOSHasGit = [bool](Get-Command git -ErrorAction SilentlyContinue)
if (-not $global:GraphMemOSOriginalPrompt) { $global:GraphMemOSOriginalPrompt = $function:prompt }

function global:prompt {
    # capture the previous command's status before anything else runs
    $succeeded = $?
    $nativeCode = $global:LASTEXITCODE
    try {
        $entry = Get-History -Count 1
        if (-not $env:GRAPHMEMOS_TERMINAL_DISABLE -and $entry -and $entry.Id -ne $global:GraphMemOSLastId) {
            $global:GraphMemOSLastId = $entry.Id
            $cmd = $entry.CommandLine.Trim()
            $ignored = $env:GRAPHMEMOS_TERMINAL_IGNORE -and ($cmd -match $env:GRAPHMEMOS_TERMINAL_IGNORE)
            if ($cmd -and -not $ignored) {
                $cwd = (Get-Location).ProviderPath
                $repo = $null
                if ($global:GraphMemOSHasGit) { $repo = git -C $cwd rev-parse --show-toplevel 2>$null }
                if ($repo) { $repo = $repo -replace '/', [IO.Path]::DirectorySeparatorChar }
                $project = if ($repo) { Split-Path $repo -Leaf } else { Split-Path $cwd -Leaf }
                $exit = if ($succeeded) { "0" } elseif ($nativeCode) { "$nativeCode" } else { "1" }
                $sourceId = "$($global:GraphMemOSSession):$($entry.Id)"
                $meta = @{ cwd = $cwd; exit_code = $exit; shell_pid_histno = $sourceId }
                if ($repo) { $meta.repo_root = $repo }
                $body = @{
                    connector = "terminal"; event_type = "command_run"; project = $project
                    summary = $cmd; source_id = $sourceId; metadata = $meta
                } | ConvertTo-Json -Compress -Depth 4
                $content = [System.Net.Http.StringContent]::new($body, [Text.Encoding]::UTF8, "application/json")
                $null = $global:GraphMemOSHttp.PostAsync("$($env:GRAPHMEMOS_API_URL)/live/ingest", $content)
            }
        }
    } catch { }   # recording must never break the prompt
    $global:LASTEXITCODE = $nativeCode
    & $global:GraphMemOSOriginalPrompt
}
