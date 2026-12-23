#!/usr/bin/env python3
"""輸出 pptx 每頁的物件位置（百分比）與縮圖路徑。用法：pptx_state.py <plugin 的 scripts 目錄> <pptx> <縮圖資料夾>"""

import copy
import hashlib
import json
import os
import re
import sys

sys.path[:0] = [sys.argv[1], os.path.dirname(os.path.abspath(__file__))]
import ghostdeck  # noqa: E402
import pptx_common as pc  # noqa: E402
import pptx_notes  # noqa: E402
import preview_fonts  # noqa: E402
import render_deck  # noqa: E402
from pptx import Presentation  # noqa: E402
from pptx.opc.oxml import serialize_part_xml  # noqa: E402
from pptx.oxml.ns import qn  # noqa: E402

path, out = sys.argv[2], sys.argv[3]
prs = Presentation(path)
W, H = prs.slide_width, prs.slide_height
images, _, msg = render_deck.render(path, out, 110)
images = dict(images)


def without_page_number(slide):
    """頁碼會隨插頁或移頁改變，不算內容修改。沒有頁碼時回傳 None。"""
    ids = {sh.shape_id for sh, box in pc.walk(slide.shapes) if pc.PAGE_NUM_RE.match(pc.text_of(sh)) and pc.is_page_furniture(sh, box, H)}
    if not ids:
        return None
    el = copy.deepcopy(slide._element)
    for sp in el.iter(qn("p:sp")):
        if sp.nvSpPr.cNvPr.id in ids:
            for t in sp.iter(qn("a:t")):
                t.text = ""
    return serialize_part_xml(el)


def signature(slide, own=None):
    """這一頁的內容指紋，用來判斷哪幾頁有修改。圖表內嵌的 Excel 帶有產生時間，不列入；圖表 XML 已含數值。
    own 有值時，用它代替這一頁本身的 XML。"""
    h, seen = hashlib.sha256(), set()

    def add(part):
        if part.partname in seen:
            return
        seen.add(part.partname)
        h.update(own if own is not None and part is slide.part else part.blob)
        for rid in sorted(part.rels):
            rel = part.rels[rid]
            if rel.is_external:
                h.update(rel.target_ref.encode("utf-8"))
            elif not rel.reltype.endswith(("/notesSlide", "/package", "/slide", "/slideMaster", "/comments")):
                add(rel.target_part)

    add(slide.part)
    add(slide.slide_layout.slide_master.part)
    return h.hexdigest()[:16]


try:
    fonts = preview_fonts.check(path)
except Exception as e:  # 只影響提示
    sys.stderr.write("無法檢查字型：{}\n".format(e))
    fonts = {"missing": [], "unset": []}

slides = []
for i, s in enumerate(prs.slides, 1):
    shapes = []
    for sh, (x, y, w, h) in pc.walk(s.shapes):
        if not w or not h:
            continue
        if pc.is_table(sh):
            kind, text = "表格", " / ".join(p.text for _, p in pc.table_paragraphs(sh) if p.text.strip())
        elif pc.is_chart(sh):
            kind, text = "圖表", ""
        elif pc.text_of(sh).strip():
            kind, text = "文字", pc.text_of(sh)
        else:
            kind, text = "圖形", ""
        shapes.append({"id": sh.shape_id, "name": sh.name, "kind": kind, "text": " ".join(text.split())[:200],
                       "box": [round(v, 2) for v in (x / W * 100, y / H * 100, w / W * 100, h / H * 100)]})
    was, own = signature(s), without_page_number(s)
    marks = [{"kind": k, "text": pc.sentence_at(t, m.start(), m.end(), 80)} for _, t in pc.all_texts(s)
             for k, rx in (("todo", ghostdeck.TODO_RE), ("ref", ghostdeck.REF_RE)) for m in [rx.search(t)] if m]
    # 搜尋用的全文：物件文字只取前面一段，這裡不截斷
    texts = [{"where": w, "text": " ".join(t.split())} for w, t in pc.all_texts(s)]
    for sh, _ in pc.walk(s.shapes):
        if pc.is_chart(sh):
            vals = re.findall(r"<c:v>([^<]*)</c:v>", sh.chart.part.blob.decode("utf-8", "replace"))
            texts.append({"where": "圖表數值", "text": "、".join(vals)})
    notes, remarks = "\n".join(p.text for p in pc.notes_paragraphs(s)).strip(), pptx_notes.comments(s)
    nsig = hashlib.sha256(json.dumps([notes, remarks], ensure_ascii=False).encode("utf-8")).hexdigest()[:12]
    slides.append({"page": i, "texts": texts, "notes": notes, "remarks": remarks, "nsig": nsig, "sig": signature(s, own) if own else was, "was": was, "marks": marks, "hidden": pc.hidden(s), "image": images.get(i), "shapes": shapes})
sys.stdout.buffer.write(json.dumps({"ratio": W / H, "slides": slides, "message": msg, "fonts": fonts}, ensure_ascii=False).encode("utf-8"))
