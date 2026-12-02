# 部署到 Ubuntu VPS（systemd 托管，24/7）

目标：在 Ubuntu 上用 systemd 常驻运行「带单员监控 + Telegram 推送 + 实时跟单」。
**完全脱离 Cursor / SSH 终端**：开机自启、崩溃 5 秒自动重启、永不被“启动过快”限制放弃。

---

## 为什么不用 `npm start`

`package.json` 的 `start` 是 **Bash 语法**（`NODE_USE_ENV_PROXY=1 HTTPS_PROXY=${...} tsx ...`），
进程还挂在当前终端下，关终端/关 Cursor 就没了。systemd 才是正解（本目录的 `install.sh` + 单元）。

---

## 一次性安装（推荐）

在 VPS 上，项目根目录执行：

```bash
# 0) 若从 Windows 拷来，先把换行转成 LF（关键，否则 bash 报 '\r' 错、systemd 解析异常）
sudo apt-get install -y dos2unix 2>/dev/null || true
dos2unix deploy/install.sh deploy/env.example deploy/lead-trade-radar.service 2>/dev/null \
  || sed -i 's/\r$//' deploy/install.sh deploy/env.example deploy/lead-trade-radar.service

# 1) 安装 Node 22+（已装可跳过）
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v          # 应为 v22.x（engines 要求 >= 22.21）

# 2) 进入项目目录（代码需已放到这里）
cd /opt/lead-trade-radar

# 3) 配置环境变量（用 nano 新建，保证是 LF 换行）
cp deploy/env.example .env
nano .env        # 填 TELEGRAM_* / 各 *_BOT_TOKEN / （可选）BINANCE_* / HTTPS_PROXY

# 4) 一键安装为 systemd 服务（自动装依赖 + 生成单元 + 开机自启 + 启动）
sudo bash deploy/install.sh
```

`install.sh` 会用**真实路径**生成 `/etc/systemd/system/lead-trade-radar.service`，所以项目放哪都行。

> `.env` 必须写成纯 `KEY=VALUE`：不要 `export`、不要行内注释、值不要加引号（systemd 的 EnvironmentFile 规则）。

---

## 关于代理

- VPS 在境外能直连币安：`.env` 里 **不填** `HTTPS_PROXY` 即可（单元里的 `NODE_USE_ENV_PROXY=1` 在无代理时等同直连）。
- VPS 需要代理才能访问币安：`.env` 里填 `HTTPS_PROXY=http://127.0.0.1:端口`，并确保代理程序也自启（如 systemd 服务）。

---

## 常用运维

```bash
journalctl -u lead-trade-radar -f            # 实时日志
journalctl -u lead-trade-radar --since "1 hour ago"
sudo systemctl restart lead-trade-radar      # 重启
sudo systemctl stop    lead-trade-radar      # 停止
sudo systemctl disable lead-trade-radar      # 取消开机自启
systemctl is-enabled lead-trade-radar        # 是否开机自启
systemctl is-active  lead-trade-radar        # 是否在运行
```

## 自愈能力（为什么“出错能自动恢复”）

- `Restart=always` + `RestartSec=5`：进程无论怎么退出（崩溃、异常、被 kill），5 秒后自动拉起。
- `StartLimitIntervalSec=0`：即使短时间连续崩溃，也**不会**触发 systemd 的“启动过快就放弃”，会一直重启。
- 程序内部另有“发件箱原子认领”，即便偶发多实例也不会重复推送。

> 若进程因 `.env`/配置错误导致启动即崩，会每 5 秒重启一次；`journalctl -u lead-trade-radar` 可看到具体报错，修好配置后 `sudo systemctl restart lead-trade-radar` 即可。

---

## 手动安装（不想用 install.sh 时）

```bash
cd /opt/lead-trade-radar
npm ci --include=dev          # 必须装到 devDependencies 里的 tsx
# 用真实路径替换模板里的 /opt/lead-trade-radar 后：
sudo cp deploy/lead-trade-radar.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now lead-trade-radar
sudo systemctl status lead-trade-radar
```

---

## 数据与日志

- 数据库：`var/radar.sqlite`（相对 WorkingDirectory）
- 日志：journald（`journalctl -u lead-trade-radar`）
- 首次启动会 bootstrap 最近 `bootstrapDays` 天订单静默建账本（不推送）；
  `skipBacklogOnStart: true` 时重启只推启动后的新单。若希望重启也补推停机期间的漏单，设为 `false`（systemd 极少重启，量很小）。

---

## 打开自动跟单（谨慎）

```yaml
# config/traders.yaml
copy:
  enabled: true
  dryRun: true        # 先 true 观察；确认无误再改 false 真下单
  positionMode: hedge
  sizing: ratio
  ratio: 1.0
  maxNotionalUsd: 500
```

`.env` 填只开**合约交易权限**的 `BINANCE_API_KEY/SECRET`；先 `dryRun: true` 验证，再小资金开 `dryRun: false`。

---

## 与 Windows 方案的关系

Windows 上的 Startup VBS / 计划任务只在 Windows 用。**Ubuntu 上一律用 systemd（本目录）**，
它由系统任务计划服务托管，关掉 Cursor / SSH 终端都不影响。
