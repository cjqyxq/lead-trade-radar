import { readFileSync } from "node:fs";
import { Store } from "../src/adapters/sqlite/store.ts";

console.log("========== src/domain/order.ts ==========");
console.log(readFileSync("src/domain/order.ts", "utf8"));

const store = new Store("var/radar.sqlite");
console.log("========== ethsun 最近 20 条信号 ==========");
const rows = store.db
  .prepare(
    "SELECT dedupe_key, action, created_at, sent_at, text FROM signal WHERE trader_id='ethsun' ORDER BY created_at DESC LIMIT 20",
  )
  .all() as Array<{ dedupe_key: string; action: string; created_at: number; sent_at: number | null; text: string }>;
for (const r of rows) {
  console.log(
    JSON.stringify({
      dk: r.dedupe_key,
      action: r.action,
      ca: new Date(r.created_at).toISOString(),
      sent: r.sent_at,
      text: r.text.replace(/\n/g, " | ").slice(0, 140),
    }),
  );
}

console.log("========== ethsun 最近 10 条订单(lead_order) ==========");
const orders = store.db
  .prepare(
    "SELECT dedupe_key, order_update_time, payload FROM lead_order WHERE trader_id='ethsun' ORDER BY order_update_time DESC LIMIT 10",
  )
  .all() as Array<{ dedupe_key: string; order_update_time: number; payload: string }>;
for (const o of orders) {
  const p = JSON.parse(o.payload);
  console.log(
    JSON.stringify({
      dk: o.dedupe_key,
      sym: p.symbol,
      side: p.side,
      ps: p.positionSide,
      qty: p.executedQty,
      px: p.avgPrice,
      ot: p.orderTime,
      out: p.orderUpdateTime,
      pnl: p.totalPnl,
    }),
  );
}

await store.db.close();
