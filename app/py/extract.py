#!/usr/bin/env python3
"""把 Word、Excel 與舊 pptx 轉成文字，供 AI 閱讀。唯讀，不修改原檔。用法：extract.py <plugin 的 scripts 目錄> <來源> <輸出 md>

docx 與 xlsx 只用標準函式庫讀取，不需要另外安裝套件。"""

import json
import os
import posixpath
import re
import sys
import zipfile
from datetime import datetime, timedelta
from xml.etree import ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
ROWS, COLS = 3000, 60  # 每張工作表最多讀取的列數與欄數
TW, TD = "零一二三四五六七八九", ["", "十", "百", "千"]
STEMS, BRANCHES = "甲乙丙丁戊己庚辛壬癸", "子丑寅卯辰巳午未申酉戌亥"


def cell(t):
    return " ".join(str(t).split()).replace("|", "｜")


def table(rows):
    n = max((len(r) for r in rows), default=0)
    if not n:
        return []
    out = ["| " + " | ".join(r + [""] * (n - len(r))) + " |" for r in rows]
    return [out[0], "|" + "---|" * n] + out[1:]


def chinese(n):
    if n >= 10000:
        return str(n)
    s, zero = "", False
    for i, d in enumerate(int(c) for c in str(n).zfill(4)):
        if d:
            s += ("零" if zero and s else "") + TW[d] + TD[3 - i]
            zero = False
        else:
            zero = True
    return re.sub("^一十", "十", s)


def number(n, fmt):
    """自動編號的顯示文字。"""
    if n < 1:
        return str(n)
    if fmt in ("upperLetter", "lowerLetter"):
        s = chr(65 + (n - 1) % 26) * ((n - 1) // 26 + 1)
        return s if fmt[0] == "u" else s.lower()
    if fmt in ("upperRoman", "lowerRoman"):
        s = ""
        for v, t in ((1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")):
            s += t * (n // v)
            n %= v
        return s if fmt[0] == "u" else s.lower()
    if fmt == "ideographTraditional":
        return STEMS[(n - 1) % 10]
    if fmt == "ideographZodiac":
        return BRANCHES[(n - 1) % 12]
    if re.search("chinese|taiwanese|ideographDigital|japaneseCounting", fmt):
        return chinese(n)
    return "{:02d}".format(n) if fmt == "decimalZero" else str(n)


class Docx:
    def __init__(self, path):
        self.zip = zipfile.ZipFile(path)
        self.names = set(self.zip.namelist())
        self.styles, self.nums, self.count = {}, {}, {}
        self.read_styles()
        self.read_numbering()

    def xml(self, name):
        return ET.fromstring(self.zip.read(name)) if name in self.names else None

    def read_styles(self):
        root = self.xml("word/styles.xml")
        for s in root.iter(W + "style") if root is not None else []:
            name, base, ppr = s.find(W + "name"), s.find(W + "basedOn"), s.find(W + "pPr")
            self.styles[s.get(W + "styleId")] = (name.get(W + "val", "") if name is not None else "", base.get(W + "val") if base is not None else None, ppr)

    def read_numbering(self):
        root = self.xml("word/numbering.xml")
        if root is None:
            return
        kinds = {}
        for a in root.iter(W + "abstractNum"):
            kinds[a.get(W + "abstractNumId")] = {int(x.get(W + "ilvl")): self.level(x) for x in a.findall(W + "lvl")}
        for n in root.findall(W + "num"):
            ref = n.find(W + "abstractNumId").get(W + "val")
            levels = dict(kinds.get(ref, {}))
            for o in n.findall(W + "lvlOverride"):
                i, start, lvl = int(o.get(W + "ilvl")), o.find(W + "startOverride"), o.find(W + "lvl")
                if lvl is not None:
                    levels[i] = self.level(lvl)
                if start is not None and i in levels:
                    levels[i] = (int(start.get(W + "val")),) + levels[i][1:]
                    ref = "num" + n.get(W + "numId")  # 重新起算的清單，另外計數
            self.nums[n.get(W + "numId")] = (ref, levels)

    @staticmethod
    def level(x):
        def v(tag, d):
            e = x.find(W + tag)
            return e.get(W + "val", d) if e is not None else d
        return int(v("start", "1")), v("numFmt", "decimal"), v("lvlText", "")

    def chain(self, sid):
        seen = set()
        while sid in self.styles and sid not in seen:
            seen.add(sid)
            yield self.styles[sid]
            sid = self.styles[sid][1]

    def label(self, ppr, sid):
        """自動編號。回傳 (編號文字, 階層)；沒有編號時文字為 None。"""
        num = lvl = None
        for p in [ppr] + [s[2] for s in self.chain(sid)]:
            n = p.find(W + "numPr") if p is not None else None
            if n is None:
                continue
            a, b = n.find(W + "numId"), n.find(W + "ilvl")
            lvl = b.get(W + "val") if lvl is None and b is not None else lvl
            num = a.get(W + "val") if num is None and a is not None else num
            if num is not None:
                break
        if num not in self.nums:
            return None, 0
        ref, levels = self.nums[num]
        i = int(lvl or 0)
        if i not in levels:
            return None, i
        start, fmt, text = levels[i]
        c = self.count.setdefault(ref, {})
        c[i] = c.get(i, start - 1) + 1
        for k in [k for k in c if k > i]:
            del c[k]
        if fmt == "bullet":
            return "-", i
        if fmt == "none":
            return None, i
        legal = lambda k: "decimal" if k < i and fmt == "decimal" else levels[k][1]
        return re.sub(r"%(\d)", lambda m: number(c.get(int(m.group(1)) - 1, levels.get(int(m.group(1)) - 1, (1,))[0]), legal(int(m.group(1)) - 1)) if int(m.group(1)) - 1 in levels else "", text).strip(), i

    def text(self, p):
        """段落文字。保留換行，略過已刪除的修訂與重複的相容內容。"""
        out = []

        def walk(e):
            for x in e:
                t = x.tag
                if t in (W + "del", W + "moveFrom", W + "pPr", W + "rPr", W + "txbxContent") or t.endswith("}Fallback"):
                    continue
                if t == W + "t":
                    out.append(x.text or "")
                elif t == W + "tab":
                    out.append(" ")
                elif t in (W + "br", W + "cr"):
                    out.append("\n")
                elif t == W + "noBreakHyphen":
                    out.append("-")
                elif t in (W + "footnoteReference", W + "endnoteReference"):
                    out.append("[註{}{}]".format("尾" if "endnote" in t else "", x.get(W + "id")))
                elif t == W + "drawing" or t == W + "pict":
                    d = next((y.get("descr") for y in x.iter() if y.tag.endswith("}docPr") and y.get("descr")), "")
                    if not any(y.tag == W + "txbxContent" for y in x.iter()):
                        out.append("[圖片{}]".format("：" + d if d else ""))
                    walk(x)
                else:
                    walk(x)
        walk(p)
        return "".join(out).strip()

    def boxes(self, p):
        """段落裡的文字方塊。"""
        def walk(e):
            for x in e:
                if x.tag.endswith("}Fallback"):
                    continue
                if x.tag == W + "txbxContent":
                    yield x
                else:
                    yield from walk(x)
        return walk(p)

    def para(self, p):
        ppr = p.find(W + "pPr")
        st = ppr.find(W + "pStyle") if ppr is not None else None
        sid = st.get(W + "val") if st is not None else None
        label, depth = self.label(ppr, sid)
        text, level = self.text(p), 0
        for name, _, sp in self.chain(sid):
            m = re.match(r"heading (\d)$", name, re.I)
            o = sp.find(W + "outlineLvl") if sp is not None else None
            level = int(m.group(1)) if m else 1 if name.lower() == "title" else int(o.get(W + "val")) + 1 if o is not None and int(o.get(W + "val")) < 9 else 0
            if level:
                break
        out = []
        if text:
            if level:
                out.append("#" * min(level, 6) + " " + " ".join(x for x in (label if label != "-" else None, " ".join(text.split())) if x))
            elif label:
                out.append("  " * depth + ("- " if label == "-" else "- {} ".format(label)) + text.replace("\n", "\n" + "  " * depth + "  "))
            else:
                out.append(text)
        for b in self.boxes(p):
            out += ["> " + x for x in "\n".join(self.blocks(b)).split("\n") if x.strip()]
        return out

    def table(self, t):
        rows = []
        for r in self.children(t, W + "tr"):
            row = []
            for c in self.children(r, W + "tc"):
                pr = c.find(W + "tcPr")
                span = pr.find(W + "gridSpan") if pr is not None else None
                merge = pr.find(W + "vMerge") if pr is not None else None
                v = "〃" if merge is not None and merge.get(W + "val", "continue") == "continue" else cell("；".join(x.strip().lstrip("|") for x in self.blocks(c) if x.strip() and not re.match(r"^\|(---\|)+$", x)))
                row += [v] + [""] * (int(span.get(W + "val")) - 1 if span is not None else 0)
            rows.append(row)
        return table(rows)

    def children(self, e, tag):
        for x in e:
            if x.tag == tag:
                yield x
            elif x.tag in (W + "sdt", W + "sdtContent", W + "ins", W + "moveTo", W + "customXml", W + "smartTag"):
                yield from self.children(x, tag)

    def blocks(self, e):
        out = []
        for x in e:
            if x.tag == W + "p":
                out += self.para(x)
            elif x.tag == W + "tbl":
                out += [""] + self.table(x) + [""]
            elif x.tag in (W + "sdt", W + "sdtContent", W + "ins", W + "moveTo", W + "customXml"):
                out += self.blocks(x)
        return out

    def notes(self, name, tag, title):
        root = self.xml("word/" + name)
        out = []
        for n in root.findall(W + tag) if root is not None else []:
            if n.get(W + "type") in ("separator", "continuationSeparator", "continuationNotice"):
                continue
            t = " ".join(" ".join(self.blocks(n)).split())
            who = n.get(W + "author")
            if t:
                out.append("- [{}] {}{}".format(n.get(W + "id"), who + "：" if who else "", t))
        return ["", "## " + title, ""] + out if out else []

    def markdown(self):
        root = self.xml("word/document.xml")
        if root is None:
            raise ValueError("不是有效的 Word 檔")
        out = self.blocks(root.find(W + "body"))
        changed = any(True for _ in root.iter(W + "del")) or any(True for _ in root.iter(W + "ins"))
        if changed:
            out.insert(0, "（這份文件有追蹤修訂。以下是接受所有修訂後的內容。）\n")
        out += self.notes("footnotes.xml", "footnote", "註腳") + self.notes("endnotes.xml", "endnote", "章節附註") + self.notes("comments.xml", "comment", "文件裡的註解")
        # 標題與段落之間空一行，同一份清單或表格維持相連
        text, last = "", ""
        for a in out:
            kind = (re.match(r"\s*(- |\||>)", a) or [""])[0].strip()
            text += ("\n" if kind and kind == last else "\n\n") + a
            last = kind
        return re.sub(r"\n{3,}", "\n\n", text).strip()


def xlsx(path):
    z = zipfile.ZipFile(path)
    names = set(z.namelist())
    book = ET.fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    shared = []
    if "xl/sharedStrings.xml" in names:
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall(S + "si"):
            shared.append("".join(t.text or "" for r in [si] + si.findall(S + "r") for t in r.findall(S + "t")))
    formats = {}
    if "xl/styles.xml" in names:
        st = ET.fromstring(z.read("xl/styles.xml"))
        custom = {f.get("numFmtId"): f.get("formatCode", "") for f in st.iter(S + "numFmt")}
        xfs = st.find(S + "cellXfs")
        for i, x in enumerate(xfs if xfs is not None else []):
            n = x.get("numFmtId", "0")
            formats[str(i)] = (n, custom.get(n, ""))
    pr = book.find(S + "workbookPr")
    epoch = datetime(1904, 1, 1) if pr is not None and pr.get("date1904") in ("1", "true") else datetime(1899, 12, 30)

    def show(v, style):
        """依格式還原日期與百分比；其他數字去掉浮點誤差。"""
        try:
            f = float(v)
        except ValueError:
            return v
        n, code = formats.get(style, ("0", ""))
        code = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', "", code)
        if n in ("14", "15", "16", "17", "22") or (27 <= int(n) <= 36) or (50 <= int(n) <= 58) or re.search(r"[yd]", code, re.I):
            d = epoch + timedelta(days=f)
            return d.strftime("%Y-%m-%d" if f == int(f) else "%Y-%m-%d %H:%M")
        if n in ("18", "19", "20", "21") or re.search(r"h", code, re.I):
            return (epoch + timedelta(days=f)).strftime("%H:%M")
        if n in ("9", "10") or "%" in code:
            return "{:.10g}%".format(f * 100)
        return "{:.12g}".format(f)

    out = []
    for sh in book.find(S + "sheets"):
        target = rels.get(sh.get(R + "id"), "")
        name = target.lstrip("/") if target.startswith("/") else posixpath.normpath("xl/" + target)
        if name not in names or "worksheets" not in name:
            continue
        hidden = "（隱藏）" if sh.get("state") in ("hidden", "veryHidden") else ""
        out += ["", "## 工作表：{}{}".format(sh.get("name"), hidden), ""]
        root, rows, cut, first = ET.fromstring(z.read(name)), [], False, None
        for r in root.iter(S + "row"):
            row = {}
            for c in r.findall(S + "c"):
                m = re.match(r"[A-Z]+", c.get("r", ""))
                col = 0
                for ch in m.group(0) if m else "":
                    col = col * 26 + ord(ch) - 64
                col = col or len(row) + 1
                v, t = c.find(S + "v"), c.get("t")
                s = "".join(x.text or "" for x in c.iter(S + "t")) if t == "inlineStr" else (v.text or "") if v is not None else ""
                if t == "s" and s:
                    s = shared[int(s)]
                elif t == "b":
                    s = "TRUE" if s == "1" else "FALSE"
                elif t in (None, "n") and s:
                    s = show(s, c.get("s", "0"))
                elif not s and c.find(S + "f") is not None:
                    s = "（公式沒有存下計算結果）"
                if s.strip() and col <= COLS:
                    row[col] = cell(s)
                cut = cut or (bool(s.strip()) and col > COLS)
            if row:
                if len(rows) >= ROWS:
                    cut = True
                    break
                rows.append((r.get("r", str(len(rows) + 1)), row))
        if not rows:
            out.append("（沒有內容）")
            continue
        used = sorted({c for _, r in rows for c in r})
        letters = []
        for c in used:
            s = ""
            while c:
                c, k = divmod(c - 1, 26)
                s = chr(65 + k) + s
            letters.append(s)
        out += table([["列"] + letters] + [[n] + [r.get(c, "") for c in used] for n, r in rows])
        merged = [m.get("ref") for m in root.iter(S + "mergeCell")]
        if merged:
            out += ["", "合併儲存格：" + "、".join(merged[:60])]
        if cut:
            out += ["", "（內容太多，只讀取前 {} 列、{} 欄。）".format(ROWS, COLS)]
    return "\n".join(out).strip()


def pptx(path):
    import export_deck
    import pptx_common as pc
    import pptx_notes
    from pptx import Presentation

    out = []
    for i, s in enumerate(Presentation(path).slides, 1):
        lines = [export_deck.slide_md(i, s).rstrip(), "", "版面配置：" + s.slide_layout.name]
        for sh, _ in pc.walk(s.shapes):
            if not pc.is_chart(sh):
                continue
            try:
                for plot in sh.chart.plots:
                    cats = [str(c) for c in plot.categories]
                    lines += ["", "圖表數值（{}）：".format(cell(sh.name)), ""] + table([["分類"] + [cell(x.name) for x in plot.series]] + [[cell(c)] + ["" if k >= len(x.values) or x.values[k] is None else "{:.12g}".format(x.values[k]) for x in plot.series] for k, c in enumerate(cats)])
            except Exception:  # 散佈圖等沒有分類的圖表
                vals = re.findall(r"<c:v>([^<]*)</c:v>", sh.chart.part.blob.decode("utf-8", "replace"))
                lines += ["", "圖表數值（{}）：".format(cell(sh.name)) + "、".join(vals[:300])]
        notes = pptx_notes.comments(s)
        if notes:
            lines += ["", "PowerPoint 註解："] + ["> {}{}".format(c["author"] + "：" if c["author"] else "", c["text"]) for c in notes]
        out.append("\n".join(lines))
    return "\n\n".join(out)


def main():
    sys.path[:0] = [sys.argv[1], os.path.dirname(os.path.abspath(__file__))]
    src, to = sys.argv[2:4]
    ext = os.path.splitext(src)[1].lower()
    try:
        text = Docx(src).markdown() if ext == ".docx" else xlsx(src) if ext in (".xlsx", ".xlsm") else pptx(src)
    except (zipfile.BadZipFile, KeyError, ET.ParseError, ValueError) as e:
        print("BadZipFile：檔案已損壞、有密碼保護，或不是這個格式（{}）".format(e), file=sys.stderr)
        sys.exit(1)
    os.makedirs(os.path.dirname(to), exist_ok=True)
    with open(to, "w", encoding="utf-8") as f:
        f.write("# {}\n\n> 由應用從原檔轉成的文字，不含版面與圖片內容。原檔：{}\n\n{}\n".format(os.path.basename(src), os.path.basename(src), text.strip() or "（沒有讀到文字）"))
    sys.stdout.buffer.write(json.dumps({"chars": len(text)}).encode("utf-8"))


if __name__ == "__main__":
    main()
