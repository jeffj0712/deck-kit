"""用語檢查：依 reference/wording.tsv 標記大陸用語、翻譯腔、口語與空話。

只負責標記，改寫交給 AI 或使用者。可單獨執行：
    python3 wording.py 檔案.md [檔案2.md ...]
"""

import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_TSV = os.path.join(HERE, "..", "reference", "wording.tsv")
SENT_SPLIT = re.compile(r"(?<=[。！？；\n])")
HAS_NUMBER = re.compile(r"[0-9０-９一二三四五六七八九十百千萬億兩]+\s*(%|％|成|倍|天|日|小時|分鐘|件|筆|人|元|萬|億|家)|[0-9０-９]")


def load_rules(path=None):
    path = path or os.environ.get("DECK_KIT_WORDING") or DEFAULT_TSV
    rules = []
    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    for line in lines[1:]:
        if not line.strip() or line.startswith("#"):
            continue
        parts = line.split("\t")
        while len(parts) < 4:
            parts.append("")
        cat, pat, sugg, note = parts[:4]
        if pat.startswith("re:"):
            rx = re.compile(pat[3:])
        else:
            rx = re.compile(re.escape(pat))
        rules.append({"cat": cat, "pattern": pat, "rx": rx, "suggest": sugg, "note": note})
    return rules


def check_text(text, rules, where=""):
    """回傳標記清單：[{where, cat, hit, suggest, note, context}]"""
    hits = []
    for sent in SENT_SPLIT.split(text):
        if not sent.strip():
            continue
        for r in rules:
            for m in r["rx"].finditer(sent):
                if r["cat"] == "空話" and HAS_NUMBER.search(sent):
                    continue
                hits.append(
                    {
                        "where": where,
                        "cat": r["cat"],
                        "hit": m.group(0),
                        "suggest": r["suggest"],
                        "note": r["note"],
                        "context": sent.strip()[:80],
                    }
                )
    return hits


def format_hits(hits):
    if not hits:
        return "用語檢查：沒有標記。\n"
    out = ["用語檢查：共 {} 處標記（只標記，請逐一判斷是否改寫）".format(len(hits)), ""]
    out.append("| 位置 | 類別 | 字詞 | 建議 | 原句 |")
    out.append("|---|---|---|---|---|")
    for h in hits:
        sugg = h["suggest"] + ("（{}）".format(h["note"]) if h["note"] else "")
        out.append(
            "| {} | {} | {} | {} | {} |".format(
                h["where"], h["cat"], h["hit"], sugg, h["context"].replace("|", "｜")
            )
        )
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    rules = load_rules()
    all_hits = []
    for p in sys.argv[1:]:
        with open(p, encoding="utf-8") as f:
            for i, line in enumerate(f, 1):
                all_hits += check_text(line, rules, "{}:{}".format(os.path.basename(p), i))
    sys.stdout.write(format_hits(all_hits))
