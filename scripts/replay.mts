import { Store } from "../src/adapters/sqlite/store.ts";

const store = new Store("var/radar.sqlite");
const mode = process.argv[2] ?? "query";

// 静默追平发生在约 02:18:47–02:19:00Z；取稍宽的窗口，且必须早于首个 60s 正式轮询（约 02:19:47Z）
const t0 = Date.parse("2026-12-01T02:10:50Z");
const t1 = Date.parse("2026-12-01T02:19:15Z");

const rows = store.db
  .prepare(
    `SELECT trader_id, dedupe_key, action, created_at, sent_at, substr(text,1,60) AS preview
     FROM signal
     WHERE created_at >= ? AND created_at <= ? AND action IN ('open','add','reduce','close','transfer')
       AND sent_at > 0
     ORDER BY created_at ASC, rowid ASC`,
  )
  .all(t0, t1) as Array<{ trader_id: string; dedupe_key: string; action: string; created_at: number; sent_at: number; preview: string }>;

console.log(`窗口 ${new Date(t0).toISOString()} ~ ${new Date(t1).toISOString()}  命中 ${rows.length} 条`);
const byTrader: Record<string, number> = {};
for (const r of rows) {
  byTrader[r.trader_id] = (byTrader[r.trader_id] ?? 0) + 1;
}
console.log("按交易员:", JSON.stringify(byTrader));

if (mode === "reset" && rows.length > 0) {
  const stmt = store.db.prepare("UPDATE signal SET sent_at = NULL, message_id = NULL WHERE trader_id = ? AND dedupe_key = ?");
  store.transaction(() => {
    for (const r of rows) stmt.run(r.trader_id, r.dedupe_key);
  });
  console.log("已重置为待发送:", rows.length);
}

await store.db.close();
