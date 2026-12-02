/**
 * 自动跟单决策（docs/spec.md §13）：把一条带单员信号换算成跟随账户要下的单。
 *
 * 纯函数，不碰 I/O；数量与名义额的边界、仓位模式差异都在这里处理，
 * 便于离线回放测试。真正的下单在 adapters/binance/trade.ts。
 */

import type { Action } from "./order.ts";
import type { Direction } from "./types.ts";

/** 交易对交易规则（来自 exchangeInfo 的 LOT_SIZE / MIN_NOTIONAL）。 */
export interface SymbolFilters {
  symbol: string;
  /** 数量步长，下单数量必须是它的整数倍（向下取整）。 */
  stepSize: number;
  /** 最小下单数量。 */
  minQty: number;
  /** 最小名义额（USDT）；没有该过滤器时用交易所通用下限 5。 */
  minNotional: number;
}

/** 跟随账户在某交易对上的当前持仓（来自 positionRisk）。 */
export interface FollowerPosition {
  symbol: string;
  /** hedge 模式下是 LONG/SHORT，单向模式是 BOTH。 */
  positionSide: "LONG" | "SHORT" | "BOTH";
  /** 带符号持仓量：多头为正，空头为负。 */
  positionAmt: number;
  entryPrice: number | null;
}

export interface CopySizingConfig {
  enabled: boolean;
  dryRun: boolean;
  positionMode: "hedge" | "oneway";
  leverage: number | null;
  sizing: "ratio" | "fixed";
  ratio: number;
  fixedNotionalUsd: number;
  maxNotionalUsd: number;
  /** 单币种推定持仓名义上限；null=不限制。 */
  maxPositionNotionalUsd: number | null;
  /** 只跟这些交易对；空数组=全部。 */
  symbols: string[];
}

export interface CopyIntent {
  symbol: string;
  /** 下单方向：BUY / SELL。 */
  side: "BUY" | "SELL";
  /** hedge 模式为 LONG/SHORT；单向模式固定 BOTH。 */
  positionSide: "LONG" | "SHORT" | "BOTH";
  reduceOnly: boolean;
  /** 基础币数量，已按 stepSize 向下取整。 */
  quantity: number;
  /** 预计名义额（USDT）。 */
  notionalUsd: number;
  /** 对应带单员的动作，仅用于日志/记录。 */
  action: Action;
}

export type CopyDecision = { kind: "intent"; intent: CopyIntent } | { kind: "skip"; reason: string };

export interface CopyContext {
  action: Action;
  direction: Direction;
  symbol: string;
  /** 带单员本笔成交量（基础币）。 */
  leaderQty: number;
  /** 带单员本笔名义额（USDT）。 */
  leaderNotionalUsd: number;
  /** 带单员下单前推定持仓；reduce 按此比例跟随，未知时无法计算。 */
  leaderNetBefore: number | null;
  /** 现价；拿不到时用 leaderAvgPrice 兜底，两者都无则放弃。 */
  markPrice: number | null;
  /** 带单员成交均价，作为现价兜底。 */
  leaderAvgPrice: number;
  /** 跟随账户当前持仓。 */
  follower: FollowerPosition;
  config: CopySizingConfig;
  filters: SymbolFilters;
}

const DEFAULT_MIN_NOTIONAL = 5;

/**
 * 计算要下的单；不能/不该跟时返回 skip 及原因。
 * 方向与仓位的换算规则：
 * - 开/加：多头 BUY、空头 SELL；positionSide 跟 direction。
 * - 减/平：跟随账户的反向单（多头 SELL、空头 BUY）。
 */
export function decideCopy(ctx: CopyContext): CopyDecision {
  const { config } = ctx;
  if (!config.enabled) {
    return { kind: "skip", reason: "自动跟单未启用" };
  }
  if (config.symbols.length > 0 && !config.symbols.includes(ctx.symbol)) {
    return { kind: "skip", reason: `交易对 ${ctx.symbol} 不在白名单` };
  }

  if (ctx.action === "open" || ctx.action === "add") {
    return decideIncrease(ctx);
  }
  return decideDecrease(ctx);
}

function decideIncrease(ctx: CopyContext): CopyDecision {
  const { config } = ctx;
  const price = usablePrice(ctx);
  if (price === null) {
    return { kind: "skip", reason: "拿不到可用的现价，无法计算数量" };
  }

  const targetNotional =
    config.sizing === "fixed" ? config.fixedNotionalUsd : ctx.leaderNotionalUsd * config.ratio;
  const cappedNotional = Math.min(targetNotional, config.maxNotionalUsd);
  if (!(cappedNotional > 0)) {
    return { kind: "skip", reason: "目标名义额非正" };
  }

  let notionalUsd = cappedNotional;
  // 持仓名义上限：已持有 + 本单不超过上限。
  if (config.maxPositionNotionalUsd !== null) {
    const holdingNotional = Math.abs(ctx.follower.positionAmt) * price;
    const remaining = config.maxPositionNotionalUsd - holdingNotional;
    if (remaining <= 0) {
      return { kind: "skip", reason: "已达单币种持仓名义上限" };
    }
    notionalUsd = Math.min(notionalUsd, remaining);
  }

  const rawQty = notionalUsd / price;
  const quantity = roundDownToStep(rawQty, ctx.filters.stepSize);
  if (quantity < ctx.filters.minQty || quantity <= 0) {
    return { kind: "skip", reason: `数量 ${quantity} 低于最小下单量 ${ctx.filters.minQty}` };
  }
  const finalNotional = quantity * price;
  const minNotional = ctx.filters.minNotional > 0 ? ctx.filters.minNotional : DEFAULT_MIN_NOTIONAL;
  if (finalNotional < minNotional) {
    return { kind: "skip", reason: `名义额 ${finalNotional.toFixed(2)} 低于最小 ${minNotional}` };
  }

  const long = ctx.direction === "LONG";
  return {
    kind: "intent",
    intent: {
      symbol: ctx.symbol,
      side: long ? "BUY" : "SELL",
      positionSide: config.positionMode === "hedge" ? (long ? "LONG" : "SHORT") : "BOTH",
      reduceOnly: false,
      quantity,
      notionalUsd: finalNotional,
      action: ctx.action,
    },
  };
}

function decideDecrease(ctx: CopyContext): CopyDecision {
  const { config, follower } = ctx;
  const held = Math.abs(follower.positionAmt);
  if (held <= 0) {
    return { kind: "skip", reason: "跟随账户无对应持仓，忽略减/平仓" };
  }

  let quantity: number;
  if (ctx.action === "close") {
    // 带单员清仓 → 跟随账户也清掉该方向全部持仓。
    quantity = held;
  } else {
    // 减仓：按带单员减仓占其下单前持仓的比例，等比减跟随账户。
    if (ctx.leaderNetBefore === null || ctx.leaderNetBefore <= 0) {
      return { kind: "skip", reason: "带单员减仓前基线未知，无法等比减仓" };
    }
    const fraction = Math.min(1, ctx.leaderQty / ctx.leaderNetBefore);
    quantity = held * fraction;
  }

  let rounded = roundDownToStep(quantity, ctx.filters.stepSize);
  if (rounded > held) {
    rounded = roundDownToStep(held, ctx.filters.stepSize);
  }
  // 减到 0 时，交易所对 reduceOnly 的 0 数量会报错；低于最小量就按全平处理（若还有持仓）。
  if (rounded < ctx.filters.minQty || rounded <= 0) {
    const canCloseRemainder = Math.abs(held - rounded) < ctx.filters.minQty;
    if (!canCloseRemainder) {
      return { kind: "skip", reason: `减仓数量 ${rounded} 低于最小下单量` };
    }
    rounded = roundDownToStep(held, ctx.filters.stepSize);
    if (rounded < ctx.filters.minQty || rounded <= 0) {
      return { kind: "skip", reason: `持仓量 ${held} 低于最小下单量，无法减仓` };
    }
  }

  // 多头持仓（positionAmt>0）减仓 = SELL；空头 = BUY。
  const followerLong = follower.positionAmt > 0;
  const price = usablePrice(ctx) ?? ctx.leaderAvgPrice;
  return {
    kind: "intent",
    intent: {
      symbol: ctx.symbol,
      side: followerLong ? "SELL" : "BUY",
      positionSide: config.positionMode === "hedge" ? (followerLong ? "LONG" : "SHORT") : "BOTH",
      reduceOnly: config.positionMode === "oneway",
      quantity: rounded,
      notionalUsd: rounded * price,
      action: ctx.action,
    },
  };
}

function usablePrice(ctx: CopyContext): number | null {
  if (ctx.markPrice !== null && Number.isFinite(ctx.markPrice) && ctx.markPrice > 0) {
    return ctx.markPrice;
  }
  if (Number.isFinite(ctx.leaderAvgPrice) && ctx.leaderAvgPrice > 0) {
    return ctx.leaderAvgPrice;
  }
  return null;
}

/** 数量向下取整到步长，避免超买/超卖被交易所拒单。 */
export function roundDownToStep(quantity: number, stepSize: number): number {
  if (!(stepSize > 0)) {
    return quantity;
  }
  // 先按步长精度四舍五入，抵消浮点误差后再向下取整。
  const steps = Math.floor(roundFloat(quantity / stepSize));
  const value = steps * stepSize;
  return roundFloat(value);
}

function roundFloat(value: number): number {
  // 消除 0.1 + 0.2 之类的浮点尾差；按 1e-8 精度足够覆盖主流交易对。
  return Math.round(value * 1e8) / 1e8;
}
