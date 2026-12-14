# deck-kit：簡報製作工作流程 plugin

給 Claude Code 用的簡報製作流程。重點是一道 AI 無法自行跳過的關卡：ghost deck 沒有經過你親自核准，AI 就產生不出 pptx。

```
brief → 故事線 → ghost deck →【你輸入 /approve-ghost】→ 樣板頁 → 量產 → 檢查 → 交付
```

## 安裝

需要：Claude Code（CLI 或 VS Code 擴充套件）、Python 3、`pip install python-pptx`。實際產生投影片仍由 pptx skill 負責，請一併安裝。

**VS Code 擴充套件**：在 Claude Code 面板輸入 `/plugins`（有 s）開啟 Manage plugins。
1. 到 **Marketplaces** 分頁，輸入 `jeffj0712/deck-kit` 加入。
2. 到 **Plugins** 分頁，找到 `deck-kit`，按 **Install**，範圍選 **Install for you**。

VS Code 擴充套件不支援 `/plugin`（沒有 s），輸入後會出現「/plugin isn't available in this environment.」。

**Claude Code 桌面應用程式**：在本機工作階段按輸入框旁的 **+**，選 **Add plugins**（若顯示 **Plugins**，選 **Plugins > Browse plugins**）。也可以按側邊欄的 **Customize** 或 **Plugins**。桌面應用程式和終端機、VS Code 讀同一份設定，所以在任一處裝在使用者範圍，三處都能用。雲端工作階段、WSL 工作階段不會載入本機安裝的 plugin；SSH 工作階段可能不帶 hook，關卡不可靠。

**終端機**（任何環境都可用）：

```
claude plugin marketplace add jeffj0712/deck-kit
claude plugin install deck-kit@jeffj-deck-kit
```

CLI 的互動對話裡，也可以輸入 `/plugin marketplace add jeffj0712/deck-kit` 和 `/plugin install deck-kit@jeffj-deck-kit`。在同一台電腦上，用以上任一方式安裝到使用者範圍，終端機和 VS Code 都會套用。安裝後請開新對話，或在已開的對話輸入 `/reload-plugins`。

這個 repo 是私有的，同事需要有讀取權限，且電腦上的 git 已登入 GitHub（例如裝好 `gh` 並執行過 `gh auth login`）。

更新：終端機執行 `claude plugin marketplace update jeffj-deck-kit`，或在 VS Code `/plugins` 的 Marketplaces 分頁按重新整理。

## 使用方式

| 指令 | 用途 |
|---|---|
| `/deck [簡報資料夾] [任務說明]` | 啟動流程。例如 `/deck 徵審改善 把 docs/FSD.docx 做成給處長看的簡報` |
| `/approve-ghost [簡報資料夾]` | 審完 ghost deck 後核准。**只有你能輸入，AI 無法代為執行** |
| `/deck-diff 初稿.pptx 定稿.pptx` | 你改完定稿後，比對修改並建議回寫到用語對照表、版型庫或 skill |

指令名稱沒有和其他指令衝突時可以直接打 `/deck`，否則請用完整名稱 `/deck-kit:deck`、`/deck-kit:approve-ghost`、`/deck-kit:deck-diff`。

一份簡報一個資料夾，裡面會有：

```
徵審改善/
├── brief.md        會議要做的決定、聽眾、篇幅、凍結範圍、進場步驟
├── storyline.md    一句話主張、SCQ、主線與子論點
├── ghostdeck.md    每頁的標題、支撐點、圖表、版型、資料來源、附錄頁
├── .deck/approved.json   核准紀錄（由 hook 寫入，綁定 ghostdeck.md 的雜湊值）
├── 修正紀錄.md      /deck-diff 的結果
└── *.pptx
```

不同任務只是進場點不同，寫在 brief 的「進場步驟」：
- 完整製作：從步驟 1 開始。
- 美化既有簡報：從步驟 5 開始，凍結全部文字。沒有 ghostdeck.md 時，核准綁定 brief.md。
- 改給另一群聽眾：從步驟 1 開始，凍結結論與數字。

不是製作簡報、只是要轉檔或處理 pptx 時，關卡也會擋。這時在該資料夾輸入 `/approve-ghost`，就會放行這次工作階段。

## 關卡怎麼運作

- **核准**：你輸入 `/approve-ghost` 時，`UserPromptExpansion` hook（備援：`UserPromptSubmit`）把 ghostdeck.md 的 SHA-256 寫進 `.deck/approved.json`。這兩個事件只由使用者輸入觸發。`approve-ghost` skill 也設了 `disable-model-invocation`，AI 不能自己呼叫。
- **攔截**：`PreToolUse` hook 檢查 Write、Edit、Bash、PowerShell。凡是寫入 .pptx，或執行含 pptxgenjs、python-pptx、html2pptx 等字樣的指令或腳本，都要先有有效的核准紀錄。核准後再改 ghostdeck.md，雜湊值不符，核准就失效。
- **防自行核准**：AI 直接寫 `.deck/approved.json`、以指令呼叫關卡腳本、或用 Skill 工具執行 approve-ghost，都會被擋下。

### 已知限制

- 攔截靠比對指令和腳本內容的關鍵字，換一種沒有列入的 pptx 產生方式就攔不到。新增方式請加到 `scripts/gate.py` 的 `CMD_WRITE_MARKERS` 和 `SCRIPT_MARKERS`。
- 防的是 AI「習慣性跳過確認」，不是蓄意破解。AI 若刻意用混淆過的指令自行計算雜湊並寫檔，仍有可能繞過。
- 關卡腳本出錯（例如沒有 Python 3）時會放行，避免卡住整個 Claude Code。`/deck` 開始時會先自我檢查。
- Hook 透過 `sh` 執行。Windows 請安裝 Git for Windows（內含 Git Bash），否則關卡不會運作（hook 設了 `onFailure: continue`，失敗時放行，不會卡住其他操作）。
- 請在 VS Code 擴充套件和 CLI 各實測一次：故意要 AI「直接幫我做簡報」，確認會被擋下。

## 檢查腳本

都在 `plugins/deck-kit/scripts/`，只用標準函式庫與 python-pptx：

| 腳本 | 用途 |
|---|---|
| `check_ghostdeck.py ghostdeck.md` | 欄位齊全、標題是否為主張、支撐點 2～5 個、每頁對到故事線節點、每條主線有正文頁、用語標記、標題串讀 |
| `check_deck.py 簡報.pptx` | 正文頁的字數、內容元素數、內容面積占比、最小字級；全部頁面的用語標記 |
| `check_deck.py --calibrate 好簡報1.pptx 好簡報2.pptx ...` | 用你滿意的簡報算出各指標分布，據此改寫門檻 |
| `diff_deck.py 初稿.pptx 定稿.pptx` | 結構、標題、逐句修改、密度變化、用語替換候選 |

## 維護（給 plugin 維護者）

參考資料放在 `plugins/deck-kit/reference/`，跟著 plugin 版本一起更新：

| 檔案 | 內容 | 怎麼更新 |
|---|---|---|
| `wording.tsv` | 台灣商業用語對照表（大陸用語、翻譯腔、口語、空話） | 從 `/deck-diff` 的建議中挑選採納，一列一條，Tab 分隔；樣式以 `re:` 開頭表示正規表示式 |
| `thresholds.json` | 密度門檻（目前是暫定值） | 用 `check_deck.py --calibrate` 跑 5～10 份滿意的簡報後改寫，並把 `_calibrated` 設為 `true` |
| `layouts.md` | 版型庫（初版） | 換成你實際常用的頁型，補上範例頁 |

改完後把 `plugins/deck-kit/.claude-plugin/plugin.json` 的 `version` 加一版再推送，同事更新 marketplace 後就會拿到新版本。

推送前可以檢查格式：

```
claude plugin validate ./plugins/deck-kit
claude plugin validate .
```

## 結構

```
.claude-plugin/marketplace.json      marketplace 定義
plugins/deck-kit/
├── .claude-plugin/plugin.json
├── skills/
│   ├── deck/                        /deck：流程入口與方法論
│   │   ├── SKILL.md
│   │   ├── modules/                 三個模組：brief 與故事線、ghost deck 規格、檢查問題集
│   │   └── templates/               brief.md、storyline.md、ghostdeck.md
│   ├── approve-ghost/SKILL.md       /approve-ghost
│   └── deck-diff/SKILL.md           /deck-diff
├── agents/deck-reviewer.md          獨立審稿 subagent
├── hooks/hooks.json                 關卡
├── scripts/                         關卡與檢查腳本
└── reference/                       用語對照表、密度門檻、版型庫
```
