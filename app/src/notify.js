// AI 需要使用者處理時的系統通知。只寫簡報名稱與要做的事，不放內容。
import { T } from './i18n.js'

const STAGE = { storyline: () => T`故事線等你審閱`, ghostdeck: () => T`Ghost deck 等你審閱`, template: () => T`樣板頁等你審閱`, final: () => T`完稿等你審閱` }
const SAY = {
  permit: () => T`AI 要執行一個動作，等你允許`,
  pending: p => (p?.type === 'questions' ? T`有 ${p.questions.length} 題等你回答` : STAGE[p?.stage]?.() || T`內容等你審閱`),
  halt: () => T`流程暫停，需要你處理`,
  done: () => T`簡報已完成`,
}
/** 狀態從 old 變成 now 時要通知的文字；不需要通知時回傳空字串。key 用來判斷是不是同一件事。 */
export function message(old, now, pending) {
  if (!SAY[now.status] || old.key === now.key) return ''
  return SAY[now.status](pending)
}
