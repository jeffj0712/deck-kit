---
name: approve-ghost
description: 使用者核准 ghost deck。只能由使用者親自輸入，AI 不得自行執行。
argument-hint: "[簡報資料夾]"
disable-model-invocation: true
---

使用者剛輸入了 `/approve-ghost $ARGUMENTS`，核准目前的 ghost deck。

核准紀錄與當下內容的快照已經由 hook 寫進簡報資料夾的 `.deck/`，綁定當下 `ghostdeck.md` 的雜湊值（沒有 ghostdeck.md 時綁定 `brief.md`）。系統提示中有一段以 `[deck-kit]` 開頭的訊息說明核准結果。

請做以下事情：

1. 用一句話告訴使用者核准了哪個檔案。如果找不到 `[deck-kit]` 訊息，代表 hook 沒有執行，請告訴使用者關卡可能沒有生效（例如沒有安裝 Python 3），並停下來，不要繼續製作。
2. 如果訊息提到仍有「待補」，提醒使用者這些項目會在樣板頁以「待補」標示。
3. 訊息說這是「僅非實質變更」的再核准時，從原本中斷的地方繼續，不必重做已完成的頁面。否則依 `/deck` 流程進入步驟 5：先做 1～2 頁樣板頁給使用者確認密度和語氣；已經量產過的，只重做訊息列出的頁面。
4. 之後若需要修改 `ghostdeck.md`，先說明要改什麼。改完核准會失效，用 `/approval-diff` 列出差異，再請使用者重新輸入 `/approve-ghost`。

不要建立、修改或刪除 `.deck/` 底下的任何檔案。
