# PPTSD：簡報製作與審稿

PPTSD 是製作簡報的桌面應用。它使用的流程叫 deck-kit，也可以單獨裝成 Claude Code plugin，所以 plugin 名稱與指令仍是 `deck-kit`。重點是一道 AI 無法自行跳過的關卡：ghost deck 沒有經過你親自核准，AI 就產生不出 pptx。

```
brief → 故事線 → ghost deck →【你親自核准】→ 樣板頁 → 量產 → 檢查 → 交付
```

## 選擇使用方式

| | 桌面應用「PPTSD」（開發中） | Claude Code plugin |
|---|---|---|
| 操作方式 | 逐題回答、在投影片上圈選寫評語、按鈕核准 | 在 Claude Code 對話中輸入指令 |
| 需要 | Claude API key，或公司提供的服務網址與 API key | Claude Code |
| 核准 ghost deck | 按「核准 ghost deck」 | 輸入 `/approve-ghost` |
| 說明 | [`app/README.md`](app/README.md) | 以下各節 |

兩者使用同一套流程規則與檢查腳本。核准紀錄分開保存：在 plugin 核准過的 ghost deck，改用桌面應用時要重新核准。

以下是 plugin 的說明。

## 安裝

需要：Claude Code（CLI 或 VS Code 擴充套件）、Python 3、`pip install python-pptx`。實際產生投影片仍由 pptx skill 負責，請一併安裝。

**VS Code 擴充套件**：在 Claude Code 面板輸入 `/plugins`（有 s）開啟 Manage plugins。
1. 到 **Marketplaces** 分頁，輸入 `jeffj0712/pptsd` 加入。
2. 到 **Plugins** 分頁，找到 `deck-kit`，按 **Install**，範圍選 **Install for you**。

VS Code 擴充套件不支援 `/plugin`（沒有 s），輸入後會出現「/plugin isn't available in this environment.」。

**Claude Code 桌面應用程式**：在本機工作階段按輸入框旁的 **+**，選 **Add plugins**（若顯示 **Plugins**，選 **Plugins > Browse plugins**）。也可以按側邊欄的 **Customize** 或 **Plugins**。桌面應用程式和終端機、VS Code 讀同一份設定，所以在任一處裝在使用者範圍，三處都能用。雲端工作階段、WSL 工作階段不會載入本機安裝的 plugin；SSH 工作階段可能不帶 hook，關卡不可靠。

**終端機**（任何環境都可用）：

```
claude plugin marketplace add jeffj0712/pptsd
claude plugin install deck-kit@jeffj-deck-kit
```

CLI 的互動對話裡，也可以輸入 `/plugin marketplace add jeffj0712/pptsd` 和 `/plugin install deck-kit@jeffj-deck-kit`。在同一台電腦上，用以上任一方式安裝到使用者範圍，終端機和 VS Code 都會套用。安裝後請開新對話，或在已開的對話輸入 `/reload-plugins`。

這個 repo 是私有的，同事需要有讀取權限，且電腦上的 git 已登入 GitHub（例如裝好 `gh` 並執行過 `gh auth login`）。

更新：終端機執行 `claude plugin marketplace update jeffj-deck-kit`，或在 VS Code `/plugins` 的 Marketplaces 分頁按重新整理。

## 使用方式

| 指令 | 用途 |
|---|---|
| `/deck [簡報資料夾] [任務說明]` | 啟動流程。例如 `/deck 徵審改善 把 docs/FSD.docx 做成給處長看的簡報` |
| `/approve-ghost [簡報資料夾]` | 審完 ghost deck 後核准。**只有你能輸入，AI 無法代為執行** |
| `/approval-diff [簡報資料夾]` | 核准失效時，列出核准後改了哪幾頁、哪些欄位。AI 也可以執行，不會改變核准狀態 |
| `/deck-diff 初稿.pptx 定稿.pptx` | 你改完定稿後，比對修改並建議回寫到用語對照表、圖表內容清單或 skill |

指令名稱沒有和其他指令衝突時可以直接打 `/deck`，否則請用完整名稱 `/deck-kit:deck`、`/deck-kit:approve-ghost`、`/deck-kit:approval-diff`、`/deck-kit:deck-diff`。

一份簡報一個資料夾，裡面會有：

```
徵審改善/
├── brief.md        會議要做的決定、聽眾、篇幅、凍結範圍、進場步驟、禁用字詞、用語白名單
├── storyline.md    一句話主張、SCQ、主線與子論點、時間分配
├── ghostdeck.md    每頁的標題、支撐點、圖表、資料來源、附錄頁
├── wording.tsv     （選用）只適用這份簡報的用語規則
├── .deck/          核准紀錄與核准當下的快照（由 hook 寫入，AI 不能修改）
├── 修正紀錄.md      /deck-diff 的結果
└── *.pptx
```

不同任務只是進場點不同，寫在 brief 的「進場步驟」：
- 完整製作：從步驟 1 開始。
- 美化既有簡報：從步驟 5 開始，凍結全部文字。沒有 ghostdeck.md 時，核准綁定 brief.md。
- 改給另一群聽眾：從步驟 1 開始，凍結結論與數字。

## 製作版與發布版

`finalize_deck.py` 從完成稿輸出兩種版本，原檔不動：

- **製作版**：保留「待補」、內部標示、「AI 生成」等標記，只把 `{ref:代號}` 換成實際頁碼。
- **發布版**：把製作標記移到講者備註，移除 brief 指定的內部來源字樣。先列出會移走的內容，你確認後 AI 才帶確認碼輸出；簡報或設定一改，確認碼就失效。

發布版不會自動做的事：填補「待補」的內容、改寫句子裡的標記（會列出請你改）、處理母片上的標示、刪除 PowerPoint 註解。仍含「簡報不得出現的字詞」時不會輸出。移出的標記留在講者備註裡，寄出 pptx 前請刪除備註或改給 PDF。

## 關卡怎麼運作

- **核准**：你輸入 `/approve-ghost` 時，`UserPromptExpansion` hook（備援：`UserPromptSubmit`）把 ghostdeck.md 的 SHA-256 寫進 `.deck/approved.json`，並把當下內容存成 `.deck/approved-snapshot.md`。這兩個事件只由使用者輸入觸發。`approve-ghost` skill 也設了 `disable-model-invocation`，AI 不能自己呼叫。
- **攔截**：`PreToolUse` hook 檢查 Write、Edit、Bash、PowerShell。只擋有明確寫入動作的操作：

  | 會進入核准檢查 | 直接放行 |
  |---|---|
  | 用 Write／Edit 寫入 .pptx | 讀取 .pptx |
  | python-pptx 加上 `.save(` | 只匯入 python-pptx 讀文字、數頁數 |
  | pptxgenjs 加上 `writeFile(`、`write(` 或 `.stream(` | 只 require pptxgenjs、查版本、安裝套件 |
  | html2pptx、pack.py、replace.py、rearrange.py、`--convert-to pptx` | markitdown、轉成 PDF |
  | `finalize_deck.py ⋯ --write` | deck-kit 的其他檢查、匯出、縮圖腳本 |

  被執行的 .js／.py 腳本，連同它從同資料夾匯入的模組，用同一套規則檢查。
- **核准失效**：核准後再改 ghostdeck.md，雜湊值不符，核准就失效。擋下的訊息會列出改了哪幾頁、哪些欄位。只動資料來源、備註、代號時，看過差異後輸入 `/approve-ghost` 即可，不必重審整份。
- **在簡報資料夾外寫入 pptx**：會被擋，請從簡報資料夾執行，或把輸出路徑放在簡報資料夾內。
- **防自行核准**：AI 直接寫 `.deck/` 內的檔案、以指令呼叫關卡腳本、或用 Skill 工具執行 approve-ghost，都會被擋下。

### 已知限制

- 攔截靠比對指令和腳本內容，換一種沒有列入的 pptx 產生方式就攔不到。新增方式請加到 `scripts/gate.py` 的 `ALWAYS_WRITE_MARKERS` 或 `LIB_WRITE_RULES`。
- 同一段程式讀 pptx，又用 `.save(` 存其他檔案（例如用 Pillow 存縮圖），仍會被當成寫入。審稿請用 `export_deck.py`，縮圖請用 `render_deck.py`。
- 防的是 AI「習慣性跳過確認」，不是蓄意破解。AI 若刻意用混淆過的指令自行計算雜湊並寫檔，仍有可能繞過。
- 關卡腳本出錯（例如沒有 Python 3）時會放行，避免卡住整個 Claude Code。`/deck` 開始時會先自我檢查。
- Hook 透過 `sh` 執行。Windows 請安裝 Git for Windows（內含 Git Bash），否則關卡不會運作（hook 設了 `onFailure: continue`，失敗時放行，不會卡住其他操作）。
- 請在 VS Code 擴充套件和 CLI 各實測一次：故意要 AI「直接幫我做簡報」，確認會被擋下。

## 檢查腳本

都在 `plugins/deck-kit/scripts/`，只用標準函式庫與 python-pptx。縮圖另外需要 LibreOffice，以及 Poppler 或 PyMuPDF；沒有時會提示，其他檢查照常執行。

| 腳本 | 用途 |
|---|---|
| `check_ghostdeck.py ghostdeck.md` | 欄位齊全、標題是否為主張、支撐點 2～5 個、每頁對到故事線節點、每條主線有正文頁、頁面引用、圖檔是否存在、時間分配、用語標記、標題串讀 |
| `approval_diff.py 簡報資料夾` | 核准後的實質與非實質變更 |
| `check_deck.py 簡報.pptx` | 正文頁的字數、內容元素數、內容面積占比、最小字級；全部頁面的用語、禁用字詞、頁面引用；時間分配 |
| `check_overflow.py 簡報.pptx` | 估算文字溢出與重疊，列出頁碼與位置 |
| `render_deck.py 簡報.pptx` | 每頁縮圖、每 6 頁一張拼圖，加上溢出檢查 |
| `export_deck.py 簡報.pptx` | 匯出文字與縮圖到暫存目錄，供審稿者閱讀 |
| `finalize_deck.py 簡報.pptx --edition 製作版／發布版` | 輸出製作版或發布版 |
| `check_deck.py --calibrate 好簡報1.pptx 好簡報2.pptx ...` | 用你滿意的簡報算出各指標分布，據此改寫門檻 |
| `diff_deck.py 初稿.pptx 定稿.pptx` | 結構、標題、逐句修改、密度變化、用語替換候選 |

## 維護（給 plugin 維護者）

參考資料放在 `plugins/deck-kit/reference/`，跟著 plugin 版本一起更新：

| 檔案 | 內容 | 怎麼更新 |
|---|---|---|
| `wording.tsv` | 台灣商業用語對照表（大陸用語、翻譯腔、口語、空話） | 從 `/deck-diff` 的建議中挑選採納，一列一條，Tab 分隔；樣式以 `re:` 開頭表示正規表示式 |
| `thresholds.json` | 密度門檻（目前是暫定值） | 用 `check_deck.py --calibrate` 跑 5～10 份滿意的簡報後改寫，並把 `_calibrated` 設為 `true` |
| `chart-content.md` | 各類圖表的必填內容（初版） | 換成你實際常用的頁型，補上範例頁 |

改完後把 `plugins/deck-kit/.claude-plugin/plugin.json` 的 `version` 加一版再推送，同事更新 marketplace 後就會拿到新版本。

推送前先跑測試與格式檢查，並更新 `CHANGELOG.md`：

```
python3 -m unittest discover -s tests
claude plugin validate ./plugins/deck-kit
claude plugin validate .
```

## 結構

```
app/                                 桌面應用，說明見 app/README.md
.claude-plugin/marketplace.json      marketplace 定義
plugins/deck-kit/
├── .claude-plugin/plugin.json
├── skills/
│   ├── deck/                        /deck：流程入口與方法論
│   │   ├── SKILL.md
│   │   ├── modules/                 三個模組：brief 與故事線、ghost deck 規格、檢查問題集
│   │   └── templates/               brief.md、storyline.md、ghostdeck.md
│   ├── approve-ghost/SKILL.md       /approve-ghost
│   ├── approval-diff/SKILL.md       /approval-diff
│   └── deck-diff/SKILL.md           /deck-diff
├── agents/deck-reviewer.md          獨立審稿 subagent
├── hooks/hooks.json                 關卡
├── scripts/                         關卡與檢查腳本
└── reference/                       用語對照表、密度門檻、圖表內容清單
tests/                               關卡與工具的測試
CHANGELOG.md
```
