#!/usr/bin/env python3
"""輸出 pptx 每頁的物件位置（百分比）與縮圖路徑。用法：pptx_state.py <plugin 的 scripts 目錄> <pptx> <縮圖資料夾>"""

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
    slides.append({"page": i, "hidden": pc.hidden(s), "image": images.get(i), "shapes": shapes})
sys.stdout.buffer.write(json.dumps({"ratio": W / H, "slides": slides, "message": msg}, ensure_ascii=False).encode("utf-8"))
