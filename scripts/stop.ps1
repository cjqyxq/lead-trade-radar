$ErrorActionPreference = "Continue"

# 1) Kill the supervisor loop FIRST so it cannot respawn node
Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object {
    $_.CommandLine -like '*run-monitor.ps1*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Host ("killed supervisor " + $_.ProcessId) } catch {}
}
Start-Sleep -Seconds 1

# 2) Kill monitoring node processes (tsx cli parent and run.ts child)
Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -like '*entry/run.ts*' -or $_.CommandLine -like '*tsx*cli.mjs*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Host ("killed node " + $_.ProcessId) } catch {}
}

# 3) Remove Startup autostart VBS
$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) "LeadTradeRadarMonitor.vbs"
if (Test-Path $vbs) { Remove-Item $vbs -Force; Write-Host "removed Startup VBS" } else { Write-Host "no Startup VBS" }

# 4) Unregister scheduled task if present (ignore errors / insufficient permission)
try {
    $null = Get-ScheduledTask -TaskName "LeadTradeRadarMonitor" -ErrorAction Stop
    Unregister-ScheduledTask -TaskName "LeadTradeRadarMonitor" -Confirm:$false -ErrorAction Stop
    Write-Host "removed scheduled task"
} catch { Write-Host "no scheduled task (or insufficient permission, can ignore)" }

Start-Sleep -Seconds 1

# 5) Verify
$run = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*entry/run.ts*' })
$sup = @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { $_.CommandLine -like '*run-monitor.ps1*' })
Write-Host ("remaining: supervisor=" + $sup.Count + " run=" + $run.Count)
