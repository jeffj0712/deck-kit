#!/usr/bin/env python3
"""應用執行工具前的關卡。判斷規則與 plugin 的 gate.py 相同，但核准紀錄以應用保存的那一份為準，
不採信簡報資料夾裡的 .deck/approved.json（AI 執行的腳本可能改寫它）。

用法：gate_app.py <plugin 的 scripts 目錄> <簡報資料夾>，從 stdin 讀 {"approval": 紀錄或 null, "event": hook 事件}。
任何錯誤都以非 0 結束，由應用擋下。"""

import json
import os
import sys

sys.path.insert(0, sys.argv[1])
import gate  # noqa: E402

deck = os.path.realpath(sys.argv[2])
data = json.loads(sys.stdin.buffer.read().decode("utf-8"))
gate.load_approval = lambda d: data["approval"] if os.path.realpath(d) == deck else None
gate.handle_pretool(data["event"])
