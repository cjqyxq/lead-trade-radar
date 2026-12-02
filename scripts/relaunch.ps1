$ErrorActionPreference = "Continue"

# 1) 杀掉旧的 run.ts 监控进程
Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -like '*entry/run.ts*' -or $_.CommandLine -like '*entry\run.ts*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Output ("killed node " + $_.ProcessId) } catch {}
}

# 2) 杀掉旧的 run-monitor.ps1 守护进程
Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object {
    $_.CommandLine -like '*run-monitor.ps1*'
} | ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Output ("killed supervisor " + $_.ProcessId) } catch {}
}

Start-Sleep -Seconds 2

# 3) 写入开机自启 VBS 到真实启动文件夹
$startup = "C:\Users\chen\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup"
$vbs = Join-Path $startup "LeadTradeRadarMonitor.vbs"
$content = "Set sh = CreateObject(""WScript.Shell"")`r`nsh.Run ""powershell.exe -NoProfile -ExecutionPolicy Bypass -File """"E:\project\lead-trade-radar\scripts\run-monitor.ps1"""""", 0, False`r`n"
Set-Content -Path $vbs -Value $content -Encoding ASCII
Write-Output ("VBS exists=" + (Test-Path $vbs))

# 4) 立即拉起守护（隐藏窗口，脱离本次命令）
Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile","-ExecutionPolicy","Bypass","-File","E:\project\lead-trade-radar\scripts\run-monitor.ps1" -WindowStyle Hidden
Write-Output "supervisor launched"

Start-Sleep -Seconds 9
$count = (Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -like '*entry/run.ts*' -or $_.CommandLine -like '*entry\run.ts*'
} | Measure-Object).Count
Write-Output ("run.ts node processes now: " + $count)
