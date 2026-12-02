$sup = @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { $_.CommandLine -like '*run-monitor.ps1*' })
$tsx = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*tsx*cli.mjs*' })
$run = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*entry/run.ts*' })
Write-Output ("supervisor(powershell run-monitor) = " + $sup.Count)
$sup | ForEach-Object { Write-Output ("  sup PID " + $_.ProcessId) }
Write-Output ("tsx cli = " + $tsx.Count)
$tsx | ForEach-Object { Write-Output ("  tsx PID " + $_.ProcessId) }
Write-Output ("run.ts = " + $run.Count)
$run | ForEach-Object { Write-Output ("  run PID " + $_.ProcessId) }
