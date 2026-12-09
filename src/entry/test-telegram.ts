/**
 * 发送一条测试消息，验证某个带单员的专属机器人 + 聊天是否配置正确、状态正常。
 *
 * 与生产推送走完全相同的 TelegramClient（同样的 token/chat 路由与网络路径），
 * 但不读订单、不写数据库、不依赖轮询——只发一条，确认链路通。
 *
 * 用法：
 *   npm run test-telegram               # 默认测 sky
 *   npm run test-telegram -- aoying     # 指定其他带单员 id
 *   npm run test-telegram -- sky 自定义文字
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config/config.ts";
import { TelegramClient } from "../adapters/telegram/client.ts";

const ROOT = process.env.RADAR_ROOT ?? fileURLToPath(new URL("../..", import.meta.url));

// 本地手工运行：自动加载项目根的 .env；systemd 下环境变量已注入，加载同样无害。
const envPath = `${ROOT}/.env`;
if (existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch {
    // 老版本 Node 不支持 loadEnvFile 时忽略，回落到已注入的环境变量。
  }
}

/** 取环境变量并去掉可能残留的行尾注释（如 `TOKEN=xxx   # 备注`）与首尾空白。 */
function cleanEnv(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = value.replace(/\s+#.*$/, "").trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

const configPath = process.env.CONFIG_PATH ?? `${ROOT}/config/traders.yaml`;
const config = loadConfig(configPath);

async function main(): Promise<number> {
  const traderId = process.argv[2] ?? "sky";
  const trader = config.traders.find((t) => t.id === traderId);
  if (!trader) {
    console.error(`找不到交易员：${traderId}。可用：${config.traders.map((t) => t.id).join(", ")}`);
    return 1;
  }

  const tokenVarName = trader.telegramBotTokenEnv;
  const token = cleanEnv(tokenVarName ? process.env[tokenVarName] : undefined);
  if (!token) {
    console.error(`❌ 交易员 ${traderId} 的机器人 token 未配置：请在 .env 设置 ${tokenVarName ?? "(未指定 telegramBotTokenEnv)"}`);
    return 1;
  }

  const chatId = cleanEnv(trader.telegramChatId ?? process.env.TELEGRAM_CHAT_ID ?? undefined);
  if (!chatId) {
    console.error(`❌ 交易员 ${traderId} 的 chat id 未配置：请设置 telegramChatId 或 TELEGRAM_CHAT_ID`);
    return 1;
  }

  const customText = process.argv[3];
  const text =
    customText ??
    [
      `✅ ${trader.label} 测试消息`,
      `这是一条用于验证机器人「${tokenVarName}」+ 聊天 ${chatId} 是否正常的状态测试。`,
      `时间：${new Date().toISOString()}`,
    ].join("\n");

  // 先 getMe 校验 token 是否有效（拿到机器人真实用户名），再发消息。
  try {
    const meResp = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(15_000),
    });
    const me = (await meResp.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { username?: string };
      description?: string;
    };
    if (!me.ok) {
      console.error(`❌ getMe 失败（token 可能无效）：${me.description ?? meResp.status}`);
      return 1;
    }
    console.log(`机器人：@${me.result?.username ?? "?"}   聊天：${chatId}`);
  } catch (error) {
    console.error(`❌ 连接 Telegram 失败（检查网络/代理）：${String(error)}`);
    return 1;
  }

  try {
    const client = new TelegramClient({ token, chatId, fetch });
    const result = await client.sendMessage(text);
    console.log(`✅ 测试消息已发送成功，message_id=${result.messageId ?? "?"}`);
    return 0;
  } catch (error) {
    console.error(`❌ 发送失败：${String(error)}`);
    return 1;
  }
}

// 不用 process.exit()：避免 undici 代理连接在 teardown 时触发 libuv 断言（Windows 上尤为明显），
// 改设 exitCode 让事件循环自然退出，跨平台更稳。
process.exitCode = await main();
