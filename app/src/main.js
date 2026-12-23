import { app, BrowserWindow, dialog, ipcMain, net, Notification, safeStorage, shell, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { testConnection, buildEnv, isPlain, normalizeBase, WRAPPER } from './connection.js'
import { Deck, decksInside, rebase, run } from './deck.js'
import { QA } from './qa.js'
import { Delivery } from './delivery.js'
import { message } from './notify.js'
import { LANGS, NAME, T, Msg, Err, List, keep, resolve, show, tablesOf, tr, use } from './i18n.js'
import { Engine, STAGES, keepsAsIs, leftover, answerText, answersMessage, repliesShown, commentsMessage, noteQuestions, reviewReply } from './engine.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const packed = app.isPackaged
const pluginDir = packed ? path.join(process.resourcesPath, 'deck-kit') : path.join(here, '..', '..', 'plugins', 'deck-kit')
const pyDir = packed ? path.join(process.resourcesPath, 'py') : path.join(here, '..', 'py')
app.setName('deck-kit-app')
if (process.env.DECK_APP_DATA) app.setPath('userData', process.env.DECK_APP_DATA)
app.commandLine.appendSwitch('disable-component-update')
if (!app.requestSingleInstanceLock()) app.quit()

const data = (...p) => path.join(app.getPath('userData'), ...p)
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f + '.tmp', JSON.stringify(v), { mode: 0o600 }); fs.renameSync(f + '.tmp', f)
}

// ---- 設定與金鑰 ----
let settings, sessionKey = '' // 系統沒有憑證庫時，金鑰只留在記憶體
const canEncrypt = () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
function getKey() {
  if (sessionKey) return sessionKey
  try { return settings.key ? safeStorage.decryptString(Buffer.from(settings.key, 'base64')) : '' } catch { return '' }
}
const saveSettings = () => writeJson(data('settings.json'), settings)
const publicSettings = () => {
  const { key, ...rest } = settings
  return { ...rest, hasKey: !!getKey(), keySaved: !!key, canEncrypt: canEncrypt() }
}
const venvBin = () => data('python', process.platform === 'win32' ? 'Scripts' : 'bin')
const extraPath = () => [venvBin(), ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [])].filter(p => fs.existsSync(p))
const engineEnv = () => {
  let wrapper
  if (process.platform !== 'win32') {
    wrapper = data('run-command.sh')
    fs.writeFileSync(wrapper, WRAPPER, { mode: 0o755 }); fs.chmodSync(wrapper, 0o755)
  }
  return buildEnv({ ...settings, apiKey: getKey() }, { configDir: data('engine'), extraPath: extraPath(), wrapper })
}
const toolEnv = () => buildEnv({ mode: 'anthropic', apiKey: '' }, { configDir: data('engine'), extraPath: extraPath() })
const cliPath = () => {
  if (!packed) return undefined
  const require = createRequire(import.meta.url), exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
  for (const s of ['', '-musl']) {
    try { return require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${s}/${exe}`).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep) } catch { /* 試下一個 */ }
  }
}

/** 測試與儲存共用的檢查：整理設定，並確認金鑰不會送到別的端點或以明文送出。回傳 { next, key } 或 { confirm }。 */
function checkSettings(s) {
  const mode = s.mode === 'gateway' ? 'gateway' : 'anthropic', key = str(s.apiKey || '').trim()
  const next = { ...settings, mode, model: str(s.model || '', 200).trim(), auth: s.auth === 'x-api-key' ? 'x-api-key' : 'bearer', baseUrl: mode === 'gateway' ? normalizeBase(s.baseUrl) : settings.baseUrl || '' }
  if (!key && (mode !== settings.mode || next.baseUrl !== settings.baseUrl) && getKey()) throw Err`更換連線方式或網址時，請重新填寫 API key。`
  if (/[\r\n]/.test(key)) throw Err`API key 不能換行`
  if (mode === 'gateway' && isPlain(next.baseUrl) && settings.plainOk !== next.baseUrl) {
    if (s.plainOk !== next.baseUrl) return { confirm: next.baseUrl, message: T`${next.baseUrl} 沒有加密（http）。金鑰與簡報內容會以明文傳送，同一個網路上的人可能看得到。請先向公司確認有沒有 https 網址。` }
    next.plainOk = next.baseUrl
  }
  return { next, key }
}

// ---- 開啟中的簡報 ----
// cur 是畫面上的那一份；其他還在執行的留在 decks，切換時不必停止
let win, cur = null
const decks = new Map()
const running = () => [...decks.values()].filter(c => c.engine.running)
const storeFile = dir => data('decks', createHash('sha256').update(dir).digest('hex').slice(0, 24) + '.json')

/** 簡報資料夾裡的識別碼（.deck/app.json），改名或搬移後用來接回紀錄。 */
const idFile = dir => path.join(dir, '.deck', 'app.json')
const readId = dir => { const id = readJson(idFile(dir), {}).id; return /^[\w-]{8,64}$/.test(id || '') ? id : null }
function writeId(dir, id) { try { fs.mkdirSync(path.dirname(idFile(dir)), { recursive: true }); fs.writeFileSync(idFile(dir), JSON.stringify({ id })) } catch { /* 唯讀資料夾：照常使用，只是改名後接不回來 */ } }

/** 讀出這份簡報的紀錄。路徑對不到時，用識別碼找改名或搬移前的紀錄。 */
function loadStore(dir) {
  const f = storeFile(dir), id = readId(dir)
  let store = readJson(f, null), from = null
  if (!store && id) for (const n of fs.existsSync(data('decks')) ? fs.readdirSync(data('decks')) : []) {
    const old = n.endsWith('.json') && readJson(data('decks', n), null)
    if (old?.id !== id || !old.dir || fs.existsSync(old.dir)) continue // 原本的資料夾還在，表示這份是複本，另外記錄
    store = old; from = old.dir
    moveSession(store.sessionId, dir)
    writeJson(f, { ...store, dir }); fs.rmSync(data('decks', n), { force: true })
    break
  }
  store ||= {}
  store.id ||= !id || readdirIds().has(id) ? randomUUID() : id
  store.dir = dir
  if (id !== store.id) writeId(dir, store.id)
  return { store, from }
}
const readdirIds = () => new Set((fs.existsSync(data('decks')) ? fs.readdirSync(data('decks')) : []).filter(n => n.endsWith('.json')).map(n => readJson(data('decks', n), {}).id))
/** AI 引擎依資料夾路徑存對話，搬移後要放到新路徑才接得上。 */
function moveSession(sid, dir) {
  const root = data('engine', 'projects'), slug = dir.replace(/[^a-zA-Z0-9]/g, '-')
  if (!/^[\w-]+$/.test(sid || '') || slug.length > 200 || !fs.existsSync(root)) return
  for (const d of fs.readdirSync(root)) {
    const f = path.join(root, d, sid + '.jsonl')
    if (d === slug || !fs.existsSync(f)) continue
    fs.mkdirSync(path.join(root, slug), { recursive: true }); fs.copyFileSync(f, path.join(root, slug, sid + '.jsonl')); return
  }
}

/** 刪除 AI 引擎為這個資料夾保存的對話。不同簡報的引擎資料夾名稱可能相同，所以逐檔比對路徑。 */
function wipeSessions(dir, sid) {
  const root = data('engine', 'projects'), ids = new Set(/^[\w-]{8,}$/.test(sid || '') ? [sid] : [])
  for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) for (const n of fs.readdirSync(path.join(root, d)).filter(n => n.endsWith('.jsonl'))) {
    if (ids.has(n.slice(0, -6)) || fs.readFileSync(path.join(root, d, n), 'utf8').includes(`"cwd":${JSON.stringify(dir)}`)) ids.add(n.slice(0, -6))
  }
  const walk = (d, depth) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
    const f = path.join(d, e.name)
    if ([...ids].some(id => e.name.startsWith(id))) fs.rmSync(f, { recursive: true, force: true }); else if (e.isDirectory() && depth) walk(f, depth - 1)
  } }
  if (ids.size) walk(data('engine'), 3)
}

async function open(dir) {
  dir = fs.realpathSync(dir)
  if (!decks.has(dir) && !readId(dir) && !begun(readJson(storeFile(dir), null))) { // 選到上層資料夾：直接開啟裡面的簡報
    const l = decksInside(dir)
    if (l.length > 1) throw Err`這個資料夾裡有 ${l.length} 份簡報，請直接選其中一份的資料夾：${List('、', l.slice(0, 6))}`
    if (l.length) return open(path.join(dir, l[0]))
  }
  const prev = cur, leave = () => { if (prev && prev !== cur && !prev.engine.running) { prev.save(); decks.delete(prev.dir) } }
  if (decks.has(dir)) { cur = decks.get(dir); leave(); remember(dir); await refresh(); return }
  const { store, from } = loadStore(dir)
  if (store.pending?.type === 'review') store.pending.questions ||= noteQuestions(store.pending.note) // 舊版存下的審閱沒有題目
  const deck = new Deck({ dir, pluginDir, pyDir, env: toolEnv(), tmpDir: app.getPath('temp'), store })
  // 舊版只把核准存在簡報資料夾。已經在這個應用裡進行的簡報沿用一次，其他來源的紀錄要重新核准
  if (store.approval === undefined) store.approval = store.sessionId || store.log?.length ? deck.diskApproval() : null
  const engine = new Engine({ deck, store, cliPath: cliPath() })
  const qa = new QA(dir)
  try { qa.recover(data('engine', 'projects'), store.sessionId) } catch { /* 找不回舊問答時照常開啟 */ }
  engine.toolDirs = [data('python')]
  const me = cur = { dir, deck, engine, store, qa, files: null, loaded: new Map(), delivery: new Delivery({ deck, store, versions: engine.versions, tmpDir: app.getPath('temp') }) }
  decks.set(dir, me)
  if (from) engine.log('info', Msg`資料夾已從 ${from} 改名或搬移，已接續原本的紀錄。`)
  if (store.queued?.length) { putBack(me, store.queued); store.queued = [] } // 上次關閉時還在排隊的內容
  if (store.step === undefined || store.moved) adopt(store, dir)
  if (store.active) { // 上次執行到一半就關閉
    engine.checkSources()
    const { back, again, touched } = store.active
    store.halt = { kind: 'crashed', ...keep('title', Msg`上次執行到一半就關閉了，流程暫停在這裡。`), back: leftover(back, touched, store.pending), again: touched ? null : again, final: again?.final }
    if (!touched) engine.rollback(store.active.tip)
    store.active = null
  }
  me.save = () => { clearTimeout(me.timer); me.timer = null; writeJson(storeFile(dir), store) }
  engine.on('save', me.save)
  engine.on('returned', (b, what) => putBack(me, b, what))
  engine.on('results', by => { try { qa.addResults(by) } catch (e) { engine.log('error', Msg`處理結果沒有存進紀錄：${e}`) } })
  me.told = keyOf(me)
  engine.on('change', () => push(me))
  engine.on('stderr', d => process.env.DECK_APP_DEBUG && process.stderr.write(d))
  leave(); remember(dir, from); me.save(); await refresh()
}
const begun = s => !!s && !s.fresh && (!!s.sessionId || !!s.log?.length)
/** 判斷目前的階段。用 VS Code 版做到一半的簡報沒有紀錄，從資料夾裡的檔案推算。 */
function adopt(store, dir) {
  const has = n => fs.existsSync(path.join(dir, n)), byFile = has('ghostdeck.md') ? 2 : has('storyline.md') ? 1 : 0
  store.step = Math.max(store.step ?? oldStep(store), byFile); store.adopted ||= byFile === 2 && !store.approval
}
/** 舊版沒有記錄階段，從對話紀錄推算。 */
function oldStep(store) {
  const t = store.log.filter(l => l.kind === 'user').map(l => l.text), i = [/^(同意|核准)故事線/, /^核准 ghost deck/, /^(同意|核准)樣板頁/, /^(同意|核准)完稿/].findLastIndex(x => t.some(s => x.test(s)))
  return store.pending?.type === 'review' ? STAGES.indexOf(store.pending.stage) + 1 : i < 0 ? 0 : i + 2
}
function remember(dir, from) { settings.recent = [dir, ...(settings.recent || []).filter(d => d !== dir && d !== from)].slice(0, 12); saveSettings() }

/** 把沒有送到 AI 的內容放回原處：評語回清單、答案回題目、訊息回輸入欄。 */
function putBack(c, list, what = Msg`排隊中的內容沒有送出`) {
  const d = c.store.drafts ||= {}, n = { c: 0, a: 0, m: 0, p: 0 }, say = t => { d.msg = [d.msg, t].filter(Boolean).join('\n'); n.m++ }
  for (const b of list) {
    c.qa.remove(b.qa)
    for (const [k, v] of Object.entries(b.last || {})) if (v) d[k] = v; else delete d[k]
    if (b.step != null) c.store.step = b.step
    if ('approval' in b) { c.deck.undoApproval(b.approval); n.p++ }
    for (const g of b.groups || []) { d[g.key] = [...g.comments, ...(d[g.key] || [])].map((x, i) => ({ ...x, id: i + 1 })); n.c += g.comments.length }
    if (b.answers && (!c.store.pending || c.store.pending.id === b.pending.id)) { c.store.pending = b.pending; d[b.pending.id] = b.answers; n.a++ } else if (b.answers) say(b.answersText)
    else if (b.pending && !c.store.pending) { c.store.pending = b.pending; n.p++; if (b.given && !d[b.pending.id]) d[b.pending.id] = b.given }
    if (b.task) { d.task = b.task; c.store.fresh = true; c.store.sessionId = null; n.t = 1 } // 還沒開始，回到填寫任務的畫面
    if (b.files) { const f = d.files || { names: [], copied: [] }; d.files = { names: [...new Set([...b.files.names, ...f.names])], copied: [...new Set([...b.files.copied, ...f.copied])] }; n.f = 1 }
    if (b.text) say(b.text)
  }
  const to = List('，', [n.c && Msg`${n.c} 則評語放回清單`, n.a && Msg`問題的回答放回題目`, n.m && Msg`${n.m} 則訊息放回輸入欄`, n.f && Msg`素材檔案放回待送清單`, n.t && Msg`任務說明放回原本的欄位`])
  c.engine.log('info', to.a.length ? Msg`${what}，已放回原處：${to}。` : Msg`已回到審閱。`, { back: true })
}
async function refresh(me = cur) {
  if (!me) return
  me.gone = !fs.existsSync(me.dir)
  if (me.gone) { me.fileError = Msg`找不到簡報資料夾`; return }
  me.inside = decksInside(me.dir)
  try { me.files = await me.deck.state(); me.fileError = '' } catch (e) { me.fileError = e.m || e.message }
  if (delivering(me) && !me.delivery.ready()) deliver(me)
}
/** 五個步驟都完成、AI 也停下來之後，才產生要交付的檔案。 */
const delivering = c => c.store.step === 5 && !c.store.pending && !c.engine.running && !!c.store.final
async function deliver(c, force) {
  if (c.making) return
  c.making = true
  try { await c.delivery.update(force) } catch (e) { c.engine.log('error', Msg`無法產生製作版：${plainError(e)}`) } finally { c.making = false; c.save?.(); push(c) }
}
/** 已經被刪掉、但版本還在的 pptx。收進「舊版」的不算。 */
function lost(c) {
  const v = c.engine.versions.list(), have = new Set((c.files?.pptx || []).map(p => p.path)), top = [...have].some(p => !p.includes('/'))
  const names = Object.keys(v).filter(n => /\.pptx$/i.test(n) && v[n].length && !have.has(n) && !fs.existsSync(path.join(c.dir, n)) && !fs.existsSync(path.join(c.dir, '舊版', n))).sort((a, b) => v[b][0].at - v[a][0].at)
  return names.filter((n, i) => n === c.store.pending?.pptx || v[n].some(x => x.kept) || (!top && !i))
}
const statusOf = c => (c.engine.permissions.size ? 'permit' : c.engine.running ? 'running' : c.store.pending ? 'pending' : c.store.halt ? 'halt' : c.store.done ? 'done' : 'idle')
/** 清單上每份簡報的階段、狀態與更新時間。沒有開啟的從存檔讀，檔案沒變就用上次的結果。 */
const peeked = new Map()
function summary(dir) {
  const c = decks.get(dir), of = (s, status) => ({ status, step: s.pending?.type === 'review' ? STAGES.indexOf(s.pending.stage) + 1 : s.step ?? oldStep({ log: [], ...s }), started: !!s.log?.length && !s.fresh, at: s.log?.at(-1)?.at || 0 })
  if (c) return of(c.store, statusOf(c))
  try {
    const f = storeFile(dir), m = fs.statSync(f).mtimeMs, old = peeked.get(dir); if (old?.m === m) return old.v
    const s = readJson(f, {}), v = of(s, s.active || s.halt ? 'halt' : s.pending ? 'pending' : s.done ? 'done' : 'idle')
    peeked.set(dir, { m, v }); return v
  } catch { return { status: 'idle', step: 0, started: false, at: 0 } }
}
function snapshot() {
  const s = { settings: publicSettings(), recent: (settings.recent || []).map(d => ({ dir: d, name: path.basename(d), exists: fs.existsSync(d), ...summary(d) })), deck: null }
  if (cur) {
    const { engine, store } = cur, { back, again, ...halt } = store.halt || {}
    s.deck = {
      ...summary(cur.dir), delivery: store.final && store.step === 5 ? { ...store.delivery, making: !!cur.making || !cur.delivery.ready() } : null, final: store.final || '', approvedAt: store.approval?.record?.approved_at || '', retry: engine.retry, gone: cur.gone, lost: cur.gone ? [] : lost(cur), halt: store.halt ? { ...halt, retry: !!again, back: back ? (back.groups?.length || back.answers || back.text || back.files || back.task ? 'content' : back.pending || 'approval' in back ? 'pending' : '') : '' } : null,
      inside: cur.inside || [], dir: cur.dir, name: path.basename(cur.dir), files: cur.files, versions: engine.versions.list(), qa: cur.qa.read(), fileError: cur.fileError, running: engine.running, queue: engine.queue.map(q => q.shown || ''), autoRun: engine.autoRun, alerts: store.alerts || [],
      log: store.log, pending: store.pending, drafts: store.drafts || {}, cost: store.cost || 0, started: !store.fresh && (!!store.sessionId || store.log.length > 0),
      permissions: [...engine.permissions.values()].map(({ done, ...p }) => p),
    }
  }
  return s
}
let timer
/** 目前狀態的識別：同一件事只通知一次。 */
const keyOf = c => { const s = statusOf(c); return `${s}:${s === 'permit' ? [...c.engine.permissions.keys()][0] : s === 'pending' ? c.store.pending.id : s === 'halt' ? c.store.halt.title : ''}` }
const shownNotes = new Set() // 保留參照，點擊前不會被回收
/** 視窗不在最前面時，用系統通知告訴使用者輪到他了。 */
function notify(c) {
  const old = { key: c.told }, now = { status: statusOf(c), key: keyOf(c) }, text = message(old, now, c.store.pending); c.told = now.key
  if (win && !win.isDestroyed()) badge()
  if (!text || !win || win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return
  const n = new Notification({ title: path.basename(c.dir), body: text }), drop = () => shownNotes.delete(n); shownNotes.add(n)
  n.on('click', async () => { drop(); win.show(); win.focus(); if (fs.existsSync(c.dir)) { if (cur !== c) await open(c.dir); win.webContents.send('goto', snapshot()) } })
  n.on('close', drop); n.on('failed', drop); n.show()
  if (process.platform === 'win32') win.flashFrame(true)
}
/** Dock 圖示上的數字：有幾份簡報在等使用者。視窗在最前面時不顯示。 */
function badge() { app.setBadgeCount(win.isFocused() ? 0 : [...decks.values()].filter(c => ['permit', 'pending', 'halt'].includes(statusOf(c))).length) }
/** me 是有變動的簡報；不是畫面上那一份時，只更新清單與狀態。 */
function push(me = cur) {
  if (me) notify(me)
  clearTimeout(timer); push.full ||= me === cur
  timer = setTimeout(async () => { if (push.full) await refresh(); push.full = false; if (win && !win.isDestroyed()) win.webContents.send('change', snapshot()) }, 120)
}
function need() { if (!cur) throw Err`請先開啟簡報`; return cur }
function ready() {
  const c = need()
  if (!fs.existsSync(c.dir)) throw Err`找不到簡報資料夾，可能已改名或搬移。請先重新指定位置。`
  if (!getKey()) throw Err`請先到「設定」填寫 API key`
  c.engine.env = engineEnv(); c.engine.model = (settings.model || '').trim()
  return c
}
const str = (v, max = 20000) => { if (typeof v !== 'string') throw Err`內容格式不正確`; if (v.length > max) throw Err`內容有 ${v.length.toLocaleString()} 字，超過上限 ${max.toLocaleString()} 字，請縮短或改成素材檔案。`; return v }

/** 取出目前這組問題的回答，並確認回答的是同一組。 */
function reply(c, r) {
  const p = c.store.pending
  if (!r) return ''
  if (p?.id !== r.id) throw Err`這組問題已經處理過了`
  return p.type === 'questions' ? answersMessage(p, r.answers) : reviewReply(p, r.answers)
}
function record(c, p, r, agreed, at) {
  try { c.qa.add(p, r.answers, agreed, at) } catch (e) { c.engine.log('error', Msg`問答紀錄沒有存成功：${e}`) }
}
const stamp = (c, rel) => { const s = fs.statSync(c.deck.inside(rel)); return `${s.mtimeMs}:${s.size}` }
const dropDraft = (c, key) => { if (c.store.drafts) delete c.store.drafts[key] }

function clean(c) {
  if (!c.kind && !c.text) throw Err`評語沒有內容`
  return {
    page: Number.isInteger(c.page) ? c.page : undefined, object: str(c.object, 400), objectId: Number.isInteger(c.objectId) ? c.objectId : undefined,
    region: Array.isArray(c.region) && c.region.length === 4 ? c.region.map(Number) : undefined, kind: str(c.kind, 40), text: str(c.text),
    image: typeof c.image === 'string' && c.image.length < 4e6 ? c.image : undefined,
  }
}

/** 整理要送出的評語。take：從草稿拿掉；record：真正開始執行時，記到問答紀錄與「送出的評語」。 */
function bundle(c, groups) {
  const list = groups.filter(g => g.comments.length).map(g => ({ target: str(g.target, 400), key: str(g.key, 500), raw: g.comments, comments: g.comments.map(x => ({ ...clean(x), code: 'C' + (c.store.code = (c.store.code || 0) + 1) })) }))
  const plain = g => g.comments.map(({ page, object, kind, text, code }) => ({ page, object, kind, text, code }))
  /** 再改一次時要放回原處，所以連同位置一起記。 */
  const kept = g => g.comments.map(({ image, ...x }, i) => ({ ...x, obj: g.raw[i].obj, line: g.raw[i].line }))
  const line = (x, i) => Msg`${i + 1}. ${x.page ? 'P' + x.page + ' ' : ''}${{ o: x.object }}：${List('，', [x.kind && { k: x.kind }, x.text])}`
  return {
    list, back: list.map(g => ({ key: g.key, comments: g.raw })), blocks: list.flatMap(g => commentsMessage(g.target, g.comments)),
    shown: list.map(g => List('\n', [Msg`送出 ${g.comments.length} 則評語（${g.target}）`, ...g.comments.map(line)])), notes: Object.fromEntries(list.map(g => [g.target, plain(g)])),
    take() { for (const g of list) dropDraft(c, g.key) },
    record(back) {
      const d = c.store.drafts ||= {}; back.qa ||= Date.now()
      for (const g of list) {
        try { c.qa.addComments(g.target, plain(g), back.qa) } catch (e) { c.engine.log('error', Msg`評語紀錄沒有存成功：${e}`) }
        const t = g.key.slice(2), k = 'l:' + t
        back.last = { ...back.last, [k]: d[k] || null }
        d[k] = { at: back.qa, list: kept(g), pages: d['s:' + t]?.now, step: c.store.step } // pages：當時每一頁的內容，頁碼變動後才對得回來
      }
    },
  }
}

/** 流程中加入、還沒告訴 AI 的素材。回傳要附在訊息後面的文字；記在 back 裡，沒送到時放回清單。 */
function attach(c, back) {
  const f = c.store.drafts?.files; if (!f?.names?.length) return ''
  back.files = f; dropDraft(c, 'files'); return `加入素材檔案：${f.names.join('、')}`
}
/** 對話紀錄上顯示的同一件事。 */
const attached = back => back.files && Msg`加入素材檔案：${List('、', back.files.names)}`
const FILES_NOTE = '這是使用者剛放進資料夾的素材，請讀過再處理。'

/** 系統錯誤換成使用者看得懂的說明。自己丟出的錯誤（Err）已經有說明。 */
function plainError(e) {
  if (e.m) return e.m
  const t = { ENOENT: Msg`找不到檔案或資料夾`, EACCES: Msg`沒有權限存取`, EPERM: Msg`沒有權限存取`, ENOSPC: Msg`磁碟空間不足`, EBUSY: Msg`檔案正被其他程式使用`, EROFS: Msg`這個位置是唯讀的`, EEXIST: Msg`已經有同名的檔案` }[e.code]
  return t ? (e.path ? Msg`${t}：${e.path}` : Msg`${t}。`) : /[\u4e00-\u9fff]/.test(e.message) ? e.message : Msg`操作沒有完成：${e.message}`
}

/** 依設定與系統語言決定介面語言。還沒寫入設定的，跟著系統走。 */
function applyLang() { const l = resolve(settings.lang, app.getPreferredSystemLanguages()); use(l, tablesOf(l)); return l }

const handlers = {
  async state() { await refresh(); return snapshot() },

  /** 沒有 choice 時只查詢；'auto' 是跟隨系統。畫面自己有一份翻譯表，所以整份傳過去。 */
  language({ choice } = {}) {
    if (choice === 'auto' || (typeof choice === 'string' && Object.hasOwn(LANGS, choice))) { settings.lang = choice; saveSettings() }
    const lang = applyLang(); return { lang, choice: Object.hasOwn(LANGS, settings.lang || '') ? settings.lang : 'auto', langs: LANGS, tables: tablesOf(lang) }
  },

  async settingsTest(s) {
    const c = checkSettings(s); if (c.confirm) return c
    if (c.next.plainOk !== settings.plainOk) { settings.plainOk = c.next.plainOk; saveSettings() }
    return testConnection({ ...c.next, apiKey: c.key || getKey() }, (u, i) => net.fetch(u, { ...i, credentials: 'omit' }))
  },
  settingsSave(s) {
    if (running().length) throw Err`「${path.basename(running()[0].dir)}」的 AI 執行中，請先停止再更改設定。`
    const c = checkSettings(s); if (c.confirm) return c
    const { next, key } = c
    if (key) {
      sessionKey = ''; delete next.key
      if (canEncrypt()) next.key = safeStorage.encryptString(key).toString('base64'); else sessionKey = key
    }
    settings = next; saveSettings(); return snapshot()
  },
  settingsClear() { sessionKey = ''; delete settings.key; saveSettings(); return snapshot() },
  async pickCa() {
    const r = await dialog.showOpenDialog(win, { title: T`選擇公司的根憑證（PEM）`, properties: ['openFile'], filters: [{ name: T`憑證`, extensions: ['pem', 'crt', 'cer'] }] })
    settings.caFile = r.canceled ? '' : r.filePaths[0]; saveSettings(); return snapshot()
  },

  async envCheck() {
    const d = new Deck({ dir: app.getPath('temp'), pluginDir, pyDir, env: toolEnv() })
    const py = await d.python(['--version'])
    const mod = async m => (await d.python(['-c', 'import ' + m])).code === 0
    const code = 'import sys;sys.path.insert(0,sys.argv[1]);import render_deck,shutil;print(bool(render_deck.find_soffice()),bool(shutil.which("pdftoppm")))'
    const pptx = py.code === 0 && await mod('pptx')
    const [office, pop] = pptx ? (await d.python(['-c', code, d.scripts])).out.trim().split(' ') : ['False', 'False']
    return { python: py.code === 0 ? (py.out || py.err).trim() : '', pptx, office: office === 'True', pdf: pop === 'True' || (py.code === 0 && await mod('fitz')) }
  },
  async envInstall() {
    const d = new Deck({ dir: app.getPath('temp'), pluginDir, pyDir, env: toolEnv() })
    const r = await d.python(['-m', 'venv', data('python')])
    if (r.code !== 0) throw Err`無法建立 Python 環境：${r.err.trim().slice(-300)}`
    const exe = path.join(venvBin(), process.platform === 'win32' ? 'python.exe' : 'python3')
    const p = await run(exe, ['-m', 'pip', 'install', '--disable-pip-version-check', 'python-pptx', 'pymupdf'], { env: toolEnv(), timeout: 600000 })
    if (p.code !== 0) throw Err`套件安裝失敗：${p.err.trim().slice(-300)}`
    for (const c of decks.values()) { c.deck.env = toolEnv(); c.deck.py = null }
    return handlers.envCheck()
  },

  async deckCreate({ name }) {
    name = str(name, 80).trim()
    if (!name || /[\\/:*?"<>|]/.test(name) || name.startsWith('.')) throw Err`名稱不能空白，也不能包含 \\ / : * ? " < > |`
    const r = await dialog.showOpenDialog(win, { title: T`選擇存放位置`, buttonLabel: T`放在這裡`, properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled) return null
    const dir = path.join(r.filePaths[0], name)
    if (fs.existsSync(dir)) throw Err`這個位置已經有同名的資料夾`
    fs.mkdirSync(dir)
    try { await open(dir) } catch (e) { fs.rmSync(path.join(dir, '.deck'), { recursive: true, force: true }); fs.rmdirSync(dir); throw e } // 剛建立的空資料夾
    return snapshot()
  },
  async deckPick() {
    const r = await dialog.showOpenDialog(win, { title: T`開啟簡報資料夾`, properties: ['openDirectory'] })
    if (r.canceled) return null
    await open(r.filePaths[0]); return snapshot()
  },
  /** 目前開的是上層資料夾：改到子資料夾裡的簡報繼續，對話、題目、回答與評語一起帶過去。 */
  async deckInto(rel) {
    const c = need(), parent = c.dir; if (c.engine.running) throw Err`AI 還在執行，請先停止。`
    if (!decksInside(parent).includes(str(rel, 1000))) throw Err`找不到這份簡報的資料夾。`
    const dir = fs.realpathSync(path.join(parent, rel)), f = storeFile(dir), old = decks.get(dir)?.store || readJson(f, null)
    if (c.store.halt?.back) putBack(c, [c.store.halt.back], Msg`改到子資料夾`)
    c.store.halt = null; c.save()
    if (!begun(old)) { // 已經在那裡開始過時，直接開啟，不覆蓋
      const store = { ...rebase(c.store, rel), approval: null, ...(begun(c.store) ? { parent } : {}), moved: path.basename(dir), dir, ...(old?.id ? { id: old.id } : {}) }
      const qa = path.join(dir, '.deck', 'qa.json'), from = path.join(parent, '.deck', 'qa.json')
      if (fs.existsSync(from) && !fs.existsSync(qa)) { fs.mkdirSync(path.dirname(qa), { recursive: true }); fs.copyFileSync(from, qa) }
      moveSession(store.sessionId, dir); decks.delete(dir); writeJson(f, store)
    }
    await open(dir); settings.recent = settings.recent.filter(d => d !== parent); saveSettings(); decks.delete(parent)
    return snapshot()
  },
  async deckOpen(dir) { if (!settings.recent?.includes(dir)) throw Err`請用「開啟資料夾」選取`; await open(dir); return snapshot() },
  /** 資料夾改名或搬移後，重新指定位置。 */
  async deckRelocate(old) {
    if (typeof old !== 'string' || fs.existsSync(old)) throw Err`這份簡報的資料夾還在原本的位置。`
    const prev = decks.get(old), id = prev?.store.id || readJson(storeFile(old), {}).id
    if (prev?.engine.running) throw Err`AI 還在執行，請先停止。`
    const r = await dialog.showOpenDialog(win, { title: T`選擇「${path.basename(old)}」現在的資料夾`, properties: ['openDirectory'] })
    if (r.canceled) return null
    if (!id || readId(r.filePaths[0]) !== id) throw Err`這不是同一份簡報的資料夾，裡面沒有對應的識別碼（.deck/app.json）。`
    prev?.save(); decks.delete(old); if (cur === prev) cur = null
    await open(r.filePaths[0]); return snapshot()
  },
  /** wipe：一併刪除這台電腦上的對話、草稿與核准紀錄。簡報資料夾裡的檔案不動。 */
  deckForget({ dir, wipe }) {
    dir = str(dir, 4000); if (!settings.recent?.includes(dir)) return snapshot()
    const c = decks.get(dir)
    if (c?.engine.running) throw Err`這份簡報的 AI 還在執行，請先停止。`
    if (c) { c.save(); decks.delete(dir); if (cur === c) cur = null }
    if (wipe) { wipeSessions(dir, readJson(storeFile(dir), {}).sessionId); fs.rmSync(storeFile(dir), { force: true }); peeked.delete(dir) }
    settings.recent = settings.recent.filter(d => d !== dir); saveSettings(); return snapshot()
  },
  /** 另存一份 pptx，不含問答、評語與舊版。 */
  async exportPptx({ rel, sure }) {
    const c = need(), f = c.deck.inside(str(rel, 1000)); if (!/\.pptx$/i.test(f) || !fs.existsSync(f)) throw Err`找不到這份 pptx。`
    if (!sure) { const { issues } = await c.deck.scan(rel); if (issues.length) return { issues } }
    const r = await dialog.showSaveDialog(win, { title: T`匯出 pptx`, defaultPath: path.join(app.getPath('documents'), path.basename(f)), filters: [{ name: 'PowerPoint', extensions: ['pptx'] }] })
    if (r.canceled) return null
    if (path.resolve(r.filePath) === path.resolve(f)) throw Err`這就是原本的檔案，請換一個位置或檔名。`
    fs.copyFileSync(f, r.filePath); return { to: r.filePath }
  },
  /** 使用者改過製作版，但決定用最新的完稿重新產生。 */
  async remake(how) {
    const c = need(); if (!delivering(c)) throw Err`要等五個步驟都完成，才能產生製作版。`
    if (how === 'keep') { c.delivery.keep(); c.save() } else await deliver(c, true)
    await refresh(); return snapshot()
  },
  /** 使用者在畫面上看過完整網址後才開啟。 */
  async openUrl(u) { u = str(u, 4000); if (!/^https:\/\//.test(u)) throw Err`只能開啟 https 網址。`; await shell.openExternal(u) },

  async pickFiles() {
    const c = need()
    const r = await dialog.showOpenDialog(win, { title: T`加入素材`, properties: ['openFile', 'multiSelections'] })
    const names = [], copied = []
    for (const f of r.canceled ? [] : r.filePaths) {
      if (path.dirname(f) === c.dir) { names.push(path.basename(f)); continue }
      let n = path.basename(f), i = 1
      while (fs.existsSync(path.join(c.dir, n))) n = path.basename(f, path.extname(f)) + `-${++i}` + path.extname(f)
      fs.copyFileSync(f, path.join(c.dir, n), fs.constants.COPYFILE_EXCL); names.push(n); copied.push(n)
    }
    for (const n of names) c.engine.sources.add(n)
    if (copied.length) push(c)
    return { names, copied }
  },
  /** 拿掉剛加入的素材。應用複製進來的檔案移到垃圾桶，原本就在資料夾裡的不動。 */
  async dropFile(name) {
    const c = need(), d = c.store.drafts || {}, later = d.files?.names.includes(name), t = later ? { files: d.files.names, copied: d.files.copied } : d.task; name = str(name, 400)
    if (!t?.files?.includes(name)) return snapshot()
    if (t.copied?.includes(name) && path.basename(name) === name && fs.existsSync(path.join(c.dir, name))) { await shell.trashItem(c.deck.inside(name)); delete c.store.sources?.[name] }
    const files = t.files.filter(f => f !== name), copied = (t.copied || []).filter(f => f !== name)
    if (!later) d.task = { ...t, files, copied }; else if (files.length) d.files = { names: files, copied }; else delete d.files
    c.save(); return snapshot()
  },
  start({ task, files, groups }) {
    const c = ready(), list = (files || []).map(f => str(f, 400))
    if (c.engine.running) throw Err`已經開始了，AI 正在處理。`
    const text = str(task).trim() + (list.length ? `\n素材檔案：${list.join('、')}` : '')
    const t = { text: str(task), files: list, copied: c.store.drafts?.task?.copied || [] }, w = bundle(c, groups || [])
    dropDraft(c, 'task'); c.store.fresh = false; w.take()
    // 斜線指令要放在最後一個文字區塊，評語的截圖放在前面
    const said = w.list.length ? `\n\n使用者已經看過資料夾裡的檔案，並留下評語。請納入 brief 與後續規劃：\n\n${w.blocks.filter(b => b.type === 'text').map(b => b.text).join('\n\n')}` : '', images = w.blocks.filter(b => b.type === 'image')
    const cmd = `/deck-kit:deck . ${text}${said}`, back = { task: t, groups: w.back }
    c.engine.send(images.length ? [...images, { type: 'text', text: cmd }] : cmd, List('\n\n', [List('\n', [str(task).trim(), list.length && Msg`素材檔案：${List('、', list)}`]), ...w.shown]), { back, notes: w.notes, start: () => w.record(back) })
  },
  send(text) {
    const c = ready(), back = { text: str(text).trim() }, add = attach(c, back); text = back.text; if (!text && !add) return
    dropDraft(c, 'msg')
    c.engine.send([text.startsWith('/') ? ' ' + text : text, add && `${add}\n${FILES_NOTE}`].filter(Boolean).join('\n\n'), List('\n\n', [text, attached(back)]), { back })
  },
  /** groups：[{ target, key, comments }]，一次送出一份或多份文件的評語。 */
  comments({ groups, review }) {
    if (need().store.fresh || (!cur.store.sessionId && !cur.store.log.length)) throw Err`還沒開始。評語已經存好，按「開始」時會一起送出。`
    const c = ready(), text = reply(c, review), p = c.store.pending
    const w = bundle(c, groups), { list } = w
    if (!list.length && !text && !c.store.drafts?.files) throw Err`沒有評語或回答`
    const ask = p?.type === 'questions', own = p && 'c:' + (p.pptx || p.stage)
    const answers = !!p && (!!text || (!ask && list.some(g => g.key === own)))
    w.take(); if (text) dropDraft(c, review.id)
    const content = [...(text ? [{ type: 'text', text: text + (ask ? '' : '\n\n使用者還沒有同意這一版。請依回答調整，再次呼叫 request_review。') }] : []), ...w.blocks]
    const back = { groups: w.back, ...(answers ? { pending: p } : {}), ...(text ? { answers: review.answers, answersText: text } : {}) }
    const add = attach(c, back), shown = List('\n\n', [text && repliesShown(p, review.answers), ...w.shown, attached(back)])
    if (add) content.push({ type: 'text', text: `${add}\n${FILES_NOTE}` })
    c.engine.send(content, shown, {
      answers, back, notes: w.notes,
      start() {
        back.qa = Date.now()
        if (text) record(c, p, review, undefined, back.qa)
        w.record(back)
      },
    })
  },
  draft({ key, value }) {
    const c = need(); c.store.drafts ||= {}
    if (value == null) delete c.store.drafts[str(key, 500)]; else c.store.drafts[str(key, 500)] = value
    c.timer ||= setTimeout(c.save, 200) // 打字時不必每個字都寫檔
  },
  /** shown：畫面上那一份內容的識別（文字檔是雜湊，pptx 是修改時間）。和磁碟上的不同就不核准。 */
  async approve({ target, review, shown }) {
    const c = ready(), p = c.store.pending
    if (c.engine.running) throw Err`AI 還在執行，請等這一輪結束再核准。`
    if (c.approving) throw Err`正在處理上一次的核准。`
    if (c.store.halt?.back) { c.engine.release(); c.engine.changed(); throw Err`剛才沒有送到 AI 的內容已經放回，請看過後再核准。` }
    c.approving = true
    try {
      const text = reply(c, review), own = p?.type === 'review' && p.stage === target
      if (text && target === 'ghostdeck' && !(own && keepsAsIs(p, review.answers))) throw Err`請先送出回答，等 AI 更新 ghost deck 後再核准。`
      const miss = own ? p.questions.filter(q => q.required && !answerText(review?.answers?.[q.id])).length : 0
      if (miss) throw Err`還有 ${miss} 題必填沒有回答。`
      const label = { ghostdeck: 'ghost deck', storyline: '故事線', template: '樣板頁', final: '完稿' }[target]
      if (!label || (target !== 'ghostdeck' && !own)) throw Err`不能核准這個項目`
      await refresh(c)
      if (c.fileError) throw Err`讀不到簡報資料夾，沒有核准：${c.fileError}`
      const file = own && p.pptx, f = c.files.pptx.find(x => x.path === file)
      if (file && !f) throw Err`找不到這份 pptx，不能核准。`
      if (!shown || (file ? f.mtime : c.files.hash[target]) !== shown) throw Err`檔案在你看過之後有變更，已重新載入。請看過標示「有修改」的地方再核准。`
      if (file && c.loaded.get(file) !== stamp(c, file)) throw Err`這份 pptx 還沒有成功載入，不能核准。`
      if (c.store.pending !== p || c.engine.running) throw Err`狀態已經改變，請再確認一次。`
      if (target === 'ghostdeck') {
        const at = Date.now(), approval = c.store.approval || null, step = c.store.step, msg = await c.deck.approve(c.store.sessionId, shown)
        c.engine.versions.keep('ghostdeck.md', Msg`已核准`); if (own || !(step > 2)) c.store.step = 3 // 後面階段的再核准不退回
        if (text) { record(c, p, review, label, at); dropDraft(c, review.id) }
        const back = { approval, step, agreed: true, ...(own ? { pending: p } : {}), ...(text ? { qa: at, answers: review.answers, answersText: text } : {}) }, add = attach(c, back)
        c.engine.send(msg + '\n使用者已在審稿畫面核准 ghost deck。' + (c.store.adopted && c.files.pptx.length ? '這份簡報先前已經做到一半，資料夾裡有 pptx。請從原本中斷的地方繼續，不要重做樣板頁。' : '請依流程進入步驟 5，先做 1 到 2 頁樣板頁；若是再核准，從原本中斷的地方繼續。') + (text ? `\n\n${text}\n\n這些回答和 ghost deck 現有內容相同，不需要修改 ghost deck。` : '') + (add ? `\n\n${add}\n${FILES_NOTE}` : ''), List('\n\n', [Msg`核准${' ghost deck'}`, text && repliesShown(p, review.answers), attached(back)]), { answers: own, back })
      } else {
        const at = Date.now(); if (text) record(c, p, review, label, at)
        if (review) dropDraft(c, review.id)
        c.store.step = STAGES.indexOf(target) + 2; if (target === 'final') c.store.final = file
        if (target === 'storyline') c.engine.versions.keep('storyline.md', Msg`已核准${{ k: label }}`)
        else if (file && path.dirname(c.deck.inside(file)) === c.deck.inside('.')) c.engine.versions.keep(path.basename(file), Msg`已核准${{ k: label }}`)
        if (target === 'final') try { c.delivery.draft(file) } catch (e) { c.engine.log('error', Msg`無法另存 AI 初稿：${plainError(e)}`) }
        const back = { pending: p, agreed: true, ...(text ? { qa: at, answers: review.answers, answersText: text } : {}) }, add = attach(c, back)
        c.engine.send((target === 'final' ? `使用者已審閱並同意完稿「${file}」。「${file.replace(/\.pptx$/i, '_製作版.pptx')}」與「_AI初稿」由應用產生，不需要你執行或另存。請附上變更摘要與待判斷清單。` : `使用者已審閱並同意${label}，請繼續下一步。`) + (text ? `請把以下回答套用到後續內容。\n\n${text}` : '') + (add ? `\n\n${add}\n${FILES_NOTE}` : ''), List('\n\n', [Msg`核准${{ k: label }}`, text && repliesShown(p, review.answers), attached(back)]), { answers: true, final: target === 'final', back })
      }
    } finally { c.approving = false }
    await refresh(); return snapshot()
  },
  /** 直接改故事線或 ghost deck 的一句話。下一則訊息會告訴 AI 改了什麼。 */
  async editText({ target, line, page, point, old, text }) {
    const c = need(), at = target === 'storyline' ? { line } : { page, point }
    if (c.engine.running) throw Err`AI 執行中，請等這一輪結束或先停止再改。`
    if (!Object.values(at).every(Number.isInteger)) throw Err`內容格式不正確`
    old = str(old); text = str(text).replace(/\s+/g, ' ').trim(); if (old === text) return snapshot()
    const name = { storyline: 'storyline.md', ghostdeck: 'ghostdeck.md' }[target], v = c.engine.versions
    if (name) v.save(name, Msg`原有檔案`)
    await c.deck.editText(target, at, old, text); v.save(name, Msg`你直接修改`)
    const where = target === 'storyline' ? '故事線' : `ghost deck P${page} ${point ? `支撐點 ${point}` : '標題'}`, l = c.store.direct ||= [], was = l.find(d => d.where === where && d.text === old)
    if (was) was.text = text; else l.push({ file: name, where, old, text })
    c.engine.log('info', Msg`你直接修改了${target === 'storyline' ? Msg`故事線` : Msg`ghost deck P${page} ${{ o: point ? `支撐點 ${point}` : '標題' }}`}：\n原本：${old}\n改成：${text}`)
    await refresh(); return snapshot()
  },
  permit({ id, ok, all }) { need().engine.permit(id, !!ok, !!all) },
  /** 處理「核准前出現 pptx」的提醒。do：open 開啟位置、back 放回、restore 還原成執行前、ok 保留現狀。 */
  async alert({ id, action }) {
    const c = need(), a = c.store.alerts?.find(x => x.id === id); if (!a) return snapshot()
    if (action === 'open') { const err = await shell.openPath(path.dirname(c.deck.inside(a.to || a.name || '.'))); if (err) throw new Error(err); return snapshot() }
    if (action !== 'ok' && c.engine.running) throw Err`AI 執行中，請等這一輪結束或先停止。`
    if (action === 'mend') { // 把被蓋掉的內容寫成訊息，由使用者確認後送出
      const d = c.store.drafts ||= {}, v = c.engine.versions.list()[a.name]?.find(x => x.n === a.n)
      d.msg = [d.msg, T`我在你執行期間手動改過 ${a.name}，被後來的修改蓋掉了。請參考「${v?.path || T`第 ${a.n} 版`}」，把以下內容放回目前的檔案，其他地方不要動：` + '\n' + a.texts.map(t => `P${t.page} ${show(t, 'text')}`).join('\n')].filter(Boolean).join('\n')
      c.store.alerts = c.store.alerts.filter(x => x !== a); c.save(); return snapshot()
    }
    if (action === 'back') c.deck.putBack(a.to, a.name)
    let kept = ''
    if (a.kind === 'source') { if (action === 'restore') kept = c.engine.sources.restore(a.name); else if (action === 'ok') c.engine.sources.accept(a.name) } else if (action === 'restore') c.engine.versions.restore(a.name, a.n)
    if (action !== 'ok') c.engine.log('info', action === 'back' ? Msg`已把 ${a.name} 放回簡報資料夾` : Msg`已把 ${a.name} 還原成指令執行前的內容${kept ? Msg`。還原前的內容另存在 ${kept}` : ''}`, { back: true })
    c.store.alerts = c.store.alerts.filter(x => x !== a); c.save()
    await refresh(); return snapshot()
  },
  /** 流程暫停時：retry 重試或繼續，其他值關閉提醒，沒送到的內容一律放回。 */
  halt(action) {
    const c = action === 'retry' ? ready() : need(), h = c.store.halt
    if (!h || c.engine.running) return snapshot()
    if (action === 'retry') { c.engine.resume(); return snapshot() }
    c.engine.release(); c.engine.changed(); return snapshot()
  },
  askAgain() { need().engine.autoRun = false; return snapshot() },
  stop() { need().engine.stop() },
  async pptx(rel) {
    const c = need(), at = stamp(c, str(rel, 1000)), d = await c.deck.pptx(rel)
    if (d.slides.length && stamp(c, rel) === at) c.loaded.set(rel, at)
    return d
  },
  versionText(rel) { rel = str(rel, 1000); if (!rel.startsWith('.deck/versions/')) throw Err`不支援的檔案`; return need().deck.text(rel) },
  async archive(rel) {
    const c = need()
    if (c.engine.running) throw Err`AI 執行中，請先停止再整理檔案。`
    if (c.store.pending?.pptx && c.deck.inside(c.store.pending.pptx) === c.deck.inside(str(rel, 1000))) throw Err`這份正在等你審閱，不能收起來。`
    if (['c:', 'e:'].some(k => c.store.drafts?.[k + rel]?.length)) throw Err`這份還有評語沒送出，請先送出或刪除。`
    c.deck.archive(rel)
    await refresh(); return snapshot()
  },
  /** key 是審閱對象（ghostdeck、storyline、brief 或 pptx 路徑），name 是檔名。 */
  async restore({ name, key, n }) {
    const c = need()
    if (c.engine.running) throw Err`AI 執行中，請先停止再還原。`
    if (['c:', 'e:'].some(k => c.store.drafts?.[k + str(key ?? name, 1000)]?.length)) throw Err`目前版本還有評語沒送出，請先送出或刪除。`
    c.engine.versions.restore(name, n)
    c.engine.log('info', Msg`已把 ${name} 還原成第 ${n} 版的內容`)
    await refresh(); return snapshot()
  },
  async openFile(rel) {
    const f = need().deck.inside(str(rel || '.', 1000))
    if (fs.statSync(f).isFile() && !/\.(pptx|md)$/i.test(f)) throw Err`不支援的檔案`
    const err = await shell.openPath(f); if (err) throw new Error(err)
  },
}

app.whenReady().then(async () => {
  settings = { mode: 'anthropic', auth: 'bearer', baseUrl: '', model: '', recent: [], ...readJson(data('settings.json'), {}) }
  applyLang()
  // 舊版沒有識別碼：先替清單上的簡報補上，之後改名才接得回來
  for (const d of settings.recent) try { if (fs.existsSync(d) && !readId(d) && fs.existsSync(storeFile(d))) { const s = readJson(storeFile(d), {}); s.id ||= randomUUID(); s.dir = d; writeJson(storeFile(d), s); writeId(d, s.id) } } catch { /* 略過 */ }
  const page = path.join(here, 'ui', 'index.html'), url = pathToFileURL(page).href
  for (const [n, fn] of Object.entries(handlers)) {
    ipcMain.handle(n, async (e, arg) => {
      if (e.senderFrame?.url.split('#')[0] !== url) throw Err`拒絕存取`
      try { return { ok: await fn(arg ?? {}) } } catch (x) { return { error: tr(plainError(x)) } }
    })
  }
  session.defaultSession.setSpellCheckerEnabled(false) // 避免連到 Google 下載字典
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  win = new BrowserWindow({ width: 1360, height: 880, minWidth: 720, minHeight: 560, title: NAME, show: !process.env.DECK_APP_HIDE,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })) // 連結一律經過 openUrl
  win.webContents.on('will-navigate', (e, u) => { if (u.split('#')[0] !== url) e.preventDefault() })
  win.on('close', e => {
    const l = running()
    if (l.length && dialog.showMessageBoxSync(win, { type: 'question', buttons: [T`繼續執行`, T`停止並關閉`], defaultId: 0, cancelId: 0, message: T`${l.map(c => T`「${path.basename(c.dir)}」`).join(T`、`)}的 AI 還在執行，要停止並關閉嗎？` }) === 0) e.preventDefault()
    else for (const c of decks.values()) { c.engine.stop(); c.save() }
  })
  // 在其他程式改過檔案再切回來時，重新讀取
  win.on('blur', badge)
  win.on('focus', async () => {
    badge(); if (process.platform === 'win32') win.flashFrame(false)
    const c = cur, now = () => JSON.stringify([c.files, c.inside, c.gone, c.fileError]); if (!c) return
    const old = now(); await refresh(); if (cur === c && now() !== old) push()
  })
  win.loadFile(page)
})
app.on('window-all-closed', () => app.quit())
app.on('second-instance', () => { win?.restore(); win?.focus() })
