#!/usr/bin/env python3
"""把 pptx 轉成每頁縮圖與拼圖（每張 6 頁），並附上溢出檢查。不會修改 pptx。

用法：
    python3 render_deck.py 簡報.pptx [--out 輸出資料夾]

沒有指定 --out 時輸出到系統暫存目錄。需要 LibreOffice（轉 PDF）與 Poppler 的 pdftoppm 或
PyMuPDF（PDF 轉圖）。缺工具時說明缺什麼、怎麼安裝，溢出檢查照常執行，結束碼仍為 0。
"""

import argparse
import glob
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_overflow  # noqa: E402
import pptx_common as pc  # noqa: E402
import preview_fonts  # noqa: E402
from pptx import Presentation  # noqa: E402

SOFFICE_PATHS = [
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    r"C:\Program Files\LibreOffice\program\soffice.exe",
    r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
]
PER_SHEET = 6


class ToolMissing(Exception):
    pass


def find_soffice():
    for n in ("soffice", "libreoffice"):
        p = shutil.which(n)
        if p:
            return p
    return next((p for p in SOFFICE_PATHS if os.path.isfile(p)), None)


def to_pdf(pptx, outdir):
    exe = find_soffice()
    if not exe:
        raise ToolMissing("找不到 LibreOffice，無法產生縮圖。請安裝 LibreOffice（https://www.libreoffice.org），"
                          "或用 PowerPoint 另存成圖片後人工檢視。")
    with tempfile.TemporaryDirectory() as profile, tempfile.TemporaryDirectory() as copy:
        try:
            pptx = preview_fonts.prepare(pptx, copy)
        except Exception as e:  # 換不了字型名稱時照原檔轉
            sys.stderr.write("無法處理預覽字型：{}\n".format(e))
        uri = "file://" + ("/" if os.name == "nt" else "") + profile.replace("\\", "/")
        r = subprocess.run(
            [exe, "-env:UserInstallation=" + uri, "--headless", "--convert-to", "pdf", "--outdir", outdir, pptx],
            capture_output=True, timeout=300)
    pdf = os.path.join(outdir, os.path.splitext(os.path.basename(pptx))[0] + ".pdf")
    if not os.path.isfile(pdf):
        raise RuntimeError("LibreOffice 轉檔失敗：" + r.stderr.decode("utf-8", "replace").strip()[-300:])
    return pdf


def to_images(pdf, outdir, dpi):
    exe = shutil.which("pdftoppm")
    if exe:
        subprocess.run([exe, "-png", "-r", str(dpi), pdf, os.path.join(outdir, "raw")], check=True,
                       capture_output=True, timeout=300)
        return sorted(glob.glob(os.path.join(outdir, "raw*.png")))
    try:
        import fitz
    except ImportError:
        raise ToolMissing("已轉成 PDF，但找不到 PDF 轉圖工具。請安裝 Poppler（提供 pdftoppm）或執行 "
                          "pip install pymupdf。PDF 仍可直接檢視。")
    out = []
    with fitz.open(pdf) as doc:
        for i, page in enumerate(doc):
            p = os.path.join(outdir, "raw-{:03d}.png".format(i))
            page.get_pixmap(dpi=dpi).save(p)
            out.append(p)
    return out


def montage(images, outdir):
    """images：[(頁碼, 路徑)]。每張 6 頁，2 欄 3 列，左上角標頁碼。"""
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        return []
    try:
        font = ImageFont.load_default(size=22)
    except TypeError:
        font = ImageFont.load_default()
    out = []
    for k in range(0, len(images), PER_SHEET):
        chunk = images[k:k + PER_SHEET]
        with Image.open(chunk[0][1]) as first:
            w, h = 800, int(800 * first.height / first.width)
        rows = (len(chunk) + 1) // 2
        sheet = Image.new("RGB", (w * 2 + 30, rows * (h + 40) + 10), "white")
        d = ImageDraw.Draw(sheet)
        for i, (n, p) in enumerate(chunk):
            x, y = 10 + (i % 2) * (w + 10), 10 + (i // 2) * (h + 40)
            d.text((x, y), "P{}".format(n), fill="black", font=font)
            with Image.open(p) as im:
                sheet.paste(im.convert("RGB").resize((w, h)), (x, y + 28))
            d.rectangle([x, y + 28, x + w - 1, y + 27 + h], outline="gray")
        path = os.path.join(outdir, "montage-{}.png".format(k // PER_SHEET + 1))
        sheet.save(path)
        out.append(path)
    return out


def render(pptx, outdir, dpi=80):
    """回傳 (縮圖 [(頁碼, 路徑)], 拼圖 [路徑], 訊息)。工具不存在時縮圖為空，訊息說明原因。"""
    os.makedirs(outdir, exist_ok=True)
    for old in glob.glob(os.path.join(outdir, "p[0-9][0-9]*.png")) + glob.glob(os.path.join(outdir, "montage-*.png")):
        os.remove(old)
    # 轉檔不含隱藏頁，頁碼要對回原本的投影片
    pages = [i for i, s in enumerate(Presentation(pptx).slides, 1) if not pc.hidden(s)]
    try:
        pdf = to_pdf(pptx, outdir)
        raw = to_images(pdf, outdir, dpi)
    except ToolMissing as e:
        return [], [], str(e)
    except (RuntimeError, OSError, subprocess.SubprocessError) as e:
        return [], [], "縮圖產生失敗：{}".format(e)
    if len(raw) != len(pages):
        pages = list(range(1, len(raw) + 1))
    images = []
    for n, p in zip(pages, raw):
        q = os.path.join(outdir, "p{:02d}.png".format(n))
        os.replace(p, q)
        images.append((n, q))
    return images, montage(images, outdir), ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pptx")
    ap.add_argument("--out")
    ap.add_argument("--dpi", type=int, default=80)
    a = ap.parse_args()
    outdir = os.path.abspath(a.out) if a.out else tempfile.mkdtemp(prefix="deck-kit-render-")
    images, sheets, msg = render(os.path.abspath(a.pptx), outdir, a.dpi)
    if msg:
        print("【縮圖】" + msg)
    if images:
        print("縮圖 {} 頁：{}".format(len(images), os.path.join(outdir, "pNN.png")))
        for p in sheets:
            print("拼圖：" + p)
    try:
        fonts = preview_fonts.describe(preview_fonts.check(a.pptx))
    except Exception as e:  # 只影響提示
        fonts = ""
        sys.stderr.write("無法檢查字型：{}\n".format(e))
    if fonts:
        print(fonts)
    print()
    sys.stdout.write(check_overflow.report(check_overflow.run(a.pptx))[0])


if __name__ == "__main__":
    main()
