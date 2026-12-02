#!/usr/bin/env bash
# 一键把 lead-trade-radar 安装为 systemd 服务：
#   - 开机自启（enable）
#   - 崩溃/退出 5 秒自动重启（Restart=always + RestartSec=5）
#   - StartLimitIntervalSec=0：永不因崩溃过快而停止重启
#   - 完全由 systemd 托管，关掉 Cursor / SSH 终端都不影响
#
# 用法（在项目根目录，Ubuntu VPS 上）：
#   sudo bash deploy/install.sh
#
# 可选环境变量：
#   RUN_USER=radar  以指定用户运行（默认 root；如用非 root 需自行 chown 项目目录）
set -euo pipefail

SERVICE="lead-trade-radar"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="${RUN_USER:-root}"

echo "== 项目目录: $APP_DIR =="

# 1) 检查 Node（要求 >= 22.21）
if ! command -v node >/dev/null 2>&1; then
  echo "未找到 node。请先安装 Node 22+："
  echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -"
  echo "  sudo apt-get install -y nodejs"
  exit 1
fi
NODE_BIN="$(command -v node)"
echo "== Node: $(node -v) ($NODE_BIN) =="

# 2) 安装依赖（必须包含 devDependencies 里的 tsx）
cd "$APP_DIR"
npm ci --include=dev || npm install --include=dev

TSX_CLI="$APP_DIR/node_modules/tsx/dist/cli.mjs"
if [ ! -f "$TSX_CLI" ]; then
  echo "缺少 tsx（$TSX_CLI），请确认 npm 安装成功"; exit 1
fi

# 3) 检查 .env
if [ ! -f "$APP_DIR/.env" ]; then
  echo "⚠️  未找到 .env，请先：cp deploy/env.example .env 并填写密钥，然后重新执行本脚本。"
fi

# 4) 生成并写入 systemd 单元（用真实路径）
echo "== 写入 /etc/systemd/system/$SERVICE.service =="
sudo tee "/etc/systemd/system/$SERVICE.service" >/dev/null <<EOF
[Unit]
Description=lead-trade-radar (带单员监控 / 实时跟单)
After=network-online.target
Wants=network-online.target
# 永不被“启动过快”限制，保证出错总能继续重启
StartLimitIntervalSec=0

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=-$APP_DIR/.env
Environment=NODE_ENV=production
Environment=NODE_USE_ENV_PROXY=1
ExecStart=$NODE_BIN $TSX_CLI src/entry/run.ts
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

# 5) 启用 + 启动
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE"
sudo systemctl restart "$SERVICE"
sleep 2
sudo systemctl --no-pager --full status "$SERVICE" || true

echo
echo "==================== 完成 ===================="
echo "实时日志：  journalctl -u $SERVICE -f"
echo "重启：      sudo systemctl restart $SERVICE"
echo "停止：      sudo systemctl stop $SERVICE"
echo "取消自启：  sudo systemctl disable $SERVICE"
echo
echo "该服务由 systemd 托管：关掉 Cursor / SSH 终端都不影响；开机自启、崩溃 5 秒自动重启。"
