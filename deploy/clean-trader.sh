#!/usr/bin/env bash
# deploy/clean-trader.sh <trader_id> [--dry-run]
#
# 清理某个带单员的全部本地数据（重置为全新：下次启动会按 config/traders.yaml 自动重新 bootstrap）。
# 安全特性：
#   1) 执行前自动备份数据库到 var/backups/（用 VACUUM INTO 生成一致快照）
#   2) 删除前需要「二次确认」（先输入 yes，再输入交易员 id）
#   3) 若 systemd 服务在运行，会先停、清理完再自动拉起
#
# 用法：
#   sudo bash deploy/clean-trader.sh aoying
#   bash deploy/clean-trader.sh aoying --dry-run   # 只预览将删除的数据量，不删除、不备份
#
# 回滚：停服务后把备份覆盖回去即可
#   sudo systemctl stop lead-trade-radar
#   cp var/backups/radar-<id>-<时间戳>.sqlite var/radar.sqlite
#   sudo systemctl start lead-trade-radar
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB="$APP_DIR/var/radar.sqlite"
SERVICE="lead-trade-radar"
BACKUP_DIR="$APP_DIR/var/backups"
# 带 trader_id 列的表（与 store.ts 建表语句保持一致）
TABLES=(lead_order closed_position ledger signal health order_cursor order_snapshot tweet_state copy_order)

usage() {
  echo "用法: $0 <trader_id> [--dry-run]"
  echo "示例: $0 aoying"
  echo "      $0 aoying --dry-run   # 仅预览数据量"
}

DRY_RUN=0
TRADER_ID=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --help|-h) usage; exit 0 ;;
    *)
      if [ -z "$TRADER_ID" ]; then TRADER_ID="$arg"; fi
      ;;
  esac
done

if [ -z "$TRADER_ID" ]; then
  usage; exit 1
fi
if [ ! -f "$DB" ]; then echo "找不到数据库: $DB"; exit 1; fi
if ! command -v node >/dev/null 2>&1; then echo "未找到 node（需要 Node 22+）"; exit 1; fi
cd "$APP_DIR"

# ---------- 1) 预览数据量（只读）----------
echo "== 交易员 '$TRADER_ID' 当前数据量 =="
COUNTS_OUT="$(LT_DB="$DB" LT_ID="$TRADER_ID" node --input-type=commonjs -e '
const { DatabaseSync } = require("node:sqlite");
const d = new DatabaseSync(process.env.LT_DB);
const id = process.env.LT_ID;
const tables = ["lead_order","closed_position","ledger","signal","health","order_cursor","order_snapshot","tweet_state","copy_order"];
let total = 0;
for (const t of tables) {
  const n = d.prepare(`SELECT COUNT(*) c FROM ${t} WHERE trader_id = ?`).get(id).c;
  total += n;
  console.log(`  ${t.padEnd(16)} ${n}`);
}
const tr = d.prepare(`SELECT COUNT(*) c FROM trader WHERE id = ?`).get(id).c;
total += tr;
console.log(`  ${"trader".padEnd(16)} ${tr}`);
console.log(`TOTAL ${total}`);
d.close();
')"
echo "$COUNTS_OUT" | grep -v '^TOTAL '
TOTAL="$(echo "$COUNTS_OUT" | awk '/^TOTAL /{print $2}')"
TOTAL="${TOTAL:-0}"
echo "  -------- 合计 $TOTAL 行"

if [ "$TOTAL" = "0" ]; then
  echo "未找到交易员 '$TRADER_ID' 的任何数据，无需清理。"
  exit 0
fi
if [ "$DRY_RUN" = "1" ]; then
  echo "（--dry-run：仅预览，未做任何修改）"
  exit 0
fi

# ---------- 2) 二次确认 ----------
if [ ! -t 0 ]; then
  echo "需要交互式终端完成二次确认，已中止。"
  exit 1
fi
echo
read -r -p "第一次确认：确认要清理交易员 '$TRADER_ID' 的全部本地数据？输入 yes 继续: " a1
if [ "$a1" != "yes" ]; then echo "已取消（未做任何修改）。"; exit 1; fi
read -r -p "第二次确认：请重新输入交易员 id '$TRADER_ID' 以执行删除: " a2
if [ "$a2" != "$TRADER_ID" ]; then echo "输入不匹配，已取消（未做任何修改）。"; exit 1; fi

# ---------- 3) 停服务（如在运行）----------
SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi
WAS_RUNNING=0
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
  WAS_RUNNING=1
  echo "停止服务 $SERVICE ..."
  $SUDO systemctl stop "$SERVICE"
  sleep 1
fi

# 任何异常退出都把服务恢复回来，避免清理中途失败导致服务一直停着
STARTED_BACK=0
trap 'rc=$?; if [ "$WAS_RUNNING" = "1" ] && [ "$STARTED_BACK" != "1" ]; then echo "恢复服务 $SERVICE ..."; $SUDO systemctl start "$SERVICE" || true; fi' EXIT

# ---------- 4) 备份（VACUUM INTO 一致快照）----------
mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$BACKUP_DIR/radar-$TRADER_ID-$STAMP.sqlite"
echo "备份数据库到: $BACKUP"
LT_DB="$DB" LT_BACKUP="$BACKUP" node --input-type=commonjs -e '
const { DatabaseSync } = require("node:sqlite");
const d = new DatabaseSync(process.env.LT_DB);
d.exec("VACUUM INTO " + JSON.stringify(process.env.LT_BACKUP));
d.close();
'
if [ ! -s "$BACKUP" ]; then
  echo "备份失败，已中止（未删除任何数据）。"
  if [ "$WAS_RUNNING" = "1" ]; then $SUDO systemctl start "$SERVICE"; fi
  exit 1
fi
echo "备份完成: $BACKUP"

# ---------- 5) 事务删除 ----------
echo "开始清理交易员 '$TRADER_ID' 的数据 ..."
LT_DB="$DB" LT_ID="$TRADER_ID" node --input-type=commonjs -e '
const { DatabaseSync } = require("node:sqlite");
const d = new DatabaseSync(process.env.LT_DB);
const id = process.env.LT_ID;
const tables = ["lead_order","closed_position","ledger","signal","health","order_cursor","order_snapshot","tweet_state","copy_order"];
d.exec("BEGIN");
try {
  let total = 0;
  for (const t of tables) {
    const r = d.prepare(`DELETE FROM ${t} WHERE trader_id = ?`).run(id);
    total += r.changes;
    console.log(`  删除 ${t.padEnd(16)} ${r.changes}`);
  }
  const rt = d.prepare(`DELETE FROM trader WHERE id = ?`).run(id);
  total += rt.changes;
  console.log(`  删除 ${"trader".padEnd(16)} ${rt.changes}`);
  d.exec("COMMIT");
  console.log(`  合计删除 ${total} 行`);
} catch (e) {
  d.exec("ROLLBACK");
  console.error("删除失败，已回滚：", e && e.message ? e.message : e);
  process.exit(1);
} finally {
  d.close();
}
'

# ---------- 6) 重启服务（若之前停止过）----------
if [ "$WAS_RUNNING" = "1" ]; then
  STARTED_BACK=1
  echo "重启服务 $SERVICE ..."
  $SUDO systemctl start "$SERVICE"
  sleep 1
  $SUDO systemctl --no-pager --full status "$SERVICE" | head -n 5 || true
fi

echo
echo "==================== 完成 ===================="
echo "已清理交易员 '$TRADER_ID'。下次启动会按 config/traders.yaml 自动重新 bootstrap（静默、不推送）。"
echo "备份：$BACKUP"
echo "回滚：停服务后  cp \"$BACKUP\" \"$DB\"  再启动服务"
