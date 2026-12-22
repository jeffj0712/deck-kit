---
name: deck
description: 簡報製作流程（brief → 故事線 → ghost deck → 使用者核准 → 樣板頁 → 量產 → 檢查 → 交付）。使用者要做簡報、投影片、pptx、deck，或要把 FSD、規格書、報告、舊簡報轉成簡報、美化或改寫既有簡報時使用。在動用 pptx skill 產生任何投影片之前，一定要先走這個流程。
argument-hint: "[簡報資料夾] [任務說明]"
allowed-tools: Bash(sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" *)
---

# 簡報製作流程

使用者的任務說明：$ARGUMENTS

一條骨架，所有任務都走它，差別只在「從哪一步進場」和「什麼不能動」，兩者都寫在 brief。

| 步驟 | 產出 | 使用者要做的事 |
|---|---|---|
| 1. Brief | `brief.md` | 回答提問 |
| 2. 故事線 | `storyline.md` | 提供判斷 |
| 3. Ghost deck | `ghostdeck.md` | 審閱 |
| 4. 關卡 | `.deck/approved.json` | **親自輸入 `/approve-ghost`** |
| 5. 樣板頁 | 1～2 頁完成稿 | 確認密度與語氣 |
| 6. 量產 | 完整 pptx | 無 |
| 7. 檢查 | 檢查報告、審稿意見 | 無，AI 先自行修正 |
| 8. 交付 | pptx、變更摘要、待判斷清單 | 最終把關 |

做完後，使用者改完定稿交回時，用 `/deck-diff` 比對初稿與定稿。

## 開始前

1. 確認關卡可以運作：執行 `sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/gate.py" --selftest`。失敗就告訴使用者需要安裝 Python 3，關卡才擋得住。
2. 決定簡報資料夾：一份簡報一個資料夾。使用者有指定就用指定的；沒有就提議一個名稱並建立。原始文件放在同一個資料夾或註明路徑。
3. 資料夾裡沒有的範本，從 `${CLAUDE_PLUGIN_ROOT}/skills/deck/templates/` 複製 `brief.md`、`storyline.md`、`ghostdeck.md` 進去。已經存在的檔案不要覆蓋。
4. 讀 brief 的「進場步驟」決定從哪一步開始。brief 還沒填，就從步驟 1 開始。

## 各步驟

**步驟 1～2**：讀 `${CLAUDE_PLUGIN_ROOT}/skills/deck/modules/01-brief-storyline.md`，照裡面的提問清單問使用者。先讀完素材再問，問題要具體。

**步驟 3**：讀 `${CLAUDE_PLUGIN_ROOT}/skills/deck/modules/02-ghostdeck-spec.md` 和 `${CLAUDE_PLUGIN_ROOT}/reference/chart-content.md`，寫 `ghostdeck.md`。寫完執行：

```
sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/check_ghostdeck.py" <簡報資料夾>/ghostdeck.md
```

修正錯誤，再用 `${CLAUDE_PLUGIN_ROOT}/skills/deck/modules/03-review-questions.md` 的問題自我檢查。交給使用者時附上：標題串讀、「待補」清單、移到附錄的頁面、你自己找到的結構疑慮。

**步驟 4（關卡）**：請使用者審閱 `ghostdeck.md`，滿意後輸入 `/approve-ghost`。然後停下來等。
- 只有使用者能核准。不要自己執行 `/approve-ghost`，不要建立或修改 `.deck/` 底下的檔案，不要換別的方式產生 pptx 來繞過關卡。
- 核准紀錄綁定 `ghostdeck.md` 的雜湊值。核准後再改 `ghostdeck.md`，核准就失效。執行 `/approval-diff` 列出改了哪幾頁、哪些欄位，再請使用者重新核准。
- 進場步驟是 5 的任務（例如美化），沒有 ghostdeck.md 時，核准綁定的是 `brief.md`。

**步驟 5**：先做 1～2 頁有代表性的樣板頁（用 pptx skill 產生），執行下方的密度與用語檢查，再請使用者確認密度和語氣。使用者同意後才量產。

**步驟 6～7**：量產全部頁面，然後：
1. 執行密度與用語檢查，修正問題：
   ```
   sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/check_deck.py" <簡報.pptx>
   ```
2. 產生縮圖與拼圖，並檢查文字溢出與重疊；用 Read 逐張看拼圖，確認留白、對齊、溢出：
   ```
   sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/render_deck.py" <簡報.pptx>
   ```
   腳本說缺少轉檔工具時，把安裝方式轉告使用者，溢出檢查的結果照常處理。
3. 交給 `deck-reviewer` subagent 審稿。只給它 brief.md 和 pptx 的路徑，不要給製作過程。依意見修正，不同意的意見列進待判斷清單。

**步驟 8（交付）**：先輸出製作版（保留「待補」等標記，`{ref:代號}` 換成頁碼）：

```
sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/finalize_deck.py" <簡報.pptx> --edition 製作版 --write
```

使用者要對外或正式使用時，再輸出發布版：
1. 執行 `finalize_deck.py <簡報.pptx> --edition 發布版`，只會列清單。
2. 把清單**完整**給使用者看：移到備註的標記、移除的內部字樣、要人工改寫的句子、未解決的待補、AI 生成的圖。有 AI 生成的圖時，請使用者決定標示要「保留」或「移除」，加上 `--ai-label` 重新列清單。
3. 使用者同意後，才加上 `--write --confirm <確認碼>`。不要在使用者確認前自行帶入確認碼。待補的內容不要自行填值。

交付時附上：
- 變更摘要：相對於 ghost deck 改了什麼、為什麼。
- 待判斷清單：仍是「待補」或你沒把握的判斷、審稿意見中你沒採納的項目。
- 提醒使用者：改完定稿後交回，用 `/deck-diff 初稿.pptx 定稿.pptx` 記錄修改。
- 把初稿另存一份 `<檔名>_AI初稿.pptx`，供日後比對。

## 不變的規則

- 會議要做的決定是整份簡報的主軸。和這個決定無關的內容放附錄。
- 正文從嚴，附錄從寬：正文每頁只放支撐標題所需的資訊；細節、明細表、規格一律放附錄。
- 判斷、建議、立場、數字由使用者提供。不知道就寫「待補」，不要自行編寫。
- brief 的「凍結範圍」內的內容不能改。
- 引用其他頁一律寫 `{ref:代號}`，不要手寫頁碼。
- brief 的「簡報不得出現的字詞」只供檢查，不要把清單內容寫進投影片、備註、檔名或任何對外檔案。
- 用繁體中文和台灣商業用語。用語對照表在 `${CLAUDE_PLUGIN_ROOT}/reference/wording.tsv`。
