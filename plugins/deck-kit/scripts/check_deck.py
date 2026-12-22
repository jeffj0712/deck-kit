#!/usr/bin/env python3
"""pptx 密度與用語檢查。需要 python-pptx（pip install python-pptx）。

用法：
    python3 check_deck.py 簡報.pptx [--ghostdeck ghostdeck.md] [--appendix-from 頁碼] [--out 報告.md]
    python3 check_deck.py --calibrate 滿意的簡報1.pptx 滿意的簡報2.pptx ...

一般模式：逐頁計算字數、內容元素數、文字框面積占比、最小字級，與
reference/thresholds.json 的門檻比較。密度只檢查正文頁；用語檢查套用全部頁面。
* 字級不看頁碼與來源列；附錄頁用較寬的標準（brief 的「附錄最小字級」可指定）
* 元素數不計頁碼、來源列與裝飾線；表格、以文字框排成的網格各算一個元素
* 同資料夾有 brief.md 時，檢查「簡報不得出現的字詞」：投影片文字、表格、講者備註、圖表文字、檔案屬性
* 同資料夾有 ghostdeck.md 時，檢查頁面引用與時間分配

正文與附錄的判斷，依序採用：
1. --appendix-from N：第 N 頁起為附錄
2. 同資料夾的 ghostdeck.md 頁數與簡報頁數相同時，依其「附錄頁」欄位
3. 標題以「附錄」開頭的頁面，以及它之後的所有頁面

校準模式：輸出各指標的分布（P10／P50／P90），用來改寫 thresholds.json。
"""

import argparse
import json
import os
import re
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import deck_brief  # noqa: E402
import deck_timing  # noqa: E402
import ghostdeck as gd  # noqa: E402
import pptx_common as pc  # noqa: E402
import wording  # noqa: E402

try:
    from pptx import Presentation
except ImportError:  # pragma: no cover
    sys.stderr.write("需要 python-pptx：pip install python-pptx\n")
    sys.exit(2)

CJK = re.compile(r"[㐀-鿿豈-﫿]")
LATIN_WORD = re.compile(r"[A-Za-z0-9][A-Za-z0-9.,%\-]*")


def text_len(s):
    """中文字一字算一，英數一個詞算一。"""
    return len(CJK.findall(s)) + len(LATIN_WORD.findall(s))


def slide_title(slide):
    try:
        if slide.shapes.title is not None and slide.shapes.title.has_text_frame:
            t = slide.shapes.title.text_frame.text.strip()
            if t:
                return t
    except (KeyError, AttributeError):
        pass
    best = None
    for sh, box in pc.walk(slide.shapes):
        if getattr(sh, "has_text_frame", False) and sh.text_frame.text.strip():
            top = box[1]
            if best is None or top < best[0]:
                best = (top, sh.text_frame.text.strip().splitlines()[0])
    return best[1] if best else ""


def count_grids(boxes):
    """文字框排成的網格（至少 2 列 2 欄、左緣對齊）視為一個元素。

    boxes：[(x, y, w, h)]。回傳 (元素數, 是否有網格)。
    """
    tol = 0.08 * pc.EMU_IN
    rows = []
    for b in sorted(boxes, key=lambda b: (b[1], b[0])):
        if rows and abs(rows[-1][0][1] - b[1]) <= tol:
            rows[-1].append(b)
        else:
            rows.append([b])

    def aligned(r1, r2):
        same = sum(1 for a in r1 if any(abs(a[0] - b[0]) <= tol for b in r2))
        return len(r1) >= 2 and len(r2) >= 2 and same >= 2 and same >= min(len(r1), len(r2))

    n, grid, i = 0, False, 0
    while i < len(rows):
        j = i
        while j + 1 < len(rows) and aligned(rows[j], rows[j + 1]):
            j += 1
        if j > i:
            n, grid, i = n + 1, True, j + 1
        else:
            n, i = n + len(rows[i]), i + 1
    return n, grid


def para_fonts(paragraphs):
    return [r.font.size.pt for p in paragraphs if not pc.is_source(p.text)
            for r in p.runs if r.font.size is not None and r.text.strip()]


def measure(prs, slide):
    sw, sh_ = prs.slide_width, prs.slide_height
    area = float(sw * sh_) if sw and sh_ else 1.0
    title = slide_title(slide)
    texts, boxes, elements, text_area, fonts = [], [], 0, 0, []
    has_block = False  # 有表格、圖表或網格：單一元素就可以撐起一頁
    title_shape = None
    try:
        title_shape = slide.shapes.title
    except (KeyError, AttributeError):
        pass
    for sh, box in pc.walk(slide.shapes):
        if pc.is_page_furniture(sh, box, sh_):
            continue
        is_title = title_shape is not None and sh.shape_id == title_shape.shape_id
        text = pc.text_of(sh)
        if text.strip():
            fonts += para_fonts(sh.text_frame.paragraphs)
            if not is_title:
                texts.append(text)
                text_area += box[2] * box[3]
                # 只有箭頭、破折號之類的符號，或來源列，不算內容元素
                if pc.WORD_RE.search(text) and not pc.is_source(text):
                    boxes.append(box)
        elif pc.is_table(sh):
            elements += 1
            has_block = True
            texts.append("\n".join(c.text for r in sh.table.rows for c in r.cells))
            text_area += box[2] * box[3]
            fonts += para_fonts(p for _, p in pc.table_paragraphs(sh))
        elif pc.is_chart(sh):
            elements += 1
            has_block = True
        elif sh.shape_type == 13 and min(box[2], box[3]) > 0.08 * pc.EMU_IN:  # 圖片，細長的裝飾線除外
            elements += 1
    n, grid = count_grids(boxes)
    body_text = "\n".join(texts)
    return {
        "title": title,
        "title_len": text_len(title),
        "chars": text_len(body_text),
        "elements": elements + n,
        "has_block": has_block or grid,
        "text_area_ratio": round(min(text_area / area, 1.0), 3),
        "min_font": min(fonts) if fonts else None,
        "all_text": title + "\n" + body_text,
    }


def appendix_flags(prs, slides_m, ghostdeck, appendix_from):
    n = len(slides_m)
    if appendix_from:
        return [i + 1 >= appendix_from for i in range(n)]
    if ghostdeck and os.path.isfile(ghostdeck):
        with open(ghostdeck, encoding="utf-8") as f:
            pages = gd.ordered(gd.parse_ghostdeck(f.read()))
        if len(pages) == n:
            return [gd.is_appendix(p) for p in pages]
    flags, on = [], False
    for m in slides_m:
        if m["title"].startswith("附錄"):
            on = True
        flags.append(on)
    return flags


def page_label(i, title):
    return "第{}頁「{}」".format(i, " ".join(title.split()) or "無標題")


def check_page_refs(prs, pages, flags):
    """成品裡沒換掉的 {ref:代號}，以及指到不存在或類別不符的手寫頁碼。"""
    out = []
    n = len(flags)
    pos = gd.positions(pages) if len(pages) == n else {}
    for i, slide in enumerate(prs.slides, 1):
        for where, text in pc.all_texts(slide):
            for m in gd.REF_RE.finditer(text):
                hint = "應為 P{}".format(pos[m.group(1)]) if m.group(1) in pos else "ghostdeck 沒有這個代號或頁數不符"
                out.append("第{}頁 {}：{} 沒有換成頁碼（{}）".format(i, where, m.group(0), hint))
            if pc.is_source(text):
                continue
            for m in gd.SEE_REF_RE.finditer(text):
                k = int(m.group(2))
                if not 1 <= k <= n:
                    out.append("第{}頁 {}：「{}」指到不存在的頁（共 {} 頁）".format(i, where, m.group(0), n))
                elif m.group(1) == "附錄" and not flags[k - 1]:
                    out.append("第{}頁 {}：「{}」指到的第 {} 頁不是附錄".format(i, where, m.group(0), k))
    return out


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def run_check(path, ghostdeck, appendix_from):
    with open(os.path.join(HERE, "..", "reference", "thresholds.json"), encoding="utf-8") as f:
        th = json.load(f)
    prs = Presentation(path)
    ms = [measure(prs, s) for s in prs.slides]
    if ghostdeck is None:
        cand = os.path.join(os.path.dirname(os.path.abspath(path)), "ghostdeck.md")
        ghostdeck = cand if os.path.isfile(cand) else None
    deck_dir = os.path.dirname(os.path.abspath(ghostdeck or path))
    brief = deck_brief.load(deck_dir)
    pages = gd.parse_ghostdeck(read(ghostdeck)) if ghostdeck else []
    appx = appendix_flags(prs, ms, ghostdeck, appendix_from)
    appx_font = deck_brief.number(brief, "附錄最小字級") or th.get("appendix_min_font_pt", 9)
    rules = wording.load_rules(deck_dir=deck_dir)
    issues, hits = [], []
    rows = []
    for i, (m, is_appx) in enumerate(zip(ms, appx), 1):
        tag = "第{}頁".format(i)
        probs = []
        if m["title_len"] > th["title_max_chars"]:
            probs.append("標題 {} 字".format(m["title_len"]))
        if not is_appx:
            if m["chars"] < th["body_min_chars"]:
                probs.append("字數 {} 偏少（下限 {}）".format(m["chars"], th["body_min_chars"]))
            if m["chars"] > th["body_max_chars"]:
                probs.append("字數 {} 偏多（上限 {}），考慮移到附錄".format(m["chars"], th["body_max_chars"]))
            if m["elements"] < th["body_min_elements"] and not m["has_block"]:
                probs.append("內容元素 {} 個偏少".format(m["elements"]))
            if m["elements"] > th["body_max_elements"]:
                probs.append("內容元素 {} 個偏多".format(m["elements"]))
            if m["text_area_ratio"] < th["body_min_text_area_ratio"]:
                probs.append("內容面積占比 {:.0%} 偏低，版面可能太空".format(m["text_area_ratio"]))
        limit = appx_font if is_appx else th["min_font_pt"]
        if m["min_font"] is not None and m["min_font"] < limit:
            probs.append("最小字級 {:g}pt 低於 {:g}pt".format(m["min_font"], limit))
        if probs:
            issues.append((tag, m["title"], probs))
        hits += wording.check_text(m["all_text"], rules, tag)
        rows.append((i, "附錄" if is_appx else "正文", m))

    out = ["# 簡報檢查結果：{}".format(os.path.basename(path)), ""]
    if not th.get("_calibrated"):
        out.insert(0, "> 門檻尚未校準，僅供參考（校準方式：check_deck.py --calibrate）")
    out.append("| 頁 | 類別 | 標題 | 字數 | 元素 | 面積占比 | 最小字級 |")
    out.append("|---|---|---|---|---|---|---|")
    for i, kind, m in rows:
        out.append("| {} | {} | {} | {} | {} | {:.0%} | {} |".format(
            i, kind, " ".join(m["title"].split()).replace("|", "｜"), m["chars"], m["elements"],
            m["text_area_ratio"], "-" if m["min_font"] is None else "{:g}".format(m["min_font"])))
    out += ["", "## 密度問題（{} 頁）".format(len(issues))]
    for tag, title, probs in issues:
        out.append("- {}：{}".format(page_label(int(tag[1:-1]), title), "；".join(probs)))

    bad = bool(issues)
    values = deck_brief.items(brief, deck_brief.FORBIDDEN)
    if values is None:
        out += ["", "## 禁用字詞", "（brief.md 沒有「簡報不得出現的字詞」段落，略過）"]
    else:
        frules, ferrors = deck_brief.compile_items(values)
        fhits = pc.scan_forbidden(prs, frules)
        out += ["", "## 禁用字詞（{} 處命中，檢查 {} 項）".format(len(fhits), len(frules))]
        out += ["- 設定錯誤：" + e for e in ferrors] + pc.format_forbidden(fhits)
        bad = bad or bool(fhits or ferrors)
    refs = check_page_refs(prs, pages, appx)
    if refs:
        out += ["", "## 頁面引用（{} 處）".format(len(refs))] + ["- " + r for r in refs]
        bad = True
    if pages:
        if len(pages) != len(ms):
            out += ["", "## 頁數", "- 成品 {} 頁，ghostdeck.md {} 頁，頁數不一致，附錄判斷與時間分配可能不準".format(
                len(ms), len(pages))]
        agenda = next((m["all_text"].splitlines()[1:] for m in ms if deck_timing.AGENDA_TITLE.search(m["title"])), None)
        out += [""] + deck_timing.report(*deck_timing.check(
            read(os.path.join(deck_dir, "storyline.md")), brief, pages, th, agenda))
    out += ["", "## " + wording.format_hits(hits)]
    out += ["## 標題串讀（正文）", ""]
    out.append("".join(m["title"].rstrip("。") + "。" for _, kind, m in rows if kind == "正文" and m["title"]))
    return "\n".join(out) + "\n", bad


def pct(values, q):
    values = sorted(values)
    if not values:
        return None
    k = (len(values) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(values) - 1)
    return round(values[lo] + (values[hi] - values[lo]) * (k - lo), 2)


def run_calibrate(paths):
    data = {"chars": [], "elements": [], "text_area_ratio": [], "title_len": [], "min_font": []}
    n = 0
    for p in paths:
        prs = Presentation(p)
        ms = [measure(prs, s) for s in prs.slides]
        flags = appendix_flags(prs, ms, None, None)
        for m, is_appx in zip(ms, flags):
            if is_appx:
                continue
            n += 1
            for k in data:
                if m[k] is not None:
                    data[k].append(m[k])
    out = ["# 校準結果（{} 份簡報、{} 頁正文）".format(len(paths), n), ""]
    out.append("| 指標 | P10 | P50 | P90 |")
    out.append("|---|---|---|---|")
    for k, v in data.items():
        out.append("| {} | {} | {} | {} |".format(k, pct(v, .1), pct(v, .5), pct(v, .9)))
    out += ["", "建議：body_min_* 取 P10、body_max_* 取 P90，min_font_pt 取 min_font 的 P10，"
            "改完把 thresholds.json 的 _calibrated 設為 true。封面、目錄、章節頁會拉低數字，必要時先刪掉再算。"]
    return "\n".join(out) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pptx", nargs="+")
    ap.add_argument("--ghostdeck")
    ap.add_argument("--appendix-from", type=int)
    ap.add_argument("--calibrate", action="store_true")
    ap.add_argument("--out")
    a = ap.parse_args()
    if a.calibrate:
        report, bad = run_calibrate(a.pptx), False
    else:
        report, bad = run_check(a.pptx[0], a.ghostdeck, a.appendix_from)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(report)
    sys.stdout.write(report)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
