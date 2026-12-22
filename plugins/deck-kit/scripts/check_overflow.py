#!/usr/bin/env python3
"""文字溢出與重疊檢查。需要 python-pptx，不需要轉檔工具。

用法：
    python3 check_overflow.py 簡報.pptx [--out 報告.md]

依字級、行距、內距估算文字高度（中文一字一個字寬、英數約半個字寬），列出：
* 溢出：文字高度超過文字框，或文字、表格超出投影片下緣
* 重疊：兩個文字框的文字範圍重疊，或文字壓到表格、圖表
* 框重疊、會撐開：框有交疊但文字沒有碰到，或框會隨文字自動長高，僅供參考
這是估算，不是實際排版；換字型會有出入，請對照縮圖確認。有溢出或重疊時結束碼為 1。
"""

import argparse
import math
import os
import re
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import pptx_common as pc  # noqa: E402
from pptx import Presentation  # noqa: E402
from pptx.oxml.ns import qn  # noqa: E402

PT = 12700.0
LINE = 1.2        # 單行行高相對字級
SLACK = 1.10      # 估算誤差容許值：超過框高 10% 才算溢出
MIN_OVERLAP = 0.04 * pc.EMU_IN


def char_w(ch):
    if unicodedata.east_asian_width(ch) in "WF":
        return 1.0
    if ch.isspace():
        return 0.28
    if ch.isupper():
        return 0.65
    return 0.52


def _lvl_size(lst, lvl):
    """從 lstStyle 類元素取第 lvl 層的字級（pt）。"""
    if lst is None:
        return None
    for tag in ("a:lvl{}pPr".format(lvl + 1), "a:defPPr"):
        el = lst.find(qn(tag))
        d = el.find(qn("a:defRPr")) if el is not None else None
        if d is not None and d.get("sz"):
            return int(d.get("sz")) / 100.0
    return None


def _same_placeholder(shapes, fmt):
    for sh in shapes:
        if sh.is_placeholder and sh.placeholder_format.idx == fmt.idx:
            return sh
    for sh in shapes:
        if sh.is_placeholder and sh.placeholder_format.type == fmt.type:
            return sh
    return None


def inherited_size(slide, sh, lvl):
    """沒有直接指定字級時，依 文字框 → 版面配置 → 母片 → 預設值 的順序找。"""
    def lst(s):
        return s._element.find(".//" + qn("a:lstStyle"))

    v = _lvl_size(lst(sh), lvl)
    if v:
        return v
    layout = slide.slide_layout
    master = layout.slide_master
    if sh.is_placeholder:
        fmt = sh.placeholder_format
        for src in (layout.placeholders, master.placeholders):
            ph = _same_placeholder(src, fmt)
            v = _lvl_size(lst(ph), lvl) if ph is not None else None
            if v:
                return v
        styles = master._element.find(qn("p:txStyles"))
        if styles is not None:
            kind = "p:titleStyle" if "TITLE" in str(fmt.type) and "SUB" not in str(fmt.type) else "p:bodyStyle"
            v = _lvl_size(styles.find(qn(kind)), lvl)
            if v:
                return v
    prs = slide.part.package.presentation_part.presentation
    return _lvl_size(prs._element.find(qn("p:defaultTextStyle")), lvl) or 18.0


def text_height(tf, width_pt, default_size, scale=1.0, spacing_cut=0.0):
    """回傳 (文字高度, 最寬一行的寬度)，單位 pt。default_size(lvl) → pt。"""
    wrap = tf.word_wrap is not False
    total = widest = 0.0
    for para in tf.paragraphs:
        base = para.font.size.pt if para.font.size is not None else default_size(para.level)
        lines = [[0.0, 0.0]]  # [寬, 最大字級]
        for el in para._p:
            if el.tag == qn("a:br"):
                lines.append([0.0, 0.0])
                continue
            if el.tag not in (qn("a:r"), qn("a:fld")):
                continue
            rpr = el.find(qn("a:rPr"))
            size = int(rpr.get("sz")) / 100.0 if rpr is not None and rpr.get("sz") else base
            size *= scale
            t = el.find(qn("a:t"))
            for part_i, part in enumerate(re.split(r"[\v\n]", (t.text or "") if t is not None else "")):
                if part_i:
                    lines.append([0.0, 0.0])
                lines[-1][0] += sum(char_w(c) for c in part) * size
                lines[-1][1] = max(lines[-1][1], size)
        ls = para.line_spacing
        for w, size in lines:
            size = size or base * scale
            n = max(1, math.ceil(w / width_pt - 0.03)) if wrap and width_pt > 0 else 1
            if ls is None:
                lh = size * LINE
            elif isinstance(ls, float):
                lh = size * LINE * ls
            else:
                lh = ls.pt
            total += n * lh * (1 - spacing_cut)
            widest = max(widest, min(w, width_pt) if wrap else w)
        for sp in (para.space_before, para.space_after):
            total += sp.pt if sp is not None else 0
    return total, widest


def measure_text(slide, sh, box):
    """回傳 dict：need（含內距的所需高度）、text（文字實際範圍）、autofit。單位 EMU。"""
    tf = sh.text_frame
    ml, mr, mt, mb = tf.margin_left, tf.margin_right, tf.margin_top, tf.margin_bottom
    x, y, w, h = box
    body = tf._txBody.bodyPr
    norm = body.find(qn("a:normAutofit"))
    scale = cut = None
    if norm is not None:
        scale = int(re.sub(r"\D", "", norm.get("fontScale") or "100000")) / 100000.0
        cut = int(re.sub(r"\D", "", norm.get("lnSpcReduction") or "0")) / 100000.0
    th, tw = text_height(tf, (w - ml - mr) / PT, lambda l: inherited_size(slide, sh, l), scale or 1.0, cut or 0.0)
    th, tw = th * PT, tw * PT
    need = th + mt + mb
    grows = body.find(qn("a:spAutoFit")) is not None
    fh = max(h, need) if grows else h
    anchor = body.get("anchor") or "t"
    if anchor == "ctr":
        ty = y + mt + (fh - mt - mb - th) / 2
    elif anchor == "b":
        ty = y + fh - mb - th
    else:
        ty = y + mt
    algn = {str(p.alignment).split(" ")[0] for p in tf.paragraphs if p.text.strip()}
    tx = x + ml
    if algn == {"CENTER"}:
        tx = x + (w - tw) / 2
    elif algn == {"RIGHT"}:
        tx = x + w - mr - tw
    return {"need": need, "frame": (x, y, w, fh), "text": (tx, ty, tw, th), "grows": grows}


def table_height(sh, box):
    """表格實際高度：儲存格文字比列高還高時，列會被撐開。"""
    total = 0.0
    cols = [c.width for c in sh.table.columns]
    k = box[2] / float(sum(cols) or 1)
    for row in sh.table.rows:
        need = row.height
        for i, cell in enumerate(row.cells):
            if cell.is_spanned or cell.is_merge_origin or not cell.text_frame.text.strip():
                continue
            w = cols[i] * k - cell.margin_left - cell.margin_right
            th, _ = text_height(cell.text_frame, w / PT, lambda l: 18.0)
            need = max(need, th * PT + cell.margin_top + cell.margin_bottom)
        total += need
    return max(total, box[3])


def inter(a, b):
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    return w > MIN_OVERLAP and h > MIN_OVERLAP


def contains(a, b):
    t = MIN_OVERLAP
    return (a[0] - t <= b[0] and a[1] - t <= b[1] and a[0] + a[2] + t >= b[0] + b[2]
            and a[1] + a[3] + t >= b[1] + b[3])


def loc(box):
    return "左 {:.1f}、上 {:.1f}、寬 {:.1f}、高 {:.1f} 吋".format(*(v / pc.EMU_IN for v in box))


def label(text):
    t = " ".join(text.split())
    return "「{}」".format(t if len(t) <= 24 else t[:24] + "…")


def check_slide(slide, slide_h):
    """回傳 (問題, 提醒)，各為 [(類別, 說明)]。"""
    bad, info, items = [], [], []
    for sh, box in pc.walk(slide.shapes):
        if pc.is_table(sh):
            h = table_height(sh, box)
            b = (box[0], box[1], box[2], h)
            items.append(("表格", "表格", b, b))
            if b[1] + h > slide_h * 1.005:
                bad.append(("溢出", "表格估計高 {:.1f} 吋，超出投影片下緣（{}）".format(h / pc.EMU_IN, loc(box))))
            continue
        if pc.is_chart(sh):
            items.append(("圖表", "圖表", box, box))
            continue
        text = pc.text_of(sh)
        if not text.strip() or pc.is_page_furniture(sh, box, slide_h):
            continue
        if sh.rotation or sh.text_frame._txBody.bodyPr.get("vert", "horz") != "horz":
            continue  # 旋轉或直排文字無法用同一種方式估算
        m = measure_text(slide, sh, box)
        if box[3] and m["need"] > box[3] * SLACK and m["need"] - box[3] > 3 * PT:
            # 設了「自動調整圖形大小」的框會被文字撐開，本身不算溢出，撐開後的範圍仍會檢查重疊
            (info if m["grows"] else bad).append(("會撐開" if m["grows"] else "溢出", "{}需要約 {:.1f} 吋高，框高 {:.1f} 吋（{}）".format(
                label(text), m["need"] / pc.EMU_IN, box[3] / pc.EMU_IN, loc(box))))
        if m["text"][1] + m["text"][3] > slide_h * 1.005:
            bad.append(("溢出", "{}超出投影片下緣（{}）".format(label(text), loc(box))))
        items.append(("文字", label(text), m["frame"], m["text"]))
    for i, a in enumerate(items):
        for b in items[i + 1:]:
            if a[0] != "文字" and b[0] != "文字":
                continue
            if inter(a[3], b[3]):
                bad.append(("重疊", "{} 與 {}（{}；{}）".format(a[1], b[1], loc(a[2]), loc(b[2]))))
            elif inter(a[2], b[2]) and not contains(a[2], b[2]) and not contains(b[2], a[2]):
                info.append(("框重疊", "{} 與 {}（{}；{}）".format(a[1], b[1], loc(a[2]), loc(b[2]))))
    return bad, info


def run(path):
    prs = Presentation(path)
    return [(i,) + check_slide(s, prs.slide_height) for i, s in enumerate(prs.slides, 1)]


def report(results):
    out = ["## 文字溢出與重疊（估算，請對照縮圖確認）"]
    for i, bad, info in results:
        out += ["- 第{}頁 {}：{}".format(i, k, t) for k, t in bad]
    if len(out) == 1:
        out.append("沒有發現。")
    notes = ["- 第{}頁 {}：{}".format(i, k, t) for i, _, info in results for k, t in info]
    if notes:
        out += ["", "參考（文字沒有碰到其他內容）："] + notes
    return "\n".join(out) + "\n", any(b for _, b, _ in results)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pptx")
    ap.add_argument("--out")
    a = ap.parse_args()
    text, bad = report(run(a.pptx))
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text)
    sys.stdout.write(text)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
