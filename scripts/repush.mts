/**
 * 历史补发：把数据库里「昨天 0 点 → 现在」的推送信息按时间顺序重新发到 Telegram。
 *
 * 复用 run.ts 的装配方式：按 config/traders.yaml 的 telegramBotTokenEnv/telegramChatId 路由到各自机器人。
 * 需要代理时，请用 scripts/repush.ps1 启动（它会设置 NODE_USE_ENV_PROXY=1 与 HTTPS_PROXY）。
 *
 * 环境变量：
 * - CONFIG_PATH 默认 <根>/config/traders.yaml
 * - DB_PATH     默认 <根>/var/radar.sqlite
 * - REPUSH_FROM / REPUSH_TO  可选，毫秒时间戳，覆盖默认窗口
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Store } from "../adapters/sqlite/store.ts";
import { TelegramRouter, TelegramError } from "../adapters/telegram/client.ts";
import { loadConfig } from "../config/config.ts";

const ROOT = process.env.RADAR_ROOT ?? fileURLToPath(new URL("..", import.meta.url));

// 加载 .env（KEY=VALUE，兼容 CRLF / export / 整行注释），供 token 使用
function loadEnv(): void {
  const envPath = join(ROOT, ".env");
  if (!existsSync(envPath)) return;
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const m = t.replace(/^export\s+/, "").match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2] ?? "";
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]!] = v;
  }
}
loadEnv();

const configPath = process.env.CONFIG_PATH ?? `${ROOT}/config/traders.yaml`;
const dbPath = process.env.DB_PATH ?? `${ROOT}/var/radar.sqlite`;

const config = loadConfig(configPath);
const store = new Store(dbPath);

// 与 run.ts 一致的路由装配
const fallbackToken = process.env.TELEGRAM_BOT_TOKEN ?? null;
const fallbackChatId = process.env.TELEGRAM_CHAT_ID ?? null;
const routes = new Map<string, { token: string; chatId: string }>();
for (const trader of config.traders) {
  if (!trader.telegramChatId) continue;
  const token = trader.telegramBotTokenEnv ? process.env[trader.telegramBotTokenEnv] : undefined;
  if (token) routes.set(trader.id, { token, chatId: trader.telegramChatId });
}
const notifier = new TelegramRouter({ fetch, routes, fallbackToken, fallbackChatId, timeoutMs: 15_000, maxAttempts: 4 });

// 时间窗口：默认「昨天 0 点 → 现在」（本地时区）
const now = Date.now();
const startOfToday = new Date();
startOfToday.setHours(0, 0, 0, 0);
const defaultFrom = startOfToday.getTime() - 24 * 60 * 60 * 1000;
const from = process.env.REPUSH_FROM ? Number(process.env.REPUSH_FROM) : defaultFrom;
const to = process.env.REPUSH_TO ? Number(process.env.REPUSH_TO) : now;

function fmt(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

type Row = { trader_id: string; action: string; created_at: number; text: string };
const includeAlerts = process.env.REPUSH_INCLUDE_ALERTS === "1";
const whereAction = includeAlerts ? "" : " AND action <> 'alert'";
const rows = store.db
  .prepare(
    `SELECT trader_id, action, created_at, text FROM signal
     WHERE created_at >= ? AND created_at <= ?${whereAction}
     ORDER BY created_at ASC, rowid ASC`,
  )
  .all(from, to) as Row[];

console.log(`窗口: ${fmt(from)}  →  ${fmt(to)}`);
console.log(`共 ${rows.length} 条待补发`);
const byAction: Record<string, number> = {};
const byTrader: Record<string, number> = {};
for (const r of rows) {
  byAction[r.action] = (byAction[r.action] ?? 0) + 1;
  byTrader[r.trader_id] = (byTrader[r.trader_id] ?? 0) + 1;
}
console.log("按动作:", JSON.stringify(byAction));
console.log("按交易员:", JSON.stringify(byTrader));

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const GAP_MS = Number(process.env.REPUSH_GAP_MS ?? 1200); // 限速，避免触发 Telegram 429
const dry = process.env.REPUSH_DRY === "1";

let ok = 0;
let fail = 0;
for (let i = 0; i < rows.length; i += 1) {
  const r = rows[i]!;
  if (dry) {
    console.log(`[${i + 1}/${rows.length}] ${fmt(r.created_at)} | ${r.trader_id} | ${r.action} | ${r.text.replace(/\n/g, " ").slice(0, 70)}`);
    continue;
  }
  const text = `🔁 历史补发（${fmt(r.created_at)}）\n${r.text}`;
  try {
    await notifier.sendMessage(r.trader_id, text);
    ok += 1;
    console.log(`[${i + 1}/${rows.length}] ✓ ${r.trader_id} ${r.action} ${fmt(r.created_at)}`);
  } catch (error) {
    fail += 1;
    const msg = error instanceof TelegramError ? `${error.status} ${error.message}` : String(error);
    console.log(`[${i + 1}/${rows.length}] ✗ ${r.trader_id} ${r.action} ${fmt(r.created_at)} -> ${msg}`);
  }
  if (i < rows.length - 1) await sleep(GAP_MS);
}

if (dry) {
  console.log(`(dry-run) 以上 ${rows.length} 条将被补发；去掉 REPUSH_DRY 即真正发送。`);
} else {
  console.log(`完成：成功 ${ok}，失败 ${fail}，共 ${rows.length}`);
}
await store.db.close();
