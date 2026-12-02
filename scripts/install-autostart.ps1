$ErrorActionPreference = "Continue"
$root = "E:\project\lead-trade-radar"
$monitor = Join-Path $root "scripts\run-monitor.ps1"
$taskName = "LeadTradeRadarMonitor"

Write-Host "==== 1) 清理现有监控实例（避免重复）===="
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
Start-Sleep -Seconds 2

Write-Host "==== 2) 注册计划任务（登录自启 + 崩溃自动重启，独立于 Cursor）===="
$ok = $false
try {
    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$monitor`""
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
        -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
        -Description "Lead Trade Radar 24/7 监控（独立于 Cursor/终端）" -Force -ErrorAction Stop | Out-Null

    # 计划任务成功后移除 Startup VBS，避免两处同时启动造成多实例
    $vbs = Join-Path ([Environment]::GetFolderPath('Startup')) "LeadTradeRadarMonitor.vbs"
    if (Test-Path $vbs) { Remove-Item $vbs -Force; Write-Host "已移除 Startup VBS（改用计划任务）" }

    Start-ScheduledTask -TaskName $taskName
    Start-Sleep -Seconds 2
    Get-ScheduledTask -TaskName $taskName | Select-Object TaskName, State | Format-Table -AutoSize | Out-String | Write-Host
    $ok = $true
    Write-Host "计划任务已注册并启动：登录自启 + 失败自动重启 + 无运行时限。"
} catch {
    Write-Host ("计划任务注册失败: " + $_.Exception.Message)
}

if (-not $ok) {
    Write-Host "==== 回退：写入 Startup 文件夹自启动（无需管理员）===="
    $vbs = Join-Path ([Environment]::GetFolderPath('Startup')) "LeadTradeRadarMonitor.vbs"
    $content = "Set sh = CreateObject(""WScript.Shell"")`r`nsh.Run ""powershell.exe -NoProfile -ExecutionPolicy Bypass -File """"$monitor"""""", 0, False`r`n"
    Set-Content -Path $vbs -Value $content -Encoding ASCII
    Write-Host ("已写入 " + $vbs + " (exists=" + (Test-Path $vbs) + ")")
    Start-Process -FilePath "wscript.exe" -ArgumentList "`"$vbs`""
}

Write-Host "==== 3) 等待并检查监控进程（约 12 秒）===="
Start-Sleep -Seconds 12
$run = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*entry/run.ts*' })
$tsx = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*tsx*cli.mjs*' })
$sup = @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { $_.CommandLine -like '*run-monitor.ps1*' })
Write-Host ("supervisor=$($sup.Count) tsx=$($tsx.Count) run=$($run.Count)")
Write-Host "完成。以后开/关 Cursor、关闭终端都不影响它；开机登录后自动运行，崩溃自动恢复。"
