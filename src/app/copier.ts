/**
 * 自动跟单执行器（docs/spec.md §13）：在信号生成后把要跟的单下到跟随账户。
 *
 * 幂等：每个 (交易员, 订单指纹, 动作) 只尝试下单一次，失败不自动重试；
 * dryRun 默认安全，只记录将要下的单，不下真单。
 */

import { FuturesTradeClient, type OrderResult } from "../adapters/binance/trade.ts";
import type { CopyOrderRow, Store } from "../adapters/sqlite/store.ts";
import type { OrderSignal } from "../domain/signal.ts";
import { orderDedupeKey } from "../domain/order.ts";
import {
  decideCopy,
  type CopyContext,
  type CopyDecision,
  type CopyIntent,
  type CopySizingConfig,
  type SymbolFilters,
} from "../domain/copy.ts";
import type { Direction } from "../domain/types.ts";

export interface CopyExecutionResult {
  placed: boolean;
  dryRun: boolean;
  skipped: boolean;
  reason?: string;
  intent?: CopyIntent;
  order?: OrderResult;
  copy?: CopyOrderRow;
}

export interface CopyExecutorDeps {
  client: FuturesTradeClient;
  store: Store;
  config: CopySizingConfig;
  /** symbol → SymbolFilters，跨调用复用；缺失时会从交易所按需加载。 */
  filters: Map<string, SymbolFilters>;
  now: () => number;
  log: (message: string, extra?: Record<string, unknown>) => void;
  /** 已在本进程设置过杠杆的交易对，避免每笔都调 /fapi/v1/leverage。 */
  leverageSet: Set<string>;
}

export class CopyExecutor {
  constructor(private readonly deps: CopyExecutorDeps) {}

  async execute(signal: OrderSignal): Promise<CopyExecutionResult> {
    const { config, store, log } = this.deps;
    if (!config.enabled) {
      return { placed: false, dryRun: false, skipped: true, reason: "自动跟单未启用" };
    }

    const traderId = signal.trader.id;
    const symbol = signal.order.symbol;
    const copyKey = `${orderDedupeKey(signal.order)}|${signal.action}`;

    const existing = store.getCopyOrder(traderId, copyKey);
    if (existing) {
      return { placed: false, dryRun: false, skipped: true, reason: "该订单已处理过的跟单", copy: existing };
    }

    const ctx = await this.buildContext(signal);
    if (ctx === null) {
      store.tryReserveCopyOrder(traderId, copyKey, symbol, signal.action, "—", "BOTH", 0, 0, false);
      return { placed: false, dryRun: false, skipped: true, reason: "无法构造跟单上下文" };
    }

    const decision = decideCopy(ctx);
    if (decision.kind === "skip") {
      store.tryReserveCopyOrder(traderId, copyKey, symbol, signal.action, "—", "BOTH", 0, 0, false);
      log("跟单跳过", { trader: traderId, symbol, action: signal.action, reason: decision.reason });
      return { placed: false, dryRun: false, skipped: true, reason: decision.reason };
    }

    const intent = decision.intent;
    const reserved = store.tryReserveCopyOrder(
      traderId,
      copyKey,
      symbol,
      signal.action,
      intent.side,
      intent.positionSide,
      intent.quantity,
      intent.notionalUsd,
      intent.reduceOnly,
    );
    if (!reserved) {
      const row = store.getCopyOrder(traderId, copyKey);
      const base: CopyExecutionResult = {
        placed: false,
        dryRun: false,
        skipped: true,
        reason: "跟单已被其他线程预留",
      };
      return row ? { ...base, copy: row } : base;
    }

    if (config.dryRun) {
      store.updateCopyOrder(traderId, copyKey, "dry_run", this.dryRunMessage(intent), null);
      log("跟单干运行（未下真单）", {
        trader: traderId,
        symbol,
        action: signal.action,
        qty: intent.quantity,
        notional: intent.notionalUsd,
      });
      return { placed: false, dryRun: true, skipped: false, reason: "干运行未下单", intent };
    }

    // 先设杠杆（尽力），再下市价单。
    if (config.leverage !== null && !this.deps.leverageSet.has(symbol)) {
      try {
        const ok = await this.deps.client.setLeverage(symbol, config.leverage);
        if (ok) {
          this.deps.leverageSet.add(symbol);
        }
      } catch {
        // 杠杆设置失败不阻塞下单；下单如果因杠杆不合法会收到 4xx 并记为失败。
      }
    }

    let message: string | null = null;
    try {
      const result = await this.deps.client.placeMarketOrder(intent);
      message = `下单成功 orderId=${result.orderId}, status=${result.status}, 成交 ${result.executedQty} @ ${result.avgPrice}`;
      store.updateCopyOrder(traderId, copyKey, "placed", message, result.orderId ?? null);
      log("跟单下单成功", {
        trader: traderId,
        symbol,
        action: signal.action,
        side: intent.side,
        qty: intent.quantity,
        orderId: result.orderId,
      });
      return { placed: true, dryRun: false, skipped: false, intent, order: result };
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
      store.updateCopyOrder(traderId, copyKey, "failed", message, null);
      log("跟单下单失败", { trader: traderId, symbol, action: signal.action, error: message });
      return { placed: false, dryRun: false, skipped: true, reason: message };
    }
  }

  private async buildContext(signal: OrderSignal): Promise<CopyContext | null> {
    const { client, filters } = this.deps;
    const symbol = signal.order.symbol;

    const filter = filters.get(symbol) ?? (await this.loadFilter(symbol));
    if (!filter) {
      return null;
    }

    const markPrice = signal.markPrice ?? null;

    let followerPositionAmt = 0;
    let followerPositionSide: "LONG" | "SHORT" | "BOTH" = "BOTH";
    try {
      const positions = await client.getPositions(symbol);
      const held = positions.filter((p) => Math.abs(p.positionAmt) > 1e-9);
      if (held.length > 0) {
        followerPositionAmt = held[0]!.positionAmt;
        followerPositionSide = held[0]!.positionSide;
      }
    } catch {
      // 读持仓失败不阻塞开仓（开仓不依赖持仓），但减/平仓依赖，决策层会据此返回 skip。
    }

    return {
      action: signal.action,
      direction: signal.direction,
      symbol,
      leaderQty: signal.order.executedQty,
      leaderNotionalUsd: signal.notionalUsd,
      leaderNetBefore: signal.netBefore,
      markPrice,
      leaderAvgPrice: signal.order.avgPrice,
      follower: {
        symbol,
        positionSide: followerPositionSide,
        positionAmt: followerPositionAmt,
        entryPrice: null,
      },
      config: this.deps.config,
      filters: filter,
    };
  }

  private async loadFilter(symbol: string): Promise<SymbolFilters | null> {
    try {
      const filter = await this.deps.client.getSymbolFilters(symbol);
      this.deps.filters.set(symbol, filter);
      return filter;
    } catch {
      return null;
    }
  }

  private dryRunMessage(intent: CopyIntent): string {
    return `干运行：${intent.side} ${intent.quantity} ${intent.symbol}（${intent.positionSide} reduceOnly=${intent.reduceOnly}）预计名义约 ${intent.notionalUsd.toFixed(2)} USDT，动作=${intent.action}`;
  }
}
