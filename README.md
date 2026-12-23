# PPTSD

繁體中文 | [English](README.en.md)

**用 AI 做簡報，但每一步都由你核准。** PPTSD 是製作簡報的桌面應用：AI 先問清楚，再依序提出故事線與每頁的規劃，你同意了才開始做 pptx。要改哪裡，直接在投影片上圈起來寫評語。

![在投影片上圈選標題並寫評語](docs/images/zh-review.png)

> 目前是 0.1.0 測試版，還沒有安裝檔，要從原始碼執行。已在 Apple 晶片的 Mac 上試用過，Windows 尚未測試。

## 它怎麼運作

```
開工提問 → 故事線 → ghost deck →【你核准】→ 樣板頁 → 完稿
```

ghost deck 是只有標題、重點與圖表規劃的草稿。先確認內容，再處理版面，可以避免整份做完才發現方向不對。你核准 ghost deck 之前，應用會擋下 AI 產生 pptx 的動作。

| 1. 先回答問題 | 2. 確認每頁的規劃 | 3. 看 AI 改了什麼 |
|---|---|---|
| ![逐題回答開工前的問題](docs/images/zh-questions.png) | ![ghost deck 的標題、圖表與重點](docs/images/zh-ghostdeck.png) | ![每則評語的處理結果](docs/images/zh-results.png) |

- **評語逐則追蹤**：AI 修改後，每則評語都會標示改了、改了一部分，或沒有改與原因。
- **保留舊版本**：每一輪自動存版本，每個檔案保留最近 10 版，可以還原，也能和舊版並排比較。
- **沒有資料就標「待補」**：核准與匯出前會列出還缺資料的頁面。
- **吃得下現有素材**：Word、Excel 與舊 pptx 會自動轉成文字給 AI 讀。

畫面中的簡報是虛構範例，內容不是由真實 AI 產生。

## 安裝（Mac）

需要 [Node.js](https://nodejs.org/) 22.12 以上、Git 與 Python 3。投影片預覽另外需要 [LibreOffice](https://www.libreoffice.org/)，沒有時以線框顯示。

```bash
git clone https://github.com/jeffj0712/pptsd.git
cd pptsd/app
npm install
npm start
```

開啟後到「設定」填入連線資料，按「測試連線」，再依「電腦環境」的提示安裝缺少的 Python 套件。完整說明見 [app/README.md](app/README.md)。

## 需要什麼 AI 帳號

- **Claude API key**：在 [Claude Console](https://platform.claude.com/) 申請，依用量計費。Claude Pro、Max 等訂閱方案不能用在這裡。
- **或公司提供的服務**：填服務網址、API key 與模型名稱。端點必須支援 Claude 格式（`/v1/messages`）。

## 你的資料

- 簡報與素材留在你的電腦。AI 執行時會讀取簡報資料夾，讀到的內容會送到你設定的 AI 服務。
- API key 由作業系統加密保存，不會寫進簡報資料夾。
- AI 要執行指令時會先問你，也可以選擇不再詢問。允許之後，指令以你的帳號權限執行，沒有沙箱。

細節與已知限制見 [SECURITY.md](SECURITY.md)。

## 在 Claude Code 裡使用

PPTSD 使用的流程叫 deck-kit，也可以單獨裝成 Claude Code plugin：

```
claude plugin marketplace add jeffj0712/pptsd
claude plugin install deck-kit@jeffj-deck-kit
```

用法見 [plugins/deck-kit/README.md](plugins/deck-kit/README.md)。

## 回報問題

請到 [Issues](https://github.com/jeffj0712/pptsd/issues) 回報，不要貼上 API key 或公司的簡報內容。安全漏洞請依 [SECURITY.md](SECURITY.md) 私下回報。變更紀錄見 [CHANGELOG.md](CHANGELOG.md)。

## 授權

這個 repo 的程式碼採用 [Apache License 2.0](LICENSE)。桌面應用使用的 Claude Agent SDK 屬於 Anthropic，依 [Anthropic 的條款](https://code.claude.com/docs/en/legal-and-compliance)使用，不在這份授權範圍內。

PPTSD 是獨立開發的專案，不是 Anthropic 或 Microsoft 的產品，也沒有獲得兩家公司的背書。
