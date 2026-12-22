#!/usr/bin/env python3
"""把 pptx 匯出成純文字與縮圖，供審稿者閱讀。唯讀：不修改 pptx，也不寫入簡報資料夾。

用法：
    python3 export_deck.py 簡報.pptx [--out 暫存資料夾] [--no-images]

輸出到系統暫存目錄（或 --out 指定、且不在簡報資料夾內的位置）：
* deck.md：每頁的標題、內文、表格、圖表文字、講者備註
* p01.png⋯、montage-1.png⋯：每頁縮圖與每 6 頁一張的拼圖（有轉檔工具時）
"""

import argparse
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_deck  # noqa: E402
import pptx_common as pc  # noqa: E402
import render_deck  # noqa: E402
from pptx import Presentation  # noqa: E402


def cell(t):
    return " ".join(t.split()).replace("|", "｜")


def slide_md(i, slide):
    title = check_deck.slide_title(slide)
    out = ["## 第{}頁{}：{}".format(i, "（隱藏）" if pc.hidden(slide) else "", " ".join(title.split()) or "（無標題）"), ""]
    order = sorted(pc.walk(slide.shapes), key=lambda x: (round(x[1][1] / (0.2 * pc.EMU_IN)), x[1][0]))
    for sh, _ in order:
        if pc.is_table(sh):
            rows = [[cell(c.text) for c in r.cells] for r in sh.table.rows]
            out.append("")
            for k, r in enumerate(rows):
                out.append("| " + " | ".join(r) + " |")
                if k == 0:
                    out.append("|" + "---|" * len(r))
            out.append("")
        elif pc.is_chart(sh):
            out.append("- [圖表]")
        elif sh.shape_type == 13:
            out.append("- [圖片] " + (sh._element.xpath(".//p:cNvPr/@descr") or [""])[0])
        elif pc.text_of(sh).strip() and pc.text_of(sh).strip() != title:
            for line in pc.text_of(sh).replace("\v", "\n").splitlines():
                if line.strip():
                    out.append("- " + line.strip())
    charts = [t for w, t in pc.all_texts(slide) if w == "圖表"]
    if charts:
        out.append("- 圖表文字：" + "、".join(charts))
    notes = [p.text for p in pc.notes_paragraphs(slide) if p.text.strip()]
    if notes:
        out += ["", "講者備註："] + ["> " + n for n in notes]
    return "\n".join(out) + "\n"


def in_deck_dir(path):
    d = os.path.realpath(path)
    while True:
        if any(os.path.isfile(os.path.join(d, n)) for n in ("brief.md", "ghostdeck.md")):
            return True
        if os.path.dirname(d) == d:
            return False
        d = os.path.dirname(d)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pptx")
    ap.add_argument("--out")
    ap.add_argument("--no-images", action="store_true")
    a = ap.parse_args()
    if a.out and in_deck_dir(a.out):
        sys.stderr.write("--out 不能放在簡報資料夾內；不指定就會用系統暫存目錄。\n")
        sys.exit(2)
    outdir = os.path.abspath(a.out) if a.out else tempfile.mkdtemp(prefix="deck-kit-review-")
    os.makedirs(outdir, exist_ok=True)
    prs = Presentation(a.pptx)
    md = os.path.join(outdir, "deck.md")
    with open(md, "w", encoding="utf-8") as f:
        f.write("# {}（{} 頁）\n\n".format(os.path.basename(a.pptx), len(prs.slides)))
        f.write("\n".join(slide_md(i, s) for i, s in enumerate(prs.slides, 1)))
    print("文字：" + md)
    if a.no_images:
        return
    images, sheets, msg = render_deck.render(os.path.abspath(a.pptx), outdir)
    if msg:
        print("縮圖：無。" + msg)
    for p in sheets:
        print("拼圖：" + p)
    if images:
        print("單頁：" + os.path.join(outdir, "pNN.png") + "（NN 為兩位數頁碼）")


if __name__ == "__main__":
    main()
