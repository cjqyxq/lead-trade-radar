/**
 * 给每位带单员发一条 Telegram 测试消息，验证其专属机器人/聊天连通。
 * 用法（Windows 会用 test-telegram.ps1 设置代理后调用；Linux 可用 systemd 同款环境变量直接跑）：
 *   npx tsx scripts/test-telegram.mts
 * 不打印任何 token/密钥。
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config/config.ts";
import { TelegramRouter } from "../src/adapters/telegram/client.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

// 载入 .env（纯 KEY=VALUE；已存在的环境变量不覆盖）
const envPath = `${ROOT}/.env`;
if (existsSync(envPath)) {
  for (const raw of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

const config = loadConfig(`${ROOT}/config/traders.yaml`);
const fallbackToken = process.env.TELEGRAM_BOT_TOKEN ?? null;
const fallbackChatId = process.env.TELEGRAM_CHAT_ID ?? null;

const routes = new Map<string, { token: string; chatId: string }>();
for (const t of config.traders) {
  if (!t.telegramChatId) continue;
  const token = t.telegramBotTokenEnv ? process.env[t.telegramBotTokenEnv] : undefined;
  if (token) routes.set(t.id, { token, chatId: t.telegramChatId });
}

const router = new TelegramRouter({ fetch, routes, fallbackToken, fallbackChatId });

const stamp = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
let ok = 0;
let fail = 0;

console.log(`开始测试 ${config.traders.length} 位带单员的 Telegram 发送（时间 ${stamp}）\n`);

for (const t of config.traders) {
  const own = routes.has(t.id);
  const text =
    `🧪 【测试消息】\n带单员：${t.label}\nID：${t.id}\n` +
    `机器人：${own ? "专属" : "全局回落"}\n时间：${stamp}\n\n（此消息用于验证机器人连通，可忽略）`;
  try {
    const res = await router.sendMessage(t.id, text);
    ok += 1;
    console.log(
      `✅ ${t.id.padEnd(18)} ${t.label.padEnd(12)} 发送成功  messageId=${res.messageId}  [${own ? "专属机器人" : "全局回落"}]`,
    );
  } catch (error) {
    fail += 1;
    const msg = error instanceof Error ? error.message : String(error);
    console.log(`❌ ${t.id.padEnd(18)} ${t.label.padEnd(12)} 发送失败  ${msg}  [${own ? "专属机器人" : "全局回落"}]`);
  }
  await new Promise((r) => setTimeout(r, 300)); // 轻微间隔，避免触发限流
}

console.log(`\n完成：成功 ${ok} / 失败 ${fail} / 共 ${config.traders.length}`);
process.exit(fail > 0 ? 1 : 0);
