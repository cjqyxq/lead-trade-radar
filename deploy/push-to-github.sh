#!/usr/bin/env bash
# 在 VPS 的项目目录里运行：把当前目录提交并推送到你指定的 GitHub 仓库。
# 会自动确保 .env / var/ / node_modules/ 等敏感内容不被提交。
#
# 用法：
#   bash deploy/push-to-github.sh <仓库URL> [分支] [邮箱]
# 例：
#   bash deploy/push-to-github.sh https://github.com/你的用户名/lead-trade-radar.git main 361973361@qq.com
set -euo pipefail

REPO_URL="${1:?用法: bash deploy/push-to-github.sh <仓库URL> [分支] [邮箱]}"
BRANCH="${2:-main}"
EMAIL="${3:-361973361@qq.com}"
NAME="${GIT_NAME:-$EMAIL}"

cd "$(dirname "${BASH_SOURCE[0]}")/.."
echo "== 工作目录: $(pwd) =="

# 1) 安全：确保敏感文件被忽略（含真实密钥/数据库/依赖）
touch .gitignore
for p in ".env" "var/" "node_modules/" "coverage/" "*.log"; do
  grep -qxF "$p" .gitignore 2>/dev/null || echo "$p" >> .gitignore
done

# 2) 若之前误加入索引，从索引移除（不会删物理文件）
git rm -r --cached .env          >/dev/null 2>&1 || true
git rm -r --cached var           >/dev/null 2>&1 || true
git rm -r --cached node_modules  >/dev/null 2>&1 || true

# 3) 初始化 + 身份
git init -q
git config user.name  "$NAME"
git config user.email "$EMAIL"

# 4) 远程
git branch -M "$BRANCH"
git remote remove origin >/dev/null 2>&1 || true
git remote add origin "$REPO_URL"

# 5) 提交
git add -A
echo "===== 即将提交的文件（务必确认不含 .env / var / node_modules）====="
git status --short
if git diff --cached --quiet; then
  echo "(没有可提交的变更)"
else
  git commit -q -m "init: 从 VPS 导入 lead-trade-radar"
fi

# 6) 推送
echo "===== 开始推送（HTTPS 方式会提示输入 用户名 + PAT，不是账号密码）====="
git push -u origin "$BRANCH"
echo "完成 -> $REPO_URL ($BRANCH)"
