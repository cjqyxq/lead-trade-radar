param(
  [string]$Message = "chore: 同步去重修复与 systemd 部署脚本"
)
$ErrorActionPreference = "Stop"

# 仓库根目录（本脚本在 scripts/ 下，上一级就是项目根）
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $repo

Write-Host "== 仓库: $repo =="
Write-Host "== 当前分支 =="
git rev-parse --abbrev-ref HEAD

Write-Host "== 变更预览（?? 未跟踪 / M 修改）=="
git status --short

Write-Host "== 暂存全部（.gitignore 已排除 node_modules/ var/ .env *.log）=="
git add -A

# 没有任何可提交的变更则退出
git diff --cached --quiet
if ($LASTEXITCODE -eq 0) {
  Write-Host "没有需要提交的变更，结束。"
  exit 0
}

Write-Host "== 提交 =="
git commit -m $Message

Write-Host "== 推送到 origin =="
git push origin HEAD

Write-Host "== 完成，最近 3 条提交 =="
git --no-pager log --oneline -3
