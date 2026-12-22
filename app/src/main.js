import { app, BrowserWindow, dialog, ipcMain, net, safeStorage, shell, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { testConnection, buildEnv, isPlain, normalizeBase, WRAPPER } from './connection.js'
import { Deck, run } from './deck.js'
import { QA } from './qa.js'
import { Engine, answerText, answersMessage, commentsMessage, noteQuestions, reviewReply } from './engine.js'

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
  if (!key && (mode !== settings.mode || next.baseUrl !== settings.baseUrl) && getKey()) throw new Error('更換連線方式或網址時，請重新填寫 API key。')
  if (/[\r\n]/.test(key)) throw new Error('API key 不能換行')
  if (mode === 'gateway' && isPlain(next.baseUrl) && settings.plainOk !== next.baseUrl) {
    if (s.plainOk !== next.baseUrl) return { confirm: next.baseUrl, message: `${next.baseUrl} 沒有加密（http）。金鑰與簡報內容會以明文傳送，同一個網路上的人可能看得到。請先向公司確認有沒有 https 網址。` }
    next.plainOk = next.baseUrl
  }
  return { next, key }
}

// ---- 目前的簡報 ----
let win, cur = null
const storeFile = dir => data('decks', createHash('sha256').update(dir).digest('hex').slice(0, 24) + '.json')

async function open(dir) {
  dir = fs.realpathSync(dir)
  if (cur?.engine.running) { if (cur.dir === dir) return; throw new Error('目前的簡報還在執行，請先停止。') }
  const store = readJson(storeFile(dir), {})
  if (store.pending?.type === 'review') store.pending.questions ||= noteQuestions(store.pending.note) // 舊版存下的審閱沒有題目
  const deck = new Deck({ dir, pluginDir, pyDir, env: toolEnv(), tmpDir: app.getPath('temp'), store })
  // 舊版只把核准存在簡報資料夾。已經在這個應用裡進行的簡報沿用一次，其他來源的紀錄要重新核准
  if (store.approval === undefined) store.approval = store.sessionId || store.log?.length ? deck.diskApproval() : null
  const engine = new Engine({ deck, store, cliPath: cliPath() })
  const qa = new QA(dir)
  try { qa.recover(data('engine', 'projects'), store.sessionId) } catch { /* 找不回舊問答時照常開啟 */ }
  engine.toolDirs = [data('python')]
  cur = { dir, deck, engine, store, qa, files: null, loaded: new Map() }
  const me = cur
  if (store.queued?.length) { putBack(me, store.queued); store.queued = [] } // 上次關閉時還在排隊的內容
  me.save = () => { clearTimeout(me.timer); me.timer = null; writeJson(storeFile(dir), store) }
  engine.on('save', me.save)
  engine.on('returned', b => putBack(me, b))
  engine.on('change', () => { if (cur === me) push() })
  engine.on('stderr', d => process.env.DECK_APP_DEBUG && process.stderr.write(d))
  settings.recent = [dir, ...(settings.recent || []).filter(d => d !== dir)].slice(0, 12); saveSettings()
  me.save(); await refresh()
}
/** 把沒有送出的排隊內容放回原處：評語回清單、答案回題目、訊息回輸入欄。 */
function putBack(c, list) {
  const d = c.store.drafts ||= {}, n = { c: 0, a: 0, m: 0 }, say = t => { d.msg = [d.msg, t].filter(Boolean).join('\n'); n.m++ }
  for (const b of list) {
    for (const g of b.groups || []) { d[g.key] = [...g.comments, ...(d[g.key] || [])].map((x, i) => ({ ...x, id: i + 1 })); n.c += g.comments.length }
    if (b.answers && (!c.store.pending || c.store.pending.id === b.pending.id)) { c.store.pending = b.pending; d[b.pending.id] = b.answers; n.a++ } else if (b.answers) say(b.answersText)
    else if (b.pending && !c.store.pending) c.store.pending = b.pending
    if (b.text) say(b.text)
  }
  const what = [n.c && `${n.c} 則評語放回清單`, n.a && '問題的回答放回題目', n.m && `${n.m} 則訊息放回輸入欄`].filter(Boolean).join('，')
  c.engine.log('info', `排隊中的內容沒有送出，已放回原處：${what}。`, { back: true })
}
async function refresh() {
  const me = cur
  if (!me) return
  try { me.files = await me.deck.state(); me.fileError = '' } catch (e) { me.fileError = e.message }
}
function snapshot() {
  const s = { settings: publicSettings(), recent: (settings.recent || []).map(d => ({ dir: d, name: path.basename(d), exists: fs.existsSync(d) })), deck: null }
  if (cur) {
    const { engine, store } = cur
    s.deck = {
      dir: cur.dir, name: path.basename(cur.dir), files: cur.files, versions: engine.versions.list(), qa: cur.qa.read(), fileError: cur.fileError, running: engine.running, queue: engine.queue.map(q => q.shown || ''), autoRun: engine.autoRun, alerts: store.alerts || [],
      log: store.log, pending: store.pending, drafts: store.drafts || {}, cost: store.cost || 0, started: !!store.sessionId || store.log.length > 0,
      permissions: [...engine.permissions.values()].map(({ done, ...p }) => p),
    }
  }
  return s
}
let timer
function push() {
  clearTimeout(timer)
  timer = setTimeout(async () => { await refresh(); if (win && !win.isDestroyed()) win.webContents.send('change', snapshot()) }, 120)
}
function need() { if (!cur) throw new Error('請先開啟簡報'); return cur }
function ready() {
  const c = need()
  if (!getKey()) throw new Error('請先到「連線設定」填寫 API key')
  c.engine.env = engineEnv(); c.engine.model = (settings.model || '').trim()
  return c
}
const str = (v, max = 20000) => { if (typeof v !== 'string' || v.length > max) throw new Error('內容格式不正確'); return v }

/** 取出目前這組問題的回答，並確認回答的是同一組。 */
function reply(c, r) {
  const p = c.store.pending
  if (!r) return ''
  if (p?.id !== r.id) throw new Error('這組問題已經處理過了')
  return p.type === 'questions' ? answersMessage(p, r.answers) : reviewReply(p, r.answers)
}
function record(c, p, r, agreed) {
  try { c.qa.add(p, r.answers, agreed) } catch (e) { c.engine.log('error', '問答紀錄沒有存成功：' + e.message) }
}
const stamp = (c, rel) => { const s = fs.statSync(c.deck.inside(rel)); return `${s.mtimeMs}:${s.size}` }
const dropDraft = (c, key) => { if (c.store.drafts) delete c.store.drafts[key] }

function clean(c) {
  if (!c.kind && !c.text) throw new Error('評語沒有內容')
  return {
    page: Number.isInteger(c.page) ? c.page : undefined, object: str(c.object, 400), objectId: Number.isInteger(c.objectId) ? c.objectId : undefined,
    region: Array.isArray(c.region) && c.region.length === 4 ? c.region.map(Number) : undefined, kind: str(c.kind, 40), text: str(c.text),
    image: typeof c.image === 'string' && c.image.length < 4e6 ? c.image : undefined,
  }
}

const handlers = {
  async state() { await refresh(); return snapshot() },

  async settingsTest(s) {
    const c = checkSettings(s); if (c.confirm) return c
    if (c.next.plainOk !== settings.plainOk) { settings.plainOk = c.next.plainOk; saveSettings() }
    return testConnection({ ...c.next, apiKey: c.key || getKey() }, (u, i) => net.fetch(u, { ...i, credentials: 'omit' }))
  },
  settingsSave(s) {
    if (cur?.engine.running) throw new Error('AI 執行中，請先停止再更改連線設定。')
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
    const r = await dialog.showOpenDialog(win, { title: '選擇公司的根憑證（PEM）', properties: ['openFile'], filters: [{ name: '憑證', extensions: ['pem', 'crt', 'cer'] }] })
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
    if (r.code !== 0) throw new Error('無法建立 Python 環境：' + r.err.trim().slice(-300))
    const exe = path.join(venvBin(), process.platform === 'win32' ? 'python.exe' : 'python3')
    const p = await run(exe, ['-m', 'pip', 'install', '--disable-pip-version-check', 'python-pptx', 'pymupdf'], { env: toolEnv(), timeout: 600000 })
    if (p.code !== 0) throw new Error('套件安裝失敗：' + p.err.trim().slice(-300))
    if (cur) { cur.deck.env = toolEnv(); cur.deck.py = null }
    return handlers.envCheck()
  },

  async deckCreate({ name }) {
    name = str(name, 80).trim()
    if (!name || /[\\/:*?"<>|]/.test(name) || name.startsWith('.')) throw new Error('名稱不能空白，也不能包含 \\ / : * ? " < > |')
    const r = await dialog.showOpenDialog(win, { title: '選擇存放位置', buttonLabel: '放在這裡', properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled) return null
    const dir = path.join(r.filePaths[0], name)
    if (fs.existsSync(dir)) throw new Error('這個位置已經有同名的資料夾')
    fs.mkdirSync(dir); await open(dir); return snapshot()
  },
  async deckPick() {
    const r = await dialog.showOpenDialog(win, { title: '開啟簡報資料夾', properties: ['openDirectory'] })
    if (r.canceled) return null
    await open(r.filePaths[0]); return snapshot()
  },
  async deckOpen(dir) { if (!settings.recent?.includes(dir)) throw new Error('請用「開啟資料夾」選取'); await open(dir); return snapshot() },
  deckClose() { if (cur?.engine.running) throw new Error('AI 執行中，請先停止。'); cur = null; return snapshot() },
  deckForget(dir) { settings.recent = (settings.recent || []).filter(d => d !== dir); saveSettings(); return snapshot() },

  async pickFiles() {
    const c = need()
    const r = await dialog.showOpenDialog(win, { title: '加入素材', properties: ['openFile', 'multiSelections'] })
    const names = []
    for (const f of r.canceled ? [] : r.filePaths) {
      if (path.dirname(f) === c.dir) { names.push(path.basename(f)); continue }
      let n = path.basename(f), i = 1
      while (fs.existsSync(path.join(c.dir, n))) n = path.basename(f, path.extname(f)) + `-${++i}` + path.extname(f)
      fs.copyFileSync(f, path.join(c.dir, n), fs.constants.COPYFILE_EXCL); names.push(n)
    }
    return names
  },
  start({ task, files }) {
    const c = ready(), list = (files || []).map(f => str(f, 400))
    if (c.engine.running) throw new Error('已經開始了，AI 正在處理。')
    const text = str(task).trim() + (list.length ? `\n素材檔案：${list.join('、')}` : '')
    dropDraft(c, 'task')
    c.engine.send(`/deck-kit:deck . ${text}`, text)
  },
  send(text) {
    const c = ready(); text = str(text).trim(); if (!text) return
    dropDraft(c, 'msg')
    c.engine.send(text.startsWith('/') ? ' ' + text : text, text, { back: { text } })
  },
  /** groups：[{ target, key, comments }]，一次送出一份或多份文件的評語。 */
  comments({ groups, review }) {
    const c = ready(), text = reply(c, review), p = c.store.pending, store = c.store
    const list = groups.filter(g => g.comments.length).map(g => ({ target: str(g.target, 400), key: str(g.key, 500), raw: g.comments, comments: g.comments.map(clean) }))
    const n = list.reduce((a, g) => a + g.comments.length, 0)
    if (!n && !text) throw new Error('沒有評語或回答')
    const ask = p?.type === 'questions', own = p && 'c:' + (p.pptx || p.stage)
    const answers = !!p && (!!text || (!ask && list.some(g => g.key === own)))
    for (const g of list) dropDraft(c, g.key)
    if (text) dropDraft(c, review.id)
    const content = [...(text ? [{ type: 'text', text: text + (ask ? '' : '\n\n使用者還沒有同意這一版。請依回答調整，再次呼叫 request_review。') }] : []), ...list.flatMap(g => commentsMessage(g.target, g.comments))]
    const line = (x, i) => `${i + 1}. ${x.page ? 'P' + x.page + ' ' : ''}${x.object}：${[x.kind, x.text].filter(Boolean).join('，')}`
    const shown = [text && ask ? `已回答「${p.title}」的 ${p.questions.length} 題` : text, ...list.map(g => `送出 ${g.comments.length} 則評語（${g.target}）\n${g.comments.map(line).join('\n')}`)].filter(Boolean).join('\n\n')
    c.engine.send(content, shown, {
      answers, back: { groups: list.map(g => ({ key: g.key, comments: g.raw })), ...(answers ? { pending: p } : {}), ...(text ? { answers: review.answers, answersText: text } : {}) },
      start() {
        if (text) record(c, p, review)
        // 留下這一輪的評語，改完後可以逐則對照
        for (const g of list) (store.drafts ||= {})['l:' + g.key.slice(2)] = { at: Date.now(), list: g.comments.map(({ page, object, kind, text: t }) => ({ page, object, kind, text: t })) }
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
    if (c.engine.running) throw new Error('AI 還在執行，請等這一輪結束再核准。')
    if (c.approving) throw new Error('正在處理上一次的核准。')
    c.approving = true
    try {
      const text = reply(c, review), own = p?.type === 'review' && p.stage === target
      if (text && target === 'ghostdeck') throw new Error('請先送出回答，等 AI 更新 ghost deck 後再核准。')
      const miss = own ? p.questions.filter(q => q.required && !answerText(review?.answers?.[q.id])).length : 0
      if (miss) throw new Error(`還有 ${miss} 題必填沒有回答。`)
      const label = { ghostdeck: 'ghost deck', storyline: '故事線', template: '樣板頁', final: '完稿' }[target]
      if (!label || (target !== 'ghostdeck' && !own)) throw new Error('不能核准這個項目')
      await refresh()
      if (c.fileError) throw new Error('讀不到簡報資料夾，沒有核准：' + c.fileError)
      const file = own && p.pptx, f = c.files.pptx.find(x => x.path === file)
      if (file && !f) throw new Error('找不到這份 pptx，不能同意。')
      if (!shown || (file ? f.mtime : c.files.hash[target]) !== shown) throw new Error('檔案在你看過之後有變更，已重新載入。請看過標示「有修改」的地方再核准。')
      if (file && c.loaded.get(file) !== stamp(c, file)) throw new Error('這份 pptx 還沒有成功載入，不能同意。')
      if (c.store.pending !== p || c.engine.running) throw new Error('狀態已經改變，請再確認一次。')
      if (target === 'ghostdeck') {
        const msg = await c.deck.approve(c.store.sessionId, shown)
        c.engine.send(msg + '\n使用者已在審稿畫面核准 ghost deck。請依流程進入步驟 5，先做 1 到 2 頁樣板頁；若是再核准，從原本中斷的地方繼續。', '核准 ghost deck', { answers: own })
      } else {
        if (text) record(c, p, review, label)
        if (review) dropDraft(c, review.id)
        if (file && path.dirname(c.deck.inside(file)) === c.deck.inside('.')) c.engine.versions.keep(path.basename(file), `已同意${label}`)
        c.engine.send(`使用者已審閱並同意${label}，請繼續下一步。` + (text ? `請把以下回答套用到後續內容。\n\n${text}` : ''), `同意${label}` + (text ? '\n\n' + text : ''), { answers: true })
      }
    } finally { c.approving = false }
    await refresh(); return snapshot()
  },
  permit({ id, ok, all }) { need().engine.permit(id, !!ok, !!all) },
  /** 處理「核准前出現 pptx」的提醒。do：open 開啟位置、back 放回、restore 還原成執行前、ok 保留現狀。 */
  async alert({ id, action }) {
    const c = need(), a = c.store.alerts?.find(x => x.id === id); if (!a) return snapshot()
    if (action === 'open') { const err = await shell.openPath(path.dirname(c.deck.inside(a.to || a.name))); if (err) throw new Error(err); return snapshot() }
    if (action !== 'ok' && c.engine.running) throw new Error('AI 執行中，請等這一輪結束或先停止。')
    if (action === 'back') c.deck.putBack(a.to, a.name)
    if (action === 'restore') c.engine.versions.restore(a.name, a.n)
    if (action !== 'ok') c.engine.log('info', action === 'back' ? `已把 ${a.name} 放回簡報資料夾` : `已把 ${a.name} 還原成指令執行前的內容`)
    c.store.alerts = c.store.alerts.filter(x => x !== a); c.save()
    await refresh(); return snapshot()
  },
  askAgain() { need().engine.autoRun = false; return snapshot() },
  stop() { need().engine.stop() },
  async pptx(rel) {
    const c = need(), at = stamp(c, str(rel, 1000)), d = await c.deck.pptx(rel)
    if (d.slides.length && stamp(c, rel) === at) c.loaded.set(rel, at)
    return d
  },
  async archive(rel) {
    const c = need()
    if (c.engine.running) throw new Error('AI 執行中，請先停止再整理檔案。')
    if (c.store.pending?.pptx && c.deck.inside(c.store.pending.pptx) === c.deck.inside(str(rel, 1000))) throw new Error('這份正在等你審閱，不能收起來。')
    if (['c:', 'e:'].some(k => c.store.drafts?.[k + rel]?.length)) throw new Error('這份還有評語沒送出，請先送出或刪除。')
    c.deck.archive(rel)
    await refresh(); return snapshot()
  },
  async restore({ name, n }) {
    const c = need()
    if (c.engine.running) throw new Error('AI 執行中，請先停止再還原。')
    if (['c:', 'e:'].some(k => c.store.drafts?.[k + str(name, 1000)]?.length)) throw new Error('目前版本還有評語沒送出，請先送出或刪除。')
    c.engine.versions.restore(name, n)
    c.engine.log('info', `已把 ${name} 還原成第 ${n} 版的內容`)
    await refresh(); return snapshot()
  },
  async openFile(rel) {
    const f = need().deck.inside(str(rel || '.', 1000))
    if (fs.statSync(f).isFile() && !/\.(pptx|md)$/i.test(f)) throw new Error('不支援的檔案')
    const err = await shell.openPath(f); if (err) throw new Error(err)
  },
}

app.whenReady().then(async () => {
  settings = { mode: 'anthropic', auth: 'bearer', baseUrl: '', model: '', recent: [], ...readJson(data('settings.json'), {}) }
  const page = path.join(here, 'ui', 'index.html'), url = pathToFileURL(page).href
  for (const [n, fn] of Object.entries(handlers)) {
    ipcMain.handle(n, async (e, arg) => {
      if (e.senderFrame?.url.split('#')[0] !== url) throw new Error('拒絕存取')
      try { return { ok: await fn(arg ?? {}) } } catch (x) { return { error: x.message } }
    })
  }
  session.defaultSession.setSpellCheckerEnabled(false) // 避免連到 Google 下載字典
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  win = new BrowserWindow({ width: 1360, height: 880, minWidth: 720, minHeight: 560, title: '簡報審稿台', show: !process.env.DECK_APP_HIDE,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } })
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https:\/\//.test(u)) shell.openExternal(u); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, u) => { if (u.split('#')[0] !== url) e.preventDefault() })
  win.on('close', e => {
    if (cur?.engine.running && dialog.showMessageBoxSync(win, { type: 'question', buttons: ['繼續執行', '停止並關閉'], defaultId: 0, cancelId: 0, message: 'AI 還在執行，要停止並關閉嗎？' }) === 0) e.preventDefault()
    else { cur?.engine.stop(); cur?.save() }
  })
  // 在其他程式改過檔案再切回來時，重新讀取
  win.on('focus', async () => {
    const c = cur, old = JSON.stringify(c?.files); if (!c) return
    await refresh(); if (cur === c && JSON.stringify(c.files) !== old) push()
  })
  win.loadFile(page)
})
app.on('window-all-closed', () => app.quit())
app.on('second-instance', () => { win?.restore(); win?.focus() })
