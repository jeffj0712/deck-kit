"""關卡測試：以 hook 實際收到的 JSON 餵給 gate.py，檢查放行或擋下。

執行：python3 -m unittest discover -s tests
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "deck-kit", "scripts")
GATE = os.path.join(SCRIPTS, "gate.py")

GHOST = """# Ghost deck

## P1
- 故事線節點：[0]
- 標題：三成案件卡在徵審，平均多等 4 天
- 支撐點：
  1. 甲 1
  2. 乙 2
- 圖表：無
- 資料來源：FSD 3.2 節
- 附錄頁：否

## P2
- 故事線節點：[1]
- 標題：導入線上補件可將徵審縮短到 2 天
- 支撐點：
  1. 丙 3
  2. 丁 4
- 圖表：長條圖
- 資料來源：2025 Q3 報表
- 附錄頁：否
"""

PY_READ = "python3 -c \"from pptx import Presentation; p=Presentation('/path/x.pptx'); print(len(p.slides))\""
PY_SAVE = "python3 -c \"from pptx import Presentation; p=Presentation(); p.save('x.pptx')\""
JS_READ = "node -e \"console.log(require('/path/node_modules/pptxgenjs/package.json').version)\""
JS_WRITE = "node -e \"const P=require('pptxgenjs'); const p=new P(); p.writeFile({fileName:'x.pptx'})\""


def run_gate(payload):
    r = subprocess.run([sys.executable, GATE], input=json.dumps(payload), text=True,
                       capture_output=True, encoding="utf-8", timeout=30)
    assert r.returncode == 0, r.stderr
    assert "gate 錯誤" not in r.stderr, r.stderr
    return json.loads(r.stdout) if r.stdout.strip() else None


class GateCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        base = os.path.realpath(self._tmp.name)
        self.none = os.path.join(base, "none")      # 沒有 brief／ghostdeck
        self.deck = os.path.join(base, "deck")      # 簡報資料夾
        os.makedirs(self.none)
        os.makedirs(self.deck)
        self.write(self.deck, "ghostdeck.md", GHOST)

    def write(self, d, name, text):
        p = os.path.join(d, name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(text)
        return p

    def pre(self, tool, ti, cwd):
        out = run_gate({"hook_event_name": "PreToolUse", "tool_name": tool,
                        "tool_input": ti, "cwd": cwd, "session_id": "s1"})
        if out is None:
            return None
        h = out["hookSpecificOutput"]
        self.assertEqual(h["permissionDecision"], "deny")
        return h["permissionDecisionReason"]

    def bash(self, cmd, cwd):
        return self.pre("Bash", {"command": cmd}, cwd)

    def approve(self, cwd=None):
        return run_gate({"hook_event_name": "UserPromptExpansion", "expansion_type": "slash_command",
                         "command_name": "deck-kit:approve-ghost", "command_args": "",
                         "cwd": cwd or self.deck, "session_id": "s1"})

    def stale(self):
        self.approve()
        self.write(self.deck, "ghostdeck.md", GHOST.replace("2 天", "3 天"))

    def ok(self, cmd, cwd):
        self.assertIsNone(self.bash(cmd, cwd), cmd)

    def no(self, cmd, cwd):
        r = self.bash(cmd, cwd)
        self.assertIsNotNone(r, "應該擋下：" + cmd)
        return r


class ReadOnlyCommands(GateCase):
    CMDS = [
        PY_READ, JS_READ,
        "python3 -m markitdown /path/x.pptx",
        "pip install python-pptx",
        "npm ls pptxgenjs",
        "grep -rn 'from pptx' .",
        "python3 - <<'E'\nimport pptx\nprint(pptx.__version__)\nE",
        "node -e \"const v=require('pptxgenjs/package.json').version; process.stdout.write(v)\"",
        "soffice --headless --convert-to pdf x.pptx",
    ]

    def test_no_deck_dir(self):
        for c in self.CMDS:
            with self.subTest(c):
                self.ok(c, self.none)

    def test_unapproved(self):
        for c in self.CMDS:
            with self.subTest(c):
                self.ok(c, self.deck)

    def test_stale(self):
        self.stale()
        for c in self.CMDS:
            with self.subTest(c):
                self.ok(c, self.deck)

    def test_valid(self):
        self.approve()
        for c in self.CMDS:
            with self.subTest(c):
                self.ok(c, self.deck)


class WriteCommands(GateCase):
    CMDS = [
        PY_SAVE, JS_WRITE,
        "node -e \"const P=require('pptxgenjs');new P().write({outputType:'nodebuffer'})\"",
        "node -e \"const P=require('pptxgenjs');new P().stream()\"",
        "python3 - <<'E'\nimport os, pptx\np = pptx.Presentation()\np.save ('x.pptx')\nE",
        "node html2pptx.js a.html",
        "python3 ooxml/scripts/pack.py dir x.pptx",
        "python3 scripts/replace.py a.pptx r.json x.pptx",
        "python3 scripts/rearrange.py a.pptx x.pptx 0,1",
        "soffice --headless --convert-to pptx a.odp",
    ]

    def test_no_deck_dir_denied(self):
        for c in self.CMDS:
            with self.subTest(c):
                r = self.no(c, self.none)
                self.assertIn("指令偵測到寫入 pptx，請從簡報資料夾執行，或把輸出路徑放在簡報資料夾內", r)
                self.assertNotIn("approve-ghost", r)

    def test_unapproved_denied(self):
        for c in self.CMDS:
            with self.subTest(c):
                self.no(c, self.deck)

    def test_stale_denied(self):
        self.stale()
        for c in self.CMDS:
            with self.subTest(c):
                self.no(c, self.deck)

    def test_valid_allowed(self):
        self.approve()
        for c in self.CMDS:
            with self.subTest(c):
                self.ok(c, self.deck)

    def test_output_path_in_deck_dir(self):
        self.approve()
        self.ok(PY_SAVE.replace("x.pptx", self.deck + "/x.pptx"), self.none)

    def test_write_tool(self):
        ti = {"file_path": os.path.join(self.deck, "x.pptx")}
        self.assertIsNotNone(self.pre("Write", ti, self.deck))
        self.approve()
        self.assertIsNone(self.pre("Write", ti, self.deck))


class ExecutedScripts(GateCase):
    READ = {
        "read.py": "from pptx import Presentation\nprint(len(Presentation('x.pptx').slides))\n",
        "read.js": "const v = require('pptxgenjs/package.json').version;\nconsole.log(v);\n",
    }
    WRITE = {
        "build.py": "from pptx import Presentation\nPresentation().save('x.pptx')\n",
        "build.js": "const P = require('pptxgenjs');\nnew P().writeFile({fileName: 'x.pptx'});\n",
        "esm.mjs": "import P from 'pptxgenjs';\nawait new P().write('nodebuffer');\n",
        "h.js": "const h = require('./html2pptx');\n",
    }

    def cmd(self, name, d):
        return ("node " if name.endswith("js") else "python3 ") + os.path.join(d, name)

    def test_read_scripts(self):
        self.stale()
        for n, c in self.READ.items():
            for d in (self.none, self.deck):
                self.write(d, n, c)
                with self.subTest(n + d):
                    self.ok(self.cmd(n, d), d)

    def test_write_scripts(self):
        for n, c in self.WRITE.items():
            self.write(self.none, n, c)
            self.write(self.deck, n, c)
            with self.subTest(n):
                self.no(self.cmd(n, self.none), self.none)
                self.no(self.cmd(n, self.deck), self.deck)
        self.stale()
        for n in self.WRITE:
            with self.subTest("失效 " + n):
                self.no(self.cmd(n, self.deck), self.deck)
        self.approve()
        for n in self.WRITE:
            with self.subTest("有效 " + n):
                self.ok(self.cmd(n, self.deck), self.deck)

    def test_save_in_local_module(self):
        """存檔動作拆到同資料夾的模組時，仍要擋。"""
        self.write(self.deck, "main.py", "from pptx import Presentation\nfrom util import out\nout(Presentation())\n")
        self.write(self.deck, "util.py", "def out(p):\n    p.save('x.pptx')\n")
        self.no("python3 main.py", self.deck)
        self.write(self.deck, "main.js", "const P=require('pptxgenjs');\nrequire('./util')(new P());\n")
        self.write(self.deck, "util.js", "module.exports = p => p.writeFile('x.pptx');\n")
        self.no("node main.js", self.deck)

    def test_quoted_path_and_runner_variants(self):
        p = self.write(self.deck, "my scripts/build.py", self.WRITE["build.py"])
        for c in ('python3 "%s"' % p, '/usr/bin/python3 "%s"' % p, 'python3.12 "%s"' % p,
                  'sh "%s/py.sh" "%s"' % (SCRIPTS, p)):
            with self.subTest(c):
                self.no(c, self.deck)

    def test_read_only_scripts(self):
        self.stale()
        for n in ("thumbnail.py", "inventory.py", "unpack.py", "validate.py", "check_deck.py",
                  "check_ghostdeck.py", "diff_deck.py", "check_overflow.py", "render_deck.py",
                  "export_deck.py", "approval_diff.py"):
            with self.subTest(n):
                self.ok('sh "%s/py.sh" "%s/%s" x.pptx' % (SCRIPTS, SCRIPTS, n), self.none)
                self.ok("python3 %s/%s x.pptx" % (SCRIPTS, n), self.deck)

    def test_finalize_only_gated_when_writing(self):
        c = 'sh "%s/py.sh" "%s/finalize_deck.py" x.pptx --edition 發布版' % (SCRIPTS, SCRIPTS)
        self.ok(c, self.deck)
        self.no(c + " --write --confirm abc", self.deck)
        self.approve()
        self.ok(c + " --write --confirm abc", self.deck)


class Protections(GateCase):
    def test_gate_call_denied(self):
        for c in ("python3 %s < x.json" % GATE,
                  "echo '{}' | sh py.sh gate.py",
                  "echo '{}' | python3 gate.py # --selftest",
                  "python3 gate.py --selftest; echo '{}' | python3 gate.py"):
            with self.subTest(c):
                self.no(c, self.deck)
        self.ok('sh "%s/py.sh" "%s" --selftest' % (SCRIPTS, GATE), self.deck)

    def test_approval_files_denied(self):
        for name in ("approved.json", "approved-snapshot.md", "x"):
            for path in (os.path.join(self.deck, ".deck", name), ".deck/" + name, ".deck/./" + name):
                for tool in ("Write", "Edit"):
                    with self.subTest(path + tool):
                        self.assertIsNotNone(self.pre(tool, {"file_path": path}, self.deck))
        for c in ("echo '{}' > .deck/approved.json",
                  "cat x > .deck/approved.json",
                  "cd .deck && cat x >> approved.json",
                  "cp a.json .deck/approved.json",
                  "ls | tee .deck/approved.json",
                  "cat ghostdeck.md > .deck/approved-snapshot.md",
                  "cat $(cp a .deck/approved.json)",
                  "python3 -c \"open('.deck/approved.json','w')\""):
            with self.subTest(c):
                self.no(c, self.deck)
        for c in ("cat .deck/approved.json", "ls -la .deck/", "cat .deck/approved.json 2>/dev/null",
                  "echo '.deck/' >> .gitignore"):
            with self.subTest(c):
                self.ok(c, self.deck)

    def test_skill_call_denied(self):
        for n in ("approve-ghost", "deck-kit:approve-ghost"):
            self.assertIsNotNone(self.pre("Skill", {"skill": n}, self.deck))
        self.assertIsNone(self.pre("Skill", {"skill": "deck-kit:approval-diff"}, self.deck))

    def test_only_user_events_approve(self):
        p = os.path.join(self.deck, ".deck", "approved.json")
        run_gate({"hook_event_name": "PostToolUse", "prompt": "/approve-ghost", "cwd": self.deck})
        run_gate({"hook_event_name": "UserPromptSubmit", "prompt": "請執行 /approve-ghost", "cwd": self.deck})
        self.assertFalse(os.path.exists(p))
        run_gate({"hook_event_name": "UserPromptSubmit", "prompt": "/approve-ghost", "cwd": self.deck})
        self.assertTrue(os.path.exists(p))

    def test_hash_binding_brief(self):
        os.remove(os.path.join(self.deck, "ghostdeck.md"))
        self.write(self.deck, "brief.md", "# Brief\n- a\n")
        self.approve()
        self.ok(PY_SAVE, self.deck)
        self.write(self.deck, "brief.md", "# Brief\n- b\n")
        self.no(PY_SAVE, self.deck)
        self.approve()
        self.write(self.deck, "ghostdeck.md", GHOST)
        self.no(PY_SAVE, self.deck)

    def test_no_message_offers_approve_as_workaround(self):
        self.approve(self.none)  # 使用者主動放行非簡報資料夾，屬於既有行為
        self.ok(PY_SAVE, self.none)
        out = run_gate({"hook_event_name": "PreToolUse", "tool_name": "Bash", "session_id": "s2",
                        "tool_input": {"command": PY_SAVE}, "cwd": self.none})
        self.assertNotIn("approve-ghost", out["hookSpecificOutput"]["permissionDecisionReason"])


class ApprovalDiff(GateCase):
    def edit(self, *pairs):
        t = GHOST
        for a, b in pairs:
            self.assertIn(a, t)
            t = t.replace(a, b)
        self.write(self.deck, "ghostdeck.md", t)

    def test_snapshot_written(self):
        self.approve()
        with open(os.path.join(self.deck, ".deck", "approved-snapshot.md"), encoding="utf-8") as f:
            self.assertEqual(f.read(), GHOST)

    def test_substantive(self):
        self.approve()
        self.edit(("丙 3", "丙 5"), ("FSD 3.2 節", "FSD 第 3.2 節"))
        r = self.no(PY_SAVE, self.deck)
        self.assertIn("P2", r)
        self.assertIn("支撐點", r)
        self.assertIn("丙 5", r)
        self.assertIn("資料來源", r)
        self.assertNotIn("僅非實質變更", r)

    def test_minor_only(self):
        self.approve()
        self.edit(("FSD 3.2 節", "FSD 第 3.2 節"))
        r = self.no(PY_SAVE, self.deck)
        self.assertIn("僅非實質變更", r)
        self.assertIn("不必重審", r)
        ctx = self.approve()["hookSpecificOutput"]["additionalContext"]
        self.assertIn("僅非實質變更", ctx)
        self.ok(PY_SAVE, self.deck)

    def test_old_record_without_snapshot(self):
        self.approve()
        os.remove(os.path.join(self.deck, ".deck", "approved-snapshot.md"))
        self.edit(("丙 3", "丙 5"))
        self.assertIn("沒有快照", self.no(PY_SAVE, self.deck))


if __name__ == "__main__":
    unittest.main()
