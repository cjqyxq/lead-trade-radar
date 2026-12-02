$ErrorActionPreference = "Continue"

Write-Host "==== 1) 停止本机监控进程 ===="
Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -like '*entry/run.ts*' -or $_.CommandLine -like '*tsx*cli.mjs*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Host ("killed node " + $_.ProcessId) } catch {}
}
Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object {
    $_.CommandLine -like '*run-monitor.ps1*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Host ("killed supervisor " + $_.ProcessId) } catch {}
}

Write-Host "==== 2) 移除本机开机自启 ===="
# Startup 文件夹 VBS
$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) "LeadTradeRadarMonitor.vbs"
if (Test-Path $vbs) {
    Remove-Item $vbs -Force
    Write-Host "已删除 Startup VBS: $vbs"
} else {
    Write-Host "未发现 Startup VBS（已不存在）"
}
# 计划任务（若有）
$t = Get-ScheduledTask -TaskName "LeadTradeRadarMonitor" -ErrorAction SilentlyContinue
if ($t) {
    Unregister-ScheduledTask -TaskName "LeadTradeRadarMonitor" -Confirm:$false
    Write-Host "已删除计划任务 LeadTradeRadarMonitor"
} else {
    Write-Host "未发现计划任务 LeadTradeRadarMonitor（已不存在）"
}

Write-Host "==== 3) 复核 ===="
$run = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*entry/run.ts*' })
$sup = @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { $_.CommandLine -like '*run-monitor.ps1*' })
Write-Host ("剩余 run=$($run.Count) supervisor=$($sup.Count)（都应为 0）")
Write-Host "完成：本机监控已停止，且已移除开机自启，不会再自动拉起。"
