// 用假的 API 跑真正的 AI 引擎：確認提問、評語、關卡與核准都會生效。需要 Python 3 與 python-pptx。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mock } from './mock-api.js'
import { Deck } from '../src/deck.js'
import { Engine, answersMessage, commentsMessage, isCheckScript, isRenderOutput, noteQuestions, reviewReply, roundLabel } from '../src/engine.js'
import { QA, parseAnswers } from '../src/qa.js'
import { buildEnv } from '../src/connection.js'

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pluginDir = path.join(app, '..', 'plugins', 'deck-kit')
const GHOST = '## P1\n- 故事線節點：[1]\n- 標題：三成案件卡在徵審\n- 支撐點：\n  1. 甲\n  2. 乙\n- 圖表：長條圖\n- 資料來源：FSD\n- 附錄頁：否\n'
const MAKE = `python3 -c "from pptx import Presentation; p=Presentation(); s=p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text='標題'; p.save('a.pptx')"`
const use = (name, input) => ({ type: 'tool_use', name, input })
const say = text => ({ type: 'text', text })

async function setup(t, script, gw = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-app-')), cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-cfg-'))
  const api = await mock(script)
  const env = buildEnv(gw ? { mode: 'gateway', baseUrl: api.url, apiKey: 'corp-key', auth: 'bearer', model: 'corp-model' } : {}, { configDir: cfg })
  const deck = new Deck({ dir, pluginDir, pyDir: path.join(app, 'py'), env })
  const engine = new Engine({ deck, env, model: 'corp-model', store: {} })
  t.after(() => { engine.stop(); api.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cfg, { recursive: true, force: true, maxRetries: 5 }) })
  return { dir, api, deck, engine }
}
const results = api => api.reqs.flatMap(r => r.body.messages || []).flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(b => b.type === 'tool_result').map(b => JSON.stringify(b.content))

test('提問會變成卡片，等待期間不能做其他事，答案送回同一個對話', { timeout: 90000 }, async t => {
  const q = { title: '確認', questions: [{ id: 'd', question: '要決定什麼？', options: ['A', 'B'], required: true }] }
  const { dir, api, engine } = await setup(t, [[use('mcp__deck__ask_questions', q)], [use('Write', { file_path: 'x.md', content: 'x' })], [say('等你回答')], [say('收到')]])
  await engine.send('/deck-kit:deck . 測試', '開始')
  assert.equal(engine.store.pending.type, 'questions'); assert.equal(engine.store.pending.questions[0].question, '要決定什麼？')
  assert.equal(fs.existsSync(path.join(dir, 'x.md')), false)
  assert.ok(results(api).some(s => s.includes('正在等使用者回覆')))
  const sid = engine.store.sessionId
  await engine.send(answersMessage(engine.store.pending, { d: 'A' }), '已回答')
  assert.equal(engine.store.pending, null); assert.equal(engine.store.sessionId, sid)
  assert.ok(JSON.stringify(api.reqs.at(-1).body.messages).includes('答：A'))
  assert.equal(api.reqs.filter(r => r.url.includes('/messages')).every(r => r.headers.authorization === 'Bearer corp-key' && r.body.model === 'corp-model'), true)
})

test('未核准會擋下 pptx；核准後放行；改了 ghost deck 核准失效', { timeout: 120000 }, async t => {
  const { dir, api, deck, engine } = await setup(t, [[use('Bash', { command: MAKE })], [say('被擋')], [use('mcp__deck__request_review', { stage: 'ghostdeck' })], [say('請審閱')], [use('Bash', { command: MAKE })], [say('好了')]])
  fs.writeFileSync(path.join(dir, 'ghostdeck.md'), GHOST)
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => p.done(true, false)) })
  await engine.send('做簡報')
  assert.equal(fs.existsSync(path.join(dir, 'a.pptx')), false); assert.ok(results(api).some(s => s.includes('尚未經使用者核准')))
  await engine.send('繼續')
  assert.equal(engine.store.pending.stage, 'ghostdeck')
  assert.equal((await deck.state()).approval, 'none')
  await engine.send(await deck.approve(engine.store.sessionId))
  assert.equal(fs.existsSync(path.join(dir, 'a.pptx')), true)
  const v = await deck.pptx('a.pptx')
  assert.equal(v.slides[0].shapes[0].text, '標題'); assert.equal(v.slides[0].shapes[0].box.length, 4)
  fs.appendFileSync(path.join(dir, 'ghostdeck.md'), '- 備註：改\n')
  assert.equal((await deck.state()).approval, 'stale')
})

test('AI 不能自己核准，也不能沒問過就執行指令或寫到資料夾外', { timeout: 120000 }, async t => {
  const out = path.join(os.tmpdir(), 'deck-outside-' + process.pid + '.txt')
  const { dir, engine } = await setup(t, [[use('Write', { file_path: '.deck/approved.json', content: '{}' })], [use('Bash', { command: 'touch ran' })], [use('Write', { file_path: out, content: 'x' })], [use('Write', { file_path: 'ok.md', content: 'x' })], [say('完')]])
  fs.writeFileSync(path.join(dir, 'ghostdeck.md'), GHOST)
  const asked = []
  engine.on('change', () => { for (const p of engine.permissions.values()) { asked.push(p.tool); queueMicrotask(() => p.done(false)) } })
  await engine.send('試試看')
  assert.deepEqual(['.deck/approved.json', 'ran'].map(f => fs.existsSync(path.join(dir, f))), [false, false])
  assert.equal(fs.existsSync(out), false); assert.equal(fs.existsSync(path.join(dir, 'ok.md')), true)
  assert.ok(asked.includes('Bash') && asked.includes('Write'))
})

test('停止後不會卡住', { timeout: 60000 }, async t => {
  const { engine } = await setup(t, [[use('Bash', { command: 'touch ran' })]])
  engine.on('change', () => { if (engine.permissions.size) engine.stop() })
  await engine.send('跑'); assert.equal(engine.running, false); assert.equal(engine.permissions.size, 0)
})

test('關卡腳本無法執行時擋下，不放行', async t => {
  const { deck, engine } = await setup(t, [])
  deck.scripts = '/nope'
  const r = await engine.preTool({ tool_name: 'Bash', tool_input: { command: 'ls' } })
  assert.equal(r.hookSpecificOutput.permissionDecision, 'deny')
})

test('評語帶物件、範圍與截圖；自動放行只限檢查腳本', () => {
  const b = commentsMessage('a.pptx', [{ page: 3, object: '圖表', objectId: 7, region: [1.4, 2, 3, 4], kind: '數字有誤', text: '請核對', image: 'data:image/png;base64,AAAA' }])
  assert.match(b[1].text, /P3 圖表（物件編號 7）[\s\S]*1, 2, 3, 4[\s\S]*請核對/); assert.equal(b[2].source.data, 'AAAA')
  const s = '/p/scripts/'
  assert.equal(isCheckScript(`sh "${s}py.sh" "${s}check_deck.py" a.pptx`, '/p'), true)
  for (const c of [`sh "${s}py.sh" "${s}check_deck.py" a; rm x`, `sh "${s}py.sh" "${s}check_deck.py" a --out=/x`, `sh "${s}py.sh" "${s}finalize_deck.py" a --write`, `sh "${s}py.sh" "${s}../x/check_deck.py"`, `sh "${s}py.sh" "${s}check_deck.py" "$(id)"`, 'ls']) assert.equal(isCheckScript(c, '/p'), false, c)
})

test('審閱時的問題可以逐題回答，寫在說明裡的編號問句也會變成題目', { timeout: 90000 }, async t => {
  const note = '樣板頁有 2 頁。\n請確認這幾點：\n1. 密度：要加字，還是縮小卡片？\n2. 配色可以嗎？\n3. 已檢查用語。'
  const q = [{ id: 'd', question: '要加字嗎？', options: ['加字', '縮小卡片'] }]
  const { dir, engine } = await setup(t, [[use('mcp__deck__request_review', { stage: 'storyline', note })], [say('請審閱')], [use('mcp__deck__request_review', { stage: 'storyline', note, questions: q })], [say('請審閱')]])
  fs.writeFileSync(path.join(dir, 'storyline.md'), '# 主張')
  await engine.send('做簡報')
  assert.deepEqual(engine.store.pending.questions.map(x => x.question), ['密度：要加字，還是縮小卡片？', '配色可以嗎？'])
  const text = reviewReply(engine.store.pending, { note1: ['縮小卡片'], _reply: '標題再短一點' })
  assert.match(text, /縮小卡片？\n   答：縮小卡片\n2\. 配色可以嗎？\n   答：（沒有回答）\n補充說明：標題再短一點/)
  assert.equal(reviewReply(engine.store.pending, { note1: '', _reply: ' ' }), '')
  await engine.send(text)
  assert.deepEqual(engine.store.pending.questions, q)
  assert.deepEqual(noteQuestions(undefined), [])
})

test('讀取縮圖暫存資料夾不必詢問，其他位置與寫入照常詢問', async t => {
  const { dir, engine } = await setup(t, [])
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-kit-render-')), other = fs.mkdtempSync(path.join(os.tmpdir(), 'other-'))
  t.after(() => { for (const d of [out, other]) fs.rmSync(d, { recursive: true, force: true }) })
  fs.writeFileSync(path.join(out, 'p02.png'), 'x'); fs.writeFileSync(path.join(other, 'a.png'), 'x')
  fs.symlinkSync(path.join(other, 'a.png'), path.join(out, 'link.png'))
  const asked = async (name, file) => {
    const r = engine.canUse(name, { file_path: file }, {}), n = engine.permissions.size
    for (const p of engine.permissions.values()) p.done(false)
    await r; return n === 1
  }
  assert.equal(await asked('Read', path.join(out, 'p02.png')), false)
  assert.equal(await asked('Read', path.join(dir, 'a.md')), false)
  assert.equal(await asked('Write', path.join(out, 'p02.png')), true)
  assert.equal(await asked('Read', path.join(other, 'a.png')), true)
  assert.equal(await asked('Read', path.join(out, 'link.png')), true)
  assert.equal(await asked('Read', path.join(out, '..', path.basename(other), 'a.png')), true)
  // macOS 的暫存路徑是連結（/var 指向 /private/var），兩種寫法都要認得
  const alias = path.join(other, 'tmp'); fs.symlinkSync(os.tmpdir(), alias)
  assert.equal(isRenderOutput(path.join(alias, path.basename(out), 'p02.png')), true)
  assert.equal(isRenderOutput(path.join(out, 'p02.png'), alias), true)
})

test('使用者手動改過的 pptx 會先備份並提醒 AI；評語可以只有類型', { timeout: 90000 }, async t => {
  const { dir, api, deck, engine } = await setup(t, [[say('一')], [say('二')], [say('三')]])
  const f = path.join(dir, 'a.pptx'); fs.writeFileSync(f, '初版')
  await engine.send('開始')
  fs.writeFileSync(f, '手改'); fs.utimesSync(f, new Date(), new Date(Date.now() + 5000))
  await engine.send(commentsMessage('a.pptx', [{ page: 1, object: '圖形', kind: '刪除', text: '' }]))
  const sent = JSON.stringify(api.reqs.at(-1).body.messages.at(-1))
  assert.match(sent, /手動改過或還原了：a\.pptx/); assert.match(sent, /類型：刪除/)
  await engine.send('繼續')
  const l = engine.versions.list()['a.pptx']
  assert.deepEqual(l.map(v => v.label), ['你手動修改', '原有檔案'])
  assert.equal(fs.readFileSync(path.join(dir, l[0].path), 'utf8'), '手改')
  assert.equal(deck.archive('a.pptx'), '舊版/a.pptx'); assert.deepEqual((await deck.state()).pptx, [])
})

test('版本紀錄：有變更才存、限制數量、保留同意過的版本、可以還原', async t => {
  const { dir, engine } = await setup(t, []), v = engine.versions, f = path.join(dir, 'a.pptx')
  const put = (s, n) => { fs.writeFileSync(f, s); fs.utimesSync(f, 1000 + n, 1000 + n) }
  put('1', 1); v.saveAll('AI'); v.saveAll('AI'); put('1', 2); v.saveAll('AI')
  assert.equal(v.list()['a.pptx'].length, 1)
  v.keep('a.pptx', '已同意樣板頁')
  for (let i = 2; i <= 14; i++) { put(String(i), i + 5); v.saveAll('AI') }
  let l = v.list()['a.pptx']
  assert.deepEqual(l.map(x => x.n), [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 1])
  assert.equal(fs.readdirSync(path.join(dir, '.deck', 'versions')).length, 12)
  put('未存', 50); v.restore('a.pptx', 1)
  assert.equal(fs.readFileSync(f, 'utf8'), '1'); fs.appendFileSync(f, 'x') // 工作檔仍可寫入
  l = v.list()['a.pptx']
  assert.deepEqual(l.slice(0, 2).map(x => [x.n, x.label]), [[16, '還原自第 1 版'], [15, '還原前的內容']])
  assert.equal(fs.readFileSync(path.join(dir, l[1].path), 'utf8'), '未存')
  assert.throws(() => v.restore('a.pptx', 3), /找不到/)
  assert.equal(roundLabel('使用者對這次審閱的回答：\n1. 甲\n\n送出 2 則評語（a.pptx）\n1. P1'), '依你的回答、2 則評語修改')
  assert.equal(roundLabel('同意樣板頁\n\n使用者對這次審閱的回答：'), 'AI：同意樣板頁'); assert.equal(roundLabel(), 'AI：修改')
})

test('問答紀錄會全部留存，舊版的問答可以從對話紀錄找回', async t => {
  const { dir } = await setup(t, []), cfg = path.join(dir, 'projects'), sid = 'abc-1'
  const ask = { type: 'questions', title: '開工前', questions: [{ id: 'd', question: '要決定什麼？' }, { id: 'e', question: '聽眾？' }] }
  const rev = { type: 'review', stage: 'template', pptx: 'a.pptx', questions: [{ id: 'n', question: '配色可以嗎？' }] }
  const user = (text, uuid) => JSON.stringify({ type: 'user', uuid, timestamp: '2026-12-22T01:00:00Z', message: { content: [{ type: 'text', text }] } })
  fs.mkdirSync(path.join(cfg, 'p'), { recursive: true })
  const first = answersMessage(ask, { d: ['核准', '編預算\n分兩期'], _reply: '先看成本' })
  fs.writeFileSync(path.join(cfg, 'p', sid + '.jsonl'), [user('做簡報', 'a'), user(first, 'b'), user(first, 'b'), '壞掉的一行',
    user('使用者已審閱並同意樣板頁，請繼續下一步。請把以下回答套用到後續內容。\n\n' + reviewReply(rev, { n: '可以' }) + '\n\n使用者在上一輪之後手動改過', 'c')].join('\n'))
  const qa = new QA(dir); qa.recover(cfg, sid)
  assert.deepEqual(qa.read().map(e => [e.stage, e.title, e.agreed, e.items, e.extra]), [
    ['提問', '開工前', undefined, [{ q: '要決定什麼？', a: '核准、編預算\n分兩期' }, { q: '聽眾？', a: '' }], '先看成本'],
    ['審閱', '', '樣板頁', [{ q: '配色可以嗎？', a: '可以' }], '']])
  qa.add(rev, { n: '換一組' }); new QA(dir).recover(cfg, sid)
  const l = new QA(dir).read()
  assert.equal(l.length, 3); assert.equal(l[2].stage, '審閱樣板頁'); assert.equal(l[2].items[0].a, '換一組')
  assert.equal(parseAnswers('一般訊息'), null)
  fs.writeFileSync(path.join(dir, '.deck', 'qa.json'), '{壞'); assert.deepEqual(new QA(dir).read(), [])
  assert.equal(fs.readdirSync(path.join(dir, '.deck')).some(f => f.startsWith('qa.json.壞檔')), true)
})
