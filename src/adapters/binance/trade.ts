/**
 * 币安合约交易适配器（docs/spec.md §13）：自动跟单真正下单的地方。
 *
 * 与只读的 bapi.ts / market.ts 不同，这里用用户自己的合约 API Key 走签名接口
 * （HMAC SHA256）。只提供自动跟单需要的最小能力：查持仓、设杠杆、下市价单、读交易规则。
 *
 * 安全：API Key/Secret 只从环境变量注入，绝不落日志；下单失败不抛给上层，
 * 由 CopyExecutor 记录并跳过，避免拖垮信号推送。
 */

import { createHmac } from "node:crypto";
import type { FollowerPosition, SymbolFilters } from "../../domain/copy.ts";
import type { CopyIntent } from "../../domain/copy.ts";

const DEFAULT_BASE_URL = "https://fapi.binance.com";

export class TradeError extends Error {
  readonly status: number;
  readonly code: number | null;

  constructor(message: string, status: number, code: number | null) {
    super(message);
    this.name = "TradeError";
    this.status = status;
    this.code = code;
  }

  /** 4xx（除 429）是永久错误：余额不足、数量非法、杠杆不合法等，重试无用。 */
  get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 429;
  }
}

export interface OrderResult {
  orderId: number | null;
  status: string;
  executedQty: number;
  avgPrice: number;
}

export interface FuturesTradeClientOptions {
  apiKey: string;
  apiSecret: string;
  /** 默认主网；测试网用 https://testnet.binancefuture.com。 */
  baseUrl?: string;
  fetch?: typeof fetch;
  recvWindow?: number;
  timeoutMs?: number;
  now?: () => number;
}

type ParamValue = string | number | boolean;

export class FuturesTradeClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly recvWindow: number;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private filtersCache: Map<string, SymbolFilters> | null = null;

  constructor(private readonly options: FuturesTradeClientOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
    this.recvWindow = options.recvWindow ?? 5_000;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.now = options.now ?? Date.now;
  }

  /** 读取某交易对的下单规则（步长、最小数量、最小名义额）；结果缓存。 */
  async getSymbolFilters(symbol: string): Promise<SymbolFilters> {
    const cache = await this.loadFilters();
    const found = cache.get(symbol);
    if (!found) {
      throw new TradeError(`交易对 ${symbol} 未在 exchangeInfo 中找到`, 404, null);
    }
    return found;
  }

  /** 设置杠杆；返回 true=设置成功，false=币种不支持单独设置（不影响下单）。 */
  async setLeverage(symbol: string, leverage: number): Promise<boolean> {
    try {
      await this.signed("POST", "/fapi/v1/leverage", { symbol, leverage });
      return true;
    } catch (error) {
      if (error instanceof TradeError && error.permanent) {
        return false;
      }
      throw error;
    }
  }

  /** 读取某交易对的当前持仓（多空都会返回；无持仓返回空数组）。 */
  async getPositions(symbol: string): Promise<FollowerPosition[]> {
    const data = await this.signed("GET", "/fapi/v2/positionRisk", { symbol });
    if (!Array.isArray(data)) {
      throw new TradeError("positionRisk 响应不是数组", 0, null);
    }
    const out: FollowerPosition[] = [];
    for (const raw of data) {
      const item = raw as Record<string, unknown>;
      const amt = Number(item.positionAmt);
      const entryPrice = Number(item.entryPrice);
      const positionSide = String(item.positionSide ?? "BOTH");
      out.push({
        symbol: String(item.symbol ?? symbol),
        positionSide: positionSide === "LONG" || positionSide === "SHORT" ? positionSide : "BOTH",
        positionAmt: Number.isFinite(amt) ? amt : 0,
        entryPrice: Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : null,
      });
    }
    return out;
  }

  /** 下一张市价单（自动跟单的核心动作）。 */
  async placeMarketOrder(intent: CopyIntent): Promise<OrderResult> {
    const params: Record<string, ParamValue> = {
      symbol: intent.symbol,
      side: intent.side,
      type: "MARKET",
      quantity: intent.quantity,
      positionSide: intent.positionSide,
      newOrderRespType: "RESULT",
    };
    // 单向模式下减/平仓用 reduceOnly；双向模式（hedge）不能用 reduceOnly。
    if (intent.reduceOnly) {
      params.reduceOnly = true;
    }
    const data = await this.signed("POST", "/fapi/v1/order", params);
    const result = data as Record<string, unknown>;
    const avgPrice = Number(result.avgPrice);
    const executedQty = Number(result.executedQty);
    return {
      orderId: result.orderId === undefined ? null : Number(result.orderId),
      status: String(result.status ?? ""),
      executedQty: Number.isFinite(executedQty) ? executedQty : 0,
      avgPrice: Number.isFinite(avgPrice) ? avgPrice : 0,
    };
  }

  private async loadFilters(): Promise<Map<string, SymbolFilters>> {
    if (this.filtersCache) {
      return this.filtersCache;
    }
    const response = await this.fetchImpl(`${this.baseUrl}/fapi/v1/exchangeInfo`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new TradeError(`exchangeInfo HTTP ${response.status}: ${text.slice(0, 120)}`, response.status, null);
    }
    const body = JSON.parse(text) as { symbols?: Array<Record<string, unknown>> };
    const map = new Map<string, SymbolFilters>();
    for (const entry of body.symbols ?? []) {
      const symbol = String(entry.symbol ?? "");
      if (!symbol) continue;
      const filters = Array.isArray(entry.filters) ? (entry.filters as Array<Record<string, unknown>>) : [];
      map.set(symbol, extractFilters(symbol, filters));
    }
    this.filtersCache = map;
    return map;
  }

  private async signed(
    method: "GET" | "POST",
    path: string,
    params: Record<string, ParamValue>,
  ): Promise<unknown> {
    const withMeta: Record<string, ParamValue> = {
      ...params,
      recvWindow: this.recvWindow,
      timestamp: this.now(),
    };
    const query = encodeParams(withMeta);
    const signature = createHmac("sha256", this.options.apiSecret).update(query).digest("hex");
    const full = `${query}&signature=${signature}`;

    const url = method === "GET" ? `${this.baseUrl}${path}?${full}` : `${this.baseUrl}${path}`;
    const init: RequestInit = {
      method,
      headers: {
        "X-MBX-APIKEY": this.options.apiKey,
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    };
    if (method === "POST") {
      init.body = full;
    }

    const response = await this.fetchImpl(url, init);
    const text = await response.text();
    if (!response.ok) {
      let code: number | null = null;
      let msg = text.slice(0, 200);
      try {
        const parsed = JSON.parse(text) as { code?: number; msg?: string };
        if (typeof parsed.code === "number") code = parsed.code;
        if (typeof parsed.msg === "string") msg = parsed.msg;
      } catch {
        // 非 JSON 错误体
      }
      throw new TradeError(`${path} HTTP ${response.status}: ${msg}`, response.status, code);
    }
    if (text.length === 0) {
      return null;
    }
    return JSON.parse(text) as unknown;
  }
}

function extractFilters(symbol: string, filters: Array<Record<string, unknown>>): SymbolFilters {
  let stepSize = 0;
  let minQty = 0;
  // 市价单优先用 MARKET_LOT_SIZE，它可能与 LOT_SIZE 不同。
  for (const filter of filters) {
    if (filter.filterType === "MARKET_LOT_SIZE") {
      stepSize = Number(filter.stepSize) || stepSize;
      minQty = Number(filter.minQty) || minQty;
    }
  }
  if (!stepSize) {
    const lot = filters.find((filter) => filter.filterType === "LOT_SIZE");
    if (lot) {
      stepSize = Number(lot.stepSize) || 0;
      minQty = Number(lot.minQty) || 0;
    }
  }

  let minNotional = 5;
  const notional =
    filters.find((filter) => filter.filterType === "NOTIONAL") ??
    filters.find((filter) => filter.filterType === "MIN_NOTIONAL");
  if (notional) {
    const value = Number(notional.notional ?? notional.minNotional);
    if (Number.isFinite(value) && value > 0) {
      minNotional = value;
    }
  }
  return { symbol, stepSize, minQty, minNotional };
}

function encodeParams(params: Record<string, ParamValue>): string {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join("&");
}
