param(
    [int]$Port = 18765,
    [int]$InitialDelayMs = 3500,
    [int]$MaxDrainWaitSeconds = 90,
    [switch]$Background
)

$ErrorActionPreference = "Stop"
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogFile = Join-Path $Dir "last-restart.log"
$StartScript = Join-Path $Dir "start-bridge.ps1"
$StopScript = Join-Path $Dir "stop-bridge.ps1"

# When -Background is passed (recommended when triggered by an active MCP tool call),
# spawn an independent detached Win32 process so the current MCP tool call returns 200 OK
# immediately BEFORE the bridge drains and restarts.
if ($Background) {
    $psExe = Join-Path ($env:SystemRoot) "System32\WindowsPowerShell\v1.0\powershell.exe"
    $selfPath = $MyInvocation.MyCommand.Path
    $cmdLine = "`"$psExe`" -NoProfile -ExecutionPolicy Bypass -File `"$selfPath`" -Port $Port -InitialDelayMs $InitialDelayMs -MaxDrainWaitSeconds $MaxDrainWaitSeconds"
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
    $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $cmdLine
        CurrentDirectory = $Dir
        ProcessStartupInformation = $startup
    }
    if ($res.ReturnValue -ne 0 -or -not $res.ProcessId) {
        throw "Detached restart watcher spawn failed (ReturnValue=$($res.ReturnValue))"
    }
    Write-Host "[OK] Scheduled hitless drain-aware Bridge restart watcher (WatcherPID=$($res.ProcessId), initialDelay=${InitialDelayMs}ms)"
    exit 0
}

function Write-RestartLog([string]$msg) {
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff')] $msg"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

Set-Content -Path $LogFile -Value "" -Encoding UTF8
Write-RestartLog "Watcher started (Port=$Port, InitialDelayMs=$InitialDelayMs, MaxDrainWaitSeconds=$MaxDrainWaitSeconds)"

if ($InitialDelayMs -gt 0) {
    Start-Sleep -Milliseconds $InitialDelayMs
}

$savedCwd = ""
$deadline = (Get-Date).AddSeconds($MaxDrainWaitSeconds)
$idleStreak = 0

while ((Get-Date) -lt $deadline) {
    try {
        $st = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/status" -Method Get -TimeoutSec 2
        if ($st.cwd) { $savedCwd = [string]$st.cwd }
        $activeMcp = if ($null -ne $st.webMcp -and $null -ne $st.webMcp.activeCalls) { [int]$st.webMcp.activeCalls } else { 0 }
        $taskBusy = [bool]$st.webTaskBusy
        $cliBusy = [bool]$st.busy

        if ($activeMcp -eq 0 -and (-not $taskBusy) -and (-not $cliBusy)) {
            $idleStreak += 1
            Write-RestartLog "Idle check passed ($idleStreak/3) cwd=$savedCwd"
            if ($idleStreak -ge 3) {
                break
            }
        } else {
            $idleStreak = 0
            Write-RestartLog "Waiting for drain: activeMcp=$activeMcp webTaskBusy=$taskBusy cliBusy=$cliBusy"
        }
    } catch {
        Write-RestartLog "Status probe unreachable (bridge may already be down): $($_.Exception.Message)"
        break
    }
    Start-Sleep -Milliseconds 600
}

Write-RestartLog "Initiating graceful shutdown..."
try {
    Invoke-RestMethod -Uri "http://127.0.0.1:$Port/admin/shutdown" -Method Post -ContentType "application/json" -Body "{}" -TimeoutSec 2 | Out-Null
    Start-Sleep -Milliseconds 350
} catch {
    Write-RestartLog "Graceful /admin/shutdown fallback to stop-bridge.ps1"
}

if (Test-Path $StopScript) {
    try { & $StopScript | Out-Null } catch {}
}
Start-Sleep -Milliseconds 250

Write-RestartLog "Starting new Bridge instance (cwd=$savedCwd)..."
if ($savedCwd) {
    & $StartScript -Cwd $savedCwd -Port $Port | Out-Null
} else {
    & $StartScript -Port $Port | Out-Null
}

# Wait up to 8s for Web MCP SSE tunnel to reconnect
for ($i = 0; $i -lt 16; $i++) {
    Start-Sleep -Milliseconds 500
    try {
        $postSt = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/status" -Method Get -TimeoutSec 2
        $mcpConn = [bool]($postSt.webMcp -and $postSt.webMcp.connected)
        $mcpEn = [bool]($postSt.webMcp -and $postSt.webMcp.enabled)
        if ((-not $mcpEn) -or $mcpConn) {
            Write-RestartLog "Bridge restart complete: PID=$($postSt.pid) webMcpConnected=$mcpConn cwd=$($postSt.cwd)"
            exit 0
        }
    } catch {}
}

Write-RestartLog "Bridge process up; tunnel reconnect continuing in background."
