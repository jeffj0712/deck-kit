#!/usr/bin/env python3
"""比對 AI 初稿與使用者定稿，列出使用者改了什麼。需要 python-pptx。

用法：
    python3 diff_deck.py 初稿.pptx 定稿.pptx [--out 比對.md]

輸出：
* 結構：新增、刪除、順序調整的頁面（依標題相似度對齊）
* 標題修改
* 每頁內文的增刪句子與字數變化（密度）
* 用語替換候選：短字詞被換成另一個短字詞，可能可以加進 wording.tsv
分類（用語、密度、論點、結構）由 AI 依這份結果判斷，再交使用者決定要不要回寫。
"""

import argparse
import difflib
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_deck  # noqa: E402
from pptx import Presentation  # noqa: E402

SENT = re.compile(r"[^。！？；\n]+[。！？；]?")


def load(path):
    prs = Presentation(path)
    return [check_deck.measure(prs, s) for s in prs.slides]


def sentences(text):
    return [s.strip() for s in SENT.findall(text) if s.strip()]


def sim(a, b):
    return difflib.SequenceMatcher(None, a, b).ratio()


def align(draft, final):
    """以標題與內文相似度做貪婪對齊。回傳 [(i, j)]，未對到的為 None。"""
    pairs, used = [], set()
    for i, d in enumerate(draft):
        best, bj = 0.0, None
        for j, f in enumerate(final):
            if j in used:
                continue
            s = 0.6 * sim(d["title"], f["title"]) + 0.4 * sim(d["all_text"][:400], f["all_text"][:400])
            if s > best:
                best, bj = s, j
        if bj is not None and best >= 0.35:
            used.add(bj)
            pairs.append((i, bj))
        else:
            pairs.append((i, None))
    for j in range(len(final)):
        if j not in used:
            pairs.append((None, j))
    return pairs


def term_swaps(a, b, max_len=6):
    out = []
    sm = difflib.SequenceMatcher(None, a, b)
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "replace":
            x, y = a[i1:i2].strip(), b[j1:j2].strip()
            if 0 < len(x) <= max_len and 0 < len(y) <= max_len and x != y:
                out.append((x, y))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("draft")
    ap.add_argument("final")
    ap.add_argument("--out")
    a = ap.parse_args()
    draft, final = load(a.draft), load(a.final)
    pairs = align(draft, final)

    out = ["# 初稿與定稿比對", "",
           "- 初稿：{}（{} 頁）".format(os.path.basename(a.draft), len(draft)),
           "- 定稿：{}（{} 頁）".format(os.path.basename(a.final), len(final)), ""]

    out.append("## 結構")
    removed = [draft[i]["title"] for i, j in pairs if j is None]
    added = [final[j]["title"] for i, j in pairs if i is None]
    matched = [(i, j) for i, j in pairs if i is not None and j is not None]
    order = [j for _, j in sorted(matched)]
    moved = [final[j]["title"] for k, j in enumerate(order) if k > 0 and j < order[k - 1]]
    out.append("- 刪除的頁：" + ("、".join("「{}」".format(t) for t in removed) or "無"))
    out.append("- 新增的頁：" + ("、".join("「{}」".format(t) for t in added) or "無"))
    out.append("- 順序調整：" + ("、".join("「{}」".format(t) for t in moved) or "無"))
    out.append("")

    swaps = {}
    out.append("## 逐頁修改")
    for i, j in matched:
        d, f = draft[i], final[j]
        lines = []
        if d["title"] != f["title"]:
            lines.append("- 標題：「{}」→「{}」".format(d["title"], f["title"]))
            for x, y in term_swaps(d["title"], f["title"]):
                swaps[(x, y)] = swaps.get((x, y), 0) + 1
        ds, fs = sentences(d["all_text"]), sentences(f["all_text"])
        sm = difflib.SequenceMatcher(None, ds, fs)
        for op, i1, i2, j1, j2 in sm.get_opcodes():
            if op == "equal":
                continue
            old, new = ds[i1:i2], fs[j1:j2]
            if op == "replace" and len(old) == len(new):
                for x, y in zip(old, new):
                    if x == d["title"] or y == f["title"]:
                        continue
                    lines.append("- 改寫：「{}」→「{}」".format(x, y))
                    for s in term_swaps(x, y):
                        swaps[s] = swaps.get(s, 0) + 1
            else:
                old = [x for x in old if x != d["title"]]
                new = [y for y in new if y != f["title"]]
                used = set()
                for x in old:
                    best, bk = 0.0, None
                    for k, y in enumerate(new):
                        if k not in used and sim(x, y) > best:
                            best, bk = sim(x, y), k
                    if bk is not None and best >= 0.4:
                        used.add(bk)
                        lines.append("- 改寫：「{}」→「{}」".format(x, new[bk]))
                        for s in term_swaps(x, new[bk]):
                            swaps[s] = swaps.get(s, 0) + 1
                    else:
                        lines.append("- 刪除：「{}」".format(x))
                for k, y in enumerate(new):
                    if k not in used:
                        lines.append("- 新增：「{}」".format(y))
        dc, fc = d["chars"], f["chars"]
        if dc and abs(fc - dc) / dc >= 0.2 or d["elements"] != f["elements"]:
            lines.append("- 密度：字數 {}→{}，元素 {}→{}".format(dc, fc, d["elements"], f["elements"]))
        if lines:
            out.append("")
            out.append("### 定稿第 {} 頁「{}」（初稿第 {} 頁）".format(j + 1, f["title"][:30], i + 1))
            out += lines
    out.append("")
    out.append("## 用語替換候選")
    if swaps:
        out.append("")
        out.append("| 初稿 | 定稿 | 次數 |")
        out.append("|---|---|---|")
        for (x, y), n in sorted(swaps.items(), key=lambda kv: -kv[1]):
            out.append("| {} | {} | {} |".format(x, y, n))
    else:
        out.append("無")
    report = "\n".join(out) + "\n"
    if a.out:
        with open(a.out, "w", encoding="utf-8") as fh:
            fh.write(report)
    sys.stdout.write(report)


if __name__ == "__main__":
    main()
