# 监控守护进程：加载 .env、设置代理，循环运行监控；进程退出后 5 秒自动重启。
# 由开机启动项（Startup 文件夹里的 LeadTradeRadarMonitor.vbs）在登录时调用，独立于终端会话。
$ErrorActionPreference = "Continue"
Set-Location (Split-Path -Parent $PSScriptRoot)

# 加载 .env（KEY=VALUE，跳过注释和空行）
$envFile = Join-Path (Get-Location) ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) { return }
        if ($line -match "^[A-Za-z_][A-Za-z0-9_]*=") {
            if ($line.Contains("#")) { $line = $line.Substring(0, $line.IndexOf("#")).TrimEnd() }
            $kv = $line.Split("=", 2)
            Set-Item -Path ("Env:\" + $kv[0].Trim()) -Value $kv[1].Trim()
        }
    }
}

# 代理：优先用环境里已有的，否则默认 3067
if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = "http://127.0.0.1:3067" }
$env:NODE_USE_ENV_PROXY = "1"

$root = (Get-Location)
$logPath = Join-Path $root "var\radar-live.log"
$supervisorLog = Join-Path $root "var\monitor-supervisor.log"
if (-not (Test-Path (Split-Path $logPath))) { New-Item -ItemType Directory -Path (Split-Path $logPath) -Force | Out-Null }

function Write-Sup($msg) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    "[$ts] $msg" | Out-File -Append -Encoding utf8 $supervisorLog
}

Write-Sup "==== 守护启动；代理 $env:HTTPS_PROXY；PID=$PID ===="

$tsxCli = Join-Path $root "node_modules\tsx\dist\cli.mjs"
$entry = Join-Path $root "src\entry\run.ts"

while ($true) {
    Write-Sup "启动监控进程"
    # 用 cmd 追加原始 UTF-8 输出，避免 PowerShell 重定向改成 UTF-16
    & cmd.exe /c "`"node`" `"$tsxCli`" `"$entry`" >> `"$logPath`" 2>&1"
    $code = $LASTEXITCODE
    Write-Sup "监控进程退出(代码 $code)，5 秒后重启"
    Start-Sleep -Seconds 5
}
