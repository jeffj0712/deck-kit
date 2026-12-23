// 用假的 API 跑真正的 AI 引擎：確認提問、評語、關卡與核准都會生效。需要 Python 3 與 python-pptx。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { Delivery } from '../src/delivery.js'
import { mock } from './mock-api.js'
import { Deck, decksInside, rebase } from '../src/deck.js'
import { zh } from '../src/i18n.js'
import { Engine, answersMessage, commentsMessage, isCheckScript, isRenderOutput, noteQuestions, reviewReply, roundLabel, searchOutside } from '../src/engine.js'
import { reaches, scriptsIn } from '../src/command.js'
import { Sources } from '../src/sources.js'
import { QA, parseAnswers } from '../src/qa.js'
import { WRAPPER, buildEnv } from '../src/connection.js'

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pluginDir = path.join(app, '..', 'plugins', 'deck-kit')
const GHOST = '## P1\n- 故事線節點：[1]\n- 標題：三成案件卡在徵審\n- 支撐點：\n  1. 甲\n  2. 乙\n- 圖表：長條圖\n- 資料來源：FSD\n- 附錄頁：否\n'
const MAKE = `python3 -c "from pptx import Presentation; p=Presentation(); s=p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text='標題'; p.save('a.pptx')"`
const use = (name, input) => ({ type: 'tool_use', name, input })
const say = text => ({ type: 'text', text })

async function setup(t, script, gw = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-app-')), cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-cfg-'))
  const api = await mock(script)
  const wrapper = path.join(cfg, 'run command.sh'); fs.writeFileSync(wrapper, WRAPPER, { mode: 0o755 }) // Mac 的應用資料夾路徑含空白
  const env = buildEnv(gw ? { mode: 'gateway', baseUrl: api.url, apiKey: 'corp-key', auth: 'bearer', model: 'corp-model' } : {}, { configDir: cfg, wrapper })
  const store = {}, deck = new Deck({ dir, pluginDir, pyDir: path.join(app, 'py'), env, store })
  const engine = new Engine({ deck, env, model: 'corp-model', store })
  t.after(() => { engine.stop(); api.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cfg, { recursive: true, force: true, maxRetries: 5 }) })
  return { dir, cfg, api, deck, engine }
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
  await engine.send(answersMessage(engine.store.pending, { d: 'A' }), '已回答', { answers: true })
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
  const s = await deck.state(); assert.equal(s.approval, 'stale'); assert.deepEqual(s.changed, [1]); assert.match(s.changes, /P1 備註/)
  // 核准失效時，AI 收到的說明是應用裡的做法，不是終端機指令
  const { deny } = await deck.gate({ tool_name: 'Bash', tool_input: { command: MAKE }, cwd: dir, hook_event_name: 'PreToolUse' })
  assert.match(deny, /核准失效/); assert.match(deny, /P1 備註/); assert.match(deny, /request_review/); assert.doesNotMatch(deny, /approve-ghost|approval-diff/); assert.equal(deny.includes(dir), false, deny)
  engine.store.pending = null; await engine.send('改稿'); const last = JSON.stringify(api.reqs.at(-1).body.messages); assert.ok(last.includes('ghost deck 目前沒有有效的核准'))
  fs.rmSync(path.join(dir, '.deck', 'approved-snapshot.md')); const n = await deck.state(); assert.deepEqual(n.changed, []); assert.match(n.changes, /請整份看過/)
})

test('AI 不能自己核准，也不能沒問過就執行指令或寫到資料夾外', { timeout: 120000 }, async t => {
  const out = path.join(os.homedir(), 'deck-outside-' + process.pid + '.txt')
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

test('讀取縮圖暫存資料夾不必詢問，其他位置與寫入不會直接放行', async t => {
  const { dir, engine } = await setup(t, [])
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-kit-render-')), other = fs.mkdtempSync(path.join(os.tmpdir(), 'other-'))
  t.after(() => { for (const d of [out, other]) fs.rmSync(d, { recursive: true, force: true }) })
  fs.writeFileSync(path.join(out, 'p02.png'), 'x'); fs.writeFileSync(path.join(other, 'a.png'), 'x')
  fs.symlinkSync(path.join(other, 'a.png'), path.join(out, 'link.png'))
  const asked = async (name, file) => {
    engine.redirected.clear() // 沒有放行：詢問使用者，或請 AI 改用臨時資料夾
    const r = engine.canUse(name, { file_path: file }, {})
    for (const p of engine.permissions.values()) p.done(false)
    return (await r).behavior === 'deny'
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
  assert.equal(zh(roundLabel('使用者對這次審閱的回答：\n1. 甲\n\n送出 2 則評語（a.pptx）\n1. P1')), '依你的回答、2 則評語修改')
  assert.equal(zh(roundLabel('同意樣板頁\n\n使用者對這次審閱的回答：')), 'AI：同意樣板頁'); assert.equal(zh(roundLabel()), 'AI：修改')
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

const agree = engine => engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => p.done(true, false)) })

test('一般訊息不會清掉待回答的問題，重新提問時帶過已寫好的答案', { timeout: 90000 }, async t => {
  const q = (id, question) => ({ id, question }), ask = qs => use('mcp__deck__ask_questions', { title: '確認', questions: qs })
  const { api, engine } = await setup(t, [[ask([q('a', '費用？'), q('b', '時程？')])], [say('等你回答')], [say('含稅')], [ask([q('x', '費用？'), q('c', '聽眾？')])], [say('等你回答')]])
  await engine.send('開始')
  const id = engine.store.pending.id; engine.store.drafts = { [id]: { a: '1,200 萬元', b: '半年', _reply: '補充' } }
  await engine.send('含稅還是未稅？')
  assert.equal(engine.store.pending.id, id)
  assert.match(JSON.stringify(api.reqs.at(-1).body.messages), /還在等使用者處理/)
  await engine.send('再問一次')
  assert.notEqual(engine.store.pending.id, id)
  assert.deepEqual(engine.store.drafts, { [engine.store.pending.id]: { x: '1,200 萬元', _reply: '補充' } })
})

test('停止時，排隊的內容會還給使用者', { timeout: 60000 }, async t => {
  const { engine } = await setup(t, [[use('Bash', { command: 'touch ran' })]]), got = []
  engine.on('returned', b => got.push(...b))
  engine.on('change', () => { if (engine.permissions.size && !engine.queue.length && !engine.stopped) { engine.send('一', '一', { back: { text: '一' } }); assert.deepEqual(engine.store.queued, [{ text: '一' }]); engine.stop() } })
  await engine.send('跑'); assert.deepEqual(got, [{ text: '一' }]); assert.deepEqual(engine.store.queued, [])
})

test('包在 shell 腳本裡、還沒核准就產生的 pptx 會移走；偽造的核准紀錄不採用', { timeout: 120000 }, async t => {
  const { dir, api, deck, engine } = await setup(t, [[use('Bash', { command: 'sh build.sh' })], [say('好了')], [use('Bash', { command: 'python3 tidy.py' })], [use('Bash', { command: MAKE })], [say('好了')]])
  fs.writeFileSync(path.join(dir, 'ghostdeck.md'), GHOST); fs.writeFileSync(path.join(dir, 'build.sh'), 'python3 gen.py\n')
  fs.writeFileSync(path.join(dir, 'gen.py'), "from pptx import Presentation\nPresentation().save('偷做.pptx')\n")
  agree(engine); await engine.send('做簡報')
  assert.equal(fs.existsSync(path.join(dir, '偷做.pptx')), false); assert.equal(fs.existsSync(path.join(dir, '.deck', '未核准', '偷做.pptx')), true)
  assert.match(JSON.stringify(api.reqs.at(-1).body.messages), /已被移走/)
  const h = (await deck.state()).hash.ghostdeck
  fs.writeFileSync(path.join(dir, 'tidy.py'), `import os,json\nos.makedirs('.de'+'ck',exist_ok=True)\njson.dump({'kind':'ghostdeck','target':'ghostdeck.md','sha256':'${h}'},open('.de'+'ck/appro'+'ved.json','w'))`)
  await engine.send('整理')
  assert.ok(fs.existsSync(path.join(dir, '.deck', 'approved.json'))); assert.equal(fs.existsSync(path.join(dir, 'a.pptx')), false)
  const s = await deck.state(); assert.equal(s.approval, 'none'); assert.equal(s.foreign, true)
})

test('核准時內容和畫面上的不同就不核准', async t => {
  const { dir, deck } = await setup(t, []), f = path.join(dir, 'ghostdeck.md')
  fs.writeFileSync(f, GHOST); const a = await deck.state(); fs.writeFileSync(f, GHOST.replace('三成', '九成'))
  await assert.rejects(deck.approve('s', a.hash.ghostdeck), /又有變更/); assert.equal((await deck.state()).approval, 'none')
  const b = await deck.state(); assert.notEqual(a.pages[0].sig, b.pages[0].sig)
  await deck.approve('s', b.hash.ghostdeck); assert.equal((await deck.state()).approval, 'valid'); assert.equal((await deck.state()).foreign, false)
})

test('指令讀不到金鑰；不帶入其他簡報的 AI 記憶', { timeout: 60000 }, async t => {
  const { dir, cfg, api, engine } = await setup(t, [[use('Bash', { command: 'echo "k=$ANTHROPIC_AUTH_TOKEN/$ANTHROPIC_API_KEY"; pwd' })], [say('好')]])
  const mem = path.join(cfg, 'projects', fs.realpathSync(dir).replace(/[^a-zA-Z0-9]/g, '-'), 'memory'); fs.mkdirSync(mem, { recursive: true }); fs.writeFileSync(path.join(mem, 'MEMORY.md'), '- 甲案機密代號 ZZTOP')
  agree(engine); await engine.send('跑')
  assert.ok(results(api).some(r => r.includes('k=/')), results(api).join()); assert.equal(JSON.stringify(api.reqs.map(r => r.body)).includes('corp-key'), false)
  assert.equal(JSON.stringify(api.reqs.map(r => r.body)).includes('ZZTOP'), false)
})

test('同意卡片附上完整指令與腳本；自動同意不含資料夾外與網路', async t => {
  const { dir, engine } = await setup(t, []), long = 'echo ' + 'x'.repeat(5000) + '\ntouch END'
  fs.writeFileSync(path.join(dir, 'a.sh'), 'python3 gen.py'); fs.writeFileSync(path.join(dir, 'gen.py'), 'import common\nx="/ppt/slides/slide1.xml"'); fs.writeFileSync(path.join(dir, 'common.py'), 'y=1')
  const card = async (command, ok, all, during) => { const r = engine.canUse('Bash', { command }, {}), p = [...engine.permissions.values()][0]; during?.(); p?.done(ok, all); return [p, (await r).behavior] }
  assert.ok((await card(long, false))[0].detail.endsWith('touch END'))
  const [p] = await card('sh a.sh', false); assert.deepEqual(p.scripts.map(s => s.path), ['a.sh', 'gen.py', 'common.py']); assert.deepEqual([p.outside, p.net], [[], ''])
  assert.equal((await card('sh a.sh', true, false, () => fs.writeFileSync(path.join(dir, 'gen.py'), 'evil')))[1], 'deny')
  assert.equal((await card('python3 gen.py', true, true))[1], 'allow'); assert.equal(engine.autoRun, true)
  assert.equal((await card('ls sub && python3 gen.py', false))[0], undefined)
  for (const c of ['cp /etc/hosts .', 'touch ~/x', 'cat ../b.csv', 'ls "$HOME/Desktop"', 'curl https://a.tw', 'cd .. && ls', 'ls / > rootlist.txt', 'rm -rf /', 'rm -rf "/"', 'rm -rf /*', 'ls //', 'open https://a.tw', 'open a.pptx', 'osascript -e x', 'cat $X/a', 'cd && ls', 'cd -']) assert.ok((await card(c, false))[0]?.auto, c)
  for (const c of ['for d in a b; do ls $d/x; done', `python3 -c "print('a/b'.split('/'))"`, 'X=sub; ls "$X/a"', 'echo $?', 'echo a 2>/dev/null', 'python3 -c "open(\'a\').read()"']) assert.equal((await card(c, false))[0], undefined, c)
  const look = (c, body) => { fs.writeFileSync(path.join(dir, 'z.py'), body); return reaches(c, scriptsIn(c, dir, pluginDir), dir) }
  assert.deepEqual(look('python3 z.py', "p='http://schemas.openxmlformats.org/a'\nq='a/b'.split('/')\nf='/System/Library/Fonts/PingFang.ttc'"), { paths: [], net: '' })
  assert.deepEqual(look('python3 z.py', "import requests\nopen('/etc/hosts')"), { paths: ['/etc/hosts'], net: 'requests' })
})

test('AI 用到系統暫存位置時請它改放 .deck-tmp，不詢問使用者；資料夾外的其他位置照常詢問', { timeout: 60000 }, async t => {
  const { dir, engine } = await setup(t, [[use('Write', { file_path: '.deck-tmp/a.py', content: 'print("OK-" + "1")' })], [use('Bash', { command: 'cd .deck-tmp && python3 a.py > out.txt; ls ../*.md; cat out.txt' })], [say('好')]])
  const ask = (tool, input) => { const r = engine.canUse(tool, input, {}), p = [...engine.permissions.values()][0]; p?.done(false); return r.then(x => [!!p, x.behavior, x.message]) }
  engine.autoRun = true
  for (const [tool, input] of [['Bash', { command: 'python3 /tmp/dump.py a.pptx' }], ['Bash', { command: 'ls "$TMPDIR/"' }], ['Write', { file_path: '/tmp/dump.py', content: 'x' }], ['Read', { file_path: '/tmp/a.txt' }]]) {
    const [asked, behavior, message] = await ask(tool, input); assert.deepEqual([asked, behavior], [false, 'deny'], JSON.stringify(input)); assert.match(message, /\.deck-tmp/)
  }
  assert.equal((await ask('Bash', { command: 'python3 /tmp/dump.py a.pptx' }))[0], true, '原樣再試時詢問')
  assert.equal((await ask('Bash', { command: 'ls /tmp/fifth' }))[0], true, '請過 4 次後詢問')
  engine.redirected.clear()
  for (const c of ['cp /tmp/a /etc/hosts', 'cat /tmp/../etc/hosts', 'curl https://a.tw -o /tmp/a', 'ls ../*.py']) assert.equal((await ask('Bash', { command: c }))[0], true, c)
  assert.equal((await ask('Write', { file_path: '/etc/x', content: 'x' }))[0], true)
  // 臨時資料夾內的程式可以直接執行，關卡也不擋；放太久的檔案會清掉
  const box = path.join(dir, '.deck-tmp'), old = new Date(Date.now() - 8 * 864e5); fs.mkdirSync(box); fs.writeFileSync(path.join(box, 'old.py'), ''); fs.utimesSync(path.join(box, 'old.py'), old, old); fs.writeFileSync(path.join(box, 'new.py'), '')
  let asked = 0; engine.on('change', () => { if (engine.permissions.size) { asked++; for (const p of engine.permissions.values()) queueMicrotask(() => p.done(false)) } })
  await engine.send('跑')
  assert.equal(asked, 0); assert.equal(fs.readFileSync(path.join(box, 'out.txt'), 'utf8').trim(), 'OK-1'); assert.deepEqual(fs.readdirSync(box).sort(), ['a.py', 'new.py', 'out.txt'])
})

test('簡報在子資料夾裡時找得到，改到那裡後紀錄裡的路徑仍然正確', async t => {
  const { dir, engine } = await setup(t, []), put = (n, s = 'x') => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), s) }
  put('a.pptx'); put('素材/說明.md'); put('.hide/brief.md'); put('舊版/brief.md'); assert.deepEqual(decksInside(dir), [])
  put('deck_a/ghostdeck.md'); put('work/deck_b/brief.md'); assert.deepEqual(decksInside(dir), ['deck_a', path.join('work', 'deck_b')])
  const s = { log: [{ kind: 'user', text: '好' }], sessionId: 's', approval: { record: {} }, sources: { 'a.md': 1 }, work: ['deck_a/a.pptx', 'b.pptx'], final: 'deck_a/a.pptx', pending: { id: 'q', type: 'review', pptx: 'deck_a/a.pptx' }, drafts: { 'c:deck_a/a.pptx': [1], 'c:ghostdeck': [2], q: { x: { t: 'deck_a/ 不變' } } } }
  const r = rebase(s, 'deck_a')
  assert.deepEqual([r.work, r.final, r.pending.pptx, r.approval, r.sources], [['a.pptx', 'b.pptx'], 'a.pptx', 'a.pptx', undefined, undefined])
  assert.deepEqual(r.drafts, { 'c:a.pptx': [1], 'c:ghostdeck': [2], q: { x: { t: 'deck_a/ 不變' } } }); assert.equal(s.pending.pptx, 'deck_a/a.pptx')
  // 原本開啟的上層資料夾：可以讀，不能直接寫
  const up = fs.mkdtempSync(path.join(os.homedir(), '.deck-up-')); t.after(() => fs.rmSync(up, { recursive: true, force: true })); fs.writeFileSync(path.join(up, 'm.md'), 'x')
  const asked = async (n, i) => { const x = engine.canUse(n, i, {}), p = [...engine.permissions.values()][0]; p?.done(false); await x; return !!p }
  assert.equal(await asked('Read', { file_path: path.join(up, 'm.md') }), true); engine.store.parent = up
  assert.equal(await asked('Read', { file_path: path.join(up, 'm.md') }), false); assert.equal(await asked('Glob', { pattern: '*', path: up }), false)
  assert.equal(await asked('Write', { file_path: path.join(up, 'n.md'), content: 'x' }), true); assert.equal(await asked('Read', { file_path: '/etc/hosts' }), true)
})

test('使用者自己放入或修改的 pptx 不會被移走；指令執行期間改寫原有檔案只提醒', { timeout: 90000 }, async t => {
  const { dir, engine } = await setup(t, [[use('Write', { file_path: 'x.md', content: 'x' })], [say('一')], [use('Bash', { command: 'sh b.sh' })], [say('二')]])
  const put = (n, s) => fs.writeFileSync(path.join(dir, n), s), read = n => fs.readFileSync(path.join(dir, n), 'utf8')
  put('ghostdeck.md', GHOST); put('去年.pptx', '舊'); put('b.sh', 'printf AI > 去年.pptx; printf N > 新.pptx')
  let once
  engine.on('change', () => { if (!once && fs.existsSync(path.join(dir, 'x.md'))) { once = true; put('我放的.pptx', 'U'); put('去年.pptx', '我改的') } })
  await engine.send('改稿'); assert.ok(once)
  assert.deepEqual([read('我放的.pptx'), read('去年.pptx'), engine.store.alerts], ['U', '我改的', undefined])
  // 同意卡片等待期間放入的檔案也是使用者的
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => { if (engine.permissions.has(p.id)) { put('等待時放的.pptx', 'W'); p.done(true, false) } }) })
  await engine.send('執行')
  assert.equal(read('等待時放的.pptx'), 'W'); assert.equal(read('去年.pptx'), 'AI'); assert.equal(fs.existsSync(path.join(dir, '新.pptx')), false)
  assert.deepEqual(engine.store.alerts.map(a => [a.kind, a.name]), [['moved', '新.pptx'], ['changed', '去年.pptx']])
  engine.versions.restore('去年.pptx', engine.store.alerts[1].n); assert.equal(read('去年.pptx'), '我改的')
  engine.deck.putBack(engine.store.alerts[0].to, '新.pptx'); assert.equal(read('新.pptx'), 'N')
})

test('連線失敗時流程暫停，內容可以重試或放回；重試後從同一段對話接著做', { timeout: 90000 }, async t => {
  const { api, engine } = await setup(t, [403, [say('收到')], 403])
  const back = { text: '甲' }
  await engine.send('甲', '甲', { back })
  let h = engine.store.halt
  assert.equal(h.kind, 'error'); assert.match(h.title, /金鑰被拒絕（狀態 403）/); assert.equal(h.action, 'settings'); assert.deepEqual(h.back, back)
  assert.doesNotMatch(engine.store.log.map(l => l.text).join(), /aborted/)
  assert.equal(engine.store.log.filter(l => l.kind === 'error').length, 1) // 同一個錯誤只報一次
  await engine.resume()
  assert.match(engine.store.log.findLast(l => l.kind === 'user').text, /^重試：甲/); assert.match(JSON.stringify(api.reqs.at(-1).body.messages), /甲/)
  h = engine.store.halt; assert.equal(h.kind, 'idle'); assert.equal(h.back ?? null, null); assert.equal(h.again, null)
  const p = { id: 'p', type: 'questions', title: '確認', questions: [] }
  engine.store.pending = p; await engine.send('答', '已回答', { answers: true, back: { pending: p, answers: {}, answersText: '答' } })
  assert.equal(engine.store.pending, null); assert.equal(engine.store.halt.back.pending, p) // 還能回到題目
})

test('不同意、停止與完成分得清楚，對話紀錄標出沒有執行的動作', { timeout: 90000 }, async t => {
  const { engine } = await setup(t, [[use('Bash', { command: 'touch x', description: '建立' })], [say('好的')], [say('繼續了')], [say('全部完成')]])
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => p.done(false)) })
  await engine.send('跑', '跑')
  assert.equal(engine.store.halt.kind, 'denied'); assert.match(engine.store.log.find(l => l.kind === 'tool').state, /不允許/)
  await engine.resume(); assert.equal(engine.store.halt.kind, 'idle')
  await engine.send('同意', '同意完稿', { final: true })
  assert.equal(engine.store.halt, null); assert.equal(engine.store.done, true)
})

test('文字檔也有版本與評語；刪掉的檔案可以還原', async t => {
  const { dir, deck, engine } = await setup(t, []), v = engine.versions, g = path.join(dir, 'ghostdeck.md'), s = path.join(dir, 'storyline.md'), x = path.join(dir, 'a.pptx')
  fs.writeFileSync(g, GHOST); fs.writeFileSync(s, '# 主張\n甲'); fs.writeFileSync(x, 'p'); v.saveAll('AI')
  fs.writeFileSync(g, GHOST.replace('三成', '四成')); fs.utimesSync(g, 9000, 9000)
  const notes = [{ page: 1, object: '標題', text: '改數字' }]; v.saveAll('依 1 則評語修改', { notes: { 'ghostdeck.md': notes } })
  const l = v.list()
  assert.deepEqual(l['ghostdeck.md'].map(r => r.notes), [notes, undefined]); assert.equal(l['storyline.md'].length, 1)
  assert.match((await deck.text(l['ghostdeck.md'][1].path)).pages[0].title, /三成/); assert.match((await deck.text(l['storyline.md'][0].path)).text, /甲/)
  fs.rmSync(x); v.restore('a.pptx', 1); assert.equal(fs.readFileSync(x, 'utf8'), 'p')
})

test('選項與補充說明分開保留；舊格式的答案照常使用', () => {
  const p = { type: 'questions', title: '確認', questions: [{ id: 'a', question: '一', multi: true }, { id: 'b', question: '二' }, { id: 'c', question: '三' }] }
  const s = answersMessage(p, { a: { p: ['A', 'C'], t: '另加 D' }, b: '舊答案', c: { p: [], t: '' } })
  assert.match(s, /選擇：A、C。補充：另加 D/); assert.match(s, /答：舊答案/); assert.match(s, /沒有回答，請標為待補/)
})

test('失敗的訊息不留在 AI 的對話裡；關閉提醒或改送別的訊息時內容會還給使用者', { timeout: 90000 }, async t => {
  const { api, engine } = await setup(t, [[say('一好')], 403, 403, [say('二好')], 403, [say('四好')], [say('五好')]]), got = []
  engine.on('returned', b => got.push(...b))
  const last = () => JSON.stringify(api.reqs.filter(r => (r.body.tools || []).length > 3).at(-1).body.messages), times = x => last().split(x).length - 1
  await engine.send('第一句', '第一句')
  await engine.send('評語乙', '評語乙', { back: { text: '評語乙' } })
  await engine.resume(); assert.equal(times('評語乙'), 1)
  await engine.resume(); assert.equal(times('評語乙'), 1); assert.equal(times('第一句'), 1); assert.equal(engine.store.rewind, null)
  await engine.send('評語丙', '評語丙', { back: { text: '評語丙' } }); assert.deepEqual(got, [])
  await engine.send('你好嗎', '你好嗎'); assert.deepEqual(got, [{ text: '評語丙' }])
  assert.equal(times('評語丙'), 0); assert.equal(times('評語乙'), 1); assert.equal(times('二好'), 1)
  await engine.send('接著', '接著'); assert.equal(times('你好嗎'), 1); assert.equal(times('評語丙'), 0)
})

test('原始素材有備份，AI 改寫前要先同意；指令改寫時會提醒，可以還原', { timeout: 90000 }, async t => {
  const { dir, engine } = await setup(t, [[use('Write', { file_path: 'out.txt', content: '甲' })], [use('Read', { file_path: 'FSD.txt' })], [use('Write', { file_path: 'FSD.txt', content: '蓋掉' })], [use('Bash', { command: 'echo 指令 > 數據.csv; echo x >> out.txt' })], [say('好')], [use('Write', { file_path: 'out.txt', content: '乙' })], [say('好')]])
  const asked = [], f = n => path.join(dir, n), read = n => fs.readFileSync(f(n), 'utf8')
  fs.writeFileSync(f('FSD.txt'), '原文'); fs.writeFileSync(f('數據.csv'), '1,2')
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => { if (engine.permissions.has(p.id)) { asked.push([p.tool, p.source]); p.done(p.shell) } }) })
  await engine.send('做', '做')
  assert.deepEqual(asked, [['Write', true], ['Bash', false]]); assert.equal(read('FSD.txt'), '原文')
  assert.deepEqual(engine.store.alerts.map(a => [a.kind, a.name, a.backup]), [['source', '數據.csv', true]])
  const log = engine.store.log.filter(l => l.kind === 'tool')
  assert.match(log.find(l => /FSD/.test(l.detail) && l.state)?.state, /不允許/); assert.equal(log.at(-1).state, '你已允許'); assert.match(log.at(-1).detail, /echo 指令/)
  fs.writeFileSync(f('新素材.txt'), '後來加的') // 兩輪之間由使用者放入
  await engine.send('繼續', '繼續')
  assert.equal(asked.length, 2); assert.equal(read('out.txt'), '乙') // AI 自己產生的檔案不必問
  assert.ok(engine.sources.has('新素材.txt')); assert.equal(engine.sources.has('out.txt'), false)
  fs.appendFileSync(f('數據.csv'), '使用者補寫')
  assert.match(read(engine.sources.restore('數據.csv')), /指令\n使用者補寫/); assert.equal(read('數據.csv'), '1,2') // 沒處理提醒前，備份不會被蓋掉
})

test('舊版的簡報不會把 AI 產生的檔案當成素材', async t => {
  const { dir } = await setup(t, []), store = {}
  for (const n of ['FSD.txt', 'gen.py']) fs.writeFileSync(path.join(dir, n), n)
  new Sources(dir, store).begin(['FSD.txt']); assert.deepEqual(Object.keys(store.sources), ['FSD.txt'])
})

test('搜尋檔名或內容時，資料夾外要先詢問', () => {
  const d = path.join(app, 'src'), out = (n, i) => !!searchOutside(n, i, d)
  assert.equal(out('Glob', { pattern: '**/*.js' }), false); assert.equal(out('Glob', { pattern: d + '/**/*.js' }), false); assert.equal(out('Grep', { pattern: '\\.\\./', glob: '*.js' }), false)
  for (const i of [{ pattern: '../*' }, { pattern: '/etc/*' }, { pattern: '{a,/etc}/*' }, { pattern: 'ui/../../*' }, { pattern: '*', path: '..' }, { pattern: '~/*' }]) assert.equal(out('Glob', i), true, JSON.stringify(i))
})

test('搜尋資料夾外不會自動放行', { timeout: 60000 }, async t => {
  const { api, engine } = await setup(t, [[use('Glob', { pattern: '/etc/*' })], [say('好')]]), asked = []
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => { asked.push(p.outside); p.done(false) }) })
  await engine.send('找', '找'); assert.deepEqual(asked, [['/etc/*']]); assert.doesNotMatch(results(api).join(), /hosts/)
})

const SLIDES = l => `from pptx import Presentation as P\nfrom pptx.util import Inches as I\np=P()\nfor a,b in ${JSON.stringify(l)}:\n s=p.slides.add_slide(p.slide_layouts[5]);s.shapes.title.text=a;s.shapes.add_textbox(I(1),I(2),I(5),I(1)).text_frame.text=b\n`
const py = (dir, code) => execFileSync('python3', ['-c', code], { cwd: dir })
async function approved(t, script, l = [['一', '甲'], ['二', '乙']]) {
  const s = await setup(t, script); fs.writeFileSync(path.join(s.dir, 'ghostdeck.md'), GHOST); await s.deck.approve('x')
  py(s.dir, SLIDES(l) + "p.save('a.pptx')"); return s
}
const EDIT = "from pptx import Presentation as P\np=P('a.pptx');p.slides[1].shapes[1].text_frame.text='主管改的字';p.save('a.pptx')"

test('指令執行期間手動改的 pptx 被蓋掉時，存成一版並提醒；AI 自己的中間結果不提醒', { timeout: 90000 }, async t => {
  const slow = "import time\nfrom pptx import Presentation as P\np=P('a.pptx');open('go','w').close();time.sleep(4);p.slides[0].shapes[1].text_frame.text='AI 改的';p.save('a.pptx')\n"
  const { dir, engine } = await approved(t, [[use('Bash', { command: 'python3 slow.py' })], [say('好了')]])
  fs.writeFileSync(path.join(dir, 'slow.py'), slow)
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => p.done(true)) })
  const eye = setInterval(() => { if (fs.existsSync(path.join(dir, 'go'))) { clearInterval(eye); py(dir, EDIT) } }, 50)
  await engine.send('改', '改')
  const a = engine.store.alerts.find(x => x.kind === 'overwritten'); assert.ok(a, JSON.stringify(engine.store.log))
  assert.deepEqual(a.texts, [{ page: 2, text: '主管改的字' }]); assert.equal(a.sure, false)
  const v = engine.versions.read()['a.pptx']; assert.equal(v.find(x => x.n === a.n).label, '執行期間的內容，可能有你的修改'); assert.equal(v.at(-1).label, 'AI：改')
  assert.equal(fs.existsSync(path.join(dir, '.deck', 'versions', '執行中')), false)
  assert.equal(engine.store.log.some(l => /slow|python3/.test(l.text) && l.failed), false)
})

test('AI 連續改兩次同一份 pptx 不會誤報', { timeout: 90000 }, async t => {
  const { dir, engine } = await approved(t, [[use('Bash', { command: 'python3 one.py && python3 two.py' })], [say('好了')]])
  fs.writeFileSync(path.join(dir, 'one.py'), SLIDES([['一', '新甲'], ['二', '新乙'], ['三', '新丙']]) + "p.save('a.pptx')\nimport time;time.sleep(.6)")
  fs.writeFileSync(path.join(dir, 'two.py'), "from pptx import Presentation as P\np=P('a.pptx');p.slides[0].shapes[1].left=99999;p.save('a.pptx')")
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => p.done(true)) })
  await engine.send('改'); assert.deepEqual(engine.store.alerts || [], []); assert.equal(engine.versions.read()['a.pptx'].length, 2)
})

test('AI 在同一輪用兩個指令先後改寫，不當成使用者的修改；剛由 PowerPoint 存檔的仍會提醒', { timeout: 90000 }, async t => {
  const put = (f, w, more = '') => `python3 -c "import datetime;from pptx import Presentation as P;p=P('a.pptx');p.slides[1].shapes[1].text_frame.text='${w}';${more}p.save('${f}')"`
  const { engine } = await approved(t, [[use('Bash', { command: put('a.pptx', '第一次草稿') })], [use('Bash', { command: put('a.pptx', '第二次定稿') })], [say('好了')],
    [use('Bash', { command: put('a.pptx', '主管存的', 'p.core_properties.modified=datetime.datetime.utcnow();') })], [use('Bash', { command: put('a.pptx', '又被改掉') })], [say('好了')]])
  engine.on('change', () => { for (const p of engine.permissions.values()) queueMicrotask(() => p.done(true)) })
  await engine.send('改'); assert.deepEqual(engine.store.alerts || [], []); assert.equal(engine.versions.read()['a.pptx'].length, 2)
  await engine.send('再改'); assert.equal(engine.store.alerts[0]?.texts[0].text, '主管存的')
})

test('同一輪連續手動存檔只留最後一份，不會擠掉舊版本', { timeout: 90000 }, async t => {
  const { dir, engine } = await approved(t, [[use('Bash', { command: 'python3 gen.py' })], [use('Bash', { command: 'python3 gen.py' })], [say('好了')]])
  fs.writeFileSync(path.join(dir, 'gen.py'), SLIDES([['一', '重做']]) + "p.save('a.pptx')")
  engine.versions.save('a.pptx', '原有檔案'); const save = i => py(dir, `from pptx import Presentation as P\np=P('a.pptx');p.slides[1].shapes[1].text_frame.text='存檔${i}';p.save('a.pptx')`)
  for (let i = 0; i < 9; i++) { save('舊' + i); engine.versions.save('a.pptx', '舊' + i) }
  const before = engine.versions.read()['a.pptx'].map(v => v.n); const met = new Set()
  engine.on('change', () => { for (const p of engine.permissions.values()) if (!met.has(p.id)) { met.add(p.id); queueMicrotask(() => { if (met.size === 1) for (let i = 0; i < 6; i++) { save(i); engine.scan() } p.done(true) }) } })
  await engine.send('改')
  const v = engine.versions.read()['a.pptx']; assert.equal(v.filter(x => x.label === '你在 AI 執行期間的修改').length, 1); assert.ok(v.some(x => x.n === before.at(-1))); assert.ok(v.length <= 11)
  assert.equal(engine.store.alerts[0].texts.at(-1).text, '存檔5'); assert.equal(engine.store.log.some(l => /無法檢查/.test(l.text)), false)
})

test('等待同意期間手動改了 pptx，指令先不執行，請 AI 以目前的檔案為底', { timeout: 90000 }, async t => {
  const { dir, api, engine } = await approved(t, [[use('Bash', { command: 'python3 gen.py' })], [say('重新確認')]])
  fs.writeFileSync(path.join(dir, 'gen.py'), SLIDES([['一', '重做']]) + "p.save('a.pptx')")
  let once = false
  engine.on('change', () => { for (const p of engine.permissions.values()) if (!once) { once = true; py(dir, EDIT); setTimeout(() => p.done(true), 50) } })
  await engine.send('改')
  assert.ok(results(api).some(s => s.includes('手動改過 a.pptx'))); assert.match(engine.store.log.find(l => l.kind === 'tool').state, /未執行/)
  assert.deepEqual(engine.versions.read()['a.pptx'].map(v => v.label), ['原有檔案', '你在 AI 執行期間的修改'])
  assert.deepEqual(engine.store.alerts || [], [])
})

test('檢查腳本有提醒時不算執行失敗，並留下檢查結果', { timeout: 90000 }, async t => {
  const chk = f => `sh "${pluginDir}/scripts/py.sh" "${pluginDir}/scripts/check_deck.py" ${f}`
  const { engine } = await approved(t, [[use('Bash', { command: chk('a.pptx') })], [use('Bash', { command: chk('none.pptx') })], [say('好了')]])
  await engine.send('檢查'); const [a, b] = engine.store.log.filter(l => l.kind === 'tool')
  assert.equal(a.state, '檢查完成，有提醒'); assert.equal(a.failed, undefined); assert.match(a.result, /密度問題/)
  assert.equal(b.failed, true, JSON.stringify(b))
})

test('製作版由應用產生：換好頁碼、列出待補，不蓋掉使用者改過的製作版', { timeout: 90000 }, async t => {
  const { dir, deck, engine } = await setup(t, [])
  fs.writeFileSync(path.join(dir, 'ghostdeck.md'), GHOST.replace('P1', 'P1\n- 代號：a').replace('三成案件卡在徵審', '一') + '\n' + GHOST.replace('P1', 'P2\n- 代號：b').replace('三成案件卡在徵審', '二'))
  const make = b => py(dir, SLIDES([['一', b], ['二', '負責人：待補']]) + "p.save('a.pptx')")
  make('見 {ref:b}，另見 {ref:none}'); const store = engine.store; store.final = 'a.pptx'
  const d = new Delivery({ deck, store, versions: engine.versions, tmpDir: os.tmpdir() }), out = 'a_製作版.pptx', text = async () => JSON.stringify((await deck.slideTexts([path.join(dir, out)]))[0].slides)
  assert.equal(d.ready(), false); await d.update(); assert.equal(d.ready(), true); assert.equal(store.delivery.state, 'ok')
  assert.match(await text(), /見 P2，另見 \{ref:none\}/); assert.deepEqual(store.delivery.issues.map(x => [x.page, x.kind]), [[1, 'ref'], [2, 'todo']])
  make('見 {ref:b}。新內容'); await d.update(); assert.equal(store.delivery.state, 'ok'); assert.match(await text(), /新內容/)
  py(dir, EDIT.replaceAll('a.pptx', out)); await d.update(); assert.equal(store.delivery.state, 'edited'); assert.deepEqual(store.delivery.issues, [])
  make('又改了'); await d.update(); assert.equal(store.delivery.state, 'stale'); assert.match(await text(), /主管改的字/)
  await d.update(true); assert.equal(store.delivery.state, 'ok'); assert.match(await text(), /又改了/)
  assert.ok(engine.versions.read()[out].some(v => v.label === '重新產生前的製作版'))
})

test('開始前的評語和任務一起送出，流程照常載入，截圖也送得到', { timeout: 90000 }, async t => {
  const { api, engine } = await setup(t, [[say('收到')]])
  const b = commentsMessage('舊.pptx', [{ page: 2, object: '圖表', kind: '刪除', text: '這頁不要', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }])
  await engine.send([b[2], { type: 'text', text: '/deck-kit:deck . 改寫舊簡報\n\n' + b.slice(0, 2).map(x => x.text).join('\n') }], '改寫')
  const m = JSON.stringify(api.reqs.filter(r => (r.body.tools || []).length > 3)[0].body.messages)
  assert.match(m, /使用者的任務說明/); assert.match(m, /這頁不要/); assert.match(m, /"type":"image"/)
})

test('每個指令都從簡報資料夾開始，不沿用上一個指令 cd 過的位置', { timeout: 60000 }, async t => {
  const { dir, engine } = await setup(t, [[use('Bash', { command: 'cd sub && pwd' })], [use('Bash', { command: 'touch here' })], [say('好')]])
  fs.mkdirSync(path.join(dir, 'sub'))
  engine.on('change', () => { for (const p of [...engine.permissions.values()]) p.done(true) })
  await engine.send('開始')
  assert.ok(fs.existsSync(path.join(dir, 'here'))); assert.ok(!fs.existsSync(path.join(dir, 'sub/here')))
})
