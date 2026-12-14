#!/usr/bin/env python3
"""pptx 密度與用語檢查。需要 python-pptx（pip install python-pptx）。

用法：
    python3 check_deck.py 簡報.pptx [--ghostdeck ghostdeck.md] [--appendix-from 頁碼] [--out 報告.md]
    python3 check_deck.py --calibrate 滿意的簡報1.pptx 滿意的簡報2.pptx ...

一般模式：逐頁計算字數、內容元素數、文字框面積占比、最小字級，與
reference/thresholds.json 的門檻比較。密度只檢查正文頁；用語檢查套用全部頁面。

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
import wording  # noqa: E402

try:
    from pptx import Presentation
    from pptx.util import Pt
except ImportError:  # pragma: no cover
    sys.stderr.write("需要 python-pptx：pip install python-pptx\n")
    sys.exit(2)

CJK = re.compile(r"[㐀-鿿豈-﫿]")
LATIN_WORD = re.compile(r"[A-Za-z0-9][A-Za-z0-9.,%\-]*")


def text_len(s):
    """中文字一字算一，英數一個詞算一。"""
    return len(CJK.findall(s)) + len(LATIN_WORD.findall(s))


def iter_shapes(shapes):
    for sh in shapes:
        if sh.shape_type == 6 and hasattr(sh, "shapes"):  # group
            yield from iter_shapes(sh.shapes)
        else:
            yield sh


def slide_title(slide):
    try:
        if slide.shapes.title is not None and slide.shapes.title.has_text_frame:
            t = slide.shapes.title.text_frame.text.strip()
            if t:
                return t
    except (KeyError, AttributeError):
        pass
    best = None
    for sh in iter_shapes(slide.shapes):
        if getattr(sh, "has_text_frame", False) and sh.text_frame.text.strip():
            top = sh.top or 0
            if best is None or top < best[0]:
                best = (top, sh.text_frame.text.strip().splitlines()[0])
    return best[1] if best else ""


def measure(prs, slide):
    sw, sh_ = prs.slide_width, prs.slide_height
    area = float(sw * sh_) if sw and sh_ else 1.0
    title = slide_title(slide)
    texts, elements, text_area, fonts = [], 0, 0, []
    title_shape = None
    try:
        title_shape = slide.shapes.title
    except (KeyError, AttributeError):
        pass
    for sh in iter_shapes(slide.shapes):
        is_title = title_shape is not None and sh.shape_id == title_shape.shape_id
        has_tf = getattr(sh, "has_text_frame", False) and sh.text_frame.text.strip()
        if has_tf:
            if not is_title:
                texts.append(sh.text_frame.text)
                elements += 1
                if sh.width and sh.height:
                    text_area += sh.width * sh.height
            for para in sh.text_frame.paragraphs:
                for run in para.runs:
                    if run.font.size is not None and run.text.strip():
                        fonts.append(run.font.size.pt)
        elif getattr(sh, "has_table", False) and sh.has_table:
            elements += 1
            cells = [c.text for r in sh.table.rows for c in r.cells]
            texts.append("\n".join(cells))
            if sh.width and sh.height:
                text_area += sh.width * sh.height
            for r in sh.table.rows:
                for c in r.cells:
                    for para in c.text_frame.paragraphs:
                        for run in para.runs:
                            if run.font.size is not None and run.text.strip():
                                fonts.append(run.font.size.pt)
        elif getattr(sh, "has_chart", False) and sh.has_chart:
            elements += 1
        elif sh.shape_type == 13:  # picture
            elements += 1
    body_text = "\n".join(texts)
    return {
        "title": title,
        "title_len": text_len(title),
        "chars": text_len(body_text),
        "elements": elements,
        "text_area_ratio": round(min(text_area / area, 1.0), 3),
        "min_font": min(fonts) if fonts else None,
        "all_text": title + "\n" + body_text,
    }


def appendix_flags(prs, slides_m, ghostdeck, appendix_from):
    n = len(slides_m)
    if appendix_from:
        return [i + 1 >= appendix_from for i in range(n)]
    if ghostdeck and os.path.isfile(ghostdeck):
        import check_ghostdeck

        with open(ghostdeck, encoding="utf-8") as f:
            pages = check_ghostdeck.parse_ghostdeck(f.read())
        if len(pages) == n:
            pages = sorted(pages, key=lambda p: p["page"])
            return [p["fields"].get("附錄頁") == "是" for p in pages]
    flags, on = [], False
    for m in slides_m:
        if m["title"].startswith("附錄"):
            on = True
        flags.append(on)
    return flags


def run_check(path, ghostdeck, appendix_from):
    with open(os.path.join(HERE, "..", "reference", "thresholds.json"), encoding="utf-8") as f:
        th = json.load(f)
    prs = Presentation(path)
    ms = [measure(prs, s) for s in prs.slides]
    if ghostdeck is None:
        cand = os.path.join(os.path.dirname(os.path.abspath(path)), "ghostdeck.md")
        ghostdeck = cand if os.path.isfile(cand) else None
    appx = appendix_flags(prs, ms, ghostdeck, appendix_from)
    rules = wording.load_rules()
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
            if m["elements"] < th["body_min_elements"]:
                probs.append("內容元素 {} 個偏少".format(m["elements"]))
            if m["elements"] > th["body_max_elements"]:
                probs.append("內容元素 {} 個偏多".format(m["elements"]))
            if m["text_area_ratio"] < th["body_min_text_area_ratio"]:
                probs.append("內容面積占比 {:.0%} 偏低，版面可能太空".format(m["text_area_ratio"]))
        if m["min_font"] is not None and m["min_font"] < th["min_font_pt"]:
            probs.append("最小字級 {:.0f}pt 低於 {}pt".format(m["min_font"], th["min_font_pt"]))
        if probs:
            issues.append((tag, m["title"], probs))
        hits += wording.check_text(m["all_text"], rules, tag)
        rows.append((i, "附錄" if is_appx else "正文", m))

    out = ["# 簡報檢查結果：{}".format(os.path.basename(path)), ""]
    if not th.get("_calibrated"):
        out.append("> 門檻尚未校準，數字僅供參考。請用 --calibrate 以滿意的簡報算出門檻。")
        out.append("")
    out.append("| 頁 | 類別 | 標題 | 字數 | 元素 | 面積占比 | 最小字級 |")
    out.append("|---|---|---|---|---|---|---|")
    for i, kind, m in rows:
        out.append("| {} | {} | {} | {} | {} | {:.0%} | {} |".format(
            i, kind, m["title"][:30].replace("|", "｜"), m["chars"], m["elements"],
            m["text_area_ratio"], "-" if m["min_font"] is None else "{:.0f}".format(m["min_font"])))
    out += ["", "## 密度問題（{} 頁）".format(len(issues))]
    for tag, title, probs in issues:
        out.append("- {}「{}」：{}".format(tag, title[:30], "；".join(probs)))
    out += ["", "## " + wording.format_hits(hits)]
    out += ["## 標題串讀（正文）", ""]
    out.append("".join(m["title"].rstrip("。") + "。" for _, kind, m in rows if kind == "正文" and m["title"]))
    return "\n".join(out) + "\n", bool(issues)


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
