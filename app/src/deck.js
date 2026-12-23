// 簡報資料夾：呼叫 Python 腳本讀取狀態、核准、產生縮圖。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { Err, Msg, T } from './i18n.js'

const sha = b => createHash('sha256').update(b).digest('hex')
export const TEXTS = ['brief.md', 'storyline.md', 'ghostdeck.md']
const PPTX = /\.(pptx|potx|pptm)$/i

export function run(cmd, args, { env, cwd, input, timeout = 120000 } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false
    const end = r => { if (!done) { done = true; clearTimeout(t); resolve(r) } }
    const p = spawn(cmd, args, { env, cwd, windowsHide: true })
    const t = setTimeout(() => { p.kill(); end({ code: -1, out, err: err + T`執行逾時` }) }, timeout)
    p.stdout.setEncoding('utf8').on('data', d => { out += d })
    p.stderr.setEncoding('utf8').on('data', d => { err += d })
    p.on('error', e => end({ code: -1, out, err: e.message }))
    p.on('close', code => end({ code, out, err }))
    p.stdin.on('error', () => {})
    p.stdin.end(input || '')
  })
}

/** 把一行分成固定的開頭與可以修改的文字。field：開頭包含「- 標題：」這類欄位名稱。 */
export function splitLine(line, field) {
  const m = (field ? /^(\s*[-*]\s*[^：:]+[：:]\s*)(.*?)(\s*)$/ : /^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.、)]\s*|>\s*)?)(.*?)(\s*)$/).exec(line)
  return m && m[2] ? { head: m[1], text: m[2], tail: m[3] } : null
}
/** ghost deck 某頁的標題（point 為 0）或第幾個支撐點在哪一行。規則和 plugin 的 ghostdeck.py 相同。 */
function ghostLine(lines, page, point) {
  let on = false, field = '', n = 0
  for (const [i, l] of lines.entries()) {
    const h = /^##\s*P\s*(\d+)\b/.exec(l); if (h) { on = +h[1] === page; field = ''; continue }
    if (!on || !l.trim()) continue
    const f = /^(\s*)[-*]\s*([^：:]+)[：:]/.exec(l), name = f?.[2].trim()
    if (f && (/^(故事線節點|標題|支撐點|圖表|資料來源|附錄頁|版型)$/.test(name) || (!f[1] && /^(代號|備註|講者備註)$/.test(name)))) { field = name; if (!point && field === '標題') return i; continue }
    if (field === '支撐點' && /^\s+(?:\d+[.、)]|[-*])\s*/.test(l) && ++n === point) return i
  }
  return -1
}

/**
 * 簡報在子資料夾裡（VS Code 版常見：專案資料夾裡有 deck_xxx/）時，回傳那些子資料夾的相對路徑，最多往下兩層。
 * 資料夾本身就有 brief、故事線或 ghost deck 時回傳空陣列。
 */
export function decksInside(dir) {
  const own = d => ['brief.md', 'ghostdeck.md'].some(n => fs.existsSync(path.join(d, n))), out = []
  if (own(dir) || fs.existsSync(path.join(dir, 'storyline.md'))) return out
  const walk = (sub, depth) => {
    let l; try { l = fs.readdirSync(path.join(dir, sub), { withFileTypes: true }) } catch { return }
    for (const e of l) if (e.isDirectory() && !e.name.startsWith('.') && !['node_modules', '舊版'].includes(e.name) && out.length < 20) {
      const rel = path.join(sub, e.name)
      if (own(path.join(dir, rel))) out.push(rel); else if (depth) walk(rel, depth - 1)
    }
  }
  walk('', 1); return out.sort()
}
/** 從上層資料夾改到子資料夾 rel 繼續時，把紀錄裡的檔案路徑改成新位置的寫法。只保留換位置後仍然有效的欄位。 */
export function rebase(store, rel) {
  const pre = rel.split(path.sep).join('/') + '/', cut = s => (typeof s === 'string' && s.startsWith(pre) ? s.slice(pre.length) : s)
  const { log, pending, drafts = {}, sessionId, rewind, step, cost, work = [], final, done } = structuredClone(store)
  if (pending?.pptx) pending.pptx = cut(pending.pptx)
  return { log, pending, sessionId, rewind, step, cost, done, final: cut(final), work: work.map(cut), drafts: Object.fromEntries(Object.entries(drafts).map(([k, v]) => [k.replace(/^([a-z]:)([^]*)$/, (_, a, b) => a + cut(b)), v])) }
}

/** 關卡的說明是寫給終端機用的。換成應用裡的說法，AI 才不會請使用者輸入指令。 */
export function inApp(reason, dir) {
  const text = [dir, fs.existsSync(dir) ? fs.realpathSync(dir) : dir].reduce((t, d) => t.replaceAll(d + path.sep, '').replaceAll(d, '這份簡報'), reason)
    .replace(/(重新)?輸入 \/approve-ghost/g, '在審稿畫面$1核准').replace(/，完整清單請執行 \/deck-kit:approval-diff/g, '').replace(/\/approve-ghost/g, '核准')
  return /核准失效|尚未經使用者核准|審閱/.test(reason) ? `${text}\n\n請現在就呼叫 request_review（stage "ghostdeck"），note 用一兩句話說明改了哪幾頁、為什麼要改，畫面會帶使用者去核准。不要只用文字請使用者核准，也不要提到指令、終端機、雜湊或核准紀錄檔。` : text
}

export class Deck {
  /** store.approval：{ record, snapshot }，使用者在應用裡的核准。存在應用資料夾，不採信簡報資料夾裡的紀錄。 */
  constructor({ dir, pluginDir, pyDir, env, tmpDir, store = {} }) {
    Object.assign(this, { dir, pluginDir, pyDir, env, tmpDir, store })
    this.scripts = path.join(pluginDir, 'scripts')
  }

  async python(args, opt = {}) {
    if (!this.py) {
      for (const [c, pre] of process.platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]]) {
        const r = await run(c, [...pre, '-c', 'import sys;sys.exit(sys.version_info[0]!=3)'], { env: this.env })
        if (r.code === 0) { this.py = [c, pre]; break }
      }
      if (!this.py) return { code: -1, out: '', err: T`找不到 Python 3` }
    }
    return run(this.py[0], [...this.py[1], ...args], { env: this.env, ...opt })
  }

  async json(script, args, input) {
    const r = await this.python([path.join(this.pyDir, script), this.scripts, ...args], { timeout: 330000, input })
    if (/PackageNotFoundError|BadZipFile/.test(r.err)) throw Err`這份 pptx 已損壞，或不是有效的 pptx。可以從版本紀錄還原。`
    if (r.code !== 0) { const why = r.err.trim().split('\n').pop(); throw why ? new Error(why) : Err`腳本執行失敗` }
    return JSON.parse(r.out)
  }

  state() { return this.json('deck_state.py', [this.dir], JSON.stringify(this.store.approval?.record || null)) }

  /** 限制在簡報資料夾內，連結指到外面也不接受。 */
  inside(rel) {
    const root = fs.realpathSync(this.dir), full = fs.realpathSync(path.resolve(root, rel))
    if (full !== root && !full.startsWith(root + path.sep)) throw Err`檔案不在簡報資料夾內`
    return full
  }

  async pptx(rel) {
    const full = this.inside(rel)
    if (!/\.pptx$/i.test(full)) throw Err`只能開啟 pptx`
    const out = fs.mkdtempSync(path.join(this.tmpDir || os.tmpdir(), 'deck-view-'))
    try {
      const d = await this.json('pptx_state.py', [full, out])
      for (const s of d.slides) if (s.image) s.image = 'data:image/png;base64,' + fs.readFileSync(s.image).toString('base64')
      return { ...d, path: rel }
    } finally { fs.rmSync(out, { recursive: true, force: true }) }
  }

  scan(rel) { return this.json('deliver.py', ['scan', this.inside(rel)]) }
  /** 由完稿產生製作版到 to，並比對現有的那一份。 */
  make(rel, to, old) { return this.json('deliver.py', ['make', this.inside(rel), to, ...(old ? [this.inside(old)] : [])]) }
  /** 把 docx、xlsx 或 pptx 轉成文字，寫到 to。 */
  async extract(src, to) {
    const r = await this.python([path.join(this.pyDir, 'extract.py'), this.scripts, src, to], { timeout: 180000 })
    if (r.code === 0) return
    const why = r.err.trim().split('\n').pop()
    throw /BadZipFile|PackageNotFoundError/.test(r.err) ? Err`檔案已損壞、有密碼保護，或格式不正確。` : why ? new Error(why) : Err`無法讀取`
  }
  slideTexts(files) { return this.json('deliver.py', ['texts', ...files]) }

  /** 最上層 pptx 的修改時間，用來判斷使用者有沒有自己改過。 */
  pptxTimes() {
    const names = fs.readdirSync(this.dir).filter(n => /\.pptx$/i.test(n) && !/^(~\$|\.)/.test(n))
    return Object.fromEntries(names.map(n => [n, fs.statSync(path.join(this.dir, n)).mtimeMs]))
  }

  /** 會存版本的檔案：最上層的 pptx，加上 brief、故事線、ghost deck。 */
  times() {
    const out = this.pptxTimes()
    for (const n of TEXTS) try { out[n] = fs.statSync(path.join(this.dir, n)).mtimeMs } catch { /* 還沒有這個檔 */ }
    return out
  }

  /** 讀取某一版的文字檔。ghost deck 另外解析成頁面。 */
  async text(rel) {
    const full = this.inside(rel); if (!/\.md$/i.test(full)) throw Err`不支援的檔案`
    return /ghostdeck/.test(path.basename(full)) ? { pages: (await this.json('deck_state.py', [this.dir, full])).pages } : { text: fs.readFileSync(full, 'utf8') }
  }

  /**
   * 直接改故事線的一行，或 ghost deck 某頁的標題或支撐點。只換文字，前面的編號與欄位名稱不動。
   * at：{ line } 或 { page, point }，point 是第幾個支撐點，0 代表標題。old 是使用者看到的原文，和檔案不同就不寫入。
   */
  async editText(target, at, old, text) {
    const name = { storyline: 'storyline.md', ghostdeck: 'ghostdeck.md' }[target]; if (!name) throw Err`只能直接修改故事線與 ghost deck。`
    text = text.replace(/\s+/g, ' ').trim(); if (!text) throw Err`內容不能空白。要刪除這一句，請寫評語。`
    const file = this.inside(name), before = fs.readFileSync(file, 'utf8'), lines = before.split('\n'), changed = () => Err`檔案剛才有變更，請看過目前的內容再改。`
    const i = target === 'storyline' ? at.line : ghostLine(lines, at.page, at.point), p = splitLine(lines[i] ?? '', target === 'ghostdeck' && !at.point)
    if (!p || p.text !== old) throw changed()
    lines[i] = p.head + text + p.tail
    fs.writeFileSync(file, lines.join('\n'))
    if (target === 'storyline') return name
    // 改完再解析一次：文字若剛好像欄位名稱，會破壞這一頁的格式
    const s = await this.state().catch(() => null), raw = s?.pages.find(x => x.page === at.page)?.raw
    if (!raw || (at.point ? raw.points[at.point - 1] : raw.title) !== text) { fs.writeFileSync(file, before); throw Err`這段文字會破壞 ghost deck 的格式，沒有存檔。請換一種寫法。` }
    return name
  }

  /** 移到「舊版」資料夾，不覆蓋同名檔。 */
  archive(rel) {
    const from = this.inside(rel), old = path.join(this.dir, '舊版')
    if (!/\.pptx$/i.test(from)) throw Err`只能處理 pptx`
    fs.mkdirSync(old, { recursive: true }); this.inside('舊版')
    const { name, ext } = path.parse(from)
    let to, i = 1
    do { to = path.join(old, name + (i > 1 ? `-${i}` : '') + ext); i++ } while (fs.existsSync(to))
    fs.renameSync(from, to)
    return `舊版/${path.basename(to)}`
  }

  /** 簡報資料夾裡的核准紀錄與快照（plugin 使用）。 */
  diskApproval() {
    try {
      const read = n => fs.readFileSync(path.join(this.dir, '.deck', n), 'utf8'), record = JSON.parse(read('approved.json'))
      return record?.target ? { record, snapshot: record.snapshot ? read('approved-snapshot.md') : '' } : null
    } catch { return null }
  }

  /** 使用者的核准對目前的檔案是否有效。 */
  approved() {
    const r = this.store.approval?.record
    if (!r?.sha256 || (r.kind === 'brief' && fs.existsSync(path.join(this.dir, 'ghostdeck.md')))) return false
    try { return sha(Buffer.from(fs.readFileSync(path.join(this.dir, r.target)).toString('latin1').replaceAll('\r\n', '\n'), 'latin1')) === r.sha256 } catch { return false }
  }

  /**
   * 使用者按下核准。走 deck-kit 關卡原本的核准程式，紀錄格式與 /approve-ghost 相同，再存一份到應用。
   * hash 是使用者在畫面上看到的內容；寫入的紀錄不是同一份內容時撤銷。
   */
  async approve(sessionId, hash) {
    const r = await this.python([path.join(this.scripts, 'gate.py')], {
      cwd: this.dir,
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '/approve-ghost', cwd: this.dir, session_id: sessionId || 'app' }),
    })
    const msg = (() => { try { return JSON.parse(r.out).hookSpecificOutput?.additionalContext } catch { return null } })()
    const a = msg && this.diskApproval()
    if (!a) throw Err`核准沒有寫入：${r.err.trim() || r.out || Msg`關卡沒有回應`}`
    if (hash && a.record.sha256 !== hash) {
      fs.rmSync(path.join(this.dir, '.deck', 'approved.json'), { force: true }); this.store.approval = null
      throw Err`ghost deck 剛才又有變更，沒有核准。請重新看過。`
    }
    this.store.approval = a
    if (!this.approved()) throw Err`ghost deck 剛才又有變更，沒有核准。請重新看過。`
    return msg
  }

  /** 工具執行前的關卡檢查。規則與 plugin 的 hook 相同，但核准以應用保存的為準，出錯時一律擋下。 */
  async gate(input) {
    if (this.approved() && this.diskApproval()?.record.sha256 !== this.store.approval.record.sha256) this.writeApproval() // plugin 的 hook 讀資料夾裡的紀錄
    const r = await this.python([path.join(this.pyDir, 'gate_app.py'), this.scripts, this.dir], { cwd: this.dir, input: JSON.stringify({ approval: this.store.approval?.record || null, event: input }), timeout: 15000 })
    if (r.code !== 0 || /gate 錯誤/.test(r.err)) return { deny: 'deck-kit 關卡無法執行，為安全起見先擋下：' + r.err.trim().slice(-200) }
    if (!r.out.trim()) return {}
    const h = JSON.parse(r.out).hookSpecificOutput
    return h?.permissionDecision === 'deny' ? { deny: inApp(h.permissionDecisionReason, this.dir) } : {}
  }
  /** 核准還沒送到 AI 就取消：回到核准前的狀態。 */
  undoApproval(previous) {
    this.store.approval = previous || null
    if (previous) this.writeApproval(); else fs.rmSync(path.join(this.dir, '.deck', 'approved.json'), { force: true })
  }
  writeApproval() {
    const { record, snapshot } = this.store.approval, d = path.join(this.dir, '.deck')
    fs.mkdirSync(d, { recursive: true }); this.inside('.deck')
    if (record.snapshot) fs.writeFileSync(path.join(d, 'approved-snapshot.md'), snapshot)
    fs.writeFileSync(path.join(d, 'approved.json'), JSON.stringify(record, null, 2))
  }

  /** 資料夾裡所有的 pptx：{ 相對路徑: 時間與大小 }。 */
  pptxFiles(sub = '', depth = 0, out = {}) {
    for (const e of fs.readdirSync(path.join(this.dir, sub), { withFileTypes: true })) {
      const rel = path.join(sub, e.name)
      if (e.isDirectory()) { if (depth < 4 && !e.name.startsWith('.') && e.name !== 'node_modules') this.pptxFiles(rel, depth + 1, out) } else if (e.isFile() && PPTX.test(e.name) && !e.name.startsWith('~$')) {
        const s = fs.statSync(path.join(this.dir, rel)); out[rel] = `${s.mtimeMs}:${s.size}`
      }
    }
    return out
  }

  /** 執行前後的差異：{ added, changed }。只是複製或改名既有的檔案不算新增。 */
  pptxDiff(before, versions) {
    const now = this.pptxFiles(), bad = Object.keys(now).filter(n => now[n] !== before[n])
    if (!bad.length) return { added: [], changed: [] }
    const read = n => fs.readFileSync(path.join(this.dir, n))
    const known = new Set([...Object.keys(now).filter(n => !bad.includes(n)).map(n => sha(read(n))), ...Object.values(versions.read()).flat().map(v => v.hash)])
    const real = bad.filter(n => !known.has(sha(read(n))))
    return { added: real.filter(n => !before[n]), changed: real.filter(n => before[n]) }
  }

  /** 移到 .deck/未核准，不覆蓋同名檔。回傳新的相對路徑。 */
  setAside(rel) {
    const from = this.inside(rel), box = path.join(this.dir, '.deck', '未核准')
    fs.mkdirSync(box, { recursive: true }); this.inside(path.join('.deck', '未核准'))
    const { name, ext } = path.parse(rel); let to, i = 1
    do { to = path.join(box, name + (i > 1 ? `-${i}` : '') + ext); i++ } while (fs.existsSync(to))
    fs.renameSync(from, to); return path.relative(this.dir, to)
  }
  putBack(from, rel) {
    const to = path.join(this.dir, rel); this.inside(path.dirname(rel))
    if (fs.existsSync(to)) throw Err`原本的位置已經有同名的檔案，請先移開。`
    fs.renameSync(this.inside(from), to)
  }
}
