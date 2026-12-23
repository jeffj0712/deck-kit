// AI 引擎：以 Claude Agent SDK 執行 deck-kit，並把提問、審稿、權限要求轉成介面事件。
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { Versions } from './versions.js'
import { reaches, scriptsIn } from './command.js'
import { Sources } from './sources.js'
import { Edits } from './edits.js'
import { Reading } from './reading.js'
import { NAME, T, Msg, List, Key, keep, zh } from './i18n.js'

const GUIDE = `
你在桌面應用「${NAME}」裡執行 deck-kit 簡報流程。使用者看到的是卡片與投影片畫面，不是終端機。以下規則優先於 deck-kit skill 裡的對應說明：

- 需要使用者回答時，一律呼叫 mcp__deck__ask_questions，一次把這個階段的問題問完。不要把問題寫在一般回覆裡。使用者過去的回答都存在 .deck/qa.json，問之前先確認沒有問過。每題附上素材依據（basis）與 2 到 4 個具體的建議答案；沒有合理選項的題目可以不附。
- 需要使用者審閱時，呼叫 mcp__deck__request_review。故事線寫完用 stage "storyline"；ghost deck 通過 check_ghostdeck.py 後用 "ghostdeck"；樣板頁用 "template"；完稿用 "final"。後兩者要給 pptx 的相對路徑。審閱時要使用者確認或選擇的事，逐題放進 questions 並附建議答案，不要寫在 note 裡；note 只放說明。建議答案中有一個和目前檔案內容相同時，把它填進 current，使用者選它就能和核准一起送出。
- 呼叫這兩個工具後，立刻結束這一輪，不要再做其他事。使用者的答案或評語會以下一則訊息送來。
- 使用者以畫面上的「核准」按鈕核准 ghost deck，不需要輸入 /approve-ghost，也不要請使用者輸入。核准後你會收到通知。
- 改過已核准的 ghost deck，或發現核准已失效時，直接呼叫 request_review（stage "ghostdeck"），note 說明改了哪幾頁。不要在一般回覆裡請使用者核准。對使用者說話時，不要提 /approve-ghost、/approval-diff、終端機、雜湊值、.deck 裡的檔案或腳本檔名，只說內容改了什麼、需要使用者做什麼。
- 收到評語時，只修改被點名的頁面與物件。改完再次呼叫 request_review，並在 results 逐則回報處理結果：id 填評語前的代號（例如 C3），一則都不能漏。只有真的改了檔案才能填「已修改」；不同意或做不到的填「沒有修改」並寫原因。內容改到別頁時，page 填現在的頁碼。
- 使用者直接改過的句子，以使用者的文字為準，不要改回來。與其他頁面不一致時，調整其他頁面或提出問題。
- Word、Excel 與舊 pptx 素材，應用會轉成文字放在 .deck/素材文字/。請直接讀那裡的檔案，不要自行寫程式擷取。要看舊 pptx 的版面時，執行 render_deck.py，再讀它產生的縮圖。
- 執行需要同意的指令時，description 用一句使用者看得懂的中文說明目的，例如「製作第 1 到 2 頁樣板頁」，不要寫程式術語。
- 目前工作目錄就是簡報資料夾，所有檔案都放在這裡。產生 pptx 時，把程式存成這個資料夾裡的 .py 檔，用 python-pptx 製作後再執行。
- 臨時程式、測試輸出與中間檔一律放在簡報資料夾裡的 .deck-tmp/（已經建好），例如 python3 .deck-tmp/dump.py。不要用 /tmp、$TMPDIR 或其他資料夾，也不要到上一層資料夾找檔案：碰到簡報資料夾以外的位置，每次都會跳出詢問打斷使用者。deck-kit 腳本自己產生的縮圖與匯出資料夾可以照常讀取。
- 製作 pptx 時，中文要指定中文字型：python-pptx 的 font.name 只設定英文字型，中文要另外在主題的 majorFont、minorFont 或每個 a:rPr 設定 a:ea，整份一致。使用者或範本沒有指定時用「微軟正黑體」。
- 整份簡報只用一個 pptx 檔名：樣板頁、量產、依評語修改都寫進同一個檔，直接覆寫，不要加版本號、另存新檔或自行備份；應用每輪都會自動存版本，使用者可以還原。使用者同意完稿後，「_製作版」與「_AI初稿」由應用產生，不要執行 finalize_deck.py --edition 製作版，也不要自己另存；「_發布版」照流程輸出，重做時覆寫。
- 使用者對「_製作版」寫評語或手動改過它時，先把這些修改帶回原本的工作檔，再改工作檔並重新送審，不要直接改製作版。
- 訊息提到使用者手動改過 pptx 時，以目前的檔案為底修改，不要重新產生而蓋掉使用者的修改。
- 使用者放進資料夾的原始素材只能讀取，不要改寫、改名或刪除。需要整理素材時另存新檔。
- 評語只有類型、沒有文字時，依類型和圈選位置判斷怎麼改；要用到素材沒有的數字或事實時標「待補」，不要自行編寫。
- 一般回覆保持簡短，用繁體中文與台灣商業用語。`

const QUESTIONS = z.array(z.object({
  id: z.string().describe('英文代號，同一組內不重複'),
  question: z.string(),
  basis: z.string().optional().describe('素材中讀到的依據，或說明素材沒有提到'),
  options: z.array(z.string()).max(5).optional().describe('建議答案'),
  multi: z.boolean().optional().describe('可以複選'),
  required: z.boolean().optional(),
  current: z.string().optional().describe('建議答案中，和目前檔案內容相同的那一個，文字要和 options 裡的完全一樣。使用者選它代表不用修改'),
  page: z.number().int().positive().optional().describe('這一題主要和哪一頁有關時，填現在的頁碼。使用者點到這一題時，畫面會跳到那一頁。和整份簡報有關時不填'),
}))

const RESULTS = z.array(z.object({
  id: z.string().describe('評語的代號，例如 C3'),
  status: z.enum(['已修改', '部分修改', '沒有修改', '需要使用者決定']),
  note: z.string().optional().describe('改了什麼。沒有修改或只改一部分時寫原因'),
  page: z.number().int().optional().describe('這則評語的內容現在在第幾頁'),
}))

/** 流程階段。store.step：0 開工提問，1 到 4 對應這裡，5 完成。 */
export const STAGES = ['storyline', 'ghostdeck', 'template', 'final']

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep'])
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

function real(p) {
  // 檔案可能還不存在：往上找到存在的那一層再還原
  let rest = [], cur = path.resolve(p)
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest) } catch { /* 還不存在 */ }
    const up = path.dirname(cur)
    if (up === cur) return path.resolve(p)
    rest.unshift(path.basename(cur)); cur = up
  }
}
const within = (p, root) => { const a = real(p), b = real(root); return a === b || a.startsWith(b + path.sep) }

/** 搜尋的樣式會不會找到資料夾外。回傳要詢問的位置；空字串代表只在資料夾內。 */
export function searchOutside(name, input, dir, allowed = []) {
  const ok = p => [dir, ...allowed].some(r => within(p, r)), base = path.resolve(dir, input.path || '.')
  if (!ok(base)) return base
  const g = String((name === 'Glob' ? input.pattern : input.glob) || '')
  if (/(^|[\\/{,])\.\.([\\/},]|$)|[{,]\s*([\\/~]|[A-Za-z]:)|^~/.test(g)) return g
  if (!path.isAbsolute(g) && !/^[A-Za-z]:[\\/]/.test(g)) return ''
  return ok(g.split(/[*?[{]/)[0] || '/') ? '' : g
}

/** AI 放臨時程式與中間檔的地方。不放在 .deck/：關卡不准 AI 寫入那裡。 */
export const SCRATCH = '.deck-tmp'
const SCRATCH_DAYS = 7
/** 系統的暫存位置，例如 /tmp/a.py、$TMPDIR/x。deck-kit 自己的輸出不算。 */
export function isSystemTemp(p, tmp = os.tmpdir()) {
  if (/^\$\{?(TMPDIR|TMP|TEMP)\b/.test(p)) return true
  return path.isAbsolute(p) && !/[\\/]deck-kit-(render|review)-\w+/.test(p) && [tmp, '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].some(r => within(p, r))
}

/** 縮圖與審稿匯出的暫存資料夾（render_deck.py、export_deck.py 建立）。先還原連結再比對，避免借連結讀到別處。 */
export function isRenderOutput(p, tmp = os.tmpdir()) {
  const [dir, ...rest] = path.relative(real(tmp), real(p)).split(path.sep)
  return /^deck-kit-(render|review)-\w+$/.test(dir) && rest.length > 0
}

/** deck-kit 自己的檢查腳本，只讀不改，不必每次詢問。含任何 shell 特殊字元就照常詢問。 */
export function isCheckScript(cmd, pluginDir, deckDir) {
  if (/[;&|<>`$\n\r\\]/.test(cmd)) return false
  const parts = cmd.match(/"[^"]*"|'[^']*'|\S+/g)?.map(s => s.replace(/^(["'])(.*)\1$/, '$2')) || []
  if (parts.some(p => p.startsWith('--o'))) return false // --out 會寫檔
  const dir = path.join(pluginDir, 'scripts')
  if (parts[0] !== 'sh' || parts[1] !== path.join(dir, 'py.sh') || path.dirname(parts[2] || '') !== dir) return false
  // 產生縮圖與匯出文字：只寫到系統暫存資料夾。限定簡報資料夾裡的 pptx
  if (/^(render_deck|export_deck)\.py$/.test(path.basename(parts[2]))) {
    const f = deckDir && /\.pptx$/i.test(parts[3] || '') && path.resolve(deckDir, parts[3]), rest = parts.slice(4).join(' ')
    return !!f && within(f, deckDir) && fs.existsSync(f) && /^(--dpi \d{2,3}|--no-images)?$/.test(rest)
  }
  return (/^(check_ghostdeck|check_deck|check_overflow|approval_diff|diff_deck)\.py$/.test(path.basename(parts[2]))
      || (path.basename(parts[2]) === 'gate.py' && parts[3] === '--selftest' && parts.length === 4))
}

/** 檢查腳本以 1 結束有兩種：檢查出問題（有報告），或腳本本身出錯。 */
export function foundIssues(text, failed) { return !!failed && /^(Exit code 1\b)/.test(text) && /^#{1,2} \S/m.test(text) && !/Traceback \(most recent call last\)|^\w*Error:/m.test(text) }

export class Engine extends EventEmitter {
  /** store：{ sessionId, pending, log, cost }，由呼叫端負責存檔（事件 'save'）。 */
  constructor({ deck, env, model, store, cliPath }) {
    super()
    Object.assign(this, { deck, env, model, store, cliPath })
    store.log ||= []
    this.versions = new Versions(deck)
    this.sources = new Sources(deck.dir, store)
    this.running = false
    this.permissions = new Map()
    this.autoRun = false
    this.commands = new Set() // 執行中的指令
    this.asking = new Set() // 其中還在等使用者同意的
    this.readonly = new Set() // 其中只讀不寫的檢查
    this.redirected = new Set() // 這一輪請 AI 改用臨時資料夾的動作
    this.edits = new Edits(deck, this.versions)
    this.reading = new Reading(deck, store)
    this.queue = []
  }

  /** text：字串或 Msg。給使用者看的用 Msg，切換語言時舊紀錄也會跟著換。 */
  log(kind, text, extra) {
    this.store.log.push({ kind, ...keep('text', text), at: Date.now(), ...extra })
    if (this.store.log.length > 500) this.store.log.splice(0, this.store.log.length - 500)
    this.changed()
  }
  changed() { this.emit('save'); this.emit('change') }

  /** 新的提問或審閱會取代舊的。同一題已經寫好但還沒送出的答案帶到新的這一組。 */
  setPending(p) {
    const old = this.store.pending, typed = old && this.store.drafts?.[old.id], id = randomUUID()
    if (typed) {
      const kept = {}
      for (const q of p.questions || []) { const o = old.questions?.find(x => x.question === q.question); if (o && typed[o.id]) kept[q.id] = typed[o.id] }
      if (typed[REPLY]) kept[REPLY] = typed[REPLY]
      if (Object.keys(kept).length) this.store.drafts[id] = kept
      delete this.store.drafts[old.id]
    }
    this.store.pending = { id, ...p }; this.store.done = false
    if (p.type === 'review') this.store.step = STAGES.indexOf(p.stage) + 1
    this.changed()
  }

  /** 記下每則評語的處理結果，顯示在送出的評語旁邊。沒有回報的由畫面標示。 */
  report(results, stage) {
    const by = new Map(results.map(r => [r.id.trim().toUpperCase(), r]))
    for (const [k, l] of Object.entries(this.store.drafts || {})) {
      if (!k.startsWith('l:') || !l?.list?.some(c => c.code)) continue // 舊版送出的評語沒有代號
      if (!l.done) l.doneStep = STAGES.indexOf(stage) + 1 // 完成後再送的評語，會退回完稿階段重新送審
      l.done = true
      for (const c of l.list) { const r = by.get(c.code); if (r) c.result = { status: r.status, note: r.note || '', page: r.page } }
    }
    if (by.size) this.emit('results', by)
  }

  tools() {
    const wait = text => ({ content: [{ type: 'text', text: text + '請立刻結束這一輪，等使用者的下一則訊息。' }] })
    return createSdkMcpServer({
      name: 'deck', version: '0.1.0', alwaysLoad: true,
      tools: [
        tool('ask_questions', '在畫面上以卡片逐題詢問使用者。呼叫後結束這一輪，答案會以下一則訊息送來。', {
          title: z.string().describe('這組問題的標題，例如「開工前請確認這幾件事」'),
          questions: QUESTIONS.min(1).max(12),
        }, async a => {
          if (this.waiting) return wait('已有一項內容在等使用者處理。')
          const ids = new Set(a.questions.map(q => q.id))
          if (ids.size !== a.questions.length) return { isError: true, content: [{ type: 'text', text: '題目的 id 不能重複' }] }
          this.waiting = true
          this.setPending({ type: 'questions', ...a })
          return wait('題目已顯示給使用者。')
        }),
        tool('request_review', '請使用者審閱故事線、ghost deck 或 pptx。呼叫後結束這一輪，評語或核准會以下一則訊息送來。', {
          stage: z.enum(['storyline', 'ghostdeck', 'template', 'final']),
          pptx: z.string().optional().describe('template 與 final 必填：pptx 的相對路徑'),
          note: z.string().optional().describe('給使用者的說明：待補清單、移到附錄的頁面、你自己找到的疑慮。不要在這裡提問'),
          questions: QUESTIONS.max(12).optional().describe('要使用者在審閱時一併回答的問題，會逐題顯示輸入欄'),
          results: RESULTS.optional().describe('收到評語後再次送審時必填：每一則評語的處理結果'),
        }, async a => {
          if (this.waiting) return wait('已有一項內容在等使用者處理。')
          try {
            if (a.stage === 'template' || a.stage === 'final') {
              if (!a.pptx) throw Err`請提供 pptx 路徑`
              this.deck.inside(a.pptx)
            } else {
              const s = await this.deck.state()
              if (a.stage === 'storyline' && !s.storyline) throw Err`找不到 storyline.md`
              if (a.stage === 'ghostdeck' && !s.pages.length) throw Err`ghostdeck.md 沒有可以讀取的頁面，請檢查格式`
            }
          } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] } }
          const { results, ...rest } = a, questions = a.questions?.length ? a.questions.map(q => (q.current && !q.options?.includes(q.current) ? { ...q, current: undefined } : q)) : noteQuestions(a.note)
          if (new Set(questions.map(q => q.id)).size !== questions.length) return { isError: true, content: [{ type: 'text', text: '題目的 id 不能重複' }] }
          this.waiting = true
          this.report(results || [], a.stage)
          if (a.pptx) this.store.work = [...new Set([...(this.store.work || []), a.pptx])]
          this.setPending({ type: 'review', ...rest, questions })
          return wait('內容已顯示給使用者。')
        }),
      ],
    })
  }

  async preTool(input) {
    const deny = r => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r } })
    if (this.waiting && !/^mcp__deck__/.test(input.tool_name)) return deny('正在等使用者回覆，請結束這一輪。')
    if (/^(Glob|Grep)$/.test(input.tool_name) && searchOutside(input.tool_name, input.tool_input || {}, this.deck.dir, this.readable())) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: '搜尋範圍在簡報資料夾以外' } }
    if (WRITE_TOOLS.has(input.tool_name) || /^(Bash|PowerShell|Skill)$/.test(input.tool_name)) {
      const r = await this.deck.gate({ ...input, hook_event_name: 'PreToolUse' })
      if (r.deny) { this.mark(input.tool_use_id, Key`關卡擋下，未執行`); return deny(r.deny) }
      if (/^(Bash|PowerShell)$/.test(input.tool_name)) {
        this.scan()
        const check = this.isCheck(input.tool_input?.command), why = !check && this.handEdited()
        if (why) { this.mark(input.tool_use_id, Key`你剛改過檔案，未執行`); return deny(why) }
        if (!this.commands.size) this.watch()
        this.commands.add(input.tool_use_id); if (check) this.readonly.add(input.tool_use_id)
        const c = String(input.tool_input?.command || '')
        if (input.tool_input?.run_in_background || /(^|[^&>])&(?![&>\d])|\b(nohup|setsid|disown)\b/.test(c)) this.background = true
      }
    }
    return {}
  }

  /** 記下 pptx 的變動。指令只在同意後才算執行中。 */
  scan() { this.edits.scan(this.background ? 'background' : [...this.commands].find(id => !this.asking.has(id) && !this.readonly.has(id))) }
  /** 使用者在這一輪手動改過 pptx 時，要告訴 AI 的話；每次修改只說一次。 */
  handEdited() {
    const l = this.edits.news(); if (!l.length) return ''
    this.log('info', Msg`你在 AI 執行期間改過 ${List('、', l)}，已存成一版，並請 AI 以目前的檔案為底。`)
    return `使用者剛才手動改過 ${l.join('、')}，這個指令還沒有執行。請以目前的檔案為底，只改需要改的地方，不要整份重新產生。確認腳本會讀取目前的檔案後，再重新執行。`
  }

  isCheck(cmd) { return isCheckScript(String(cmd || ''), this.deck.pluginDir, this.deck.dir) }

  /** 簡報資料夾以外，可以直接讀取的位置。parent 是使用者原本開啟的上層資料夾，素材常放在那裡；只能讀，不能寫。 */
  readable() { return [this.deck.pluginDir, this.store.parent].filter(Boolean) }

  async canUse(name, input, { signal, toolUseID }) {
    const allow = { behavior: 'allow', updatedInput: input }
    if (name.startsWith('mcp__deck__')) return allow
    const p = input.file_path || input.notebook_path || input.path
    const far = /^(Glob|Grep)$/.test(name) ? searchOutside(name, input, this.deck.dir, this.readable()) : ''
    if (READ_TOOLS.has(name) && !far && (!p || [this.deck.dir, ...this.readable()].some(r => within(path.resolve(this.deck.dir, p), r)))) return allow
    if (name === 'Read' && p && isRenderOutput(path.resolve(this.deck.dir, p))) return allow
    const source = WRITE_TOOLS.has(name) && p && this.sources.has(path.relative(real(this.deck.dir), real(path.resolve(this.deck.dir, p))))
    if (!source && WRITE_TOOLS.has(name) && p && within(path.resolve(this.deck.dir, p), this.deck.dir)
      && !path.relative(real(this.deck.dir), real(path.resolve(this.deck.dir, p))).split(path.sep).includes('.claude')) return allow
    const shell = name === 'Bash' || name === 'PowerShell', cmd = String(input.command || '')
    if (shell && this.isCheck(cmd)) { this.mark(toolUseID, Key`唯讀檢查，不需允許`); return allow }
    const look = () => (shell ? scriptsIn(cmd, this.deck.dir, this.deck.pluginDir) : [])
    const scripts = look(), out = shell ? reaches(cmd, scripts, this.deck.dir, [this.deck.pluginDir, ...(this.toolDirs || [])]) : { paths: [], net: '' }
    if (shell && this.autoRun && !out.paths.length && !out.net) { this.mark(toolUseID, Key`自動允許`); return allow }
    const away = far ? [far] : shell ? out.paths : p ? [path.resolve(this.deck.dir, p)] : []
    if (!source && !out.net && away.length && away.every(x => isSystemTemp(x) && !within(x, this.deck.dir)) && this.redirect(`${name}:${shell ? cmd : p || far}`)) {
      this.mark(toolUseID, Msg`改用簡報資料夾內的 ${SCRATCH}，未執行`); if (shell) this.finished(toolUseID)
      return { behavior: 'deny', message: `沒有執行：${away.join('、')} 在簡報資料夾以外。臨時程式與中間檔請放在 ${SCRATCH}/，需要的檔案在那裡重新產生，再執行一次。只有使用者指定要用這個位置的檔案時，才原樣再試一次，系統會詢問使用者。` }
    }
    const id = randomUUID()
    return new Promise(resolve => {
      const done = (ok, all) => {
        if (!this.permissions.delete(id)) return
        if (!ok) { this.mark(toolUseID, Key`你不允許，未執行`); this.denied = input.description || (shell ? cmd.slice(0, 80) : `${name} ${p || ''}`) }
        else this.mark(toolUseID, Key`你已允許`)
        this.scan(); this.asking.delete(toolUseID)
        const edited = ok && shell ? this.handEdited() : ''
        const same = !ok || (!edited && JSON.stringify(look()) === JSON.stringify(scripts))
        if (!same) this.mark(toolUseID, edited ? Key`你剛改過檔案，未執行` : Key`腳本內容有變更，未執行`)
        if (ok && same && all && shell) this.autoRun = true
        if (shell && !(ok && same)) this.finished(toolUseID) // 沒有執行
        else if (shell && this.commands.size <= 1) this.watch() // 等待同意期間使用者可能自己動過檔案
        resolve(ok && same ? allow : { behavior: 'deny', message: edited || same ? edited || '使用者不同意執行這個動作。' : '等待同意期間腳本內容有變更，沒有執行。請重新執行，讓使用者看到新的內容。' })
        this.emit('change')
      }
      const detail = shell ? cmd : p ? [p, input.content ?? input.new_string].filter(Boolean).join('\n\n') : JSON.stringify(input, null, 1)
      if (shell) this.asking.add(toolUseID)
      const all = [cmd, ...scripts.map(s => s.text)].join('\n'), makes = shell && /pptx/i.test(all) && /\.save\(|finalize_deck/.test(all)
      this.permissions.set(id, { id, tool: name, shell, makes, file: p ? path.basename(p) : '', detail, scripts, source, outside: far ? [far] : out.paths, net: out.net, auto: shell && this.autoRun, why: input.description || '', done })
      signal?.addEventListener('abort', () => done(false))
      this.emit('change')
    })
  }

  /** AI 用到系統暫存位置時先請它換地方，不打斷使用者。同一個動作再試一次，或這一輪已經請過 4 次，就照常詢問。 */
  redirect(key) {
    if (this.redirected.has(key) || this.redirected.size >= 4) return false
    this.redirected.add(key); return true
  }
  /** 建立臨時資料夾，並清掉放了 7 天以上的檔案。 */
  scratch() {
    fs.mkdirSync(path.join(this.deck.dir, SCRATCH), { recursive: true })
    const box = this.deck.inside(SCRATCH), old = Date.now() - SCRATCH_DAYS * 864e5
    for (const n of fs.readdirSync(box)) if (fs.lstatSync(path.join(box, n)).mtimeMs < old) fs.rmSync(path.join(box, n), { recursive: true, force: true })
  }

  permit(id, ok, all) { this.permissions.get(id)?.done(ok, all) }

  /** AI 會覆寫同一個 pptx，所以每輪開始前先存版本。使用者自己改過或還原過時，提醒 AI 以目前檔案為準。 */
  keepEdits(content) {
    const seen = this.store.pptxSeen || {}
    let edited = []
    try {
      const now = this.deck.times()
      edited = Object.keys(now).filter(n => seen[n] && seen[n] !== now[n])
      const { saved, failed } = this.versions.saveAll(n => edited.includes(n) ? Msg`你手動修改` : Msg`原有檔案`)
      for (const [n, v] of saved) if (edited.includes(n)) this.log('info', Msg`你改過 ${n}，已存成第 ${v} 版`)
      if (failed.length) this.log('error', Msg`無法存下版本：${List('；', failed)}`)
    } catch (e) { this.log('error', Msg`無法存下版本：${e}`) }
    const direct = this.store.direct || [], all = [direct.length && `使用者在審稿畫面直接改了這些句子，請以改過的文字為準：\n${direct.map(d => `- ${d.where}：「${d.old}」改成「${d.text}」`).join('\n')}`]
    edited = edited.filter(n => !direct.some(d => d.file === n))
    if (edited.length) all.push((edited.some(n => /_製作版\.pptx$/i.test(n)) ? '使用者改過製作版。請先把其中的修改帶回工作檔，再處理以下內容。' : '') + `使用者在上一輪之後手動改過或還原了：${edited.join('、')}。請以目前的檔案為底修改，不要重新產生而蓋掉這些內容。`)
    return addText(content, all.filter(Boolean).join('\n\n'))
  }

  /**
   * 沒有有效核准時，指令不該產生 pptx。關卡看不出來的寫法（例如包在另一支腳本裡）在這裡攔下。
   * 只看指令執行期間的變動：watch 在執行前記下狀態，guard 在執行後比對。其他時間的變動是使用者自己做的，不處理。
   */
  watch() {
    if (this.deck.approved()) { this.base = null; return }
    try { this.versions.saveAll(Msg`執行指令前`, { pptxOnly: true }); this.base = this.deck.pptxFiles() } catch (e) { this.base = null; this.log('error', Msg`無法檢查 pptx 是否經過核准：${e}`) }
  }
  /** move 為 false 時分不清是不是使用者放的，只提醒。原有的檔案一律不動，由使用者決定要不要還原。 */
  guard(move) {
    if (!this.base) return []
    try {
      const { added, changed } = this.deck.approved() ? { added: [], changed: [] } : this.deck.pptxDiff(this.base, this.versions), index = this.versions.read()
      const alerts = [...added.map(n => ({ kind: move ? 'moved' : 'unsure', name: n, to: move ? this.deck.setAside(n) : undefined })), ...changed.map(n => ({ kind: 'changed', name: n, n: index[n]?.at(-1)?.n }))]
      this.base = this.deck.pptxFiles()
      if (alerts.length) this.store.alerts = [...(this.store.alerts || []).filter(a => !alerts.some(x => x.name === a.name && x.kind === a.kind && a.kind !== 'moved')), ...alerts.map(a => ({ id: randomUUID(), ...a }))]
      for (const a of alerts) this.log('error', { moved: Msg`${a.name} 在 ghost deck 核准前由指令產生，已先移到 .deck/未核准。`, changed: Msg`${a.name} 在 ghost deck 核准前，於指令執行期間被改寫。檔案沒有移動。`, unsure: Msg`ghost deck 還沒核准，資料夾裡出現了 ${a.name}。檔案沒有移動。` }[a.kind])
      return alerts
    } catch (e) { this.log('error', Msg`無法檢查 pptx 是否經過核准：${e}`); return [] }
  }
  /** 新的 Word、Excel 與舊 pptx 先轉成文字，並告訴 AI 放在哪裡。 */
  async read(content) {
    try {
      const { done, failed } = await this.reading.update(() => this.stopped)
      if (done.length) this.log('info', Msg`已把素材轉成文字供 AI 閱讀：${List('、', done)}`)
      for (const n of failed) this.log('error', Msg`「${n}」沒有轉成文字：${this.store.texts[n].error_m || this.store.texts[n].error}`)
      return addText(content, this.reading.note())
    } catch (e) { this.log('error', Msg`無法讀取素材：${e}`); return content }
  }
  /** 在對話紀錄標出這個動作的結果。 */
  mark(id, state, failed) {
    if (!id) return
    const l = this.store.log.findLast(x => x.id === id), was = l || this.marks.get(id), v = { ...(state ? { state_m: undefined, ...keep('state', state) } : { state: was?.state, state_m: was?.state_m }), failed: failed || undefined }
    if (l) Object.assign(l, v); else this.marks.set(id, v)
  }
  /** 工具的結果。檢查腳本有提醒時也以 1 結束，不算執行失敗。 */
  result(b) {
    const l = this.store.log.findLast(x => x.id === b.tool_use_id), text = typeof b.content === 'string' ? b.content : (b.content || []).map(c => c.text || '').join('\n')
    if (l?.check) { const found = foundIssues(text, b.is_error); Object.assign(l, { result: text.replace(/^Exit code \d+\n/, '').slice(0, LIMIT) }); if (!b.is_error || found) { l.state_m = undefined; l.state = found ? Key`檢查完成，有提醒` : Key`檢查完成`; b.is_error = false } }
    if (b.is_error && !/未執行/.test(l?.state)) this.mark(b.tool_use_id, undefined, true)
    this.finished(b.tool_use_id)
  }
  finished(id) { if (this.commands.delete(id) && !this.commands.size && !this.background) this.base = null }
  postTool(input) {
    if (!/^(Bash|PowerShell)$/.test(input.tool_name)) return {}
    const bad = this.guard(true).map(a => a.name)
    this.scan(); this.finished(input.tool_use_id)
    return bad.length ? { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: `ghost deck 還沒有經過使用者核准，但指令產生或改寫了 ${bad.join('、')}。新產生的已被移走，沒有採用。不要用其他方式產生 pptx，請先呼叫 request_review 請使用者核准。` } } : {}
  }

  /**
   * content：字串，或 Messages API 的內容區塊陣列（含截圖）。
   * answers：這則訊息處理了畫面上的提問或審閱；一般訊息不會清掉它們。
   * back：沒有送出時，要還給使用者的內容。start：真正開始執行時呼叫。
   * notes：這一輪的評語，和版本存在一起。final：使用者同意完稿後的最後一輪。
   */
  async send(content, shown, { answers = false, back = null, start = null, notes = null, final = false, retry = false } = {}) {
    if (!retry) this.release()
    if (answers) this.store.pending = null
    if (this.running) { this.queue.push({ content, shown, back, start, notes, final }); this.saveQueue(); return }
    this.running = true; this.waiting = false; this.stopped = false
    start?.()
    const again = { content, shown, notes, final }
    this.retry = null; this.denied = ''; this.marks = new Map()
    const tip = this.store.rewind || this.tip()
    this.store.halt = null; this.store.active = { back, again, tip }
    if (shown) this.log('user', shown); else this.changed()
    content = this.keepEdits(content)
    try { this.sources.begin(this.legacySources()) } catch (e) { this.log('error', Msg`無法備份素材：${e}`) }
    if (this.store.pending) content = addText(content, `（畫面上的「${this.store.pending.title || '審閱'}」還在等使用者處理，這則訊息不是它的回答。內容不需要更動時，不必重新提問或送審。）`)
    try { this.scratch() } catch (e) { this.log('error', Msg`無法準備臨時資料夾：${e}`) }
    this.redirected.clear()
    if (this.store.moved) { content = addText(content, `（簡報資料夾已改為「${this.store.moved}」本身，目前工作目錄就是它，檔案路徑不要再加「${this.store.moved}/」。${this.store.parent ? `上一層「${this.store.parent}」的素材可以用 Read、Glob、Grep 讀取，不要寫入。` : ''}）`); this.store.moved = '' }
    if ((this.store.approval || this.store.adopted) && !this.deck.approved() && this.store.pending?.stage !== 'ghostdeck') content = addText(content, '（ghost deck 目前沒有有效的核准，核准已失效或不是在這個應用按下的，pptx 目前不能修改。要動 pptx 之前，請先呼叫 request_review，stage 用 "ghostdeck"，請使用者重新核准。）')
    this.base = null; this.commands.clear(); this.asking.clear(); this.readonly.clear(); this.background = false
    try { this.edits.begin(); this.scan() } catch (e) { this.log('error', Msg`無法留意 pptx 的變動：${e}`) }
    const eye = setInterval(() => this.scan(), 250)
    this.abort = new AbortController()
    content = await this.read(content)
    let finish
    const finished = new Promise(r => { finish = r })
    const input = (async function * () {
      yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content } }
      await finished // 保持輸入開啟，權限詢問與工具才能回應
    })()
    let sawResult = false, touched = false, fault = null // fault：這一輪失敗的原因，只報一次
    const fail = x => { fault ||= {}; for (const k of ['status', 'error', 'text']) if (x[k] != null && x[k] !== '') fault[k] ??= x[k] }
    try {
      if (this.stopped) throw Err`已停止`
      const q = query({
        prompt: input,
        options: {
          cwd: this.deck.dir, env: this.env, model: this.model || undefined, resume: this.store.sessionId || undefined, resumeSessionAt: (this.store.sessionId && this.store.rewind) || undefined,
          abortController: this.abort,
          settingSources: [], strictMcpConfig: true,
          plugins: [{ type: 'local', path: this.deck.pluginDir }],
          mcpServers: { deck: this.tools() },
          // 不開放網路工具：簡報素材只送到使用者設定的 AI 端點
          tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'Skill', 'Agent', 'TodoWrite'],
          allowedTools: ['mcp__deck__ask_questions', 'mcp__deck__request_review', 'Skill', 'Agent', 'TodoWrite'],
          permissionMode: 'default',
          canUseTool: (n, i, o) => this.canUse(n, i, o),
          hooks: { PreToolUse: [{ hooks: [i => this.preTool(i)] }], PostToolUse: [{ hooks: [async i => this.postTool(i)] }], PostToolUseFailure: [{ hooks: [async i => this.postTool(i)] }] },
          systemPrompt: { type: 'preset', preset: 'claude_code', append: GUIDE },
          stderr: d => this.emit('stderr', d),
          ...(this.cliPath ? { pathToClaudeCodeExecutable: this.cliPath } : {}),
        },
      })
      for await (const m of q) {
        if (m.type === 'system' && m.subtype === 'init') {
          this.store.sessionId = m.session_id
          if (!m.plugins?.some(p => p.name === 'deck-kit')) throw Err`deck-kit 沒有載入，為避免關卡失效已停止。`
        } else if (m.type === 'system' && m.subtype === 'api_retry') {
          this.retry = { attempt: m.attempt, max: m.max_retries, ...(({ title, title_m }) => ({ why: title, why_m: title_m }))(explain({ status: m.error_status, error: m.error })) }
          // 金鑰或權限有問題時，重試不會成功
          if ([401, 403].includes(m.error_status)) { fail({ status: m.error_status, error: m.error }); this.abort.abort() }
          this.emit('change')
        } else if (m.type === 'assistant' && m.error) {
          fail({ error: m.error, text: m.message.content.map(b => b.text || '').join('') })
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          this.retry = null; touched = true; this.store.rewind = null; if (this.store.active) this.store.active.touched = true
          for (const b of m.message.content) {
            if (b.type === 'text' && b.text.trim()) this.log('ai', b.text)
            else if (b.type === 'tool_use' && !b.name.startsWith('mcp__deck__')) { this.log('tool', describe(b, this.deck.dir), { id: b.id, detail: detailOf(b, this.deck.dir), check: (b.name === 'Bash' && this.isCheck(b.input?.command)) || undefined, ...this.marks.get(b.id) }) }
          }
        } else if (m.type === 'user' && Array.isArray(m.message.content)) {
          for (const b of m.message.content) if (b.type === 'tool_result') this.result(b)
        } else if (m.type === 'result') {
          sawResult = true
          if (m.total_cost_usd) this.store.cost = m.total_cost_usd
          if (m.is_error) fail({ text: m.errors?.join('\n') || m.result || m.subtype })
          finish()
        }
      }
      if (!sawResult) fail({ text: Key`AI 沒有完成這一輪就結束了。` })
    } catch (e) {
      if (!(fault && this.abort.signal.aborted)) fail({ text: e.message }) // 自己中止的連線，原因已經記下
    } finally {
      finish()
      for (const p of [...this.permissions.values()]) p.done(false)
      if (this.commands.size || this.background) this.guard(false) // 指令中斷或在背景執行，分不清是誰改的
      this.checkSources()
      this.scan(); clearInterval(eye); await this.checkEdits()
      try {
        const { failed } = this.versions.saveAll(roundLabel(shown), { notes })
        if (failed.length) this.log('error', Msg`無法存下版本：${List('；', failed)}`)
        if (touched) { this.store.direct = []; this.reading.told() }
        if (touched) this.store.pptxSeen = this.deck.times() // 沒處理到的那一輪，手動修改的提醒下次還要再說
        for (const n of this.edits.news()) (this.store.pptxSeen ||= {})[n] = -1 // 這一輪改過、還沒告訴 AI 的，下次再說
      } catch { /* 資料夾讀不到時沿用上次的紀錄 */ }
      this.running = false; this.waiting = false
      this.retry = null; this.store.active = null
      if (/No conversation found/i.test(fault?.text)) this.store.sessionId = this.store.rewind = null // 對話紀錄不在這台電腦，重試時從檔案接續
      const pending = this.store.pending, rest = leftover(back, touched, pending)
      if (!touched) this.rollback(tip)
      let halt = null
      if (this.stopped) { this.log('info', Msg`已停止。`); if (!pending) halt = { kind: 'stopped', ...keep('title', Msg`已停止，流程暫停在這裡。`) } } else if (fault) { halt = { kind: 'error', ...explain(fault) }; this.log('error', List('\n', [halt.title_m, halt.detail && { k: halt.detail }])) } else if (final && !pending) this.store.done = true
      else if (!pending && this.denied) halt = { kind: 'denied', ...keep('title', Msg`你不允許「${this.denied}」，流程暫停在這裡。`), what: this.denied }
      else if (!pending && !this.store.done) halt = { kind: 'idle', ...keep('title', Msg`AI 已回覆，但沒有提出下一步。`) }
      if (halt) this.store.halt = { ...halt, back: rest, again: touched || ['denied', 'idle'].includes(halt.kind) ? null : again, final: final || undefined }
      if (fault && !this.stopped) this.returnQueue() // 接著送也會失敗，先還給使用者
      this.changed()
    }
    const next = this.queue.shift()
    if (next) { this.saveQueue(); await this.send(next.content, next.shown, next) }
  }

  /** 舊版的簡報沒有記錄素材，從任務說明裡找。 */
  legacySources() {
    if (this.store.known || !this.store.log.some(l => l.kind === 'ai')) return []
    return /素材檔案：(.+)/.exec(this.store.log.find(l => l.kind === 'user')?.text || '')?.[1].split('、') || [' ']
  }
  /** 這一輪有手動修改被蓋掉時提醒。 */
  async checkEdits() {
    try {
      const { lost, kept } = await this.edits.finish()
      for (const [n, v] of kept) this.log('info', Msg`AI 執行期間 ${n} 另有變動，已存成第 ${v} 版。`)
      if (!lost.length) return
      this.store.alerts = [...(this.store.alerts || []), ...lost.map(x => ({ id: randomUUID(), kind: 'overwritten', ...x }))]
      for (const x of lost) this.log('error', Msg`${x.name} 在 AI 執行期間${x.sure ? Msg`有你的手動修改` : Msg`有變動，可能是你的手動修改`}，後來被蓋掉。已存成第 ${x.n} 版：\n${x.texts.map(t => `P${t.page} ${t.text}`).join('\n')}`)
    } catch (e) { this.log('error', Msg`無法檢查執行期間的手動修改，請自行比對版本紀錄：${e}`) }
  }
  /** 這一輪有素材被改寫或刪除時提醒，由使用者決定要不要還原。 */
  checkSources() {
    try {
      const bad = this.sources.end(); if (!bad.length) return
      const old = (this.store.alerts || []).filter(a => !(a.kind === 'source' && bad.some(b => b.name === a.name)))
      this.store.alerts = [...old, ...bad.map(b => ({ id: randomUUID(), kind: 'source', ...b }))]
      this.log('error', Msg`素材在 AI 執行期間有變更：${List('、', bad.map(b => b.name + (b.gone ? Msg`（已不在原位置）` : '')))}。`)
    } catch { /* 資料夾讀不到時略過 */ }
  }

  /** 排隊的內容也存檔，應用意外關閉時才能還給使用者。 */
  saveQueue() { this.store.queued = this.queue.map(q => q.back).filter(Boolean); this.changed() }

  /** 從中斷的地方繼續。AI 還沒有收到的訊息重新送出，否則請它接著做。 */
  resume() {
    const h = this.store.halt; if (!h || this.running) return
    if (h.again) return this.send(h.again.content, Msg`重試：${firstLine(h.again.shown)}`, { ...h.again, back: h.back, retry: true })
    const why = { denied: `使用者剛才不同意執行「${h.what}」。請說明為什麼需要，或改用其他方式。`, idle: '', error: '上一輪因為連線問題中斷。', stopped: '上一輪被使用者停止。', crashed: '上一輪執行到一半，應用就關閉了。' }[h.kind] || ''
    return this.send(why + '請先確認目前的檔案狀態，再從中斷的地方繼續流程。需要使用者回答或審閱時，照規則呼叫工具。', Msg`繼續`, { back: h.back?.pending ? { pending: h.back.pending } : null, final: h.final, retry: true })
  }

  /** 結束暫停。沒有處理到的評語、回答與待審項目先還給使用者。 */
  release() {
    const h = this.store.halt; if (!h || this.running) return
    this.store.halt = null
    if (h.back) this.emit('returned', [h.back], Msg`這些內容沒有送到 AI`)
  }

  /** AI 對話紀錄目前的最後一筆。沒處理到的訊息不能留在對話裡，之後從這裡接續。 */
  tip() {
    const root = path.join(this.env?.CLAUDE_CONFIG_DIR || '', 'projects'), sid = this.store.sessionId
    if (!sid || !this.env?.CLAUDE_CONFIG_DIR || !fs.existsSync(root)) return null
    const f = fs.readdirSync(root).map(d => path.join(root, d, sid + '.jsonl')).filter(f => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
    if (!f) return null
    return fs.readFileSync(f, 'utf8').split('\n').reduce((last, l) => { try { const d = JSON.parse(l); return d.uuid && 'parentUuid' in d && !d.isSidechain ? d.uuid : last } catch { return last } }, null)
  }
  rollback(tip) { if (tip) this.store.rewind = tip; else this.store.sessionId = this.store.rewind = null }

  returnQueue() {
    const back = this.queue.map(q => q.back).filter(Boolean)
    this.queue = []; this.store.queued = []
    if (back.length) this.emit('returned', back)
  }

  /** 停止這一輪。還沒送出的排隊內容用事件 'returned' 還給使用者。 */
  stop() {
    if (!this.running) return
    this.stopped = true; this.returnQueue(); this.abort.abort()
  }
}

/** 在訊息後面補上一段說明。接在最後一個文字區塊裡：斜線指令必須留在最後一塊，才會被辨識。 */
export function addText(content, text) {
  if (!text) return content
  if (typeof content === 'string') return `${content}\n\n${text}`
  const last = content.at(-1)
  return last?.type === 'text' ? [...content.slice(0, -1), { ...last, text: `${last.text}\n\n${text}` }] : [...content, { type: 'text', text }]
}

/** 這一輪沒完成時要還給使用者的內容。AI 已經開始處理的，只還待審項目，並填回剛才的回答供修改（given）；已經核准的不必再審一次。 */
export function leftover(back, touched, pending) {
  if (!touched) return back
  return back?.pending && !back.agreed && !pending ? { pending: back.pending, ...(back.answers ? { given: back.answers } : {}) } : null
}

/** 訊息的第一行。 */
export const firstLine = x => (!x ? '' : typeof x === 'string' ? x.trim().split('\n')[0] : x.j !== undefined ? firstLine(x.a[0]) : { ...x, k: x.k.split('\n')[0] })

/** 版本紀錄的說明：這一輪 AI 依據什麼修改。 */
export function roundLabel(shown) {
  const t = zh(shown), n = /送出 (\d+) 則評語/.exec(t)?.[1], by = []
  if (/^同意|^核准/.test(t)) return Msg`AI：${firstLine(shown)}`
  if (/^使用者對這次審閱的回答|^已回答/.test(t)) by.push(Msg`你的回答`)
  if (n) by.push(Msg`${n} 則評語`)
  if (by.length) return Msg`依${List('、', by)}修改`
  const f = firstLine(shown); return Msg`AI：${!zh(f) ? Msg`修改` : typeof f === 'string' ? f.slice(0, 40) : f}`
}

const LIMIT = 8000
/** 對話紀錄裡可以展開的內容：完整指令、檔案位置或搜尋條件。 */
function detailOf(b, dir) {
  const i = b.input || {}, t = /^(Bash|PowerShell)$/.test(b.name) ? String(i.command || '') : i.file_path ? path.resolve(dir, i.file_path) : [i.pattern, i.path, i.glob].filter(Boolean).join('\n')
  return t.length > LIMIT ? t.slice(0, LIMIT) + '\n' + T`（指令共 ${t.length.toLocaleString()} 字，紀錄只保留前 ${LIMIT.toLocaleString()} 字）` : t || undefined
}

function describe(b, dir) {
  const i = b.input || {}, f = i.file_path ? path.relative(dir, i.file_path) || i.file_path : ''
  const name = f.startsWith('..') ? path.basename(f) : f
  if (b.name === 'Read') return Msg`讀取 ${name}`
  if (b.name === 'Write') return Msg`寫入 ${name}`
  if (b.name === 'Edit') return Msg`修改 ${name}`
  if (b.name === 'Bash') return i.description || Msg`執行指令：${String(i.command).slice(0, 120)}`
  if (b.name === 'Agent') return Msg`請審稿者檢查：${i.description || ''}`
  if (b.name === 'Skill') return Msg`載入流程 ${i.skill || ''}`
  return { Glob: Msg`搜尋檔案`, Grep: Msg`搜尋內容`, TodoWrite: Msg`更新工作清單` }[b.name] || b.name
}

// ---- 把畫面上的操作轉成給 AI 的訊息 ----

/** 回答：{ p: 選的建議答案, t: 自己寫的 }。舊版存的是字串或陣列。 */
export function answerText(a) {
  if (Array.isArray(a)) return a.join('、').trim()
  if (!a || typeof a !== 'object') return String(a ?? '').trim()
  const p = (a.p || []).join('、'), t = String(a.t || '').trim()
  return p && t ? `選擇：${p}。補充：${t}` : p || t
}

/** 把 API 的錯誤換成使用者看得懂的說明。action 為 settings 時，要到連線設定處理。 */
export function explain({ status, error, text = '' }) {
  status ||= +(/\b(?:API Error:?|status(?: code)?)\s*:?\s*(\d{3})\b/i.exec(text)?.[1] || 0)
  const detail = String(text).trim().slice(0, 300), r = (title, action) => ({ ...keep('title', title), detail, action })
  if ([401, 403].includes(status) || /authentication_failed|oauth_org|account_on_hold|verification_required/.test(error)) return r(Msg`金鑰被拒絕${status ? Msg`（狀態 ${status}）` : ''}。請到「設定」確認金鑰，或向公司確認權限。`, 'settings')
  if (error === 'model_not_found' || status === 404) return r(Msg`端點找不到這個模型。請到「設定」確認模型名稱與網址。`, 'settings')
  if (error === 'billing_error') return r(Msg`帳戶額度不足，請確認用量或付款設定。`)
  if (error === 'rate_limit' || status === 429) return r(Msg`目前達到用量上限，請稍後再試。`)
  if (/No conversation found/i.test(text)) return r(Msg`找不到先前的 AI 對話。按「重試」會依資料夾裡的檔案接續。`)
  if (/prompt is too long|context (?:window|length)|too many tokens/i.test(text)) return r(Msg`對話內容太長，AI 無法一次處理。`)
  if (status >= 500 || /overloaded|server_error/.test(error)) return r(Msg`AI 端點暫時異常${status ? Msg`（狀態 ${status}）` : ''}，請稍後再試。`)
  if (error === 'invalid_request' || status === 400) return r(Msg`端點不接受這個請求，請確認模型名稱與端點是否支援 Claude 格式。`, 'settings')
  if (/ENOTFOUND|ECONN|ETIMEDOUT|fetch failed|connection error|network|certificate|unable to connect/i.test(text) || (error && !status)) return r(Msg`連不到 AI 端點，請確認網路、VPN 與網址。`, 'settings')
  return r(Msg`這一輪沒有完成。`)
}

export function answersMessage(pending, answers) {
  const extra = answerText(answers[REPLY])
  const lines = pending.questions.map((q, n) => `${n + 1}. [${q.id}] ${q.question}\n   答：${answerText(answers[q.id]) || '（沒有回答，請標為待補）'}`)
  return `使用者已回答「${pending.title}」：\n\n${lines.join('\n')}` + (extra ? `\n補充說明：${extra}` : '')
}

// 對話紀錄上顯示的回答。內容和送給 AI 的相同，但可以換語言
const todo = Msg`待補`
export function answerShown(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return answerText(a)
  const p = (a.p || []).length ? List('、', a.p.map(x => (x === '待補' ? todo : x))) : '', t = String(a.t || '').trim()
  return p && t ? Msg`選擇：${p}。補充：${t}` : p || t
}
export function repliesShown(pending, answers) {
  const qs = pending.questions || [], got = qs.filter(q => answerText(answers[q.id])).length, ask = pending.type === 'questions', extra = answerShown(answers[REPLY])
  const head = !ask ? Msg`使用者對這次審閱的回答：` : got < qs.length ? Msg`已回答「${pending.title}」${got} 題，${qs.length - got} 題標為待補` : Msg`已回答「${pending.title}」${got} 題`
  return List('\n', [head, ...qs.map((q, n) => Msg`${n + 1}. ${q.question}\n   答：${answerShown(answers[q.id]) || (ask ? todo : Msg`（沒有回答）`)}`), extra && Msg`補充說明：${extra}`])
}

/** AI 仍把問題寫在說明裡時，把有編號的問句抽成題目，讓使用者可以逐題回答。 */
export function noteQuestions(note) {
  return String(note || '').split(/\r?\n/).flatMap(l => /^\s*\d+\s*[.、．)）]\s*(.*[？?].*)$/.exec(l)?.[1].trim() || []).slice(0, 12).map((question, i) => ({ id: `note${i + 1}`, question }))
}

/** 回答都是「目前內容」，不需要修改檔案。這時可以和核准一起送出。 */
export function keepsAsIs(pending, answers = {}) {
  if (answerText(answers[REPLY])) return false
  return (pending.questions || []).every(q => { const a = answers[q.id]; return !answerText(a) || (!!q.current && a?.p?.length === 1 && a.p[0] === q.current && !String(a.t || '').trim()) })
}

/** 審閱時的逐題回答與補充說明。沒有填任何內容時回傳空字串。 */
export function reviewReply(pending, answers = {}) {
  const qs = pending.questions || [], extra = answerText(answers[REPLY])
  if (!extra && !qs.some(q => answerText(answers[q.id]))) return ''
  return ['使用者對這次審閱的回答：', ...qs.map((q, n) => `${n + 1}. ${q.question}\n   答：${answerText(answers[q.id]) || '（沒有回答）'}`), ...(extra ? [`補充說明：${extra}`] : [])].join('\n')
}
export const REPLY = '_reply' // 補充說明在答案裡的欄位名稱

/** comments：[{ page, object, objectId, region, kind, text, image }]，image 是 PNG 的 data URL。 */
export function commentsMessage(target, comments) {
  const blocks = [{ type: 'text', text: `使用者審閱 ${target}，留下 ${comments.length} 則評語。座標是頁面寬高的百分比（左、上、寬、高）。` }]
  comments.forEach((c, n) => {
    blocks.push({ type: 'text', text: [`${n + 1}. ${c.code ? `[${c.code}] ` : ''}${c.page ? 'P' + c.page + ' ' : ''}${c.object}${c.objectId ? `（物件編號 ${c.objectId}）` : ''}`,
      c.region ? `   範圍：${c.region.map(v => Math.round(v)).join(', ')}` : '', c.kind ? `   類型：${c.kind}` : '', `   評語：${c.text || '（沒有補充文字，請依類型判斷）'}`].filter(Boolean).join('\n') })
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(c.image || '')
    if (m && n < 12) blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: m[1] } })
  })
  return blocks
}
