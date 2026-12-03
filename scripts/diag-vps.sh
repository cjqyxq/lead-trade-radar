#!/usr/bin/env bash
# 一键诊断 lead-trade-radar：为什么没发 Telegram。
# 输出全程对密钥/Token 脱敏，可安全粘贴回传。
# 用法（VPS 上）： sudo bash scripts/diag-vps.sh
set +e

SVC="lead-trade-radar"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd)"
[ -d "$APP_DIR" ] || APP_DIR="/opt/lead-trade-radar"
cd "$APP_DIR" 2>/dev/null || true

# 读取 .env（用于脱敏与连通性测试）
if [ -f .env ]; then
  set -a; . ./.env 2>/dev/null; set +a
fi

mask() {
  local s; s="$(cat)"
  for v in "$TELEGRAM_BOT_TOKEN" "$AOYING_CHAT_BOT_TOKEN" "$ETH_SUN_BOT_TOKEN" "$JINGMU_CHAT_BOT_TOKEN" "$ALPHA_CHAT_BOT_TOKEN" "$HAI_KEYI_ZHEYANG_BOT_TOKEN" "$BINANCE_API_KEY" "$BINANCE_API_SECRET"; do
    [ -n "$v" ] && s="${s//$v/***REDACTED***}"
  done
  printf '%s\n' "$s"
}

echo "############ 0) 环境 ############"
echo "APP_DIR=$APP_DIR  node=$(node -v 2>/dev/null)  date=$(date -Is)"

echo; echo "############ 1) 服务状态 ############"
echo "is-enabled: $(systemctl is-enabled "$SVC" 2>&1)"
echo "is-active : $(systemctl is-active "$SVC" 2>&1)"
systemctl --no-pager -l status "$SVC" 2>&1 | head -n 15

echo; echo "############ 2) 最近日志(已脱敏，120行) ############"
journalctl -u "$SVC" -n 120 --no-pager 2>&1 | mask

echo; echo "############ 3) .env 检查 ############"
if [ -f .env ]; then
  echo "CRLF 行数(应为 0): $(grep -c $'\r' .env 2>/dev/null)"
  echo "包含的键:"
  grep -oE '^[A-Za-z_][A-Za-z0-9_]*=' .env 2>/dev/null | sed 's/=$//' | sort
else
  echo "!! .env 不存在"
fi
echo "HTTPS_PROXY=${HTTPS_PROXY:-<空>}  NODE_USE_ENV_PROXY=${NODE_USE_ENV_PROXY:-<空>}"

echo; echo "############ 4) 出网连通性（会走 HTTPS_PROXY，若有） ############"
code=$(curl -s -m 12 -o /dev/null -w "%{http_code}" https://fapi.binance.com/fapi/v1/ping)
echo "Binance fapi /ping HTTP: ${code:-超时/失败}"
for name in TELEGRAM_BOT_TOKEN AOYING_CHAT_BOT_TOKEN ETH_SUN_BOT_TOKEN JINGMU_CHAT_BOT_TOKEN ALPHA_CHAT_BOT_TOKEN HAI_KEYI_ZHEYANG_BOT_TOKEN; do
  tok="${!name}"
  [ -z "$tok" ] && continue
  r=$(curl -s -m 12 "https://api.telegram.org/bot${tok}/getMe")
  ok=$(printf '%s' "$r" | grep -o '"ok":[a-z]*' | head -n1)
  uname=$(printf '%s' "$r" | grep -o '"username":"[^"]*"' | head -n1)
  echo "$name -> ${ok:-无响应} ${uname}"
done

echo; echo "############ 5) 数据库 / 信号状态 ############"
if [ -f var/radar.sqlite ]; then
  cat > /tmp/_dbdiag.cjs <<'JSEOF'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2]);
const now = Date.now();
const fmt = (x) => (x ? new Date(Number(x)).toISOString() : 'null');
const traders = db.prepare('SELECT id,last_seen_ms,disabled_reason FROM trader ORDER BY id').all();
if (!traders.length) console.log('(库里没有 trader 记录)');
for (const t of traders) {
  const c24 = db.prepare('SELECT COUNT(*) n FROM signal WHERE trader_id=? AND created_at>?').get(t.id, now - 86400000).n;
  const sent24 = db.prepare('SELECT COUNT(*) n FROM signal WHERE trader_id=? AND created_at>? AND sent_at IS NOT NULL AND sent_at>0').get(t.id, now - 86400000).n;
  const dropped24 = db.prepare('SELECT COUNT(*) n FROM signal WHERE trader_id=? AND created_at>? AND sent_at=-1').get(t.id, now - 86400000).n;
  const pend = db.prepare('SELECT COUNT(*) n FROM signal WHERE trader_id=? AND sent_at IS NULL').get(t.id).n;
  const lastSig = db.prepare('SELECT MAX(created_at) m FROM signal WHERE trader_id=?').get(t.id).m;
  const lastSent = db.prepare('SELECT MAX(sent_at) m FROM signal WHERE trader_id=? AND sent_at>0').get(t.id).m;
  const h = db.prepare('SELECT failures,last_ok_at,last_error FROM health WHERE trader_id=?').get(t.id) || {};
  console.log(`${t.id.padEnd(18)} last_seen=${fmt(t.last_seen_ms)} sig24h=${c24} sent24h=${sent24} drop24h=${dropped24} pending=${pend} lastSent=${fmt(lastSent)} fail=${h.failures || 0} lastOk=${fmt(h.last_ok_at)} disabled=${t.disabled_reason || ''}`);
  if (h.last_error) console.log('   last_error:', String(h.last_error).slice(0, 200));
}
const p = db.prepare('SELECT trader_id,action,created_at,text FROM signal WHERE sent_at IS NULL ORDER BY created_at ASC LIMIT 5').all();
if (p.length) {
  console.log('--- pending 样本 ---');
  for (const r of p) console.log(r.trader_id, r.action, fmt(r.created_at), String(r.text || '').replace(/\n/g, ' ').slice(0, 90));
}
JSEOF
  node /tmp/_dbdiag.cjs "$APP_DIR/var/radar.sqlite" 2>&1
else
  echo "!! var/radar.sqlite 不存在（WorkingDirectory/数据目录不对？）"
fi

echo; echo "############ 诊断完成，把以上整段（已脱敏）发我即可 ############"
