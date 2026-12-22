---
name: approval-diff
description: 列出 ghost deck 核准後改了哪幾頁、哪些欄位，並區分實質與非實質變更。核准失效、使用者想知道改了什麼時使用。唯讀。
argument-hint: "[簡報資料夾]"
allowed-tools: Bash(sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/approval_diff.py" *)
---

# 核准後改了什麼

參數：$ARGUMENTS（沒有指定時，用目前的簡報資料夾）

1. 執行：
   ```
   sh "${CLAUDE_PLUGIN_ROOT}/scripts/py.sh" "${CLAUDE_PLUGIN_ROOT}/scripts/approval_diff.py" <簡報資料夾>
   ```
2. 把結果原樣列給使用者，不要省略項目，也不要自行改判實質或非實質。
3. 說明下一步：
   - **僅非實質變更**：使用者看過清單後輸入 `/approve-ghost` 即可再核准，不必重審整份。
   - **有實質變更**：請使用者審閱列出的頁面，再輸入 `/approve-ghost`。沒有列出的頁面與核准時相同。

這個指令不會核准任何東西。只有使用者親自輸入 `/approve-ghost` 才算核准。
