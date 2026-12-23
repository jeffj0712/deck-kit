// 完稿後要交付的檔案：由應用產生製作版（頁碼代碼換成實際頁碼），並檢查還有沒有「待補」與沒換掉的代碼。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Msg, keep } from './i18n.js'

const EXT = /\.pptx$/i
export const TAGS = /_(製作版|發布版|AI初稿)\.pptx$/i
const outOf = src => (/_製作版\.pptx$/i.test(src) ? src : src.replace(EXT, '_製作版.pptx'))

export class Delivery {
  /** 結果存在 store.delivery：{ path, state, issues, src, made, key }。
   *  state：ok 由應用產生；edited 你改過製作版；stale 你改過製作版，之後完稿又有修改，所以沒有自動更新；failed 產生失敗。 */
  constructor({ deck, store, versions, tmpDir }) { Object.assign(this, { deck, store, versions, tmpDir }) }
  full(rel) { return path.join(this.deck.dir, rel) }
  hash(rel) { return createHash('sha256').update(fs.readFileSync(this.full(rel))).digest('hex') }
  /** 完稿與製作版目前的時間與大小，沒有變動就不必重做。 */
  key() {
    const src = this.store.final; if (!src || !EXT.test(src) || !fs.existsSync(this.full(src))) return ''
    return [src, ...[src, outOf(src)].map(n => { try { const s = fs.statSync(this.full(n)); return `${s.mtimeMs}:${s.size}` } catch { return '-' } })].join('|')
  }
  ready() { const k = this.key(); return !k || this.store.delivery?.key === k }

  /** force：使用者要求重新產生，目前的製作版先存成一版。 */
  async update(force) {
    const src = this.store.final, out = src && outOf(src), old = this.store.delivery?.path === out ? this.store.delivery : {}
    if (!this.key()) { this.store.delivery = null; return }
    if (out === src) { this.store.delivery = { path: out, state: 'ok', issues: (await this.deck.scan(out)).issues, key: this.key() }; return }
    const box = fs.mkdtempSync(path.join(this.tmpDir, 'deck-out-')), tmp = path.join(box, 'out.pptx')
    try {
      this.deck.inside(src)
      const has = fs.existsSync(this.full(out)), s = this.hash(src), o = has ? this.hash(out) : '', r = await this.deck.make(src, tmp, has ? out : '')
      const next = { path: out, src: s, made: old.made }
      if (this.hash(src) !== s) return // 產生期間完稿又變了，下次重做
      if (has && !force && (r.same || (o !== old.made && (old.src === s || (!old.src && this.time(out) >= this.time(src)))))) {
        Object.assign(next, r.same ? { state: 'ok', made: o, issues: r.issues } : { state: 'edited', issues: (await this.deck.scan(out)).issues })
      } else if (has && !force && o !== old.made) Object.assign(next, { state: 'stale', src: old.src || '-', issues: (await this.deck.scan(out)).issues })
      else {
        if (has && !out.includes('/')) this.versions.save(out, Msg`重新產生前的製作版`)
        fs.copyFileSync(tmp, this.full(out)); this.own(out, Msg`由應用產生的製作版`)
        Object.assign(next, { state: 'ok', made: this.hash(out), issues: r.issues })
      }
      this.store.delivery = { ...next, key: this.key() }
    } catch (e) { this.store.delivery = { ...old, path: out, state: 'failed', ...keep('error', e), issues: old.issues || [], key: this.key() } } finally { fs.rmSync(box, { recursive: true, force: true }) }
  }
  /** 使用者決定沿用自己改過的製作版，不採用之後的完稿。 */
  keep() { const d = this.store.delivery; if (d?.state === 'stale') Object.assign(d, { state: 'edited', src: this.hash(this.store.final) }) }
  time(rel) { return fs.statSync(this.full(rel)).mtimeMs }

  /** 完稿內容另存一份 AI 初稿，供日後比對使用者改了什麼。 */
  draft(src) {
    const to = src.replace(EXT, '_AI初稿.pptx'); this.deck.inside(src)
    fs.copyFileSync(this.full(src), this.full(to)); this.own(to, Msg`AI 初稿`)
  }
  /** 應用自己寫的檔案存成一版，下一輪不會被當成使用者的手動修改。 */
  own(rel, label) { if (rel.includes('/')) return; this.versions.save(rel, label); (this.store.pptxSeen ||= {})[rel] = this.time(rel) }
}
