import { Store } from "../src/adapters/sqlite/store.ts";

const store = new Store("var/radar.sqlite");
const id = "hai-keyi-zheyang";
const reason = "带单项目已关闭或不存在（11012028）";

// 1) 在库里标记为已停用（即使配置被误改回启用，也会被跳过）
store.setTraderDisabled(id, reason);

// 2) 清掉该交易员所有尚未发出的信号，避免全局发件箱继续推送其旧信号
const pending = store.listPendingSignals(1000).filter((row) => row.traderId === id);
for (const row of pending) {
  store.markDropped(row.traderId, row.dedupeKey);
}

const trader = store.getTrader(id);
console.log(
  JSON.stringify({
    id,
    disabledReason: trader?.disabledReason ?? null,
    droppedPending: pending.length,
  }),
);

await store.db.close();
