#!/usr/bin/env python3
"""ghost deck 格式與結構檢查（確定性檢查，不做判斷）。

用法：
    python3 check_ghostdeck.py 簡報資料夾/ghostdeck.md [--storyline 簡報資料夾/storyline.md]

檢查項目：
* 每頁必填欄位齊全；「附錄頁」只能填「是」或「否」
* 正文頁：標題長度、標題不是名詞片語、支撐點 2～5 個、資料來源不空白
* 每頁對應到故事線的節點；每條主線至少有一頁正文
* 「待補」數量
* 用語標記（大陸用語、翻譯腔、口語、空話）
最後輸出「標題串讀」，供判斷型檢查使用。

有錯誤時結束碼為 1，只有提醒時為 0。
"""

import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import wording  # noqa: E402

FIELDS = ["故事線節點", "標題", "支撐點", "圖表", "版型", "資料來源", "附錄頁"]
LABEL_ENDINGS = (
    "分析", "現況", "概況", "說明", "簡介", "總結", "背景", "介紹", "規劃", "架構",
    "議題", "摘要", "目的", "大綱", "目錄", "建議", "方案", "結論", "流程", "比較",
)
NODE_RE = re.compile(r"\[(\d+(?:\.\d+)*)\]")


def load_thresholds():
    with open(os.path.join(HERE, "..", "reference", "thresholds.json"), encoding="utf-8") as f:
        return json.load(f)


def parse_ghostdeck(text):
    pages = []
    cur = None
    field = None
    for raw in text.splitlines():
        line = raw.rstrip()
        m = re.match(r"^##\s*P\s*(\d+)\b", line)
        if m:
            cur = {"page": int(m.group(1)), "fields": {}, "points": []}
            pages.append(cur)
            field = None
            continue
        if cur is None:
            continue
        m = re.match(r"^\s*[-*]\s*([^：:]+)[：:]\s*(.*)$", line)
        if m and m.group(1).strip() in FIELDS:
            field = m.group(1).strip()
            cur["fields"][field] = m.group(2).strip()
            continue
        if field == "支撐點":
            m = re.match(r"^\s+(?:\d+[.、)]|[-*])\s*(.*)$", line)
            if m:
                cur["points"].append(m.group(1).strip())
    return pages


def parse_storyline(text):
    nodes = set()
    for m in NODE_RE.finditer(text):
        nodes.add(m.group(1))
    return nodes


def check(pages, nodes, th, rules):
    errors, warns, hits = [], [], []
    if not pages:
        errors.append("找不到任何頁面。每頁要用「## P頁碼」開頭。")
        return errors, warns, hits
    seen = set()
    for p in pages:
        tag = "P{}".format(p["page"])
        if p["page"] in seen:
            errors.append("{}：頁碼重複".format(tag))
        seen.add(p["page"])
        f = p["fields"]
        for k in FIELDS:
            if k not in f:
                errors.append("{}：缺少欄位「{}」".format(tag, k))
        appx = f.get("附錄頁", "")
        if appx not in ("是", "否"):
            errors.append("{}：「附錄頁」要填「是」或「否」，目前是「{}」".format(tag, appx))
        is_body = appx != "是"
        title = f.get("標題", "")
        if not title:
            errors.append("{}：標題空白".format(tag))
        elif "待補" not in title:
            if len(title) > th["title_max_chars"]:
                warns.append("{}：標題 {} 字，超過 {} 字".format(tag, len(title), th["title_max_chars"]))
            if is_body:
                if len(title) < th["title_min_chars"]:
                    warns.append("{}：標題只有 {} 字，可能是名詞片語而不是主張".format(tag, len(title)))
                if title.rstrip("。").endswith(LABEL_ENDINGS):
                    warns.append("{}：標題「{}」像章節名稱，請改成有判斷的完整句子".format(tag, title))
                if not re.search(r"[0-9０-９%％]|若|如果|只要|除非|才|將|應|需|須|可|會|不", title):
                    warns.append("{}：標題沒有數字或條件，請確認是可被反對的主張".format(tag))
        pts = [x for x in p["points"] if x]
        if is_body and not (th["support_points_min"] <= len(pts) <= th["support_points_max"]):
            warns.append(
                "{}：正文支撐點 {} 個，建議 {}～{} 個".format(
                    tag, len(pts), th["support_points_min"], th["support_points_max"]
                )
            )
        if is_body and not f.get("資料來源"):
            errors.append("{}：正文頁資料來源空白（不知道請寫「待補」）".format(tag))
        if is_body and not f.get("版型"):
            warns.append("{}：沒有指定版型".format(tag))
        node_m = NODE_RE.search(f.get("故事線節點", ""))
        if not node_m:
            errors.append("{}：故事線節點要寫成 [編號]，例如 [1.2]".format(tag))
        elif nodes and node_m.group(1) not in nodes:
            errors.append("{}：故事線沒有節點 [{}]".format(tag, node_m.group(1)))
        p["node"] = node_m.group(1) if node_m else None
        p["is_body"] = is_body
        text = "\n".join([title] + pts)
        hits += wording.check_text(text, rules, tag)

    if nodes:
        mains = sorted({n.split(".")[0] for n in nodes if n != "0"}, key=int)
        if mains and not (3 <= len(mains) <= 5):
            warns.append("故事線主線有 {} 條，建議 3～5 條".format(len(mains)))
        for mline in mains:
            if not any(p["is_body"] and p["node"] and (p["node"] == mline or p["node"].startswith(mline + ".")) for p in pages):
                errors.append("主線 [{}] 沒有任何正文頁".format(mline))
        children = {}
        for n in nodes:
            if "." in n:
                children.setdefault(n.rsplit(".", 1)[0], []).append(n)
        for parent, kids in sorted(children.items()):
            if len(kids) == 1:
                warns.append("節點 [{}] 只有一個子論點，請合併或補齊".format(parent))
            elif len(kids) > 5:
                warns.append("節點 [{}] 有 {} 個子論點，建議 3～5 個".format(parent, len(kids)))
    return errors, warns, hits


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ghostdeck")
    ap.add_argument("--storyline")
    a = ap.parse_args()
    with open(a.ghostdeck, encoding="utf-8") as f:
        text = f.read()
    sl = a.storyline or os.path.join(os.path.dirname(os.path.abspath(a.ghostdeck)), "storyline.md")
    nodes = set()
    if os.path.isfile(sl):
        with open(sl, encoding="utf-8") as f:
            nodes = parse_storyline(f.read())
    pages = parse_ghostdeck(text)
    th = load_thresholds()
    errors, warns, hits = check(pages, nodes, th, wording.load_rules())

    body = [p for p in pages if p.get("is_body")]
    out = ["# ghost deck 檢查結果", ""]
    out.append("共 {} 頁：正文 {} 頁、附錄 {} 頁；「待補」{} 處".format(
        len(pages), len(body), len(pages) - len(body), text.count("待補")))
    if not nodes:
        out.append("（沒有找到 storyline.md，略過故事線對應檢查）")
    out += ["", "## 錯誤（{}）".format(len(errors))] + ["- " + e for e in errors]
    out += ["", "## 提醒（{}）".format(len(warns))] + ["- " + w for w in warns]
    out += ["", "## " + wording.format_hits(hits)]
    out += ["## 標題串讀（正文）", ""]
    out.append("".join(
        (p["fields"].get("標題", "").rstrip("。") + "。") for p in body if p["fields"].get("標題")
    ))
    sys.stdout.write("\n".join(out) + "\n")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
