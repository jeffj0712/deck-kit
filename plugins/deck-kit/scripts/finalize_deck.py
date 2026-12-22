#!/usr/bin/env python3
"""由完成稿輸出「製作版」或「發布版」。原檔不會被修改。

用法：
    python3 finalize_deck.py 簡報.pptx --edition 製作版 --write
    python3 finalize_deck.py 簡報.pptx --edition 發布版 [--ai-label 保留|移除]
    python3 finalize_deck.py 簡報.pptx --edition 發布版 [--ai-label ⋯] --write --confirm 確認碼

製作版：只把 {ref:代號} 換成實際頁碼，製作標記全部保留。
發布版：另外把「待補」標籤、內部標示等製作標記移到講者備註，移除 brief 指定的內部來源字樣。
沒有 --write 時只列出會移走什麼，不寫檔。發布版寫檔要帶上清單附的確認碼；簡報、設定或選項一變，
確認碼就不同，確保使用者確認的就是實際輸出的內容。

簡報資料夾預設為 pptx 所在的資料夾，可用 --deck 指定。
"""

import argparse
import difflib
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_deck  # noqa: E402
import deck_brief  # noqa: E402
import ghostdeck as gd  # noqa: E402
import pptx_common as pc  # noqa: E402
from pptx import Presentation  # noqa: E402
from pptx.oxml.ns import qn  # noqa: E402

DRAFT, RELEASE = "製作版", "發布版"
TODO = gd.TODO_RE.pattern
INTERNAL_LABEL = (r"內部機密|內部資料|內部文件|(?:僅供|僅限|限)?內部使用|內部參考|請勿(?:外流|外傳|轉寄)|製作版|草稿"
                  r"|(?<![A-Za-z])(?:DRAFT|CONFIDENTIAL|INTERNAL(?: USE)?(?: ONLY)?)(?![A-Za-z])")
AI_LABEL = r"(?:由\s*)?AI\s*(?:生成|產生|製作|繪製)(?:之|的)?(?:示意圖|圖片|圖像|影像|圖)?"
BRACKET_RE = re.compile(r"\s*[（(【\[〔]([^（(【\[〔）)】\]〕]*)[）)】\]〕]")
KEEP_AI, DROP_AI = "保留", "移除"


def marker_re(drop_ai):
    return re.compile("|".join([TODO, INTERNAL_LABEL] + ([AI_LABEL] if drop_ai else [])), re.I)


# ---------------------------------------------------------------- 段落文字編輯（保留各 run 的格式）

def para_chars(p):
    """段落的 (文字, 每個字元所屬的 (t 元素, 位置))。換行元素以 \\v 表示，不可編輯。"""
    text, owner = "", []
    for el in p._p:
        if el.tag == qn("a:br"):
            text += "\v"
            owner.append(None)
        elif el.tag in (qn("a:r"), qn("a:fld")):
            t = el.find(qn("a:t"))
            for i, ch in enumerate(t.text or "" if t is not None else ""):
                text += ch
                owner.append((t, i) if el.tag == qn("a:r") else None)
    return text, owner


def apply_edits(p, edits):
    """edits：[(start, end, 新文字)]，互不重疊。新文字沿用第一個被取代字元的格式。"""
    _, owner = para_chars(p)
    per = {}
    for start, end, new in edits:
        first = True
        for k in range(start, end):
            if owner[k] is None:
                continue
            t, i = owner[k]
            per.setdefault(id(t), (t, list(t.text)))[1][i] = new if first else ""
            first = False
    for t, chars in per.values():
        t.text = "".join(chars)


# ---------------------------------------------------------------- 找出要移走的內容

def merge(edits):
    out = []
    for e in sorted(edits, key=lambda e: (e[0], -e[1])):
        if out and e[0] < out[-1][1]:
            continue
        out.append(e)
    return out


def trim_segment(text, a, b):
    """移除分號分隔的一段時，連同多餘的分隔符號一起移除。"""
    if b < len(text) and text[b] in "；;":
        return a, b + 1
    if a > 0 and text[a - 1] in "；;":
        return a - 1, b
    return a, b


def analyse(text, marker, internal, notes=False):
    """回傳 (edits, 移走的文字, 移除的內部字樣, 需人工處理的標記)。"""
    edits, moved, dropped, manual = [], [], [], []
    src = pc.SOURCE_RE.match(text)

    def scrub(s):
        for _, rx in internal:
            s = rx.sub("", s)
        return s.strip()

    if src or notes:
        for _, rx in internal:
            for m in rx.finditer(text):
                edits.append((m.start(), m.end(), ""))
                dropped.append(m.group(0))
    if notes:
        return merge(edits), moved, dropped, manual
    if src:
        pos = src.end()
        for seg in re.split(r"[；;]", text[src.end():]):
            a, b = pos, pos + len(seg)
            pos = b + 1
            rest = seg
            for m in BRACKET_RE.finditer(seg):
                if marker.search(m.group(1)):
                    edits.append((a + m.start(), a + m.end(), ""))
                    moved.append(scrub(m.group(0)))
                    rest = rest.replace(m.group(0), "")
            if marker.search(rest):
                edits = [e for e in edits if not a <= e[0] < b]
                edits.append(trim_segment(text, a, b) + ("",))
                moved.append(scrub(rest))
            elif seg.strip() and not pc.WORD_RE.search(scrub(rest)):
                edits = [e for e in edits if not a <= e[0] < b]
                edits.append(trim_segment(text, a, b) + ("",))
        return merge(edits), moved, dropped, manual

    if marker.search(text):
        only_markers = not pc.WORD_RE.search(marker.sub("", text))
        if only_markers or re.match(r"^\W*(?:" + TODO + r")\s*[：:]", text):
            return [(0, len(text), "")], [scrub(text)], dropped, manual
        rest = text
        for m in BRACKET_RE.finditer(text):
            if marker.search(m.group(1)):
                edits.append((m.start(), m.end(), ""))
                moved.append(scrub(m.group(0)))
                rest = rest.replace(m.group(0), "")
        for m in marker.finditer(rest):
            manual.append((m.group(0), pc.sentence_at(rest, m.start(), m.end())))
    for _, rx in internal:
        for m in rx.finditer(text):
            manual.append((m.group(0), pc.sentence_at(text, m.start(), m.end())))
    return merge(edits), moved, dropped, manual


# ---------------------------------------------------------------- 頁面代號

def ref_positions(prs, pages):
    """代號 → 成品的實際頁碼。先用標題對，對不到且頁數相同時才用順序。"""
    norm = lambda s: re.sub(r"[\W_]+", "", s)  # noqa: E731
    titles = [norm(check_deck.slide_title(s)) for s in prs.slides]
    pos = {}
    for i, p in enumerate(gd.ordered(pages)):
        code = p["fields"].get("代號", "").strip("` ")
        if not code or code in pos:
            continue
        t = norm(p["fields"].get("標題", ""))
        exact = [k for k, x in enumerate(titles) if t and x == t]
        near = [k for k, x in enumerate(titles) if t and difflib.SequenceMatcher(None, t, x).ratio() >= 0.8]
        if len(exact) == 1:
            pos[code] = exact[0] + 1
        elif len(titles) == len(pages):
            pos[code] = i + 1
        elif len(near) == 1:
            pos[code] = near[0] + 1
    return pos


def resolve_paragraph(p, pos, where, plan):
    text, _ = para_chars(p)
    edits = []
    for m in gd.REF_RE.finditer(text):
        if m.group(1) in pos:
            edits.append((m.start(), m.end(), "P{}".format(pos[m.group(1)])))
            plan["refs"].append("{}：{} → P{}".format(where, m.group(0), pos[m.group(1)]))
        else:
            plan["bad_refs"].append("{}：{}".format(where, m.group(0)))
    if edits:
        apply_edits(p, edits)


# ---------------------------------------------------------------- 主流程

def process(prs, edition, deck_dir, ai_label):
    """直接修改記憶體中的 prs，回傳清單。是否存檔由呼叫端決定。"""
    plan = {k: [] for k in ("refs", "bad_refs", "moved", "dropped", "manual", "todo", "ai", "warn", "forbidden")}
    brief = deck_brief.load(deck_dir)
    try:
        with open(os.path.join(deck_dir, "ghostdeck.md"), encoding="utf-8") as f:
            gtext = f.read()
    except OSError:
        gtext = ""
    pages = gd.ordered(gd.parse_ghostdeck(gtext))
    pos = ref_positions(prs, pages)
    for i, slide in enumerate(prs.slides, 1):
        for where, _, p in pc.slide_paragraphs(slide):
            resolve_paragraph(p, pos, "第{}頁 {}".format(i, where), plan)
        for p in pc.notes_paragraphs(slide):
            resolve_paragraph(p, pos, "第{}頁 講者備註".format(i), plan)
    if edition == DRAFT:
        return plan

    internal, errors = deck_brief.compile_items(deck_brief.items(brief, deck_brief.INTERNAL))
    plan["warn"] += ["brief「{}」：{}".format(deck_brief.INTERNAL, e) for e in errors]
    marker = marker_re(ai_label == DROP_AI)
    ai_rx = re.compile(AI_LABEL, re.I)
    for p in pages:
        if p["chart"].get("AI 生成") == "是":
            plan["ai"].append("ghostdeck P{} 圖檔 {}{}".format(
                p["page"], "、".join(gd.chart_images(p)) or "（未填）",
                "" if p["chart"].get("可對外") == "是" else "，**尚未確認可對外**"))
    for i, slide in enumerate(prs.slides, 1):
        to_notes = []
        for p in list(pc.notes_paragraphs(slide)):
            text, _ = para_chars(p)
            edits, _, dropped, _ = analyse(text, marker, internal, notes=True)
            apply_edits(p, edits)
            plan["dropped"] += ["第{}頁 講者備註：「{}」".format(i, d) for d in dropped]
        for where, sh, p in list(pc.slide_paragraphs(slide)):
            text, _ = para_chars(p)
            tag = "第{}頁 {}".format(i, where)
            if gd.TODO_RE.search(text):
                plan["todo"].append("{}：「{}」".format(tag, " ".join(text.split())))
            if ai_rx.search(text):
                plan["ai"].append("{}：「{}」".format(tag, " ".join(text.split())))
            edits, moved, dropped, manual = analyse(text, marker, internal)
            apply_edits(p, edits)
            to_notes += moved
            plan["moved"] += ["{}：「{}」".format(tag, m) for m in moved]
            plan["dropped"] += ["{}：「{}」".format(tag, d) for d in dropped]
            plan["manual"] += ["{}：「{}」 ← {}".format(tag, w, s) for w, s in manual]
            if edits:
                left = para_chars(p)[0]
                if pc.is_source(left) and not left[pc.SOURCE_RE.match(left).end():].strip():
                    apply_edits(p, [(0, len(left), "")])
                    plan["warn"].append("第{}頁 來源列清空後沒有其他來源，整列移除".format(i))
                    left = ""
                if not left.strip():
                    remove_empty(sh, p)
        if to_notes:
            tf = slide.notes_slide.notes_text_frame
            if tf is None:
                plan["warn"].append("第{}頁沒有備註欄位，移出的標記只列在清單".format(i))
            else:
                for line in ["【發布版移出的製作標記】"] + to_notes:
                    para = tf.paragraphs[0] if not tf.text.strip() else tf.add_paragraph()
                    para.text = line
        if any("comment" in rel.reltype.lower() for rel in slide.part.rels.values()):
            plan["warn"].append("第{}頁有 PowerPoint 註解，不會自動移除，請在 PowerPoint 刪除".format(i))
    n = gd.todo_count(gtext)
    if n:
        plan["todo"].append("ghostdeck.md 仍有 {} 處「待補」".format(n))
    seen = set()
    for slide in prs.slides:
        for src, name in ((slide.slide_layout, "版面配置"), (slide.slide_layout.slide_master, "母片")):
            if id(src.part) in seen:
                continue
            seen.add(id(src.part))
            for sh, _ in pc.walk(src.shapes):
                if re.search(INTERNAL_LABEL, pc.text_of(sh), re.I):
                    plan["warn"].append("{}「{}」含「{}」，每頁都會顯示，請在母片手動處理".format(
                        name, src.name, " ".join(pc.text_of(sh).split())))
    rules, errors = deck_brief.compile_items(deck_brief.items(brief, deck_brief.FORBIDDEN))
    plan["warn"] += ["brief「{}」：{}".format(deck_brief.FORBIDDEN, e) for e in errors]
    plan["forbidden"] = pc.format_forbidden(pc.scan_forbidden(prs, rules)) + ["- 設定錯誤：" + e for e in errors]
    return plan


def remove_empty(sh, p):
    """清空後不留下空白標籤：整個圖形都沒字就刪圖形（表格與版面配置區除外），否則只刪這一段。"""
    if pc.is_table(sh):
        return
    if not sh.text_frame.text.strip():
        if not sh.is_placeholder:
            el = sh._element
            if el.getparent() is not None:
                el.getparent().remove(el)
    elif len(sh.text_frame.paragraphs) > 1:
        p._p.getparent().remove(p._p)


def confirm_code(path, plan, options):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        h.update(f.read())
    h.update(json.dumps([plan, options], ensure_ascii=False, sort_keys=True).encode("utf-8"))
    return h.hexdigest()[:8]


def render(name, edition, plan):
    out = ["# {}：{}".format(edition, name), ""]

    def block(title, rows, always=False):
        if rows or always:
            out.extend(["## {}（{}）".format(title, len(rows))]
                       + [r if r.startswith("- ") else "- " + r for r in rows] + [""])

    block("無法換成頁碼的引用，請先修正", plan["bad_refs"])
    block("換成頁碼的引用", plan["refs"])
    if edition == RELEASE:
        block("移到講者備註", plan["moved"], True)
        block("直接移除的內部來源字樣", plan["dropped"], True)
        block("寫在句子裡、不會自動處理，請人工改寫", plan["manual"])
        block("⚠ 未解決的待補，發布前請補上內容（不會自動填值）", plan["todo"])
        block("AI 生成的圖，請決定是否標示", plan["ai"])
        block("命中「簡報不得出現的字詞」，修正後才能輸出", plan["forbidden"])
        block("其他提醒", plan["warn"])
        if plan["moved"]:
            out += ["> 移出的標記在講者備註裡，會隨 pptx 外流。要寄出檔案時，請先刪除備註或改給 PDF。", ""]
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(allow_abbrev=False)
    ap.add_argument("pptx")
    ap.add_argument("--edition", required=True, choices=[DRAFT, RELEASE])
    ap.add_argument("--deck")
    ap.add_argument("--ai-label", choices=[KEEP_AI, DROP_AI])
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--confirm")
    ap.add_argument("--out")
    a = ap.parse_args()
    path = os.path.abspath(a.pptx)
    deck_dir = os.path.abspath(a.deck) if a.deck else os.path.dirname(path)
    prs = Presentation(path)
    plan = process(prs, a.edition, deck_dir, a.ai_label)
    report = render(os.path.basename(path), a.edition, plan)
    code = confirm_code(path, plan, [a.edition, a.ai_label])
    stem = re.sub("_(?:{}|{})$".format(DRAFT, RELEASE), "", os.path.splitext(path)[0])
    out = os.path.abspath(a.out) if a.out else "{}_{}.pptx".format(stem, a.edition)
    print(report)

    def stop(msg):
        print(msg)
        sys.exit(1)

    if plan["bad_refs"]:
        stop("未輸出：有引用找不到對應頁面。")
    if plan["forbidden"]:
        stop("未輸出：仍含禁用字詞，或禁用字詞設定有誤。")
    need_ai = a.edition == RELEASE and plan["ai"] and not a.ai_label
    if need_ai:
        print("有 AI 生成的圖：請使用者決定標示要保留還是移除，再加上 --ai-label 保留 或 --ai-label 移除 重新列清單。")
    if not a.write:
        if a.edition == RELEASE and not need_ai:
            print("以上是清單，尚未輸出。使用者確認後，加上：--write --confirm {}".format(code))
        elif a.edition == DRAFT:
            print("以上是清單，尚未輸出。加上 --write 輸出製作版。")
        return
    if need_ai:
        sys.exit(1)
    if a.edition == RELEASE and a.confirm != code:
        stop("未輸出：確認碼不符。請把上面的清單給使用者確認，再使用確認碼 {}。".format(code))
    if os.path.realpath(out) == os.path.realpath(path):
        stop("未輸出：輸出檔與原檔相同，請用 --out 指定其他檔名。")
    prs.save(out)
    print("已輸出：" + out)
    if a.edition == RELEASE:
        log = os.path.splitext(out)[0] + "_清單.md"
        with open(log, "w", encoding="utf-8") as f:
            f.write(report)
        print("清單：{}（內部使用，不要隨簡報寄出）".format(log))


if __name__ == "__main__":
    main()
