#!/usr/bin/env bash
# 校验并修复 .env：CRLF 换行 + 各机器人 token 有效性（getMe）
# 用法（项目根目录）： sudo bash deploy/check-env.sh
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ENV=.env
[ -f "$ENV" ] || { echo "找不到 $ENV，请先 cp deploy/env.example .env 并填写"; exit 1; }

echo "== 1) CRLF 检查与修复 =="
if grep -q $'\r' "$ENV"; then
  echo "⚠️  检测到 Windows CRLF(\\r)。正在转成 LF..."
  sed -i 's/\r$//' "$ENV"
  echo "✅ 已转 LF。"
else
  echo "✅ 无 CRLF。"
fi

echo
echo "== 2) 各 token 有效性（getMe）=="
names=$(grep -oE '^[A-Z0-9_]+_BOT_TOKEN' "$ENV" | sort -u)
bad=0
for v in $names; do
  t=$(grep -E "^$v=" "$ENV" | head -1 | cut -d= -f2-)
  if [ -z "$t" ]; then printf '  %-28s %s\n' "$v" "空(未填)"; bad=$((bad+1)); continue; fi
  if curl -s --max-time 10 "https://api.telegram.org/bot${t}/getMe" | grep -q '"ok":true'; then
    printf '  %-28s %s\n' "$v" "OK"
  else
    printf '  %-28s %s\n' "$v" "无效(404/网络)"
    bad=$((bad+1))
  fi
done

echo
echo "== 3) chat_id =="
grep -E '^TELEGRAM_CHAT_ID=' "$ENV" | sed 's/=.*/=***/' || echo "  (未单独设置，使用各交易员配置里的 chatId)"

echo
if [ "$bad" -eq 0 ]; then
  echo "✅ 全部 token 有效。执行： sudo systemctl restart lead-trade-radar"
else
  echo "⚠️  有 $bad 个 token 无效/为空：请用 nano .env 修正为正确的 BotFather token（注意值后不要有多余空格/引号），再重跑本脚本。"
fi
