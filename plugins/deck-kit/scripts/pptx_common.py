"""讀取 pptx 的共用函式：走訪圖形、判斷頁碼與來源列、收集所有文字。需要 python-pptx。"""

import re
import sys

try:
    from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER
    from pptx.oxml.ns import qn
except ImportError:  # pragma: no cover
    sys.stderr.write("需要 python-pptx：pip install python-pptx\n")
    sys.exit(2)

EMU_IN = 914400
SOURCE_RE = re.compile(r"^\s*(?:資料來源|來源|出處|Source)\s*[：:]", re.I)
PAGE_NUM_RE = re.compile(r"^\s*(?:第\s*)?(?:P\.?\s*)?[0-9]{1,3}(?:\s*[/／]\s*[0-9]{1,3})?(?:\s*頁)?\s*$", re.I)
WORD_RE = re.compile(r"[0-9A-Za-z\u3400-\u9fff\uf900-\ufaff]")


def walk(shapes, tf=(1.0, 1.0, 0.0, 0.0)):
    """走訪所有圖形（展開群組），回傳 (shape, (x, y, w, h))，座標換算成投影片座標。"""
    sx, sy, ox, oy = tf
    for sh in shapes:
        x, y, w, h = (v or 0 for v in (sh.left, sh.top, sh.width, sh.height))
        box = (x * sx + ox, y * sy + oy, w * sx, h * sy)
        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            child = (sx, sy, ox, oy)
            xf = sh._element.grpSpPr.find(qn("a:xfrm"))
            if xf is not None:
                co, ce = xf.find(qn("a:chOff")), xf.find(qn("a:chExt"))
                if co is not None and ce is not None:
                    gx = box[2] / (int(ce.get("cx")) or 1)
                    gy = box[3] / (int(ce.get("cy")) or 1)
                    child = (gx, gy, box[0] - int(co.get("x")) * gx, box[1] - int(co.get("y")) * gy)
            yield from walk(sh.shapes, child)
        else:
            yield sh, box


def text_of(sh):
    return sh.text_frame.text if getattr(sh, "has_text_frame", False) else ""


def is_table(sh):
    return bool(getattr(sh, "has_table", False) and sh.has_table)


def is_chart(sh):
    return bool(getattr(sh, "has_chart", False) and sh.has_chart)


def is_page_furniture(sh, box, slide_h):
    """頁碼、日期、頁尾：不是內容。"""
    if sh.is_placeholder and sh.placeholder_format.type in (
        PP_PLACEHOLDER.SLIDE_NUMBER, PP_PLACEHOLDER.DATE, PP_PLACEHOLDER.FOOTER):
        return True
    if not getattr(sh, "has_text_frame", False):
        return False
    if any((f.get("type") or "").startswith("slidenum") for f in sh._element.iter(qn("a:fld"))):
        return True
    # 手打的頁碼：只有數字，而且在頁面最下方；避免把 KPI 大數字當成頁碼
    return bool(PAGE_NUM_RE.match(text_of(sh)) and slide_h and box[1] > slide_h * 0.88)


def is_source(text):
    return bool(SOURCE_RE.match(text))


def hidden(slide):
    return slide._element.get("show") in ("0", "false")


def table_paragraphs(sh):
    for r, row in enumerate(sh.table.rows, 1):
        for c, cell in enumerate(row.cells, 1):
            if cell.is_spanned:
                continue
            for p in cell.text_frame.paragraphs:
                yield "表格第 {} 列第 {} 欄".format(r, c), p


def slide_paragraphs(slide):
    """投影片上可編輯的段落：(位置, shape, paragraph)。"""
    for sh, _ in walk(slide.shapes):
        if is_table(sh):
            for where, p in table_paragraphs(sh):
                yield where, sh, p
        elif getattr(sh, "has_text_frame", False):
            for p in sh.text_frame.paragraphs:
                yield "投影片文字", sh, p


def notes_paragraphs(slide):
    if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
        yield from slide.notes_slide.notes_text_frame.paragraphs


def all_texts(slide):
    """這頁所有會隨檔案外流的文字：(位置, 文字)。含講者備註、圖表、SmartArt、替代文字。"""
    for where, _, p in slide_paragraphs(slide):
        if p.text.strip():
            yield where, p.text
    for p in notes_paragraphs(slide):
        if p.text.strip():
            yield "講者備註", p.text
    for sh, _ in walk(slide.shapes):
        d = sh._element.xpath(".//p:cNvPr/@descr")
        if d and d[0].strip():
            yield "替代文字", d[0]
    for rel in slide.part.rels.values():
        if rel.is_external:
            continue
        name = str(rel.target_part.partname)
        if "/charts/" in name or "/diagrams/data" in name:
            blob = rel.target_part.blob.decode("utf-8", "replace")
            for t in dict.fromkeys(re.findall(r"<(?:a:t|c:v)>([^<]*[^<\d.\s][^<]*)</", blob)):
                yield "圖表", t


def property_texts(prs):
    cp = prs.core_properties
    for label, v in (("標題", cp.title), ("主旨", cp.subject), ("作者", cp.author), ("關鍵字", cp.keywords),
                     ("註解", cp.comments), ("類別", cp.category), ("上次修改者", cp.last_modified_by)):
        if v:
            yield "檔案屬性「{}」".format(label), v


def sentence_at(text, start, end, limit=120):
    a = max(text.rfind(c, 0, start) for c in "。！？；\n\v") + 1
    b = min([i for i in (text.find(c, end) for c in "。！？；\n\v") if i >= 0] or [len(text)])
    return " ".join(text[a:b + 1].split())[:limit]


def scan_forbidden(prs, rules):
    """回傳 [(頁碼或 0, 位置, 命中字詞, 原句)]。0 代表檔案屬性。"""
    out = []

    def scan(page, pairs):
        for where, text in pairs:
            for _, rx in rules:
                for m in rx.finditer(text):
                    out.append((page, where, m.group(0), sentence_at(text, m.start(), m.end())))

    for i, s in enumerate(prs.slides, 1):
        scan(i, all_texts(s))
    scan(0, property_texts(prs))
    return out


def format_forbidden(hits):
    return ["- {} {}：「{}」 ← {}".format("第{}頁".format(p) if p else "全檔", w, h, s) for p, w, h, s in hits]
