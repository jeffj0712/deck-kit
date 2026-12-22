"""讀 brief.md 的設定欄位。只用標準函式庫。

清單欄位（以標題開頭的段落，每列一項）：
* 簡報不得出現的字詞
* 發布版要移除的內部來源字樣
* 用語白名單
每一項是固定字詞，或以 re: 開頭的正規表示式。固定字詞可用「、」或「；」一列寫多個；re: 一列只放一個。
沒有這些段落的舊 brief 照常運作，對應的檢查會略過。
"""

import os
import re

FORBIDDEN = "簡報不得出現的字詞"
INTERNAL = "發布版要移除的內部來源字樣"
WHITELIST = "用語白名單"

# 範本裡的分類標籤，讀取時去掉
ITEM_LABEL_RE = re.compile(r"^(客戶名|系統名|專案代號|單號格式|其他)\s*[：:]\s*")
EMPTY = ("", "無", "待補", "沒有")


def load(deck_dir):
    try:
        with open(os.path.join(deck_dir, "brief.md"), encoding="utf-8") as f:
            return re.sub(r"<!--.*?-->", "", f.read(), flags=re.S)
    except OSError:
        return ""


def section(text, name):
    """回傳段落內的行；沒有這個段落回傳 None。"""
    lines, level = None, 0
    for line in text.splitlines():
        m = re.match(r"^(#{2,6})\s*(.*)$", line)
        if m:
            if lines is not None and len(m.group(1)) <= level:
                break
            if lines is None and name in m.group(2):
                lines, level = [], len(m.group(1))
                continue
        if lines is not None:
            lines.append(line)
    return lines


def items(text, name):
    """回傳字串清單；brief 沒有這個段落回傳 None。"""
    lines = section(text, name)
    if lines is None:
        return None
    out = []
    for line in lines:
        m = re.match(r"^\s*[-*]\s+(.*)$", line)
        if not m:
            continue
        v = ITEM_LABEL_RE.sub("", m.group(1).strip()).strip().strip("`").strip()
        parts = [v] if v.startswith("re:") else re.split(r"[、；;]", v)
        out += [x.strip().strip("`") for x in parts if x.strip().strip("`") not in EMPTY]
    return out


def compile_items(values):
    """回傳 ([(原文, regex)], [錯誤訊息])。寫錯的正規表示式要報出來，不能默默略過。"""
    rules, errors = [], []
    for v in values or []:
        try:
            rx = re.compile(v[3:].strip() if v.startswith("re:") else re.escape(v), re.I)
            if rx.search("") is not None:
                raise re.error("會比對到空字串")
            rules.append((v, rx))
        except re.error as e:
            errors.append("「{}」不是有效的正規表示式：{}".format(v, e))
    return rules, errors


def field(text, label):
    """取「- 標籤：值」的值。標籤可帶括號補充，例如「附錄最小字級（pt）」。"""
    m = re.search(r"^\s*[-*]\s*" + re.escape(label) + r"(?:[（(][^）)]*[）)])?\s*[：:][ \t]*(.*)$", text, re.M)
    return m.group(1).strip() if m else ""


def number(text, label):
    m = re.search(r"\d+(?:\.\d+)?", field(text, label))
    return float(m.group(0)) if m else None


def number_range(text, label):
    n = re.findall(r"\d+(?:\.\d+)?", field(text, label))
    return (float(n[0]), float(n[1])) if len(n) >= 2 else None


def parse_minutes(s):
    """「30 分鐘」「1.5 小時」「1 小時 30 分」「20～30 分鐘」→ (下限, 上限)；看不懂回傳 None。"""
    s = s.strip()
    num = r"(\d+(?:\.\d+)?)"
    if re.search(r"半\s*(個)?\s*小時", s) and not re.search(r"\d", s):
        return 30.0, 30.0
    m = re.search(num + r"\s*[～~\-–至到]\s*" + num + r"\s*分", s)
    if m:
        return float(m.group(1)), float(m.group(2))
    m = re.search(num + r"\s*(?:個)?\s*(?:小時|hr|hour)(?:\s*" + num + r"\s*分)?", s, re.I)
    if m:
        v = float(m.group(1)) * 60 + float(m.group(2) or 0)
        return v, v
    m = re.search(num + r"\s*(?:分|min)", s, re.I) or re.fullmatch(num, s)
    if m:
        return float(m.group(1)), float(m.group(1))
    return None
