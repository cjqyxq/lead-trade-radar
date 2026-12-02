import { Store } from "../src/adapters/sqlite/store.ts";

const store = new Store("var/radar.sqlite");
const t0 = Date.parse("2026-12-01T02:10:50Z");
const t1 = Date.parse("2026-12-01T02:19:15Z");

const rows = store.db
  .prepare(
    `SELECT trader_id,
            SUM(CASE WHEN sent_at IS NULL THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN sent_at > 0 THEN 1 ELSE 0 END) AS sent
     FROM signal
     WHERE created_at >= ? AND created_at <= ? AND action IN ('open','add','reduce','close','transfer')
     GROUP BY trader_id ORDER BY trader_id`,
  )
  .all(t0, t1) as Array<{ trader_id: string; pending: number; sent: number }>;

console.log("=== 窗口内信号状态（pending=待发, sent=已发）===");
for (const r of rows) console.log(`${r.trader_id.padEnd(18)} pending=${r.pending}  sent=${r.sent}`);

await store.db.close();
