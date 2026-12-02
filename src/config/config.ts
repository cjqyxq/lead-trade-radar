/**
 * 配置加载（config/traders.yaml）。用 zod 校验，写错字段启动即失败。
 */

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const traderSchema = z.object({
  id: z.string().min(1),
  portfolioId: z.string().min(5),
  label: z.string().min(1),
  enabled: z.boolean().default(true),
  pollSeconds: z.number().int().min(30).optional(),
  /**
   * 该交易员专属的 Telegram 聊天 id（私聊或群组，负数是群）。
   * 不填则回落到全局 TELEGRAM_CHAT_ID；每个带单员可以推送到不同群。
   */
  telegramChatId: z.string().min(1).optional(),
  /** 特定机器人 token 所在的环境变量名；不在配置文件中保存 token 本身。 */
  telegramBotTokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  /** X 用户名（不带 @）；填了才会在信号推送成功后附带他的新推文。 */
  xHandle: z
    .string()
    .regex(/^[A-Za-z0-9_]{1,15}$/, "xHandle 只能是 1-15 位字母、数字或下划线")
    .optional(),
  /** 单次最多推送多少条新推文；超出的更早推文跳过。 */
  xMaxTweetsPerPush: z.number().int().min(1).max(50).optional(),
});

/** 自动跟单（实时下单）配置；默认关闭，且默认 dryRun，避免误下真单。 */
const copySchema = z.object({
  /** 总开关；false 时完全不接触下单接口。 */
  enabled: z.boolean().default(false),
  /** true = 只记录「将要下的单」并写日志，不下真单（默认安全）。 */
  dryRun: z.boolean().default(true),
  /** 跟随账户的持仓模式：hedge=双向（LONG/SHORT），oneway=单向（BOTH + reduceOnly）。 */
  positionMode: z.enum(["hedge", "oneway"]).default("hedge"),
  /** 下单前对该币种设置的杠杆；不填则不改账户现有杠杆。 */
  leverage: z.number().int().min(1).max(125).optional(),
  /** 仓位计算方式：ratio=按带单员名义额的倍数，fixed=每笔固定名义额。 */
  sizing: z.enum(["ratio", "fixed"]).default("ratio"),
  /** sizing=ratio 时的倍数：1=与带单员同名义额，0.5=一半。 */
  ratio: z.number().positive().default(1),
  /** sizing=fixed 时，每笔开/加仓的名义额（USDT）。 */
  fixedNotionalUsd: z.number().positive().default(100),
  /** 单笔名义额硬上限（USDT），防止带单员巨单拖垮账户。 */
  maxNotionalUsd: z.number().positive().default(500),
  /** 单币种推定持仓名义上限（USDT）；不填则不限制。 */
  maxPositionNotionalUsd: z.number().positive().optional(),
  /** 只跟这些交易对（如 ETHUSDT）；为空=全部。 */
  symbols: z.array(z.string().min(1)).default([]),
});

const configSchema = z.object({
  pollSeconds: z.number().int().min(30).default(60),
  bootstrapDays: z.number().int().min(1).max(30).default(14),
  push: z.boolean().default(false),
  /** true = 启动时把停机期间的订单/划转静默入库，不补推历史，只推启动后的新单。 */
  skipBacklogOnStart: z.boolean().default(false),
  copy: copySchema.optional(),
  traders: z.array(traderSchema).min(1),
});

export type TraderConfig = z.infer<typeof traderSchema>;
export type CopyConfig = z.infer<typeof copySchema>;
export type AppConfig = z.infer<typeof configSchema>;

export function loadConfig(path: string): AppConfig {
  const raw = parse(readFileSync(path, "utf8")) as unknown;
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`配置校验失败：${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const ids = new Set<string>();
  for (const trader of parsed.data.traders) {
    if (ids.has(trader.id)) {
      throw new Error(`交易员 id 重复：${trader.id}`);
    }
    ids.add(trader.id);
  }
  return parsed.data;
}

export function pollMsOf(config: AppConfig, trader: TraderConfig): number {
  return (trader.pollSeconds ?? config.pollSeconds) * 1000;
}
