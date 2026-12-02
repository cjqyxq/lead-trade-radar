/**
 * 常驻入口：systemd 用户服务调用。
 *
 * 环境变量：
 * - CONFIG_PATH  默认 <项目根>/config/traders.yaml
 * - DB_PATH      默认 <项目根>/var/radar.sqlite
 * - TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID  push=true 时必填
 * - RADAR_PUSH   1/0，覆盖配置里的 push（便于临时打开）
 */

import { fileURLToPath } from "node:url";
import { BapiClient, BapiError } from "../adapters/binance/bapi.ts";
import { createDepthFetcher, createMarkPriceFetcher } from "../adapters/binance/market.ts";
import { FuturesTradeClient, type FuturesTradeClientOptions } from "../adapters/binance/trade.ts";
import { Store } from "../adapters/sqlite/store.ts";
import { TelegramRouter, type Notifier } from "../adapters/telegram/client.ts";
import { CopyExecutor } from "../app/copier.ts";
import type { CopySizingConfig, SymbolFilters } from "../domain/copy.ts";
import { FxTwitterClient } from "../adapters/x/client.ts";
import { TraderRunner } from "../app/runner.ts";
import { loadConfig, pollMsOf, type TraderConfig } from "../config/config.ts";

const ROOT = process.env.RADAR_ROOT ?? fileURLToPath(new URL("../..", import.meta.url));
const configPath = process.env.CONFIG_PATH ?? `${ROOT}/config/traders.yaml`;
const dbPath = process.env.DB_PATH ?? `${ROOT}/var/radar.sqlite`;

const config = loadConfig(configPath);
const push = process.env.RADAR_PUSH === "1" ? true : process.env.RADAR_PUSH === "0" ? false : config.push;

const store = new Store(dbPath);
const client = new BapiClient({ fetch });
const priceOf = createMarkPriceFetcher(fetch);
const depthOf = createDepthFetcher(fetch);
const tweetSource = new FxTwitterClient({ fetch });

const log = (message: string, extra: Record<string, unknown> = {}) => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), message, ...extra }));
};

// 每个带单员可以独立配置机器人 token 所在的环境变量名（traders.yaml 的 telegramBotTokenEnv）
// 与专属聊天 id（telegramChatId）；未配置的回落到全局 fallback。
const fallbackToken = process.env.TELEGRAM_BOT_TOKEN ?? null;
const fallbackChatId = process.env.TELEGRAM_CHAT_ID ?? null;

const routes = new Map<string, { token: string; chatId: string }>();
for (const trader of config.traders) {
  if (!trader.telegramChatId) continue;
  const token = trader.telegramBotTokenEnv ? process.env[trader.telegramBotTokenEnv] : undefined;
  if (token) {
    routes.set(trader.id, { token, chatId: trader.telegramChatId });
  }
}

let notifier: Notifier | null = null;
if (push) {
  if (!fallbackToken && routes.size === 0) {
    throw new Error(
      "push=true 但没有可用的 Telegram 机器人：请设置 TELEGRAM_BOT_TOKEN，或在 traders.yaml 里给交易员配置 telegramBotTokenEnv",
    );
  }
  if (!fallbackChatId && routes.size === 0) {
    throw new Error(
      "push=true 但没有可用的 Telegram 聊天：请设置 TELEGRAM_CHAT_ID，或在 traders.yaml 里给交易员配置 telegramChatId",
    );
  }
  for (const trader of config.traders) {
    const hasRoute = routes.has(trader.id);
    if (
      trader.enabled &&
      !hasRoute &&
      (!fallbackToken || !fallbackChatId)
    ) {
      log("交易员未配置 Telegram token/chat id 且无全局回落，消息将被丢弃", { trader: trader.id });
    }
  }
  notifier = new TelegramRouter({ fetch, routes, fallbackToken, fallbackChatId });
}

// 自动跟单：构造带签名的合约交易客户端；未启用或缺少密钥时为 null，绝不下单。
const copyConfig: CopySizingConfig = {
  enabled: config.copy?.enabled ?? false,
  dryRun: config.copy?.dryRun ?? true,
  positionMode: config.copy?.positionMode ?? "hedge",
  leverage: config.copy?.leverage ?? null,
  sizing: config.copy?.sizing ?? "ratio",
  ratio: config.copy?.ratio ?? 1,
  fixedNotionalUsd: config.copy?.fixedNotionalUsd ?? 100,
  maxNotionalUsd: config.copy?.maxNotionalUsd ?? 500,
  maxPositionNotionalUsd: config.copy?.maxPositionNotionalUsd ?? null,
  symbols: config.copy?.symbols ?? [],
};

let tradeClient: FuturesTradeClient | null = null;
if (copyConfig.enabled) {
  const apiKey = process.env.BINANCE_API_KEY;
  const apiSecret = process.env.BINANCE_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error("copy.enabled=true 但缺少 BINANCE_API_KEY / BINANCE_API_SECRET");
  }
  const tradeOpts: FuturesTradeClientOptions = { apiKey, apiSecret, fetch };
  if (process.env.BINANCE_FAPI_BASE_URL) {
    tradeOpts.baseUrl = process.env.BINANCE_FAPI_BASE_URL;
  }
  tradeClient = new FuturesTradeClient(tradeOpts);
}
const copyFilters = new Map<string, SymbolFilters>();
const leverageSet = new Set<string>();
const copier =
  tradeClient !== null
    ? new CopyExecutor({
        client: tradeClient,
        store,
        config: copyConfig,
        filters: copyFilters,
        now: Date.now,
        log,
        leverageSet,
      })
    : null;

const enabledTraders = config.traders
  .filter((trader) => trader.enabled)
  .filter((trader) => {
    const row = store.getTrader(trader.id);
    if (row?.disabledReason) {
      log("跳过已停止的项目", { trader: trader.id, reason: row.disabledReason });
      return false;
    }
    return true;
  });
const runners = enabledTraders.map((trader) => makeRunner(trader, { push, notifier }, copier));

function makeRunner(
  trader: TraderConfig,
  options: { push: boolean; notifier: Notifier | null },
  copier: CopyExecutor | null,
): TraderRunner {
  return new TraderRunner(
    {
      store,
      client,
      notifier: options.notifier,
      push: options.push,
      bootstrapDays: config.bootstrapDays,
      now: Date.now,
      log,
      priceOf,
      depthOf,
      tweetSource,
      copier,
    },
    trader,
  );
}

const timers = new Map<string, NodeJS.Timeout>();
let keepalive: NodeJS.Timeout | null = null;
let stopping = false;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 币安“带单项目已关闭 / 不存在”的业务码集合：11012030=已关闭，11012028=当前项目已关闭，11021007=项目不存在。 */
const CLOSED_PROJECT_CODES = new Set(["11012030", "11012028", "11021007"]);

/** 判断是否属于“带单项目已关闭/不存在”这类**终态**错误：重试无意义，应停止监控该交易员。 */
function isProjectClosed(error: unknown): boolean {
  if (!(error instanceof BapiError)) return false;
  if (error.code && CLOSED_PROJECT_CODES.has(error.code)) return true;
  // 兜底：不同接口返回的文案略有差异，按关键字识别。
  return /项目已关闭|项目不存在|项目已下线/.test(error.message);
}

/** 停止监控时记录的具体原因（带业务码，便于排查）。 */
function closedReason(error: unknown): string {
  const code = error instanceof BapiError && error.code ? error.code : "?";
  return `带单项目已关闭或不存在（${code}）`;
}

async function startTrader(runner: TraderRunner, trader: TraderConfig, index: number): Promise<void> {
  const interval = pollMsOf(config, trader);
  // 多人时错开首轮，避免同时打接口。
  await sleep(index * Math.min(5_000, interval / 4));

  // bootstrap 失败不退出进程：单人失败不能影响其他人，systemd 也不会进 crash loop。
  while (!stopping) {
    try {
      await runner.bootstrapIfNeeded();
      break;
    } catch (error) {
      // 带单项目已关闭/不存在：重试没有意义，直接停止该交易员（先于失败计数，避免误报“连续失败”）。
      if (isProjectClosed(error)) {
        await runner.disable(closedReason(error));
        return;
      }
      await runner.reportFailure(error);
      await sleep(30_000);
    }
  }
  if (stopping) return;

  // 重开时先按 shadow 语义静默追平停机期间的订单/划转：账本连续，但不补推历史。
  if (config.skipBacklogOnStart && push) {
    const silent = makeRunner(trader, { push: false, notifier: null }, null);
    // 追平完成前不进入正式轮询，避免任何积压落到会推送的那条路径上。
    while (!stopping) {
      try {
        let signals = 0;
        // 停机很久时一次分页拉不全，循环到没有新单为止；上限防止死循环。
        for (let round = 0; round < 10; round += 1) {
          const missed = await silent.cycle();
          signals += missed.length;
          if (missed.length === 0) break;
        }
        log("启动静默追平", { trader: trader.id, signals });
        break;
      } catch (error) {
        log("启动静默追平失败", { trader: trader.id, error: String(error) });
        if (isProjectClosed(error)) {
          await runner.disable(closedReason(error));
          return;
        }
        await sleep(30_000);
      }
    }
    if (stopping) return;
    // 兜底：把正式轮询的起点钉在当前，宁可漏数据也绝不补推历史。
    runner.alignCursorToNow();
  }
  if (stopping) return;

  void tick(runner);
  const timer = setInterval(() => void tick(runner), interval);
  timers.set(runner.ref.id, timer);
  log("已排程", { trader: trader.id, intervalMs: interval });
}

async function tick(runner: TraderRunner): Promise<void> {
  if (stopping) return;
  try {
    const emitted = await runner.cycle();
    if (emitted.length > 0) {
      log("本轮信号", { trader: runner.ref.id, count: emitted.length });
    }
  } catch (error) {
    if (isProjectClosed(error)) {
      const timer = timers.get(runner.ref.id);
      if (timer) clearInterval(timer);
      timers.delete(runner.ref.id);
      await runner.disable(closedReason(error));
      return;
    }
    await runner.reportFailure(error);
  }
}

function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log("收到退出信号", { signal });
  for (const timer of timers.values()) clearInterval(timer);
  if (keepalive) clearInterval(keepalive);
  store.close();
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

void Promise.all(runners.map((runner, index) => startTrader(runner, enabledTraders[index]!, index)))
  .then(() => {
    // 所有交易员都被停用（如项目关闭）时保持进程存活，避免 systemd 每 5 秒重启。
    if (!stopping && timers.size === 0) {
      log("没有运行中的交易员，保持进程存活");
      keepalive = setInterval(() => {}, 3_600_000);
    }
  })
  .catch((error) => {
    log("启动失败", { error: String(error) });
    process.exit(1);
  });
