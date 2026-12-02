Write-Output "=== run.ts 进程 ==="
Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -like "*entry/run.ts*" -or $_.CommandLine -like "*entry\run.ts*"
} | Select-Object ProcessId, CreationDate | Format-Table -AutoSize

Write-Output "=== 守护日志(尾10) ==="
Get-Content "e:\project\lead-trade-radar\var\monitor-supervisor.log" -Tail 10 -ErrorAction SilentlyContinue

Write-Output "=== radar-live.log(尾12) ==="
Get-Content "e:\project\lead-trade-radar\var\radar-live.log" -Tail 12 -ErrorAction SilentlyContinue
