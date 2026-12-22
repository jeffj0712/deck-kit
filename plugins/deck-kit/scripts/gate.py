#!/usr/bin/env python3
"""deck-kit 的 ghost deck 核准關卡。

同一支腳本處理三種 hook 事件：

* UserPromptExpansion／UserPromptSubmit：使用者親自輸入 /approve-ghost 時，
  把 ghostdeck.md（沒有 ghostdeck 時用 brief.md）的雜湊值寫進 .deck/approved.json，
  並把當下內容存成 .deck/approved-snapshot.md，供日後列出「核准後改了什麼」。
  這兩個事件只由使用者的輸入觸發，AI 無法自己核准。
* PreToolUse：AI 要產生或修改 .pptx 時，檢查核准紀錄存在且雜湊值與目前檔案一致；
  不一致就擋下。同時擋下 AI 直接改寫核准紀錄或快照，或以 Bash 呼叫這支腳本。

只用 Python 標準函式庫。任何非預期錯誤都放行（exit 0），避免整個 Claude Code 被卡住；
自我檢查請執行：python3 gate.py --selftest
"""

import hashlib
import json
import os
import re
import sys
import time

APPROVAL_DIR = ".deck"
APPROVAL_FILE = "approved.json"
SNAPSHOT_FILE = "approved-snapshot.md"
GHOSTDECK = "ghostdeck.md"
BRIEF = "brief.md"
PPTX_EXT = (".pptx", ".potx", ".pptm")

# ---- 怎樣才算「寫入 pptx」
#
# 策略：只擋有明確寫入動作的指令，不再「寧可誤擋」。
# 理由：
# 1. 讀取 pptx（取文字、數頁數、查版本）是審稿與檢查的日常動作，常由子代理在 /tmp 等目錄執行。
#    只憑「出現函式庫名稱」就擋，會讓這些工作無法進行。
# 2. 誤擋會逼使用者用 /approve-ghost 解除，核准就不再代表「我看過並同意這份 ghost deck」，
#    關卡反而失去意義。
# 3. python-pptx 與 pptxgenjs 都要呼叫存檔方法才會產生檔案，比對存檔動作就足以涵蓋正常寫法；
#    刻意混淆的寫法，原本的比對方式也擋不住。
#
# 一律視為寫入：這些工具的用途就是產生或改寫 pptx
ALWAYS_WRITE_MARKERS = [
    r"html2pptx",
    r"--convert-to\s+[\"']?(?:pptx|potx|pptm)",
    r"\bpack\.py\b",
    r"\breplace\.py\b",
    r"\brearrange\.py\b",
]
SCRIPT_ALWAYS_WRITE_MARKERS = [r"html2pptx"]
# 函式庫字樣與存檔動作同時出現，才視為寫入
LIB_WRITE_RULES = [
    (
        r"python-pptx|\bfrom\s+pptx\b|\bimport\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*)*pptx\b"
        r"|(?:__import__|import_module)\(\s*[\"']pptx",
        r"\.save\s*\(",
    ),
    (r"pptxgenjs", r"\bwriteFile\s*\(|\bwrite\s*\(|\.stream\s*\("),
]
# 印到畫面不是寫檔，比對 write( 前先去掉
CONSOLE_WRITE_RE = re.compile(r"\b(?:stdout|stderr)\.write\s*\(")
# 只讀取 pptx 的已知腳本，不攔
READ_ONLY_SCRIPTS = {
    "gate.py",  # 只有 --selftest 走得到這裡，其他呼叫在 calls_gate 就擋下了
    "thumbnail.py",
    "inventory.py",
    "unpack.py",
    "validate.py",
    "check_deck.py",
    "check_ghostdeck.py",
    "check_overflow.py",
    "diff_deck.py",
    "approval_diff.py",
    "export_deck.py",
    "render_deck.py",
}
# deck-kit 自己的輸出腳本：沒有 --write 時只列清單，加上 --write 才寫檔
FINALIZE_SCRIPT = "finalize_deck.py"
SCRIPT_RUN_RE = re.compile(
    r"(?:^|[\s;&|(/\\\"'])(?:node|python[\d.]*|py(?:\s+-3)?|bun|deno(?:\s+run)?|tsx|ts-node|py\.sh)"
    r"(?:\.exe)?[\"']?\s+(?:-[^\s]+\s+)*"
    r"(?:\"([^\"]+\.(?:js|mjs|cjs|ts|py))\"|'([^']+\.(?:js|mjs|cjs|ts|py))'"
    r"|([^\s;&|\"']+\.(?:js|mjs|cjs|ts|py))(?![\w.]))"
)
LOCAL_IMPORT_RE = re.compile(
    r"^\s*(?:from\s+\.?([\w.]+)\s+import|import\s+([\w.]+))|(?:require\(|from|import)\s*[\"'](\.{1,2}/[^\"']+)[\"']",
    re.M,
)
APPROVE_PROMPT_RE = re.compile(r"^\s*/(?:deck-kit:)?approve-ghost(?:\s+(.*))?$")


# ---------------------------------------------------------------- 共用工具

def data_hash(data):
    return hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()


def read_bytes(path):
    with open(path, "rb") as f:
        return f.read()


def file_hash(path):
    return data_hash(read_bytes(path))


def approval_changes(deck_dir):
    """核准後的差異。比對失敗時回傳 None：差異只是輔助說明，不能影響擋或不擋。"""
    try:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import approval_diff

        res = approval_diff.compare(deck_dir)
        return {"minor_only": res["minor_only"], "text": approval_diff.render(res, limit=20)}
    except Exception as e:
        sys.stderr.write("deck-kit：無法比對核准差異：{}\n".format(e))
        return None


def is_deck_dir(d):
    return any(
        os.path.isfile(os.path.join(d, name)) for name in (GHOSTDECK, BRIEF)
    ) or os.path.isfile(os.path.join(d, APPROVAL_DIR, APPROVAL_FILE))


def find_deck_dir_up(start):
    """從 start 往上找第一個簡報工作資料夾。"""
    d = os.path.abspath(start)
    if os.path.isfile(d):
        d = os.path.dirname(d)
    while True:
        if os.path.isdir(d) and is_deck_dir(d):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            return None
        d = parent


def find_deck_dirs_down(base, depth=2):
    found = []
    base = os.path.abspath(base)
    for root, dirs, _files in os.walk(base):
        rel_depth = root[len(base):].count(os.sep)
        dirs[:] = [x for x in dirs if not x.startswith(".") and x != "node_modules"]
        if rel_depth >= depth:
            dirs[:] = []
        if root != base and any(
            os.path.isfile(os.path.join(root, n)) for n in (GHOSTDECK, BRIEF)
        ):
            found.append(root)
    return found


def load_approval(deck_dir):
    path = os.path.join(deck_dir, APPROVAL_DIR, APPROVAL_FILE)
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def deny(reason):
    emit(
        {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            }
        }
    )
    sys.exit(0)


# ---------------------------------------------------------------- 核准

def resolve_approve_dir(cwd, args):
    args = (args or "").strip().strip("\"'")
    if args:
        target = args if os.path.isabs(args) else os.path.join(cwd, args)
        target = os.path.abspath(target)
        if os.path.isfile(target):
            target = os.path.dirname(target)
        if not os.path.isdir(target):
            return None, "找不到資料夾：{}".format(args)
        return target, None
    up = find_deck_dir_up(cwd)
    if up:
        return up, None
    down = find_deck_dirs_down(cwd)
    if len(down) == 1:
        return down[0], None
    if len(down) > 1:
        names = "、".join(os.path.relpath(d, cwd) for d in down)
        return None, (
            "目前資料夾下有多份簡報（{}），請指定要核准哪一份，例如：/approve-ghost {}".format(
                names, os.path.relpath(down[0], cwd)
            )
        )
    # 不是簡報工作資料夾：視為「本工作階段放行」
    return os.path.abspath(cwd), None


def build_approval(deck_dir, session_id, via):
    """回傳 (紀錄, 核准內容)。雜湊與快照取自同一次讀取，兩者一定一致。"""
    record = {
        "approved_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "session_id": session_id,
        "via": via,
    }
    for name, kind in ((GHOSTDECK, "ghostdeck"), (BRIEF, "brief")):
        path = os.path.join(deck_dir, name)
        if os.path.isfile(path):
            data = read_bytes(path)
            record.update(kind=kind, target=name, sha256=data_hash(data), snapshot=SNAPSHOT_FILE)
            return record, data
    record.update(kind="session", target=None, sha256=None)
    return record, None


def todo_count(deck_dir):
    gd = os.path.join(deck_dir, GHOSTDECK)
    if not os.path.isfile(gd):
        return 0
    with open(gd, encoding="utf-8", errors="replace") as f:
        # 「待補件」「待補正」等是業務用語，不算
        return len(re.findall(r"待補(?![件正繳證登])", f.read()))


def handle_approve(data, args, via):
    cwd = data.get("cwd") or os.getcwd()
    deck_dir, err = resolve_approve_dir(cwd, args)
    if err:
        emit({"decision": "block", "reason": "deck-kit：" + err})
        sys.exit(0)
    prev = load_approval(deck_dir) or {}
    changes = approval_changes(deck_dir) if prev.get("target") else None
    record, snapshot = build_approval(deck_dir, data.get("session_id"), via)
    os.makedirs(os.path.join(deck_dir, APPROVAL_DIR), exist_ok=True)
    if snapshot is not None:
        with open(os.path.join(deck_dir, APPROVAL_DIR, SNAPSHOT_FILE), "wb") as f:
            f.write(snapshot)
    with open(os.path.join(deck_dir, APPROVAL_DIR, APPROVAL_FILE), "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)
    if record["kind"] == "session":
        msg = (
            "[deck-kit] 使用者已輸入 /approve-ghost。{} 不是簡報工作資料夾，"
            "已放行本工作階段在此資料夾產生 pptx。".format(deck_dir)
        )
    else:
        msg = "[deck-kit] 使用者已核准 {}（{}，雜湊 {}）。".format(
            os.path.join(deck_dir, record["target"]), record["kind"], record["sha256"][:12]
        )
        if changes and changes["text"] and prev.get("target") == record["target"]:
            if changes["minor_only"]:
                msg += "這是再核准，僅非實質變更，已完成的樣板頁與量產進度不必重來。"
            else:
                msg += "這是再核准，"
            msg += "與上次核准的差異：\n{}\n".format(changes["text"])
        n = todo_count(deck_dir)
        if n:
            msg += "注意：ghostdeck.md 仍有 {} 處「待補」，請提醒使用者。".format(n)
        msg += "之後若修改 {}，核准即失效，需請使用者重新核准。".format(record["target"])
    emit(
        {
            "hookSpecificOutput": {
                "hookEventName": data.get("hook_event_name"),
                "additionalContext": msg,
            }
        }
    )
    sys.exit(0)


# ---------------------------------------------------------------- 關卡

NOT_IN_DECK_DIR = (
    "deck-kit 關卡：指令偵測到寫入 pptx，請從簡報資料夾執行，或把輸出路徑放在簡報資料夾內。"
    "（{}；簡報資料夾是指含有 brief.md 或 ghostdeck.md 的資料夾，還沒有的話請先用 /deck 建立。）"
    "不要改用其他方式產生 pptx 來繞過這道關卡。"
)


def check_gate(deck_dir, session_id, what):
    if deck_dir is None:
        deny(NOT_IN_DECK_DIR.format(what))
    rec = load_approval(deck_dir)
    if not rec:
        deny(
            "deck-kit 關卡：{}，但 {} 的 ghost deck 尚未經使用者核准。"
            "請把 ghostdeck.md 交給使用者審閱，等使用者輸入 /approve-ghost 後再繼續。"
            "不要自行建立核准紀錄或改用其他方式產生 pptx。".format(what, deck_dir)
        )
    kind = rec.get("kind")
    if kind == "session":
        if is_deck_dir_files(deck_dir):
            deny(
                "deck-kit 關卡：{} 已有 brief.md 或 ghostdeck.md，先前的「本工作階段放行」不再適用。"
                "請使用者審閱內容後輸入 /approve-ghost。".format(deck_dir)
            )
        if rec.get("session_id") and rec.get("session_id") != session_id:
            deny(NOT_IN_DECK_DIR.format(what))
        return
    target = rec.get("target") or GHOSTDECK
    path = os.path.join(deck_dir, target)
    if kind == "brief" and os.path.isfile(os.path.join(deck_dir, GHOSTDECK)):
        deny(
            "deck-kit 關卡：核准紀錄綁定的是 brief.md，但現在已有 ghostdeck.md。"
            "請使用者審閱 ghostdeck.md 後重新輸入 /approve-ghost。"
        )
    if not os.path.isfile(path):
        deny("deck-kit 關卡：核准的 {} 已不存在，核准失效。請還原檔案，或請使用者審閱後重新核准。".format(path))
    if file_hash(path) != rec.get("sha256"):
        changes = approval_changes(deck_dir)
        head = "deck-kit 關卡：{} 在核准後已變更，核准失效。".format(path)
        if changes and changes["minor_only"]:
            deny(
                "{}\n{}\n請把上列變更給使用者看，由使用者輸入 /approve-ghost 即可再核准，"
                "不必重審整份。".format(head, changes["text"])
            )
        deny(
            "{}\n{}\n請向使用者說明上列變更，等使用者審閱後重新輸入 /approve-ghost。"
            "沒有列出的頁面不必重審。".format(head, changes["text"])
            if changes and changes["text"].startswith("實質變更")
            else "{}{}請向使用者說明改了什麼，等使用者重新輸入 /approve-ghost。".format(
                head, changes["text"] if changes else "")
        )


def is_deck_dir_files(d):
    return any(os.path.isfile(os.path.join(d, n)) for n in (GHOSTDECK, BRIEF))


PROTECTED_RE = re.compile(r"\.deck[/\\]+[^\s\"';&|)]|approved\.json|approved-snapshot\.md", re.I)
READ_CMD_RE = re.compile(
    r"\s*(cd|cat|type|ls|dir|Get-Content|head|tail|more|less|grep|rg|wc|stat|jq|test|\[|shasum|sha256sum)(\s|$)", re.I
)
REDIRECT_RE = re.compile(r">[>|]?\s*(\"[^\"]*\"|'[^']*'|[^\s;&|]+)")


def modifies_approval(cmd):
    """指令碰到 .deck/ 內的核准紀錄或快照，且不是單純讀取。"""
    if not PROTECTED_RE.search(cmd):
        return False
    if any(PROTECTED_RE.search(t) for t in REDIRECT_RE.findall(cmd)):
        return True
    for seg in re.split(r"&&|\|\||[;\n]|(?<!>)\|", cmd):
        if PROTECTED_RE.search(seg) and (
            not READ_CMD_RE.match(seg) or "$(" in seg or "`" in seg
        ):
            return True
    return False


def in_approval_dir(path, cwd):
    p = path if os.path.isabs(path) else os.path.join(cwd, path)
    for q in (os.path.normpath(p), os.path.realpath(p)):
        parts = q.replace("\\", "/").lower().split("/")
        if APPROVAL_DIR in parts[:-1]:
            return True
    return False


def calls_gate(cmd):
    """每一次提到 gate.py 都緊接 --selftest 才放行。"""
    return re.search(r"gate\.py(?![\"']?\s+--selftest\b)", cmd) is not None


def effective_cwd(cmd, cwd):
    m = re.match(r"\s*cd\s+(?:/d\s+)?[\"']?([^\"'&;|]+?)[\"']?\s*(?:&&|;)", cmd)
    if m:
        d = m.group(1).strip()
        d = os.path.expanduser(d)
        return d if os.path.isabs(d) else os.path.join(cwd, d)
    return cwd


def has_write_action(text, always):
    """text 是否有明確寫出 pptx 的動作。只匯入函式庫、沒有存檔動作，視為唯讀。"""
    if any(re.search(p, text) for p in always):
        return True
    text = CONSOLE_WRITE_RE.sub("", text)
    return any(re.search(lib, text) and re.search(act, text) for lib, act in LIB_WRITE_RULES)


def read_script(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read(2_000_000)
    except OSError:
        return ""


def script_with_local_modules(path, depth=2, seen=None):
    """腳本內容，加上它從同資料夾匯入的模組：存檔動作常拆在共用模組裡。"""
    seen = set() if seen is None else seen
    path = os.path.normpath(path)
    if path in seen or len(seen) > 30 or os.path.basename(path) in READ_ONLY_SCRIPTS:
        return ""
    seen.add(path)
    content = read_script(path)
    if not content or depth == 0:
        return content
    out = [content]
    base = os.path.dirname(path)
    for a, b, js in LOCAL_IMPORT_RE.findall(content):
        if js:
            cands = [js + ext for ext in ("", ".js", ".mjs", ".cjs", ".ts", "/index.js")]
        else:
            cands = [(a or b).replace(".", "/") + ".py"]
        for c in cands:
            p = os.path.join(base, c)
            if os.path.isfile(p):
                out.append(script_with_local_modules(p, depth - 1, seen))
                break
    return "\n".join(out)


def script_writes_pptx(path):
    if os.path.basename(path) in READ_ONLY_SCRIPTS:
        return False
    return has_write_action(script_with_local_modules(path), SCRIPT_ALWAYS_WRITE_MARKERS)


def scripts_in(cmd, cwd):
    """指令執行的腳本路徑。"""
    out = []
    for groups in SCRIPT_RUN_RE.findall(cmd):
        p = os.path.expanduser(os.path.expandvars(next(g for g in groups if g)))
        out.append(p if os.path.isabs(p) else os.path.join(cwd, p))
    return out


def bash_writes_pptx(cmd, cwd):
    scripts = scripts_in(cmd, cwd)
    names = {os.path.basename(s) for s in scripts}
    if FINALIZE_SCRIPT in cmd and "--write" in cmd:
        return True
    stripped = cmd
    for name in names & READ_ONLY_SCRIPTS:
        stripped = stripped.replace(name, "")
    if has_write_action(stripped, ALWAYS_WRITE_MARKERS):
        return True
    return any(
        script_writes_pptx(p) for p in scripts if os.path.basename(p) != FINALIZE_SCRIPT
    )


def pptx_paths_in(cmd, cwd):
    out = []
    for tok in re.findall(r"[\"']?([^\s\"';&|<>]+\.(?:pptx|potx|pptm))\b", cmd, re.I):
        p = os.path.expanduser(tok)
        out.append(p if os.path.isabs(p) else os.path.join(cwd, p))
    return out


def handle_pretool(data):
    tool = data.get("tool_name") or ""
    ti = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    sid = data.get("session_id")

    if tool == "Skill":
        if "approve-ghost" in json.dumps(ti, ensure_ascii=False):
            deny("deck-kit：/approve-ghost 只能由使用者親自輸入，AI 不能代為執行。")
        return

    if tool in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        path = ti.get("file_path") or ti.get("notebook_path") or ""
        if not path:
            return
        if in_approval_dir(path, cwd):
            deny("deck-kit：.deck/ 內的核准紀錄與快照只能由使用者輸入 /approve-ghost 產生，AI 不能直接寫入。")
        if path.lower().endswith(PPTX_EXT):
            p = path if os.path.isabs(path) else os.path.join(cwd, path)
            check_gate(find_deck_dir_up(os.path.dirname(p)), sid, "要寫入 " + os.path.basename(path))
        return

    if tool in ("Bash", "PowerShell"):
        cmd = ti.get("command") or ""
        if not cmd:
            return
        if calls_gate(cmd):
            deny("deck-kit：不能以指令直接呼叫關卡腳本。核准只能由使用者輸入 /approve-ghost。")
        if modifies_approval(cmd):
            deny("deck-kit：核准紀錄與快照只能由使用者輸入 /approve-ghost 產生，AI 不能修改。")
        ecwd = effective_cwd(cmd, cwd)
        if bash_writes_pptx(cmd, ecwd):
            paths = pptx_paths_in(cmd, ecwd)
            start = os.path.dirname(paths[-1]) if paths else ecwd
            deck_dir = find_deck_dir_up(start) or find_deck_dir_up(ecwd)
            for p in scripts_in(cmd, ecwd):
                deck_dir = deck_dir or find_deck_dir_up(os.path.dirname(p))
            check_gate(deck_dir, sid, "要執行會產生或修改 pptx 的指令")
        return


# ---------------------------------------------------------------- 進入點

def selftest():
    print("deck-kit gate OK：Python {}".format(sys.version.split()[0]))
    return 0


def main():
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    raw = sys.stdin.read()
    if not raw.strip():
        return
    data = json.loads(raw)
    ev = data.get("hook_event_name")
    if ev == "PreToolUse":
        handle_pretool(data)
    elif ev == "UserPromptExpansion":
        name = data.get("command_name") or ""
        if data.get("expansion_type", "slash_command") == "slash_command" and re.search(
            r"(^|:)approve-ghost$", name
        ):
            handle_approve(data, data.get("command_args"), "UserPromptExpansion")
    elif ev == "UserPromptSubmit":
        prompt = (data.get("prompt") or "").strip()
        first = prompt.splitlines()[0] if prompt else ""
        m = APPROVE_PROMPT_RE.match(first)
        if m:
            handle_approve(data, m.group(1), "UserPromptSubmit")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # 關卡本身出錯時放行，並把原因寫到 stderr
        sys.stderr.write("deck-kit gate 錯誤（已放行）：{}\n".format(e))
        sys.exit(0)
