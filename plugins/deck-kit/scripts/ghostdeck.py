"""ghostdeck.md 的解析與頁面引用。只用標準函式庫，供關卡與各檢查腳本共用。

舊格式（沒有代號、備註、圖表子欄位，或仍有「版型」欄）都能讀。
"""

import re

# 必填欄位
FIELDS = ["故事線節點", "標題", "支撐點", "圖表", "資料來源", "附錄頁"]
# 選用欄位。「版型」自 0.2.0 起不再使用，仍可讀取舊檔。
OPTIONAL_FIELDS = ["版型", "代號", "備註", "講者備註"]
OTHER = "其他內容"

PAGE_RE = re.compile(r"^##\s*P\s*(\d+)\b\s*(.*)$")
LABEL_RE = re.compile(r"^(\s*)[-*]\s*([^：:]+)[：:]\s*(.*)$")
POINT_RE = re.compile(r"^\s+(?:\d+[.、)]|[-*])\s*(.*)$")
CHART_SUB = [
    ("圖檔", re.compile(r"^圖檔(路徑)?$")),
    ("AI 生成", re.compile(r"^(是否)?\s*AI\s*(生成|產生)$", re.I)),
    ("可對外", re.compile(r"^(是否)?(已確認)?可對外$")),
]
# 「待補件」「待補正」等是業務用語，不是製作標記
TODO_RE = re.compile(r"待補(?![件正繳證登])")
REF_RE = re.compile(r"\{ref[:：]\s*([^{}\s]+)\s*\}")
BARE_REF_RE = re.compile(r"(?<![A-Za-z0-9_\-/.])P\.?\s?(\d{1,3})(?![A-Za-z0-9%％]|\.\d)")
# 明寫「見 P3」「附錄 P34」的引用
SEE_REF_RE = re.compile(r"(見|附錄)\s*第?\s*P\.?\s?(\d{1,3})(?![A-Za-z0-9%％]|\.\d)")


def todo_count(text):
    return len(TODO_RE.findall(text))


def parse(text):
    """回傳 (pages, outside)。outside 是頁面區塊以外的非空白行。

    每頁：page、fields、points、chart（圖表子欄位）、raw（各欄位的完整內容，供比對差異）。
    raw 會收進頁面內每一行非空白文字，差異比對才不會漏掉任何改動。
    """
    pages, outside = [], []
    cur = field = None
    for line in text.splitlines():
        line = line.rstrip()
        if not line.strip():
            continue
        m = PAGE_RE.match(line)
        if m:
            cur = {"page": int(m.group(1)), "fields": {}, "points": [], "chart": {}, "raw": {}}
            pages.append(cur)
            field = None
            if m.group(2):
                cur["raw"].setdefault(OTHER, []).append(m.group(2).strip())
            continue
        if cur is None or re.match(r"^#{1,2}\s", line):
            cur = None
            outside.append(line.strip())
            continue
        m = LABEL_RE.match(line)
        if m:
            indent, label, value = m.group(1), m.group(2).strip(), m.group(3).strip()
            if label in FIELDS or label == "版型" or (not indent and label in OPTIONAL_FIELDS):
                field = label
                cur["fields"][field] = value
                cur["raw"].setdefault(field, []).append(value)
                continue
            if field == "圖表" and indent:
                for name, rx in CHART_SUB:
                    if rx.match(label):
                        cur["chart"][name] = value
        if not line[0].isspace():
            field = OTHER
        cur["raw"].setdefault(field or OTHER, []).append(line.strip())
        if field == "支撐點":
            m = POINT_RE.match(line)
            if m:
                cur["points"].append(m.group(1).strip())
    return pages, outside


def parse_ghostdeck(text):
    return parse(text)[0]


def ordered(pages):
    return sorted(pages, key=lambda p: p["page"])


def positions(pages):
    """代號 → 實際頁碼（投影片的第幾頁）。"""
    out = {}
    for i, p in enumerate(ordered(pages), 1):
        code = p["fields"].get("代號", "").strip("` ")
        if code:
            out.setdefault(code, i)
    return out


def resolve_refs(text, pos):
    """把 {ref:代號} 換成 P頁碼；找不到的代號保留原樣。"""
    return REF_RE.sub(lambda m: "P{}".format(pos[m.group(1)]) if m.group(1) in pos else m.group(0), text)


def is_appendix(page):
    return page["fields"].get("附錄頁") == "是"


def chart_images(page):
    v = page["chart"].get("圖檔", "").strip("` ")
    if v in ("", "無", "待補"):
        return []
    return [x.strip("` ") for x in re.split(r"[、；;,，]", v) if x.strip("` ")]
