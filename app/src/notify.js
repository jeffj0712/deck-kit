// AI 需要使用者處理時的系統通知。只寫簡報名稱與要做的事，不放內容。
const SAY = {
  permit: () => 'AI 要執行一個動作，等你同意',
  pending: p => (p?.type === 'questions' ? `有 ${p.questions.length} 題等你回答` : `${{ storyline: '故事線', ghostdeck: 'Ghost deck', template: '樣板頁', final: '完稿' }[p?.stage] || '內容'}等你審閱`),
  halt: () => '流程暫停，需要你處理',
  done: () => '簡報已完成',
}
/** 狀態從 old 變成 now 時要通知的文字；不需要通知時回傳空字串。key 用來判斷是不是同一件事。 */
export function message(old, now, pending) {
  if (!SAY[now.status] || old.key === now.key) return ''
  return SAY[now.status](pending)
}
