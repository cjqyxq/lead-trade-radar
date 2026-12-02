import { describe, expect, it } from "vitest";
import { Store } from "../src/adapters/sqlite/store.ts";
import type { CopyOrderRow } from "../src/adapters/sqlite/store.ts";
import type { FuturesTradeClient, OrderResult } from "../src/adapters/binance/trade.ts";
import type { CopyExecutorDeps } from "../src/app/copier.ts";
import { CopyExecutor } from "../src/app/copier.ts";
import {
  decideCopy,
  type CopyContext,
  type CopySizingConfig,
  type SymbolFilters,
  type FollowerPosition,
  type CopyIntent,
} from "../src/domain/copy.ts";
import type { Action } from "../src/domain/order.ts";
import type { ClosedPosition, LeadOrder, TraderDetail } from "../src/domain/types.ts";
import { TraderRunner } from "../src/app/runner.ts";
import { loadDetail, loadOrders, loadPositions } from "./helpers.ts";
import type { BapiClient } from "../src/adapters/binance/bapi.ts";

const baseCfg: CopySizingConfig = {
  enabled: true,
  dryRun: false,
  positionMode: "hedge",
  leverage: null,
  sizing: "ratio",
  ratio: 1,
  fixedNotionalUsd: 100,
  maxNotionalUsd: 500,
  maxPositionNotionalUsd: null,
  symbols: [],
};

const filters: SymbolFilters = { symbol: "ETHUSDT", stepSize: 0.001, minQty: 0.001, minNotional: 5 };

function follower(side: "LONG" | "SHORT", amt: number): FollowerPosition {
  return { symbol: "ETHUSDT", positionSide: side, positionAmt: side === "LONG" ? amt : -amt, entryPrice: null };
}

function makeCtx(partial: Partial<CopyContext>): CopyContext {
  return {
    action: "open",
    direction: "LONG",
    symbol: "ETHUSDT",
    leaderQty: 1,
    leaderNotionalUsd: 2_000,
    leaderNetBefore: null,
    markPrice: 2000,
    leaderAvgPrice: 2000,
    follower: follower("LONG", 0),
    config: baseCfg,
    filters,
    ...partial,
  };
}

describe("自动跟单决策 (decideCopy)", () => {
  it("ratio 套用：开多，名义额与带单员一致", () => {
    const cfg = { ...baseCfg, maxNotionalUsd: 10_000 };
    const d = decideCopy(makeCtx({ action: "open", direction: "LONG", leaderNotionalUsd: 4_000, config: cfg }));
    if (d.kind !== "intent") throw new Error("expected intent");
    expect(d.intent.side).toBe("BUY");
    expect(d.intent.positionSide).toBe("LONG");
    expect(d.intent.reduceOnly).toBe(false);
    expect(d.intent.quantity).toBeCloseTo(2, 4);
    expect(d.intent.notionalUsd).toBeCloseTo(4_000, 2);
  });

  it("fixed 套用：每笔固定名义额", () => {
    const cfg: CopySizingConfig = { ...baseCfg, sizing: "fixed", fixedNotionalUsd: 300 };
    const d = decideCopy(
      makeCtx({ action: "open", direction: "SHORT", config: cfg, leaderNotionalUsd: 4_000 }),
    );
    if (d.kind !== "intent") throw new Error("expected intent");
    expect(d.intent.side).toBe("SELL");
    expect(d.intent.quantity).toBeCloseTo(0.15, 4);
  });

  it("单向模式：positionSide=BOTH，平仓 reduceOnly=true", () => {
    const cfg: CopySizingConfig = { ...baseCfg, positionMode: "oneway" };
    const d = decideCopy(makeCtx({ action: "close", direction: "LONG", config: cfg, follower: follower("LONG", 5) }));
    if (d.kind !== "intent") throw new Error("expected intent");
    expect(d.intent.positionSide).toBe("BOTH");
    expect(d.intent.reduceOnly).toBe(true);
    expect(d.intent.side).toBe("SELL");
    expect(d.intent.quantity).toBe(5);
  });

  it("减仓按带单员减仓比例等比减跟随仓位", () => {
    const d = decideCopy(
      makeCtx({ action: "reduce", direction: "LONG", leaderQty: 20, leaderNetBefore: 100, follower: follower("LONG", 100) }),
    );
    if (d.kind !== "intent") throw new Error("expected intent");
    expect(d.intent.side).toBe("SELL");
    expect(d.intent.reduceOnly).toBe(false);
    expect(d.intent.quantity).toBeCloseTo(20, 4);
  });

  it("平仓：跟随账户平掉全部持仓", () => {
    const d = decideCopy(makeCtx({ action: "close", follower: follower("SHORT", 8) }));
    if (d.kind !== "intent") throw new Error("expected intent");
    expect(d.intent.side).toBe("BUY");
    expect(d.intent.quantity).toBe(8);
  });

  it("无跟随持仓时减/平仓跳过", () => {
    const d = decideCopy(makeCtx({ action: "close", follower: follower("LONG", 0) }));
    expect(d.kind).toBe("skip");
    if (d.kind === "skip") expect(d.reason).toContain("无对应持仓");
  });

  it("减仓前基线未知时跳过", () => {
    const d = decideCopy(makeCtx({ action: "reduce", leaderNetBefore: null, follower: follower("LONG", 10) }));
    expect(d.kind).toBe("skip");
  });

  it("名义额低于最小下限时跳过", () => {
    const d = decideCopy(makeCtx({ action: "open", leaderNotionalUsd: 1 }));
    expect(d.kind).toBe("skip");
  });

  it("没有可用现价且均价为0时跳过", () => {
    const d = decideCopy(makeCtx({ action: "open", markPrice: null, leaderAvgPrice: 0 }));
    expect(d.kind).toBe("skip");
  });

  it("交易对不在白名单时跳过", () => {
    const cfg = { ...baseCfg, symbols: ["BTCUSDT"] };
    const d = decideCopy(makeCtx({ config: cfg }));
    expect(d.kind).toBe("skip");
  });

  it("跟单未启用时跳过", () => {
    const cfg = { ...baseCfg, enabled: false };
    const d = decideCopy(makeCtx({ config: cfg }));
    expect(d.kind).toBe("skip");
  });
});

describe("自动跟单执行器 (CopyExecutor)", () => {
  class FakeClient {
    filters = new Map<string, SymbolFilters>([["ETHUSDT", filters]]);
    placed: OrderResult[] = [];
    setLeverageCalls: string[] = [];
    shouldFail = false;

    async getSymbolFilters(symbol: string): Promise<SymbolFilters> {
      const f = this.filters.get(symbol);
      if (!f) throw new Error("unknown symbol");
      return f;
    }
    async setLeverage(symbol: string, leverage: number): Promise<boolean> {
      this.setLeverageCalls.push(symbol);
      return true;
    }
    async getPositions(symbol: string): Promise<FollowerPosition[]> {
      return [];
    }
    async placeMarketOrder(intent: CopyIntent): Promise<OrderResult> {
      if (this.shouldFail) throw new Error("余额不足");
      const r: OrderResult = { orderId: 123, status: "FILLED", executedQty: intent.quantity, avgPrice: 2000 };
      this.placed.push(r);
      return r;
    }
  }

  function makeDeps(overrides: { client?: FakeClient; config?: CopySizingConfig } = {}): CopyExecutorDeps {
    const client = overrides.client ?? new FakeClient();
    return {
      client: client as unknown as FuturesTradeClient,
      store: new Store(":memory:"),
      config: overrides.config ?? baseCfg,
      filters: new Map(),
      now: Date.now,
      log: () => {},
      leverageSet: new Set(),
    };
  }

  function signal(order: LeadOrder, action: Action) {
    return {
      trader: { id: "aoying" },
      order,
      action,
      direction: order.positionSide === "LONG" ? "LONG" : "SHORT",
      netBefore: null,
      netAfter: order.executedQty,
      notionalUsd: order.executedQty * order.avgPrice,
      markPrice: order.avgPrice,
    };
  }

  it("首次执行下单并标记 placed，重复执行不再下单", async () => {
    const client = new FakeClient();
    const deps = makeDeps({ client });
    const exec = new CopyExecutor(deps);
    const order: LeadOrder = {
      symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", side: "BUY", positionSide: "LONG", type: "MARKET",
      executedQty: 1, avgPrice: 2000, totalPnl: 0, orderTime: 1, orderUpdateTime: 1,
    };
    const sig = signal(order, "open");

    const r1 = await exec.execute(sig as any);
    expect(r1.placed).toBe(true);
    expect(client.placed).toHaveLength(1);

    const r2 = await exec.execute(sig as any);
    expect(r2.skipped).toBe(true);
    expect(r2.reason).toContain("已处理过");
    expect(client.placed).toHaveLength(1);

    const key = `${order.symbol}|${order.side}|${order.positionSide}|${order.orderTime}|1|2000|open`;
    const row: CopyOrderRow | null = deps.store.getCopyOrder("aoying", key);
    expect(row?.status).toBe("placed");
  });

  it("dryRun 时不下真单，记为 dry_run", async () => {
    const client = new FakeClient();
    const deps = makeDeps({ client, config: { ...baseCfg, dryRun: true } });
    const exec = new CopyExecutor(deps);
    const order: LeadOrder = {
      symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", side: "BUY", positionSide: "LONG", type: "MARKET",
      executedQty: 1, avgPrice: 2000, totalPnl: 0, orderTime: 1, orderUpdateTime: 1,
    };
    const sig = signal(order, "open");
    const r = await exec.execute(sig as any);
    expect(r.dryRun).toBe(true);
    expect(client.placed).toHaveLength(0);
    const key = `${order.symbol}|${order.side}|${order.positionSide}|${order.orderTime}|1|2000|open`;
    const row: CopyOrderRow | null = deps.store.getCopyOrder("aoying", key);
    expect(row?.status).toBe("dry_run");
  });

  it("下单失败时记为 failed 且不抛出", async () => {
    const client = new FakeClient();
    client.shouldFail = true;
    const deps = makeDeps({ client });
    const exec = new CopyExecutor(deps);
    const order: LeadOrder = {
      symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", side: "BUY", positionSide: "LONG", type: "MARKET",
      executedQty: 1, avgPrice: 2000, totalPnl: 0, orderTime: 1, orderUpdateTime: 1,
    };
    const sig = signal(order, "open");
    const r = await exec.execute(sig as any);
    expect(r.skipped).toBe(true);
    expect(r.reason).toContain("余额不足");
    const key = `${order.symbol}|${order.side}|${order.positionSide}|${order.orderTime}|1|2000|open`;
    const row: CopyOrderRow | null = deps.store.getCopyOrder("aoying", key);
    expect(row?.status).toBe("failed");
    expect(row?.message).toContain("余额不足");
  });
});

describe("runner 与自动跟单的集成（只在实盘轮询下放单）", () => {
  function fakeClient(orders: LeadOrder[], positions: ClosedPosition[], detail: TraderDetail) {
    return {
      async fetchDetail() {
        return detail;
      },
      async fetchClosedPositions() {
        return positions;
      },
      async fetchOrders() {
        return orders;
      },
      async fetchTransfers() {
        return [];
      },
    } as unknown as BapiClient;
  }

  it("bootstrap 不触发跟单；新订单轮询触发 copier.execute 一次", async () => {
    const store = new Store(":memory:");
    const positions = loadPositions();
    const orders = loadOrders();
    const detail = loadDetail();
    const traderConfig = { id: "aoying", portfolioId: detail.leadPortfolioId, label: detail.nickname, enabled: true };
    const calls: any[] = [];
    const copier = {
      execute: async (_sig: any) => {
        calls.push(_sig);
        return { placed: false, dryRun: false, skipped: true, reason: "stub" };
      },
    } as unknown as CopyExecutor;

    const makeRunner = (all: LeadOrder[]) =>
      new TraderRunner(
        {
          store,
          client: fakeClient(all, positions, detail),
          notifier: null,
          push: false,
          bootstrapDays: 14,
          now: () => 1_794_600_000_000,
          log: () => {},
          copier,
        },
        traderConfig,
      );

    await makeRunner(orders).bootstrapIfNeeded();
    expect(calls).toHaveLength(0);

    const lastSeen = store.getTrader("aoying")!.lastSeenMs;
    const synthetic: LeadOrder = {
      symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", side: "SELL", positionSide: "SHORT", type: "MARKET",
      executedQty: 10, avgPrice: 2000, totalPnl: 0, orderTime: lastSeen + 1_000, orderUpdateTime: lastSeen + 1_000,
    };
    await makeRunner([...orders, synthetic]).cycle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.order.symbol).toBe("ETHUSDT");
    expect(calls[0]!.action).toBe("open");
    store.close();
  });
});
