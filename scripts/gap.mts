import { Store } from "../src/adapters/sqlite/store.ts";

const store = new Store("var/radar.sqlite");
const start = Date.parse("2026-11-30T09:44:00Z");
const end = Date.parse("2026-12-01T02:18:00Z");

console.log("停机窗口:", new Date(start).toISOString(), "→", new Date(end).toISOString());

const traders = store.db.prepare("SELECT id FROM trader").all() as Array<{ id: string }>;
console.log("\n=== 停机期间各交易员订单数（lead_order）===");
for (const t of traders) {
  const row = store.db
    .prepare("SELECT COUNT(*) AS n FROM lead_order WHERE trader_id = ? AND order_update_time > ? AND order_update_time <= ?")
    .get(t.id, start, end) as { n: number };
  console.log(`${t.id.padEnd(18)} ${row.n}`);
}

// 最近 36 小时内各交易员订单时间范围（确认数据已入库）
console.log("\n=== 各交易员最新订单时间 ===");
for (const t of traders) {
  const row = store.db
    .prepare("SELECT MAX(order_update_time) AS mx FROM lead_order WHERE trader_id = ?")
    .get(t.id) as { mx: number | null };
  console.log(`${t.id.padEnd(18)} ${row.mx ? new Date(row.mx).toISOString() : "(无)"}`);
}

await store.db.close();
