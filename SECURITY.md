# 安全說明 / Security

## 回報漏洞

請不要開公開的 issue。到這個 repo 的 **Security** 分頁按 **[Report a vulnerability](https://github.com/jeffj0712/pptsd/security/advisories/new)**，寫下版本、重現步驟與影響。這是個人維護的專案，會盡快回覆，但沒有固定時限。只有最新版會修正。

## 桌面應用如何處理金鑰與資料

- **金鑰**：用作業系統的憑證保護機制加密，存在應用資料夾。沒有憑證庫的電腦只保留到應用關閉。更換網址時必須重填，避免送到別的端點。
- **送出的內容**：任務說明、你的回答與評語，以及 AI 從簡報資料夾讀到的檔案內容，會送到你設定的 AI 服務。開始前的畫面會列出服務網址與資料夾位置。
- **檔案存取**：AI 可以讀取整個簡報資料夾並新增檔案。請不要把無關的機密檔案放在同一個資料夾。
- **執行指令**：AI 執行指令前會先問你，deck-kit 自己的檢查腳本除外。你可以選擇不再詢問，但看起來會碰到資料夾外或網路的指令仍會詢問。允許後以你的帳號權限執行，**沒有沙箱**。

## 已知限制

- 「會碰到資料夾外或網路」的提示依指令文字判斷，刻意隱藏的寫法看不出來。允許前請自己看過內容。
- Mac 與 Linux 會從指令的環境變數移除 API key，但惡意指令仍可能從其他地方取得。**Windows 目前沒有這項處理。**
- 簡報資料夾裡的 `.deck/` 含有問答與版本紀錄。把整個資料夾交給別人時，對方也看得到。
- plugin 的核准關卡用來防止 AI 習慣性跳過確認，不能防止蓄意繞過。

---

## Reporting a vulnerability

Please don't open a public issue. On this repository's **Security** tab, choose **[Report a vulnerability](https://github.com/jeffj0712/pptsd/security/advisories/new)** and include the version, steps to reproduce and impact. One person maintains this project, so there is no fixed response time. Only the latest version gets fixes.

## How the desktop app handles keys and data

- **API key**: encrypted with the operating system's credential protection and stored in the app's data folder. If the computer has no credential store, the key is kept only until you close the app. You must enter it again when you change the service URL.
- **What is sent**: your task, answers and comments, and the content of any file the AI reads in the deck folder, go to the AI service that you set up.
- **File access**: the AI can read the whole deck folder and add files to it. Keep unrelated confidential files out of that folder.
- **Commands**: the AI asks before it runs a command, except for deck-kit's own check scripts. You can turn off these prompts, but commands that seem to reach outside the folder or use the network still ask. Allowed commands run with your account's permissions and are **not sandboxed**.

## Known limits

- The warning that a command may reach outside the folder or use the network is based on the command's text, so it can miss hidden behavior. Read the command before you allow it.
- On Mac and Linux, the API key is removed from the environment of the commands that the AI runs, but a malicious command may still find it elsewhere. **Windows does not have this protection yet.**
- The `.deck/` folder inside a deck folder holds your answers and earlier versions. Anyone you give the whole folder to can read them.
- The plugin's approval gate stops the AI from skipping your review out of habit. It does not stop a deliberate bypass.
