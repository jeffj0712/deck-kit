// 簡報資料夾：呼叫 Python 腳本讀取狀態、核准、產生縮圖。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'

const sha = b => createHash('sha256').update(b).digest('hex')
export const TEXTS = ['brief.md', 'storyline.md', 'ghostdeck.md']
const PPTX = /\.(pptx|potx|pptm)$/i

export function run(cmd, args, { env, cwd, input, timeout = 120000 } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false
    const end = r => { if (!done) { done = true; clearTimeout(t); resolve(r) } }
    const p = spawn(cmd, args, { env, cwd, windowsHide: true })
    const t = setTimeout(() => { p.kill(); end({ code: -1, out, err: err + '執行逾時' }) }, timeout)
    p.stdout.setEncoding('utf8').on('data', d => { out += d })
    p.stderr.setEncoding('utf8').on('data', d => { err += d })
    p.on('error', e => end({ code: -1, out, err: e.message }))
    p.on('close', code => end({ code, out, err }))
    p.stdin.on('error', () => {})
    p.stdin.end(input || '')
  })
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
      if (!this.py) return { code: -1, out: '', err: '找不到 Python 3' }
    }
    return run(this.py[0], [...this.py[1], ...args], { env: this.env, ...opt })
  }

  async json(script, args, input) {
    const r = await this.python([path.join(this.pyDir, script), this.scripts, ...args], { timeout: 330000, input })
    if (/PackageNotFoundError|BadZipFile/.test(r.err)) throw new Error('這份 pptx 已損壞，或不是有效的 pptx。可以從版本紀錄還原。')
    if (r.code !== 0) throw new Error(r.err.trim().split('\n').pop() || '腳本執行失敗')
    return JSON.parse(r.out)
  }

  state() { return this.json('deck_state.py', [this.dir], JSON.stringify(this.store.approval?.record || null)) }

  /** 限制在簡報資料夾內，連結指到外面也不接受。 */
  inside(rel) {
    const root = fs.realpathSync(this.dir), full = fs.realpathSync(path.resolve(root, rel))
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error('檔案不在簡報資料夾內')
    return full
  }

  async pptx(rel) {
    const full = this.inside(rel)
    if (!/\.pptx$/i.test(full)) throw new Error('只能開啟 pptx')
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
    const full = this.inside(rel); if (!/\.md$/i.test(full)) throw new Error('不支援的檔案')
    return /ghostdeck/.test(path.basename(full)) ? { pages: (await this.json('deck_state.py', [this.dir, full])).pages } : { text: fs.readFileSync(full, 'utf8') }
  }

  /** 移到「舊版」資料夾，不覆蓋同名檔。 */
  archive(rel) {
    const from = this.inside(rel), old = path.join(this.dir, '舊版')
    if (!/\.pptx$/i.test(from)) throw new Error('只能處理 pptx')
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
    if (!a) throw new Error('核准沒有寫入：' + (r.err.trim() || r.out || '關卡沒有回應'))
    if (hash && a.record.sha256 !== hash) {
      fs.rmSync(path.join(this.dir, '.deck', 'approved.json'), { force: true }); this.store.approval = null
      throw new Error('ghost deck 剛才又有變更，沒有核准。請重新看過。')
    }
    this.store.approval = a
    if (!this.approved()) throw new Error('ghost deck 剛才又有變更，沒有核准。請重新看過。')
    return msg
  }

  /** 工具執行前的關卡檢查。規則與 plugin 的 hook 相同，但核准以應用保存的為準，出錯時一律擋下。 */
  async gate(input) {
    if (this.approved() && this.diskApproval()?.record.sha256 !== this.store.approval.record.sha256) this.writeApproval() // plugin 的 hook 讀資料夾裡的紀錄
    const r = await this.python([path.join(this.pyDir, 'gate_app.py'), this.scripts, this.dir], { cwd: this.dir, input: JSON.stringify({ approval: this.store.approval?.record || null, event: input }), timeout: 15000 })
    if (r.code !== 0 || /gate 錯誤/.test(r.err)) return { deny: 'deck-kit 關卡無法執行，為安全起見先擋下：' + r.err.trim().slice(-200) }
    if (!r.out.trim()) return {}
    const h = JSON.parse(r.out).hookSpecificOutput
    return h?.permissionDecision === 'deny' ? { deny: h.permissionDecisionReason } : {}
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
    if (fs.existsSync(to)) throw new Error('原本的位置已經有同名的檔案，請先移開。')
    fs.renameSync(this.inside(from), to)
  }
}
