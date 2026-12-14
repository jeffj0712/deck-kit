#!/bin/sh
# 找一個可用的 Python 3 執行後面的腳本。
# Windows 的 python3 可能只是開啟 Microsoft Store 的空殼，所以先實際執行一次確認。
if command -v python3 >/dev/null 2>&1 && python3 -c "import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)" >/dev/null 2>&1; then
  exec python3 "$@"
fi
if command -v python >/dev/null 2>&1 && python -c "import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)" >/dev/null 2>&1; then
  exec python "$@"
fi
if command -v py >/dev/null 2>&1; then
  exec py -3 "$@"
fi
echo "deck-kit: 找不到 Python 3，簡報關卡無法運作。請安裝 Python 3。" >&2
exit 1
