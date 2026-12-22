#!/usr/bin/env python3
"""交付檢查與製作版。用法：
    deliver.py <plugin 的 scripts 目錄> scan <pptx>                          列出「待補」與沒有換掉的頁碼代碼
    deliver.py <plugin 的 scripts 目錄> make <pptx> <輸出檔> [現有的製作版]   產生製作版，並比對現有的那一份內容是否相同
    deliver.py <plugin 的 scripts 目錄> texts <pptx>...                      每頁的文字與位置，用來找出被蓋掉的修改

製作版的規則與 plugin 的 finalize_deck.py 相同。找不到對應頁面的代碼原樣保留，列在清單裡由使用者處理。"""

import json
import os
import re
import sys

sys.path.insert(0, sys.argv[1])
import finalize_deck  # noqa: E402
import ghostdeck  # noqa: E402
import pptx_common as pc  # noqa: E402
from pptx import Presentation  # noqa: E402


def issues(prs):
    out = []
    for i, slide in enumerate(prs.slides, 1):
        for where, text in pc.all_texts(slide):
            for kind, rx in (("todo", ghostdeck.TODO_RE), ("ref", ghostdeck.REF_RE)):
                m = rx.search(text)
                if m:
                    out.append({"page": i, "kind": kind, "where": where, "text": pc.sentence_at(text, m.start(), m.end(), 80)})
    return out


def content(prs):
    return [(s.part.blob, [p.text for p in pc.notes_paragraphs(s)]) for s in prs.slides]


def items(slide):
    """這一頁的 [文字, 位置]。表格、備註與圖表沒有各自的位置。"""
    for sh, box in pc.walk(slide.shapes):
        if pc.is_table(sh):
            for _, p in pc.table_paragraphs(sh):
                yield p.text, ""
        yield pc.text_of(sh) or sh.name, ",".join(str(round(v / 12700)) for v in box)
        if pc.is_chart(sh):
            blob = sh.chart.part.blob.decode("utf-8", "replace")
            yield "圖表資料：" + "、".join(re.findall(r"<c:v>([^<]*)</c:v>", blob)), ""
    for p in pc.notes_paragraphs(slide):
        yield p.text, ""


def texts(path):
    prs = Presentation(path)
    slides = [[[" ".join(t.split()), box] for t, box in items(s) if t.strip()] for s in prs.slides]
    return {"slides": slides, "modified": str(prs.core_properties.modified or "")}


mode, args = sys.argv[2], sys.argv[3:]
if mode == "scan":
    res = {"issues": issues(Presentation(args[0]))}
elif mode == "make":
    prs = Presentation(args[0])
    finalize_deck.process(prs, finalize_deck.DRAFT, os.path.dirname(os.path.abspath(args[0])), None)
    prs.save(args[1])
    made = Presentation(args[1])
    res = {"issues": issues(made), "same": len(args) > 2 and content(Presentation(args[2])) == content(made)}
else:
    res = [texts(p) for p in args]
sys.stdout.buffer.write(json.dumps(res, ensure_ascii=False).encode("utf-8"))
