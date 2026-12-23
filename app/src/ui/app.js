'use strict'
const api = window.deck
const { T, Key, dyn, show, tr, objName } = i18n // 文字與翻譯的規則寫在 i18n.js
const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')
let S = null, view = 'home', sayTimer, env = null
let busy = false, armed = 0 // armed：新的待審項目出現的時間
const fresh = () => ({ target: null, page: 0, data: {}, loading: {}, draft: null, sel: 0, land: true, filter: '', over: false, find: false, q: '' })
let R = fresh()

function say(t) { $('say').textContent = t; clearTimeout(sayTimer); sayTimer = setTimeout(() => { $('say').textContent = '' }, 5000) }
async function ask(name, arg) {
  const r = await api[name](arg)
  if (r.error) { say(r.error); throw new Error(r.error) }
  return r.ok
}
const act = (name, arg) => ask(name, arg).catch(() => undefined)
async function update(name, arg) { const s = await act(name, arg); if (s) take(s); return s }

// ---- 資料裡固定用中文的值，顯示時換成目前的語言 ----
/** 文字在投影片的哪裡，由 Python 腳本標示。 */
const whereName = s => { const m = /^(?:表格第 (\d+) 列第 (\d+) 欄|支撐點 (\d+))$/.exec(s || ''); return !m ? dyn(s) : m[3] ? T`支撐點 ${m[3]}` : T`表格第 ${m[1]} 列第 ${m[2]} 欄` }
/** 存下的回答：「選擇：…。補充：…」與「待補」是應用加上的。 */
const answerOf = s => { const m = /^選擇：([^]*?)。補充：([^]*)$/.exec(s || ''); return m ? T`選擇：${dyn(m[1])}。補充：${m[2]}` : s === '待補' ? T`待補` : s }
const commentLine = c => T`${esc(objName(c.object))}：${esc([dyn(c.kind), c.text].filter(Boolean).join(T`，`))}`
/** 核准後改了哪裡，由 Python 腳本逐行列出。認不得的行照原樣顯示。 */
const CHANGES = [[/^實質變更（(\d+) 處）：$/, m => T`實質變更（${m[1]} 處）：`], [/^非實質變更（(\d+) 處）：$/, m => T`非實質變更（${m[1]} 處）：`], [/^⋯⋯共 (\d+) 處$/, m => T`⋯⋯共 ${m[1]} 處`],
  [/^- 刪除原 P(\d+)「(.*)」$/, m => T`- 刪除原 P${m[1]}「${m[2]}」`], [/^- 新增 P(\d+)「(.*)」$/, m => T`- 新增 P${m[1]}「${m[2]}」`], [/^- 頁序：「(.*)」由 P(\d+) 移到 P(\d+)$/, m => T`- 頁序：「${m[1]}」由 P${m[2]} 移到 P${m[3]}`],
  [/^- 頁碼(?:順延|變更)：(.*)$/, m => T`- 頁碼變更：${m[1].replaceAll('、', T`、`)}`], [/^- P(\d+) ([^：]+)：(.*)$/, m => T`- P${m[1]} ${dyn(m[2])}：${change(m[3])}`], [/^- 頁面以外的說明文字：(.*)$/, m => T`- 頁面以外的說明文字：${change(m[1])}`]]
const change = s => { const r = /^「(.*)」→「(.*)」$/.exec(s), m = /^(刪除|新增)「(.*)」$/.exec(s); return r ? T`「${r[1]}」→「${r[2]}」` : !m ? s : m[1] === '刪除' ? T`刪除「${m[2]}」` : T`新增「${m[2]}」` }
const changesText = t => t.split('\n').map(l => { for (const [r, f] of CHANGES) { const m = r.exec(l); if (m) return f(m) } return dyn(l) }).join('\n')
/** 縮圖工具的訊息。開頭認得就換語言，其餘是系統的錯誤內容。 */
const toolNote = s => { const m = /^縮圖產生失敗：([^]*)$/.exec(s || ''); return m ? T`縮圖產生失敗：${m[1]}` : dyn(s) }

/** 詢問視窗。buttons：[[值, 文字, 是否主要]]，回傳按下的值；按 Esc 或「取消」是空字串。 */
function choose(title, body, buttons) {
  const d = $('dlg'); if (d.open) d.close('')
  d.innerHTML = `<form method="dialog" class="grid"><h2 id="dlgt">${esc(title)}</h2>${body}<div class="row">${buttons.map(([v, t, go]) => `<button value="${v}" ${go ? 'class="go"' : ''}>${esc(t)}</button>`).join('')}<button value="">${T`取消`}</button></div></form>`
  d.returnValue = ''; d.showModal()
  return new Promise(r => d.addEventListener('close', () => r(d.returnValue), { once: true }))
}
// 連結可能來自 AI 或素材：先列出真正的網址，確認後才開啟
for (const t of ['click', 'auxclick']) document.addEventListener(t, async e => {
  const a = e.target.closest?.('a[href]'); if (!a) return
  e.preventDefault(); const u = a.href
  if (await choose(T`要用瀏覽器開啟這個網址嗎？`, `<p class="pre url">${esc(u)}</p>`, [['go', T`開啟`, 1]])) act('openUrl', u)
})

// ---- 草稿：打字時就存，切換畫面或重新開啟後還在 ----
const unsaved = {} // 還沒確認寫入的草稿，避免被較舊的狀態蓋掉
function draft(key, value) {
  if (value == null) delete S.deck.drafts[key]; else S.deck.drafts[key] = value
  const u = unsaved[key] = { value }
  act('draft', { key, value }).finally(() => { if (unsaved[key] === u) delete unsaved[key] })
}
/** 游標在主畫面的輸入欄，不論有沒有字。 */
const inField = () => { const a = document.activeElement; return $('main').contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) }
const typing = () => { const a = document.activeElement; return $('main').contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && !!a.value.trim() }

// ---- 狀態更新 ----
function take(s) {
  const old = S?.deck; let jump = false; S = s // jump：換到新的待審內容，一定要整個重畫
  const d = s.deck
  if (d && old?.dir === d.dir) for (const [k, u] of Object.entries(unsaved)) if (u.value == null) delete d.drafts[k]; else d.drafts[k] = u.value
  const back = d && old?.dir === d.dir && d.log.slice(-3).find(x => x.back && !old.log.some(o => o.at === x.at && o.text === x.text))
  if (back) say(back.text)
  if (!d && !['home', 'settings'].includes(view)) view = 'home'
  if (d && old?.dir !== d.dir) { R = { ...fresh(), target: d.drafts.at || null }; if (R.target) R.page = lastPage(d, R.target); ans = noAns(); view = d.pending ? pendingView(d.pending) : 'chat' }
  else if (d?.pending && old?.pending?.id !== d.pending.id && !(back && d.running)) { // 送出新訊息時放回的待審項目，不打斷目前的對話
    // 正在寫東西時不跳走，改用上方的通知
    // 停在審稿或對話時直接帶到新內容；在別的分頁時不拉走
    armed = Date.now()
    if (!['chat', 'review'].includes(view) || R.draft || typing() || (view === 'review' && inField())) R.wait = d.pending.id; else { view = pendingView(d.pending); jump = true; st = null }
  }
  render(!jump && old && d && old.dir === d.dir)
}
const pendingView = p => { leave(); R.wait = null; R.shut = false; if (p.type === 'review') { move({ target: p.pptx || p.stage, first: S.deck.drafts.jumped !== p.id, over: false }); if (R.first) draft('jumped', p.id) } else R.ver = 0; return 'review' }
/** 上次停在這份文件的第幾頁。 */
const lastPage = (d, t) => d?.drafts['p:' + t] || 0
/** 換到別的文件或頁面。寫到一半的評語先收好。 */
function move(to) { leave(); if (to.target !== R.target) { R.cmp = 0; R.over = false; R.filter = '' } R = { ...R, ver: 0, page: lastPage(S.deck, to.target), first: false, sel: 0, land: true, moved: true, ...to } }
api.onChange(take)
/** 按下系統通知：直接到需要處理的地方。 */
api.onGoto(s => { take(s); if (S.deck) go(S.deck.pending ? pendingView(S.deck.pending) : 'chat') })

function render(soft) {
  drawHead(); drawNotice(); drawPermit()
  // 使用者正在輸入時不重畫主畫面，避免打到一半的字不見
  const a = document.activeElement
  if (soft && view === 'review' && $('main').dataset.view === view && (held() || painted === paintKey())) { drawList(); return } // 圈選到一半、選單開著或內容沒變時，只更新面板
  if (soft && $('main').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && $('main').dataset.view === view) { if (view === 'chat') drawLog(); if (view === 'review') { painted = ''; drawList() } return }
  $('main').dataset.view = view
  ;({ home: drawHome, settings: drawSettings, chat: drawChat, review: drawReview, qa: drawQA })[view]()
}
const go = v => { sync(); document.activeElement?.blur(); $('say').textContent = ''; view = v; render() }
/** 送出或核准後留在原本的文件，在面板顯示進度。還沒有任何文件時才到對話。 */
const stay = () => go(view === 'review' && targets().length ? 'review' : 'chat')
let painted = '' // 目前畫面對應的內容；空字串代表有更新還沒畫上去
let down = false // 滑鼠按著：這時重畫會讓點擊落空
const held = () => down || !!st || !!document.querySelector('.menu[open]')
/** 剛才因為正在輸入、圈選或開著選單而沒畫的更新，放開後補上。 */
const catchUp = () => { if (S?.deck && view === 'review' && $('main').dataset.view === view && !held() && !inField() && painted !== paintKey()) drawReview() }
addEventListener('pointerdown', () => { down = true }, true)
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { down = false; setTimeout(catchUp) }, true)
$('main').addEventListener('focusin', e => { const q = !down && e.target.closest('[data-q]'); if (q && ans.p) enterQ(q) }) // 用 Tab 移到題目時
$('main').addEventListener('focusout', () => setTimeout(catchUp))
const paintKey = () => { const d = S.deck; return JSON.stringify([d.files, d.versions, d.lost, d.fileError, d.pending?.id, d.running, d.status, d.final]) }

/** 頁碼清單，太多時只列前幾頁。 */
const pageList = (l, max = 8) => (l.length > max ? T`${l.slice(0, max).map(n => 'P' + n).join(T`、`)} 等 ${l.length} 頁` : l.map(n => 'P' + n).join(T`、`))
/** ghost deck 需要（重新）核准，AI 才能動 pptx。正在看 ghost deck 時，面板已經有說明與按鈕，不重複提醒。 */
function needGhost() {
  const d = S.deck, f = d?.files; if (!f?.pages?.length || !d.started || d.running || d.gone || f.approval === 'valid' || (view === 'review' && R.target === 'ghostdeck' && !viewing())) return ''
  const old = f.approval === 'stale' || f.foreign, first = d.pending?.stage === 'ghostdeck' && f.approval !== 'stale'
  if (first || (!old && d.step < 3 && !(d.step === 2 && !d.pending && f.pptx.length))) return '' // 還沒走到核准這一步，或正在請使用者審閱
  return `<div><span>${old ? `${f.approval === 'stale' || f.changed.length ? T`Ghost deck 在上次核准後有變更，要重新核准，AI 才能繼續修改 pptx。` : T`這份 Ghost deck 不是在這個應用核准的，要在這裡核准一次，AI 才能繼續修改 pptx。`}${f.changed.length ? T`有變更的頁面：${pageList(f.changed)}。` : ''}` : T`Ghost deck 還沒有核准。核准後，AI 才能製作或修改 pptx。`}</span><button class="go" data-halt="ghost">${old ? T`查看並重新核准` : T`查看並核准`}</button></div>`
}
/** 開到上層資料夾，簡報其實在子資料夾裡。 */
function inside() {
  const l = S.deck?.running || S.deck?.gone ? [] : S.deck?.inside || []; if (!l.length) return ''
  return `<div><span>${T`簡報的 brief 與 ghost deck 在子資料夾${l.slice(0, 3).map(x => T`「${esc(x)}」`).join(T`、`)}裡，要改到那裡才能審閱與核准。目前的對話、題目與回答會一起帶過去。`}</span>${l.slice(0, 3).map(x => `<button class="go" data-into="${esc(x)}">${l.length > 1 ? T`改到「${esc(x)}」` : T`改到子資料夾繼續`}</button>`).join('')}</div>`
}
function drawNotice() {
  const p = S.deck?.pending, on = p && R.wait === p.id
  $('notice').innerHTML = on ? `<span>${p.type === 'questions' ? T`AI 已完成這一輪，有 ${p.questions.length} 題等你回答。` : T`AI 已完成這一輪，等你審閱新的內容。`}${filled(R.draft) || typing() ? T`你正在寫的內容會保留。` : ''}</span><button class="go">${T`查看`}</button>` : ''
  const b = (a, x, t) => `<button data-alert="${a.id}" data-act="${x}">${t}</button>`
  const d = S.deck, h = d?.halt, h1 = (t, btn) => `<div><span>${t}</span>${btn}</div>`, hb = (x, t, go) => `<button ${go ? 'class="go"' : ''} data-halt="${x}">${t}</button>`
  const src = a => `<div><span>${a.gone ? T`原始素材「${esc(a.name)}」在 AI 執行期間被刪除或移走。` : T`原始素材「${esc(a.name)}」在 AI 執行期間有變更。`}${a.backup ? T`如果不是你做的，可以還原成執行前的內容，目前的內容會另存一份。` : T`檔案太大，沒有備份。請確認是不是你做的。`}</span>${a.backup ? b(a, 'restore', T`還原素材`) : ''}${a.gone ? '' : b(a, 'open', T`開啟位置`)}${b(a, 'ok', a.gone ? T`不需要，關閉提醒` : T`保留現狀`)}</div>`
  const over = a => `<div><span>${a.sure ? T`「${esc(a.name)}」在 AI 執行期間有你的手動修改，後來被 AI 蓋掉。內容已存成第 ${a.n} 版：` : T`「${esc(a.name)}」在 AI 執行期間有其他變動，可能是你的手動修改，後來被 AI 蓋掉。內容已存成第 ${a.n} 版：`}${a.texts.slice(0, 3).map(t => `P${t.page} ${esc(show(t, 'text'))}`).join(T`；`)}${a.texts.length > 3 ? T`，共 ${a.texts.length} 處` : ''}</span><button data-cmp="${esc(a.name)}" data-n="${a.n}">${T`並排比較`}</button>${b(a, 'mend', T`請 AI 放回`)}${b(a, 'ok', T`不需要，關閉提醒`)}</div>`
  $('alerts').innerHTML = (l => l.length > 1 ? [h1(T`另有 ${l.length} 份簡報等你處理。`, `<button data-halt="home">${T`查看清單`}</button>`)] : l.map(x => h1(T`另一份簡報「${esc(x.name)}」：${STATUS()[x.status]}。`, `<button data-other="${esc(x.dir)}">${T`前往`}</button>`)))(S.recent.filter(x => x.dir !== d?.dir && ['permit', 'pending', 'halt'].includes(x.status))).join('')
    + (d?.gone ? h1(T`找不到這份簡報的資料夾，可能已改名、搬移或刪除。重新指定位置後，對話、評語與進度都會接續。`, `<button class="go" data-halt="relocate">${T`重新指定位置`}</button>`) : '')
    + (d?.retry ? h1(T`連線異常：${esc(show(d.retry, 'why'))}正在自動重試（第 ${d.retry.attempt} 次，最多 ${d.retry.max} 次）。`, '') : '')
    + (h && !d.running ? h1(`<strong>${esc(show(h, 'title'))}</strong>${h.retry ? ` ${T`剛才送出的內容，AI 還沒有處理。`}` : ''}`, hb('retry', h.retry ? T`重試` : T`繼續`, true) + (h.action === 'settings' ? hb('settings', T`前往設定`) : '') + (h.back === 'content' ? hb('back', T`放回，先不送`) : h.back === 'pending' ? hb('back', T`回到剛才的審閱`) : '') + (view === 'chat' ? '' : hb('chat', T`查看對話`)) + (h.back ? '' : hb('ok', T`關閉提醒`))) : '')
    + inside() + needGhost()
    + (d?.alerts || []).map(a => a.kind === 'source' ? src(a) : a.kind === 'overwritten' ? over(a) : `<div><span>${{ moved: T`ghost deck 還沒核准，AI 的指令就產生了「${esc(a.name)}」，已先移走。如果是你自己放的，請放回。`, changed: T`ghost deck 還沒核准，「${esc(a.name)}」在 AI 執行指令時被改寫。檔案沒有移動，請確認是不是你改的。`, unsure: T`ghost deck 還沒核准，資料夾裡出現了「${esc(a.name)}」。檔案沒有移動，請確認是不是你放的。` }[a.kind]}</span>${a.kind === 'moved' ? b(a, 'back', T`放回資料夾`) : a.kind === 'changed' && a.n ? b(a, 'restore', T`還原成執行前`) : ''}${b(a, 'open', T`開啟位置`)}${b(a, 'ok', a.kind === 'moved' ? T`不需要，關閉提醒` : T`保留現狀`)}</div>`).join('')
}
/** 流程的五個步驟。說明寫給第一次使用的人看。 */
const STEPS = () => [[T`開工提問`, T`AI 讀過素材後，逐題確認目的、聽眾和要做的決定。`], [T`故事線`, T`整份簡報要說服對方的主張，以及先後順序。`], ['Ghost deck', T`每一頁的標題、重點與圖表規劃，還沒有正式版面。核准後才會製作 pptx。`], [T`樣板頁`, T`先做一兩頁 pptx，確認版型與配色。`], [T`完稿`, T`整份 pptx。同意後就完成。`]]
function stepsBar() {
  const d = S.deck; if (!d.started || !['chat', 'review'].includes(view)) return ''
  const n = d.step; if (n > 4) return `<ol class="steps" aria-label="${T`流程步驟`}"><li class="past"><i aria-hidden="true">✓</i><span>${T`五個步驟都完成`}</span></li></ol>`
  return `<ol class="steps" aria-label="${T`流程步驟`}">${STEPS().map(([t, x], i) => `<li class="${i < n ? 'past' : ''}" ${i === n ? 'aria-current="step"' : ''} title="${T`${t}：${esc(x)}`}"><i aria-hidden="true">${i < n ? '✓' : i + 1}</i><span>${t}</span></li>`).join('')}</ol>`
}
const STATUS = () => ({ permit: T`等你允許`, running: T`AI 執行中`, pending: T`等你處理`, halt: T`已暫停`, done: T`已完成`, idle: '' })
$('alerts').onclick = async e => {
  const d = e.target.dataset
  if (d.other) return openDeck(d.other)
  if (['settings', 'chat', 'home'].includes(d.halt)) return go(d.halt)
  if (d.into) { e.target.disabled = true; if (await update('deckInto', d.into)) go('review'); else drawNotice(); return }
  if (d.halt === 'ghost') { const { pages: l, changed } = S.deck.files, i = l.findIndex(p => p.page === changed[0]); move({ target: 'ghostdeck', ...(i >= 0 ? { page: i } : {}) }); return go('review') }
  if (d.halt === 'relocate') return relocate(S.deck.dir)
  if (d.halt) { e.target.disabled = true; if (!await update('halt', d.halt)) drawNotice(); return }
  if (d.cmp) { move({ target: d.cmp }); R.cmp = +d.n; return go('review') }
  if (d.alert && await update('alert', { id: d.alert, action: d.act }) && d.act === 'mend') { go('chat'); $('msg')?.focus(); say(T`已寫好訊息，確認後按「送出」。`) } }
async function openDeck(dir) { if (await update('deckOpen', dir)) go(S.deck.pending ? pendingView(S.deck.pending) : 'chat') }
async function relocate(dir) { if (await update('deckRelocate', dir)) go(S.deck.pending ? pendingView(S.deck.pending) : 'chat') }
$('notice').onclick = e => { if (e.target.closest('button') && S.deck?.pending) go(pendingView(S.deck.pending)) }

function drawHead() {
  const d = S.deck, tab = (v, t, n) => `<button data-view="${v}" ${view === v ? 'aria-current="page"' : ''}>${t}${n ? `<b>${n}</b>` : ''}</button>`
  $('head').innerHTML = `<div class="top"><h1>${d ? esc(d.name) : i18n.NAME}</h1>
    ${d ? `<span class="dim status">${d.running ? '<span class="dot"></span>' : ''}${[d.status === 'pending' ? '' : STATUS()[d.status], d.running && d.queue.length && T`${d.queue.length} 則待送`].filter(Boolean).join(T`，`)}</span>${d.cost ? `<span class="dim" title="${T`這份簡報到目前為止的估計用量`}">${T`約 US$${d.cost.toFixed(2)}`}</span>` : ''}${d.autoRun ? `<span class="auto ${d.running ? 'on' : ''}">${T`指令自動允許中`}<button class="link" data-do="askagain">${T`改回逐次詢問`}</button></span>` : ''}${d.running ? `<button data-do="stop">${T`停止`}</button>` : ''}<button data-do="folder">${T`開啟資料夾`}</button>` : ''}</div>
    <div class="bar"><nav>${tab('home', T`簡報清單`)}${d ? tab('chat', T`對話`) + tab('review', T`審稿`, d.pending ? d.pending.type === 'review' ? T`待審` : T`${d.pending.questions.length} 題` : unsent().length ? T`${unsent().reduce((n, x) => n + x.n + x.u, 0)} 則未送` : '') + tab('qa', T`紀錄`) : ''}${tab('settings', T`設定`, S.settings.hasKey ? 0 : '!')}</nav>${d ? stepsBar() : ''}</div>`
}
$('head').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return
  if (b.dataset.view) go(b.dataset.view === 'review' && R.wait && S.deck?.pending?.id === R.wait && !filled(R.draft) ? pendingView(S.deck.pending) : b.dataset.view)
  else if (b.dataset.do === 'stop') act('stop')
  else if (b.dataset.do === 'askagain') update('askAgain')
  else if (b.dataset.do === 'folder') act('openFile', '.')
}

function drawPermit() {
  const p = S.deck?.permissions[0]
  if ($('permit').dataset.id === (p?.id || '')) return
  $('permit').dataset.id = p?.id || ''
  if (!p) { $('permit').innerHTML = ''; return }
  const risky = p.outside.length || p.net || p.source || p.scripts.some(x => x.cut), ghostOk = S.deck.files?.approval === 'valid'
  const title = p.source ? T`AI 要改寫原始素材「${esc(p.file)}」` : p.makes && ghostOk ? T`AI 要製作或修改投影片` : p.shell ? T`AI 要執行一個指令` : p.outside.length ? T`AI 要讀取簡報資料夾以外的內容` : p.file ? T`AI 要對「${esc(p.file)}」使用 ${esc(p.tool)}` : T`AI 要使用 ${esc(p.tool)}`
  $('permit').innerHTML = `<strong>${title}${T`，要允許嗎？`}</strong>
    ${p.why ? `<p>${esc(p.why)} <span class="tag">${T`AI 的說明，未經驗證`}</span></p>` : ''}${p.makes && ghostOk ? `<p class="dim">${T`目前的檔案已經存成版本，可以還原。`}</p>` : ''}
    ${p.source ? `<p class="err">${T`允許後 AI 會改寫這個檔案，備份可以還原。`}</p>` : ''}${p.outside.length ? `<p class="err">${T`看起來會碰到簡報資料夾以外的位置：`}${p.outside.map(esc).join(T`、`)}</p>` : ''}${p.net ? `<p class="err">${T`看起來會連到網路（${esc(p.net)}）。`}</p>` : ''}${p.auto ? `<p class="dim">${T`自動允許不包含這類動作，所以仍要問你。`}</p>` : ''}
    ${p.shell && !risky ? `<p class="dim">${T`初步檢查沒有發現資料夾以外的位置或網路連線，但可能有遺漏。`}</p>` : ''}
    <details id="code" ${risky ? 'open' : ''}><summary>${p.shell ? p.scripts.length ? T`查看指令與 ${p.scripts.length} 份腳本` : T`查看指令` : T`查看內容`}</summary><div class="scroll"><pre>${esc(p.detail)}</pre>${p.scripts.map(s => `<p class="dim">${T`會執行的腳本：${esc(s.path)}（${s.text.split('\n').length} 行）`}</p>${s.cut ? `<p class="err">${T`檔案太長，以下只有前面一部分。`}</p>` : ''}<pre>${esc(s.text)}</pre>`).join('')}</div></details>
    <p class="dim">${p.shell ? T`指令會以你的帳號權限執行。` : ''}${T`不允許就不會執行；流程若因此停下，可以按「繼續」請 AI 換一種做法。`}${p.shell && !p.auto ? `<br>${T`選「不再詢問」後，只有看起來會碰到資料夾外或網路的指令才會問你；到關閉這份簡報為止，可隨時在上方改回。`}` : ''}</p>
    <div class="row"><button class="go" data-ok="1">${T`允許`}</button>${p.shell && !p.auto ? `<button data-ok="2">${T`允許，之後資料夾內的指令不再詢問`}</button>` : ''}<button data-ok="0">${T`不允許`}</button></div>`
  if (!typing()) $('permit').focus({ preventScroll: true }) // 焦點放在卡片本身，不放在「允許」，避免誤按
}
$('permit').onclick = e => { const v = e.target.dataset.ok; if (v) act('permit', { id: $('permit').dataset.id, ok: v !== '0', all: v === '2' }) }

// ---- 簡報清單 ----
function drawHome() {
  $('main').innerHTML = `<div class="grid narrow">${S.settings.hasKey ? '' : `<div class="card row"><span>${T`開始前，請先設定 AI 的連線方式。`}</span><button class="go" data-a="settings">${T`前往設定`}</button></div>`}
    <form class="card grid" id="new"><h2>${T`新的簡報`}</h2><label>${T`名稱`}<input id="name" placeholder="${T`例如：徵審改善`}" maxlength="80" required></label><div class="row"><button class="go">${T`選擇位置並建立`}</button><button type="button" data-a="pick">${T`開啟既有簡報`}</button></div></form>
    <div class="card grid"><h2>${T`最近的簡報`}</h2><div class="decks">${S.recent.map(r => `<div class="split deckrow"><button class="link" data-open="${esc(r.dir)}" ${r.exists ? '' : 'disabled'}>${esc(r.name)}</button><span class="dim pre">${r.started ? `<span class="ink">${r.step > 4 ? T`五個步驟都完成` : T`第 ${r.step + 1} 步，${STEPS()[r.step][0]}`}</span>${r.status === 'idle' || (r.status === 'done' && r.step > 4) ? '' : `${T`，`}<em>${STATUS()[r.status]}</em>`}${T`，${when(r.at)} 更新`}` : T`還沒開始`}<br>${esc(r.dir)}${r.exists ? '' : T`（找不到）`}</span>${r.exists ? '' : `<button class="link" data-relocate="${esc(r.dir)}">${T`重新指定位置`}</button>`}<button class="link" data-forget="${esc(r.dir)}">${T`從清單移除`}</button></div>`).join('') || `<p class="dim">${T`還沒有簡報。`}</p>`}</div></div></div>`
  $('new').onsubmit = e => { e.preventDefault(); update('deckCreate', { name: $('name').value }).then(s => s && go('chat')) }
}

// ---- 連線設定 ----
let form = null
function drawSettings() {
  const s = S.settings; form ||= { mode: s.mode, baseUrl: s.baseUrl, model: s.model, auth: s.auth, apiKey: '' }
  const gw = form.mode === 'gateway'
  $('main').innerHTML = `<div class="grid narrow"><form class="card grid" id="conn"><h2>${T`AI 連線方式`}</h2>
    <div class="row" role="group" aria-label="${T`連線方式`}"><button type="button" data-mode="anthropic" aria-pressed="${!gw}">${T`Claude 官方 API`}</button><button type="button" data-mode="gateway" aria-pressed="${gw}">${T`公司提供的 API`}</button></div>
    ${gw ? `<p class="dim">${T`以下三項請向公司的資訊單位索取，並確認服務支援 Claude 格式（/v1/messages）。`}</p><label>${T`服務網址（base_url）`}<input id="f-baseUrl" value="${esc(form.baseUrl)}" placeholder="https://ai.example.com" spellcheck="false" autocomplete="off"><span class="dim">${T`貼上公司給的網址即可，結尾有沒有 /v1 都可以。`}</span></label>` : `<p class="dim">${T`到 Claude Console 建立 API key。費用依用量計算，和 Claude 訂閱方案分開。`}</p>`}
    <label>API key<input id="f-apiKey" type="password" value="${esc(form.apiKey)}" placeholder="${s.keySaved ? T`已儲存，留空表示不變更` : s.hasKey ? T`已填寫，關閉應用後要重新填寫` : ''}" spellcheck="false" autocomplete="off"><span class="dim">${s.canEncrypt ? T`加密後存在這台電腦，加密金鑰由作業系統保管。` : T`這台電腦無法安全儲存金鑰，關閉應用後要重新填寫。`}</span></label>
    <label>${gw ? T`模型名稱` : T`模型名稱（選填）`}<input id="f-model" value="${esc(form.model)}" placeholder="${gw ? T`公司提供的模型名稱` : T`留空使用預設`}" spellcheck="false" autocomplete="off"></label>
    ${gw ? `<details id="adv" ${form.adv ? 'open' : ''}><summary>${T`進階設定（通常不用改）`}</summary><div class="grid"><label>${T`金鑰標頭`}<select id="f-auth"><option value="bearer" ${form.auth === 'bearer' ? 'selected' : ''}>Authorization: Bearer</option><option value="x-api-key" ${form.auth === 'x-api-key' ? 'selected' : ''}>x-api-key</option></select><span class="dim">${T`不確定就按「測試連線」，會自動判斷。`}</span></label>
    <div class="row"><button type="button" data-a="ca">${T`選擇公司根憑證`}</button><span class="dim pre">${s.caFile ? esc(s.caFile) : T`選填。出現憑證錯誤時才需要。`}</span></div></div></details>` : ''}
    <div class="row"><button class="go">${T`儲存`}</button><button type="button" data-a="test">${T`測試連線`}</button>${s.hasKey ? `<button type="button" data-a="clear">${s.keySaved ? T`刪除已存的金鑰` : T`清除金鑰`}</button>` : ''}</div><p id="result" role="status"></p></form>
    <div class="card grid"><h2>${T`介面語言`}</h2><label>${T`語言`}<select id="lang"><option value="auto">${T`跟隨系統`}</option>${Object.entries(L.langs).map(([k, n]) => `<option value="${k}" lang="${k}" ${k === L.choice ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select><span class="dim">${T`只影響這個應用的畫面。AI 的回覆與簡報內容仍使用繁體中文。`}</span></label></div>
    <div class="card grid"><h2>${T`電腦環境`}</h2><div id="env" class="grid"><p class="dim">${T`檢查中`}</p></div></div></div>`
  for (const k of ['baseUrl', 'apiKey', 'model', 'auth']) { const el = $('f-' + k); if (el) el.oninput = () => { form[k] = el.value; if ($('result').dataset.ok) { $('result').textContent = ''; delete $('result').dataset.ok } } }
  if ($('adv')) $('adv').ontoggle = () => { form.adv = $('adv').open }
  $('lang').onchange = async () => { const v = $('lang').value; $('lang').blur(); await setLang(v).catch(() => {}); render(); $('lang').focus() }
  $('conn').onsubmit = async e => { e.preventDefault(); const s = await act('settingsSave', form); if (s?.confirm) plain(s, 'save'); else if (s) { take(s); form = null; document.activeElement?.blur(); drawSettings(); say(T`已儲存`) } }
  drawEnv()
}
/** 畫面上的設定和已儲存的不同。 */
const dirty = () => { const s = S.settings; return !s.hasKey || !!form.apiKey || ['mode', 'model', ...(form.mode === 'gateway' ? ['baseUrl', 'auth'] : [])].some(k => (form[k] || '') !== (s[k] || '')) }
/** 沒有加密的網址：金鑰送出前先確認。 */
function plain(r, then) {
  $('result').className = 'err'
  $('result').innerHTML = `${esc(r.message)}<span class="row"><button type="button" data-a="plain" data-base="${esc(r.confirm)}" data-then="${then}">${then === 'save' ? T`我了解風險，仍要儲存` : T`我了解風險，仍要測試`}</button></span>`
}
async function drawEnv() {
  env ||= await act('envCheck'); if (!$('env') || !env) return
  const li = (ok, t, no) => `<div class="split"><span>${t}</span><span class="${ok ? 'dim' : 'err'}">${ok ? T`可以使用` : no}</span></div>`
  $('env').innerHTML = li(env.python, 'Python 3' + (env.python ? T`（${esc(env.python)}）` : ''), T`必要，請先安裝`) + li(env.pptx, 'python-pptx', T`必要，尚未安裝`) + li(env.office, T`LibreOffice（完稿縮圖）`, T`沒有時以線框顯示`) + li(env.pdf, T`PDF 轉圖工具（完稿縮圖）`, T`尚未安裝`)
    + `<div class="row">${env.python && !(env.pptx && env.pdf) ? `<button class="go" data-a="install">${T`安裝缺少的 Python 套件`}</button>` : ''}<button data-a="recheck">${T`重新檢查`}</button><a class="dim" href="https://www.libreoffice.org/download/" target="_blank">${T`下載 LibreOffice`}</a></div>`
}

// ---- 進度與對話 ----
function drawChat() {
  const d = S.deck
  if (!d.started) {
    const t = d.drafts.task || {}, files = t.files || [], waiting = unsent()
    $('main').innerHTML = `<form class="card grid narrow" id="begin"><h2>${T`要做什麼簡報？`}</h2>${d.files?.brief ? `<p class="dim">${T`這個資料夾已有簡報檔案，AI 會從目前的進度接著做。`}</p>` : ''}<label>${T`任務說明`}<textarea id="task" placeholder="${T`例如：把 FSD 做成給處長看的簡報，希望核准線上補件方案`}" required>${esc(t.text || '')}</textarea></label>
      <div class="row"><button type="button" data-a="files">${T`加入檔案`}</button>${files.map(f => `<span class="tag file">${esc(f)}<button type="button" class="link" data-dropfile="${esc(f)}" aria-label="${T`移除 ${esc(f)}`}">${T`移除`}</button></span>`).join('') || `<span class="dim">${T`會複製一份到簡報資料夾`}</span>`}</div>
      ${waiting.length ? `<div class="note"><strong>${T`會一併送出的評語`}</strong><ul>${waiting.map(x => `<li>${x.u ? T`${esc(nameOf(x.target))}：${x.n} 則，另有 ${x.u} 則沒寫完，不會送出` : T`${esc(nameOf(x.target))}：${x.n} 則`}</li>`).join('')}</ul><button type="button" class="link" data-a="review">${T`查看或修改`}</button></div>` : ''}
      <div class="note"><strong>${T`開始前請確認`}</strong><ul><li>${S.settings.mode === 'gateway' ? T`任務說明與 AI 讀取的檔案內容，會送到公司的服務：${`<span class="pre">${esc(S.settings.baseUrl)}</span>`}。` : T`任務說明與 AI 讀取的檔案內容，會送到 Anthropic 官方服務（api.anthropic.com）。`}</li><li>${T`AI 可以讀取這個資料夾的所有檔案並新增檔案，不會逐次詢問：`}<span class="pre">${esc(d.dir)}</span></li><li>${T`原始素材會先備份。改寫素材、執行指令、讀取資料夾外的檔案，都會先問你。`}</li></ul></div>
      <details><summary>${T`流程說明（五個步驟）`}</summary><ol>${STEPS().map(([t, x]) => `<li>${T`${`<strong>${t}</strong>`}：${x}`}</li>`).join('')}</ol></details><div><button class="go" ${S.settings.hasKey ? '' : 'disabled'}>${T`開始`}</button>${S.settings.hasKey ? '' : ` <span class="err">${T`請先完成連線設定`}</span>`}</div></form>`
    $('task').oninput = () => draft('task', { ...S.deck.drafts.task, text: $('task').value, files })
    $('begin').onsubmit = e => {
      e.preventDefault(); const b = $('begin').querySelector('button.go'); if (b.disabled) return
      b.disabled = true; b.textContent = T`開始中`
      ask('start', { task: $('task').value, files, groups: groupsOf(waiting.map(x => x.target)) }).then(() => document.activeElement?.blur(), () => { b.disabled = false; b.textContent = T`開始` })
    }
    return
  }
  $('main').innerHTML = `<div class="chat"><div class="scroll" id="scroll"><div class="log" id="log"></div></div><form id="chat"><textarea id="msg" rows="1" aria-label="${T`訊息`}" placeholder="${T`給 AI 的補充說明`}">${esc(d.drafts.msg || '')}</textarea><button type="button" data-a="files">${T`加入檔案`}</button><button class="go">${T`送出`}</button>${filesRow()}</form></div>`
  $('msg').oninput = () => draft('msg', $('msg').value || null)
  $('chat').onsubmit = e => { e.preventDefault(); const t = $('msg').value.trim(); if (!t && !later().length) return; $('msg').value = ''; draft('msg', null); ask('send', t).then(() => { delete S.deck.drafts.files; redrawFiles() }, () => { draft('msg', t); if ($('msg')) $('msg').value = t }) }
  $('msg').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('chat').requestSubmit() } }
  drawLog(true)
}
/** 流程中加入、還沒送出的素材。 */
const later = () => S.deck.drafts.files?.names || []
const filesRow = () => `<div class="row files" id="files">${later().map(f => `<span class="tag file">${esc(f)}<button type="button" class="link" data-dropfile="${esc(f)}" aria-label="${T`移除 ${esc(f)}`}">${T`移除`}</button></span>`).join('')}</div>`
function redrawFiles() { if ($('files')) $('files').outerHTML = filesRow(); drawList() }
function drawLog(force) {
  const sc = $('scroll'); if (!sc) return
  const end = force || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60, d = S.deck
  const open = new Set([...document.querySelectorAll('#log details[open]')].map(x => x.dataset.id))
  const st = l => { const t = [show(l, 'state'), l.failed && T`執行失敗`].filter(Boolean).join(T`，`); return t ? `<span class="${l.failed || /未執行/.test(l.state) ? 'bad' : ''}">${T`（${esc(t)}）`}</span>` : '' }
  const tool = l => (l.detail ? `<details data-id="${esc(l.id)}" ${open.has(l.id) ? 'open' : ''}><summary>${esc(show(l, 'text'))}${st(l)}</summary><pre>${esc(l.detail)}</pre>${l.result ? `<p>${T`檢查結果`}</p><pre>${esc(l.result)}</pre>` : ''}</details>` : esc(show(l, 'text')) + st(l))
  $('log').innerHTML = d.log.map(l => `<div class="${esc(l.kind)}${l.kind === 'ai' ? ' md' : ''}">${l.kind === 'ai' ? md.block(l.text) : l.kind === 'tool' ? tool(l) : esc(l.kind === 'user' && !l.text_m ? l.text : show(l, 'text'))}</div>`).join('') + (d.status === 'done' ? doneCard() : '') + (d.running ? `<div class="info status"><span class="dot"></span>${T`AI 正在處理`}</div>` + d.queue.map(q => `<div class="user wait"><b>${T`待送`}</b>${esc(tr(q))}</div>`).join('') : d.pending ? `<div class="row"><button class="go" data-a="pending">${d.pending.type === 'questions' ? T`前往回答問題` : T`前往審稿`}</button></div>` : '')
  if (end) sc.scrollTop = sc.scrollHeight
}

/** 還沒處理的「待補」與頁碼代碼。link：頁碼可以點，跳到那一頁。 */
function issueList(l, link) {
  const li = (x, i) => `<li>${link ? `<button class="link" data-spot="${x.page}" data-file="${esc(link)}">P${x.page}</button>` : `P${x.page}`} ${x.where && x.where !== '投影片文字' ? T`（${esc(whereName(x.where))}）` : ''}${esc(x.text)}</li>`
  const part = (kind, t) => { const p = l.filter(x => x.kind === kind); return p.length ? `<p><strong>${T`${t}（${p.length} 處）`}</strong></p><ul>${p.slice(0, 30).map(li).join('')}${p.length > 30 ? `<li>${T`另有 ${p.length - 30} 處`}</li>` : ''}</ul>` : '' }
  return part('todo', T`還有「待補」`) + part('ref', T`頁碼代碼沒有換成頁碼`)
}
/** 完成後的下一步：開檔、匯出。主要的檔案是製作版，頁碼代碼已經換成實際頁碼。 */
function doneCard() {
  const f = S.deck.files?.pptx || [], d = S.deck.delivery, src = f.find(x => x.path === S.deck.final)?.path, has = f.some(x => x.path === d?.path)
  const p = has ? d.path : d?.state === 'failed' || !src ? src || f[0]?.path : '', file = (x, t) => (f.some(y => y.path === x) ? `<li><span class="pre">${esc(x)}</span>${T`：`}${t}<button class="link" data-pptx="${esc(x)}" data-a="openpptx">${T`開啟`}</button></li>` : '')
  const wait = d?.making && d.state !== 'stale', stem = src?.replace(/\.pptx$/i, '')
  const body = wait || !p ? (src ? `<p>${T`正在產生要交付的檔案。`}</p>` : '') : `<p class="pre">${T`要交付的檔案：`}<strong>${esc(p)}</strong></p>${d?.state === 'failed' ? `<p class="err">${T`製作版沒有產生成功，以上是原本的完稿：${esc(show(d, 'error'))}`}</p><div><button data-a="remake">${T`重新產生`}</button></div>` : ''}
    ${d?.state === 'edited' ? `<p class="dim">${T`你改過這份檔案，以你改過的內容為準。`}</p>` : ''}${d?.state === 'stale' ? `<div class="warn"><strong>${T`這份製作版不是最新的完稿`}</strong><p>${T`完稿之後又有修改，但你改過這份製作版，所以沒有自動更新。重新產生前，目前這一份會先存成一版。`}</p><div class="row"><button data-a="remake">${T`用最新的完稿重新產生`}</button><button data-a="keepmade">${T`沿用目前這一份`}</button></div></div>` : ''}
    ${d?.issues?.length ? `<div class="warn issues">${issueList(d.issues, p)}</div>` : ''}<p class="dim">${T`交給別人時請用「匯出 pptx」，不要直接給整個資料夾，裡面還有問答、評語與舊版。備註欄會一起匯出，請先確認。`}</p><div class="row"><button class="go" data-pptx="${esc(p)}" data-a="openpptx">${T`用 PowerPoint 開啟`}</button><button data-pptx="${esc(p)}" data-a="exportpptx">${T`匯出 pptx`}</button></div>
    ${has && src && src !== p ? `<details><summary>${T`其他檔案`}</summary><ul>${file(src, T`完稿工作檔，之後請 AI 修改的是這一份。頁碼代碼還沒換掉，不要直接交出去。`)}${file(stem + '_AI初稿.pptx', T`核准完稿時的內容，供日後比對你改了什麼。`)}</ul></details>` : ''}`
  return `<section class="card grid finish"><h2>${T`簡報完成`}</h2>${body}</section>`
}

// ---- 逐題回答 ----
const noAns = () => ({ id: null, p: null, v: {} })
let ans = noAns() // p 是畫面上這組問題；AI 換了一組而畫面還沒更新時，仍以 p 為準
function loadAns(p) {
  if (ans.id === p.id) return
  const old = ans, v = { ...(S.deck.drafts[p.id] || {}) }; let more = false
  // 同一題重新提問時，把已經寫好的答案帶過來
  for (const q of p.questions || []) { const o = old.p?.questions?.find(x => x.question === q.question); if (o && old.v[o.id] && !v[q.id]) { v[q.id] = old.v[o.id]; more = true } }
  if (old.v._reply && !v._reply) { v._reply = old.v._reply; more = true }
  if (old.id && S.deck.drafts[old.id]) draft(old.id, null)
  ans = { id: p.id, p, v }; if (more) draft(p.id, v)
}
/** 回答分成 p（選的建議答案）與 t（自己寫的）。舊版的字串或陣列在這裡換成新格式。 */
function val(q) {
  const v = ans.v[q.id], opts = [...(q.options || []), '待補']
  if (v && typeof v === 'object' && !Array.isArray(v)) return v
  const l = (Array.isArray(v) ? v : [v]).filter(Boolean)
  return { p: l.filter(x => opts.includes(x)), t: l.filter(x => !opts.includes(x)).join('、') }
}
const hasAns = q => { const v = val(q); return v.p.length > 0 || !!v.t.trim() }
/** 題目裡的頁碼指的是哪一份：正在審的那一份；提問時是目前的 pptx，還沒有 pptx 時是 ghost deck。 */
function askedDoc() {
  const p = S.deck.pending; if (!p) return null
  if (p.type === 'review') return p.pptx || (p.stage === 'ghostdeck' ? p.stage : null)
  return (R.target && isDeck() && !TAGS.test(R.target) ? R.target : S.deck.final || S.deck.files?.pptx?.find(x => !TAGS.test(x.path))?.path) || (S.deck.files?.pages?.length ? 'ghostdeck' : null)
}
/** 跳到題目說的那一頁。重畫後，游標和這一題在畫面上的位置都不變。 */
function toAsked(i, page) {
  const t = askedDoc(); if (!t) return
  const card = () => document.querySelector(`[data-q="${i}"]`), top = card().getBoundingClientRect().top, a = document.activeElement, inCard = card().contains(a)
  const key = !inCard ? null : a.tagName === 'TEXTAREA' ? 'textarea' : a.dataset.v !== undefined ? `[data-v="${CSS.escape(a.dataset.v)}"]` : a.dataset.askpage ? `[data-askpage="${a.dataset.askpage}"]` : null, at = key === 'textarea' ? [a.selectionStart, a.selectionEnd] : null
  const sl = t === R.target && !viewing() ? slides() : t === 'ghostdeck' ? S.deck.files.pages : R.data[t]?.slides || [], k = sl.length ? sl.findIndex(s => s.page === page) : page - 1
  if (k < 0) { say(T`目前沒有 P${page}`); return }
  if (t === R.target && k === R.page && !R.over && !R.cmp && !viewing()) return
  move({ target: t, page: k, over: false }); R.cmp = 0; drawReview()
  const c = card(); if (!c) return
  $('pscroll').scrollTop += c.getBoundingClientRect().top - top
  const e = key && c.querySelector(key); if (e) { e.focus({ preventScroll: true }); if (at) e.setSelectionRange(...at) }
}
let askAt = '' // 目前在答的那一題。同一題裡繼續選或打字時不再跳頁
function enterQ(card, again) {
  const i = +card.dataset.q, id = ans.id + ':' + i; if (askAt === id && !again) return
  askAt = id; const l = pages.asked(ans.p.questions[i]); if (l.length) toAsked(i, l[0])
}
function questionCard(q, i, skip) {
  const v = val(q), opts = [...(q.options || []), ...(skip ? ['待補'] : [])]
  const go = askedDoc() ? pages.asked(q) : []
  return `<div class="sec grid ${go.length ? 'jump' : ''}" data-q="${i}"><div class="split"><h3 id="q${i}">${md.inline(q.question)}</h3><span class="tag"></span></div>${go.length ? `<div class="row at"><span class="dim">${T`相關頁面`}</span>${go.map(n => `<button class="link" data-askpage="${n}">P${n}</button>`).join('')}</div>` : ''}${q.basis ? `<div class="dim md">${md.block(q.basis)}</div>` : ''}
    ${opts.length ? `<div class="row" role="group" aria-labelledby="q${i}">${opts.map(o => `<button data-v="${esc(o)}">${o === '待補' ? T`先標待補` : md.inline(o, { links: false }) + (o === q.current ? `<span class="now">${T`目前內容`}</span>` : '')}</button>`).join('')}</div>` : ''}<textarea rows="1" aria-label="${T`自己寫：${esc(q.question)}`}" placeholder="${q.options?.length ? (q.multi ? T`可複選。` : '') + T`補充說明，或自己寫答案` : T`寫下你的回答`}">${esc(v.t)}</textarea></div>`
}
function markQ() {
  const p = ans.p, has = hasAns; if (!p?.questions) return
  document.querySelectorAll('[data-q]').forEach(c => {
    const q = p.questions[c.dataset.q], v = val(q), t = c.querySelector('.tag')
    t.textContent = has(q) ? (v.p[0] === '待補' ? T`待補` : T`已回答`) : q.required ? T`必填` : T`選填`; t.className = 'tag' + (!has(q) && q.required ? ' must' : '')
    c.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', v.p.includes(b.dataset.v)))
  })
  if ($('qn')) $('qn').textContent = T`已回答 ${p.questions.filter(has).length} / ${p.questions.length} 題`
  drawList()
}
function setAnswer(card, v, fromText) {
  const p = ans.p, q = p.questions[card.dataset.q], old = val(q)
  if (fromText) ans.v[q.id] = { p: old.p, t: v }
  else {
    const on = old.p.includes(v), rest = q.multi && v !== '待補' ? old.p.filter(x => x !== v && x !== '待補') : []
    ans.v[q.id] = { p: (on ? rest : [...rest, v]).sort((a, b) => (q.options || []).indexOf(a) - (q.options || []).indexOf(b)), t: old.t }
  }
  draft(p.id, ans.v); markQ()
}

// ---- 問答紀錄 ----
function drawQA() {
  const l = [...S.deck.qa].reverse()
  $('main').innerHTML = `<div class="grid narrow">${l.map(e => `<section class="card grid"><div class="split"><h3>${md.inline([dyn(e.stage), e.stage === '評語' ? dyn(e.title) : e.title].filter(Boolean).join(T`：`))}</h3><span class="dim">${when(e.at)}</span></div>${e.agreed ? `<p class="dim">${T`同時核准了${esc(dyn(e.agreed))}`}</p>` : ''}
    ${e.comments ? `<ol>${e.comments.map(c => `<li>${c.page ? `P${c.page} ` : ''}${commentLine(c)}${c.result ? `<div class="res">${T`AI 回報：`}<b>${esc(dyn(c.result.status))}</b> ${esc(c.result.note || '')}</div>` : ''}</li>`).join('')}</ol>` : ''}<dl>${e.items.map(i => `<dt>${md.inline(i.q)}</dt><dd class="pre ${i.a ? '' : 'dim'}">${esc(answerOf(i.a) || T`沒有回答`)}</dd>`).join('')}${e.extra ? `<dt>${T`其他補充`}</dt><dd class="pre">${esc(answerOf(e.extra))}</dd>` : ''}</dl></section>`).join('') || `<div class="card">${T`還沒有紀錄。回答過的問題與送出的評語會依時間列在這裡。`}</div>`}</div>`
}

// ---- 回答與審稿 ----
// 評語類型以中文存檔並送給 AI，顯示時才換語言
const KINDS = [Key`改文字`, Key`換圖表`, Key`數字有誤`, Key`補資料`, Key`調整版面`, Key`移到附錄`, Key`刪除`]
/** 只列出和這個對象有關的選項。圈選區域時全部列出。 */
const kindsOf = d => KINDS.filter(k => k === d.kind || (d.line !== undefined ? !['換圖表', '調整版面', '移到附錄'].includes(k) : /^(圖表|表格|圖形)/.test(d.object) && d.obj ? k !== '改文字' : d.obj ? k !== '換圖表' : true))
const cs = () => S.deck.drafts['c:' + R.target] || []
const setCs = v => draft('c:' + R.target, v.length ? v : null)
/** 還沒存成評語的草稿，每份文件各自保留。R.draft 是正在編輯的那一則。 */
const es = () => S.deck.drafts['e:' + R.target] || []
const filled = d => !!d && !!(d.text.trim() || d.kind || (d.edit !== undefined && d.edit !== d.from)) // edit：直接修改的文字，from：原文
const dropEs = k => { if (es().some(x => x.k === k)) { const l = es().filter(x => x.k !== k); draft('e:' + R.target, l.length ? l : null) } }
function sync() {
  const d = R.draft; if (!d || !S.deck) return
  if ($('ct')?.dataset.k === d.k) d.text = $('ct').value
  if ($('dt')?.dataset.k === d.k) d.edit = $('dt').value
  const src = d.id && cs().find(c => c.id === d.id), same = src && src.text === d.text && src.kind === d.kind && d.edit === undefined
  if (!filled(d) || same) { dropEs(d.k); return }
  draft('e:' + R.target, [...es().filter(x => x.k !== d.k), { ...d }])
}
function leave() { sync(); R.draft = null }
/** 回到某一頁時，接著寫上次沒寫完的那一則。 */
function land() {
  if (!R.land || viewing()) return
  R.land = false; if (R.draft) return
  const pg = LINES[R.target] ? undefined : slides()[R.page]?.page, d = es().filter(x => x.page === pg).at(-1)
  if (d) R.draft = { ...d }
}
const nameOf = t => ({ brief: 'Brief', storyline: T`故事線`, ghostdeck: 'Ghost deck' })[t] || t
/** 每份文件還沒送出的評語：n 是已存的，u 是沒寫完的。 */
function unsent() {
  const out = {}
  for (const [k, v] of Object.entries(S.deck.drafts)) if (/^[ce]:/.test(k) && v?.length) (out[k.slice(2)] ||= { target: k.slice(2), n: 0, u: 0 })[k[0] === 'c' ? 'n' : 'u'] = v.length
  return Object.values(out)
}
const others = () => unsent().filter(x => x.target !== R.target)

// 看過的頁面以內容記錄：內容改了就回到未看。
// s：看過的內容；v：目前載入的是哪一版；now：這一版各頁的內容；prev：你上次看到的各頁內容，用來判斷「有修改」與「新增」
const mtimeOf = t => S.deck.files.pptx.find(p => p.path === t)?.mtime
const nowKey = () => (isDeck() ? mtimeOf(R.target) : S.deck.files.hash?.[R.target])
const seenRec = () => S.deck.drafts['s:' + R.target] || { s: {}, v: null, now: [], prev: null }
/** 備註與註解有沒有變。舊版的紀錄沒有這一項，當作沒變。 */
const sameNote = (a, b) => a.n === undefined || b.n === undefined || a.n === b.n
/** page 是 -1 時只更新紀錄，不標記看過。 */
function look(sl, page) {
  let r = seenRec()
  if (r.last) { // 舊版的紀錄只有指紋與頁碼
    const to = new Map(sl.map(x => [x.was, x.sig])), sig = k => to.get(k) || k
    r = { s: Object.fromEntries(Object.keys(r.s).map(k => [sig(k), 1])), v: r.v, now: r.last.map((k, i) => ({ sig: sig(k), page: i + 1 })), prev: null }
    if (r.v === R.key) r.now = pages.note(sl)
  }
  if (r.v !== R.key) {
    const now = pages.note(sl), same = r.now.length === now.length && now.every((x, i) => x.sig === r.now[i].sig && sameNote(x, r.now[i]))
    if (same) r = { ...r, v: R.key, now }
    else {
      const was = r.prev && pages.pair(r.prev, r.now).of // 還沒看過就又改了的頁，仍和更早看過的內容比
      const prev = r.v === null ? null : r.now.flatMap((x, i) => (x.sig in r.s || !was ? [x] : was[i] < 0 ? [] : [{ ...r.prev[was[i]], page: x.page }]))
      if (r.v !== null) follow(r.now, now)
      r = { s: Object.fromEntries(Object.entries(r.s).filter(([k]) => r.now.some(x => x.sig === k))), v: R.key, now, prev }
    }
  }
  if (sl[page] && !(sl[page].sig in r.s)) r = { ...r, s: { ...r.s, [sl[page].sig]: 1 } }
  if (r !== S.deck.drafts['s:' + R.target]) draft('s:' + R.target, r)
}
/** 頁碼變動後，還沒送出的評語跟著原本那一頁走。 */
function follow(old, now) {
  const { of } = pages.pair(old, now), to = p => { const i = old.findIndex(x => x.page === p), j = i < 0 ? -1 : of.indexOf(i); return j < 0 ? (i < 0 ? p : 0) : now[j].page }
  const fix = c => { const p = c.page && to(c.page); if (!c.page || p === c.page) return c; return p ? { ...c, page: p } : { ...c, page: undefined, region: undefined, object: `${c.object}（原 P${c.page}，這一頁已不在）` } }
  for (const k of ['c:', 'e:']) { const l = S.deck.drafts[k + R.target]; if (l?.length) { const n = l.map(fix); if (n.some((x, i) => x !== l[i])) draft(k + R.target, n) } }
  if (R.draft) Object.assign(R.draft, fix(R.draft))
}
let pairs = {} // 配對結果，內容沒變就不重算
const memo = (name, key, make) => { if (pairs[name]?.key !== key) pairs[name] = { key, v: make() }; return pairs[name].v }
function seenState(x) {
  const { s, v, now, prev } = seenRec(), seen = x.sig in s
  if (!prev || !now) return { seen, changed: '' }
  const { of } = memo('seen', R.target + v + prev.length, () => pages.pair(prev, now)), j = now.findIndex(p => p.page === x.page)
  return { seen, changed: j < 0 ? '' : of[j] < 0 ? T`新增` : prev[of[j]].sig !== x.sig ? T`有修改` : !sameNote(prev[of[j]], now[j]) ? T`備註有修改` : '' }
}
const TAGS = /_(AI初稿|製作版|發布版)\.pptx$/i
/** 目前檔案的版本清單；R.ver 是正在查看的舊版編號，0 代表目前的檔案。 */
const FILE = { brief: 'brief.md', storyline: 'storyline.md', ghostdeck: 'ghostdeck.md' }
const versions = () => S.deck.versions?.[FILE[R.target] || R.target] || []
const viewing = () => versions().find(v => v.n === R.ver) || null
const shown = () => viewing()?.path || R.target
const isDeck = () => /\.pptx$/i.test(R.target)
const isLost = () => S.deck.lost.includes(R.target)
const stage = () => S.deck.pending?.type === 'review' ? S.deck.pending.stage : null
const LINES = { brief: 'Brief', storyline: Key`故事線` } // 以文字逐行顯示的檔案
function targets() {
  const f = S.deck.files || {}
  return [...(f.brief ? [['brief', 'Brief']] : []), ...(f.storyline ? [['storyline', T`故事線`]] : []), ...(f.pages?.length ? [['ghostdeck', 'Ghost deck']] : []), ...(f.pptx || []).map(p => [p.path, p.path]), ...S.deck.lost.map(n => [n, T`${n}（檔案已不在）`])]
}
/** path：目前的檔案，或某一版的路徑。 */
function slides(path = shown()) {
  if (path === R.target && isLost()) return [] // 檔案已不在，不沿用先前的畫面
  if (R.target === 'ghostdeck') return (path === R.target ? S.deck.files.pages : R.data[path]?.pages || []).map(p => {
    const c = p.chart && !/^無/.test(p.chart), sh = [{ name: '標題', cls: 'title', text: p.title, box: [5, 7, 90, 15] }]
    if (c) sh.push({ name: '圖表', cls: 'chart', text: p.chart, box: [5, 27, 50, 58] })
    const h = Math.min(20, 58 / Math.max(1, p.points.length))
    p.points.forEach((t, i) => sh.push({ name: `支撐點 ${i + 1}`, cls: '', text: t, box: [c ? 59 : 5, 27 + i * h, c ? 36 : 90, h - 2] }))
    sh.push({ name: '資料來源', cls: 'src', text: T`資料來源：${p.source}`, box: [5, 90, 90, 6] })
    return { page: p.page, sig: p.sig, title: p.title, tag: p.appendix ? '附錄' : '', shapes: sh, note: p.note, notes: p.speaker, raw: p.raw, node: p.node, chart: p.chart, source: p.source, marks: p.marks || [], texts: [['標題', p.title], ...p.points.map((t, i) => [`支撐點 ${i + 1}`, t]), ['圖表', p.chart], ['資料來源', p.source], ['備註', p.note], ['講者備註', p.speaker]].filter(x => x[1]).map(([where, text]) => ({ where, text })) }
  })
  const d = R.data[path]; if (!d?.slides) return []
  return d.slides.map(s => ({ page: s.page, sig: s.sig, was: s.was, marks: s.marks || [], nsig: s.nsig, notes: s.notes, remarks: s.remarks || [], texts: s.texts || [], title: s.shapes.find(x => x.text)?.text || T`（無文字）`, tag: s.hidden ? '隱藏' : '', image: s.image, shapes: s.shapes.map(x => ({ ...x, cls: s.image ? '' : 'wire' })) }))
}
/** 檔案有更新時，先留著目前的畫面，新的產生好再換。 */
async function loadDeck(t = shown()) {
  const m = mtimeOf(t), { data, loading } = R, d = data[t]
  if ((d && !d.loading && d.m === m) || (d && loading[t] === m)) return
  loading[t] = m; if (!d) data[t] = { loading: true }
  const r = await act(/\.md$/i.test(t) ? 'versionText' : 'pptx', t); if (loading[t] !== m || R.data !== data) return
  data[t] = r ? { ...r, m } : { failed: true, m }
  if (view === 'review' && (shown() === t || R.cmp)) { if (inField() || held()) painted = ''; else drawReview() }
}
/** 目前這組問題已填的回答；沒有填就是 null。miss 是還沒回答的必填題數。 */
function answered() {
  const p = S.deck.pending; if (!p || p.id !== R.asked) return null // 畫面上還是舊的那一組
  loadAns(p)
  const n = (p.questions || []).filter(hasAns).length, extra = !!ans.v._reply?.trim()
  return n || extra ? { n, extra, send: { id: p.id, answers: ans.v } } : null
}
const missing = () => (S.deck.pending?.questions || []).filter(q => q.required && !hasAns(q)).length
/** 每個階段都用同一個面板：AI 的說明、問題、評語、送出。 */
function panel(wide) {
  const p = viewing() ? null : S.deck.pending; R.asked = p?.id
  if (p) loadAns(p)
  const n = p?.questions?.length
  return `<aside class="panel ${wide ? 'wide' : ''}"><div id="edit"></div><div class="scroll" id="pscroll"><div id="list"></div>
    ${p?.note ? `<details class="sec" id="note" ${R.shut ? '' : 'open'}><summary>${T`AI 的說明`}</summary><div class="md">${md.block(p.note)}</div></details>` : ''}<div id="sent"></div>
    ${p ? `<section class="asks" aria-label="${T`回答 AI`}">${n ? `<div class="split"><h3>${md.inline(p.title || T`請回答這些問題`)}</h3><span class="dim" id="qn"></span></div>` : ''}${(p.questions || []).map((q, i) => questionCard(q, i, p.type === 'questions')).join('')}<label class="sec">${T`其他補充（選填）`}<textarea id="reply" rows="1" placeholder="${T`對整份簡報的意見`}">${esc(ans.v._reply || '')}</textarea></label></section>` : ''}
    ${viewing() || !S.deck.started ? '' : `<div class="sec"><button data-a="files" class="link">${T`加入檔案`}</button>${filesRow()}</div>`}</div><div id="done"></div></aside>`
}
// 重畫會換掉整個畫面：記住捲動位置，換頁後停在原處
function drawReview() {
  const ps = $('pscroll')?.scrollTop || 0, ms = $('main').scrollTop, old = document.querySelector('.pages'), key = old?.dataset.target, same = !!old && (key === shown() || (key === 'cmp' && !!R.cmp))
  const at = same && { top: old.scrollTop, left: old.scrollLeft, main: $('main').scrollTop, focus: old.contains(document.activeElement) }
  sync(); drawNotice(); if ($('note')) R.shut = !$('note').open
  painted = paintKey(); paintReview()
  if ($('pscroll') && !R.draft) $('pscroll').scrollTop = ps
  $('main').scrollTop = ms
  const el = document.querySelector('.pages'); if (!el || !at) return
  $('main').scrollTop = at.main; el.scrollTop = at.top; el.scrollLeft = at.left
  const b = el.querySelector('[aria-current=true]'), x = b.getBoundingClientRect(), y = el.getBoundingClientRect()
  if (x.top < y.top) el.scrollTop -= y.top - x.top + 4; else if (x.bottom > y.bottom) el.scrollTop += x.bottom - y.bottom + 4
  if (x.left < y.left) el.scrollLeft -= y.left - x.left + 4; else if (x.right > y.right) el.scrollLeft += x.right - y.right + 4
  if (at.focus) b.focus({ preventScroll: true })
}
function paintReview() {
  const ts = targets(); R.key = null
  if (!ts.length) {
    const err = S.deck.fileError ? `<p class="card err">${T`讀不到簡報資料夾：${esc(tr(S.deck.fileError))}`}</p>` : ''
    R.target = null
    $('main').innerHTML = err + (S.deck.pending ? panel(true) : err ? '' : `<div class="card narrow">${T`目前沒有需要回答的問題，也還沒有可以審閱的內容。`}</div>`)
    if (S.deck.pending) { drawList(); markQ() }
    return
  }
  if (!ts.some(t => t[0] === R.target)) { const l = S.deck.files.pptx || []; move({ target: (l.find(f => f.path === S.deck.final) || l.find(f => !/_(AI初稿|製作版|發布版)\.pptx$/i.test(f.path)) || l[0])?.path || ts[ts.length - 1][0] }) }
  if (R.ver && !viewing()) R.ver = 0
  const lost = isLost() && !viewing()
  // AI 還在改這份 pptx 時先留著目前的畫面，送審後才產生新的
  if (viewing() || (isDeck() && !lost && !(S.deck.running && !S.deck.pending && R.data[R.target]?.slides))) loadDeck()
  const ver = viewing()
  // 只直接列出目前這一份 pptx，其餘收進選單
  const files = S.deck.files.pptx, main = files.find(f => f.path === S.deck.pending?.pptx) || S.deck.lost.filter(n => n === S.deck.pending?.pptx).map(path => ({ path }))[0] || files.find(f => f.path === S.deck.final) || files.find(f => !/_(AI初稿|製作版|發布版)\.pptx$/i.test(f.path)) || files[0] || S.deck.lost.map(path => ({ path }))[0]
  const waiting = unsent(), count = t => { const x = waiting.find(x => x.target === t); return x ? `<b class="n" title="${T`${x.n + x.u} 則評語還沒送出`}">${x.n + x.u}</b>` : '' }, countText = t => { const x = waiting.find(x => x.target === t); return x ? T`（${x.n + x.u} 則未送）` : '' }
  const isMore = t => /\.pptx$/i.test(t[0]) && t[0] !== main?.path, more = ts.filter(isMore), tabs = ts.filter(t => !isMore(t))
  const menu = [isDeck() && !lost && ['openpptx', T`用 PowerPoint 開啟`], isDeck() && !lost && ['exportpptx', T`匯出 pptx`], !lost && !R.cmp && older() && ['compare', T`與舊版並排比較`], more.some(t => t[0] === R.target) && !lost && ['archive', T`收進「舊版」資料夾`]].filter(Boolean)
  const pick = `<div class="tools"><div class="docs">${tabs.map(t => `<button data-target="${esc(t[0])}" title="${esc(t[1])}" aria-pressed="${t[0] === R.target}"><span class="t">${esc(t[1])}</span>${count(t[0])}</button>`).join('')}${more.length ? `<select id="more" aria-label="${T`其他 pptx`}"><option value="">${T`其他 pptx（${more.length}）`}</option>${more.map(t => `<option value="${esc(t[0])}" ${t[0] === R.target ? 'selected' : ''}>${esc(t[1])}${countText(t[0])}</option>`).join('')}</select>` : ''}</div>
    <div class="act">${R.cmp && !lost ? `<button data-a="compare">${T`結束比較`}</button>` : ''}${LINES[R.target] || lost || ver ? '' : `<button data-a="overview" aria-pressed="${!!R.over && !R.cmp}">${T`總覽`}</button>`}<button data-a="find" aria-pressed="${R.find}" title="${MOD}+F">${T`搜尋`}</button>${versionPick()}${menu.length ? `<details class="menu"><summary aria-label="${T`更多動作`}" title="${T`更多動作`}">⋯</summary><div>${menu.map(([a, t]) => `<button data-a="${a}">${t}</button>`).join('')}</div></details>` : ''}</div></div>${R.find ? findBox() : ''}`
  if (R.cmp && !lost && versions().some(v => v.n === R.cmp)) { paintCompare(pick); return }
  R.cmp = 0
  if (S.deck.drafts.at !== R.target) draft('at', R.target)
  if (LINES[R.target]) {
    R.key = ver ? null : nowKey(); land()
    $('main').innerHTML = pick + `<div class="rev text ${!ver && S.deck.pending?.type === 'questions' ? 'ask' : ''}"><div class="grid"><p class="dim">${ver ? T`這是舊版，只能查看。` : R.target === 'storyline' ? T`點一行即可寫評語或直接修改。` : T`點一行即可寫評語。`}</p><div class="lines" id="lines">${(ver ? R.data[shown()]?.text ?? T`載入中` : S.deck.files[R.target]).split(/\r?\n/).map((l, i) => { const x = md.line(l); return x ? `<button data-line="${i}" title="${T`點這一行寫評語`}" class="${x.cls}" style="margin-inline-start:${x.indent * 18}px">${x.html}</button>` : '' }).join('')}</div></div>${panel()}</div>`
    marks()
  } else {
    const sl = slides(), d = R.data[shown()]
    R.key = ver ? null : isDeck() ? (d?.slides ? d.m : null) : nowKey()
    if (!sl.length) { $('main').innerHTML = pick + `<div class="rev text"><div class="card grid">${lost ? `<p>${T`「${esc(R.target)}」已被刪除、改名或搬走。版本紀錄還在，可以還原最近的第 ${versions()[0].n} 版（${when(versions()[0].at)}）。`}</p><div><button class="go" data-a="restore" data-n="${versions()[0].n}" ${S.deck.running ? 'disabled' : ''}>${T`還原最近版本`}</button></div>` : d?.loading ? T`正在產生投影片畫面` : T`讀不到這份簡報。檔案可能已損壞，可以從版本紀錄選一版還原。`}</div>${panel()}</div>`; drawList(); markQ(); return }
    if (!ver) look(sl, -1)
    const settling = R.first && !ver && isDeck() && R.key !== nowKey() // 剛送審、畫面還是舊的：先不換頁，也不算看過
    if (R.first && !ver && !settling) { // AI 剛送審：先看有修改或新增的頁
      const x = sl.map(seenState), i = x.findIndex(x => !x.seen && x.changed), j = x.findIndex(x => !x.seen)
      if (i >= 0 || j >= 0) R.page = i >= 0 ? i : j
      R.first = false
    }
    R.page = Math.min(R.page, sl.length - 1)
    if (R.over && !ver) { $('main').innerHTML = pick + `<div class="rev text">${overview(sl)}${panel()}</div>`; drawEdit(); drawList(); if (S.deck.pending) markQ(); markHits(); return }
    if (!ver) { look(sl, !settling && (R.moved || !S.deck.running) ? R.page : -1); if (!settling) R.moved = false; // AI 執行中換上的新內容，使用者換頁看過才算
      if (lastPage(S.deck, R.target) !== R.page) draft('p:' + R.target, R.page) }
    land()
    const s = sl[R.page]
    $('main').innerHTML = pick + `<div class="rev"><div class="side">${ver ? '' : filterBox(sl) + nextBtn(sl)}<div class="pages" data-target="${esc(shown())}">${sl.map((p, i) => { if (!ver && i !== R.page && !passes(p)) return ''; const n = ver ? 0 : cs().filter(c => c.page === p.page).length; return `<button data-page="${i}" aria-current="${i === R.page}" title="${esc(p.title)}"><b>P${p.page} ${dyn(p.tag)}<em>${n ? T`${n} 則` : ''}</em></b><span class="name">${esc((R.target === 'ghostdeck' ? md.plain(p.title) : p.title).slice(0, 40))}</span>${ver ? '' : (x => `<span class="dim">${x.seen ? T`已看過` : x.changed ? '' : T`未看`}${x.changed ? `<em>${x.seen ? T`，` : T`未看，`}${x.changed}</em>` : ''}</span>`)(seenState(p))}</button>` }).join('')}</div></div>
      <div class="grid">${stageHtml(s, d?.ratio, true, null, isDeck() && !ver && !S.deck.running && d.m !== nowKey())}
      <p class="dim">${ver ? T`這是舊版，只能查看。上下鍵換頁。` : T`點物件或拖曳圈選即可寫評語；上下鍵換頁。`}${s.note ? T`備註：${md.inline(s.note)}` : ''}</p>${s.marks?.some(m => m.kind === 'ref') && !TAGS.test(R.target) ? `<p class="dim">${T`{ref:…} 是頁碼代碼，完稿後會自動換成實際頁碼，不用寫評語。`}</p>` : ''}${isDeck() && !ver && S.deck.running ? `<p class="warn">${T`AI 執行中，可能會改到這份檔案。要在 PowerPoint 修改，請等這一輪結束。`}</p>` : ''}${d?.message ? `<p class="dim">${esc(toolNote(d.message))}</p>` : ''}${ver ? '' : fontNote(d?.fonts)}${notesHtml(s, !ver)}</div>${panel()}</div>`
    marks()
  }
  markHits()
  drawEdit(R.focus); R.focus = false; drawList()
  if (S.deck.pending && !ver) markQ()
}
/** 講者備註與 PowerPoint 註解。live：可以對備註寫評語。 */
function notesHtml(s, live) {
  if (!s.notes && !s.remarks?.length) return ''
  return `<section class="card grid notes">${s.notes ? `<div class="split"><h3>${T`講者備註`}</h3>${live ? `<button class="link" data-a="onnote">${T`對備註寫評語`}</button>` : ''}</div><p class="pre">${esc(s.notes)}</p>` : ''}${s.remarks?.length ? `<h3>${T`PowerPoint 註解`}</h3><ul>${s.remarks.map(c => `<li>${c.author ? `<strong>${esc(c.author)}</strong>${T`：`}` : ''}<span class="pre">${esc(c.text)}</span>${c.done ? T`（已解決）` : ''}</li>`).join('')}</ul>` : ''}</section>`
}

/** 固定放在頁面清單上方，看完後留在原位，避免連點時按到別的按鈕。 */
function nextBtn(sl) {
  const n = sl.filter(s => !seenState(s).seen).length
  return n ? `<button class="next go" data-a="nextnew">${T`下一頁未看（${n}）`}</button>` : `<p class="next dim">${T`✓ 全部看過`}</p>`
}

// ---- 篩選、總覽與搜尋 ----
const FILTERS = () => [['', T`全部`, () => true], ['new', T`未看`, p => !seenState(p).seen], ['changed', T`有修改或新增`, p => !!seenState(p).changed], ['comment', T`有評語`, p => cs().some(c => c.page === p.page)], ['todo', T`有待補`, p => p.marks.some(m => m.kind === 'todo')]]
const passes = p => (FILTERS().find(f => f[0] === R.filter) || FILTERS()[0])[2](p)
const filterBox = sl => `<select id="filter" aria-label="${T`篩選頁面`}">${FILTERS().map(([v, t, f]) => `<option value="${v}" ${v === R.filter ? 'selected' : ''}>${T`${t}（${sl.filter(f).length} 頁）`}</option>`).join('')}</select>`
/** 故事線節點的主張，例如 [1] 對應到「先開放線上補件」。 */
function claims() {
  const out = {}
  for (const l of (S.deck.files.storyline || '').split(/\r?\n/)) { const m = /^\s*#*\s*\[([\d.]+)\]\s*(?:主張[：:])?\s*(.*)$/.exec(l); if (m?.[2]) out[m[1]] ??= m[2] }
  return out
}
/** 每一頁的標題、圖表與來源，依故事線分段。pptx 用標題對回 ghost deck 的節點。 */
function overview(sl) {
  const by = claims(), nodes = new Map((S.deck.files.pages || []).map(p => [md.plain(p.title).replace(/\s/g, ''), p.node])), ghost = R.target === 'ghostdeck'
  const nodeOf = s => (ghost ? s.node : nodes.get(s.title.replace(/\s/g, ''))) || '', known = sl.filter(nodeOf).length * 2 >= sl.length
  const kinds = s => Object.entries(Object.groupBy(s.shapes, x => x.kind)).filter(([k]) => ['圖表', '表格'].includes(k)).map(([k, l]) => `${dyn(k)} ${l.length}`).join(T`、`)
  let last = null
  const rows = sl.filter(passes).map(s => {
    const node = nodeOf(s), x = seenState(s), n = cs().filter(c => c.page === s.page).length, todo = s.marks.filter(m => m.kind === 'todo').length, id = /\[([\d.]+)\]/.exec(node)?.[1]
    const head = known && node !== last ? `<tr class="node"><th colspan="4" scope="rowgroup">${node ? esc(node) + (by[id] ? ' ' + md.inline(by[id], { links: false }) : '') : s.tag === '附錄' ? T`附錄` : T`沒有對應的故事線節點`}</th></tr>` : ''; last = node
    const src = ghost ? s.source : s.shapes.find(x => /^(資料)?來源[：:]/.test(x.text || ''))?.text.replace(/^(資料)?來源[：:]\s*/, '')
    return head + `<tr><td>P${s.page}${s.tag ? `<br><span class="dim">${dyn(s.tag)}</span>` : ''}</td><td><button class="link" data-over="${sl.indexOf(s)}">${ghost ? md.inline(s.title, { links: false }) : esc(s.title)}</button></td><td>${esc(md.plain((ghost ? s.chart : kinds(s)) || T`無`).slice(0, 60))}<br><span class="dim">${T`來源：${esc(md.plain(src || T`沒有標示`).slice(0, 60))}`}</span></td><td><span class="dim">${x.seen ? T`已看過` : T`未看`}${x.changed ? `${T`，`}<em>${x.changed}</em>` : ''}</span>${todo ? `<br><em class="todo">${T`待補 ${todo} 處`}</em>` : ''}${n ? `<br><em>${T`${n} 則評語`}</em>` : ''}</td></tr>`
  }).join('')
  return `<div class="card grid over"><div class="split"><p class="dim">${T`依序讀標題，確認論述連貫。點標題會開啟那一頁；在總覽瀏覽不算「已看過」。`}</p><div class="row" style="flex:none">${filterBox(sl)}${nextBtn(sl)}</div></div><table><thead><tr><th>${T`頁`}</th><th>${T`標題`}</th><th>${T`圖表與來源`}</th><th>${T`狀態`}</th></tr></thead><tbody>${rows || `<tr><td colspan="4">${T`沒有符合的頁面。`}</td></tr>`}</tbody></table></div>`
}
/** 比對用：全形與半形、大小寫、空白和千分位逗號都視為相同。 */
const norm = t => String(t || '').normalize('NFKC').toLowerCase().replace(/(\d),(?=\d{3})/g, '$1').replace(/\s+/g, '')
const mainDeck = () => (isDeck() ? R.target : S.deck.final || S.deck.files.pptx.find(p => !TAGS.test(p.path))?.path)
/** 可以搜尋的文件：[文件, 名稱, 每一頁或每一行]。 */
function corpus() {
  const f = S.deck.files, d = mainDeck(), out = Object.entries(LINES).filter(([k]) => f[k]).map(([k, t]) => [k, dyn(t), f[k].split(/\r?\n/).flatMap((text, line) => (text.trim() ? [{ line, texts: [{ where: '', text: md.plain(text).replace(/^\s*(?:#{1,6}|[-*+>])\s+/, '') }] }] : []))])
  const pagesOf = t => { const keep = R; R = { ...R, target: t }; try { return slides(t).map((s, i) => ({ i, page: s.page, texts: s.texts })) } finally { R = keep } }
  if (f.pages?.length) out.push(['ghostdeck', 'Ghost deck', pagesOf('ghostdeck')])
  if (d && f.pptx.some(p => p.path === d)) { if (R.data[d]?.slides) out.push([d, d, pagesOf(d)]); else out.push([d, d, null]) }
  return out.sort((a, b) => (b[0] === R.target) - (a[0] === R.target))
}
const findBox = () => `<div class="card find grid"><div class="row"><input id="q" type="search" aria-label="${T`搜尋文字或數字`}" placeholder="${T`搜尋文字或數字，例如 3200`}" value="${esc(R.q)}"><button data-a="find">${T`關閉`}</button></div><div id="hits">${hits()}</div></div>`
function hits() {
  const q = norm(R.q); if (!q) return `<p class="dim">${T`會找標題、內文、表格、圖表數值與備註。圖片裡的文字找不到。`}</p>`
  return corpus().map(([t, name, l]) => {
    if (!l) { loadDeck(t).then(() => { if ($('hits')) $('hits').innerHTML = hits() }); return `<p class="dim">${T`${esc(name)}：正在讀取`}</p>` }
    const got = l.flatMap(p => { const x = p.texts.filter(x => norm(x.text).includes(q)); return x.length ? [{ ...p, x }] : [] })
    const cut = s => { const i = s.toLowerCase().indexOf(R.q.trim().toLowerCase()), a = Math.max(0, i - 24); return i < 0 ? s.slice(0, 80) : (a ? '…' : '') + s.slice(a, i + 60) }
    return `<div><strong>${T`${esc(name)}：${got.length ? t in LINES ? T`${got.length} 行` : T`${got.length} 頁` : T`沒有找到`}`}</strong>${got.length ? `<ul>${got.slice(0, 40).map(p => `<li><button class="link" data-hit="${esc(t)}" ${p.line === undefined ? `data-to="${p.i}"` : `data-at="${p.line}"`}>${p.line === undefined ? 'P' + p.page : T`開啟`}</button> ${p.x[0].where ? `<span class="dim">${esc(whereName(p.x[0].where))}</span> ` : ''}${esc(cut(p.x[0].text))}${p.x.length > 1 ? `<span class="dim">${T`，這一頁共 ${p.x.length} 處`}</span>` : ''}</li>`).join('')}${got.length > 40 ? `<li>${T`另有 ${got.length - 40} 筆`}</li>` : ''}</ul>` : ''}</div>`
  }).join('')
}
/** 在畫面上標出找到的地方。 */
function markHits() {
  const q = R.find ? norm(R.q) : '', sl = $('stage') ? slides()[R.page]?.shapes || [] : []
  document.querySelectorAll('#stage .el').forEach((e, i) => e.classList.toggle('hit', !!q && norm(sl[i]?.text).includes(q)))
  document.querySelectorAll('#lines [data-line]').forEach(b => b.classList.toggle('hit', !!q && norm(b.textContent).includes(q)))
}
function openFind(on) { if (view !== 'review') go('review'); if (!R.target) return; R.find = on ?? !R.find; drawReview(); if (R.find) { $('q')?.focus(); $('q')?.select() } }
const when = t => new Date(t).toLocaleString(i18n.lang === i18n.SOURCE ? 'zh-TW' : i18n.lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
function versionPick() {
  const l = versions(); if (!l.length) return ''
  return `<select id="ver" aria-label="${T`版本紀錄`}"><option value="0">${isLost() ? T`檔案已不在` : `${isSaved() ? T`第 ${l[0].n} 版（目前）` : T`目前（未存版本）`}`}</option>${l.map(v => `<option value="${v.n}" ${v.n === R.ver ? 'selected' : ''}>${[T`第 ${v.n} 版`, when(v.at), esc(show(v, 'label')), v.kept && esc(show(v, 'kept'))].filter(Boolean).join(T`，`)}</option>`).join('')}</select>`
}
/** 目前的檔案是不是就是最新的那一版。 */
const isSaved = () => { const m = isDeck() ? mtimeOf(R.target) : S.deck.files.times?.[R.target], v = versions()[0]; return !!m && !!v && Math.abs(m * 1000 - v.mtime) < 1 }
/** 上一版：比較時預設的對象。 */
const older = () => versions()[isSaved() ? 1 : 0]
function stageHtml(s, ratio, live, diff, old) {
  const tag = live ? 'button' : 'div', ghost = R.target === 'ghostdeck'
  return `<div class="stage ${live ? '' : 'still'} ${old ? 'old' : ''}" ${live ? 'id="stage"' : ''} style="--ar:${isDeck() ? ratio : 16 / 9};aspect-ratio:var(--ar)">${old ? `<span class="stage-note" role="status">${T`正在更新畫面`}</span>` : ''}${s.image ? `<img src="${s.image}" alt="">` : ''}${s.shapes.map((x, i) => `<${tag} class="el ${x.cls} ${diff?.has(i) ? 'diff' : ''}" ${live ? `data-el="${i}" aria-label="${T`評論：${esc(objName(x.name) + ' ' + (x.text || ''))}`}"` : ''} style="left:${x.box[0]}%;top:${x.box[1]}%;width:${x.box[2]}%;height:${x.box[3]}%">${s.image ? '' : ghost ? md.inline(x.text || dyn(x.name), { links: false }) : esc(x.text || dyn(x.name))}</${tag}>`).join('')}</div>`
}
const noteList = l => `<ol>${l.map(c => `<li>${c.page ? `P${c.page} ` : ''}${commentLine(c)}</li>`).join('')}</ol>`
/** 兩份文字逐行比對，回傳各自不同的行。 */
function diffLines(a, b) {
  const w = b.length + 1, t = new Uint16Array((a.length + 1) * w)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
  const x = new Set(), y = new Set(); let i = 0, j = 0
  while (i < a.length || j < b.length) if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++ } else if (j >= b.length || (i < a.length && t[(i + 1) * w + j] >= t[i * w + j + 1])) x.add(i++); else y.add(j++)
  return [x, y]
}
/** 左邊舊版、右邊目前版本。只供對照，要寫評語先結束比較。 */
function paintCompare(pick) {
  const v = versions().find(v => v.n === R.cmp), notes = isSaved() ? versions()[0].notes : null, d = R.data[v.path]
  loadDeck(v.path); if (isDeck()) loadDeck(R.target)
  const head = `<div class="row cmp"><label class="in">${T`對照`}<select id="cmpver">${versions().filter((x, i) => i || !isSaved()).map(x => `<option value="${x.n}" ${x.n === R.cmp ? 'selected' : ''}>${[T`第 ${x.n} 版`, when(x.at), esc(show(x, 'label'))].join(T`，`)}</option>`).join('')}</select></label><span class="dim">${T`紅框或底色是不同的地方。要寫評語請先結束比較。`}</span>${LINES[R.target] ? '' : `<button data-a="nextdiff">${T`下一處不同`}</button>`}</div>`
  const tail = notes ? `<div class="card" style="margin-top:14px"><h3>${T`目前版本依這些評語修改`}</h3>${noteList(notes)}</div>` : ''
  const col = (t, body) => `<div class="grid"><h3>${t}</h3>${body}</div>`, nowT = T`目前版本`, oldT = T`第 ${v.n} 版`
  if (LINES[R.target]) {
    if (d?.text == null) { $('main').innerHTML = pick + head + `<div class="card">${d?.failed ? T`讀不到這一版。` : T`載入中`}</div>`; return }
    const a = d.text.split(/\r?\n/), b = S.deck.files[R.target].split(/\r?\n/), [x, y] = diffLines(a, b)
    const show = (l, set) => `<div class="lines">${l.map((t, i) => { const m = md.line(t); return m ? `<div class="${m.cls} ${set.has(i) ? 'diff' : ''}" style="margin-inline-start:${m.indent * 18}px">${m.html}</div>` : '' }).join('')}</div>`
    $('main').innerHTML = pick + head + `<div class="two">${col(oldT, show(a, x))}${col(nowT, show(b, y))}</div>${x.size || y.size ? '' : `<p class="dim">${T`兩版內容相同。`}</p>`}${tail}`; return
  }
  const old = slides(v.path), now = slides(R.target), wait = p => (R.data[p]?.failed ? T`讀不到這一版。` : T`正在產生投影片畫面`)
  if (!old.length || !now.length) { $('main').innerHTML = pick + head + `<div class="card">${wait(old.length ? R.target : v.path)}</div>`; return }
  const m = memo('cmp', [R.target, R.cmp, nowKey(), old.length, now.length].join('|'), () => pages.pair(pages.note(old), pages.note(now)))
  // 先列目前的每一頁，最後才是已刪除的；前半的順序和平常的清單相同
  const rows = [...now.map((c, i) => [old[m.of[i]], c, m.moved.has(i)]), ...m.gone.map(i => [old[i], null])], n = rows.length; R.page = Math.min(R.page, n - 1); R.key = isDeck() ? R.data[R.target].m : nowKey()
  if (now[R.page]) look(now, R.page)
  const [l, c] = rows[R.page], same = (x, y) => x.text === y.text && x.box.every((k, i) => Math.abs(k - y.box[i]) < .3)
  const twin = (x, side) => side?.shapes.find(y => (x.id !== undefined ? y.id === x.id : y.name === x.name)), diff = (p, q) => new Set(p.shapes.flatMap((x, i) => { const y = twin(x, q); return y && same(x, y) ? [] : [i] }))
  const noteSame = (a, b) => (a.nsig === undefined || a.nsig === b.nsig) && (a.notes || '') === (b.notes || '')
  const label = ([a, b, moved]) => (!a ? T`新增` : !b ? T`已刪除` : [moved && T`移動，原 P${a.page}`, a.sig !== b.sig && T`有修改`, a.sig === b.sig && !noteSame(a, b) && T`備註有修改`].filter(Boolean).join(T`，`)), none = `<div class="card dim">${T`這一版沒有這一頁。`}</div>`, at = (t, p) => (p ? `${t}${T`，`}P${p.page}` : t)
  R.diffs = rows.flatMap((r, i) => (label(r) ? [i] : []))
  $('main').innerHTML = pick + head + `<div class="rev compare"><div class="pages" data-target="cmp">${rows.map((r, i) => `<button data-page="${i}" aria-current="${i === R.page}"><b>${r[1] ? `P${r[1].page}` : T`原 P${r[0].page}`}</b>${esc(md.plain((r[1] || r[0]).title).slice(0, 40))}<span class="dim">${label(r) ? `<em>${label(r)}</em>` : r[0].page !== r[1].page ? T`沒有不同，原 P${r[0].page}` : T`沒有不同`}</span></button>`).join('')}</div>
    <div><div class="two">${col(at(oldT, l), l ? stageHtml(l, R.data[v.path]?.ratio, false, diff(l, c)) : none)}${col(at(nowT, c), c ? stageHtml(c, R.data[R.target]?.ratio, false, diff(c, l)) : none)}</div>${l && c && l.sig !== c.sig && !diff(l, c).size && !diff(c, l).size ? `<p class="dim">${T`文字與位置相同，差異在格式、圖片或圖表。`}</p>` : ''}${l?.notes || c?.notes || l?.remarks?.length || c?.remarks?.length ? `${l && c && !noteSame(l, c) ? `<p class="err">${T`這一頁的備註或註解有修改。`}</p>` : ''}<div class="two">${[l, c].map(x => `<div>${x ? notesHtml(x) || `<p class="dim">${T`沒有講者備註。`}</p>` : ''}</div>`).join('')}</div>` : ''}${tail}</div></div>`
}
const mark = (r, obj, n, on) => `<div class="mark ${obj ? 'obj' : ''} ${on ? 'on' : ''}" style="left:${r[0]}%;top:${r[1]}%;width:${r[2]}%;height:${r[3]}%">${n ? `<span>${n}</span>` : ''}</div>`
/** 評語在哪一行。檔案改過後行號會移動，所以先比對當時的文字。 */
const lineName = b => LINES[R.target] + '「' + b.textContent.trim().slice(0, 60) + '」'
function lineOf(c) {
  const l = [...document.querySelectorAll('[data-line]')], same = l.filter(b => lineName(b) === c.object).map(b => +b.dataset.line)
  return same.length ? same.reduce((a, b) => (Math.abs(b - c.line) < Math.abs(a - c.line) ? b : a)) : null
}
/** 預覽換了字型，或 pptx 沒有指定中文字型時的說明。 */
function fontNote(f) {
  if (!f || !isDeck()) return ''
  const by = Object.entries(Object.groupBy(f.missing, x => x[1])).map(([to, l]) => { const names = l.map(x => T`「${esc(x[0])}」`).join(T`、`); return to ? T`這台電腦的預覽程式找不到${names}，預覽以「${esc(to)}」代替。` : T`這台電腦的預覽程式找不到${names}，預覽的字型會不同。` })
  const list = pageList(f.unset)
  return (by.length ? `<p class="dim">${by.join('')}${T`pptx 裡的字型沒有改變。`}</p>` : '')
    + (list ? `<div class="warn split"><span>${T`${list} 的中文沒有指定中文字型，在不同電腦開啟時可能變成不同字型。`}</span><button data-a="fixfont">${T`請 AI 修正`}</button></div>` : '')
}
function marks() {
  const st = $('stage')
  if (!st) {
    const at = {}; cs().forEach((c, i) => { const n = lineOf(c); if (n != null) (at[n] ||= []).push({ n: i + 1, on: c.id === R.sel }) })
    const now = R.draft ? lineOf(R.draft) : null
    document.querySelectorAll('[data-line]').forEach(b => {
      const l = viewing() ? null : at[b.dataset.line], on = +b.dataset.line === now || l?.some(x => x.on)
      b.classList.toggle('has', !!l); b.classList.toggle('on', !!on)
      if (l) { b.dataset.n = l.map(x => x.n).join(T`、`); b.setAttribute('aria-description', T`已有評語 ${b.dataset.n}`) } else { delete b.dataset.n; b.removeAttribute('aria-description') }
    })
    return
  }
  st.querySelectorAll('.mark').forEach(m => m.remove()); if (viewing()) return
  const pg = slides()[R.page]?.page
  st.insertAdjacentHTML('beforeend', cs().map((c, i) => c.region && c.page === pg && c.id !== R.draft?.id ? mark(c.region, c.obj, i + 1, c.id === R.sel) : '').join('') + (R.draft?.region ? mark(R.draft.region, R.draft.obj, '', 1) : ''))
}
function drawEdit(focus) {
  const d = R.draft; if (!$('edit')) return
  const can = d && rawOf(d), head = d && `<strong>${d.page ? 'P' + d.page + ' ' : ''}${esc(objName(d.object))}</strong>`
  if (d?.edit !== undefined) {
    const again = R.target === 'ghostdeck' && S.deck.files.approval === 'valid'
    $('edit').innerHTML = `<div class="edit">${head}<textarea id="dt" data-k="${d.k}" aria-label="${T`直接修改這一句`}">${esc(d.edit)}</textarea>${again ? `<p class="err">${T`ghost deck 已經核准，存檔後要重新核准。`}</p>` : ''}${/\{ref/.test(d.from) ? `<p class="dim">${T`{ref:…} 是頁碼代碼，請保留。`}</p>` : ''}<div class="row"><button class="go" data-a="savedirect">${T`存檔`}</button><button data-a="nodirect">${T`取消`}</button></div><p class="dim" id="dhint"></p></div>`
    directState()
  } else $('edit').innerHTML = d ? `<div class="edit"><div class="split">${head}${can ? `<button class="link" data-a="direct">${T`直接修改`}</button>` : ''}</div><div class="row kinds">${kindsOf(d).map(k => `<button data-kind="${k}" aria-pressed="${d.kind === k}">${dyn(k)}</button>`).join('')}</div><textarea id="ct" data-k="${d.k}" aria-label="${T`評語`}" placeholder="${d.kind ? T`補充說明（選填）` : T`選一個選項，或寫下要怎麼改`}">${esc(d.text)}</textarea><div class="row"><button class="go" data-a="keep">${T`加入評語`}<kbd>${MOD === '⌘' ? '⌘↵' : 'Ctrl+Enter'}</kbd></button><button data-a="drop" title="${T`Esc 會先收起，內容留在清單裡`}">${T`取消`}</button></div></div>` : ''
  if (d && focus) ($('ct') || $('dt')).focus()
}
/** 直接修改時能不能存檔。AI 開始或結束時，不重畫輸入欄也要更新。 */
function directState() {
  const b = document.querySelector('[data-a=savedirect]'); if (!b) return
  b.disabled = S.deck.running; $('dhint').textContent = S.deck.running ? T`AI 執行中，等這一輪結束才能存檔。` : T`直接寫進檔案，會先存一版。下次送出時會告訴 AI。`
}
/** 這一則對應的原文，可以直接修改時回傳 { text, at }。只有故事線的文字行，以及 ghost deck 的標題與支撐點。 */
function rawOf(d) {
  if (viewing()) return null
  if (R.target === 'storyline' && d.line !== undefined) {
    const line = lineOf(d), t = line == null ? '' : (S.deck.files.storyline || '').split(/\r?\n/)[line] || '', m = /^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.、)]\s*|>\s*)?(.*?)\s*$/.exec(t)
    return m?.[1] && !/^\s*\|/.test(t) ? { text: m[1], at: { line } } : null
  }
  if (R.target !== 'ghostdeck' || !d.obj) return null
  const raw = S.deck.files.pages.find(p => p.page === d.page)?.raw, m = /^(?:標題|支撐點 (\d+))$/.exec(d.object), point = +(m?.[1] || 0), text = m && raw && (point ? raw.points[point - 1] : raw.title)
  return text ? { text, at: { page: d.page, point } } : null
}
/** 送出的評語在目前檔案的哪一頁。舊版的紀錄沒有當時的內容，仍用頁碼。 */
function where(last, page) {
  const sl = slides(), link = (i, t = '') => `<button class="link" data-goto="${i}">P${page}</button>${t}`
  if (!last.pages?.length) { const i = sl.findIndex(s => s.page === page); return i < 0 ? `P${page}` : link(i) }
  if (!sl.length) return `P${page}`
  const { of } = sentPairs(last, sl), i = of.indexOf(last.pages.findIndex(x => x.page === page))
  return i < 0 ? T`P${page}（這一頁已不在）` : link(i, sl[i].page === page ? '' : T`（現在是 P${sl[i].page}）`)
}
const DONE = { 已修改: 1, 部分修改: 1 }
/** 送出時的頁面和目前的配對。 */
const sentPairs = (last, sl) => memo('sent', [R.target, last.at, R.key, sl.length].join('|'), () => pages.pair(last.pages, pages.note(sl)))
/** 目前的第 j 頁和送出評語時比，有沒有不同。 */
const differs = (last, sl, j) => { const { of, moved } = sentPairs(last, sl), i = of[j], o = last.pages[i]; return i < 0 || moved.has(j) || o.sig !== sl[j].sig || !sameNote(o, { n: sl[j].nsig }) }
/** AI 說改了，內容卻和送出時相同。對不出來時不判斷。 */
function untouched(last, c) {
  if (!(c.result?.status in DONE) || viewing() || R.key !== nowKey()) return ''
  if (LINES[R.target]) return [...document.querySelectorAll('[data-line]')].some(b => lineName(b) === c.object) ? T`這一行的文字和送出時相同，請確認。` : ''
  const sl = slides(), i = last.pages?.findIndex(x => x.page === c.page) ?? -1; if (i < 0 || !sl.length) return ''
  const j = sentPairs(last, sl).of.indexOf(i), k = sl.findIndex(s => s.page === c.result.page)
  return j < 0 || differs(last, sl, j) || (k >= 0 && differs(last, sl, k)) ? '' : T`這一頁的內容和送出時相同，請確認。`
}
/** 每則評語的處理結果。 */
function outcome(last, c, i) {
  if (!last.done) return ''
  const r = c.result, bad = untouched(last, c)
  return `<div class="res">${r ? `<b class="${r.status === '已修改' ? '' : 'bad'}">${esc(dyn(r.status))}</b>${r.note ? ' ' + esc(r.note) : ''}` : `<em>${T`AI 沒有說明處理結果`}</em>`}${bad ? `<br><em>${bad}</em>` : ''}${viewing() ? '' : ` <button class="link" data-redo="${i}">${T`還要再改`}</button>`}</div>`
}
function tally(last) {
  if (!last.done) return S.deck.running ? T`，AI 處理中` : ''
  const n = {}; for (const c of last.list) { const k = untouched(last, c) ? T`內容沒有變更` : dyn(c.result?.status) || T`沒有說明`; n[k] = (n[k] || 0) + 1 }
  return T`：` + Object.entries(n).map(([k, v]) => `${k} ${v}`).join(T`、`)
}
/** 沒有寫評語、內容卻有變更的頁面。只看同一個階段，樣板頁之後量產的頁面不算。 */
function extra(last) {
  const sl = LINES[R.target] ? [] : slides(); if (!last.done || (last.doneStep ?? last.step) !== S.deck.step || !last.pages?.length || !sl.length || viewing() || R.key !== nowKey()) return ''
  const { of } = sentPairs(last, sl), asked = new Set(last.list.flatMap(c => [last.pages[0] && sl[of.indexOf(last.pages.findIndex(x => x.page === c.page))]?.page, c.result?.page]))
  const l = sl.flatMap((s, j) => (!asked.has(s.page) && differs(last, sl, j) ? [`<button class="link" data-goto="${j}">P${s.page}</button>${of[j] < 0 ? T`（新增）` : ''}`] : []))
  return l.length ? `<p class="dim">${T`你沒有寫評語、但內容也有變更的頁：`}${l.length > 12 ? T`${l.slice(0, 12).join(T`、`)} 等 ${l.length} 頁` : l.join(T`、`)}</p>` : ''
}
/** 回答都選「目前內容」，不用修改檔案，可以和核准一起送出。規則和 engine.js 的 keepsAsIs 相同。 */
const asIs = p => !ans.v._reply?.trim() && (p.questions || []).every(q => { const v = val(q); return !hasAns(q) || (!!q.current && v.p.length === 1 && v.p[0] === q.current && !v.t.trim()) })
function drawList() {
  if (!$('list')) return
  directState()
  const ver = viewing()
  if (ver) {
    $('list').innerHTML = `<div class="sec"><strong>${T`第 ${ver.n} 版`}</strong> <span class="dim">${when(ver.at)}</span><p>${esc(show(ver, 'label'))}</p>${ver.kept ? `<span class="dim">${esc(show(ver, 'kept'))}</span>` : ''}</div>${ver.notes ? `<div class="sec"><h3>${T`這一版依這些評語修改`}</h3>${noteList(ver.notes)}</div>` : ''}`
    $('done').innerHTML = `<p class="dim">${T`還原前會先存下目前的內容，之後可以再換回來。`}</p><button data-a="restore" ${S.deck.running ? 'disabled' : ''}>${T`還原成這一版`}</button><button class="go" data-a="current">${T`回到目前版本`}</button>`
    return
  }
  const l = cs(), a = answered(), p = S.deck.pending, run = S.deck.running, own = p?.type === 'review' && (p.pptx || p.stage) === R.target
  const parked = es().filter(x => x.k !== R.draft?.k), last = S.deck.drafts['l:' + R.target], rest = others()
  const at = c => (c.page ? 'P' + c.page + ' ' : '') + esc(objName(c.object)) + (c.kind ? T`，` + esc(dyn(c.kind)) : '')
  $('list').innerHTML = parked.map(c => `<div class="c"><span></span><button class="see" data-resume="${c.k}"><span class="dim"><em>${T`沒寫完`}</em> ${at(c)}</span>${c.text ? `<span class="pre">${esc(c.text)}</span>` : ''}${c.edit !== undefined ? `<span class="pre">${T`直接修改：${esc(c.edit)}`}</span>` : ''}</button><div class="ops"><button class="link" data-resume="${c.k}">${T`繼續寫`}</button><button class="link" data-toss="${c.k}">${T`刪除`}</button></div></div>`).join('')
    + l.map((c, i) => `<div class="c ${c.id === R.sel ? 'on' : ''}"><span class="num">${i + 1}</span><button class="see" data-see="${c.id}" title="${T`在原稿上查看`}"><span class="dim">${at(c)}</span>${c.text ? `<span class="pre">${esc(c.text)}</span>` : ''}</button><div class="ops"><button class="link" data-edit="${c.id}">${T`修改`}</button><button class="link" data-rm="${c.id}">${T`刪除`}</button></div></div>`).join('')
  $('sent').innerHTML = last ? `<details class="sec" id="last" ${R.lastOpen ?? (last.done && (last.doneStep ?? last.step) === S.deck.step) ? 'open' : ''}><summary>${T`${when(last.at)} 送出的評語（${last.list.length} 則）${tally(last)}`}</summary><ol>${last.list.map((c, i) => `<li>${c.page ? where(last, c.page) + ' ' : ''}${commentLine(c)}${outcome(last, c, i)}</li>`).join('')}</ol>${extra(last)}${last.done && older() ? `<button class="link" data-a="compare">${T`與舊版並排比較`}</button>` : ''}</details>` : ''
  const paged = R.target && !LINES[R.target], sl = paged ? slides() : [], un = sl.filter(s => !seenState(s).seen).length, un2 = sl.filter(s => { const x = seenState(s); return !x.seen && x.changed }).length
  const ghost = R.target === 'ghostdeck', ok = S.deck.files.approval === 'valid', files = later().length, along = ghost && a && own && asIs(p), ask = (x, both) => (both ? T`核准${x}，並送出回答` : T`核准${x}`), label = ghost ? ask(' ghost deck', along) : own ? ask({ storyline: T`故事線`, template: T`樣板頁`, final: T`完稿` }[stage()] || '', a) : ''
  const isAsk = p?.type === 'questions', miss = isAsk || own ? missing() : 0, d = R.data[shown()]
  const stop = run ? T`AI 執行中。` : R.wait && R.wait === p?.id ? T`AI 有新的內容，請先按上方的「查看」。` : R.draft ? (R.draft.edit !== undefined ? T`有一句正在直接修改，請先存檔或取消。` : T`有一則評語正在寫，請先存成評語或取消。`) : l.length ? T`有評語還沒送出。` : parked.length ? T`有 ${parked.length} 則評語沒寫完。` : ghost && a && !along ? T`你的回答要請 AI 先修改，還沒送出。` : own && miss ? T`還有 ${miss} 題必填沒有回答。`
    : S.deck.alerts.some(x => x.name === R.target && !['moved', 'overwritten', 'source'].includes(x.kind)) ? T`這份 pptx 在核准前被改寫，請先處理上方的提醒。`
    : paged && !sl.length ? (d?.loading ? T`投影片畫面還沒產生好。` : T`讀不到這份檔案，不能核准。`) : R.key !== nowKey() ? T`檔案有更新，正在重新載入。` : un ? un2 ? T`還有 ${un} 頁未看，其中 ${un2} 頁有修改或新增。` : T`還有 ${un} 頁未看。` : ''
  const todo = sl.flatMap(s => s.marks.filter(m => m.kind === 'todo').map(m => ({ ...m, page: s.page }))), todoBox = todo.length && (own || ghost) ? `<details class="warn issues" id="todo" ${R.todoOpen ? 'open' : ''}><summary>${T`還有 ${todo.length} 處「待補」：${pageList([...new Set(todo.map(x => x.page))])}`}</summary>${issueList(todo, R.target)}</details>` : ''
  const why = stop || (files ? T`加入的 ${files} 個檔案會一起送出。` : ghost ? (todo.length ? T`核准後，「待補」會保留在簡報中。` : T`核准後才會開始產生 pptx。`) : '')
  const names = rest.map(x => (!x.u ? T`${esc(nameOf(x.target))} ${x.n} 則` : x.n ? T`${esc(nameOf(x.target))} ${x.n + x.u} 則（${x.u} 則沒寫完）` : T`${esc(nameOf(x.target))} ${x.u} 則（沒寫完）`)).join(T`、`), sendable = rest.some(x => x.n)
  // 主要按鈕是現在該按的那一個：可以同意時是同意，有評語要送時是送出
  if (R.draft) { $('done').innerHTML = `<p class="dim">${R.draft.edit !== undefined ? T`先存檔或取消修改，再送出或核准。` : T`先加入評語或取消，再送出或核准。`}</p>`; return }
  if (!S.deck.started) {
    const n = unsent().reduce((k, x) => k + x.n, 0)
    $('done').innerHTML = `<p>${n ? T`已存 ${n} 則評語，按「開始」時會和任務說明一起送出。` : T`現在寫的評語會先存著，按「開始」時和任務說明一起送出。`}</p><button class="go" data-a="tostart">${T`前往填寫任務說明`}</button>`
    return
  }
  const parts = [a?.n && T`${a.n} 題回答`, a?.extra && T`補充說明`, l.length && T`${l.length} 則評語`, files && T`${files} 個檔案`].filter(Boolean).join(T`、`), can = label && !(ghost && ok) && !stop, any = l.length || a || files
  const text = isAsk && miss ? T`還有 ${miss} 題必填` : !any ? (p?.questions?.length ? T`沒有待送出的回答或評語` : T`沒有待送出的評語`) : isAsk ? T`送出 ${parts}` : can ? a ? T`退回，請 AI 依回答修改` : T`退回，請 AI 看過檔案再修改` : T`送出 ${parts}，請 AI 修改`
  const submitBtn = any || (isAsk && miss) ? `<button class="${can ? '' : 'go'}" data-a="submit" title="${MOD}+Shift+Enter" ${any && !(isAsk && miss) ? '' : 'disabled'}>${text}</button>` : label || run ? '' : `<p class="dim">${text}</p>`
  const approveBtn = !label || run ? '' : ghost && ok ? `<p><strong>${T`已核准`}</strong> <span class="dim">${S.deck.approvedAt ? T`${when(S.deck.approvedAt)}，由你在這個應用核准。` : T`由你在這個應用核准。`}</span></p>` : `<button class="${can || !any ? 'go' : ''}" data-a="approve" ${stop ? 'disabled' : ''}>${label}</button>`
  const whyLine = label && !run && !(ghost && ok) && why ? `<p class="dim">${why}</p>` : '', since = S.deck.log.slice(S.deck.log.findLastIndex(x => x.kind === 'user') + 1) // 這一輪的紀錄
  const brief = x => (x ? `<span class="dim">${esc(md.plain((x.kind === 'ai' ? x.text : show(x, 'text')).split('\n').find(t => t.trim() && !/^\s*\|/.test(t)) || '').slice(0, 120))}</span>` : ''), reply = !run && !p && !S.deck.halt && since.findLast(x => x.kind === 'ai')
  const busyBox = run ? `<div class="busy" role="status"><span class="dot"></span><strong>${T`AI 正在處理`}</strong>${brief(since.findLast(x => ['tool', 'ai'].includes(x.kind)))}<button class="link" data-a="tochat">${T`查看對話`}</button></div>`
    : reply ? `<div class="busy said"><strong>${T`AI 已回覆`}</strong>${brief(reply)}<button class="link" data-a="tochat">${T`查看對話`}</button></div>` : ''
  if ($('todo')) R.todoOpen = $('todo').open
  if ($('diff')) R.diffOpen = $('diff').open
  // 由上而下：提醒、原因、次要按鈕、主要按鈕。主要按鈕固定在最下面，下方不放東西
  $('done').innerHTML = `${run ? '' : todoBox}${ghost && !ok && (S.deck.files.approval === 'stale' || S.deck.files.changes) ? `<div><p class="err">${T`上次核准後內容有變更，需要重新核准。`}</p>${S.deck.files.changed.length ? `<p>${T`有變更的頁面：`}${S.deck.files.changed.map(n => `<button class="link" data-spot="${n}" data-file="ghostdeck">P${n}</button>`).join(T`、`)}</p>` : ''}${S.deck.files.changes ? `<details id="diff" ${R.diffOpen ? 'open' : ''}><summary>${T`查看改了什麼`}</summary><p class="pre dim">${esc(changesText(S.deck.files.changes))}</p></details>` : ''}</div>` : ''}${ghost && !ok && S.deck.files.foreign && S.deck.files.approval !== 'stale' && !S.deck.files.changes ? `<p class="err">${T`資料夾裡有一份核准紀錄，但不是你在這個應用按下的，不採用。請看過後核准。`}</p>` : ''}${rest.length ? `<p class="dim">${T`其他文件還有評語沒送出：${names}`}${sendable && !(isAsk && miss) ? ` <button class="link" data-a="submitAll">${T`全部一起送出`}</button>` : ''}</p>` : ''}${isAsk ? `<p class="dim">${T`未回答的題目會標為「待補」。`}</p>` : ''}${busyBox}${whyLine}${can || !any ? submitBtn + approveBtn : approveBtn + submitBtn}`
}
function begin(d) { if (viewing()) { say(T`這是舊版，只能查看。要寫評語請回到目前版本。`); return } 
  leave()
  const old = es().find(x => !x.id && x.page === d.page && x.line === d.line && (d.line !== undefined || (d.obj && x.obj && x.objectId === d.objectId && x.object === d.object)))
  R.draft = old ? { ...old } : { id: 0, kind: '', text: '', k: newKey(), ...d }; R.sel = 0
  // 截圖在開始寫的當下就留好，之後檔案更新也對得上評語
  const me = R.draft; R.shot = !old && d.region && isDeck() ? crop(slides()[R.page].image, d.region).then(i => { me.image = i }, () => {}) : null
  marks(); drawEdit(true); drawList()
}
const MOD = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
let keys = 0
const newKey = () => `${Date.now().toString(36)}-${++keys}`
function hit(r) {
  let best = null, top = 0
  for (const x of slides()[R.page].shapes) {
    const [a, b, w, h] = x.box, o = Math.max(0, Math.min(r[0] + r[2], a + w) - Math.max(r[0], a)) * Math.max(0, Math.min(r[1] + r[3], b + h) - Math.max(r[1], b))
    const score = Math.max(o / (r[2] * r[3]), o / (w * h || 1)) + (o ? 1 / (1 + w * h) : 0) // 同分時取較小的物件
    if (o && score > top) { top = score; best = x }
  }
  return best
}
/** 圈選範圍蓋住兩個以上物件時，全部列出來。 */
function names(r, best) {
  const l = slides()[R.page].shapes.filter(({ box: [a, b, w, h] }) => Math.max(0, Math.min(r[0] + r[2], a + w) - Math.max(r[0], a)) * Math.max(0, Math.min(r[1] + r[3], b + h) - Math.max(r[1], b)) >= .5 * w * h && w * h > 0)
  if (l.length < 2) return label(best)
  return l.slice(0, 5).map(x => label(x).slice(0, 60)).join('、') + (l.length > 5 ? `等 ${l.length} 個物件` : '')
}
const label = x => x ? x.cls === 'wire' || x.kind ? `${x.kind}「${(x.text || x.name).slice(0, 30)}」` : x.name : '空白處'
async function crop(img, r) {
  if (!img) return
  const im = new Image(); im.src = img; await im.decode()
  const px = Math.max(0, r[0] - 2) / 100 * im.width, py = Math.max(0, r[1] - 2) / 100 * im.height
  const w = Math.min(im.width - px, (r[2] + 4) / 100 * im.width), h = Math.min(im.height - py, (r[3] + 4) / 100 * im.height), k = Math.min(1, 1000 / Math.max(w, h))
  const c = document.createElement('canvas'); c.width = Math.max(1, w * k); c.height = Math.max(1, h * k)
  c.getContext('2d').drawImage(im, px, py, w, h, 0, 0, c.width, c.height); return c.toDataURL('image/png')
}
let st = null, moved = false
const at = e => { const b = $('stage').getBoundingClientRect(), k = v => Math.max(0, Math.min(100, v)); return [k((e.clientX - b.left) / b.width * 100), k((e.clientY - b.top) / b.height * 100)] }
const rect = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])]
$('main').addEventListener('pointerdown', e => { if (!e.button && e.target.closest('#stage')) { st = at(e); moved = false } })
addEventListener('pointermove', e => {
  if (!st || !$('stage')) return
  const r = rect(st, at(e)); if (!moved && r[2] + r[3] < 2) return
  moved = true; $('stage').querySelector('.live')?.remove(); $('stage').insertAdjacentHTML('beforeend', mark(r, 0, '', 1).replace('mark', 'mark live'))
})
addEventListener('pointerup', e => {
  if (!st || !$('stage')) { st = null; return }
  const r = rect(st, at(e)); st = null; if (!moved) return
  setTimeout(() => { moved = false }) // 讓緊接著的 click 知道剛才是拖曳
  if (r[2] < 1 || r[3] < 1) { marks(); return }
  const x = hit(r); begin({ page: slides()[R.page].page, region: r, object: names(r, x), objectId: x?.id })
})
addEventListener('pointercancel', () => { st = null; if ($('stage')) marks() })

// 點選單以外的地方或按 Esc 時收起
addEventListener('click', e => { const m = document.querySelector('.menu[open]'); if (m && !e.target.closest('.menu>summary')) { m.open = false; setTimeout(catchUp) } })
addEventListener('keydown', e => { const m = e.key === 'Escape' && document.querySelector('.menu[open]'); if (m) { m.open = false; m.querySelector('summary').focus(); setTimeout(catchUp) } })

// ---- 主畫面的點擊 ----
$('main').onclick = async e => {
  const b = e.target.closest('button'), q = e.target.closest('[data-q]')
  if (q && !b) { if (!String(getSelection())) enterQ(q, e.target.tagName !== 'TEXTAREA'); return } // 選取文字時不跳頁
  if (!b) return
  const d = b.dataset
  if (d.askpage) { askAt = ans.id + ':' + q.dataset.q; toAsked(+q.dataset.q, +d.askpage); return }
  if (b.closest('.pages') && d.page) { move({ target: R.target, ver: R.ver, page: +d.page }); drawReview() }
  else if (d.open) openDeck(d.open)
  else if (d.relocate) relocate(d.relocate)
  else if (d.dropfile) { if (await update('dropFile', d.dropfile)) S.deck.started ? redrawFiles() : drawChat() }
  else if (d.forget) {
    const how = await choose(T`從清單移除這份簡報？`, `<p>${T`簡報資料夾和裡面的檔案都會留著，包括 .deck 裡的問答、評語與舊版。`}</p><p>${T`這台電腦上另外存有 AI 對話、草稿與核准紀錄。保留時，重新開啟資料夾就能接續；刪除後無法復原。`}</p>`, [['keep', T`只從清單移除`, 1], ['wipe', T`移除，並刪除這台電腦上的紀錄`]])
    if (how) update('deckForget', { dir: d.forget, wipe: how === 'wipe' })
  }
  else if (d.mode) { form.mode = d.mode; drawSettings() }
  else if (d.v !== undefined) { setAnswer(q, d.v); enterQ(q) }
  else if (d.target) { move({ target: d.target }); drawReview() }
  else if (d.line) begin({ line: +d.line, object: lineName(b) })
  else if (d.el) { if (moved) return; const s = slides()[R.page], x = s.shapes[d.el]; begin({ page: s.page, region: x.box, obj: 1, object: label(x), objectId: x.id }) }
  else if (d.kind) { sync(); R.draft.kind = R.draft.kind === d.kind ? '' : d.kind; drawEdit(true); sync() }
  else if (d.over) { move({ target: R.target, page: +d.over, over: false }); drawReview() }
  else if (d.hit) { move({ target: d.hit, over: false, ...(d.to ? { page: +d.to } : {}) }); drawReview(); if (d.at) document.querySelector(`[data-line="${d.at}"]`)?.scrollIntoView({ block: 'center' }) }
  else if (d.redo) {
    const last = S.deck.drafts['l:' + R.target], { code, result, id, ...c } = last.list[d.redo], sl = LINES[R.target] ? [] : slides()
    if (c.page && last.pages?.length && sl.length) { const j = sentPairs(last, sl).of.indexOf(last.pages.findIndex(x => x.page === c.page)); if (j < 0) { c.object += `（原 P${c.page}，這一頁已不在）`; delete c.page; delete c.region } else c.page = sl[j].page }
    leave(); R.lastOpen = $('last')?.open; R.draft = { id: 0, k: newKey(), kind: '', text: '', ...c }; R.focus = true; R.over = false
    if (c.page && sl.length) R.page = Math.max(0, sl.findIndex(s => s.page === c.page))
    drawReview(); $('pscroll')?.scrollTo(0, 0)
  }
  else if (d.goto) { move({ target: R.target, page: +d.goto }); R.lastOpen = $('last')?.open ?? R.lastOpen; drawReview() }
  else if (d.spot) { move({ target: d.file, page: +d.spot - 1 }); if (view === 'review') drawReview(); else go('review') }
  else if (d.resume) { leave(); const x = es().find(x => x.k === d.resume); if (!x) return; R.draft = { ...x }; R.focus = true; if (x.page) R.page = Math.max(0, slides().findIndex(s => s.page === x.page)); drawReview() }
  else if (d.toss) { dropEs(d.toss); drawReview() }
  else if (d.see || d.edit) {
    const c = cs().find(c => c.id === +(d.see || d.edit)); leave(); R.sel = c.id
    if (d.edit) { R.draft = { ...(es().find(x => x.id === c.id) || { ...c, k: newKey() }) }; R.focus = true }
    if (c.page) R.page = Math.max(0, slides().findIndex(s => s.page === c.page)); drawReview()
  } else if (d.rm) { sync(); for (const x of es().filter(x => x.id === +d.rm)) dropEs(x.k); if (R.draft?.id === +d.rm) R.draft = null; setCs(cs().filter(c => c.id !== +d.rm)); drawReview() }
  else if (d.a) actions[d.a]?.(b)
}
$('main').addEventListener('change', e => { if (e.target.id === 'more' && e.target.value) { const t = e.target.value; e.target.blur(); move({ target: t }); drawReview() }
  if (e.target.id === 'filter') { R.filter = e.target.value; e.target.blur(); drawReview() }
  if (e.target.id === 'cmpver') { R.cmp = +e.target.value; e.target.blur(); drawReview() }
  if (e.target.id === 'ver') { leave(); R.cmp = 0; R.ver = +e.target.value; R.land = !R.ver; e.target.blur(); drawReview() } })
$('main').addEventListener('input', e => { if (e.target.id === 'ct' || e.target.id === 'dt') { sync(); return }
  if (e.target.id === 'q') { R.q = e.target.value; $('hits').innerHTML = hits(); markHits(); return }
  if (e.target.id === 'reply') { ans.v._reply = e.target.value; draft(ans.id, ans.v); drawList(); return }
  const c = e.target.closest('[data-q]'); if (c) setAnswer(c, e.target.value, true) })
/** 存完或收起評語後，焦點回到剛才評論的地方，可以接著用鍵盤操作。 */
function refocus(c) {
  const i = c.obj ? slides()[R.page]?.shapes.findIndex(x => label(x) === c.object && x.id === c.objectId) : -1
  const el = LINES[R.target] ? document.querySelector(`[data-line="${lineOf(c)}"]`) : document.querySelector(i >= 0 ? `[data-el="${i}"]` : '.pages [aria-current=true]')
  el?.focus({ preventScroll: true })
}
addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f' && S?.deck && ['chat', 'review'].includes(view) && !$('dlg').open) { e.preventDefault(); openFind(true); return }
  if (e.target.id === 'q' && e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.target.blur(); openFind(false); return }
  if (e.isComposing || view !== 'review' || $('dlg').open || $('permit').contains(e.target)) return
  if (e.key === 'Enter' && e.shiftKey && (e.metaKey || e.ctrlKey)) { const b = document.querySelector('#done [data-a=submit]:not(:disabled)'); if (b) { e.preventDefault(); b.click() } return }
  if (e.target.id === 'ct' || (R.draft && $('edit')?.contains(e.target))) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); R.draft.edit === undefined ? actions.keep() : actions.savedirect() }
    else if (e.key === 'Escape') { e.preventDefault(); const d = R.draft; sync(); const kept = filled(d); leave(); document.activeElement?.blur(); render(); refocus(d); if (kept) say(T`已收起，寫到一半的內容留在清單裡。`) }
    return
  }
  const n = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key], pages = [...document.querySelectorAll('.pages button')]
  const ln = n && !pages.length && e.target.closest?.('[data-line]') // 逐行文件：上下鍵移到前後行
  if (ln && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) { const l = [...document.querySelectorAll('[data-line]')], to = l[l.indexOf(ln) + n]; if (to) { e.preventDefault(); to.focus() } return }
  if (!n || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !pages.length || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return
  e.preventDefault(); const b = pages[pages.findIndex(x => x.getAttribute('aria-current') === 'true') + n]; if (!b) return
  move({ target: R.target, ver: R.ver, page: +b.dataset.page }); drawReview(); document.querySelector('.pages [aria-current=true]')?.focus({ preventScroll: true })
})
const actions = {
  settings: () => go('settings'),
  pick: () => update('deckPick'),
  fixfont() { // 寫成訊息，由使用者確認後送出
    const t = T`請替「${R.target}」的中文指定中文字型，用微軟正黑體，讓不同電腦開啟時字型一致。只改字型設定，不要改內容與版面。`
    if (!(S.deck.drafts.msg || '').includes(t)) draft('msg', [S.deck.drafts.msg, t].filter(Boolean).join('\n')); go('chat'); $('msg')?.focus(); say(T`已寫好訊息，確認後按「送出」。`)
  },
  review: () => { move({ target: unsent()[0]?.target }); go('review') },
  pending: () => go(pendingView(S.deck.pending)),
  async files() { const n = await act('pickFiles')
    if (S.deck.started) { if (n?.names.length) { const f = S.deck.drafts.files || { names: [], copied: [] }; draft('files', { names: [...new Set([...f.names, ...n.names])], copied: [...f.copied, ...n.copied] }) } return redrawFiles() }
    if (n?.names.length) { const t = S.deck.drafts.task || {}; draft('task', { text: $('task').value, files: [...new Set([...(t.files || []), ...n.names])], copied: [...(t.copied || []), ...n.copied] }) } drawChat() },
  plain(b) { form.plainOk = b.dataset.base; if (b.dataset.then === 'save') $('conn').requestSubmit(); else document.querySelector('[data-a=test]').click() },
  async test(b) {
    b.disabled = true; delete $('result').dataset.ok; $('result').className = ''; $('result').textContent = T`測試中`
    const r = await act('settingsTest', form); b.disabled = false; if (!$('result')) return
    if (!r) { $('result').textContent = ''; return }
    if (r.confirm) { plain(r, 'test'); return }
    if (r.auth && form.mode === 'gateway') { form.auth = r.auth; if ($('f-auth')) $('f-auth').value = r.auth }
    $('result').className = r.ok ? '' : 'err'; $('result').textContent = r.message + (r.warning ? ' ' + r.warning : '')
    if (!r.ok) return
    $('result').dataset.ok = 1
    if (dirty()) $('result').insertAdjacentHTML('beforeend', `<br><strong>${T`這份設定還沒儲存。`}</strong><span class="row"><button class="go">${T`儲存這份設定`}</button></span>`)
  },
  async clear() { if (await update('settingsClear')) { form = null; drawSettings() } },
  async ca() { if (await update('pickCa')) drawSettings() },
  async recheck() { env = null; $('env').innerHTML = `<p class="dim">${T`檢查中`}</p>`; drawEnv() },
  async install(b) { b.disabled = true; b.textContent = T`安裝中，約需幾分鐘`; const r = await act('envInstall'); if (r) env = r; drawEnv() },
  nextdiff() { const l = R.diffs || []; if (!l.length) { say(T`兩版內容相同`); return } move({ target: R.target, page: l.find(i => i > R.page) ?? l[0] }); drawReview() },
  nextnew() { const sl = slides(), l = sl.flatMap((s, i) => (seenState(s).seen ? [] : [i])); if (l.length) { move({ target: R.target, page: l.find(i => i > R.page) ?? l[0], over: false }); drawReview() } },
  overview() { leave(); R.over = R.cmp ? true : !R.over; R.cmp = 0; drawReview() },
  find: () => openFind(),
  onnote() { begin({ page: slides()[R.page].page, object: Key`講者備註` }) },
  direct() { sync(); const x = rawOf(R.draft); if (!x) return; R.draft.from = R.draft.edit = x.text; drawEdit(true); drawList() },
  nodirect() { delete R.draft.edit; delete R.draft.from; if (!filled(R.draft)) dropEs(R.draft.k); drawEdit(true); drawList() },
  async savedirect() {
    sync(); const d = R.draft, x = rawOf(d); if (S.deck.running) { say(T`AI 執行中，等這一輪結束才能存檔。`); return }
    if (!x || x.text !== d.from) { say(T`這一句在你修改期間有變更，請取消後看過目前的內容再改。`); return }
    const s = await act('editText', { target: R.target, ...x.at, old: d.from, text: d.edit }); if (!s) return
    const rest = { ...d }; delete rest.edit; delete rest.from; dropEs(d.k); R.draft = null; document.activeElement?.blur(); take(s)
    // 寫在同一行的評語，跟著新的文字走
    const b = x.at.line !== undefined && document.querySelector(`[data-line="${x.at.line}"]`), to = b ? lineName(b) : d.object
    if (b && to !== d.object) { for (const k of ['c:', 'e:']) { const l = S.deck.drafts[k + R.target]; if (l?.some(c => c.object === d.object)) draft(k + R.target, l.map(c => (c.object === d.object ? { ...c, object: to } : c))) } rest.object = to }
    if (filled(rest)) R.draft = rest // 同一處寫到一半的評語留著
    drawReview(); say(T`已存檔。下次送出時會告訴 AI。`)
  },
  compare() { leave(); R.cmp = R.cmp ? 0 : R.ver || older().n; R.ver = 0; R.land = true; drawReview() },
  current: () => { R.ver = 0; drawReview() },
  async restore(b) { const n = +b.dataset.n || R.ver, s = await act('restore', { name: FILE[R.target] || R.target, key: R.target, n }); if (s) { R.ver = 0; take(s); say(T`已還原成第 ${n} 版的內容`) } },
  archive: () => update('archive', R.target),
  async openpptx(b) {
    if (S.deck.running && !await choose(T`AI 正在執行，可能會改到這份檔案`, `<p>${T`可以先開啟來看。要修改的話，請等這一輪結束再改並存檔，避免被 AI 的修改蓋掉。`}</p>`, [['go', T`仍要開啟`, 1]])) return
    act('openFile', b.dataset.pptx || shown())
  },
  async exportpptx(b) {
    const rel = b.dataset.pptx || shown(), made = S.deck.delivery?.path; let r = await act('exportPptx', { rel })
    if (r?.issues) {
      const swap = r.issues.some(x => x.kind === 'ref') && rel === S.deck.final && made && made !== rel
      const how = await choose(T`這份 pptx 還有沒處理的內容`, `<div class="scroll issues">${issueList(r.issues)}</div>${swap ? `<p>${T`頁碼代碼在「${esc(made)}」裡已經換成實際頁碼。`}</p>` : ''}`, [...(swap ? [['made', T`改匯出製作版`, 1]] : []), ['sure', T`仍要匯出`, !swap]])
      if (!how) return
      if (how === 'made') return actions.exportpptx({ dataset: { pptx: made } })
      r = await act('exportPptx', { rel, sure: true })
    }
    if (r?.to) say(T`已匯出到 ${r.to}`)
  },
  remake: () => update('remake'),
  keepmade: () => update('remake', 'keep'),
  tostart: () => go('chat'),
  async keep() {
    sync(); const d = R.draft; if (!filled(d)) { say(T`請選一個選項，或寫下評語`); return }
    await R.shot; const { k, edit, from, ...c } = { ...d, text: d.text.trim() }, l = cs()
    if (c.id && l.some(x => x.id === c.id)) setCs(l.map(x => (x.id === c.id ? c : x))); else { c.id = Math.max(0, ...l.map(x => x.id)) + 1; setCs([...l, c]) }
    dropEs(k); R.sel = c.id; R.draft = null; if ($('note')) $('note').open = false; document.activeElement?.blur(); render(); refocus(c); $('pscroll')?.scrollTo(0, 0)
  },
  drop() { const d = R.draft; R.draft = null; dropEs(d.k); document.activeElement?.blur(); render(); refocus(d) },
  submit: () => submit([R.target]),
  submitAll: () => submit([R.target, ...others().map(x => x.target)]),
  tochat: () => go('chat'),
  async approve(b) {
    if (Date.now() - armed < 600) return // 新內容剛出現，避免連點誤按
    const rest = others()
    if (rest.length) {
      const send = rest.some(x => x.n)
      const how = await choose(T`其他文件還有評語沒送給 AI`, `<p>${rest.map(x => T`${esc(nameOf(x.target))} ${x.n + x.u} 則`).join(T`、`)}</p><p class="dim">${T`不送的評語會留在清單裡。`}</p>`, [...(send ? [['send', T`先送出評語，暫不核准`, 1]] : []), ['go', T`評語先不送，直接核准`, !send]])
      if (!how) return
      if (how === 'send') return actions.submitAll()
    }
    const todo = stage() === 'final' && R.target !== 'ghostdeck' ? slides().flatMap(s => s.marks.filter(m => m.kind === 'todo').map(m => ({ ...m, page: s.page }))) : []
    if (todo.length && !await choose(T`完稿還有「待補」，確定要核准嗎？`, `<div class="scroll issues">${issueList(todo)}</div><p>${T`核准後仍可以在 PowerPoint 補上，或再請 AI 修改。`}</p>`, [['go', T`仍要核准`, 1]])) return
    b.disabled = true; const last = stage() === 'final' && R.target !== 'ghostdeck'
    const s = await act('approve', { target: R.target === 'ghostdeck' ? 'ghostdeck' : stage(), shown: R.key, review: answered()?.send })
    if (s) { ans = noAns(); take(s); if (last) go('chat'); else stay() } else { await update('state'); drawReview() }
  },
}
const groupsOf = l => l.map(t => ({ target: FILE[t] || t || '', key: 'c:' + t, comments: S.deck.drafts['c:' + t] || [] }))
async function submit(targets) {
  if (busy) return; busy = true
  try {
    const a = answered()
    await ask('comments', { groups: groupsOf(targets), review: a?.send })
    for (const t of targets) delete S.deck.drafts['c:' + t]
    delete S.deck.drafts.files
    if (a) { delete S.deck.drafts[ans.id]; ans = noAns(); S.deck.pending = null } // 新狀態送來前，不再顯示剛送出的題目
    stay()
  } catch { /* 已顯示錯誤 */ } finally { busy = false }
}
// ---- 介面語言 ----
let L = null // { lang, choice, langs }：目前的語言、使用者的選擇、可以選的語言
/** 沒有 choice 時載入目前的語言。index.html 裡固定的文字在這裡填上。 */
async function setLang(choice) {
  const { tables, ...rest } = await ask('language', { choice }); L = rest; i18n.use(L.lang, tables)
  document.documentElement.lang = L.lang; document.title = i18n.NAME; $('permit').setAttribute('aria-label', T`需要你同意`); $('permit').dataset.id = ''
}
setLang().then(() => ask('state')).then(s => { S = s; view = s.settings.hasKey ? 'home' : 'settings'; render() })
