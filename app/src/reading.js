// 把 Word、Excel 與舊 pptx 轉成文字給 AI 讀。AI 不必自己寫程式擷取，使用者也少看幾張同意卡。
import fs from 'node:fs'
import path from 'node:path'
import { Err, keep } from './i18n.js'

const KIND = /\.(docx|xlsx|xlsm|pptx)$/i, OLD = /\.(doc|xls|ppt)$/i
const MAX = 100 * 1024 * 1024
export const TEXT_DIR = '.deck/素材文字'

export class Reading {
  /** store.texts：{ 素材: { v 原檔的時間與大小, out 轉好的檔案, error, told 已經告訴 AI } } */
  constructor(deck, store) { Object.assign(this, { deck, store }) }

  /** 轉換新增或有變更的素材。回傳 { done, failed }，都是這一次處理的檔名。 */
  async update(stopped = () => false) {
    const old = this.store.texts || {}, now = this.store.texts = {}, done = [], failed = []
    for (const [name, v] of Object.entries(this.store.sources || {})) {
      if (!KIND.test(name) && !OLD.test(name)) continue
      const out = `${TEXT_DIR}/${name}.md`, was = old[name]
      if (was?.v === v && (was.error || fs.existsSync(path.join(this.deck.dir, out)))) { now[name] = was; continue }
      if (was && (this.store.final === name || this.store.work?.includes(name))) { now[name] = was; continue } // 已經成為工作檔，AI 自己改的不必再轉
      if (stopped()) continue
      try {
        if (OLD.test(name)) throw Err`這是舊版 Office 格式，請另存成新格式（docx、xlsx 或 pptx）再加入。`
        const src = this.deck.inside(name), size = fs.statSync(src).size
        if (size > MAX) throw Err`檔案超過 100 MB，沒有轉成文字。`
        fs.mkdirSync(path.join(this.deck.dir, TEXT_DIR), { recursive: true })
        await this.deck.extract(src, path.join(this.deck.inside(TEXT_DIR), ...`${name}.md`.split('/')))
        now[name] = { v, out }; done.push(name)
      } catch (e) { now[name] = { v, ...keep('error', e) }; failed.push(name) }
    }
    return { done, failed }
  }

  /** 還沒告訴 AI 的轉換結果。沒有就回傳空字串。 */
  note() {
    const l = Object.entries(this.store.texts || {}).filter(([, t]) => !t.told), ok = l.filter(([, t]) => t.out), bad = l.filter(([, t]) => t.error)
    return [ok.length && `應用已把這些素材轉成文字，請直接讀轉好的檔案：\n${ok.map(([n, t]) => `- ${n}：${t.out}`).join('\n')}`,
      bad.length && `這些素材沒有轉成文字：\n${bad.map(([n, t]) => `- ${n}：${t.error}`).join('\n')}`].filter(Boolean).join('\n')
  }
  told() { for (const t of Object.values(this.store.texts || {})) t.told = true }
}
