"""檢查與輸出腳本的測試。需要 python-pptx；縮圖測試在沒有轉檔工具時檢查提示訊息。"""
import os
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KIT = os.path.join(ROOT, "plugins", "deck-kit")
SCRIPTS = os.path.join(KIT, "scripts")
sys.path.insert(0, SCRIPTS)

import approval_diff  # noqa: E402
import check_deck  # noqa: E402
import check_ghostdeck  # noqa: E402
import check_overflow  # noqa: E402
import deck_brief  # noqa: E402
import deck_timing  # noqa: E402
import finalize_deck  # noqa: E402
import ghostdeck  # noqa: E402
import wording  # noqa: E402
from pptx import Presentation  # noqa: E402
from pptx.enum.text import MSO_AUTO_SIZE  # noqa: E402
from pptx.util import Inches, Pt  # noqa: E402


def page(n, title, node="1", appx="否", points=("甲 1", "乙 2"), extra="", chart="無", source="FSD 3.2 節"):
    return ("## P{}\n- 故事線節點：[{}]\n- 標題：{}\n- 支撐點：\n{}\n- 圖表：{}\n- 資料來源：{}\n- 附錄頁：{}\n{}\n").format(
        n, node, title, "\n".join("  {}. {}".format(i, x) for i, x in enumerate(points, 1)), chart, source, appx, extra)


# 0.1.x 格式：有「版型」欄，沒有任何新欄位
OLD_GHOST = "# Ghost deck\n\n" + "".join(
    p.replace("- 資料來源", "- 版型：L09\n- 資料來源") for p in (
        page(1, "三成案件卡在徵審，平均多等 4 天", "0"), page(2, "導入線上補件可將徵審縮短到 2 天", "1"),
        page(3, "明細資料", "1", "是")))


def run(script, *args, cwd=None):
    return subprocess.run([sys.executable, os.path.join(SCRIPTS, script)] + list(args),
                          capture_output=True, text=True, encoding="utf-8", cwd=cwd, timeout=300)


class Tmp(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.d = os.path.realpath(t.name)

    def write(self, name, text):
        p = os.path.join(self.d, name)
        with open(p, "w", encoding="utf-8") as f:
            f.write(text)
        return p


class Deck:
    def __init__(self):
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(13.333), Inches(7.5)

    def slide(self, title):
        s = self.prs.slides.add_slide(self.prs.slide_layouts[5])
        s.shapes.title.text = title
        return s

    @staticmethod
    def box(s, text, x=1, y=2, w=5, h=1, size=14):
        b = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        b.text_frame.word_wrap = True
        b.text_frame.text = text
        for p in b.text_frame.paragraphs:
            for r in p.runs:
                r.font.size = Pt(size)
        return b

    def save(self, d, name="d.pptx"):
        p = os.path.join(d, name)
        self.prs.save(p)
        return p


def texts(path):
    out = []
    for s in Presentation(path).slides:
        body = "\n".join(t for w, t in finalize_deck.pc.all_texts(s) if w != "講者備註")
        notes = "\n".join(t for w, t in finalize_deck.pc.all_texts(s) if w == "講者備註")
        out.append((body, notes))
    return out


class DiffTests(unittest.TestCase):
    def base(self):
        return "".join(page(i, t) for i, t in enumerate(
            ("第一個主張 11%", "第二項判斷 22 天", "第三件決定 33 萬"), 1))

    def test_insert_is_not_reported_as_move(self):
        new = page(1, "第一個主張 11%") + page(2, "全新頁面 99 件", points=("天", "地")) + page(
            3, "第二項判斷 22 天") + page(4, "第三件決定 33 萬")
        major, minor = approval_diff.diff_ghostdeck(self.base(), new)
        self.assertEqual(major, ["新增 P2「全新頁面 99 件」", "頁碼順延：P2→P3、P3→P4"])
        self.assertEqual(minor, [])

    def test_move(self):
        new = page(1, "第三件決定 33 萬") + page(2, "第一個主張 11%") + page(3, "第二項判斷 22 天")
        major, _ = approval_diff.diff_ghostdeck(self.base(), new)
        self.assertIn("頁序：「第三件決定 33 萬」由 P3 移到 P1", major)

    def test_unknown_content_is_substantive(self):
        """不認得的內容不能被當成非實質變更。"""
        for add in ("- 結論：全部推翻", "全部推翻"):
            major, _ = approval_diff.diff_ghostdeck(self.base(), self.base() + add + "\n")
            self.assertTrue(major, add)

    def test_minor_fields(self):
        new = self.base().replace("FSD 3.2 節", "FSD 第 3.2 節") + "- 備註：口頭補充\n"
        major, minor = approval_diff.diff_ghostdeck(self.base(), new)
        self.assertEqual(major, [])
        self.assertEqual(len(minor), 4)

    def test_layout_field_still_substantive_in_old_files(self):
        major, _ = approval_diff.diff_ghostdeck(OLD_GHOST, OLD_GHOST.replace("L09", "L01"))
        self.assertEqual(len(major), 3)


class Compat(Tmp):
    def test_old_ghostdeck_and_brief_run_clean(self):
        p = self.write("ghostdeck.md", OLD_GHOST)
        self.write("brief.md", "# Brief\n- 報告時間：30 分鐘\n")
        self.write("storyline.md", "[0] 主張\n### [1] 主張\n### [2] 主張\n### [3] 主張\n")
        r = run("check_ghostdeck.py", p)
        self.assertEqual(r.stderr, "")
        errs = re.search(r"## 錯誤（(\d+)）\n(.*?)\n\n", r.stdout, re.S).group(2)
        self.assertEqual(errs, "- 主線 [2] 沒有任何正文頁\n- 主線 [3] 沒有任何正文頁")
        d = Deck()
        for t in ("甲", "乙", "丙"):
            d.slide(t)
        r = run("check_deck.py", d.save(self.d))
        self.assertEqual(r.stderr, "")
        self.assertIn("沒有「簡報不得出現的字詞」段落，略過", r.stdout)


class Release(Tmp):
    def setUp(self):
        super().setUp()
        self.write("brief.md", "# Brief\n## 簡報不得出現的字詞\n- 客戶名：甲乙銀行、甲乙公司\n- 單號格式：re:INC-\\d{4,}\n\n"
                               "## 發布版要移除的內部來源字樣\n- 徵審內網\n")
        self.write("ghostdeck.md", page(1, "三成案件卡在徵審") + page(
            2, "附錄明細", appx="是", extra="- 代號：detail",
            chart="示意圖\n  - 圖檔：a.png\n  - AI 生成：是\n  - 可對外：否"))
        d = Deck()
        s = d.slide("三成案件卡在徵審")
        d.box(s, "平均多等 4 天（待補：同業數字），見附錄 {ref:detail}")
        d.box(s, "待補", x=8, y=2, w=1)
        d.box(s, "內部機密", x=11, y=0.1, w=1.5, h=0.4)
        d.box(s, "待補件案件共 30 件", y=3)
        d.box(s, "同業平均待補天，需要確認", y=4)
        d.box(s, "AI 生成示意圖", y=5)
        d.box(s, "資料來源：2025 Q3 徵審內網報表；同業訪談（待補出處）；待補", y=6.8, h=0.4, size=9)
        s = d.slide("附錄明細")
        t = s.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(6), Inches(1)).table
        t.cell(0, 0).text, t.cell(1, 1).text = "項次", "待補"
        self.pptx = d.save(self.d)

    def fin(self, *a):
        return run("finalize_deck.py", self.pptx, *a)

    def test_draft_keeps_markers(self):
        r = self.fin("--edition", "製作版", "--write")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        body = texts(os.path.join(self.d, "d_製作版.pptx"))[0][0]
        self.assertIn("見附錄 P2", body)
        for k in ("待補：同業數字", "內部機密", "AI 生成示意圖"):
            self.assertIn(k, body)

    def test_release_flow(self):
        out = os.path.join(self.d, "d_發布版.pptx")
        r = self.fin("--edition", "發布版")
        self.assertIn("--ai-label", r.stdout)       # AI 圖要先由使用者決定
        self.assertNotIn("--confirm", r.stdout)
        self.assertIn("尚未確認可對外", r.stdout)
        r = self.fin("--edition", "發布版", "--ai-label", "移除")
        code = re.search(r"--confirm (\w+)", r.stdout).group(1)
        self.assertIn("未解決的待補", r.stdout)
        self.assertFalse(os.path.exists(out))       # 只列清單不寫檔
        bad = self.fin("--edition", "發布版", "--ai-label", "移除", "--write", "--confirm", "x")
        self.assertEqual(bad.returncode, 1)
        self.assertFalse(os.path.exists(out))
        r = self.fin("--edition", "發布版", "--ai-label", "移除", "--write", "--confirm", code)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        (b1, n1), (b2, n2) = texts(out)
        self.assertIn("平均多等 4 天，見附錄 P2", b1)
        self.assertIn("資料來源：2025 Q3 報表；同業訪談", b1)
        self.assertNotIn("訪談；", b1)
        self.assertIn("待補件案件共 30 件", b1)     # 業務用語不動
        self.assertIn("同業平均待補天", b1)         # 句子裡的待補不自動改
        self.assertIn("請人工改寫（1）", r.stdout)
        for k in ("內部機密", "AI 生成", "內網", "待補："):
            self.assertNotIn(k, b1)
        self.assertIn("待補：同業數字", n1)
        self.assertIn("內部機密", n1)
        self.assertNotIn("內網", n1)
        self.assertNotIn("待補", b2)
        self.assertIn("待補", n2)
        # brief 的設定不會進到輸出檔
        with zipfile.ZipFile(out) as z:
            blob = b"".join(z.read(n) for n in z.namelist()).decode("utf-8", "ignore")
        for k in ("甲乙銀行", "INC-", "簡報不得出現"):
            self.assertNotIn(k, blob)

    def test_confirm_code_changes_with_content(self):
        get = lambda: re.search(r"--confirm (\w+)", self.fin(  # noqa: E731
            "--edition", "發布版", "--ai-label", "移除").stdout).group(1)
        a = get()
        self.assertEqual(a, get())
        prs = Presentation(self.pptx)
        prs.slides[0].shapes.title.text = "改過"
        prs.save(self.pptx)
        self.assertNotEqual(a, get())

    def test_unknown_ref_blocks(self):
        prs = Presentation(self.pptx)
        prs.slides[1].shapes.title.text = "見 {ref:nope}"
        prs.save(self.pptx)
        r = self.fin("--edition", "製作版", "--write")
        self.assertEqual(r.returncode, 1)
        self.assertIn("{ref:nope}", r.stdout)

    def test_forbidden_blocks_release(self):
        prs = Presentation(self.pptx)
        prs.slides[1].notes_slide.notes_text_frame.text = "來自甲乙銀行"
        prs.save(self.pptx)
        r = self.fin("--edition", "發布版", "--ai-label", "移除")
        self.assertEqual(r.returncode, 1)
        self.assertIn("甲乙銀行", r.stdout)

    def test_run_formatting_survives(self):
        d = Deck()
        b = d.box(d.slide("甲"), "")
        d.slide("附錄明細")
        p = b.text_frame.paragraphs[0]
        for t, bold in (("前文（待", False), ("補）後文", True), ("{ref:", False), ("detail}", True)):
            r = p.add_run()
            r.text, r.font.bold = t, bold
        plan = finalize_deck.process(d.prs, "發布版", self.d, None)
        self.assertEqual(plan["bad_refs"], [])
        self.assertEqual([(r.text, r.font.bold) for r in p.runs if r.text], [("前文", False), ("後文", True), ("P2", False)])


class Forbidden(Tmp):
    def test_hits_in_text_table_notes(self):
        self.write("brief.md", "## 簡報不得出現的字詞\n\n> 說明\n\n- 客戶名：甲乙銀行\n- 單號格式：`re:INC-\\d{4,}`\n- 系統名：\n- re:[壞\n")
        d = Deck()
        s = d.slide("標題")
        d.box(s, "前一句。這是甲乙銀行的案子。後一句。")
        s.shapes.add_table(1, 1, Inches(1), Inches(4), Inches(2), Inches(1)).table.cell(0, 0).text = "INC-12345"
        s.notes_slide.notes_text_frame.text = "單號 inc-99999"
        r = run("check_deck.py", d.save(self.d))
        self.assertEqual(r.returncode, 1)
        self.assertIn("第1頁 投影片文字：「甲乙銀行」 ← 這是甲乙銀行的案子。", r.stdout)
        self.assertIn("第1頁 表格第 1 列第 1 欄：「INC-12345」", r.stdout)
        self.assertIn("第1頁 講者備註：「inc-99999」", r.stdout)
        self.assertIn("設定錯誤", r.stdout)

    def test_template_has_no_items(self):
        with open(os.path.join(KIT, "skills/deck/templates/brief.md"), encoding="utf-8") as f:
            t = f.read()
        for n in (deck_brief.FORBIDDEN, deck_brief.INTERNAL, deck_brief.WHITELIST):
            self.assertEqual(deck_brief.items(t, n), [], n)


class Measure(Tmp):
    def m(self, d):
        return [check_deck.measure(d.prs, s) for s in d.prs.slides]

    def test_grid_table_lines_and_page_number(self):
        d = Deck()
        s = d.slide("標題")
        for r in range(4):
            for c in range(3):
                d.box(s, "格 {}".format(r * c), x=1 + c * 3, y=2 + r, w=2.8, h=0.8)
        s.shapes.add_connector(1, 0, 0, 100, 100)
        s.shapes.add_table(5, 5, Inches(1), Inches(6), Inches(6), Inches(1)).table.cell(0, 0).text = "x"
        d.box(s, "→", x=11, y=3)
        d.box(s, "12", x=12.5, y=7, w=0.5, h=0.3, size=8)
        d.box(s, "資料來源：FSD", x=1, y=7, h=0.3, size=8)
        m = self.m(d)[0]
        self.assertEqual(m["elements"], 2)
        self.assertEqual(m["min_font"], 14)

    def test_kpi_number_is_content(self):
        d = Deck()
        d.box(d.slide("標題"), "72", y=3, size=40)
        self.assertEqual(self.m(d)[0]["elements"], 1)

    def test_full_title_header_and_appendix_font(self):
        self.write("brief.md", "- 附錄最小字級（pt）：8\n")
        title = "這是一個超過三十個字的標題用來確認報表不會把標題截斷而讓人看不出是哪一頁簡報內容"
        d = Deck()
        d.box(d.slide(title), "內文", size=8)
        d.box(d.slide("附錄 明細"), "內文", size=8)
        out = run("check_deck.py", d.save(self.d)).stdout
        self.assertTrue(out.startswith("> 門檻尚未校準"))
        self.assertIn("第1頁「" + title + "」", out)
        self.assertIn("最小字級 8pt 低於 12pt", out)
        self.assertNotIn("第2頁「附錄 明細」：最小字級", out)


class Overflow(Tmp):
    def test_overflow_and_overlap(self):
        d = Deck()
        s = d.slide("標題")
        d.box(s, "很長的文字" * 40, x=1, y=2, w=3, h=1).text_frame.auto_size = MSO_AUTO_SIZE.NONE
        d.box(s, "很長的文字" * 40, x=7, y=2, w=3, h=1)  # 自動長高的框只列為參考
        s = d.slide("標題")
        d.box(s, "第一段文字內容", x=1, y=2, w=4, h=0.5)
        d.box(s, "第二段文字內容", x=1.2, y=2.1, w=4, h=0.5)
        s = d.slide("標題")
        d.box(s, "第一段", x=1, y=2, w=4, h=0.5)
        d.box(s, "第二段", x=1, y=3, w=4, h=0.5)
        res = check_overflow.run(d.save(self.d))
        self.assertEqual([k for k, _ in res[0][1]], ["溢出"])
        self.assertEqual([k for k, _ in res[0][2]], ["會撐開"])
        self.assertEqual([k for k, _ in res[1][1]], ["重疊"])
        self.assertEqual(res[2][1:], ([], []))

    def test_group_coordinates(self):
        """群組內的座標要換算成投影片座標。"""
        d = Deck()
        s = d.slide("標題")
        g = s.shapes.add_group_shape()
        b = g.shapes.add_textbox(Inches(1), Inches(1), Inches(2), Inches(1))
        b.text_frame.text = "群組"
        g.left, g.top = Inches(5), Inches(4)
        box = [x for sh, x in finalize_deck.pc.walk(s.shapes) if sh.shape_id == b.shape_id][0]
        self.assertAlmostEqual(box[0] / 914400, 5, 3)
        self.assertAlmostEqual(box[1] / 914400, 4, 3)

    def test_preview_fonts(self):
        import preview_fonts as pf
        from lxml import etree
        from pptx import Presentation
        from pptx.util import Inches

        # 有安裝的排第一，中英文名稱都列；不換成別的風格
        self.assertTrue(pf.chain("微軟正黑體", {"heiti tc", "songti tc"}).startswith("Heiti TC;黑體-繁;"))
        self.assertTrue(pf.chain("PingFang TC", {"pingfang tc"}).startswith("PingFang TC;蘋方-繁;"))
        self.assertTrue(pf.chain("新細明體", {"heiti tc", "songti tc"}).startswith("Songti TC;"))
        self.assertTrue(pf.chain("標楷體", {"kaiti tc", "heiti tc"}).startswith("Kaiti TC;"))
        self.assertTrue(pf.chain("某某黑體").startswith("某某黑體;Microsoft JhengHei;"))
        x = '<a:latin typeface="Arial"/><a:ea typeface="+mn-ea"/><a:ea typeface=""/>'
        self.assertEqual(pf.rewrite(x, False), x)
        self.assertNotIn('typeface=""', pf.rewrite(x, True))

        prs, p = Presentation(), os.path.join(self.d, "font.pptx")
        for lat, ea, text in (("Arial", "微軟正黑體", "中文"), ("Microsoft JhengHei", None, "中文"), ("Arial", None, "English")):
            s = prs.slides.add_slide(prs.slide_layouts[6])
            r = s.shapes.add_textbox(0, 0, Inches(5), Inches(1)).text_frame.paragraphs[0].add_run()
            r.text, r.font.name = text, lat
            if ea:
                etree.SubElement(r._r.rPr, "{http://schemas.openxmlformats.org/drawingml/2006/main}ea").set("typeface", ea)
        prs.save(p)
        with open(p, "rb") as f:
            before = f.read()
        got = pf.check(p, {"heiti tc"})
        self.assertEqual(sorted(got["missing"]), [["Microsoft JhengHei", "Heiti TC"], ["微軟正黑體", "Heiti TC"]])
        self.assertEqual(got["unset"], [2])
        self.assertEqual(pf.check(p, {"microsoft jhenghei"})["missing"], [])
        out = os.path.join(self.d, "copy")
        os.makedirs(out)
        self.assertEqual(len(Presentation(pf.prepare(p, out)).slides), 3)
        with open(p, "rb") as f:
            self.assertEqual(f.read(), before)

    def test_render_and_missing_tool(self):
        d = Deck()
        for i in range(7):
            d.box(d.slide("第 {} 個標題".format(i)), "內文")
        p = d.save(self.d)
        env = dict(os.environ, PATH=os.path.dirname(sys.executable) if not os.path.exists(
            os.path.join(os.path.dirname(sys.executable), "soffice")) else "/nonexistent")
        r = subprocess.run([sys.executable, os.path.join(SCRIPTS, "render_deck.py"), p],
                           capture_output=True, text=True, encoding="utf-8", env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("找不到 LibreOffice", r.stdout)
        self.assertIn("文字溢出與重疊", r.stdout)
        import render_deck
        if not render_deck.find_soffice():
            self.skipTest("沒有 LibreOffice")
        out = os.path.join(self.d, "o")
        images, sheets, msg = render_deck.render(p, out)
        self.assertEqual((len(images), len(sheets), msg), (7, 2, ""))

    def test_export_outside_deck_dir(self):
        self.write("ghostdeck.md", OLD_GHOST)
        d = Deck()
        s = d.slide("標題")
        s.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(6), Inches(1)).table.cell(1, 0).text = "格子"
        s.notes_slide.notes_text_frame.text = "備註文字"
        p = d.save(self.d)
        before = sorted(os.listdir(self.d))
        r = run("export_deck.py", p, "--no-images", cwd=self.d)
        md = re.search(r"文字：(.*)", r.stdout).group(1)
        self.assertFalse(md.startswith(self.d))
        with open(md, encoding="utf-8") as f:
            t = f.read()
        self.assertIn("格子", t)
        self.assertIn("> 備註文字", t)
        self.assertEqual(before, sorted(os.listdir(self.d)))
        self.assertEqual(run("export_deck.py", p, "--out", self.d).returncode, 2)


class Refs(Tmp):
    def refs(self, *pages, snap=None):
        return check_ghostdeck.check_refs(ghostdeck.parse_ghostdeck("".join(pages)),
                                          ghostdeck.parse_ghostdeck(snap) if snap else None)

    def test_codes(self):
        e, w, pos = self.refs(page(1, "見附錄 {ref:bo}"), page(2, "明細", appx="是", extra="- 代號：bo"))
        self.assertEqual((e, w, pos), ([], [], {"bo": 2}))
        e, _, _ = self.refs(page(1, "見 {ref:x}", extra="- 代號：a"), page(2, "明細", extra="- 代號：a"))
        self.assertEqual(len(e), 2)

    def test_bare_refs(self):
        e, _, _ = self.refs(page(1, "詳見附錄 P34"), page(2, "明細", appx="是"))
        self.assertIn("P34 不存在", e[0])
        e, _, _ = self.refs(page(1, "詳見附錄 P2"), page(2, "明細"))
        self.assertIn("正文頁", e[0])
        # 來源文件的頁碼與一般英數不算引用
        e, w, _ = self.refs(page(1, "HTTP2P99 表現", source="FSD P34"))
        self.assertEqual((e, w), ([], []))

    def test_stale_bare_ref_after_reorder(self):
        old = page(1, "詳見 P2 的說明 5 天") + page(2, "甲方案省 20%") + page(3, "乙方案省 90 萬")
        new = page(1, "詳見 P2 的說明 5 天") + page(2, "乙方案省 90 萬") + page(3, "甲方案省 20%")
        e, _, _ = self.refs(new, snap=old)
        self.assertEqual(len(e), 1)
        self.assertIn("該頁現在是第 3 頁", e[0])

    def test_chart_file(self):
        g = page(1, "x", chart="圖\n  - 圖檔：a.png\n  - AI 生成：也許")
        e, _ = check_ghostdeck.check_charts(ghostdeck.parse_ghostdeck(g), self.d)
        self.assertEqual(len(e), 2)
        self.write("a.png", "")
        e, _ = check_ghostdeck.check_charts(ghostdeck.parse_ghostdeck(g.replace("也許", "否")), self.d)
        self.assertEqual(e, [])


class Timing(unittest.TestCase):
    TABLE = "## 時間分配\n\n| 段落 | 節點 | 頁數 | 分鐘 |\n|---|---|---|---|\n| 開場 | [0] | 2 | {} |\n| 現況 | [1] | {} | 10 |\n| 問答 |  | 0 | 5 |\n"

    def go(self, opening=5, n=2, brief="- 報告時間：20 分鐘\n", agenda=("現況（10 分鐘，2 頁）",)):
        pages = ghostdeck.parse_ghostdeck(
            page(1, "開場") .replace("[1]", "[0]") + page(2, "今日議程", "0", points=agenda)
            + page(3, "甲", "1.1") + page(4, "乙", "1.2") + page(5, "丙", "1", "是"))
        return deck_timing.check(self.TABLE.format(opening, n), brief, pages, {})[0]

    def test_consistent(self):
        self.assertEqual(self.go(), [])

    def test_total(self):
        self.assertIn("差 10 分鐘", self.go(brief="- 報告時間：30 分鐘\n")[0])

    def test_pages(self):
        self.assertTrue(any("表列 3 頁" in p for p in self.go(n=3)))

    def test_per_page(self):
        p = self.go(opening=1, brief="- 報告時間：16 分鐘\n")
        self.assertEqual(p, ["段落「開場」平均每頁 0.5 分鐘，超出 2～6 分鐘"])
        self.assertEqual(self.go(opening=1, brief="- 報告時間：16 分鐘\n- 每頁分鐘範圍：0.5～6\n"), [])

    def test_agenda(self):
        self.assertIn("議程頁寫 8 分鐘", self.go(agenda=("現況（8 分鐘）", "x"))[0])
        self.assertIn("議程頁沒有段落「現況」", self.go(agenda=("展望",))[0])

    def test_minutes(self):
        for s, v in (("30 分鐘", (30, 30)), ("1.5 小時", (90, 90)), ("1 小時 30 分", (90, 90)),
                     ("20～30 分鐘", (20, 30)), ("半小時", (30, 30)), ("30", (30, 30)), ("未定", None)):
            self.assertEqual(deck_brief.parse_minutes(s), v, s)


class Wording(Tmp):
    def hits(self, text, d=None):
        return [h["hit"] for h in wording.check_text(text, wording.load_rules(deck_dir=d))]

    def test_project_context(self):
        for t in ("工作項目共 5 項", "檢查項目管理表", "三個項目", "預算項目", "項目名稱"):
            self.assertEqual(self.hits(t), [], t)
        for t in ("項目經理負責", "本項目預計上線", "項目團隊", "建置項目"):
            self.assertEqual(len(self.hits(t)), 1, t)

    def test_whitelist(self):
        self.write("brief.md", "## 用語白名單\n- 支持度\n")
        self.assertEqual(self.hits("支持度高，也支持匯出", self.d), ["支持"])
        self.write("wording.tsv", "類別\t樣式\t建議\t說明\n白名單\t默認\n口語\t超讚\t優異\n")
        self.assertIn("默認", self.hits("默認值超讚"))
        self.assertEqual(self.hits("默認值超讚", self.d), ["超", "超讚"])


if __name__ == "__main__":
    unittest.main()
