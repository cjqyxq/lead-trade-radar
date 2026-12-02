import { Store } from "../src/adapters/sqlite/store.ts";

const store = new Store("var/radar.sqlite");

const rows = store.db.prepare(
  "SELECT trader_id, action, sent_at, created_at, substr(text,1,40) AS preview FROM signal ORDER BY created_at DESC LIMIT 40",
).all() as Array<{ trader_id: string; action: string; sent_at: number | null; created_at: number; preview: string }>;

console.log("=== 所有信号（按时间倒序，最多40条）===");
if (rows.length === 0) console.log("（无任何信号记录）");
for (const r of rows) {
  const sent = r.sent_at === null ? "待发" : r.sent_at === -1 ? "永久失败" : "已发";
  console.log(`${new Date(r.created_at).toISOString()} [${r.trader_id}] ${r.action} ${sent} | ${r.preview}`);
}

console.log("\n=== 各交易员信号统计 ===");
const stats = store.db.prepare(
  "SELECT trader_id, COUNT(*) AS total, SUM(CASE WHEN sent_at IS NULL THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN sent_at = -1 THEN 1 ELSE 0 END) AS dropped, SUM(CASE WHEN sent_at > 0 THEN 1 ELSE 0 END) AS sent FROM signal GROUP BY trader_id",
).all() as Array<{ trader_id: string; total: number; pending: number; dropped: number; sent: number }>;
if (stats.length === 0) console.log("（无）");
for (const s of stats) {
  console.log(`${s.trader_id}: 总=${s.total} 待发=${s.pending} 已发=${s.sent} 丢弃=${s.dropped}`);
}

console.log("\n=== 各交易员游标 last_seen_ms 与 bootstrap 状态 ===");
const traders = store.db.prepare("SELECT id, last_seen_ms, bootstrap_done, disabled_reason FROM trader").all() as Array<{ id: string; last_seen_ms: number; bootstrap_done: number; disabled_reason: string | null }>;
for (const t of traders) {
  console.log(`${t.id}: last_seen=${new Date(t.last_seen_ms).toISOString()} bootstrap=${t.bootstrap_done} disabled=${t.disabled_reason ?? "no"}`);
}

console.log("\n=== 健康状态 ===");
const health = store.db.prepare("SELECT trader_id, failures, last_ok_at, last_error FROM health").all() as Array<{ trader_id: string; failures: number; last_ok_at: number | null; last_error: string | null }>;
for (const h of health) {
  console.log(`${h.trader_id}: failures=${h.failures} last_ok=${h.last_ok_at ? new Date(h.last_ok_at).toISOString() : "never"} err=${h.last_error ?? "-"}`);
}

await store.db.close();
