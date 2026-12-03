# 给每位带单员发一条 Telegram 测试消息。
# 复用与 run-monitor 相同的代理环境，确保能访问 api.telegram.org。
$ErrorActionPreference = "Stop"
$root = "E:\project\lead-trade-radar"

# 1) 载入 .env 到当前进程环境（CRLF/引号/注释做了处理）
$envFile = Join-Path $root ".env"
if (Test-Path $envFile) {
    foreach ($line in (Get-Content -LiteralPath $envFile)) {
        $t = $line.Trim()
        if (-not $t) { continue }
        if ($t.StartsWith("#")) { continue }
        $i = $t.IndexOf("=")
        if ($i -le 0) { continue }
        $k = $t.Substring(0, $i).Trim()
        $v = $t.Substring($i + 1).Trim()
        if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
            $v = $v.Substring(1, $v.Length - 2)
        }
        [Environment]::SetEnvironmentVariable($k, $v, "Process")
    }
}

# 2) 与 run-monitor 一致的代理设置（.env 若已配 HTTPS_PROXY 则沿用）
if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = "http://127.0.0.1:3067" }
$env:NODE_USE_ENV_PROXY = "1"

# 3) 运行测试脚本
Set-Location $root
node "$root\node_modules\tsx\dist\cli.mjs" "$root\scripts\test-telegram.mts"
exit $LASTEXITCODE
