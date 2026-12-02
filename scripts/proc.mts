import { execFileSync } from "node:child_process";

const script = `
$run = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*entry/run.ts*' });
$tsx = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -like '*tsx*cli.mjs*' });
$sup = @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { $_.CommandLine -like '*run-monitor.ps1*' });
"sup=$($sup.Count) tsx=$($tsx.Count) run=$($run.Count)"
$run | ForEach-Object { "run PID $($_.ProcessId) started $($_.CreationDate)" }
$sup | ForEach-Object { "sup PID $($_.ProcessId) started $($_.CreationDate)" }
`;

const out = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" });
console.log(out);
