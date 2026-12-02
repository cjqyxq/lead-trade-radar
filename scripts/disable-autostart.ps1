$ErrorActionPreference = "Continue"
# 关闭并彻底清除 lead-trade-radar 在本机（Windows）的所有自启来源。
# 只清理“自启/进程”，不会删除项目代码。以后本机重启不会再自动启动该项目。

Write-Host "==== 1) 停止正在运行的监控进程 ===="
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

Write-Host "==== 2) 清理启动文件夹（当前用户 + 所有用户）===="
$startups = @(
    [Environment]::GetFolderPath('Startup'),
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\StartUp')
)
foreach ($dir in $startups) {
    if (-not (Test-Path $dir)) { continue }
    Get-ChildItem -Path $dir -File -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -like '*LeadTradeRadar*' -or $_.Name -like '*lead-trade-radar*'
    } | ForEach-Object {
        try { Remove-Item $_.FullName -Force -ErrorAction Stop; Write-Host ("removed startup item: " + $_.FullName) }
        catch { Write-Host ("删除失败(可能需管理员): " + $_.FullName) }
    }
}
Write-Host "启动文件夹检查完毕"

Write-Host "==== 3) 删除相关计划任务 ===="
$tasks = Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {
    $_.TaskName -like '*LeadTradeRadar*' -or
    ($_.Actions | Where-Object { $_.Execute -like '*run-monitor.ps1*' -or $_.Arguments -like '*run-monitor.ps1*' -or $_.Arguments -like '*lead-trade-radar*' })
}
if (-not $tasks) { Write-Host "无相关计划任务" }
foreach ($t in $tasks) {
    try { Unregister-ScheduledTask -TaskName $t.TaskName -Confirm:$false -ErrorAction Stop; Write-Host ("removed task: " + $t.TaskName) }
    catch { Write-Host ("删除任务失败(可能需管理员): " + $t.TaskName) }
}

Write-Host "==== 4) 清理注册表 Run 自启项（HKCU / HKLM）===="
$runKeys = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'
)
foreach ($rk in $runKeys) {
    if (-not (Test-Path $rk)) { continue }
    $props = Get-ItemProperty -Path $rk -ErrorAction SilentlyContinue
    $props.PSObject.Properties | Where-Object {
        $_.Value -is [string] -and (
            $_.Value -like '*lead-trade-radar*' -or
            $_.Value -like '*run-monitor.ps1*' -or
            $_.Value -like '*LeadTradeRadar*'
        )
    } | ForEach-Object {
        try { Remove-ItemProperty -Path $rk -Name $_.Name -Force -ErrorAction Stop; Write-Host ("removed Run entry: " + $rk + " -> " + $_.Name) }
        catch { Write-Host ("删除 Run 项失败(可能需管理员): " + $_.Name) }
    }
}
Write-Host "注册表 Run 检查完毕"

Write-Host "==== 5) 检查是否误注册为 Windows 服务 ===="
$svc = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*lead*radar*' -or $_.DisplayName -like '*lead*radar*' }
if ($svc) {
    $svc | Format-Table Name,Status,DisplayName -AutoSize | Out-String | Write-Host
    Write-Host "如上面存在服务：需管理员执行  sc.exe delete <服务名>"
} else {
    Write-Host "无相关服务"
}

Write-Host "==== 6) 最终确认：剩余进程 ===="
Start-Sleep -Seconds 1
$run = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*entry/run.ts*' })
$tsx = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*tsx*cli.mjs*' })
$sup = @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { $_.CommandLine -like '*run-monitor.ps1*' })
Write-Host ("remaining: supervisor=$($sup.Count) tsx=$($tsx.Count) run=$($run.Count)")
Write-Host "完成：已清除本机所有已知自启来源。重启后不会再自动启动该项目（项目文件保留，不影响以后在 Ubuntu VPS 上运行）。"
