$ErrorActionPreference = "Continue"

# 1) 杀掉所有 node 监控进程（tsx cli 与 run.ts 子进程）
Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -like '*entry/run.ts*' -or $_.CommandLine -like '*entry\run.ts*' -or $_.CommandLine -like '*tsx*cli.mjs*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Output ("killed node " + $_.ProcessId) } catch {}
}

# 2) 杀掉所有 run-monitor 守护 powershell，避免多个守护各自拉起实例
Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object {
    $_.CommandLine -like '*run-monitor.ps1*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Output ("killed supervisor " + $_.ProcessId) } catch {}
}

Start-Sleep -Seconds 3

# 3) 重新拉起唯一一个守护
Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile","-ExecutionPolicy","Bypass","-File","E:\project\lead-trade-radar\scripts\run-monitor.ps1" -WindowStyle Hidden
Write-Output "launched single supervisor"

Start-Sleep -Seconds 10
$run = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*entry/run.ts*' })
$tsx = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*tsx*cli.mjs*' })
$sup = @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { $_.CommandLine -like '*run-monitor.ps1*' })
Write-Output ("after relaunch: supervisor=$($sup.Count) tsx=$($tsx.Count) run=$($run.Count)")
