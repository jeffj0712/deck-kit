'use strict'
const api = window.deck
const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')
let S = null, view = 'home', sayTimer, env = null
let taskFiles = [], busy = false
const seen = {} // 這次開啟期間看過的頁面：{ 審閱對象: Set }
let R = { target: null, page: 0, data: {}, draft: null, sel: 0, mtime: {} }

function say(t) { $('say').textContent = t; clearTimeout(sayTimer); sayTimer = setTimeout(() => { $('say').textContent = '' }, 5000) }
async function ask(name, arg) {
  const r = await api[name](arg)
  if (r.error) { say(r.error); throw new Error(r.error) }
  return r.ok
}
const act = (name, arg) => ask(name, arg).catch(() => undefined)
async function update(name, arg) { const s = await act(name, arg); if (s) take(s); return s }

// ---- 狀態更新 ----
function take(s) {
  const old = S?.deck; S = s
  const d = s.deck
  if (!d && !['home', 'settings'].includes(view)) view = 'home'
  if (d && old?.dir !== d.dir) { R = { target: null, page: 0, data: {}, draft: null, sel: 0, mtime: {} }; view = d.pending ? pendingView(d.pending) : 'chat' }
  else if (d?.pending && old?.pending?.id !== d.pending.id) view = pendingView(d.pending)
  render(old && d && old.dir === d.dir)
}
const pendingView = p => { if (p.type === 'review') { R.target = p.pptx || p.stage; R.ver = 0; R.page = 0; R.draft = null } else { R.ver = 0; R.draft = null } return 'review' }
api.onChange(take)

function render(soft) {
  drawHead(); drawPermit()
  // 使用者正在輸入時不重畫主畫面，避免打到一半的字不見
  const a = document.activeElement
  if (soft && $('main').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && $('main').dataset.view === view) { if (view === 'chat') drawLog(); return }
  $('main').dataset.view = view
  ;({ home: drawHome, settings: drawSettings, chat: drawChat, review: drawReview, qa: drawQA })[view]()
}
const go = v => { document.activeElement?.blur(); view = v; render() }

function drawHead() {
  const d = S.deck, tab = (v, t, n) => `<button data-view="${v}" ${view === v ? 'aria-current="page"' : ''}>${t}${n ? `<b>${n}</b>` : ''}</button>`
  $('head').innerHTML = `<div class="top"><h1>${d ? esc(d.name) : '簡報審稿台'}</h1>
    ${d ? `<span class="dim">${d.running ? 'AI 執行中' + (d.queued ? `，還有 ${d.queued} 則待送` : '') : d.pending ? '等你處理' : '閒置'}${d.cost ? `，估計用量 US$${d.cost.toFixed(2)}` : ''}</span>${d.running ? '<button data-do="stop">停止</button>' : ''}<button data-do="folder">開啟資料夾</button>` : ''}</div>
    <nav>${tab('home', '簡報清單')}${d ? tab('chat', '進度與對話') + tab('review', '回答與審稿', d.pending ? d.pending.type === 'review' ? '待審' : d.pending.questions.length + ' 題' : '') + tab('qa', '問答紀錄') : ''}${tab('settings', '連線設定', S.settings.hasKey ? 0 : '!')}</nav>`
}
$('head').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return
  if (b.dataset.view) go(b.dataset.view)
  else if (b.dataset.do === 'stop') act('stop')
  else if (b.dataset.do === 'folder') act('openFile', '.')
}

function drawPermit() {
  const p = S.deck?.permissions[0]
  if ($('permit').dataset.id === (p?.id || '')) return
  $('permit').dataset.id = p?.id || ''
  $('permit').innerHTML = p ? `<strong>AI 想要${p.shell ? '執行指令' : '使用 ' + esc(p.tool)}</strong>${p.why ? `<span>${esc(p.why)}</span>` : ''}<pre>${esc(p.detail)}</pre>
    <div class="row"><button class="go" data-ok="1">同意</button>${p.shell ? '<button data-ok="2">這次開啟期間都同意</button>' : ''}<button data-ok="0">不同意</button></div>` : ''
}
$('permit').onclick = e => { const v = e.target.dataset.ok; if (v) act('permit', { id: $('permit').dataset.id, ok: v !== '0', all: v === '2' }) }

// ---- 簡報清單 ----
function drawHome() {
  $('main').innerHTML = `<div class="grid narrow">${S.settings.hasKey ? '' : '<div class="card row"><span>開始前，請先設定 AI 的連線方式。</span><button class="go" data-a="settings">前往連線設定</button></div>'}
    <form class="card grid" id="new"><h2>新的簡報</h2><label>名稱<input id="name" placeholder="例如：徵審改善" maxlength="80" required></label><div class="row"><button class="go">選擇存放位置並建立</button><button type="button" data-a="pick">開啟既有資料夾</button></div></form>
    <div class="card grid"><h2>最近的簡報</h2>${S.recent.map(r => `<div class="split"><button class="link" data-open="${esc(r.dir)}" ${r.exists ? '' : 'disabled'}>${esc(r.name)}</button><span class="dim pre">${esc(r.dir)}${r.exists ? '' : '（找不到）'}</span><button class="link" data-forget="${esc(r.dir)}">從清單移除</button></div>`).join('') || '<p class="dim">還沒有簡報。</p>'}</div></div>`
  $('new').onsubmit = e => { e.preventDefault(); update('deckCreate', { name: $('name').value }).then(s => s && go('chat')) }
}

// ---- 連線設定 ----
let form = null
function drawSettings() {
  const s = S.settings; form ||= { mode: s.mode, baseUrl: s.baseUrl, model: s.model, auth: s.auth, apiKey: '' }
  const gw = form.mode === 'gateway'
  $('main').innerHTML = `<div class="grid narrow"><form class="card grid" id="conn"><h2>AI 連線方式</h2>
    <div class="row" role="group" aria-label="連線方式"><button type="button" data-mode="anthropic" aria-pressed="${!gw}">Claude 官方 API</button><button type="button" data-mode="gateway" aria-pressed="${gw}">公司提供的 API</button></div>
    ${gw ? `<label>base_url<input id="f-baseUrl" value="${esc(form.baseUrl)}" placeholder="https://ai.example.com" spellcheck="false" autocomplete="off"><span class="dim">貼上公司給的網址即可，結尾有沒有 /v1 都可以。端點需支援 Claude 格式（/v1/messages）。</span></label>` : '<p class="dim">到 Claude Console 建立 API key。費用依用量計算，和 Claude 訂閱方案分開。</p>'}
    <label>API key<input id="f-apiKey" type="password" value="${esc(form.apiKey)}" placeholder="${s.hasKey ? '已儲存，留空表示不變更' : ''}" spellcheck="false" autocomplete="off"><span class="dim">${s.canEncrypt ? '加密後存在這台電腦，加密金鑰由作業系統保管。' : '這台電腦沒有可用的憑證庫，金鑰只保留到關閉應用為止。'}</span></label>
    <label>模型名稱${gw ? '' : '（選填）'}<input id="f-model" value="${esc(form.model)}" placeholder="${gw ? '公司提供的模型名稱' : '留空使用預設'}" spellcheck="false" autocomplete="off"></label>
    ${gw ? `<label>金鑰標頭<select id="f-auth"><option value="bearer" ${form.auth === 'bearer' ? 'selected' : ''}>Authorization: Bearer</option><option value="x-api-key" ${form.auth === 'x-api-key' ? 'selected' : ''}>x-api-key</option></select><span class="dim">不確定就按「測試連線」，會自動判斷。</span></label>
    <div class="row"><button type="button" data-a="ca">選擇公司根憑證</button><span class="dim pre">${s.caFile ? esc(s.caFile) : '選填。出現憑證錯誤時才需要。'}</span></div>` : ''}
    <div class="row"><button type="button" data-a="test">測試連線</button><button class="go">儲存</button>${s.keySaved ? '<button type="button" data-a="clear">刪除已存的金鑰</button>' : ''}</div><p id="result" role="status"></p></form>
    <div class="card grid"><h2>電腦環境</h2><div id="env" class="grid"><p class="dim">檢查中</p></div></div></div>`
  for (const k of ['baseUrl', 'apiKey', 'model', 'auth']) { const el = $('f-' + k); if (el) el.oninput = () => { form[k] = el.value } }
  $('conn').onsubmit = async e => { e.preventDefault(); if (await update('settingsSave', form)) { form = null; document.activeElement?.blur(); drawSettings(); say('已儲存') } }
  drawEnv()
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
    $('main').innerHTML = `<form class="card grid narrow" id="begin"><h2>要做什麼簡報？</h2>${d.files?.brief ? '<p class="dim">這個資料夾已有簡報檔案，AI 會從目前的進度接著做。</p>' : ''}<label>任務說明<textarea id="task" placeholder="例如：把 FSD 做成給處長看的簡報，希望核准線上補件方案" required></textarea></label>
      <div class="row"><button type="button" data-a="files">加入素材檔案</button><span class="dim">${taskFiles.map(esc).join('、') || '檔案會複製到簡報資料夾'}</span></div><div><button class="go" ${S.settings.hasKey ? '' : 'disabled'}>開始</button>${S.settings.hasKey ? '' : ' <span class="err">請先完成連線設定</span>'}</div></form>`
    $('begin').onsubmit = e => { e.preventDefault(); act('start', { task: $('task').value, files: taskFiles }).then(() => { taskFiles = [] }); document.activeElement?.blur() }
    return
  }
  $('main').innerHTML = '<div class="chat"><div class="scroll" id="scroll"><div class="log" id="log"></div></div><form id="chat"><textarea id="msg" rows="1" aria-label="訊息" placeholder="給 AI 的補充說明"></textarea><button class="go">送出</button></form></div>'
  $('chat').onsubmit = e => { e.preventDefault(); const t = $('msg').value.trim(); if (t) ask('send', t).then(() => { $('msg').value = '' }, () => {}) }
  $('msg').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('chat').requestSubmit() } }
  drawLog(true)
}
function drawLog(force) {
  const sc = $('scroll'); if (!sc) return
  const end = force || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60, d = S.deck
  $('log').innerHTML = d.log.map(l => `<div class="${esc(l.kind)}${l.kind === 'ai' ? ' md' : ''}">${l.kind === 'ai' ? md.block(l.text) : esc(l.text)}</div>`).join('') + (d.running ? '<div class="info">AI 正在處理</div>' : d.pending ? `<div class="row"><button class="go" data-a="pending">${d.pending.type === 'questions' ? '前往回答問題' : '前往審稿'}</button></div>` : '')
  if (end) sc.scrollTop = sc.scrollHeight
}

// ---- 逐題回答 ----
let ans = { id: null, v: {} }
const loadAns = p => { if (ans.id !== p.id) ans = { id: p.id, v: { ...(S.deck.drafts[p.id] || {}) } } }
const hasAns = q => { const v = ans.v[q.id]; return Array.isArray(v) ? v.length > 0 : !!v }
function questionCard(q, i, skip) {
  const v = ans.v[q.id], opts = [...(q.options || []), ...(skip ? ['待補'] : [])]
  const own = (Array.isArray(v) ? v : [v]).find(x => x && !opts.includes(x)) || ''
  return `<div class="card grid" data-q="${i}"><div class="split"><h3 id="q${i}">${md.inline(q.question)}</h3><span class="tag"></span></div>${q.basis ? `<div class="dim md">${md.block(q.basis)}</div>` : ''}
    ${opts.length ? `<div class="row" role="group" aria-labelledby="q${i}">${opts.map(o => `<button data-v="${esc(o)}">${o === '待補' ? '先標待補' : md.inline(o, { links: false })}</button>`).join('')}</div>` : ''}<textarea rows="1" aria-label="自己寫：${esc(q.question)}" placeholder="${q.multi ? '可複選，也可以自己寫' : opts.length ? '或自己寫答案' : '寫下你的回答'}">${esc(own)}</textarea></div>`
}
function markQ() {
  const p = S.deck.pending, has = hasAns; if (!p?.questions) return
  document.querySelectorAll('[data-q]').forEach(c => {
    const q = p.questions[c.dataset.q], v = ans.v[q.id], t = c.querySelector('.tag')
    t.textContent = has(q) ? (v === '待補' ? '待補' : '已回答') : q.required ? '必填' : '選填'; t.className = 'tag' + (!has(q) && q.required ? ' must' : '')
    c.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', Array.isArray(v) ? v.includes(b.dataset.v) : v === b.dataset.v))
  })
  if ($('qn')) $('qn').textContent = `已回答 ${p.questions.filter(has).length} / ${p.questions.length} 題`
  drawList()
}
function setAnswer(card, v, fromText) {
  const p = S.deck.pending, q = p.questions[card.dataset.q], old = ans.v[q.id]
  if (q.multi && v !== '待補') {
    const opts = (Array.isArray(old) ? old : []).filter(x => q.options?.includes(x)), text = card.querySelector('textarea').value.trim()
    if (!fromText) { const i = opts.indexOf(v); i < 0 ? opts.push(v) : opts.splice(i, 1) }
    ans.v[q.id] = [...opts, ...(text ? [text] : [])]
  } else {
    if (!fromText) card.querySelector('textarea').value = ''
    ans.v[q.id] = !fromText && old === v ? '' : v
  }
  act('draft', { key: p.id, value: ans.v }); markQ()
}

// ---- 問答紀錄 ----
function drawQA() {
  const l = [...S.deck.qa].reverse()
  $('main').innerHTML = `<div class="grid narrow">${l.map(e => `<section class="card grid"><div class="split"><h3>${md.inline([e.stage, e.title].filter(Boolean).join('：'))}</h3><span class="dim">${when(e.at)}</span></div>${e.agreed ? `<p class="dim">同時同意了${esc(e.agreed)}</p>` : ''}
    <dl>${e.items.map(i => `<dt>${md.inline(i.q)}</dt><dd class="pre ${i.a ? '' : 'dim'}">${esc(i.a || '沒有回答')}</dd>`).join('')}${e.extra ? `<dt>其他補充</dt><dd class="pre">${esc(e.extra)}</dd>` : ''}</dl></section>`).join('') || '<div class="card">還沒有問答紀錄。回答過的問題會依時間列在這裡。</div>'}</div>`
}

// ---- 回答與審稿 ----
const KINDS = ['改文字', '換圖表', '數字有誤', '補資料', '調整版面', '移到附錄', '刪除']
const cs = () => S.deck.drafts['c:' + R.target] || []
function setCs(v) { S.deck.drafts['c:' + R.target] = v; act('draft', { key: 'c:' + R.target, value: v }) }
/** 目前檔案的版本清單；R.ver 是正在查看的舊版編號，0 代表目前的檔案。 */
const versions = () => S.deck.versions?.[R.target] || []
const viewing = () => versions().find(v => v.n === R.ver) || null
const shown = () => viewing()?.path || R.target
const isDeck = () => /\.pptx$/i.test(R.target)
const stage = () => S.deck.pending?.type === 'review' ? S.deck.pending.stage : null
const LINES = { brief: 'Brief', storyline: '故事線' } // 以文字逐行顯示的檔案
function targets() {
  const f = S.deck.files || {}
  return [...(f.brief ? [['brief', 'Brief']] : []), ...(f.storyline ? [['storyline', '故事線']] : []), ...(f.pages?.length ? [['ghostdeck', 'Ghost deck']] : []), ...(f.pptx || []).map(p => [p.path, p.path])]
}
function slides() {
  if (R.target === 'ghostdeck') return S.deck.files.pages.map(p => {
    const c = p.chart && !/^無/.test(p.chart), sh = [{ name: '標題', cls: 'title', text: p.title, box: [5, 7, 90, 15] }]
    if (c) sh.push({ name: '圖表', cls: 'chart', text: p.chart, box: [5, 27, 50, 58] })
    const h = Math.min(20, 58 / Math.max(1, p.points.length))
    p.points.forEach((t, i) => sh.push({ name: `支撐點 ${i + 1}`, cls: '', text: t, box: [c ? 59 : 5, 27 + i * h, c ? 36 : 90, h - 2] }))
    sh.push({ name: '資料來源', cls: 'src', text: '資料來源：' + p.source, box: [5, 90, 90, 6] })
    return { page: p.page, title: p.title, tag: p.appendix ? '附錄' : '', shapes: sh, note: p.note }
  })
  const d = R.data[shown()]; if (!d?.slides) return []
  return d.slides.map(s => ({ page: s.page, title: s.shapes.find(x => x.text)?.text || '（無文字）', tag: s.hidden ? '隱藏' : '', image: s.image, shapes: s.shapes.map(x => ({ ...x, cls: s.image ? '' : 'wire' })) }))
}
async function loadDeck() {
  const t = shown(), m = S.deck.files.pptx.find(p => p.path === t)?.mtime
  if (R.data[t] && R.mtime[t] === m) return
  R.data[t] = { loading: true }; R.mtime[t] = m
  R.data[t] = await act('pptx', t) || { failed: true }
  if (seen[t]) seen[t].clear()
  if (view === 'review' && shown() === t) drawReview()
}
/** 目前這組問題已填的回答；沒有填就是 null。miss 是還沒回答的必填題數。 */
function answered() {
  const p = S.deck.pending; if (!p) return null
  loadAns(p)
  const n = (p.questions || []).filter(hasAns).length, extra = !!ans.v._reply?.trim()
  return n || extra ? { n, extra, send: { id: p.id, answers: ans.v } } : null
}
const missing = () => (S.deck.pending?.questions || []).filter(q => q.required && !hasAns(q)).length
/** 每個階段都用同一個面板：AI 的說明、問題、評語、送出。 */
function panel(wide) {
  const p = viewing() ? null : S.deck.pending
  if (p) loadAns(p)
  const n = p?.questions?.length
  return `<aside class="panel ${wide ? 'wide' : ''}"><div class="scroll" id="pscroll"><div id="edit"></div>
    ${p?.note ? `<details class="card" id="note" ${R.shut ? '' : 'open'}><summary>AI 的說明</summary><div class="md">${md.block(p.note)}</div></details>` : ''}
    ${p ? `<section class="asks" aria-label="回答 AI">${n ? `<div class="split"><h3>${md.inline(p.title || '請回答這些問題')}</h3><span class="dim" id="qn"></span></div>` : ''}${(p.questions || []).map((q, i) => questionCard(q, i, p.type === 'questions')).join('')}<label class="card">${n ? '其他補充（選填）' : '回覆 AI（選填）'}<textarea id="reply" rows="1" placeholder="不屬於特定題目或頁面的意見">${esc(ans.v._reply || '')}</textarea></label></section>` : ''}
    <div class="grid" id="list"></div></div><div class="card grid" id="done"></div></aside>`
}
// 重畫會換掉整個畫面：記住捲動位置，換頁後停在原處
function drawReview() {
  const ps = $('pscroll')?.scrollTop || 0, ms = $('main').scrollTop, old = document.querySelector('.pages'), same = old && old.dataset.target === shown()
  const at = same && { top: old.scrollTop, left: old.scrollLeft, main: $('main').scrollTop, focus: old.contains(document.activeElement) }
  if ($('note')) R.shut = !$('note').open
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
  const ts = targets()
  if (!ts.length) {
    const err = S.deck.fileError ? `<p class="card err">讀不到簡報資料夾：${esc(S.deck.fileError)}</p>` : ''
    R.target = null
    $('main').innerHTML = err + (S.deck.pending ? panel(true) : err ? '' : '<div class="card narrow">目前沒有需要回答的問題，也還沒有可以審閱的內容。</div>')
    if (S.deck.pending) { drawList(); markQ() }
    return
  }
  if (!ts.some(t => t[0] === R.target)) { R.target = S.deck.files.pptx?.[0]?.path || ts[ts.length - 1][0]; R.page = 0; R.draft = null }
  if (R.ver && !viewing()) R.ver = 0
  if (isDeck()) loadDeck()
  const ver = viewing()
  // 只直接列出目前這一份 pptx，其餘收進選單
  const files = S.deck.files.pptx, main = files.find(f => f.path === S.deck.pending?.pptx) || files.find(f => !/_AI初稿\.pptx$/i.test(f.path)) || files[0]
  const isMore = t => /\.pptx$/i.test(t[0]) && t[0] !== main?.path, more = ts.filter(isMore), tabs = ts.filter(t => !isMore(t))
  const pick = `<div class="row" style="margin-bottom:14px">${tabs.map(t => `<button data-target="${esc(t[0])}" aria-pressed="${t[0] === R.target}">${esc(t[1])}</button>`).join('')}${more.length ? `<select id="more" aria-label="其他 pptx"><option value="">其他 pptx（${more.length}）</option>${more.map(t => `<option value="${esc(t[0])}" ${t[0] === R.target ? 'selected' : ''}>${esc(t[1])}</option>`).join('')}</select>` : ''}${isDeck() ? '<button data-a="openpptx" class="link">用 PowerPoint 開啟</button>' : ''}${more.some(t => t[0] === R.target) ? '<button data-a="archive" class="link">收進「舊版」資料夾</button>' : ''}${isDeck() ? versionPick() : ''}</div>`
  if (LINES[R.target]) {
    $('main').innerHTML = pick + `<div class="rev text"><div class="lines" id="lines">${S.deck.files[R.target].split(/\r?\n/).map((l, i) => { const x = md.line(l); return x ? `<button data-line="${i}" class="${x.cls}" style="margin-inline-start:${x.indent * 18}px">${x.html}</button>` : '' }).join('')}</div>${panel()}</div>`
  } else {
    const sl = slides(), d = R.data[shown()]
    if (!sl.length) { $('main').innerHTML = pick + `<div class="rev text"><div class="card">${d?.loading ? '正在產生投影片畫面' : '讀不到這份簡報。'}</div>${panel()}</div>`; drawList(); markQ(); return }
    R.page = Math.min(R.page, sl.length - 1); (seen[shown()] ||= new Set()).add(sl[R.page].page)
    const s = sl[R.page]
    $('main').innerHTML = pick + `<div class="rev"><div class="pages" data-target="${esc(shown())}">${sl.map((p, i) => { const n = ver ? 0 : cs().filter(c => c.page === p.page).length; return `<button data-page="${i}" aria-current="${i === R.page}"><b>P${p.page} ${p.tag}<em>${n ? n + ' 則' : ''}</em></b>${esc((R.target === 'ghostdeck' ? md.plain(p.title) : p.title).slice(0, 40))}<span class="dim">${seen[shown()].has(p.page) ? '已看過' : '未看'}</span></button>` }).join('')}</div>
      <div class="grid"><div class="stage" id="stage" style="aspect-ratio:${isDeck() ? d.ratio : 16 / 9}">${s.image ? `<img src="${s.image}" alt="">` : ''}${s.shapes.map((x, i) => `<button class="el ${x.cls}" data-el="${i}" aria-label="評論：${esc(x.name + ' ' + (x.text || ''))}" style="left:${x.box[0]}%;top:${x.box[1]}%;width:${x.box[2]}%;height:${x.box[3]}%">${s.image ? '' : R.target === 'ghostdeck' ? md.inline(x.text || x.name, { links: false }) : esc(x.text || x.name)}</button>`).join('')}</div>
      <p class="dim">${ver ? '這是舊版，只能查看。' : '拖曳圈出區域，或點一下物件，再寫評語。'}${s.note ? '備註：' + md.inline(s.note) : ''}</p>${d?.message ? `<p class="dim">${esc(d.message)}</p>` : ''}</div>${panel()}</div>`
    marks()
  }
  drawEdit(); drawList()
  if (S.deck.pending && !ver) markQ()
}
const when = t => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
function versionPick() {
  const l = versions(); if (!l.length) return ''
  const now = S.deck.files.pptx.find(f => f.path === R.target)
  return `<select id="ver" aria-label="版本紀錄"><option value="0">目前版本${now && Math.abs(now.mtime * 1000 - l[0].mtime) < 1 ? `（第 ${l[0].n} 版）` : '（尚未存成版本）'}</option>${l.map(v => `<option value="${v.n}" ${v.n === R.ver ? 'selected' : ''}>第 ${v.n} 版，${when(v.at)}，${esc(v.label)}${v.kept ? '，' + esc(v.kept) : ''}</option>`).join('')}</select>`
}
const mark = (r, obj, n, on) => `<div class="mark ${obj ? 'obj' : ''} ${on ? 'on' : ''}" style="left:${r[0]}%;top:${r[1]}%;width:${r[2]}%;height:${r[3]}%">${n ? `<span>${n}</span>` : ''}</div>`
function marks() {
  const st = $('stage')
  if (!st) { document.querySelectorAll('[data-line]').forEach(b => b.classList.toggle('on', +b.dataset.line === R.draft?.line || cs().some(c => c.line === +b.dataset.line))); return }
  st.querySelectorAll('.mark').forEach(m => m.remove()); if (viewing()) return
  const pg = slides()[R.page].page
  st.insertAdjacentHTML('beforeend', cs().map((c, i) => c.page === pg && c.id !== R.draft?.id ? mark(c.region, c.obj, i + 1, c.id === R.sel) : '').join('') + (R.draft?.region ? mark(R.draft.region, R.draft.obj, '', 1) : ''))
}
function drawEdit() {
  const d = R.draft; if (!$('edit')) return
  $('edit').innerHTML = d ? `<div class="c on"><strong>${d.page ? 'P' + d.page + ' ' : ''}${esc(d.object)}</strong><div class="row">${KINDS.map(k => `<button data-kind="${k}" aria-pressed="${d.kind === k}">${k}</button>`).join('')}</div><textarea id="ct" aria-label="評語" placeholder="${d.kind ? '補充說明（選填）' : '選一個選項，或寫下要怎麼改'}">${esc(d.text)}</textarea><div class="row"><button class="go" data-a="keep">存成評語</button><button data-a="drop">取消</button></div></div>` : ''
  if (d) $('ct').focus()
}
function drawList() {
  if (!$('list')) return
  const ver = viewing()
  if (ver) {
    $('list').innerHTML = `<div class="c on"><strong>第 ${ver.n} 版</strong><span class="dim">${when(ver.at)}</span><p>${esc(ver.label)}</p>${ver.kept ? `<span class="dim">${esc(ver.kept)}</span>` : ''}</div>`
    $('done').innerHTML = `<button class="go" data-a="current">回到目前版本</button><button data-a="restore" ${S.deck.running ? 'disabled' : ''}>還原成這一版</button><p class="dim">還原前會先存下目前的內容，之後可以再換回來。</p>`
    return
  }
  const l = cs(), a = answered(), p = S.deck.pending, run = S.deck.running, own = p?.type === 'review' && (p.pptx || p.stage) === R.target
  $('list').innerHTML = l.map((c, i) => `<div class="c ${c.id === R.sel ? 'on' : ''}"><span class="dim">${i + 1}．${c.page ? 'P' + c.page + ' ' : ''}${esc(c.object)}${c.kind ? '，' + esc(c.kind) : ''}</span>${c.text ? `<p>${esc(c.text)}</p>` : ''}<div class="row"><button data-see="${c.id}">查看</button><button data-edit="${c.id}">修改</button><button data-rm="${c.id}">刪除</button></div></div>`).join('') || (S.deck.pending?.questions?.length ? '' : '<p class="dim">還沒有評語。</p>')
  const un = !R.target || LINES[R.target] ? 0 : slides().filter(s => !seen[R.target]?.has(s.page)).length
  const ghost = R.target === 'ghostdeck', ok = S.deck.files.approval === 'valid', label = ghost ? '核准 ghost deck' : own ? (a ? '同意，並送出回答' : '同意，繼續下一步') : ''
  const ask = p?.type === 'questions', miss = ask ? missing() : 0
  const why = run ? 'AI 執行中。' : l.length ? '有評語還沒送出。' : ghost && a ? '有回答還沒送出。' : un ? `還有 ${un} 頁未看。` : ghost ? (S.deck.files.todo ? `有 ${S.deck.files.todo} 處「待補」，核准後會照樣標示。` : '核准後才會開始產生 pptx。') : a ? '只送出回答時，AI 會調整後再請你審一次。' : ''
  $('done').innerHTML = `<button class="go" data-a="submit" ${(l.length || a) && !R.draft && !miss ? '' : 'disabled'}>${miss ? `還有 ${miss} 題必填` : l.length || a ? '送出' + [a?.n && ` ${a.n} 題回答`, a?.extra && '補充說明', l.length && ` ${l.length} 則評語`].filter(Boolean).join('、') : p?.questions?.length ? '沒有待送出的回答或評語' : '沒有待送出的評語'}</button>${ask ? '<p class="dim">沒有回答的題目會標為「待補」。</p>' : ''}${label ? (ghost && ok ? '<strong>已核准</strong>' : `<button data-a="approve" ${run || l.length || un || R.draft || (ghost && a) ? 'disabled' : ''}>${label}</button><p class="dim">${why}</p>`) : ''}${ghost && S.deck.files.approval === 'stale' ? `<p class="err">核准後內容有變更，需要重新核准。</p><p class="pre dim">${esc(S.deck.files.changes)}</p>` : ''}`
}
function begin(d) { if (viewing()) { say('這是舊版，只能查看。要寫評語請回到目前版本。'); return } R.draft = { id: 0, kind: '', text: '', ...d }; R.sel = 0; marks(); drawEdit(); drawList() }
function hit(r) {
  let best = null, top = 0
  for (const x of slides()[R.page].shapes) {
    const [a, b, w, h] = x.box, o = Math.max(0, Math.min(r[0] + r[2], a + w) - Math.max(r[0], a)) * Math.max(0, Math.min(r[1] + r[3], b + h) - Math.max(r[1], b))
    const score = Math.max(o / (r[2] * r[3]), o / (w * h || 1)) + (o ? 1 / (1 + w * h) : 0) // 同分時取較小的物件
    if (o && score > top) { top = score; best = x }
  }
  return best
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
  const x = hit(r); begin({ page: slides()[R.page].page, region: r, object: label(x), objectId: x?.id })
})
addEventListener('pointercancel', () => { st = null; if ($('stage')) marks() })

// ---- 主畫面的點擊 ----
$('main').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return
  const d = b.dataset
  if (R.draft && $('ct')) R.draft.text = $('ct').value
  if (b.closest('.pages') && d.page) { R.page = +d.page; R.draft = null; drawReview() }
  else if (d.open) update('deckOpen', d.open)
  else if (d.forget) update('deckForget', d.forget)
  else if (d.mode) { form.mode = d.mode; drawSettings() }
  else if (d.v !== undefined) setAnswer(b.closest('[data-q]'), d.v)
  else if (d.target) { R = { ...R, target: d.target, ver: 0, page: 0, draft: null, sel: 0 }; drawReview() }
  else if (d.line) begin({ line: +d.line, object: LINES[R.target] + '「' + b.textContent.trim().slice(0, 60) + '」' })
  else if (d.el) { if (moved) return; const s = slides()[R.page], x = s.shapes[d.el]; begin({ page: s.page, region: x.box, obj: 1, object: label(x), objectId: x.id }) }
  else if (d.kind) { R.draft.kind = R.draft.kind === d.kind ? '' : d.kind; drawEdit() }
  else if (d.see || d.edit) {
    const c = cs().find(c => c.id === +(d.see || d.edit)); R.sel = c.id; R.draft = d.edit ? { ...c } : null
    if (c.page) R.page = Math.max(0, slides().findIndex(s => s.page === c.page)); drawReview()
  } else if (d.rm) { setCs(cs().filter(c => c.id !== +d.rm)); if (R.draft?.id === +d.rm) R.draft = null; drawReview() }
  else if (d.a) actions[d.a]?.(b)
}
$('main').addEventListener('change', e => { if (e.target.id === 'more' && e.target.value) { const t = e.target.value; e.target.blur(); R = { ...R, target: t, ver: 0, page: 0, draft: null, sel: 0 }; drawReview() }
  if (e.target.id === 'ver') { R.ver = +e.target.value; R.draft = null; e.target.blur(); drawReview() } })
$('main').addEventListener('input', e => { if (e.target.id === 'reply') { const p = S.deck.pending; ans.v._reply = e.target.value; act('draft', { key: p.id, value: ans.v }); drawList(); return }
  const c = e.target.closest('[data-q]'); if (c) setAnswer(c, e.target.value.trim(), true) })
const actions = {
  settings: () => go('settings'),
  pick: () => update('deckPick'),
  pending: () => go(pendingView(S.deck.pending)),
  async files() { const t = $('task').value, n = await act('pickFiles'); if (n) taskFiles = [...new Set([...taskFiles, ...n])]; drawChat(); $('task').value = t },
  async test(b) {
    b.disabled = true; $('result').className = ''; $('result').textContent = '測試中'
    const r = await act('settingsTest', form); b.disabled = false; if (!r || !$('result')) return
    if (r.auth && form.mode === 'gateway') { form.auth = r.auth; if ($('f-auth')) $('f-auth').value = r.auth }
    $('result').className = r.ok ? '' : 'err'; $('result').textContent = r.message + (r.warning ? ' ' + r.warning : '')
  },
  async clear() { if (await update('settingsClear')) { form = null; drawSettings() } },
  async ca() { if (await update('pickCa')) drawSettings() },
  async recheck() { env = null; $('env').innerHTML = '<p class="dim">檢查中</p>'; drawEnv() },
  async install(b) { b.disabled = true; b.textContent = '安裝中，約需幾分鐘'; const r = await act('envInstall'); if (r) env = r; drawEnv() },
  current: () => { R.ver = 0; drawReview() },
  async restore() { const n = R.ver, s = await act('restore', { name: R.target, n }); if (s) { R.ver = 0; take(s); say(`已還原成第 ${n} 版的內容`) } },
  archive: () => update('archive', R.target),
  openpptx: () => act('openFile', shown()),
  async keep() {
    const d = R.draft; d.text = d.text.trim(); if (!d.text && !d.kind) { say('請選一個選項，或寫下評語'); return }
    if (d.region && isDeck()) d.image = await crop(slides()[R.page].image, d.region)
    const l = cs(); if (d.id) setCs(l.map(c => c.id === d.id ? d : c)); else { d.id = Math.max(0, ...l.map(c => c.id)) + 1; setCs([...l, d]) }
    R.sel = d.id; R.draft = null; drawReview()
  },
  drop() { R.draft = null; marks(); drawEdit(); drawList() },
  async submit() {
    if (busy) return; busy = true
    const names = { brief: 'brief.md', storyline: 'storyline.md', ghostdeck: 'ghostdeck.md' }
    try { await ask('comments', { target: names[R.target] || R.target || '', key: 'c:' + R.target, comments: cs(), review: answered()?.send }); delete S.deck.drafts['c:' + R.target]; go('chat') } catch { /* 已顯示錯誤 */ } finally { busy = false }
  },
  async approve(b) {
    b.disabled = true
    const s = await act('approve', { target: R.target === 'ghostdeck' || R.target === 'storyline' ? R.target : stage(), review: answered()?.send })
    if (s) { take(s); go('chat') } else drawList()
  },
}
ask('state').then(s => { S = s; view = s.settings.hasKey ? 'home' : 'settings'; render() })
