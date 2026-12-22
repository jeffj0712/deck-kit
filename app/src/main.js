import { app, BrowserWindow, dialog, ipcMain, net, safeStorage, shell, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { testConnection, buildEnv, normalizeBase } from './connection.js'
import { Deck, run } from './deck.js'
import { QA } from './qa.js'
import { Engine, answersMessage, commentsMessage, noteQuestions, reviewReply } from './engine.js'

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
const engineEnv = () => buildEnv({ ...settings, apiKey: getKey() }, { configDir: data('engine'), extraPath: extraPath() })
const toolEnv = () => buildEnv({ mode: 'anthropic', apiKey: '' }, { configDir: data('engine'), extraPath: extraPath() })
const cliPath = () => {
  if (!packed) return undefined
  const require = createRequire(import.meta.url), exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
  for (const s of ['', '-musl']) {
    try { return require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${s}/${exe}`).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep) } catch { /* 試下一個 */ }
  }
}

// ---- 目前的簡報 ----
let win, cur = null
const storeFile = dir => data('decks', createHash('sha256').update(dir).digest('hex').slice(0, 24) + '.json')

async function open(dir) {
  dir = fs.realpathSync(dir)
  if (cur?.engine.running) { if (cur.dir === dir) return; throw new Error('目前的簡報還在執行，請先停止。') }
  const store = readJson(storeFile(dir), {})
  if (store.pending?.type === 'review') store.pending.questions ||= noteQuestions(store.pending.note) // 舊版存下的審閱沒有題目
  const deck = new Deck({ dir, pluginDir, pyDir, env: toolEnv(), tmpDir: app.getPath('temp') })
  const engine = new Engine({ deck, store, cliPath: cliPath() })
  const qa = new QA(dir)
  try { qa.recover(data('engine', 'projects'), store.sessionId) } catch { /* 找不回舊問答時照常開啟 */ }
  cur = { dir, deck, engine, store, qa, files: null }
  const me = cur
  engine.on('save', () => writeJson(storeFile(dir), store))
  engine.on('change', () => { if (cur === me) push() })
  engine.on('stderr', d => process.env.DECK_APP_DEBUG && process.stderr.write(d))
  settings.recent = [dir, ...(settings.recent || []).filter(d => d !== dir)].slice(0, 12); saveSettings()
  await refresh()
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
      dir: cur.dir, name: path.basename(cur.dir), files: cur.files, versions: engine.versions.list(), qa: cur.qa.read(), fileError: cur.fileError, running: engine.running, queued: engine.queue.length,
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
function record(c, r, agreed) {
  try { c.qa.add(c.store.pending, r.answers, agreed) } catch (e) { c.engine.log('error', '問答紀錄沒有存成功：' + e.message) }
}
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
    return testConnection({ mode: s.mode, baseUrl: s.baseUrl, model: s.model, apiKey: str(s.apiKey || '').trim() || getKey() }, (u, i) => net.fetch(u, { ...i, credentials: 'omit' }))
  },
  settingsSave(s) {
    if (cur?.engine.running) throw new Error('AI 執行中，請先停止再更改連線設定。')
    const mode = s.mode === 'gateway' ? 'gateway' : 'anthropic'
    const next = { ...settings, mode, model: str(s.model || '', 200).trim(), auth: s.auth === 'x-api-key' ? 'x-api-key' : 'bearer', baseUrl: mode === 'gateway' ? normalizeBase(s.baseUrl) : settings.baseUrl || '' }
    const key = str(s.apiKey || '').trim()
    // 換了端點就要重填金鑰，避免把甲處的金鑰送到乙處
    if (!key && (mode !== settings.mode || next.baseUrl !== settings.baseUrl) && getKey()) throw new Error('更換連線方式或網址時，請重新填寫 API key。')
    if (/[\r\n]/.test(key)) throw new Error('API key 不能換行')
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
    const text = str(task).trim() + (list.length ? `\n素材檔案：${list.join('、')}` : '')
    c.engine.send(`/deck-kit:deck . ${text}`, text)
  },
  send(text) { const c = ready(); text = str(text).trim(); if (text.startsWith('/')) text = ' ' + text; if (text) c.engine.send(text, text) },
  comments({ target, key, comments, review }) {
    const c = ready(), list = comments.map(clean), text = reply(c, review), p = c.store.pending
    if (!list.length && !text) throw new Error('沒有評語或回答')
    if (text) record(c, review)
    dropDraft(c, str(key, 500)); if (review) dropDraft(c, review.id)
    const ask = p?.type === 'questions'
    const content = [...(text ? [{ type: 'text', text: text + (ask ? '' : '\n\n使用者還沒有同意這一版。請依回答調整，再次呼叫 request_review。') }] : []), ...(list.length ? commentsMessage(str(target, 400), list) : [])]
    const shown = text && ask ? `已回答「${p.title}」的 ${p.questions.length} 題` : text
    c.engine.send(content, [shown, list.length ? `送出 ${list.length} 則評語（${target}）` : ''].filter(Boolean).join('\n\n') + (list.length ? '\n' : '') + list.map((x, i) => `${i + 1}. ${x.page ? 'P' + x.page + ' ' : ''}${x.object}：${[x.kind, x.text].filter(Boolean).join('，')}`).join('\n'))
  },
  draft({ key, value }) {
    const c = need(); c.store.drafts ||= {}
    if (value == null) delete c.store.drafts[str(key, 500)]; else c.store.drafts[str(key, 500)] = value
    writeJson(storeFile(c.dir), c.store)
  },
  async approve({ target, review }) {
    const c = ready()
    if (c.engine.running) throw new Error('AI 還在執行，請等這一輪結束再核准。')
    const text = reply(c, review)
    if (text && target === 'ghostdeck') throw new Error('請先送出回答，等 AI 更新 ghost deck 後再核准。')
    if (target === 'ghostdeck') {
      const msg = await c.deck.approve(c.store.sessionId)
      c.engine.send(msg + '\n使用者已在審稿畫面核准 ghost deck。請依流程進入步驟 5，先做 1 到 2 頁樣板頁；若是再核准，從原本中斷的地方繼續。', '核准 ghost deck')
    } else {
      const label = { storyline: '故事線', template: '樣板頁', final: '完稿' }[target]
      if (!label) throw new Error('不能核准這個項目')
      if (text) record(c, review, label)
      if (review) dropDraft(c, review.id)
      const file = c.store.pending?.pptx
      if (file && path.dirname(c.deck.inside(file)) === c.deck.inside('.')) c.engine.versions.keep(path.basename(file), `已同意${label}`)
      c.engine.send(`使用者已審閱並同意${label}，請繼續下一步。` + (text ? `請把以下回答套用到後續內容。\n\n${text}` : ''), `同意${label}` + (text ? '\n\n' + text : ''))
    }
    await refresh(); return snapshot()
  },
  permit({ id, ok, all }) { need().engine.permit(id, !!ok, !!all) },
  stop() { need().engine.stop() },
  pptx(rel) { return need().deck.pptx(str(rel, 1000)) },
  async archive(rel) {
    const c = need()
    if (c.engine.running) throw new Error('AI 執行中，請先停止再整理檔案。')
    if (c.store.pending?.pptx && c.deck.inside(c.store.pending.pptx) === c.deck.inside(str(rel, 1000))) throw new Error('這份正在等你審閱，不能收起來。')
    if (c.store.drafts?.['c:' + rel]?.length) throw new Error('這份還有評語沒送出，請先送出或刪除。')
    c.deck.archive(rel)
    await refresh(); return snapshot()
  },
  async restore({ name, n }) {
    const c = need()
    if (c.engine.running) throw new Error('AI 執行中，請先停止再還原。')
    if (c.store.drafts?.['c:' + str(name, 1000)]?.length) throw new Error('目前版本還有評語沒送出，請先送出或刪除。')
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
    else cur?.engine.stop()
  })
  win.loadFile(page)
})
app.on('window-all-closed', () => app.quit())
app.on('second-instance', () => { win?.restore(); win?.focus() })
