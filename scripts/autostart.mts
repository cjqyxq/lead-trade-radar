import { execFileSync } from "node:child_process";

const ps = String.raw`
$ErrorActionPreference = "SilentlyContinue"
function ProcInfo($name) {
  Get-CimInstance Win32_Process -Filter "name='$name'" | ForEach-Object {
    $ppid = $_.ParentProcessId
    $parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$ppid").Name
    [pscustomobject]@{ PID=$_.ProcessId; PPID=$ppid; Parent=$parent; Cmd=$_.CommandLine }
  }
}
$all = @()
$all += ProcInfo('node.exe') | Where-Object { $_.Cmd -like '*entry/run.ts*' -or $_.Cmd -like '*tsx*cli.mjs*' }
$all += ProcInfo('powershell.exe') | Where-Object { $_.Cmd -like '*run-monitor.ps1*' }
Write-Output "=== 监控相关进程 ==="
$all | Format-Table PID,PPID,Parent -AutoSize | Out-String | Write-Output

Write-Output "=== 启动文件夹 VBS ==="
$startup = [Environment]::GetFolderPath('Startup')
Write-Output ("StartupFolder=" + $startup)
$vbs = Join-Path $startup "LeadTradeRadarMonitor.vbs"
Write-Output ("VBS exists=" + (Test-Path $vbs))
if (Test-Path $vbs) { Get-Content $vbs | Write-Output }

Write-Output "=== 计划任务 ==="
$t = Get-ScheduledTask -TaskName "LeadTradeRadarMonitor" -ErrorAction SilentlyContinue
if ($t) { Write-Output ("Task State=" + $t.State); $t.Triggers | Format-List | Out-String | Write-Output } else { Write-Output "无计划任务" }

Write-Output "=== 当前用户 / 管理员 ==="
Write-Output ("User=" + [Environment]::UserName)
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$p = New-Object Security.Principal.WindowsPrincipal($id)
Write-Output ("IsAdmin=" + $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
`;

const out = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
console.log(out);
