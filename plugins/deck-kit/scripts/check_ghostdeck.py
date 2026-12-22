#!/usr/bin/env python3
"""ghost deck 格式與結構檢查（確定性檢查，不做判斷）。

用法：
    python3 check_ghostdeck.py 簡報資料夾/ghostdeck.md [--storyline 簡報資料夾/storyline.md]

檢查項目：
* 每頁必填欄位齊全；「附錄頁」只能填「是」或「否」
* 正文頁：標題長度、標題不是名詞片語、支撐點 2～5 個、資料來源不空白
* 每頁對應到故事線的節點；每條主線至少有一頁正文
* 頁面代號與引用：代號不重複、{ref:代號} 找得到、手寫的 P頁碼與實際頁碼相符
* 圖表子欄位：圖檔存在、「AI 生成」「可對外」填「是」或「否」
* 時間分配：storyline 的時間分配表、議程頁、實際頁數三者是否一致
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
import approval_diff  # noqa: E402
import deck_brief  # noqa: E402
import deck_timing  # noqa: E402
import ghostdeck  # noqa: E402
import wording  # noqa: E402
from ghostdeck import FIELDS, parse_ghostdeck  # noqa: E402

LABEL_ENDINGS = (
    "分析", "現況", "概況", "說明", "簡介", "總結", "背景", "介紹", "規劃", "架構",
    "議題", "摘要", "目的", "大綱", "目錄", "建議", "方案", "結論", "流程", "比較",
)
NODE_RE = re.compile(r"\[(\d+(?:\.\d+)*)\]")


def load_thresholds():
    with open(os.path.join(HERE, "..", "reference", "thresholds.json"), encoding="utf-8") as f:
        return json.load(f)


def parse_storyline(text):
    nodes = set()
    for m in NODE_RE.finditer(text):
        nodes.add(m.group(1))
    return nodes


def check(pages, nodes, th, rules, pos=None):
    errors, warns, hits = [], [], []
    if not pages:
        errors.append("找不到任何頁面。每頁要用「## P頁碼」開頭。")
        return errors, warns, hits
    pos = pos or {}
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
        title = ghostdeck.resolve_refs(f.get("標題", ""), pos)
        if not title:
            errors.append("{}：標題空白".format(tag))
        elif not ghostdeck.TODO_RE.search(title):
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


def check_refs(pages, snapshot_pages=None, allow=()):
    """檢查 {ref:代號} 與手寫的 P頁碼。snapshot_pages：核准當下的頁面，用來抓出改頁序後沒跟著改的頁碼。"""
    errors, warns = [], []
    pages = ghostdeck.ordered(pages)
    pos = ghostdeck.positions(pages)
    codes = {}
    for i, p in enumerate(pages, 1):
        code = p["fields"].get("代號", "").strip("` ")
        if code:
            codes.setdefault(code, []).append(i)
            if re.search(r"[\s{}:：]", code):
                errors.append("P{}：代號「{}」不能含空白、冒號或大括號".format(p["page"], code))
    for code, at in codes.items():
        if len(at) > 1:
            errors.append("代號「{}」重複：{}".format(code, "、".join("P{}".format(i) for i in at)))
    if [p["page"] for p in pages] != list(range(1, len(pages) + 1)):
        warns.append("頁碼不是從 P1 連續編號，引用會以實際順序（第幾頁）計算")

    bare = []
    old = {}
    if snapshot_pages:
        snapshot_pages = ghostdeck.ordered(snapshot_pages)
        old = {i: p for i, p in enumerate(snapshot_pages, 1)}
        pairs = {j + 1: i + 1 for i, j in approval_diff.match_pages(snapshot_pages, pages)[0]}
        now = {i: j for j, i in pairs.items()}
    for i, p in enumerate(pages, 1):
        tag = "P{}".format(p["page"])
        for name, lines in p["raw"].items():
            if name == "代號":
                continue
            for line in lines:
                for m in ghostdeck.REF_RE.finditer(line):
                    if m.group(1) not in pos:
                        errors.append("{}：{} 引用的代號不存在".format(tag, m.group(0)))
                for m in ghostdeck.BARE_REF_RE.finditer(line):
                    before = line[max(0, m.start() - 8):m.start()]
                    # 資料來源欄的頁碼多半是來源文件的頁碼，只有寫明「見」「附錄」才當成本簡報的頁碼
                    if name == "資料來源" and not re.search(r"(見|附錄|本簡報)\s*第?\s*$", before):
                        continue
                    if any(a.start() <= m.start() and m.end() <= a.end() for rx in allow for a in rx.finditer(line)):
                        continue
                    n = int(m.group(1))
                    where = "{} {}：「{}」".format(tag, name, line[max(0, m.start() - 10):m.end() + 6].strip())
                    if not 1 <= n <= len(pages):
                        errors.append("{}引用的 P{} 不存在（共 {} 頁）".format(where, n, len(pages)))
                        continue
                    if re.search(r"附錄\s*第?\s*$", before) and not ghostdeck.is_appendix(pages[n - 1]):
                        errors.append("{}寫的是附錄，但第 {} 頁是正文頁".format(where, n))
                        continue
                    # 這段文字核准後沒改，但它指的那一頁已經移位
                    if n in old and i in pairs and line in old[pairs[i]]["raw"].get(name, []) and now.get(n) != n:
                        errors.append("{}核准時指的是「{}」，該頁現在{}".format(
                            where, old[n]["fields"].get("標題", "")[:40],
                            "是第 {} 頁".format(now[n]) if n in now else "已刪除"))
                        continue
                    bare.append("{}→P{}".format(tag, n))
    if bare:
        warns.append("手寫頁碼 {} 處（{}），改頁序時不會跟著更新；建議在目標頁加「代號」，改用 {{ref:代號}}".format(
            len(bare), "、".join(bare)))
    return errors, warns, pos


def check_charts(pages, deck_dir):
    errors, warns = [], []
    for p in ghostdeck.ordered(pages):
        tag = "P{}".format(p["page"])
        for img in ghostdeck.chart_images(p):
            if re.match(r"https?://", img):
                warns.append("{}：圖檔是網址，無法檢查是否存在：{}".format(tag, img))
            elif not os.path.isfile(os.path.join(deck_dir, os.path.expanduser(img))):
                errors.append("{}：找不到圖檔 {}".format(tag, img))
        for k in ("AI 生成", "可對外"):
            v = p["chart"].get(k)
            if v and v not in ("是", "否"):
                errors.append("{}：圖表的「{}」要填「是」或「否」，目前是「{}」".format(tag, k, v))
        if p["chart"].get("AI 生成") == "是" and p["chart"].get("可對外") != "是":
            warns.append("{}：AI 生成的圖尚未確認可對外".format(tag))
    return errors, warns


def load_snapshot(deck_dir):
    try:
        with open(os.path.join(deck_dir, ".deck", approval_diff.SNAPSHOT), encoding="utf-8") as f:
            return parse_ghostdeck(f.read())
    except OSError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ghostdeck")
    ap.add_argument("--storyline")
    a = ap.parse_args()
    with open(a.ghostdeck, encoding="utf-8") as f:
        text = f.read()
    deck_dir = os.path.dirname(os.path.abspath(a.ghostdeck))
    sl = a.storyline or os.path.join(deck_dir, "storyline.md")
    storyline = ""
    if os.path.isfile(sl):
        with open(sl, encoding="utf-8") as f:
            storyline = f.read()
    nodes = parse_storyline(storyline)
    pages = parse_ghostdeck(text)
    th = load_thresholds()
    rules = wording.load_rules(deck_dir=deck_dir)
    allow = [r["rx"] for r in rules if r["cat"] == wording.ALLOW]
    ref_errors, ref_warns, pos = check_refs(pages, load_snapshot(deck_dir), allow)
    errors, warns, hits = check(pages, nodes, th, rules, pos)
    chart_errors, chart_warns = check_charts(pages, deck_dir)
    errors += ref_errors + chart_errors
    warns += ref_warns + chart_warns
    timing = deck_timing.check(storyline, deck_brief.load(deck_dir), pages, th)

    body = [p for p in pages if p.get("is_body")]
    out = ["# ghost deck 檢查結果", ""]
    out.append("共 {} 頁：正文 {} 頁、附錄 {} 頁；「待補」{} 處".format(
        len(pages), len(body), len(pages) - len(body), ghostdeck.todo_count(text)))
    if not nodes:
        out.append("（沒有找到 storyline.md，略過故事線對應檢查）")
    out += ["", "## 錯誤（{}）".format(len(errors))] + ["- " + e for e in errors]
    out += ["", "## 提醒（{}）".format(len(warns))] + ["- " + w for w in warns]
    out += [""] + deck_timing.report(*timing)
    out += ["", "## " + wording.format_hits(hits)]
    out += ["## 標題串讀（正文）", ""]
    out.append("".join(
        (ghostdeck.resolve_refs(p["fields"]["標題"], pos).rstrip("。") + "。") for p in body if p["fields"].get("標題")
    ))
    sys.stdout.write("\n".join(out) + "\n")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
