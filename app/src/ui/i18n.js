'use strict';
// 多語系。程式裡直接寫繁體中文，翻譯放在 src/locales/<語言>.json，以中文原文為鍵，{0}、{1} 是代入的內容。
// 主程式與畫面共用這個檔案：畫面用 <script> 載入，主程式用 import 載入，都從 globalThis 取用。
//   T`…`    立刻換成目前語言的字串，用在畫面、對話框與通知。
//   Msg`…`  留著原文與內容，之後才換語言。會存檔的文字（對話紀錄、版本說明、暫停原因）用這個，切換語言時舊紀錄也會跟著換。
//   Err`…`  帶有 Msg 的錯誤，message 是中文。
//   List(分隔, […])  把幾段接起來，也可以是上面幾種。{ o: 對象 } 是評語的對象，見 objName。
//   Key`…`  資料裡固定用中文的值（例如評語類型），只登記要翻譯，顯示時用 dyn()。
// 送給 AI 的文字與存進簡報資料夾的值一律是中文，不經過這裡。
(() => {
  const NAME = 'PPTSD', SOURCE = 'zh-Hant'
  let lang = SOURCE, tables = []
  const keyOf = s => s.reduce((a, x, i) => a + `{${i - 1}}` + x)
  const find = k => { for (const t of tables) if (typeof t[k] === 'string') return t[k]; return k }
  /** 訊息裡的內容要能存成 JSON：錯誤換成它帶的訊息。 */
  const plain = x => (x instanceof Error ? x.m || x.message : x ?? '')
  /** look：查翻譯的函式。{0|question|questions} 依數量選字；{0:lower} 把開頭換成小寫，用在句子中間。 */
  function fmt(x, look) {
    if (x == null) return ''
    if (x instanceof Error) return fmt(plain(x), look)
    if (typeof x !== 'object') return String(x)
    if (x.o !== undefined) return look === find ? objName(x.o) : x.o
    if (x.j !== undefined) return x.a.map(y => fmt(y, look)).filter(Boolean).join(look(x.j))
    return look(x.k).replace(/\{(\d+)(?::(lower)|\|([^{}|]*)\|([^{}|]*))?\}/g, (_, i, lower, one, many) => {
      const v = fmt(x.a?.[i], look)
      return lower ? v.slice(0, 1).toLowerCase() + v.slice(1) : one === undefined ? v : v === '1' ? one : many
    })
  }
  /** 評語的對象，例如「標題」「支撐點 2」「表格「…」」，存的是中文，這裡換語言。使用者或 AI 寫的內容不動。 */
  const objName = s => String(s ?? '').replace(/(^|、)(?:(文字|圖表|表格|圖形|故事線)「([^「」]*)」|(標題|圖表|資料來源|講者備註|空白處)|支撐點 (\d+))(?=$|[、（]|等 \d)/g,
    (_, a, kind, text, x, n) => (a && T`、`) + (kind ? T`${find(kind)}「${text}」` : n ? T`支撐點 ${n}` : find(x)))
    .replace(/等 (\d+) 個物件$/, (_, n) => T`等 ${n} 個物件`).replace(/（原 P(\d+)，這一頁已不在）$/, (_, n) => T`（原 P${n}，這一頁已不在）`)
  const Msg = (s, ...a) => ({ k: keyOf(s), ...(a.length ? { a: a.map(plain) } : {}) })
  /** 用分隔符號接起來的清單，空的略過。分隔符號也會換語言，例如「、」換成「, 」。 */
  const List = (sep, a) => ({ j: sep, a: a.filter(Boolean).map(plain) })
  const zh = x => fmt(x, k => k), tr = x => fmt(x, find)
  const T = (s, ...a) => tr(Msg(s, ...a))
  globalThis.i18n = {
    NAME, SOURCE, T, Msg, List, zh, tr, objName,
    Err: (s, ...a) => { const m = Msg(s, ...a); return Object.assign(new Error(zh(m)), { m }) },
    Key: s => s[0],
    /** 資料裡固定的中文值換成目前語言；不在翻譯檔裡的原樣傳回。 */
    dyn: s => (typeof s === 'string' ? find(s) : s),
    /** 會存檔的文字：欄位本身是中文，另外在「欄位_m」留下可以換語言的內容。 */
    keep: (field, x) => { x = x instanceof Error ? plain(x) : x; return x && typeof x === 'object' ? { [field]: zh(x), [field + '_m']: x } : { [field]: x } },
    /** 顯示 keep 存下的文字。舊版存的只有中文，查得到翻譯就換。 */
    show: (o, field) => (o?.[field + '_m'] ? tr(o[field + '_m']) : find(o?.[field] ?? '')),
    /** l：語言代碼；t：翻譯表，依序查找，都沒有時用中文原文。 */
    use(l, t = []) { lang = l; tables = l === SOURCE ? [] : t },
    get lang() { return lang },
  }
})()
