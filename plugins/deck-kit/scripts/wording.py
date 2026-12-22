"""用語檢查：依 reference/wording.tsv 標記大陸用語、翻譯腔、口語與空話。

只負責標記，改寫交給 AI 或使用者。可單獨執行：
    python3 wording.py 檔案.md [檔案2.md ...]

白名單（此詞在本簡報不算誤用）有兩個來源，寫法是固定字詞或 re: 開頭的正規表示式：
* 簡報資料夾 brief.md 的「用語白名單」段落
* 簡報資料夾 wording.tsv（選用，格式同 reference/wording.tsv），類別填「白名單」
  這個檔案也可以加只適用這份簡報的規則，會疊加在共用對照表之上
白名單可以寫比標記字詞長的詞：列「支持度」只放行「支持度」，「支持」仍會標記。
"""

import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import deck_brief  # noqa: E402

DEFAULT_TSV = os.path.join(HERE, "..", "reference", "wording.tsv")
ALLOW = "白名單"
SENT_SPLIT = re.compile(r"(?<=[。！？；\n])")
HAS_NUMBER = re.compile(r"[0-9０-９一二三四五六七八九十百千萬億兩]+\s*(%|％|成|倍|天|日|小時|分鐘|件|筆|人|元|萬|億|家)|[0-9０-９]")


def load_rules(path=None, deck_dir=None):
    rules = read_tsv(path or os.environ.get("DECK_KIT_WORDING") or DEFAULT_TSV)
    if deck_dir:
        local = os.path.join(deck_dir, "wording.tsv")
        if os.path.isfile(local):
            rules += read_tsv(local)
        allow, errors = deck_brief.compile_items(
            deck_brief.items(deck_brief.load(deck_dir), deck_brief.WHITELIST))
        for e in errors:
            sys.stderr.write("用語白名單：{}\n".format(e))
        rules += [{"cat": ALLOW, "pattern": v, "rx": rx, "suggest": "", "note": ""} for v, rx in allow]
    return rules


def read_tsv(path):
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
        allowed = [m.span() for r in rules if r["cat"] == ALLOW for m in r["rx"].finditer(sent)]
        for r in rules:
            if r["cat"] == ALLOW:
                continue
            for m in r["rx"].finditer(sent):
                if any(a <= m.start() and m.end() <= b for a, b in allowed):
                    continue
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
    all_hits = []
    for p in sys.argv[1:]:
        rules = load_rules(deck_dir=os.path.dirname(os.path.abspath(p)))
        with open(p, encoding="utf-8") as f:
            for i, line in enumerate(f, 1):
                all_hits += check_text(line, rules, "{}:{}".format(os.path.basename(p), i))
    sys.stdout.write(format_hits(all_hits))
