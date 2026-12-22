#!/usr/bin/env python3
"""輸出 pptx 每頁的物件位置（百分比）與縮圖路徑。用法：pptx_state.py <plugin 的 scripts 目錄> <pptx> <縮圖資料夾>"""

import hashlib
import json
import sys

sys.path.insert(0, sys.argv[1])
import pptx_common as pc  # noqa: E402
import render_deck  # noqa: E402
from pptx import Presentation  # noqa: E402

path, out = sys.argv[2], sys.argv[3]
prs = Presentation(path)
W, H = prs.slide_width, prs.slide_height
images, _, msg = render_deck.render(path, out, 110)
images = dict(images)


def signature(slide):
    """這一頁的內容指紋，用來判斷哪幾頁有修改。圖表內嵌的 Excel 帶有產生時間，不列入；圖表 XML 已含數值。"""
    h, seen = hashlib.sha256(), set()

    def add(part):
        if part.partname in seen:
            return
        seen.add(part.partname)
        h.update(part.blob)
        for rid in sorted(part.rels):
            rel = part.rels[rid]
            if rel.is_external:
                h.update(rel.target_ref.encode("utf-8"))
            elif not rel.reltype.endswith(("/notesSlide", "/package", "/slide", "/slideMaster", "/comments")):
                add(rel.target_part)

    add(slide.part)
    add(slide.slide_layout.slide_master.part)
    return h.hexdigest()[:16]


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
    slides.append({"page": i, "sig": signature(s), "hidden": pc.hidden(s), "image": images.get(i), "shapes": shapes})
sys.stdout.buffer.write(json.dumps({"ratio": W / H, "slides": slides, "message": msg}, ensure_ascii=False).encode("utf-8"))
