param([switch]$Dry)
# 历史补发启动器：设置代理环境后运行 scripts/repush.mts
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\repush.ps1 -Dry   # 只预览
#   powershell -ExecutionPolicy Bypass -File scripts\repush.ps1        # 真正发送
$root = "E:\project\lead-trade-radar"
Set-Location $root

# 让内置 fetch 走代理（与常驻监控一致，默认 127.0.0.1:3067）
$env:NODE_USE_ENV_PROXY = "1"
if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = "http://127.0.0.1:3067" }

if ($Dry) { $env:REPUSH_DRY = "1" } else { Remove-Item Env:REPUSH_DRY -ErrorAction SilentlyContinue }

npx tsx scripts/repush.mts
