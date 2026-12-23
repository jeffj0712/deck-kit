#!/usr/bin/env python3
"""把簡報資料夾的狀態輸出成 JSON，供介面顯示。用法：deck_state.py <plugin 的 scripts 目錄> <簡報資料夾> [舊版 ghost deck]

stdin 是應用保存的核准紀錄（JSON，沒有就是 null）。資料夾裡的紀錄只用來提示「不是在這裡核准的」。"""

import hashlib
import json
import os
import re
import sys

sys.path.insert(0, sys.argv[1])
import gate  # noqa: E402
import ghostdeck  # noqa: E402

deck = os.path.abspath(sys.argv[2])


def digest(name):
    path = os.path.join(deck, name)
    return gate.file_hash(path) if os.path.isfile(path) else None


def read(name):
    try:
        with open(os.path.join(deck, name), encoding="utf-8-sig", errors="replace") as f:
            return f.read()
    except OSError:
        return None


def parse_pages(text):
    out, pages = [], ghostdeck.ordered(ghostdeck.parse_ghostdeck(text))
    pos = ghostdeck.positions(pages)

    def show(s):  # 畫面上直接顯示頁碼，檔案裡仍是代號
        return ghostdeck.resolve_refs(s, pos)

    for p in pages:
        f = p["fields"]
        lines = [f.get("標題", "")] + p["points"] + [f.get("圖表", ""), f.get("資料來源", ""), f.get("備註", "")]
        out.append({"page": p["page"], "title": show(f.get("標題", "")), "points": [show(x) for x in p["points"]], "chart": show(f.get("圖表", "")),
                    "source": show(f.get("資料來源", "")), "node": f.get("故事線節點", ""), "note": show(f.get("備註", "")), "speaker": show("\n".join(x for x in p["raw"].get("講者備註", []) if x)),
                    "raw": {"title": f.get("標題", ""), "points": p["points"]},
                    "marks": [{"kind": "todo", "text": x[:80]} for x in lines if ghostdeck.TODO_RE.search(x)],
                    "appendix": ghostdeck.is_appendix(p),
                    "sig": hashlib.sha256(json.dumps([f, p["points"], p.get("chart")], ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:16]})
    return out


if len(sys.argv) > 3:  # 只解析指定的 ghost deck（查看舊版）
    sys.stdout.buffer.write(json.dumps({"pages": parse_pages(read(sys.argv[3]) or "")}, ensure_ascii=False).encode("utf-8"))
    sys.exit()

ghost = read("ghostdeck.md")
pages = parse_pages(ghost or "")

def since_approval():
    """上次核准後改了哪裡：(說明文字, 有變更的頁碼)。只是輔助說明，比不出來時回傳空白。"""
    try:
        import approval_diff

        res = approval_diff.compare(deck)
        if res["status"] == "no_snapshot":
            return "先前核准時沒有留下當時的內容，列不出改了哪裡，請整份看過。", []
        text = approval_diff.render(res, limit=20).replace("，完整清單請執行 /deck-kit:approval-diff", "")
        hits = [re.match(r"(?:新增 )?P(\d+)[「 ]", x) or re.match(r"頁序：.* 移到 P(\d+)$", x) for x in res["major"] + res["minor"]]
        return text, sorted({int(m.group(1)) for m in hits if m})
    except Exception as e:
        sys.stderr.write("無法比對核准差異：{}\n".format(e))
        return "", []


approval, changes, changed = "none", "", []
rec = json.loads(sys.stdin.buffer.read().decode("utf-8") or "null")
found = gate.load_approval(deck)
foreign = bool(found and found.get("target") and found.get("sha256") != (rec or {}).get("sha256"))
if rec and rec.get("target"):
    path = os.path.join(deck, rec["target"])
    ok = os.path.isfile(path) and gate.file_hash(path) == rec.get("sha256")
    if ok and rec.get("kind") == "brief" and ghost is not None:
        ok = False
    approval = "valid" if ok else "stale"
    if not ok:
        changes, changed = since_approval()

if foreign and approval != "stale":  # 先前在別處核准過：不採用，但列出之後改了哪裡，方便使用者重看
    changes, changed = since_approval()

files = []
for root, dirs, names in os.walk(deck):
    dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ("node_modules", "舊版")]
    if os.path.relpath(root, deck).count(os.sep) >= 1:
        dirs[:] = []
    for n in names:
        if n.lower().endswith(".pptx") and not n.startswith(("~$", ".")):
            full = os.path.join(root, n)
            files.append({"path": os.path.relpath(full, deck).replace(os.sep, "/"), "mtime": os.path.getmtime(full)})
files.sort(key=lambda x: -x["mtime"])

out = {"brief": read("brief.md"), "storyline": read("storyline.md"), "hasGhost": ghost is not None, "pages": pages,
       "hash": {k: digest(k + ".md") for k in ("brief", "storyline", "ghostdeck")},
       "times": {k: os.path.getmtime(os.path.join(deck, k + ".md")) for k in ("brief", "storyline", "ghostdeck") if os.path.isfile(os.path.join(deck, k + ".md"))},
       "approval": approval, "foreign": foreign, "changes": changes, "changed": changed, "todo": ghostdeck.todo_count(ghost or ""), "pptx": files}
sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode("utf-8"))
