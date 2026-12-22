'use strict'
const api = window.deck
const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')
let S = null, view = 'home', sayTimer, env = null
let busy = false
const fresh = () => ({ target: null, page: 0, data: {}, loading: {}, draft: null, sel: 0, land: true })
let R = fresh()

function say(t) { $('say').textContent = t; clearTimeout(sayTimer); sayTimer = setTimeout(() => { $('say').textContent = '' }, 5000) }
async function ask(name, arg) {
  const r = await api[name](arg)
  if (r.error) { say(r.error); throw new Error(r.error) }
  return r.ok
}
const act = (name, arg) => ask(name, arg).catch(() => undefined)
async function update(name, arg) { const s = await act(name, arg); if (s) take(s); return s }

/** 詢問視窗。buttons：[[值, 文字, 是否主要]]，回傳按下的值；按 Esc 或「取消」是空字串。 */
function choose(title, body, buttons) {
  const d = $('dlg'); if (d.open) d.close('')
  d.innerHTML = `<form method="dialog" class="grid"><h2 id="dlgt">${esc(title)}</h2>${body}<div class="row">${buttons.map(([v, t, go]) => `<button value="${v}" ${go ? 'class="go"' : ''}>${esc(t)}</button>`).join('')}<button value="">取消</button></div></form>`
  d.returnValue = ''; d.showModal()
  return new Promise(r => d.addEventListener('close', () => r(d.returnValue), { once: true }))
}
// 連結可能來自 AI 或素材：先列出真正的網址，確認後才開啟
for (const t of ['click', 'auxclick']) document.addEventListener(t, async e => {
  const a = e.target.closest?.('a[href]'); if (!a) return
  e.preventDefault(); const u = a.href
  if (await choose('要用瀏覽器開啟這個網址嗎？', `<p class="pre url">${esc(u)}</p>`, [['go', '開啟', 1]])) act('openUrl', u)
})

// ---- 草稿：打字時就存，切換畫面或重新開啟後還在 ----
const unsaved = {} // 還沒確認寫入的草稿，避免被較舊的狀態蓋掉
function draft(key, value) {
  if (value == null) delete S.deck.drafts[key]; else S.deck.drafts[key] = value
  const u = unsaved[key] = { value }
  act('draft', { key, value }).finally(() => { if (unsaved[key] === u) delete unsaved[key] })
}
const typing = () => { const a = document.activeElement; return $('main').contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && !!a.value.trim() }

// ---- 狀態更新 ----
function take(s) {
  const old = S?.deck; S = s
  const d = s.deck
  if (d && old?.dir === d.dir) for (const [k, u] of Object.entries(unsaved)) if (u.value == null) delete d.drafts[k]; else d.drafts[k] = u.value
  const back = d && old?.dir === d.dir && d.log.slice(-3).find(x => x.back && !old.log.some(o => o.at === x.at && o.text === x.text))
  if (back) say(back.text)
  if (!d && !['home', 'settings'].includes(view)) view = 'home'
  if (d && old?.dir !== d.dir) { R = fresh(); ans = noAns(); view = d.pending ? pendingView(d.pending) : 'chat' }
  else if (d?.pending && old?.pending?.id !== d.pending.id && !(back && d.running)) { // 送出新訊息時放回的待審項目，不打斷目前的對話
    // 正在寫東西時不跳走，改用上方的通知
    if (view === 'settings' || filled(R.draft) || typing()) R.wait = d.pending.id; else view = pendingView(d.pending)
  }
  render(old && d && old.dir === d.dir)
}
const pendingView = p => { leave(); R.wait = null; if (p.type === 'review') move({ target: p.pptx || p.stage }); else R.ver = 0; return 'review' }
/** 換到別的文件或頁面。寫到一半的評語先收好。 */
function move(to) { leave(); if (to.target !== R.target) R.cmp = 0; R = { ...R, ver: 0, page: 0, sel: 0, sure: false, land: true, ...to } }
api.onChange(take)

function render(soft) {
  drawHead(); drawNotice(); drawPermit()
  // 使用者正在輸入時不重畫主畫面，避免打到一半的字不見
  const a = document.activeElement
  if (soft && $('main').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && $('main').dataset.view === view) { if (view === 'chat') drawLog(); if (view === 'review') drawList(); return }
  $('main').dataset.view = view
  ;({ home: drawHome, settings: drawSettings, chat: drawChat, review: drawReview, qa: drawQA })[view]()
}
const go = v => { sync(); document.activeElement?.blur(); view = v; render() }

function drawNotice() {
  const p = S.deck?.pending, on = p && R.wait === p.id
  $('notice').innerHTML = on ? `<span>AI 已完成這一輪，${p.type === 'questions' ? `有 ${p.questions.length} 題等你回答` : '等你審閱新的內容'}。你正在寫的內容會保留。</span><button class="go">查看</button>` : ''
  const b = (a, x, t) => `<button data-alert="${a.id}" data-act="${x}">${t}</button>`
  const d = S.deck, h = d?.halt, h1 = (t, btn) => `<div><span>${t}</span>${btn}</div>`, hb = (x, t, go) => `<button ${go ? 'class="go"' : ''} data-halt="${x}">${t}</button>`
  const src = a => `<div><span>原始素材「${esc(a.name)}」在 AI 執行期間${a.gone ? '被刪除或移走' : '有變更'}。${a.backup ? '如果不是你做的，可以還原成執行前的內容，目前的內容會另存一份。' : '檔案太大，沒有備份。請確認是不是你做的。'}</span>${a.backup ? b(a, 'restore', '還原素材') : ''}${a.gone ? '' : b(a, 'open', '開啟位置')}${b(a, 'ok', a.gone ? '不需要，關閉提醒' : '保留現狀')}</div>`
  const over = a => `<div><span>「${esc(a.name)}」在 AI 執行期間${a.sure ? '有你的手動修改' : '有其他變動，可能是你的手動修改'}，後來被 AI 蓋掉。內容已存成第 ${a.n} 版：${a.texts.slice(0, 3).map(t => `P${t.page} ${esc(t.text)}`).join('；')}${a.texts.length > 3 ? `，共 ${a.texts.length} 處` : ''}</span><button data-cmp="${esc(a.name)}" data-n="${a.n}">並排比較</button>${b(a, 'mend', '請 AI 放回')}${b(a, 'ok', '不需要，關閉提醒')}</div>`
  $('alerts').innerHTML = S.recent.filter(x => x.dir !== d?.dir && ['permit', 'pending', 'halt'].includes(x.status)).map(x => h1(`另一份簡報「${esc(x.name)}」${STATUS[x.status]}。`, `<button data-other="${esc(x.dir)}">前往</button>`)).join('')
    + (d?.gone ? h1('找不到這份簡報的資料夾，可能已改名、搬移或刪除。重新指定位置後，對話、評語與進度都會接續。', '<button class="go" data-halt="relocate">重新指定位置</button>') : '')
    + (d?.retry ? h1(`連線異常：${esc(d.retry.why)}正在自動重試（第 ${d.retry.attempt} 次，最多 ${d.retry.max} 次）。`, '') : '')
    + (h && !d.running ? h1(`<strong>${esc(h.title)}</strong>${h.retry ? ' 剛才送出的內容，AI 還沒有處理。' : ''}`, hb('retry', h.retry ? '重試' : '繼續', true) + (h.action === 'settings' ? hb('settings', '前往連線設定') : '') + (h.back === 'content' ? hb('back', '放回，先不送') : h.back === 'pending' ? hb('back', '回到剛才的審閱') : '') + (h.back ? '' : hb('ok', '關閉提醒'))) : '')
    + (d?.alerts || []).map(a => a.kind === 'source' ? src(a) : a.kind === 'overwritten' ? over(a) : `<div><span>${{ moved: `ghost deck 還沒核准，AI 的指令就產生了「${esc(a.name)}」，已先移走。如果是你自己放的，請放回。`, changed: `ghost deck 還沒核准，「${esc(a.name)}」在 AI 執行指令時被改寫。檔案沒有移動，請確認是不是你改的。`, unsure: `ghost deck 還沒核准，資料夾裡出現了「${esc(a.name)}」。檔案沒有移動，請確認是不是你放的。` }[a.kind]}</span>${a.kind === 'moved' ? b(a, 'back', '放回資料夾') : a.kind === 'changed' && a.n ? b(a, 'restore', '還原成執行前') : ''}${b(a, 'open', '開啟位置')}${b(a, 'ok', a.kind === 'moved' ? '不需要，關閉提醒' : '保留現狀')}</div>`).join('')
}
/** 流程的五個步驟。說明寫給第一次使用的人看。 */
const STEPS = [['開工提問', 'AI 讀過素材後，逐題確認目的、聽眾和要做的決定。'], ['故事線', '整份簡報要說服對方的主張，以及先後順序。'], ['Ghost deck', '每一頁的標題、重點與圖表規劃，還沒有正式版面。核准後才會製作 pptx。'], ['樣板頁', '先做一兩頁 pptx，確認版型與配色。'], ['完稿', '整份 pptx。同意後就完成。']]
function stepsBar() {
  const d = S.deck; if (!d.started || !['chat', 'review'].includes(view)) return ''
  const n = d.step, now = STEPS[n]
  return `<div class="steps"><ol>${STEPS.map(([t, x], i) => `<li class="${i < n ? 'past' : ''}" ${i === n ? 'aria-current="step"' : ''} title="${esc(x)}"><i aria-hidden="true">${i < n ? '✓' : i + 1}</i>${t}</li>`).join('')}</ol><span class="dim">${now ? now[1] : '五個步驟都完成了。'}</span></div>`
}
const STATUS = { permit: '等你同意', running: 'AI 執行中', pending: '等你處理', halt: '流程已暫停', done: '已完成', idle: '閒置' }
$('alerts').onclick = async e => {
  const d = e.target.dataset
  if (d.other) return openDeck(d.other)
  if (d.halt === 'settings') return go('settings')
  if (d.halt === 'relocate') return relocate(S.deck.dir)
  if (d.halt) { e.target.disabled = true; if (!await update('halt', d.halt)) drawNotice(); return }
  if (d.cmp) { move({ target: d.cmp }); R.cmp = +d.n; return go('review') }
  if (d.alert && await update('alert', { id: d.alert, action: d.act }) && d.act === 'mend') { go('chat'); $('msg')?.focus(); say('已寫好訊息，確認後按「送出」。') } }
async function openDeck(dir) { if (await update('deckOpen', dir)) go(S.deck.pending ? pendingView(S.deck.pending) : 'chat') }
async function relocate(dir) { if (await update('deckRelocate', dir)) go(S.deck.pending ? pendingView(S.deck.pending) : 'chat') }
$('notice').onclick = e => { if (e.target.closest('button') && S.deck?.pending) go(pendingView(S.deck.pending)) }

function drawHead() {
  const d = S.deck, tab = (v, t, n) => `<button data-view="${v}" ${view === v ? 'aria-current="page"' : ''}>${t}${n ? `<b>${n}</b>` : ''}</button>`
  $('head').innerHTML = `<div class="top"><h1>${d ? esc(d.name) : '簡報審稿台'}</h1>
    ${d ? `<span class="dim">${STATUS[d.status]}${d.running && d.queue.length ? `，還有 ${d.queue.length} 則待送` : ''}${d.cost ? `，估計用量 US$${d.cost.toFixed(2)}` : ''}</span>${d.autoRun ? '<span class="auto">自動同意指令中<button data-do="askagain">恢復詢問</button></span>' : ''}${d.running ? '<button data-do="stop">停止</button>' : ''}<button data-do="folder">開啟資料夾</button>` : ''}</div>
    <nav>${tab('home', '簡報清單')}${d ? tab('chat', '進度與對話') + tab('review', '回答與審稿', d.pending ? d.pending.type === 'review' ? '待審' : d.pending.questions.length + ' 題' : unsent().length ? unsent().reduce((n, x) => n + x.n + x.u, 0) + ' 則未送' : '') + tab('qa', '問答與評語紀錄') : ''}${tab('settings', '連線設定', S.settings.hasKey ? 0 : '!')}</nav>${d ? stepsBar() : ''}`
}
$('head').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return
  if (b.dataset.view) go(b.dataset.view)
  else if (b.dataset.do === 'stop') act('stop')
  else if (b.dataset.do === 'askagain') update('askAgain')
  else if (b.dataset.do === 'folder') act('openFile', '.')
}

function drawPermit() {
  const p = S.deck?.permissions[0]
  if ($('permit').dataset.id === (p?.id || '')) return
  $('permit').dataset.id = p?.id || ''
  $('permit').innerHTML = p ? `<strong>AI 想要${p.shell ? '執行指令' : '使用 ' + esc(p.tool)}</strong>${p.source ? '<p class="err">這是原始素材。同意後 AI 會改寫這個檔案，備份可以還原。</p>' : ''}
    ${p.outside.length ? `<p class="err">看起來會碰到簡報資料夾以外的位置：${p.outside.map(esc).join('、')}</p>` : ''}${p.net ? `<p class="err">看起來會連到網路（${esc(p.net)}）。</p>` : ''}${p.auto ? '<p class="dim">自動同意不包含這類指令，所以仍要問你。</p>' : ''}
    ${p.why ? `<p><span class="tag">AI 的說明，未經驗證</span> ${esc(p.why)}</p>` : ''}<div class="scroll"><pre>${esc(p.detail)}</pre>${p.scripts.map(s => `<details open><summary>會執行的腳本：${esc(s.path)}（${s.text.split('\n').length} 行）</summary>${s.cut ? '<p class="err">檔案太長，以下只有前面一部分。</p>' : ''}<pre>${esc(s.text)}</pre></details>`).join('')}</div>
    <p class="dim">${p.detail.length > 1000 ? `共 ${p.detail.length.toLocaleString()} 字，請捲到最後。` : ''}${p.shell ? '同意後會以你的帳號權限執行。' : ''}</p>
    <div class="row"><button class="go" data-ok="1">同意</button><button data-ok="0">不同意</button>${p.shell && !p.auto ? '<button data-ok="2">同意，之後的指令不再詢問</button>' : ''}</div>${p.shell && !p.auto ? '<p class="dim">不再詢問到關閉這份簡報為止，可隨時在上方恢復。看起來會碰到資料夾外或網路的指令仍會問你。</p>' : ''}` : ''
}
$('permit').onclick = e => { const v = e.target.dataset.ok; if (v) act('permit', { id: $('permit').dataset.id, ok: v !== '0', all: v === '2' }) }

// ---- 簡報清單 ----
function drawHome() {
  $('main').innerHTML = `<div class="grid narrow">${S.settings.hasKey ? '' : '<div class="card row"><span>開始前，請先設定 AI 的連線方式。</span><button class="go" data-a="settings">前往連線設定</button></div>'}
    <form class="card grid" id="new"><h2>新的簡報</h2><label>名稱<input id="name" placeholder="例如：徵審改善" maxlength="80" required></label><div class="row"><button class="go">選擇存放位置並建立</button><button type="button" data-a="pick">開啟既有資料夾</button></div></form>
    <div class="card grid"><h2>最近的簡報</h2>${S.recent.map(r => `<div class="split deckrow"><button class="link" data-open="${esc(r.dir)}" ${r.exists ? '' : 'disabled'}>${esc(r.name)}</button><span class="dim pre">${r.started ? `<span class="ink">${r.step > 4 ? '五個步驟都完成' : `第 ${r.step + 1} 步，${STEPS[r.step][0]}`}</span>${r.status === 'idle' || (r.status === 'done' && r.step > 4) ? '' : `，<em>${STATUS[r.status]}</em>`}，${when(r.at)} 更新` : '還沒開始'}<br>${esc(r.dir)}${r.exists ? '' : '（找不到）'}</span>${r.exists ? '' : `<button class="link" data-relocate="${esc(r.dir)}">重新指定位置</button>`}<button class="link" data-forget="${esc(r.dir)}">從清單移除</button></div>`).join('') || '<p class="dim">還沒有簡報。</p>'}</div></div>`
  $('new').onsubmit = e => { e.preventDefault(); update('deckCreate', { name: $('name').value }).then(s => s && go('chat')) }
}

// ---- 連線設定 ----
let form = null
function drawSettings() {
  const s = S.settings; form ||= { mode: s.mode, baseUrl: s.baseUrl, model: s.model, auth: s.auth, apiKey: '' }
  const gw = form.mode === 'gateway'
  $('main').innerHTML = `<div class="grid narrow"><form class="card grid" id="conn"><h2>AI 連線方式</h2>
    <div class="row" role="group" aria-label="連線方式"><button type="button" data-mode="anthropic" aria-pressed="${!gw}">Claude 官方 API</button><button type="button" data-mode="gateway" aria-pressed="${gw}">公司提供的 API</button></div>
    ${gw ? `<p class="dim">這三項資料請向公司的資訊單位索取：服務網址（base_url）、API key、模型名稱。請一併確認服務支援 Claude 格式（/v1/messages）。</p><label>服務網址（base_url）<input id="f-baseUrl" value="${esc(form.baseUrl)}" placeholder="https://ai.example.com" spellcheck="false" autocomplete="off"><span class="dim">貼上公司給的網址即可，結尾有沒有 /v1 都可以。</span></label>` : '<p class="dim">到 Claude Console 建立 API key。費用依用量計算，和 Claude 訂閱方案分開。</p>'}
    <label>API key<input id="f-apiKey" type="password" value="${esc(form.apiKey)}" placeholder="${s.keySaved ? '已儲存，留空表示不變更' : s.hasKey ? '已填寫，關閉應用後要重新填寫' : ''}" spellcheck="false" autocomplete="off"><span class="dim">${s.canEncrypt ? '加密後存在這台電腦，加密金鑰由作業系統保管。' : '這台電腦沒有可用的憑證庫，金鑰只保留到關閉應用為止。'}</span></label>
    <label>模型名稱${gw ? '' : '（選填）'}<input id="f-model" value="${esc(form.model)}" placeholder="${gw ? '公司提供的模型名稱' : '留空使用預設'}" spellcheck="false" autocomplete="off"></label>
    ${gw ? `<details id="adv" ${form.adv ? 'open' : ''}><summary>進階設定（通常不用改）</summary><div class="grid"><label>金鑰標頭<select id="f-auth"><option value="bearer" ${form.auth === 'bearer' ? 'selected' : ''}>Authorization: Bearer</option><option value="x-api-key" ${form.auth === 'x-api-key' ? 'selected' : ''}>x-api-key</option></select><span class="dim">不確定就按「測試連線」，會自動判斷。</span></label>
    <div class="row"><button type="button" data-a="ca">選擇公司根憑證</button><span class="dim pre">${s.caFile ? esc(s.caFile) : '選填。出現憑證錯誤時才需要。'}</span></div></div></details>` : ''}
    <div class="row"><button type="button" data-a="test">測試連線</button><button class="go">儲存</button>${s.hasKey ? `<button type="button" data-a="clear">${s.keySaved ? '刪除已存的金鑰' : '清除金鑰'}</button>` : ''}</div><p id="result" role="status"></p></form>
    <div class="card grid"><h2>電腦環境</h2><div id="env" class="grid"><p class="dim">檢查中</p></div></div></div>`
  for (const k of ['baseUrl', 'apiKey', 'model', 'auth']) { const el = $('f-' + k); if (el) el.oninput = () => { form[k] = el.value; if ($('result').dataset.ok) { $('result').textContent = ''; delete $('result').dataset.ok } } }
  if ($('adv')) $('adv').ontoggle = () => { form.adv = $('adv').open }
  $('conn').onsubmit = async e => { e.preventDefault(); const s = await act('settingsSave', form); if (s?.confirm) plain(s, 'save'); else if (s) { take(s); form = null; document.activeElement?.blur(); drawSettings(); say('已儲存') } }
  drawEnv()
}
/** 畫面上的設定和已儲存的不同。 */
const dirty = () => { const s = S.settings; return !s.hasKey || !!form.apiKey || ['mode', 'model', ...(form.mode === 'gateway' ? ['baseUrl', 'auth'] : [])].some(k => (form[k] || '') !== (s[k] || '')) }
/** 沒有加密的網址：金鑰送出前先確認。 */
function plain(r, then) {
  $('result').className = 'err'
  $('result').innerHTML = `${esc(r.message)}<span class="row"><button type="button" data-a="plain" data-base="${esc(r.confirm)}" data-then="${then}">我了解風險，仍要${then === 'save' ? '儲存' : '測試'}</button></span>`
}
async function drawEnv() {
  env ||= await act('envCheck'); if (!$('env') || !env) return
  const li = (ok, t, no) => `<div class="split"><span>${t}</span><span class="${ok ? 'dim' : 'err'}">${ok ? '可以使用' : no}</span></div>`
  $('env').innerHTML = li(env.python, 'Python 3' + (env.python ? `（${esc(env.python)}）` : ''), '必要，請先安裝') + li(env.pptx, 'python-pptx', '必要，尚未安裝') + li(env.office, 'LibreOffice（完稿縮圖）', '沒有時以線框顯示') + li(env.pdf, 'PDF 轉圖工具（完稿縮圖）', '尚未安裝')
    + `<div class="row">${env.python && !(env.pptx && env.pdf) ? '<button class="go" data-a="install">安裝缺少的 Python 套件</button>' : ''}<button data-a="recheck">重新檢查</button><a class="dim" href="https://www.libreoffice.org/download/" target="_blank">下載 LibreOffice</a></div>`
}

// ---- 進度與對話 ----
function drawChat() {
  const d = S.deck
  if (!d.started) {
    const t = d.drafts.task || {}, files = t.files || [], waiting = unsent()
    $('main').innerHTML = `<form class="card grid narrow" id="begin"><h2>要做什麼簡報？</h2>${d.files?.brief ? '<p class="dim">這個資料夾已有簡報檔案，AI 會從目前的進度接著做。</p>' : ''}<label>任務說明<textarea id="task" placeholder="例如：把 FSD 做成給處長看的簡報，希望核准線上補件方案" required>${esc(t.text || '')}</textarea></label>
      <div class="row"><button type="button" data-a="files">加入素材檔案</button>${files.map(f => `<span class="tag file">${esc(f)}<button type="button" class="link" data-dropfile="${esc(f)}" aria-label="移除 ${esc(f)}">移除</button></span>`).join('') || '<span class="dim">檔案會複製到簡報資料夾</span>'}</div>
      ${waiting.length ? `<div class="note"><strong>會一併送出的評語</strong><ul>${waiting.map(x => `<li>${esc(nameOf(x.target))}：${x.n} 則${x.u ? `，另有 ${x.u} 則沒寫完，不會送出` : ''}</li>`).join('')}</ul><button type="button" class="link" data-a="review">查看或修改</button></div>` : ''}
      <div class="note"><strong>開始前請確認</strong><ul><li>任務說明與 AI 讀到的檔案內容會送到${S.settings.mode === 'gateway' ? `公司的服務：<span class="pre">${esc(S.settings.baseUrl)}</span>` : ' Anthropic 官方服務（api.anthropic.com）'}。</li><li>AI 可以讀取這個資料夾裡的所有檔案，也可以新增檔案，不會逐一詢問：<span class="pre">${esc(d.dir)}</span></li><li>原始素材會先備份。AI 要直接改寫素材、執行指令或讀取資料夾外的檔案時，會先問你。</li></ul></div>
      <details><summary>接下來有五個步驟</summary><ol>${STEPS.map(([t, x]) => `<li><strong>${t}</strong>：${x}</li>`).join('')}</ol></details><div><button class="go" ${S.settings.hasKey ? '' : 'disabled'}>開始</button>${S.settings.hasKey ? '' : ' <span class="err">請先完成連線設定</span>'}</div></form>`
    $('task').oninput = () => draft('task', { ...S.deck.drafts.task, text: $('task').value, files })
    $('begin').onsubmit = e => {
      e.preventDefault(); const b = $('begin').querySelector('button.go'); if (b.disabled) return
      b.disabled = true; b.textContent = '開始中'
      ask('start', { task: $('task').value, files, groups: groupsOf(waiting.map(x => x.target)) }).then(() => document.activeElement?.blur(), () => { b.disabled = false; b.textContent = '開始' })
    }
    return
  }
  $('main').innerHTML = `<div class="chat"><div class="scroll" id="scroll"><div class="log" id="log"></div></div><form id="chat"><textarea id="msg" rows="1" aria-label="訊息" placeholder="給 AI 的補充說明">${esc(d.drafts.msg || '')}</textarea><button class="go">送出</button></form></div>`
  $('msg').oninput = () => draft('msg', $('msg').value || null)
  $('chat').onsubmit = e => { e.preventDefault(); const t = $('msg').value.trim(); if (!t) return; $('msg').value = ''; draft('msg', null); ask('send', t).catch(() => { draft('msg', t); if ($('msg')) $('msg').value = t }) }
  $('msg').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('chat').requestSubmit() } }
  drawLog(true)
}
function drawLog(force) {
  const sc = $('scroll'); if (!sc) return
  const end = force || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60, d = S.deck
  const open = new Set([...document.querySelectorAll('#log details[open]')].map(x => x.dataset.id))
  const st = l => { const t = [l.state, l.failed && '執行失敗'].filter(Boolean).join('，'); return t ? `<span class="${l.failed || /未執行/.test(t) ? 'bad' : ''}">（${esc(t)}）</span>` : '' }
  const tool = l => (l.detail ? `<details data-id="${esc(l.id)}" ${open.has(l.id) ? 'open' : ''}><summary>${esc(l.text)}${st(l)}</summary><pre>${esc(l.detail)}</pre>${l.result ? `<p>檢查結果</p><pre>${esc(l.result)}</pre>` : ''}</details>` : esc(l.text) + st(l))
  $('log').innerHTML = d.log.map(l => `<div class="${esc(l.kind)}${l.kind === 'ai' ? ' md' : ''}">${l.kind === 'ai' ? md.block(l.text) : l.kind === 'tool' ? tool(l) : esc(l.text)}</div>`).join('') + (d.status === 'done' ? doneCard() : '') + (d.running ? '<div class="info">AI 正在處理</div>' + d.queue.map(q => `<div class="user wait"><b>待送</b>${esc(q)}</div>`).join('') : d.pending ? `<div class="row"><button class="go" data-a="pending">${d.pending.type === 'questions' ? '前往回答問題' : '前往審稿'}</button></div>` : '')
  if (end) sc.scrollTop = sc.scrollHeight
}

/** 還沒處理的「待補」與頁碼代碼。link：頁碼可以點，跳到那一頁。 */
function issueList(l, link) {
  const li = (x, i) => `<li>${link ? `<button class="link" data-spot="${x.page}" data-file="${esc(link)}">P${x.page}</button>` : `P${x.page}`} ${x.where && x.where !== '投影片文字' ? `（${esc(x.where)}）` : ''}${esc(x.text)}</li>`
  const part = (kind, t) => { const p = l.filter(x => x.kind === kind); return p.length ? `<p><strong>${t}（${p.length} 處）</strong></p><ul>${p.slice(0, 30).map(li).join('')}${p.length > 30 ? `<li>另有 ${p.length - 30} 處</li>` : ''}</ul>` : '' }
  return part('todo', '還有「待補」') + part('ref', '頁碼代碼沒有換成頁碼')
}
/** 完成後的下一步：開檔、匯出。主要的檔案是製作版，頁碼代碼已經換成實際頁碼。 */
function doneCard() {
  const f = S.deck.files?.pptx || [], d = S.deck.delivery, src = f.find(x => x.path === S.deck.final)?.path, has = f.some(x => x.path === d?.path)
  const p = has ? d.path : d?.state === 'failed' || !src ? src || f[0]?.path : '', file = (x, t) => (f.some(y => y.path === x) ? `<li><span class="pre">${esc(x)}</span>：${t}<button class="link" data-pptx="${esc(x)}" data-a="openpptx">開啟</button></li>` : '')
  const wait = d?.making && d.state !== 'stale', stem = src?.replace(/\.pptx$/i, '')
  const body = wait || !p ? (src ? '<p>正在產生要交付的檔案。</p>' : '') : `<p class="pre"><strong>${esc(p)}</strong></p>${d?.state === 'failed' ? `<p class="err">製作版沒有產生成功，以上是原本的完稿：${esc(d.error)}</p><div><button data-a="remake">重新產生</button></div>` : ''}
    ${d?.state === 'edited' ? '<p class="dim">你改過這份檔案，以你改過的內容為準。</p>' : ''}${d?.state === 'stale' ? '<div class="warn"><strong>這份製作版不是最新的完稿</strong><p>完稿之後又有修改，但你改過這份製作版，所以沒有自動更新。重新產生前，目前這一份會先存成一版。</p><div class="row"><button data-a="remake">用最新的完稿重新產生</button><button data-a="keepmade">沿用目前這一份</button></div></div>' : ''}
    ${d?.issues?.length ? `<div class="warn issues">${issueList(d.issues, p)}</div>` : ''}<div class="row"><button class="go" data-pptx="${esc(p)}" data-a="openpptx">用 PowerPoint 開啟</button><button data-pptx="${esc(p)}" data-a="exportpptx">匯出 pptx</button></div>
    ${has && src && src !== p ? `<details><summary>其他檔案</summary><ul>${file(src, '完稿工作檔，之後請 AI 修改的是這一份。頁碼代碼還沒換掉，不要直接交出去。')}${file(stem + '_AI初稿.pptx', '同意完稿時的內容，供日後比對你改了什麼。')}</ul></details>` : ''}`
  return `<section class="card grid finish"><h2>簡報完成</h2>${body}<p class="dim">交給別人時，請用「匯出 pptx」。整個資料夾裡還有問答、評語與舊版，對方也看得到。pptx 的備註欄會一起匯出，請先確認內容。</p><p class="dim">還要修改時，可以繼續寫評語，或在下方告訴 AI。</p></section>`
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
function questionCard(q, i, skip) {
  const v = val(q), opts = [...(q.options || []), ...(skip ? ['待補'] : [])]
  return `<div class="card grid" data-q="${i}"><div class="split"><h3 id="q${i}">${md.inline(q.question)}</h3><span class="tag"></span></div>${q.basis ? `<div class="dim md">${md.block(q.basis)}</div>` : ''}
    ${opts.length ? `<div class="row" role="group" aria-labelledby="q${i}">${opts.map(o => `<button data-v="${esc(o)}">${o === '待補' ? '先標待補' : md.inline(o, { links: false })}</button>`).join('')}</div>` : ''}<textarea rows="1" aria-label="自己寫：${esc(q.question)}" placeholder="${q.options?.length ? (q.multi ? '可複選。' : '') + '補充說明，或自己寫答案' : '寫下你的回答'}">${esc(v.t)}</textarea></div>`
}
function markQ() {
  const p = ans.p, has = hasAns; if (!p?.questions) return
  document.querySelectorAll('[data-q]').forEach(c => {
    const q = p.questions[c.dataset.q], v = val(q), t = c.querySelector('.tag')
    t.textContent = has(q) ? (v.p[0] === '待補' ? '待補' : '已回答') : q.required ? '必填' : '選填'; t.className = 'tag' + (!has(q) && q.required ? ' must' : '')
    c.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', v.p.includes(b.dataset.v)))
  })
  if ($('qn')) $('qn').textContent = `已回答 ${p.questions.filter(has).length} / ${p.questions.length} 題`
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
  $('main').innerHTML = `<div class="grid narrow">${l.map(e => `<section class="card grid"><div class="split"><h3>${md.inline([e.stage, e.title].filter(Boolean).join('：'))}</h3><span class="dim">${when(e.at)}</span></div>${e.agreed ? `<p class="dim">同時同意了${esc(e.agreed)}</p>` : ''}
    ${e.comments ? `<ol>${e.comments.map(c => `<li>${c.page ? `P${c.page} ` : ''}${esc(c.object)}：${esc([c.kind, c.text].filter(Boolean).join('，'))}</li>`).join('')}</ol>` : ''}<dl>${e.items.map(i => `<dt>${md.inline(i.q)}</dt><dd class="pre ${i.a ? '' : 'dim'}">${esc(i.a || '沒有回答')}</dd>`).join('')}${e.extra ? `<dt>其他補充</dt><dd class="pre">${esc(e.extra)}</dd>` : ''}</dl></section>`).join('') || '<div class="card">還沒有紀錄。回答過的問題與送出的評語會依時間列在這裡。</div>'}</div>`
}

// ---- 回答與審稿 ----
const KINDS = ['改文字', '換圖表', '數字有誤', '補資料', '調整版面', '移到附錄', '刪除']
const cs = () => S.deck.drafts['c:' + R.target] || []
const setCs = v => draft('c:' + R.target, v.length ? v : null)
/** 還沒存成評語的草稿，每份文件各自保留。R.draft 是正在編輯的那一則。 */
const es = () => S.deck.drafts['e:' + R.target] || []
const filled = d => !!d && !!(d.text.trim() || d.kind)
const dropEs = k => { if (es().some(x => x.k === k)) { const l = es().filter(x => x.k !== k); draft('e:' + R.target, l.length ? l : null) } }
function sync() {
  const d = R.draft; if (!d || !S.deck) return
  if ($('ct')?.dataset.k === d.k) d.text = $('ct').value
  const src = d.id && cs().find(c => c.id === d.id), same = src && src.text === d.text && src.kind === d.kind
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
const nameOf = t => ({ brief: 'Brief', storyline: '故事線', ghostdeck: 'Ghost deck' })[t] || t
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
function look(sl, page) {
  let r = seenRec()
  if (r.last) { // 舊版的紀錄只有指紋與頁碼
    const to = new Map(sl.map(x => [x.was, x.sig])), sig = k => to.get(k) || k
    r = { s: Object.fromEntries(Object.keys(r.s).map(k => [sig(k), 1])), v: r.v, now: r.last.map((k, i) => ({ sig: sig(k), page: i + 1 })), prev: null }
    if (r.v === R.key) r.now = pages.note(sl)
  }
  if (r.v !== R.key) {
    const now = pages.note(sl), same = r.now.length === now.length && now.every((x, i) => x.sig === r.now[i].sig)
    if (same) r = { ...r, v: R.key, now }
    else {
      const was = r.prev && pages.pair(r.prev, r.now).of // 還沒看過就又改了的頁，仍和更早看過的內容比
      const prev = r.v === null ? null : r.now.flatMap((x, i) => (x.sig in r.s || !was ? [x] : was[i] < 0 ? [] : [{ ...r.prev[was[i]], page: x.page }]))
      if (r.v !== null) follow(r.now, now)
      r = { s: Object.fromEntries(Object.entries(r.s).filter(([k]) => r.now.some(x => x.sig === k))), v: R.key, now, prev }
    }
  }
  if (!(sl[page].sig in r.s)) r = { ...r, s: { ...r.s, [sl[page].sig]: 1 } }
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
  return { seen, changed: j < 0 ? '' : of[j] < 0 ? '新增' : prev[of[j]].sig !== x.sig ? '有修改' : '' }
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
const LINES = { brief: 'Brief', storyline: '故事線' } // 以文字逐行顯示的檔案
function targets() {
  const f = S.deck.files || {}
  return [...(f.brief ? [['brief', 'Brief']] : []), ...(f.storyline ? [['storyline', '故事線']] : []), ...(f.pages?.length ? [['ghostdeck', 'Ghost deck']] : []), ...(f.pptx || []).map(p => [p.path, p.path]), ...S.deck.lost.map(n => [n, n + '（檔案已不在）'])]
}
/** path：目前的檔案，或某一版的路徑。 */
function slides(path = shown()) {
  if (path === R.target && isLost()) return [] // 檔案已不在，不沿用先前的畫面
  if (R.target === 'ghostdeck') return (path === R.target ? S.deck.files.pages : R.data[path]?.pages || []).map(p => {
    const c = p.chart && !/^無/.test(p.chart), sh = [{ name: '標題', cls: 'title', text: p.title, box: [5, 7, 90, 15] }]
    if (c) sh.push({ name: '圖表', cls: 'chart', text: p.chart, box: [5, 27, 50, 58] })
    const h = Math.min(20, 58 / Math.max(1, p.points.length))
    p.points.forEach((t, i) => sh.push({ name: `支撐點 ${i + 1}`, cls: '', text: t, box: [c ? 59 : 5, 27 + i * h, c ? 36 : 90, h - 2] }))
    sh.push({ name: '資料來源', cls: 'src', text: '資料來源：' + p.source, box: [5, 90, 90, 6] })
    return { page: p.page, sig: p.sig, title: p.title, tag: p.appendix ? '附錄' : '', shapes: sh, note: p.note, marks: p.marks || [] }
  })
  const d = R.data[path]; if (!d?.slides) return []
  return d.slides.map(s => ({ page: s.page, sig: s.sig, was: s.was, marks: s.marks || [], title: s.shapes.find(x => x.text)?.text || '（無文字）', tag: s.hidden ? '隱藏' : '', image: s.image, shapes: s.shapes.map(x => ({ ...x, cls: s.image ? '' : 'wire' })) }))
}
/** 檔案有更新時，先留著目前的畫面，新的產生好再換。 */
async function loadDeck(t = shown()) {
  const m = mtimeOf(t), { data, loading } = R, d = data[t]
  if ((d && !d.loading && d.m === m) || (d && loading[t] === m)) return
  loading[t] = m; if (!d) data[t] = { loading: true }
  const r = await act(/\.md$/i.test(t) ? 'versionText' : 'pptx', t); if (loading[t] !== m || R.data !== data) return
  data[t] = r ? { ...r, m } : { failed: true, m }
  if (view === 'review' && (shown() === t || R.cmp) && !typing()) drawReview()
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
  return `<aside class="panel ${wide ? 'wide' : ''}"><div class="scroll" id="pscroll"><div id="edit"></div>
    ${p?.note ? `<details class="card" id="note" ${R.shut ? '' : 'open'}><summary>AI 的說明</summary><div class="md">${md.block(p.note)}</div></details>` : ''}
    ${p ? `<section class="asks" aria-label="回答 AI">${n ? `<div class="split"><h3>${md.inline(p.title || '請回答這些問題')}</h3><span class="dim" id="qn"></span></div>` : ''}${(p.questions || []).map((q, i) => questionCard(q, i, p.type === 'questions')).join('')}<label class="card">${n ? '其他補充（選填）' : '回覆 AI（選填）'}<textarea id="reply" rows="1" placeholder="不屬於特定題目或頁面的意見">${esc(ans.v._reply || '')}</textarea></label></section>` : ''}
    <div class="grid" id="list"></div></div><div class="card grid" id="done"></div></aside>`
}
// 重畫會換掉整個畫面：記住捲動位置，換頁後停在原處
function drawReview() {
  const ps = $('pscroll')?.scrollTop || 0, ms = $('main').scrollTop, old = document.querySelector('.pages'), key = old?.dataset.target, same = !!old && (key === shown() || (key === 'cmp' && !!R.cmp))
  const at = same && { top: old.scrollTop, left: old.scrollLeft, main: $('main').scrollTop, focus: old.contains(document.activeElement) }
  sync(); if ($('note')) R.shut = !$('note').open
  paintReview()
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
    const err = S.deck.fileError ? `<p class="card err">讀不到簡報資料夾：${esc(S.deck.fileError)}</p>` : ''
    R.target = null
    $('main').innerHTML = err + (S.deck.pending ? panel(true) : err ? '' : '<div class="card narrow">目前沒有需要回答的問題，也還沒有可以審閱的內容。</div>')
    if (S.deck.pending) { drawList(); markQ() }
    return
  }
  if (!ts.some(t => t[0] === R.target)) { const l = S.deck.files.pptx || []; move({ target: (l.find(f => f.path === S.deck.final) || l.find(f => !/_(AI初稿|製作版|發布版)\.pptx$/i.test(f.path)) || l[0])?.path || ts[ts.length - 1][0] }) }
  if (R.ver && !viewing()) R.ver = 0
  const lost = isLost() && !viewing()
  if (viewing() || (isDeck() && !lost)) loadDeck()
  const ver = viewing()
  // 只直接列出目前這一份 pptx，其餘收進選單
  const files = S.deck.files.pptx, main = files.find(f => f.path === S.deck.pending?.pptx) || S.deck.lost.filter(n => n === S.deck.pending?.pptx).map(path => ({ path }))[0] || files.find(f => f.path === S.deck.final) || files.find(f => !/_(AI初稿|製作版|發布版)\.pptx$/i.test(f.path)) || files[0] || S.deck.lost.map(path => ({ path }))[0]
  const waiting = unsent(), count = t => { const x = waiting.find(x => x.target === t); return x ? `（${x.n + x.u} 則未送）` : '' }
  const isMore = t => /\.pptx$/i.test(t[0]) && t[0] !== main?.path, more = ts.filter(isMore), tabs = ts.filter(t => !isMore(t))
  const pick = `<div class="row" style="margin-bottom:14px">${tabs.map(t => `<button data-target="${esc(t[0])}" aria-pressed="${t[0] === R.target}">${esc(t[1])}${count(t[0])}</button>`).join('')}${more.length ? `<select id="more" aria-label="其他 pptx"><option value="">其他 pptx（${more.length}）</option>${more.map(t => `<option value="${esc(t[0])}" ${t[0] === R.target ? 'selected' : ''}>${esc(t[1])}${count(t[0])}</option>`).join('')}</select>` : ''}${isDeck() && !lost ? '<button data-a="openpptx" class="link">用 PowerPoint 開啟</button><button data-a="exportpptx" class="link">匯出 pptx</button>' : ''}${more.some(t => t[0] === R.target) && !lost ? '<button data-a="archive" class="link">收進「舊版」資料夾</button>' : ''}${versionPick()}${!lost && older() ? `<button data-a="compare" aria-pressed="${!!R.cmp}">${R.cmp ? '結束比較' : '與舊版並排比較'}</button>` : ''}</div>`
  if (R.cmp && !lost && versions().some(v => v.n === R.cmp)) { paintCompare(pick); return }
  R.cmp = 0
  if (LINES[R.target]) {
    R.key = ver ? null : nowKey(); land()
    $('main').innerHTML = pick + `<div class="rev text"><div class="grid"><p class="dim">${ver ? '這是舊版，只能查看。' : '點任何一行，就可以針對那一行寫評語。'}</p><div class="lines" id="lines">${(ver ? R.data[shown()]?.text ?? '載入中' : S.deck.files[R.target]).split(/\r?\n/).map((l, i) => { const x = md.line(l); return x ? `<button data-line="${i}" title="點這一行寫評語" class="${x.cls}" style="margin-inline-start:${x.indent * 18}px">${x.html}</button>` : '' }).join('')}</div></div>${panel()}</div>`
    marks()
  } else {
    const sl = slides(), d = R.data[shown()]
    R.key = ver ? null : isDeck() ? (d?.slides ? d.m : null) : nowKey()
    if (!sl.length) { $('main').innerHTML = pick + `<div class="rev text"><div class="card grid">${lost ? `<p>「${esc(R.target)}」已被刪除、改名或搬走。版本紀錄還在，可以還原最近的第 ${versions()[0].n} 版（${when(versions()[0].at)}）。</p><div><button class="go" data-a="restore" data-n="${versions()[0].n}" ${S.deck.running ? 'disabled' : ''}>還原最近版本</button></div>` : d?.loading ? '正在產生投影片畫面' : '讀不到這份簡報。檔案可能已損壞，可以從版本紀錄選一版還原。'}</div>${panel()}</div>`; drawList(); markQ(); return }
    R.page = Math.min(R.page, sl.length - 1); if (!ver) look(sl, R.page)
    land()
    const s = sl[R.page]
    $('main').innerHTML = pick + `<div class="rev"><div class="pages" data-target="${esc(shown())}">${sl.map((p, i) => { const n = ver ? 0 : cs().filter(c => c.page === p.page).length; return `<button data-page="${i}" aria-current="${i === R.page}"><b>P${p.page} ${p.tag}<em>${n ? n + ' 則' : ''}</em></b>${esc((R.target === 'ghostdeck' ? md.plain(p.title) : p.title).slice(0, 40))}${ver ? '' : (x => `<span class="dim">${x.seen ? '已看過' : x.changed ? '' : '未看'}${x.changed ? `<em>${x.seen ? '，' : '未看，'}${x.changed}</em>` : ''}</span>`)(seenState(p))}</button>` }).join('')}</div>
      <div class="grid">${stageHtml(s, d?.ratio, true)}
      <p class="dim">${ver ? '這是舊版，只能查看。' : '拖曳圈出區域，或點一下物件，再寫評語。'}按上下鍵換頁。${s.note ? '備註：' + md.inline(s.note) : ''}</p>${s.marks?.some(m => m.kind === 'ref') && !TAGS.test(R.target) ? '<p class="dim">{ref:…} 是頁碼代碼，完稿後會自動換成實際頁碼，不用寫評語。</p>' : ''}${isDeck() && !ver && S.deck.running ? '<p class="warn">AI 執行中，可能會改到這份檔案。要在 PowerPoint 修改，請等這一輪結束。</p>' : ''}${isDeck() && !ver && d.m !== nowKey() ? '<p class="err">檔案有更新，正在產生新的畫面。</p>' : ''}${d?.message ? `<p class="dim">${esc(d.message)}</p>` : ''}</div>${panel()}</div>`
    marks()
  }
  drawEdit(R.focus); R.focus = false; drawList()
  if (S.deck.pending && !ver) markQ()
}
const when = t => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
function versionPick() {
  const l = versions(); if (!l.length) return ''
  return `<select id="ver" aria-label="版本紀錄"><option value="0">${isLost() ? '檔案已不在' : `目前版本${isSaved() ? `（第 ${l[0].n} 版）` : '（尚未存成版本）'}`}</option>${l.map(v => `<option value="${v.n}" ${v.n === R.ver ? 'selected' : ''}>第 ${v.n} 版，${when(v.at)}，${esc(v.label)}${v.kept ? '，' + esc(v.kept) : ''}</option>`).join('')}</select>`
}
/** 目前的檔案是不是就是最新的那一版。 */
const isSaved = () => { const m = isDeck() ? mtimeOf(R.target) : S.deck.files.times?.[R.target], v = versions()[0]; return !!m && !!v && Math.abs(m * 1000 - v.mtime) < 1 }
/** 上一版：比較時預設的對象。 */
const older = () => versions()[isSaved() ? 1 : 0]
function stageHtml(s, ratio, live, diff) {
  const tag = live ? 'button' : 'div', ghost = R.target === 'ghostdeck'
  return `<div class="stage ${live ? '' : 'still'}" ${live ? 'id="stage"' : ''} style="aspect-ratio:${isDeck() ? ratio : 16 / 9}">${s.image ? `<img src="${s.image}" alt="">` : ''}${s.shapes.map((x, i) => `<${tag} class="el ${x.cls} ${diff?.has(i) ? 'diff' : ''}" ${live ? `data-el="${i}" aria-label="評論：${esc(x.name + ' ' + (x.text || ''))}"` : ''} style="left:${x.box[0]}%;top:${x.box[1]}%;width:${x.box[2]}%;height:${x.box[3]}%">${s.image ? '' : ghost ? md.inline(x.text || x.name, { links: false }) : esc(x.text || x.name)}</${tag}>`).join('')}</div>`
}
const noteList = l => `<ol>${l.map(c => `<li>${c.page ? `P${c.page} ` : ''}${esc(c.object)}：${esc([c.kind, c.text].filter(Boolean).join('，'))}</li>`).join('')}</ol>`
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
  const head = `<div class="row cmp"><label class="in">對照<select id="cmpver">${versions().filter((x, i) => i || !isSaved()).map(x => `<option value="${x.n}" ${x.n === R.cmp ? 'selected' : ''}>第 ${x.n} 版，${when(x.at)}，${esc(x.label)}</option>`).join('')}</select></label><span class="dim">紅框或底色是不同的地方。要寫評語請先結束比較。</span>${LINES[R.target] ? '' : '<button data-a="nextdiff">下一處不同</button>'}</div>`
  const tail = notes ? `<div class="card" style="margin-top:14px"><h3>目前版本依這些評語修改</h3>${noteList(notes)}</div>` : ''
  const col = (t, body) => `<div class="grid"><h3>${t}</h3>${body}</div>`, nowT = '目前版本', oldT = `第 ${v.n} 版`
  if (LINES[R.target]) {
    if (d?.text == null) { $('main').innerHTML = pick + head + `<div class="card">${d?.failed ? '讀不到這一版。' : '載入中'}</div>`; return }
    const a = d.text.split(/\r?\n/), b = S.deck.files[R.target].split(/\r?\n/), [x, y] = diffLines(a, b)
    const show = (l, set) => `<div class="lines">${l.map((t, i) => { const m = md.line(t); return m ? `<div class="${m.cls} ${set.has(i) ? 'diff' : ''}" style="margin-inline-start:${m.indent * 18}px">${m.html}</div>` : '' }).join('')}</div>`
    $('main').innerHTML = pick + head + `<div class="two">${col(oldT, show(a, x))}${col(nowT, show(b, y))}</div>${x.size || y.size ? '' : '<p class="dim">兩版內容相同。</p>'}${tail}`; return
  }
  const old = slides(v.path), now = slides(R.target), wait = p => (R.data[p]?.failed ? '讀不到這一版。' : '正在產生投影片畫面')
  if (!old.length || !now.length) { $('main').innerHTML = pick + head + `<div class="card">${wait(old.length ? R.target : v.path)}</div>`; return }
  const m = memo('cmp', [R.target, R.cmp, nowKey(), old.length, now.length].join('|'), () => pages.pair(pages.note(old), pages.note(now)))
  // 先列目前的每一頁，最後才是已刪除的；前半的順序和平常的清單相同
  const rows = [...now.map((c, i) => [old[m.of[i]], c, m.moved.has(i)]), ...m.gone.map(i => [old[i], null])], n = rows.length; R.page = Math.min(R.page, n - 1); R.key = isDeck() ? R.data[R.target].m : nowKey()
  if (now[R.page]) look(now, R.page)
  const [l, c] = rows[R.page], same = (x, y) => x.text === y.text && x.box.every((k, i) => Math.abs(k - y.box[i]) < .3)
  const twin = (x, side) => side?.shapes.find(y => (x.id !== undefined ? y.id === x.id : y.name === x.name)), diff = (p, q) => new Set(p.shapes.flatMap((x, i) => { const y = twin(x, q); return y && same(x, y) ? [] : [i] }))
  const label = ([a, b, moved]) => (!a ? '新增' : !b ? '已刪除' : [moved && `移動，原 P${a.page}`, a.sig !== b.sig && '有修改'].filter(Boolean).join('，')), none = '<div class="card dim">這一版沒有這一頁。</div>', at = (t, p) => (p ? `${t}，P${p.page}` : t)
  R.diffs = rows.flatMap((r, i) => (label(r) ? [i] : []))
  $('main').innerHTML = pick + head + `<div class="rev compare"><div class="pages" data-target="cmp">${rows.map((r, i) => `<button data-page="${i}" aria-current="${i === R.page}"><b>${r[1] ? `P${r[1].page}` : `原 P${r[0].page}`}</b>${esc(md.plain((r[1] || r[0]).title).slice(0, 40))}<span class="dim">${label(r) ? `<em>${label(r)}</em>` : r[0].page !== r[1].page ? `沒有不同，原 P${r[0].page}` : '沒有不同'}</span></button>`).join('')}</div>
    <div><div class="two">${col(at(oldT, l), l ? stageHtml(l, R.data[v.path]?.ratio, false, diff(l, c)) : none)}${col(at(nowT, c), c ? stageHtml(c, R.data[R.target]?.ratio, false, diff(c, l)) : none)}</div>${l && c && l.sig !== c.sig && !diff(l, c).size && !diff(c, l).size ? '<p class="dim">文字與位置相同，差異在格式、圖片或圖表。</p>' : ''}${tail}</div></div>`
}
const mark = (r, obj, n, on) => `<div class="mark ${obj ? 'obj' : ''} ${on ? 'on' : ''}" style="left:${r[0]}%;top:${r[1]}%;width:${r[2]}%;height:${r[3]}%">${n ? `<span>${n}</span>` : ''}</div>`
/** 評語在哪一行。檔案改過後行號會移動，所以先比對當時的文字。 */
const lineName = b => LINES[R.target] + '「' + b.textContent.trim().slice(0, 60) + '」'
function lineOf(c) {
  const l = [...document.querySelectorAll('[data-line]')], same = l.filter(b => lineName(b) === c.object).map(b => +b.dataset.line)
  return same.length ? same.reduce((a, b) => (Math.abs(b - c.line) < Math.abs(a - c.line) ? b : a)) : null
}
function marks() {
  const st = $('stage')
  if (!st) {
    const at = {}; cs().forEach((c, i) => { const n = lineOf(c); if (n != null) (at[n] ||= []).push({ n: i + 1, on: c.id === R.sel }) })
    const now = R.draft ? lineOf(R.draft) : null
    document.querySelectorAll('[data-line]').forEach(b => {
      const l = viewing() ? null : at[b.dataset.line], on = +b.dataset.line === now || l?.some(x => x.on)
      b.classList.toggle('has', !!l); b.classList.toggle('on', !!on)
      if (l) { b.dataset.n = l.map(x => x.n).join('、'); b.setAttribute('aria-description', `已有評語 ${b.dataset.n}`) } else { delete b.dataset.n; b.removeAttribute('aria-description') }
    })
    return
  }
  st.querySelectorAll('.mark').forEach(m => m.remove()); if (viewing()) return
  const pg = slides()[R.page]?.page
  st.insertAdjacentHTML('beforeend', cs().map((c, i) => c.page === pg && c.id !== R.draft?.id ? mark(c.region, c.obj, i + 1, c.id === R.sel) : '').join('') + (R.draft?.region ? mark(R.draft.region, R.draft.obj, '', 1) : ''))
}
function drawEdit(focus) {
  const d = R.draft; if (!$('edit')) return
  $('edit').innerHTML = d ? `<div class="c on"><strong>${d.page ? 'P' + d.page + ' ' : ''}${esc(d.object)}</strong><div class="row">${KINDS.map(k => `<button data-kind="${k}" aria-pressed="${d.kind === k}">${k}</button>`).join('')}</div><textarea id="ct" data-k="${d.k}" aria-label="評語" placeholder="${d.kind ? '補充說明（選填）' : '選一個選項，或寫下要怎麼改'}">${esc(d.text)}</textarea><div class="row"><button class="go" data-a="keep">存成評語</button><button data-a="drop">取消</button></div><p class="dim">${MOD}+Enter 存成評語，Esc 先收起</p></div>` : ''
  if (d && focus) $('ct').focus()
}
/** 送出的評語在目前檔案的哪一頁。舊版的紀錄沒有當時的內容，仍用頁碼。 */
function where(last, page) {
  const sl = slides(), link = (i, t = '') => `<button class="link" data-goto="${i}">P${page}</button>${t}`
  if (!last.pages?.length) { const i = sl.findIndex(s => s.page === page); return i < 0 ? `P${page}` : link(i) }
  if (!sl.length) return `P${page}`
  const { of } = memo('sent', [R.target, last.at, R.key, sl.length].join('|'), () => pages.pair(last.pages, pages.note(sl))), i = of.indexOf(last.pages.findIndex(x => x.page === page))
  return i < 0 ? `P${page}（這一頁已不在）` : link(i, sl[i].page === page ? '' : `（現在是 P${sl[i].page}）`)
}
function drawList() {
  if (!$('list')) return
  const ver = viewing()
  if (ver) {
    $('list').innerHTML = `<div class="c on"><strong>第 ${ver.n} 版</strong><span class="dim">${when(ver.at)}</span><p>${esc(ver.label)}</p>${ver.kept ? `<span class="dim">${esc(ver.kept)}</span>` : ''}</div>${ver.notes ? `<div class="card"><h3>這一版依這些評語修改</h3>${noteList(ver.notes)}</div>` : ''}`
    $('done').innerHTML = `<button class="go" data-a="current">回到目前版本</button><button data-a="restore" ${S.deck.running ? 'disabled' : ''}>還原成這一版</button><p class="dim">還原前會先存下目前的內容，之後可以再換回來。</p>`
    return
  }
  const l = cs(), a = answered(), p = S.deck.pending, run = S.deck.running, own = p?.type === 'review' && (p.pptx || p.stage) === R.target
  const parked = es().filter(x => x.k !== R.draft?.k), last = S.deck.drafts['l:' + R.target], rest = others()
  const at = c => (c.page ? 'P' + c.page + ' ' : '') + esc(c.object) + (c.kind ? '，' + esc(c.kind) : '')
  $('list').innerHTML = parked.map(c => `<div class="c"><span class="dim"><em>沒寫完</em> ${at(c)}</span>${c.text ? `<p>${esc(c.text)}</p>` : ''}<div class="row"><button data-resume="${c.k}">繼續寫</button><button data-toss="${c.k}">刪除</button></div></div>`).join('')
    + (l.map((c, i) => `<div class="c ${c.id === R.sel ? 'on' : ''}"><span class="dim">${i + 1}．${at(c)}</span>${c.text ? `<p>${esc(c.text)}</p>` : ''}<div class="row"><button data-see="${c.id}">查看</button><button data-edit="${c.id}">修改</button><button data-rm="${c.id}">刪除</button></div></div>`).join('') || (p?.questions?.length || parked.length ? '' : '<p class="dim">還沒有評語。</p>'))
    + (last ? `<details class="card" id="last" ${R.lastOpen ? 'open' : ''}><summary>${when(last.at)} 送出的評語（${last.list.length} 則）</summary><ol>${last.list.map(c => `<li>${c.page ? where(last, c.page) + ' ' : ''}${esc(c.object)}：${esc([c.kind, c.text].filter(Boolean).join('，'))}</li>`).join('')}</ol></details>` : '')
  const paged = R.target && !LINES[R.target], sl = paged ? slides() : [], un = sl.filter(s => !seenState(s).seen).length, un2 = sl.filter(s => { const x = seenState(s); return !x.seen && x.changed }).length
  const ghost = R.target === 'ghostdeck', ok = S.deck.files.approval === 'valid', label = ghost ? '核准 ghost deck' : own ? (stage() === 'final' ? '同意完稿' + (a ? '，並送出回答' : '') : a ? '同意，並送出回答' : '同意，繼續下一步') : ''
  const isAsk = p?.type === 'questions', miss = isAsk || own ? missing() : 0, d = R.data[shown()]
  const stop = run ? 'AI 執行中。' : R.wait ? 'AI 有新的內容，請先按上方的「查看」。' : R.draft ? '有一則評語正在寫，請先存成評語或取消。' : l.length ? '有評語還沒送出。' : parked.length ? `有 ${parked.length} 則評語沒寫完。` : ghost && a ? '有回答還沒送出。' : own && miss ? `還有 ${miss} 題必填沒有回答。`
    : S.deck.alerts.some(x => x.name === R.target && !['moved', 'overwritten', 'source'].includes(x.kind)) ? '這份 pptx 在核准前被改寫，請先處理上方的提醒。'
    : paged && !sl.length ? (d?.loading ? '投影片畫面還沒產生好。' : '讀不到這份檔案，不能同意。') : R.key !== nowKey() ? '檔案有更新，正在重新載入。' : un ? `還有 ${un} 頁未看${un2 ? `，其中 ${un2} 頁有修改或新增` : ''}。` : ''
  const todo = sl.flatMap(s => s.marks.filter(m => m.kind === 'todo').map(m => ({ ...m, page: s.page }))), todoBox = todo.length && (own || ghost) ? `<details class="warn issues" id="todo" ${R.todoOpen ? 'open' : ''}><summary>還有 ${todo.length} 處「待補」：${[...new Set(todo.map(x => 'P' + x.page))].slice(0, 8).join('、')}${new Set(todo.map(x => x.page)).size > 8 ? ' 等' : ''}</summary>${issueList(todo, R.target)}</details>` : ''
  const why = stop || (ghost ? (todo.length ? '「待補」核准後會照樣標示。' : '核准後才會開始產生 pptx。') : a ? '同意會進入下一步。另一個按鈕會請 AI 修改，再請你審一次。' : '')
  const names = rest.map(x => `${esc(nameOf(x.target))} ${x.n + x.u} 則${x.n ? x.u ? `（${x.u} 則沒寫完）` : '' : '（沒寫完）'}`).join('、'), sendable = rest.some(x => x.n)
  if (R.sure && !stop && label && rest.length) {
    $('done').innerHTML = `<strong>其他文件還有評語沒送給 AI</strong><p>${names}</p>${sendable ? '<button class="go" data-a="submitAll">先送出評語，這次不同意</button>' : ''}<button data-a="approve">先不送，照樣${ghost ? '核准' : '同意'}</button><button class="link" data-a="unsure">取消</button><p class="dim">不送的評語會留在清單裡。</p>`
    return
  }
  // 主要按鈕是現在該按的那一個：可以同意時是同意，有評語要送時是送出
  if (!S.deck.started) {
    const n = unsent().reduce((k, x) => k + x.n, 0)
    $('done').innerHTML = `<p>${n ? `已存 ${n} 則評語，按「開始」時會和任務說明一起送出。` : '現在寫的評語會先存著，按「開始」時和任務說明一起送出。'}</p><button class="go" data-a="tostart">前往填寫任務說明</button>`
    return
  }
  const parts = [a?.n && ` ${a.n} 題回答`, a?.extra && '補充說明', l.length && ` ${l.length} 則評語`].filter(Boolean).join('、'), can = label && !(ghost && ok) && !stop, any = l.length || a
  const text = isAsk && miss ? `還有 ${miss} 題必填` : !any ? (p?.questions?.length ? '沒有待送出的回答或評語' : '沒有待送出的評語') : isAsk ? '送出' + parts : can ? '先不同意，請 AI 依回答修改' : `送出${parts}，請 AI 修改`
  const submitBtn = any || !label ? `<button class="${can ? '' : 'go'}" data-a="submit" ${any && !R.draft && !(isAsk && miss) ? '' : 'disabled'}>${text}</button>` : ''
  const approveBtn = !label ? '' : ghost && ok ? `<strong>已核准</strong><p class="dim">${S.deck.approvedAt ? when(S.deck.approvedAt) + '，' : ''}由你在這個應用核准。</p>` : `<button class="${can || !any ? 'go' : ''}" data-a="approve" ${stop ? 'disabled' : ''}>${label}</button><p class="dim">${why}</p>`
  const stale = (isDeck() || own) && !ghost && ['template', 'final'].includes(p?.stage) && S.deck.files.approval !== 'valid' ? `<div class="warn"><strong>${S.deck.files.approval === 'stale' ? 'ghost deck 核准後有變更，核准已失效。' : 'ghost deck 還沒有核准。'}</strong><p>這份 pptx 和目前的 ghost deck 可能不一致。建議先看過 ghost deck 並重新核准。</p><button data-a="toghost">前往 ghost deck</button></div>` : ''
  if ($('todo')) R.todoOpen = $('todo').open
  $('done').innerHTML = `${todoBox}${stale}${can ? approveBtn + submitBtn : submitBtn}${isAsk ? '<p class="dim">沒有回答的題目會標為「待補」。</p>' : ''}${rest.length ? `<p class="err">其他文件還有評語沒送出：${names}</p>${sendable ? `<button data-a="submitAll" ${R.draft || (isAsk && miss) ? 'disabled' : ''}>全部一起送出</button>` : ''}` : ''}${!can && label ? approveBtn : ''}${!label && R.draft ? '<p class="dim">有一則評語正在寫，請先存成評語或取消。</p>' : ''}${ghost && S.deck.files.approval === 'stale' ? `<p class="err">核准後內容有變更，需要重新核准。</p><p class="pre dim">${esc(S.deck.files.changes)}</p>` : ''}${ghost && !ok && S.deck.files.foreign ? '<p class="err">資料夾裡有一份核准紀錄，但不是你在這個應用按下的，不採用。請看過後核准。</p>' : ''}`
}
function begin(d) { if (viewing()) { say('這是舊版，只能查看。要寫評語請回到目前版本。'); return } 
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

// ---- 主畫面的點擊 ----
$('main').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return
  const d = b.dataset
  if (b.closest('.pages') && d.page) { move({ target: R.target, ver: R.ver, page: +d.page }); drawReview() }
  else if (d.open) openDeck(d.open)
  else if (d.relocate) relocate(d.relocate)
  else if (d.dropfile) { if (await update('dropFile', d.dropfile)) drawChat() }
  else if (d.forget) {
    const how = await choose('從清單移除這份簡報？', '<p>簡報資料夾和裡面的檔案都會留著，包括 .deck 裡的問答、評語與舊版。</p><p>這台電腦上另外存有 AI 對話、草稿與核准紀錄。保留時，重新開啟資料夾就能接續；刪除後無法復原。</p>', [['keep', '只從清單移除', 1], ['wipe', '移除，並刪除這台電腦上的紀錄']])
    if (how) update('deckForget', { dir: d.forget, wipe: how === 'wipe' })
  }
  else if (d.mode) { form.mode = d.mode; drawSettings() }
  else if (d.v !== undefined) setAnswer(b.closest('[data-q]'), d.v)
  else if (d.target) { move({ target: d.target }); drawReview() }
  else if (d.line) begin({ line: +d.line, object: lineName(b) })
  else if (d.el) { if (moved) return; const s = slides()[R.page], x = s.shapes[d.el]; begin({ page: s.page, region: x.box, obj: 1, object: label(x), objectId: x.id }) }
  else if (d.kind) { sync(); R.draft.kind = R.draft.kind === d.kind ? '' : d.kind; drawEdit(true); sync() }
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
  if (e.target.id === 'cmpver') { R.cmp = +e.target.value; e.target.blur(); drawReview() }
  if (e.target.id === 'ver') { leave(); R.cmp = 0; R.ver = +e.target.value; R.land = !R.ver; e.target.blur(); drawReview() } })
$('main').addEventListener('input', e => { if (e.target.id === 'ct') { sync(); return }
  if (e.target.id === 'reply') { ans.v._reply = e.target.value; draft(ans.id, ans.v); drawList(); return }
  const c = e.target.closest('[data-q]'); if (c) setAnswer(c, e.target.value, true) })
/** 存完或收起評語後，焦點回到剛才評論的地方，可以接著用鍵盤操作。 */
function refocus(c) {
  const i = c.obj ? slides()[R.page]?.shapes.findIndex(x => label(x) === c.object && x.id === c.objectId) : -1
  const el = LINES[R.target] ? document.querySelector(`[data-line="${lineOf(c)}"]`) : document.querySelector(i >= 0 ? `[data-el="${i}"]` : '.pages [aria-current=true]')
  el?.focus({ preventScroll: true })
}
addEventListener('keydown', e => {
  if (e.isComposing || view !== 'review' || $('dlg').open || $('permit').contains(e.target)) return
  if (e.target.id === 'ct' || (R.draft && $('edit')?.contains(e.target))) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); actions.keep() }
    else if (e.key === 'Escape') { e.preventDefault(); const d = R.draft; sync(); const kept = filled(d); leave(); document.activeElement?.blur(); render(); refocus(d); if (kept) say('已收起，寫到一半的內容留在清單裡。') }
    return
  }
  const n = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key], pages = [...document.querySelectorAll('.pages button')]
  if (!n || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !pages.length || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return
  e.preventDefault(); const to = R.page + n; if (to < 0 || to >= pages.length) return
  move({ target: R.target, ver: R.ver, page: to }); drawReview(); document.querySelector('.pages [aria-current=true]')?.focus({ preventScroll: true })
})
const actions = {
  settings: () => go('settings'),
  pick: () => update('deckPick'),
  review: () => { move({ target: unsent()[0]?.target }); go('review') },
  pending: () => go(pendingView(S.deck.pending)),
  async files() { const n = await act('pickFiles'); if (n?.names.length) { const t = S.deck.drafts.task || {}; draft('task', { text: $('task').value, files: [...new Set([...(t.files || []), ...n.names])], copied: [...(t.copied || []), ...n.copied] }) } drawChat() },
  plain(b) { form.plainOk = b.dataset.base; if (b.dataset.then === 'save') $('conn').requestSubmit(); else document.querySelector('[data-a=test]').click() },
  async test(b) {
    b.disabled = true; delete $('result').dataset.ok; $('result').className = ''; $('result').textContent = '測試中'
    const r = await act('settingsTest', form); b.disabled = false; if (!$('result')) return
    if (!r) { $('result').textContent = ''; return }
    if (r.confirm) { plain(r, 'test'); return }
    if (r.auth && form.mode === 'gateway') { form.auth = r.auth; if ($('f-auth')) $('f-auth').value = r.auth }
    $('result').className = r.ok ? '' : 'err'; $('result').textContent = r.message + (r.warning ? ' ' + r.warning : '')
    if (!r.ok) return
    $('result').dataset.ok = 1
    if (dirty()) $('result').insertAdjacentHTML('beforeend', '<br><strong>這份設定還沒儲存。</strong><span class="row"><button class="go">儲存這份設定</button></span>')
  },
  async clear() { if (await update('settingsClear')) { form = null; drawSettings() } },
  async ca() { if (await update('pickCa')) drawSettings() },
  async recheck() { env = null; $('env').innerHTML = '<p class="dim">檢查中</p>'; drawEnv() },
  async install(b) { b.disabled = true; b.textContent = '安裝中，約需幾分鐘'; const r = await act('envInstall'); if (r) env = r; drawEnv() },
  nextdiff() { const l = R.diffs || []; if (!l.length) { say('兩版內容相同'); return } move({ target: R.target, page: l.find(i => i > R.page) ?? l[0] }); drawReview() },
  compare() { leave(); R.cmp = R.cmp ? 0 : R.ver || older().n; R.ver = 0; R.land = true; drawReview() },
  current: () => { R.ver = 0; drawReview() },
  async restore(b) { const n = +b.dataset.n || R.ver, s = await act('restore', { name: FILE[R.target] || R.target, key: R.target, n }); if (s) { R.ver = 0; take(s); say(`已還原成第 ${n} 版的內容`) } },
  archive: () => update('archive', R.target),
  async openpptx(b) {
    if (S.deck.running && !await choose('AI 正在執行，可能會改到這份檔案', '<p>可以先開啟來看。要修改的話，請等這一輪結束再改並存檔，避免被 AI 的修改蓋掉。</p>', [['go', '仍要開啟', 1]])) return
    act('openFile', b.dataset.pptx || shown())
  },
  async exportpptx(b) {
    const rel = b.dataset.pptx || shown(), made = S.deck.delivery?.path; let r = await act('exportPptx', { rel })
    if (r?.issues) {
      const swap = r.issues.some(x => x.kind === 'ref') && rel === S.deck.final && made && made !== rel
      const how = await choose('這份 pptx 還有沒處理的內容', `<div class="scroll issues">${issueList(r.issues)}</div>${swap ? `<p>頁碼代碼在「${esc(made)}」裡已經換成實際頁碼。</p>` : ''}`, [...(swap ? [['made', '改匯出製作版', 1]] : []), ['sure', '仍要匯出', !swap]])
      if (!how) return
      if (how === 'made') return actions.exportpptx({ dataset: { pptx: made } })
      r = await act('exportPptx', { rel, sure: true })
    }
    if (r?.to) say('已匯出到 ' + r.to)
  },
  remake: () => update('remake'),
  keepmade: () => update('remake', 'keep'),
  tostart: () => go('chat'),
  toghost() { move({ target: 'ghostdeck' }); drawReview() },
  async keep() {
    sync(); const d = R.draft; if (!filled(d)) { say('請選一個選項，或寫下評語'); return }
    await R.shot; const { k, ...c } = { ...d, text: d.text.trim() }, l = cs()
    if (c.id && l.some(x => x.id === c.id)) setCs(l.map(x => (x.id === c.id ? c : x))); else { c.id = Math.max(0, ...l.map(x => x.id)) + 1; setCs([...l, c]) }
    dropEs(k); R.sel = c.id; R.draft = null; document.activeElement?.blur(); render(); refocus(c)
  },
  drop() { const d = R.draft; R.draft = null; dropEs(d.k); document.activeElement?.blur(); render(); refocus(d) },
  submit: () => submit([R.target]),
  submitAll: () => submit([R.target, ...others().map(x => x.target)]),
  unsure() { R.sure = false; drawList() },
  async approve(b) {
    if (others().length && !R.sure) { R.sure = true; drawList(); return }
    const todo = stage() === 'final' && R.target !== 'ghostdeck' ? slides().flatMap(s => s.marks.filter(m => m.kind === 'todo').map(m => ({ ...m, page: s.page }))) : []
    if (todo.length && !await choose('完稿還有「待補」，要照樣同意嗎？', `<div class="scroll issues">${issueList(todo)}</div><p>同意後仍可以在 PowerPoint 補上，或再請 AI 修改。</p>`, [['go', '照樣同意', 1]])) return
    b.disabled = true; R.sure = false
    const s = await act('approve', { target: R.target === 'ghostdeck' ? 'ghostdeck' : stage(), shown: R.key, review: answered()?.send })
    if (s) { ans = noAns(); take(s); go('chat') } else { await update('state'); drawReview() }
  },
}
const groupsOf = l => l.map(t => ({ target: FILE[t] || t || '', key: 'c:' + t, comments: S.deck.drafts['c:' + t] || [] }))
async function submit(targets) {
  if (busy) return; busy = true
  try {
    const a = answered(); R.sure = false
    await ask('comments', { groups: groupsOf(targets), review: a?.send })
    for (const t of targets) delete S.deck.drafts['c:' + t]
    if (a) { delete S.deck.drafts[ans.id]; ans = noAns() }
    go('chat')
  } catch { /* 已顯示錯誤 */ } finally { busy = false }
}
ask('state').then(s => { S = s; view = s.settings.hasKey ? 'home' : 'settings'; render() })
