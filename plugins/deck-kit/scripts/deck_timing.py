"""時間分配校驗：storyline 的時間分配表、議程頁、實際頁數三者互相比對。

storyline.md 的表格（欄名含「節點」「頁」「分鐘」即可，順序不限）：

    ## 時間分配
    | 段落 | 節點 | 頁數 | 分鐘 |
    |---|---|---|---|
    | 開場 | [0] | 1 | 3 |

節點可寫多個；[1] 包含 [1.1]、[1.2]。只計算正文頁。沒有頁面的段落（例如問答）節點留空、頁數寫 0。
"""

import re

import deck_brief
import ghostdeck

NODE = re.compile(r"\[?(\d+(?:\.\d+)*)\]?")
AGENDA_TITLE = re.compile(r"議程|agenda|時間分配", re.I)


def _num(s):
    m = re.search(r"\d+(?:\.\d+)?", s)
    return float(m.group(0)) if m else None


def fmt(x):
    return "{:g}".format(round(x, 1))


def parse_table(storyline):
    """回傳段落清單；沒有時間分配表回傳 None。"""
    lines = deck_brief.section(storyline, "時間分配")
    if lines is None:
        return None
    rows = [[c.strip() for c in l.strip().strip("|").split("|")] for l in lines if l.strip().startswith("|")]
    if len(rows) < 2:
        return None
    col = {}
    for i, h in enumerate(rows[0]):
        for key, words in (("node", ("節點",)), ("min", ("分鐘", "時間")), ("pages", ("頁",)), ("name", ("段落", "主題"))):
            if key not in col and any(w in h for w in words):
                col[key] = i
                break
    if "min" not in col:
        return None
    out = []
    for r in rows[1:]:
        if all(re.fullmatch(r":?-+:?|", c) for c in r):
            continue

        def get(k):
            return r[col[k]] if k in col and col[k] < len(r) else ""

        name = get("name") or get("node")
        if re.match(r"^(合計|總計|小計)", name):
            continue
        if not name or (not get("min") and not get("pages")):
            continue
        out.append({"name": name, "nodes": [m.group(1) for m in NODE.finditer(get("node"))],
                    "pages": _num(get("pages")), "min": _num(get("min"))})
    # 範本還沒填
    return out if any(s["min"] is not None for s in out) else None


def in_segment(node, seg):
    return any(node == n or node.startswith(n + ".") for n in seg["nodes"])


def page_node(p):
    m = re.search(r"\[(\d+(?:\.\d+)*)\]", p["fields"].get("故事線節點", ""))
    return m.group(1) if m else None


def match_agenda(seg, segs, lines):
    """議程頁中對應這個段落的那一行。同一行含多個段落名稱時取最長的。"""
    for l in lines:
        names = [s["name"] for s in segs if s["name"] in l]
        if names and max(names, key=len) == seg["name"]:
            return l
    return None


def check(storyline, brief, pages, th, agenda=None):
    """回傳 (問題清單, 說明列)。agenda：成品議程頁的文字行；沒給就用 ghostdeck 的議程頁。"""
    segs = parse_table(storyline)
    if segs is None:
        return [], ["storyline.md 沒有填「時間分配」表，略過時間校驗"]
    probs = []
    total = sum(s["min"] or 0 for s in segs)
    for s in segs:
        if s["min"] is None:
            probs.append("段落「{}」沒有填分鐘數".format(s["name"]))
    want = deck_brief.parse_minutes(deck_brief.field(brief, "報告時間"))
    info = ["時間分配表合計 {} 分鐘".format(fmt(total))]
    if want is None:
        info.append("brief 沒有可辨識的「報告時間」，略過總時長比對")
    elif not (want[0] - 0.01 <= total <= want[1] + 0.01):
        span = fmt(want[0]) if want[0] == want[1] else "{}～{}".format(fmt(want[0]), fmt(want[1]))
        probs.append("時間分配合計 {} 分鐘，brief 的報告時間是 {} 分鐘，差 {} 分鐘".format(
            fmt(total), span, fmt(total - want[1] if total > want[1] else want[0] - total)))

    lo, hi = deck_brief.number_range(brief, "每頁分鐘範圍") or (
        th.get("minutes_per_page_min", 2), th.get("minutes_per_page_max", 6))
    body = [p for p in ghostdeck.ordered(pages) if not ghostdeck.is_appendix(p)]
    for s in segs:
        actual = sum(1 for p in body if page_node(p) and in_segment(page_node(p), s))
        if s["nodes"] and s["pages"] is not None and s["pages"] != actual:
            probs.append("段落「{}」表列 {} 頁，ghostdeck 對應節點的正文頁有 {} 頁".format(
                s["name"], fmt(s["pages"]), actual))
        n = actual if s["nodes"] else (s["pages"] or 0)
        if n and s["min"] is not None:
            avg = s["min"] / n
            if not lo <= avg <= hi:
                probs.append("段落「{}」平均每頁 {} 分鐘，超出 {}～{} 分鐘".format(
                    s["name"], fmt(avg), fmt(lo), fmt(hi)))
    if any(s["nodes"] for s in segs):
        orphan = [p for p in body if page_node(p) and not any(in_segment(page_node(p), s) for s in segs)]
        if orphan:
            probs.append("不屬於任何段落的正文頁：" + "、".join("P{}".format(p["page"]) for p in orphan))

    if agenda is None:
        ap = next((p for p in body if AGENDA_TITLE.search(p["fields"].get("標題", ""))), None)
        agenda = ap["points"] if ap else None
    if not agenda:
        info.append("沒有找到議程頁（標題含「議程」），略過議程比對")
        return probs, info
    for s in segs:
        line = match_agenda(s, segs, agenda)
        if line is None:
            if s["nodes"] and s["nodes"] != ["0"]:
                probs.append("議程頁沒有段落「{}」".format(s["name"]))
            continue
        m = re.search(r"(\d+(?:\.\d+)?)\s*(?:分|min)", line, re.I)
        if m and s["min"] is not None and float(m.group(1)) != s["min"]:
            probs.append("段落「{}」議程頁寫 {} 分鐘，時間分配表是 {} 分鐘".format(
                s["name"], fmt(float(m.group(1))), fmt(s["min"])))
        m = re.search(r"(\d+)\s*頁", line)
        if m and s["pages"] is not None and float(m.group(1)) != s["pages"]:
            probs.append("段落「{}」議程頁寫 {} 頁，時間分配表是 {} 頁".format(
                s["name"], m.group(1), fmt(s["pages"])))
    return probs, info


def report(probs, info):
    return ["## 時間分配（{} 處偏離）".format(len(probs)), "（{}）".format("；".join(info))] + ["- " + p for p in probs]
