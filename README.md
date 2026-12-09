# lead-trade-radar

监控币安合约带单员的**已成交委托**，每笔整理成一条 Telegram 信号，供人手动跟单。
不下单、不持有交易 API Key、不计算建议仓位。

规则与口径见 [`docs/spec.md`](docs/spec.md)。

## 能力

- 带单员隐藏持仓（`positionShow=false`）也能跟：站内订单流是公开的。
- 用订单流重建推定持仓，用已平仓位记录校准锚点。
- 平仓消息带杠杆、ROI、持有时间。
- 可配置在信号推送成功后，补推该带单员 X 上的新推文（按推文 ID 去重，不重复刷屏）。
- 多人配置；首次启动静默建基线，不刷屏。
- 接口字段变化、连续拉取失败（带底层网络原因）、恢复、带单员停单都会告警。

## 快速开始

```bash
cd ~/projects/lead-trade-radar
npm install
cp .env.example .env && chmod 600 .env   # 填 Telegram token / chat id

# 本地预览：bootstrap + 跑一轮，只打印不发；默认写 var/preview.sqlite，不碰生产库
npm run once

# 回放最近的真实订单，看消息长什么样
npm run replay

# 影子期统计：延迟 p50/p90、信号量、推定持仓
npm run stats

# 预览配置的 X 账号最近推文（只打印，不发、不写库）
npm run tweets

# 给某个带单员的专属机器人发一条测试消息，验证 token/chat 配置与链路是否正常
npm run test-telegram            # 默认测 sky
npm run test-telegram -- aoying  # 指定其他带单员 id
```

## 配置

`config/traders.yaml`：

```yaml
pollSeconds: 60
bootstrapDays: 14
push: false          # true 才会发 Telegram
skipBacklogOnStart: false  # true = 启动时静默追平停机期间的数据，不补推历史

traders:
  - id: aoying
    portfolioId: "5075281354358777856"   # 带单页 URL 末尾的数字
    label: 熬鹰资本
    enabled: true
    xHandle: thankUcrypto               # 可选：信号推送后补推他的 X 新推文
    xMaxTweetsPerPush: 10               # 可选：单次最多合并几条，默认 10
```

`portfolioId` 取 `https://www.binance.com/zh-CN/copy-trading/lead-details/<这串数字>`。

每个交易员可选配置 `telegramChatId`（私聊或群组，群组为负数），信号会推到该聊天；不填则回落到全局 `TELEGRAM_CHAT_ID`，从而让不同带单员推到不同的 Telegram 群/私聊。

## 自动跟单（实时下单）

在原「只出信号、人工跟单」基础上，可选开启自动跟单：读取带单员的已成交委托，自动在跟随账户的币安合约下对应的市价单。

### 安全默认
- `copy.enabled` 默认 `false`：完全不接触下单接口。
- `copy.dryRun` 默认 `true`：只记录「将要下的单」并写日志，不下真单。
- 每个 (交易员, 订单指纹, 动作) 只尝试下单一次，失败不自动重试，避免重复成交。
- `maxNotionalUsd` 做单笔硬上限；`maxPositionNotionalUsd` 做单币种持仓名义上限。

### 仓位计算
- `sizing: ratio`：跟单名义额 = 带单员本笔名义额 × `ratio`（再封顶到 `maxNotionalUsd`）。
- `sizing: fixed`：每笔开/加仓固定 `fixedNotionalUsd`。
- 开/加仓：多头 BUY、空头 SELL；减/平仓：按带单员减仓比例等比减跟随持仓，平仓则平掉跟随全部持仓。
- `positionMode: hedge` 使用双向持仓（LONG/SHORT）；`oneway` 使用单向（BOTH + reduceOnly）。

### 环境变量
| 变量 | 说明 |
|---|---|
| `BINANCE_API_KEY` | 合约 API Key（copy.enabled=true 时必填） |
| `BINANCE_API_SECRET` | 合约 API Secret |
| `BINANCE_FAPI_BASE_URL` | 合约 API 域名，测试网用 `https://testnet.binancefuture.com` |

需要给 API Key 开启「合约交易」权限，**不要**把 Key/Secret 写进配置文件或提交到版本库。

> 风险提示：自动下单会直接产生真实成交，带单员的订单延迟、滑点、强平风险由跟随者自行承担。建议先用 `dryRun: true` 与测试网验证，再在小资金上开启。

## 常驻

```bash
mkdir -p ~/.config/systemd/user
cp deploy/lead-trade-radar.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now lead-trade-radar
journalctl --user -u lead-trade-radar -f
```

`deploy/lead-trade-radar.service` 用 `%h` 表示当前用户 home，默认假定项目在
`~/projects/lead-trade-radar`；Node 路径按自己的安装位置改。

## 环境变量

| 变量 | 说明 |
|---|---|
| `TELEGRAM_BOT_TOKEN` | BotFather 给的 token |
| `TELEGRAM_CHAT_ID` | 私聊或群组 id |
| `RADAR_PUSH` | `1`/`0`，临时覆盖配置里的 push |
| `CONFIG_PATH` | 默认 `config/traders.yaml` |
| `DB_PATH` | 默认 `var/radar.sqlite` |
| `HTTPS_PROXY` | 默认 `http://127.0.0.1:7890`（启动脚本已设） |

## 数据与免责声明

- `test/fixtures/` 是 2026-11-14 从币安带单页抓的**公开数据**，包含带单员公开昵称、
  portfolioId 与已成交委托字段，仅用于离线回放测试，不代表任何投资建议。
- `test/fixtures/x-statuses.json` 是同日从 fxtwitter 公开接口抓的推文，仅用于解析测试。
- 本项目与币安、X 无关联；币安站内接口与 fxtwitter 镜像都是第三方服务，没有 SLA，可能随时失效。
- 只做信号呈报，不下单、不持有交易 API Key、不计算建议仓位。交易风险自负。

## 开发

```bash
npm run typecheck
npm test          # 离线，用 test/fixtures 里的真实响应回放
```

`test/fixtures/` 是 2026-11-14 从币安抓的真实响应：

- `orders-14d.json`：14 天 60 笔订单
- `positions.json`：108 条已平仓位
- `detail.json`：带单员详情

## 排错

| 现象 | 处理 |
|---|---|
| `SchemaChangedError` | 币安字段变了，先看 `docs/spec.md §2` 和原始响应，改适配器与 fixture |
| `全部端点不可用` | 检查代理；确认 `friendly` 路径是否也失效（`public` 已失效） |
| 消息延迟很大 | 看消息里的「延迟 Ns」，这是币安发布延迟 + 轮询间隔 |
| 推文不推送 | 确认该交易员配了 `xHandle`、`push: true`；跑 `npm run tweets` 检查代理与接口，日志搜「推文拉取失败」 |
| 重启后不补发 | 设计如此；需要补发就删 `var/radar.sqlite` 里的 `lead_order` 行 |
