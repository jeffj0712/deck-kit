# 簡報審稿台（deck-kit 桌面應用）

deck-kit 流程的獨立桌面應用。提問逐題回答，投影片可以圈選後寫評語，核准用按鈕完成。流程規則與關卡沿用 `../plugins/deck-kit`，沒有另外寫一套。

## 在 Mac 上執行

需要 Node.js 22.12 以上、Git、Python 3。

```bash
git clone -b app/desktop https://github.com/jeffj0712/deck-kit.git
cd deck-kit/app
npm install
npm start
```

第一次 `npm start` 會先下載 Electron，需要等一下。已經有這個 repo 時，改用 `git fetch && git switch app/desktop`。

`npm run dist` 會在 `dist/` 產生可安裝的 dmg。目前沒有 Apple 開發者簽章，只適合在自己的電腦使用。

## 第一次使用

1. 在「連線設定」選擇連線方式：
   - **Claude 官方 API**：填 Claude Console 的 API key。
   - **公司提供的 API**：填 base_url、API key、模型名稱。
2. 按「測試連線」。成功後按「儲存」。
3. 在同一頁的「電腦環境」，依提示安裝缺少的 Python 套件。完稿縮圖另外需要 LibreOffice；沒有時以線框顯示。

公司的端點必須支援 Claude 格式（`/v1/messages`）。只支援 OpenAI 格式（`/v1/chat/completions`）的端點目前不能用，測試連線會直接說明。

## 金鑰與資料

- API key 用作業系統的憑證保護機制加密後，存在這台電腦的應用資料夾；沒有憑證庫的電腦只保留到關閉為止。
- 更換網址或連線方式時必須重填金鑰，測試連線也一樣，避免送到別的端點。沒有加密的 http 網址要先確認才會送出。
- AI 執行時會讀取簡報資料夾的內容，並送到你設定的端點。
- 對話紀錄與未送出的評語存在應用資料夾，不會寫進簡報資料夾。
- 回答過的問題存在簡報資料夾裡的 `.deck/qa.json`。把整個資料夾交給別人時，對方也看得到。
- Brief、故事線、ghost deck 與 pptx 的版本紀錄存在簡報資料夾裡的 `.deck/versions/`（隱藏資料夾），每個檔案保留最近 10 版，同意過的版本另外保留。
- `.deck/app.json` 是這份簡報的識別碼。資料夾改名或搬移後重新開啟，會用它接回原本的對話與進度；複製出來的資料夾會當成另一份簡報。
- AI 要執行指令時會先徵求同意，卡片會列出完整指令與腳本內容。唯讀的 deck-kit 檢查腳本除外。同意後的指令以你的帳號權限執行，沒有沙箱。
- 卡片上「會碰到資料夾外或網路」的提示是依文字判斷，刻意隱藏的寫法看不出來，仍要自己看過內容。
- 在 Mac 與 Linux，AI 執行的指令拿不到環境變數裡的 API key。同意惡意指令時，它仍可能從 AI 引擎的程序或其他地方找到金鑰。Windows 目前沒有這項處理。
- ghost deck 的核准紀錄存在應用資料夾。簡報資料夾裡的 `.deck/approved.json` 只供 plugin 使用，應用不採信。AI 的指令在核准前產生的 pptx 會移到 `.deck/未核准`，並在畫面上方提醒，可以放回。原有的檔案被改寫時只提醒，不移動。
- 引擎的自動記憶已關閉，不同簡報不會共用記憶。

## 開發

```bash
npm test     # 用模擬的 API 測試，不需要金鑰
```

| 檔案 | 內容 |
|---|---|
| `src/main.js` | 視窗、設定、金鑰、檔案 |
| `src/engine.js` | 接 Claude Agent SDK，提供提問與審閱工具、權限控管 |
| `src/command.js` | 同意卡片的內容：腳本、資料夾外與網路的提示 |
| `src/qa.js` | 問答與評語紀錄 |
| `src/versions.js` | 版本紀錄與還原 |
| `src/connection.js` | 端點檢查、傳給 AI 的環境變數 |
| `src/deck.js`、`py/` | 讀取簡報狀態、投影片物件位置、核准 |
| `src/ui/` | 畫面 |
