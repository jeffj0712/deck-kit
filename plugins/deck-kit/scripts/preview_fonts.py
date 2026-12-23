"""預覽用的中文字型處理：只改轉圖用的暫存副本，不會動到原本的 pptx。

LibreOffice 找不到指定的中文字型時會自己挑一種，常從黑體變成宋體。這裡把字型名稱換成一串候選
（以分號分隔，LibreOffice 會用第一個找得到的），依序是：這台電腦有的那一種（原本的字型，沒有時用同類的
替代字型）、其他候選。Linux 的 LibreOffice 只看第一個，所以有安裝的要放最前面。
Mac 的 LibreOffice 只認得系統語言的字型名稱，所以別名一定要一起列。
"""

import os
import re
import subprocess
import sys
import zipfile
from xml.sax.saxutils import escape, unescape

# 同一種字型的各種名稱，英文在前
ALIASES = [
    ["Microsoft JhengHei", "微軟正黑體"], ["Microsoft JhengHei UI", "微軟正黑體 UI"], ["Microsoft YaHei", "微软雅黑"],
    ["PingFang TC", "蘋方-繁"], ["Heiti TC", "黑體-繁"], ["LiHei Pro", "儷黑 Pro"],
    ["Noto Sans CJK TC", "Source Han Sans TC", "思源黑體", "思源黑體 TC"], ["Noto Sans TC"], ["WenQuanYi Zen Hei", "文泉驛正黑"],
    ["SimHei", "黑体"], ["DengXian", "等线"],
    ["PMingLiU", "新細明體"], ["MingLiU", "細明體"], ["Songti TC", "宋體-繁"], ["LiSong Pro", "儷宋 Pro"],
    ["Noto Serif TC", "Noto Serif CJK TC", "Source Han Serif TC", "思源宋體", "思源宋體 TC"], ["SimSun", "宋体"],
    ["DFKai-SB", "標楷體"], ["BiauKai", "BiauKaiTC", "標楷體-繁"], ["Kaiti TC", "楷體-繁"],
]
# 替代順序。蘋方與可變字型版的 Noto Sans TC 排在後面：前者在新版 macOS 換了格式，後者會被畫成最細的字重
SANS = ["Microsoft JhengHei", "Heiti TC", "Noto Sans CJK TC", "LiHei Pro", "WenQuanYi Zen Hei", "PingFang TC", "Noto Sans TC"]
SERIF = ["PMingLiU", "MingLiU", "Songti TC", "Noto Serif TC", "LiSong Pro"]
KAI = ["DFKai-SB", "BiauKai", "Kaiti TC"]
BY_NAME = {n.lower(): group for group in ALIASES for n in group}
CJK = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
FACE = re.compile(r'(<a:(ea|latin)\b[^>]*?\btypeface=")([^"]*)(")')
PARTS = re.compile(r"ppt/(slides|slideLayouts|slideMasters|theme|charts|diagrams)/[^/]+\.xml$")


def is_cjk(name):
    return name.lower() in BY_NAME or bool(CJK.search(name))


def substitutes(name):
    """同類的替代字型，不含 name 自己。"""
    if re.search(r"楷|kai", name, re.I):
        order = KAI + SERIF + SANS
    elif re.search(r"明體|宋|ming|song|sun|serif", name, re.I):
        order = SERIF + SANS
    else:
        order = SANS
    own = BY_NAME.get(name.lower(), [])
    return [n for n in order if n not in own]


def has(name, have):
    return any(n.lower() in have for n in [name] + BY_NAME.get(name.lower(), []))


def chain(name, have=None):
    """LibreOffice 用的候選清單。name 空白代表沒有指定字型；have 是這台電腦的字型，None 代表查不到。"""
    order = ([name] if name else []) + substitutes(name)
    order.sort(key=lambda n: not has(n, have or ()))  # 有安裝的排前面，其餘順序不變
    names = [x for n in order for x in [n] + BY_NAME.get(n.lower(), [])]
    return ";".join(dict.fromkeys(names))


def rewrite(xml, theme, have=None):
    def face(m):
        head, tag, name, tail = m.groups()
        name = unescape(name, {"&quot;": '"'})
        if name.startswith("+") or (tag == "latin" and not is_cjk(name)) or (tag == "ea" and not name and not theme):
            return m.group(0)
        return head + escape(chain(name, have), {'"': "&quot;"}) + tail
    return FACE.sub(face, xml)


def prepare(pptx, folder):
    """在 folder 產生換好字型名稱的副本，回傳路徑。檔名和原檔相同。"""
    out, have = os.path.join(folder, os.path.basename(pptx)), installed()
    with zipfile.ZipFile(pptx) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            data = src.read(item)
            if PARTS.match(item.filename):
                data = rewrite(data.decode("utf-8"), "/theme/" in item.filename, have).encode("utf-8")
            dst.writestr(item, data)
    return out


def _mac_families():
    import ctypes
    from ctypes import util

    cf = ctypes.CDLL(util.find_library("CoreFoundation"))
    ct = ctypes.CDLL(util.find_library("CoreText"))
    ct.CTFontManagerCopyAvailableFontFamilyNames.restype = ctypes.c_void_p
    cf.CFArrayGetCount.argtypes, cf.CFArrayGetCount.restype = [ctypes.c_void_p], ctypes.c_long
    cf.CFArrayGetValueAtIndex.argtypes, cf.CFArrayGetValueAtIndex.restype = [ctypes.c_void_p, ctypes.c_long], ctypes.c_void_p
    cf.CFStringGetCString.argtypes, cf.CFStringGetCString.restype = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32], ctypes.c_bool
    cf.CFRelease.argtypes, cf.CFRelease.restype = [ctypes.c_void_p], None
    names = ct.CTFontManagerCopyAvailableFontFamilyNames()
    out, buf = set(), ctypes.create_string_buffer(1024)
    for i in range(cf.CFArrayGetCount(names)):
        if cf.CFStringGetCString(cf.CFArrayGetValueAtIndex(names, i), buf, len(buf), 0x08000100):  # UTF-8
            out.add(buf.value.decode("utf-8"))
    cf.CFRelease(names)
    return out


def _windows_families():
    import winreg

    out = set()
    for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            key = winreg.OpenKey(root, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts")
        except OSError:
            continue
        with key:
            for i in range(winreg.QueryInfoKey(key)[1]):
                for n in re.sub(r"\s*\([^)]*\)$", "", winreg.EnumValue(key, i)[0]).split(" & "):
                    out.add(re.sub(r" (Bold|Light|Regular|Italic)$", "", n.strip()))
    return out


def installed():
    """這台電腦的字型名稱（小寫）。查不到時回傳 None，不要當成沒有安裝。"""
    try:
        if sys.platform == "darwin":
            names = _mac_families()
        elif os.name == "nt":
            names = _windows_families()
        else:
            r = subprocess.run(["fc-list", ":", "family"], capture_output=True, timeout=30, check=True)
            names = {n.strip().replace("\\-", "-") for l in r.stdout.decode("utf-8", "replace").splitlines() for n in l.split(",")}
        return {n.lower() for n in names} or None
    except Exception:  # 只影響提示，不影響預覽
        return None


def check(pptx, have=None):
    """回傳 {"missing": [[指定的字型, 預覽改用的字型或空白]], "unset": [中文沒有指定中文字型的頁碼]}。"""
    from pptx import Presentation

    have = installed() if have is None else have
    prs, used = Presentation(pptx), {}
    with zipfile.ZipFile(pptx) as z:
        xml = {n: z.read(n).decode("utf-8") for n in z.namelist() if PARTS.match(n)}
    # 投影片實際用到的主題，避免把備註頁的主題算進來
    themes = {rel.target_part.partname.lstrip("/") for m in prs.slide_masters for rel in m.part.rels.values() if rel.reltype.endswith("/theme")}
    for n, text in xml.items():
        if "/theme/" in n and n not in themes:
            continue
        for _, tag, name, _ in FACE.findall(text):
            name = unescape(name, {"&quot;": '"'})
            if name and not name.startswith("+") and (tag == "ea" or is_cjk(name)):
                used[name] = 1
    missing = []
    for name in used if have else []:
        if is_cjk(name) and not has(name, have):
            missing.append([name, next((s for s in substitutes(name) if has(s, have)), "")])
    # 主題、母片與版面都沒有指定中文字型時，逐頁看有沒有自己指定
    base = [name for n, text in xml.items() if n in themes or re.search(r"/slide(Layouts|Masters)/", n)
            for _, tag, name, _ in FACE.findall(text) if tag == "ea" and name and not name.startswith("+")]
    unset = []
    for i, s in enumerate(prs.slides, 1) if not base else []:
        for r in s._element.iter("{http://schemas.openxmlformats.org/drawingml/2006/main}r"):
            ea = r.find("{*}rPr/{*}ea")
            if CJK.search(r.findtext("{*}t") or "") and (ea is None or not ea.get("typeface") or ea.get("typeface").startswith("+")):
                unset.append(i)
                break
    return {"missing": missing, "unset": unset}


def describe(found):
    """給 AI 與終端機看的說明；沒有問題時回傳空字串。"""
    out = []
    for name, sub in found["missing"]:
        out.append("這台電腦沒有「{}」，縮圖{}。pptx 裡的字型沒有改變，不必因此修改。".format(name, "以「{}」代替".format(sub) if sub else "的字型會不同"))
    if found["unset"]:
        out.append("P{} 的中文沒有指定中文字型，在不同電腦上會顯示成不同字型。python-pptx 的 font.name 只設定英文字型；"
                   "請在主題的 majorFont 與 minorFont 填入 a:ea，或在每個 a:rPr 加上 <a:ea typeface=\"微軟正黑體\"/>。".format("、P".join(map(str, found["unset"]))))
    return "\n".join("【字型】" + x for x in out)
