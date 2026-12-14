#!/usr/bin/env python3
"""deck-kit 的 ghost deck 核准關卡。

同一支腳本處理三種 hook 事件：

* UserPromptExpansion／UserPromptSubmit：使用者親自輸入 /approve-ghost 時，
  把 ghostdeck.md（沒有 ghostdeck 時用 brief.md）的雜湊值寫進 .deck/approved.json。
  這兩個事件只由使用者的輸入觸發，AI 無法自己核准。
* PreToolUse：AI 要產生或修改 .pptx 時，檢查核准紀錄存在且雜湊值與目前檔案一致；
  不一致就擋下。同時擋下 AI 直接改寫核准紀錄，或以 Bash 呼叫這支腳本。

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
GHOSTDECK = "ghostdeck.md"
BRIEF = "brief.md"
PPTX_EXT = (".pptx", ".potx", ".pptm")

# 指令本身含有這些字樣，視為「會產生或改寫 pptx」
CMD_WRITE_MARKERS = [
    r"pptxgenjs",
    r"python-pptx",
    r"\bfrom\s+pptx\b",
    r"\bimport\s+pptx\b",
    r"html2pptx",
    r"--convert-to\s+\"?pptx",
    r"\bpack\.py\b",
    r"\breplace\.py\b",
    r"\brearrange\.py\b",
]
# 被執行的腳本檔內容含有這些字樣，也視為會產生 pptx
SCRIPT_MARKERS = [
    r"pptxgenjs",
    r"\bfrom\s+pptx\b",
    r"\bimport\s+pptx\b",
    r"html2pptx",
]
# 只讀取 pptx 的已知腳本，不攔
READ_ONLY_SCRIPTS = {
    "thumbnail.py",
    "inventory.py",
    "unpack.py",
    "validate.py",
    "check_deck.py",
    "check_ghostdeck.py",
    "diff_deck.py",
}
SCRIPT_RUN_RE = re.compile(
    r"(?:^|[\s;&|(])(?:node|python3?|py(?:\s+-3)?|bun|deno(?:\s+run)?|tsx|ts-node)\s+"
    r"(?:-[^\s]+\s+)*[\"']?([^\s;&|\"']+\.(?:js|mjs|cjs|ts|py))"
)
APPROVE_PROMPT_RE = re.compile(r"^\s*/(?:deck-kit:)?approve-ghost(?:\s+(.*))?$")


# ---------------------------------------------------------------- 共用工具

def file_hash(path):
    with open(path, "rb") as f:
        data = f.read()
    data = data.replace(b"\r\n", b"\n")
    return hashlib.sha256(data).hexdigest()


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
    record = {
        "approved_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "session_id": session_id,
        "via": via,
    }
    gd = os.path.join(deck_dir, GHOSTDECK)
    br = os.path.join(deck_dir, BRIEF)
    if os.path.isfile(gd):
        record.update(kind="ghostdeck", target=GHOSTDECK, sha256=file_hash(gd))
    elif os.path.isfile(br):
        record.update(kind="brief", target=BRIEF, sha256=file_hash(br))
    else:
        record.update(kind="session", target=None, sha256=None)
    return record


def todo_count(deck_dir):
    gd = os.path.join(deck_dir, GHOSTDECK)
    if not os.path.isfile(gd):
        return 0
    with open(gd, encoding="utf-8", errors="replace") as f:
        return f.read().count("待補")


def handle_approve(data, args, via):
    cwd = data.get("cwd") or os.getcwd()
    deck_dir, err = resolve_approve_dir(cwd, args)
    if err:
        emit({"decision": "block", "reason": "deck-kit：" + err})
        sys.exit(0)
    record = build_approval(deck_dir, data.get("session_id"), via)
    os.makedirs(os.path.join(deck_dir, APPROVAL_DIR), exist_ok=True)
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

def check_gate(deck_dir, session_id, what):
    if deck_dir is None:
        deny(
            "deck-kit 關卡：{}，但找不到簡報工作資料夾（沒有 brief.md 或 ghostdeck.md）。"
            "請先用 /deck 走完 brief、故事線、ghost deck，再請使用者輸入 /approve-ghost 核准。"
            "如果這不是製作簡報（例如只是轉檔），請使用者輸入 /approve-ghost 放行本工作階段。"
            "不要自行繞過這道關卡。".format(what)
        )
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
                "請使用者審閱後重新輸入 /approve-ghost。".format(deck_dir)
            )
        if rec.get("session_id") and rec.get("session_id") != session_id:
            deny(
                "deck-kit 關卡：{} 的放行只適用於先前的工作階段。"
                "請使用者重新輸入 /approve-ghost。".format(deck_dir)
            )
        return
    target = rec.get("target") or GHOSTDECK
    path = os.path.join(deck_dir, target)
    if kind == "brief" and os.path.isfile(os.path.join(deck_dir, GHOSTDECK)):
        deny(
            "deck-kit 關卡：核准紀錄綁定的是 brief.md，但現在已有 ghostdeck.md。"
            "請使用者審閱 ghostdeck.md 後重新輸入 /approve-ghost。"
        )
    if not os.path.isfile(path) or file_hash(path) != rec.get("sha256"):
        deny(
            "deck-kit 關卡：{} 在核准後已變更（或已不存在），核准失效。"
            "請向使用者說明改了什麼，等使用者重新輸入 /approve-ghost。".format(path)
        )


def is_deck_dir_files(d):
    return any(os.path.isfile(os.path.join(d, n)) for n in (GHOSTDECK, BRIEF))


def touches_approval(text):
    return bool(re.search(r"\.deck[/\\]+approved\.json|approved\.json", text))


def effective_cwd(cmd, cwd):
    m = re.match(r"\s*cd\s+(?:/d\s+)?[\"']?([^\"'&;|]+?)[\"']?\s*(?:&&|;)", cmd)
    if m:
        d = m.group(1).strip()
        d = os.path.expanduser(d)
        return d if os.path.isabs(d) else os.path.join(cwd, d)
    return cwd


def script_writes_pptx(path):
    if os.path.basename(path) in READ_ONLY_SCRIPTS:
        return False
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            content = f.read(400_000)
    except OSError:
        return False
    return any(re.search(p, content) for p in SCRIPT_MARKERS)


def bash_writes_pptx(cmd, cwd):
    scripts = SCRIPT_RUN_RE.findall(cmd)
    scripts_base = {os.path.basename(s) for s in scripts}
    stripped = cmd
    for name in scripts_base & READ_ONLY_SCRIPTS:
        stripped = stripped.replace(name, "")
    if any(re.search(p, stripped) for p in CMD_WRITE_MARKERS):
        return True
    for s in scripts:
        p = os.path.expanduser(s)
        p = p if os.path.isabs(p) else os.path.join(cwd, p)
        if script_writes_pptx(p):
            return True
    return False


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
        norm = path.replace("\\", "/")
        if norm.endswith("/" + APPROVAL_DIR + "/" + APPROVAL_FILE) or norm == APPROVAL_DIR + "/" + APPROVAL_FILE:
            deny("deck-kit：核准紀錄只能由使用者輸入 /approve-ghost 產生，AI 不能直接寫入。")
        if norm.lower().endswith(PPTX_EXT):
            p = path if os.path.isabs(path) else os.path.join(cwd, path)
            check_gate(find_deck_dir_up(os.path.dirname(p)), sid, "要寫入 " + os.path.basename(path))
        return

    if tool in ("Bash", "PowerShell"):
        cmd = ti.get("command") or ""
        if not cmd:
            return
        if "gate.py" in cmd and "--selftest" not in cmd:
            deny("deck-kit：不能以指令直接呼叫關卡腳本。核准只能由使用者輸入 /approve-ghost。")
        if touches_approval(cmd) and not re.match(r"\s*(cat|type|ls|dir|Get-Content|head|more)\b", cmd):
            deny("deck-kit：核准紀錄只能由使用者輸入 /approve-ghost 產生，AI 不能修改。")
        ecwd = effective_cwd(cmd, cwd)
        if bash_writes_pptx(cmd, ecwd):
            paths = pptx_paths_in(cmd, ecwd)
            start = os.path.dirname(paths[-1]) if paths else ecwd
            deck_dir = find_deck_dir_up(start) or find_deck_dir_up(ecwd)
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
