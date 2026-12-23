// pptx 與 brief、故事線、ghost deck 的版本紀錄：工作檔只有一個，每輪的結果存在簡報資料夾的 .deck/versions/。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Err, Msg, keep } from './i18n.js'

export const KEEP = 10 // 每個檔案保留最近幾版；使用者同意過的版本另外保留

export class Versions {
  constructor(deck) { this.deck = deck; this.dir = path.join(deck.dir, '.deck', 'versions'); this.pinned = new Set() } // pinned：這一輪還要用到的版本，先不清掉

  read() { try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')) } catch { return {} } }
  write(index) {
    const f = path.join(this.dir, 'index.json')
    fs.writeFileSync(f + '.tmp', JSON.stringify(index)); fs.renameSync(f + '.tmp', f)
  }

  /** 給介面的清單，新的在前。 */
  list() {
    return Object.fromEntries(Object.entries(this.read()).map(([name, l]) => [name, l.map(({ file, hash, ...v }) => ({ ...v, path: `.deck/versions/${file}` })).reverse()]))
  }

  /** label：字串或 Msg，說明這一版怎麼來的。replace：最新一版是這個編號時，用新的內容取代它。
   *  內容和最新一版相同就不重複存。回傳新版本，沒有存則回傳 null。 */
  save(name, label, notes, replace) {
    const src = this.deck.inside(name), mtime = fs.statSync(src).mtimeMs
    const index = this.read(), list = Object.hasOwn(index, name) ? index[name] : [], last = list.at(-1)
    if (last?.mtime === mtime) return null
    const data = fs.readFileSync(src), hash = createHash('sha256').update(data).digest('hex')
    if (last?.hash === hash) { last.mtime = mtime; this.write(index); return null }
    if (replace && last?.n === replace && !last.kept) { index[name] = list.slice(0, -1); this.write(index); this.remove(last.file) } // 同一輪連續存檔，只留最後一份
    else replace = 0
    return this.add(name, data, hash, mtime, label, notes, replace)
  }
  pin(name, n) { this.pinned.add(`${name}\n${n}`) }
  add(name, data, hash, mtime, label, notes, as) {
    const index = this.read(), list = Object.hasOwn(index, name) ? index[name] : [], last = list.at(-1)
    fs.mkdirSync(this.dir, { recursive: true }); this.deck.inside(path.join('.deck', 'versions'))
    const n = as || (last?.n || 0) + 1, { name: stem, ext } = path.parse(name), file = `${stem}_第${n}版${ext}`, to = path.join(this.dir, file)
    fs.rmSync(to, { force: true })
    fs.writeFileSync(to, data, { mode: 0o444 }) // 唯讀，避免用 PowerPoint 開啟時改到紀錄
    const v = { n, file, at: Date.now(), ...keep('label', label), hash, mtime, ...(notes?.length ? { notes } : {}) }
    const all = [...list, v], old = all.filter(x => !x.kept).slice(0, -KEEP).filter(x => x !== v && !this.pinned.has(`${name}\n${x.n}`))
    index[name] = all.filter(x => !old.includes(x)); this.write(index)
    for (const x of old) this.remove(x.file)
    return v
  }
  /** AI 執行期間的中間內容先放在這裡，這一輪結束時才決定要不要列入版本。回傳檔案位置。 */
  hold(name, data) {
    const box = path.join(this.dir, '執行中'), to = path.join(box, `${Date.now()}_${name}`)
    fs.mkdirSync(box, { recursive: true }); this.deck.inside(path.join('.deck', 'versions', '執行中'))
    fs.writeFileSync(to, data); return to
  }
  /** 把一份暫存的內容列為一版。回傳版本編號。 */
  adopt(name, file, label) {
    const data = fs.readFileSync(file), hash = createHash('sha256').update(data).digest('hex')
    const had = this.read()[name]?.find(v => v.hash === hash); if (had) return had.n
    return this.add(name, data, hash, 0, label).n
  }
  /** 清掉暫存。上次執行到一半就關閉時，先把留下的內容列為版本。 */
  clearHeld(rescue) {
    const box = path.join(this.dir, '執行中'); if (!fs.existsSync(box)) return
    if (rescue) for (const f of fs.readdirSync(box).sort()) try { this.adopt(f.replace(/^\d+_/, ''), path.join(box, f), Msg`上次中斷前的內容`) } catch { /* 略過讀不到的 */ }
    fs.rmSync(box, { recursive: true, force: true })
  }

  remove(file) {
    const f = path.join(this.dir, path.basename(file))
    try { fs.chmodSync(f, 0o644); fs.rmSync(f) } catch { /* 已經不在 */ }
  }

  /** 最上層的 pptx、brief、故事線、ghost deck 各存一版。notes 是這一輪的評語：{ 檔名: [...] }。回傳有新版本的檔名。 */
  saveAll(label, { notes, pptxOnly } = {}) {
    const out = [], failed = []
    for (const n of Object.keys(pptxOnly ? this.deck.pptxTimes() : this.deck.times())) {
      try { const v = this.save(n, typeof label === 'function' ? label(n) : label, notes?.[n]); if (v) out.push([n, v.n]) } catch (e) { failed.push(Msg`${n}：${e}`) }
    }
    return { saved: out, failed }
  }

  /** 使用者同意的版本不受保留數量限制。 */
  keep(name, label) {
    this.save(name, label)
    const index = this.read(), last = index[name]?.at(-1)
    if (last) { Object.assign(last, keep('kept', label)); this.write(index) }
  }

  /** 先存下目前內容，再把舊版寫回工作檔，並記成新的一版。 */
  restore(name, n) {
    const v = this.read()[name]?.find(x => x.n === n)
    if (!v) throw Err`找不到這個版本`
    const data = fs.readFileSync(path.join(this.dir, path.basename(v.file)))
    if (createHash('sha256').update(data).digest('hex') !== v.hash) throw Err`這個版本的檔案已損壞，沒有還原。`
    const dst = path.join(fs.realpathSync(this.deck.dir), path.basename(name))
    if (fs.existsSync(dst)) { this.deck.inside(name); this.save(name, Msg`還原前的內容`) } // 檔案被刪掉時直接放回
    fs.writeFileSync(dst, data)
    this.save(name, Msg`還原自第 ${n} 版`)
  }
}
