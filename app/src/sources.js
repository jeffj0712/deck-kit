// 原始素材：使用者放進簡報資料夾的檔案。AI 只應讀取，不應改寫。
// 素材先備份到 .deck/素材備份，AI 執行期間有變更時提醒使用者，可以還原。
import fs from 'node:fs'
import path from 'node:path'
import { Err } from './i18n.js'

const FLOW = /^(brief|storyline|ghostdeck)\.md$/i
const MAX = 100 * 1024 * 1024 // 太大的檔案不備份，只提醒
export const BACKUP = '.deck/素材備份'

export class Sources {
  constructor(dir, store) { Object.assign(this, { dir, store }) }
  full(rel) { return path.join(this.dir, rel) }
  backup(rel) { return path.join(this.dir, ...BACKUP.split('/'), rel) }

  /** 資料夾裡的一般檔案：{ 相對路徑: 時間與大小 }。略過隱藏檔、流程檔與舊版。 */
  files(sub = '', depth = 0, out = {}) {
    for (const e of fs.readdirSync(this.full(sub), { withFileTypes: true })) {
      if (/^(\.|~\$)/.test(e.name) || Object.keys(out).length > 2000) continue
      const rel = sub ? `${sub}/${e.name}` : e.name
      if (e.isDirectory()) { if (depth < 4 && !['node_modules', '舊版', '__pycache__'].includes(e.name)) this.files(rel, depth + 1, out) }
      else if (e.isFile() && !FLOW.test(rel)) { const s = fs.statSync(this.full(rel)); out[rel] = `${s.mtimeMs}:${s.size}` }
    }
    return out
  }
  has(rel) { return !!this.store.sources?.[rel.split(path.sep).join('/')] }

  /** 每輪開始前：上一輪結束後才出現的檔案是使用者放的，列為素材；使用者自己改過的素材更新備份。 */
  begin(legacy = []) {
    const s = this.store, now = this.files(), first = !s.known
    if (first && legacy.length) s.known = Object.keys(now).filter(n => !legacy.includes(n)) // 舊版沒有記錄，以任務裡列的素材為準
    const known = new Set(s.known || []), old = s.sources || {}
    s.sources = {}
    const open = new Set((s.alerts || []).filter(a => a.kind === 'source').map(a => a.name)) // 還沒處理的提醒：備份留著，才能還原
    for (const n of open) if (old[n]) s.sources[n] = old[n]
    const own = [...new Set([s.final, ...(s.work || [])])].filter(Boolean).flatMap(f => ['_製作版', '_AI初稿'].map(t => f.replace(/\.pptx$/i, t + '.pptx'))) // 由應用產生，不是素材
    for (const [n, v] of Object.entries(now)) if (!open.has(n) && !own.includes(n) && (n in old || !known.has(n))) { if (old[n] !== v || !this.saved(n)) this.save(n); s.sources[n] = v }
  }
  /** 使用者用應用加入的檔案。AI 執行期間加入時，也不會被當成 AI 產生的。 */
  add(rel) { const s = fs.statSync(this.full(rel)); if (!s.isFile() || FLOW.test(rel)) return; this.save(rel); (this.store.sources ||= {})[rel] = `${s.mtimeMs}:${s.size}` }
  saved(rel) { return this.versioned(rel) || fs.existsSync(this.backup(rel)) || fs.statSync(this.full(rel)).size > MAX }
  /** 第一層的 pptx 已經有版本紀錄，不重複備份。 */
  versioned(rel) { return /\.pptx$/i.test(rel) && !rel.includes('/') }
  save(rel) {
    if (this.versioned(rel) || fs.statSync(this.full(rel)).size > MAX) return
    const to = this.backup(rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.rmSync(to, { force: true })
    fs.copyFileSync(this.full(rel), to, fs.constants.COPYFILE_FICLONE)
  }

  /** 每輪結束後：回傳這一輪被改寫或刪除的素材，並記下目前有哪些檔案。 */
  end() {
    const s = this.store, now = this.files(), out = []
    for (const [n, v] of Object.entries(s.sources || {})) if (now[n] !== v && !this.versioned(n) && !this.same(n)) out.push({ name: n, gone: !(n in now), backup: fs.existsSync(this.backup(n)) })
    s.known = Object.keys(now)
    return out
  }
  same(rel) { try { return fs.readFileSync(this.full(rel)).equals(fs.readFileSync(this.backup(rel))) } catch { return false } }
  /** 還原成執行前的內容。目前的內容不同時先另存一份，回傳另存的位置。 */
  restore(rel) {
    if (!this.has(rel) || !fs.existsSync(this.backup(rel))) throw Err`找不到這份素材的備份`
    const to = this.full(rel); let kept = ''
    if (fs.existsSync(to) && !this.same(rel)) {
      const { dir, name, ext } = path.posix.parse(rel), base = path.posix.join('.deck/素材還原前', dir, name)
      let n = 1; while (fs.existsSync(this.full(`${base}_${n}${ext}`))) n++
      kept = `${base}_${n}${ext}`; fs.mkdirSync(path.dirname(this.full(kept)), { recursive: true }); fs.copyFileSync(to, this.full(kept), fs.constants.COPYFILE_EXCL)
    }
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(this.backup(rel), to)
    const s = fs.statSync(to); this.store.sources[rel] = `${s.mtimeMs}:${s.size}`
    return kept
  }
  /** 使用者確認目前的內容沒問題：以目前內容更新備份。 */
  accept(rel) { if (this.has(rel) && fs.existsSync(this.full(rel))) { this.save(rel); const s = fs.statSync(this.full(rel)); this.store.sources[rel] = `${s.mtimeMs}:${s.size}` } }
}
