// 問答紀錄：使用者回答過的每一題，存在簡報資料夾的 .deck/qa.json，不設數量上限。
import fs from 'node:fs'
import path from 'node:path'
import { REPLY, answerText } from './engine.js'

const STAGES = { storyline: '故事線', ghostdeck: 'Ghost deck', template: '樣板頁', final: '完稿' }
const NONE = /^（沒有回答.*）$/

export class QA {
  constructor(dir) { this.dir = path.join(dir, '.deck'); this.file = path.join(this.dir, 'qa.json'); this.list = null }

  exists() { return fs.existsSync(this.file) }
  read() {
    if (this.list) return this.list
    if (!this.exists()) return []
    try { this.list = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (!Array.isArray(this.list)) throw new Error() } catch {
      fs.renameSync(this.file, this.file + `.壞檔-${Date.now()}`); this.list = [] // 讀不懂時留下原檔，不覆蓋
    }
    return this.list
  }
  write(list) {
    fs.mkdirSync(this.dir, { recursive: true })
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(list, null, 1)); fs.renameSync(this.file + '.tmp', this.file)
    this.list = list
  }

  /** agreed：這次同時同意了哪個階段，例如「樣板頁」。 */
  add(pending, answers, agreed, at = Date.now()) {
    const review = pending.type === 'review'
    this.write([...this.read(), {
      at, stage: review ? `審閱${STAGES[pending.stage] || ''}` : '提問', title: review ? pending.pptx || '' : pending.title, agreed,
      items: (pending.questions || []).map(q => ({ q: q.question, basis: q.basis, a: answerText(answers[q.id]) })), extra: answerText(answers[REPLY]),
    }])
  }

  /** 送出的評語也一起留存。 */
  addComments(target, comments, at = Date.now()) { this.write([...this.read(), { at, stage: '評語', title: target, items: [], comments }]) }
  /** AI 回報的處理結果，記在同一則評語上。by：代號對應到結果。 */
  addResults(by) {
    const list = this.read(), hit = list.flatMap(e => e.comments || []).filter(c => c.code && by.has(c.code)); if (!hit.length) return
    for (const c of hit) { const r = by.get(c.code); c.result = { status: r.status, note: r.note || '' } }
    this.write(list)
  }
  /** 沒有送到 AI 而還給使用者時，拿掉那次的紀錄。 */
  remove(at) { if (at) this.write(this.read().filter(e => e.at !== at)) }

  /** 舊版沒有存問答。第一次開啟時，從 AI 的對話紀錄把答案找回來。 */
  recover(projects, sessionId) {
    if (this.exists() || !/^[\w-]+$/.test(sessionId || '')) return
    const out = [], ids = new Set()
    for (const d of fs.existsSync(projects) ? fs.readdirSync(projects) : []) {
      const f = path.join(projects, d, sessionId + '.jsonl')
      if (!fs.existsSync(f)) continue
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        let m; try { m = JSON.parse(line) } catch { continue }
        if (m.type !== 'user' || m.isSidechain || ids.has(m.uuid)) continue
        ids.add(m.uuid)
        const c = m.message?.content
        const e = parseAnswers(typeof c === 'string' ? c : (Array.isArray(c) ? c : []).filter(b => b.type === 'text').map(b => b.text).join('\n\n'))
        if (e) out.push({ at: Date.parse(m.timestamp) || 0, ...e })
      }
    }
    if (out.length) this.write(out.sort((a, b) => a.at - b.at))
  }
}

/** 把送給 AI 的回答文字還原成題目與答案；不是回答時回傳 null。 */
export function parseAnswers(text) {
  const head = /使用者已回答「(.*)」：\n|使用者對這次審閱的回答：\n/.exec(text)
  if (!head) return null
  let body = '\n' + text.slice(head.index + head[0].length)
  body = body.split(/\n\n(?=使用者(?:還沒有同意|在上一輪|審閱 ))/)[0]
  const [qs, extra = ''] = body.split(/\n補充說明：/)
  const items = qs.split(/\n(?=\d+\. .*\n {3}答：)/).flatMap(s => {
    const m = /^\s*\d+\. (?:\[[^\]\n]*\] )?(.*)\n {3}答：([\s\S]*)$/.exec(s)
    return m ? [{ q: m[1], a: NONE.test(m[2].trim()) ? '' : m[2].trim() }] : []
  })
  if (!items.length && !extra) return null
  return { stage: head[1] === undefined ? '審閱' : '提問', title: head[1] || '', agreed: /已審閱並同意(.*?)，/.exec(text)?.[1], items, extra: extra.trim() }
}
