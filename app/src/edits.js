// AI 執行期間，使用者也可能在 PowerPoint 改同一份 pptx。每次變動都留一份，這一輪結束時找出沒有留下來的修改。
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { Msg, keep } from './i18n.js'

const sha = b => createHash('sha256').update(b).digest('hex')
/** pptx 是 zip，結尾記錄還沒寫完時先不讀。 */
export const whole = b => { const i = b.lastIndexOf(Buffer.from('PK\x05\x06')); return i >= 0 && i > b.length - 66000 }

export class Edits {
  constructor(deck, versions) { Object.assign(this, { deck, versions, seen: null, list: [], told: new Set() }) }

  /** 每輪開始，目前的檔案都已經存成版本。 */
  begin() {
    this.versions.clearHeld(true); this.list = []; this.told = new Set(); this.seen = null
    this.at = Date.now(); this.versions.pinned.clear()
    const v = this.versions.read(); for (const [n, l] of Object.entries(v)) if (l.length) this.versions.pin(n, l.at(-1).n)
    this.base = Object.fromEntries(Object.entries(v).filter(([, l]) => l.length).map(([n, l]) => [n, path.join(this.versions.dir, l.at(-1).file)]))
  }

  /**
   * 記下有變動的 pptx。run：變動期間正在執行的指令代號，分不清是誰改的；沒有指令在執行就是使用者改的。
   * ghost deck 沒有有效核准時不記錄，由關卡處理。
   */
  scan(run) {
    if (!this.deck.approved()) { this.seen = null; return }
    let now; try { now = this.deck.pptxTimes() } catch { return }
    if (!this.seen) { this.seen = now; return }
    for (const [name, t] of Object.entries(now)) {
      if (this.seen[name] === t) continue
      try {
        const data = fs.readFileSync(path.join(this.deck.dir, name)); if (!whole(data)) continue
        const isNew = !(name in this.seen), hash = sha(data); this.seen[name] = t
        if (this.last(name)?.hash === hash) continue
        if (run) { this.list.push({ name, hash, run, file: this.versions.hold(name, data) }); continue }
        const last = this.last(name), v = this.versions.save(name, Msg`你在 AI 執行期間的修改`, null, last?.n); if (!v || isNew) continue
        if (v.n === last?.n) this.list.splice(this.list.indexOf(last), 1)
        this.versions.pin(name, v.n); this.list.push({ name, hash, n: v.n, file: path.join(this.versions.dir, v.file) }); this.told.add(name)
      } catch { /* 檔案正在寫入，下次再讀 */ }
    }
  }
  last(name) { return this.list.findLast(x => x.name === name) }

  /** 還沒告訴 AI 的手動修改。 */
  news() { const l = [...this.told]; this.told.clear(); return l }

  /** 這一輪結束：回傳 { lost: [{ name, n, sure, texts }], kept: [[檔名, 版本]] }。中間內容沒有疑慮的就不留。 */
  async finish() {
    const out = { lost: [], kept: [] }
    try {
      for (const name of new Set(this.list.map(x => x.name))) {
        const cur = path.join(this.deck.dir, name), here = fs.existsSync(cur), end = here ? sha(fs.readFileSync(cur)) : ''
        const l = this.list.filter(x => x.name === name), mid = l.filter(x => x.hash !== end)
        if (!mid.length) continue
        const first = this.base[name], files = [...(first && fs.existsSync(first) ? [first] : []), ...l.map(x => x.file), ...(here ? [cur] : [])]
        const read = await this.deck.slideTexts(files), at = f => read[files.indexOf(f)]
        for (const x of mid) {
          const prev = at(l[l.indexOf(x) - 1]?.file || first), me = at(x.file); if (!prev) continue // 這一輪才新增的檔案
          const texts = gone(prev, me, here ? at(cur) : { slides: [] }), sure = !!x.n
          // 一個指令只留下一種內容，就是指令寫的。同時出現兩種以上，或檔案屬性顯示剛由 PowerPoint 存檔，才可能是使用者改的
          const mixed = x.run === 'background' || new Set(l.filter(y => y.run === x.run).map(y => y.hash)).size > 1, office = me.modified !== prev.modified && Date.parse(me.modified.slice(0, 19).replace(' ', 'T') + 'Z') >= this.at - 60000
          if (!sure && !office && !(mixed && texts.length)) continue
          const n = x.n || this.versions.adopt(name, x.file, Msg`執行期間的內容，可能有你的修改`)
          if (texts.length) out.lost.push({ name, n, sure, texts }); else out.kept.push([name, n])
        }
      }
    } finally { this.versions.pinned.clear(); this.versions.clearHeld(); this.list = [] }
    return out
  }
}

/** prev 改成 me 的內容，有哪些沒有留在 end。回傳 [{ page, text }]。 */
export function gone(prev, me, end) {
  const all = d => d.slides.flat(), set = l => new Set(l), P = set(all(prev).map(x => x[0])), M = set(all(me).map(x => x[0])), E = set(all(end).map(x => x[0]))
  const key = x => x.join('\n'), PB = set(all(prev).map(key)), EB = set(all(end).map(key)), out = []
  const boxes = (d, t) => all(d).filter(x => x[0] === t && x[1]).map(x => x[1])
  me.slides.forEach((s, i) => s.forEach(x => {
    if (!P.has(x[0])) { if (!E.has(x[0])) out.push({ page: i + 1, text: x[0].slice(0, 80) }) } // 新寫的字不見了
    else if (x[1] && !PB.has(key(x)) && !EB.has(key(x)) && boxes(prev, x[0]).some(b => boxes(end, x[0]).includes(b))) out.push({ page: i + 1, ...keep('text', Msg`「${x[0].slice(0, 40)}」的位置或大小`) }) // 移動後又回到原位
  }))
  const told = new Set(out.map(x => x.page)) // 同一頁已經列出新寫的字，就不再列被取代的舊字
  prev.slides.forEach((s, i) => s.forEach(x => { if (!told.has(i + 1) && !M.has(x[0]) && E.has(x[0])) out.push({ page: i + 1, ...keep('text', Msg`刪掉的「${x[0].slice(0, 40)}」又出現`) }) }))
  return out.filter((x, i) => out.findIndex(y => y.page === x.page && y.text === x.text) === i).slice(0, 20)
}
