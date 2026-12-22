#!/usr/bin/env python3
"""列出核准後改了什麼。唯讀，不會改變核准狀態。

用法：
    python3 approval_diff.py [簡報資料夾]

比對 .deck/approved-snapshot.md（核准當下的快照，由 hook 寫入）與目前的檔案。
實質欄位：標題、支撐點、圖表、版型、故事線節點、附錄頁、頁序、新增或刪除頁面，以及無法歸類的內容。
非實質欄位：資料來源、備註、講者備註、代號、頁面區塊以外的說明文字。
"""

import difflib
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ghostdeck as gd  # noqa: E402

APPROVAL_DIR = ".deck"
SNAPSHOT = "approved-snapshot.md"
MINOR_FIELDS = ("資料來源", "備註", "講者備註", "代號")


def digest(data):
    return hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()


def short(s, n=60):
    s = " ".join(s.split())
    return s if len(s) <= n else s[:n] + "…"


def sim(a, b):
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()


def _title(p):
    return p["fields"].get("標題", "")


def _blob(p):
    return "\n".join("\n".join(v) for k, v in sorted(p["raw"].items()))


def match_pages(old, new):
    """依代號、標題、內容相似度對齊頁面。回傳 [(舊索引, 新索引)]。"""
    pairs, uo, un = [], set(range(len(old))), set(range(len(new)))

    def take(i, j):
        pairs.append((i, j))
        uo.discard(i)
        un.discard(j)

    for key in (lambda p: p["fields"].get("代號", ""), _title):
        for i in sorted(uo):
            k = key(old[i])
            if not k:
                continue
            same_o = [x for x in uo if key(old[x]) == k]
            same_n = [x for x in un if key(new[x]) == k]
            if len(same_o) == 1 and len(same_n) == 1:
                take(i, same_n[0])
    scored = []
    for i in uo:
        for j in un:
            s = 0.5 * sim(_title(old[i]), _title(new[j])) + 0.5 * sim(_blob(old[i]), _blob(new[j]))
            if old[i]["page"] == new[j]["page"]:
                s += 0.1
            scored.append((s, i, j))
    for s, i, j in sorted(scored, key=lambda x: (-x[0], x[1], x[2])):
        if s >= 0.45 and i in uo and j in un:
            take(i, j)
    return sorted(pairs), sorted(uo), sorted(un)


def _lis(seq):
    """最長遞增子序列的值集合；不在其中的頁就是真的被搬動的頁。"""
    best = []
    for x in seq:
        prev = max((b for b in best if b[-1] < x), key=len, default=[])
        best.append(prev + [x])
    return set(max(best, key=len, default=[]))


def _list_changes(old, new):
    out = []
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            continue
        a, b = old[i1:i2], new[j1:j2]
        for k in range(max(len(a), len(b))):
            if k < len(a) and k < len(b):
                out.append("「{}」→「{}」".format(short(a[k]), short(b[k])))
            elif k < len(a):
                out.append("刪除「{}」".format(short(a[k])))
            else:
                out.append("新增「{}」".format(short(b[k])))
    return out


def diff_ghostdeck(old_text, new_text):
    """回傳 (實質變更清單, 非實質變更清單)。"""
    (old, old_out), (new, new_out) = gd.parse(old_text), gd.parse(new_text)
    old, new = gd.ordered(old), gd.ordered(new)
    pairs, removed, added = match_pages(old, new)
    major, minor = [], []
    for i in removed:
        major.append("刪除原 P{}「{}」".format(old[i]["page"], short(_title(old[i]))))
    for j in added:
        major.append("新增 P{}「{}」".format(new[j]["page"], short(_title(new[j]))))
    stay = _lis([j for _, j in pairs])
    shifted, moved = [], False
    for i, j in pairs:
        po, pn = old[i]["page"], new[j]["page"]
        if j not in stay:
            moved = True
            major.append("頁序：「{}」由 P{} 移到 P{}".format(short(_title(new[j])), po, pn))
        elif po != pn:
            shifted.append("P{}→P{}".format(po, pn))
    if shifted:
        line = "頁碼順延：" + "、".join(shifted)
        major.append(line if (removed or added or moved) else line.replace("順延", "變更"))
    for i, j in pairs:
        a, b = old[i]["raw"], new[j]["raw"]
        keys = [k for k in gd.FIELDS + gd.OPTIONAL_FIELDS + [gd.OTHER] if k in a or k in b]
        for k in keys:
            x, y = [v for v in a.get(k, []) if v], [v for v in b.get(k, []) if v]
            if x == y:
                continue
            bucket = minor if k in MINOR_FIELDS else major
            for c in _list_changes(x, y):
                bucket.append("P{} {}：{}".format(new[j]["page"], k, c))
    for c in _list_changes(old_out, new_out):
        minor.append("頁面以外的說明文字：" + c)
    return major, minor


def compare(deck_dir):
    """回傳 dict：status（none／no_snapshot／same／changed／missing）、target、major、minor、minor_only。"""
    res = {"status": "none", "target": None, "major": [], "minor": [], "minor_only": False}
    try:
        with open(os.path.join(deck_dir, APPROVAL_DIR, "approved.json"), encoding="utf-8") as f:
            rec = json.load(f)
    except (OSError, ValueError):
        return res
    target = rec.get("target")
    if not target:
        return res
    res["target"] = target
    path = os.path.join(deck_dir, target)
    if not os.path.isfile(path):
        res["status"] = "missing"
        return res
    with open(path, "rb") as f:
        cur = f.read()
    if digest(cur) == rec.get("sha256"):
        res["status"] = "same"
        return res
    try:
        with open(os.path.join(deck_dir, APPROVAL_DIR, SNAPSHOT), "rb") as f:
            snap = f.read()
    except OSError:
        snap = None
    if snap is None or digest(snap) != rec.get("sha256"):
        res["status"] = "no_snapshot"
        return res
    res["status"] = "changed"
    a, b = snap.decode("utf-8", "replace"), cur.decode("utf-8", "replace")
    if rec.get("kind") == "brief":
        x = [s.strip() for s in a.splitlines() if s.strip()]
        y = [s.strip() for s in b.splitlines() if s.strip()]
        res["major"] = _list_changes(x, y)
    else:
        res["major"], res["minor"] = diff_ghostdeck(a, b)
    if not res["major"] and not res["minor"]:
        res["minor"] = ["只有空白、換行或區塊排列不同，文字內容相同"]
    res["minor_only"] = not res["major"]
    return res


def render(res, limit=None):
    if res["status"] == "no_snapshot":
        return "這份核准沒有快照（舊版 deck-kit 產生），無法列出差異；重新核准一次之後就會有。"
    if res["status"] != "changed":
        return ""
    out = []
    if res["minor_only"]:
        out.append("僅非實質變更（標題、支撐點、圖表、版型、頁序都沒有動）：")
    else:
        out.append("實質變更（{} 處）：".format(len(res["major"])))
        out += ["- " + x for x in res["major"]]
        if res["minor"]:
            out.append("非實質變更（{} 處）：".format(len(res["minor"])))
    out += ["- " + x for x in res["minor"]]
    if limit and len(out) > limit:
        out = out[:limit] + ["⋯⋯共 {} 處，完整清單請執行 /deck-kit:approval-diff".format(
            len(res["major"]) + len(res["minor"]))]
    return "\n".join(out)


def main():
    d = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
    if os.path.isfile(d):
        d = os.path.dirname(d)
    res = compare(d)
    head = {
        "none": "{} 沒有核准紀錄。".format(d),
        "missing": "核准的 {} 已不存在。".format(res["target"]),
        "same": "{} 核准後沒有變更，核准有效。".format(res["target"]),
    }.get(res["status"], "# {} 核准後的變更（核准已失效）".format(res["target"]))
    print(head)
    body = render(res)
    if body:
        print("\n" + body)
    if res["minor_only"]:
        print("\n確認以上文字後，由使用者輸入 /approve-ghost 即可再核准，不必重審整份。")
    elif res["status"] == "changed":
        print("\n請使用者審閱上列頁面後，再輸入 /approve-ghost。沒有列出的頁面與核准時相同。")


if __name__ == "__main__":
    main()
