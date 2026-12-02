#!/usr/bin/env bash
# 在 VPS 上测试「VPS -> Telegram」是否通：逐个机器人 getMe 校验 + 发送一条测试消息。
# 用法（在项目根目录）：  bash deploy/ping.sh
# 会自动读取 .env 里的 token 与 HTTPS_PROXY（有代理则走代理，没有则直连）。
set -uo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "未找到 .env（请先 cp deploy/env.example .env 并填写）"
  exit 1
fi

# 读取 .env（去掉 CR，避免 Windows 换行污染 token）
tmp="$(mktemp)"
tr -d '\r' < .env > "$tmp"
set -a
# shellcheck disable=SC1090
. "$tmp"
set +a
rm -f "$tmp"

CURL=(curl -sS --max-time 15)
if [ -n "${HTTPS_PROXY:-}" ]; then
  CURL+=(-x "$HTTPS_PROXY")
  echo "代理: $HTTPS_PROXY"
else
  echo "直连（未设置 HTTPS_PROXY）"
fi

CHAT="${TELEGRAM_CHAT_ID:-8970563016}"
TEXT="✅ VPS -> Telegram 测试 $(date '+%F %T')"

NAMES="TELEGRAM_BOT_TOKEN AOYING_CHAT_BOT_TOKEN ETH_SUN_BOT_TOKEN JINGMU_CHAT_BOT_TOKEN ALPHA_CHAT_BOT_TOKEN HAI_KEYI_ZHEYANG_BOT_TOKEN"

ok_cnt=0
fail_cnt=0
skip_cnt=0
for name in $NAMES; do
  tok="${!name:-}"
  if [ -z "$tok" ]; then
    echo "---- $name ----（未配置，跳过）"
    skip_cnt=$((skip_cnt + 1))
    continue
  fi

  echo "---- $name ----"
  me="$("${CURL[@]}" "https://api.telegram.org/bot${tok}/getMe" || true)"
  if ! printf '%s' "$me" | grep -q '"ok":true'; then
    echo "  ❌ getMe 失败: $(printf '%s' "$me" | head -c 200)"
    fail_cnt=$((fail_cnt + 1))
    continue
  fi
  uname="$(printf '%s' "$me" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p')"
  echo "  getMe OK (@${uname})"

  resp="$("${CURL[@]}" -d "chat_id=${CHAT}" --data-urlencode "text=${TEXT} [${name}]" "https://api.telegram.org/bot${tok}/sendMessage" || true)"
  if printf '%s' "$resp" | grep -q '"ok":true'; then
    echo "  ✅ 已发送到 chat ${CHAT}"
    ok_cnt=$((ok_cnt + 1))
  else
    echo "  ❌ 发送失败: $(printf '%s' "$resp" | head -c 200)"
    fail_cnt=$((fail_cnt + 1))
  fi
done

echo
echo "== 汇总：成功 ${ok_cnt}，失败 ${fail_cnt}，跳过 ${skip_cnt} =="
[ "$fail_cnt" -eq 0 ]
