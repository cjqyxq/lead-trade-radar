import { Store } from "../src/adapters/sqlite/store.ts";

const store = new Store("var/radar.sqlite");
const db = (store as unknown as { db: { prepare: (s: string) => { get: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown; run: (...a: unknown[]) => unknown } } }).db;

console.log("=== now ===");
console.log(new Date().toISOString(), "(", Date.now(), ")");

console.log("\n=== 各交易员 数据新鲜度 / 健康 / 待发 ===");
const traders = ["aoying", "ethsun", "jingmu", "alpha", "hai-keyi-zheyang"];
for (const t of traders) {
  const o = db.prepare("SELECT MAX(order_update_time) AS m FROM lead_order WHERE trader_id=?").get(t) as { m: number | null };
  const s = db.prepare("SELECT MAX(created_at) AS c FROM signal WHERE trader_id=?").get(t) as { c: number | null };
  const pen = db.prepare("SELECT COUNT(*) AS n FROM signal WHERE trader_id=? AND sent_at IS NULL").get(t) as { n: number };
  const tr = store.getTrader(t);
  const h = store.getHealth(t);
  console.log(
    `${t.padEnd(18)} lastOrder=${o.m ? new Date(o.m).toISOString() : "-"}  lastSignal=${s.c ? new Date(s.c).toISOString() : "-"}  cursor=${tr?.lastSeenMs ? new Date(tr.lastSeenMs).toISOString() : "-"}`,
  );
  console.log(`   health: failures=${h.failures} lastOk=${h.lastOkAt ? new Date(h.lastOkAt).toISOString() : "-"} lastErr=${h.lastError ?? "-"}`);
  console.log(`   pending=${pen.n}`);
}

console.log("\n=== ethsun 最近全部 SKHYNIXUSDT 订单 ===");
const sk = db.prepare("SELECT dedupe_key, order_update_time, payload FROM lead_order WHERE trader_id='ethsun' AND payload LIKE '%SKHYNIX%' ORDER BY order_update_time DESC LIMIT 10").all() as Array<{ dedupe_key: string; order_update_time: number; payload: string }>;
for (const r of sk) {
  const p = JSON.parse(r.payload);
  console.log(new Date(r.order_update_time).toISOString(), p.side, p.positionSide, p.executedQty, "@", p.avgPrice);
}

console.log("\n=== 全局最新 5 条信号（任意交易员）===");
const sig = db.prepare("SELECT trader_id, action, created_at, sent_at, substr(text,1,80) t FROM signal ORDER BY created_at DESC LIMIT 5").all() as Array<{ trader_id: string; action: string; created_at: number; sent_at: number | null; t: string }>;
for (const r of sig) {
  console.log(new Date(r.created_at).toISOString(), r.trader_id, r.action, "sent=", r.sent_at ? new Date(r.sent_at).toISOString() : "NULL", "|", r.t);
}

await (store as unknown as { db: { close: () => void } }).db.close();
