// 評語處理結果、直接修改、素材轉文字、同意卡與通知。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { mock } from './mock-api.js'
import { Deck, splitLine } from '../src/deck.js'
import { Engine, addText, commentsMessage, isCheckScript, keepsAsIs } from '../src/engine.js'
import { buildEnv } from '../src/connection.js'
import { reaches, scriptsIn } from '../src/command.js'
import { message } from '../src/notify.js'
import { whole } from '../src/edits.js'
import { QA } from '../src/qa.js'

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url))), pluginDir = path.join(app, '..', 'plugins', 'deck-kit'), files = path.join(app, 'test', 'files')
const page = (n, t) => `## P${n}\n- 代號：c${n}\n- 故事線節點：[1]\n- 標題：${t}\n- 支撐點：\n  1. 甲${n}\n  2. 見 {ref:c1}\n- 圖表：長條圖\n- 資料來源：FSD\n- 附錄頁：否\n`
const use = (name, input) => ({ type: 'tool_use', name, input }), say = text => ({ type: 'text', text })
function folder(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-b2-')); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })); return d }
async function setup(t, script) {
  const dir = folder(t), cfg = folder(t), api = await mock(script), env = buildEnv({ mode: 'gateway', baseUrl: api.url, apiKey: 'k', auth: 'bearer', model: 'm' }, { configDir: cfg })
  const store = { drafts: {} }, deck = new Deck({ dir, pluginDir, pyDir: path.join(app, 'py'), env, store }), engine = new Engine({ deck, env, model: 'm', store })
  t.after(() => { engine.stop(); api.close() })
  return { dir, api, deck, engine, store, sent: () => JSON.stringify(api.reqs.at(-1).body.messages) }
}
const deckOnly = dir => new Deck({ dir, pluginDir, pyDir: path.join(app, 'py'), env: process.env })

test('每則評語記下 AI 回報的結果，沒回報的留空；紀錄裡也看得到', { timeout: 60000 }, async t => {
  const { dir, engine, store } = await setup(t, [[use('mcp__deck__request_review', { stage: 'ghostdeck', questions: [{ id: 'q', question: '順序？', options: ['維持', '對調'], current: '維持' }, { id: 'r', question: '另一題', options: ['A'], current: '不在選項裡' }], results: [{ id: 'c1', status: '已修改', note: '換成動詞', page: 2 }] }), say('好')], [say('請看')]])
  fs.writeFileSync(path.join(dir, 'ghostdeck.md'), page(1, '標題'))
  const qa = new QA(dir); qa.addComments('ghostdeck.md', [{ object: '標題', kind: '改文字', text: 'x', code: 'C1' }], 1)
  engine.on('results', by => qa.addResults(by))
  store.drafts['l:ghostdeck'] = { at: 1, list: [{ page: 1, object: '標題', code: 'C1' }, { page: 1, object: '圖表', code: 'C2' }] }
  await engine.send(commentsMessage('ghostdeck.md', [{ page: 1, object: '標題', kind: '改文字', text: '', code: 'C1' }]))
  const l = store.drafts['l:ghostdeck']
  assert.equal(l.done, true); assert.deepEqual(l.list[0].result, { status: '已修改', note: '換成動詞', page: 2 }); assert.equal(l.list[1].result, undefined)
  assert.equal(new QA(dir).read()[0].comments[0].result.status, '已修改')
  assert.equal(store.pending.results, undefined); assert.equal(store.pending.questions[0].current, '維持'); assert.equal(store.pending.questions[1].current, undefined)
})

test('評語帶代號；選「目前內容」才能和核准一起送出', () => {
  assert.match(commentsMessage('a', [{ page: 3, object: '標題', kind: '', text: 'x', code: 'C7' }])[1].text, /^1\. \[C7\] P3 標題/)
  assert.deepEqual(addText([{ type: 'image' }, { type: 'text', text: '/deck-kit:deck .' }], '說明'), [{ type: 'image' }, { type: 'text', text: '/deck-kit:deck .\n\n說明' }])
  const p = { questions: [{ id: 'q', options: ['維持', '對調'], current: '維持' }, { id: 'r', options: ['A'] }] }
  assert.equal(keepsAsIs(p, { q: { p: ['維持'], t: '' } }), true); assert.equal(keepsAsIs(p, {}), true)
  for (const a of [{ q: { p: ['對調'], t: '' } }, { q: { p: ['維持'], t: '但是' } }, { q: { p: ['維持'], t: '' }, r: { p: ['A'], t: '' } }, { q: { p: ['維持'], t: '' }, _reply: '補充' }]) assert.equal(keepsAsIs(p, a), false)
})

test('直接改一句：只換文字，保留編號與換行；原文不符或會破壞格式時不寫入', { timeout: 30000 }, async t => {
  const dir = folder(t), d = deckOnly(dir), g = path.join(dir, 'ghostdeck.md'), s = path.join(dir, 'storyline.md')
  fs.writeFileSync(g, (page(1, '舊標題') + page(2, '第二頁')).replaceAll('\n', '\r\n')); fs.writeFileSync(s, '# 故事線\n\n### [1] 主張：甲\n- 證據：乙\n')
  await d.editText('ghostdeck', { page: 2, point: 0 }, '第二頁', '新的  標題'); await d.editText('ghostdeck', { page: 2, point: 2 }, '見 {ref:c1}', '請見 {ref:c1}')
  assert.equal(fs.readFileSync(g, 'utf8'), (page(1, '舊標題') + page(2, '新的 標題').replace('  2. 見', '  2. 請見')).replaceAll('\n', '\r\n'))
  await assert.rejects(d.editText('ghostdeck', { page: 1, point: 0 }, '別的', 'x'), /剛才有變更/)
  await d.editText('storyline', { line: 2 }, '[1] 主張：甲', '[1] 主張：丙'); assert.ok(fs.readFileSync(s, 'utf8').includes('### [1] 主張：丙\n- 證據：乙'))
  await assert.rejects(d.editText('brief', { line: 0 }, '', 'x'), /只能/); await assert.rejects(d.editText('storyline', { line: 3 }, '證據：乙', ' '), /不能空白/)
  // 用「- 」列點時，文字若像欄位名稱，會變成另一個欄位
  fs.writeFileSync(g, page(1, '標題').replace('  1. 甲1', '  - 甲1')); const old = fs.readFileSync(g, 'utf8')
  await assert.rejects(d.editText('ghostdeck', { page: 1, point: 1 }, '甲1', '圖表：圓餅圖'), /格式/); assert.equal(fs.readFileSync(g, 'utf8'), old)
  assert.deepEqual(splitLine('  1. 甲 ', false), { head: '  1. ', text: '甲', tail: ' ' })
})

test('直接改過的句子會告訴 AI 一次', { timeout: 60000 }, async t => {
  const { dir, engine, store, sent } = await setup(t, [[say('一')], [say('二')], [say('三')]])
  fs.writeFileSync(path.join(dir, 'storyline.md'), '甲\n'); await engine.send('開始')
  await engine.deck.editText('storyline', { line: 0 }, '甲', '乙'); store.direct = [{ file: 'storyline.md', where: '故事線', old: '甲', text: '乙' }]
  await engine.send('繼續'); assert.ok(sent().includes('「甲」改成「乙」')); assert.ok(!sent().includes('手動改過或還原了')); assert.deepEqual(store.direct, [])
  await engine.send('再來'); assert.equal(sent().split('「甲」改成「乙」').length, 2)
})

test('Word 與 Excel 轉成文字：章節編號、清單、合併儲存格、修訂、日期與比率', { timeout: 30000 }, async t => {
  const dir = folder(t), d = deckOnly(dir), read = async n => { await d.extract(path.join(files, n), path.join(dir, 'o.md')); return fs.readFileSync(path.join(dir, 'o.md'), 'utf8') }
  const w = await read('編號與表格.docx')
  for (const x of ['# 2. 需求', '## 2.1 線上補件', '- 二、 乙項\n  - (1) 子項', '保留新增[註2]', '| 〃 | 7 日 | C |', '[2] 註腳內容']) assert.ok(w.includes(x), x)
  assert.ok(!w.includes('刪掉'))
  const x = await read('日期與比率.xlsx'); assert.ok(x.includes('| 2 | 2026-11-01 | 1234.5 | 12.3% |  |')); assert.ok(x.includes('空的（隱藏）'))
  fs.writeFileSync(path.join(dir, '壞.docx'), 'x'); await assert.rejects(d.extract(path.join(dir, '壞.docx'), path.join(dir, 'o.md')), /已損壞/)
})

test('素材先轉好再告訴 AI；沒變的不重複轉，執行中加入的也算素材', { timeout: 60000 }, async t => {
  const { dir, engine, store, sent } = await setup(t, [[say('一')], [say('二')], [say('三')]])
  fs.copyFileSync(path.join(files, '編號與表格.docx'), path.join(dir, '規格書.docx')); fs.writeFileSync(path.join(dir, '舊.doc'), 'x')
  execFileSync('python3', ['-c', "from pptx import Presentation as P\np=P();s=p.slides.add_slide(p.slide_layouts[5]);s.shapes.title.text='舊標題';s.notes_slide.notes_text_frame.text='先講結論';p.save('舊簡報.pptx')"], { cwd: dir })
  await engine.send('開始')
  assert.ok(sent().includes('.deck/素材文字/規格書.docx.md')); assert.ok(sent().includes('另存成新格式'))
  const p = fs.readFileSync(path.join(dir, '.deck/素材文字/舊簡報.pptx.md'), 'utf8'); assert.ok(p.includes('舊標題') && p.includes('先講結論') && p.includes('版面配置：Title Only'))
  const f = path.join(dir, '.deck/素材文字/規格書.docx.md'), m = fs.statSync(f).mtimeMs
  const run = engine.send('繼續'); fs.copyFileSync(path.join(files, '日期與比率.xlsx'), path.join(dir, '數字.xlsx')); engine.sources.add('數字.xlsx'); await run
  await engine.send('再來'); assert.equal(fs.statSync(f).mtimeMs, m); assert.ok(store.texts['數字.xlsx'].out)
  assert.equal(sent().split('素材文字/規格書.docx.md').length, 2); assert.ok(sent().includes('素材文字/數字.xlsx.md')); assert.equal(store.alerts?.length || 0, 0)
})

test('產生縮圖與匯出文字免詢問，但只限簡報資料夾裡的 pptx', t => {
  const dir = folder(t), s = path.join('/p', 'scripts') + '/', c = (n, a) => isCheckScript(`sh "${s}py.sh" "${s}${n}" ${a}`, '/p', dir); fs.writeFileSync(path.join(dir, 'a.pptx'), '')
  const far = path.join(folder(t), 'b.pptx'); fs.writeFileSync(far, ''); fs.symlinkSync(far, path.join(dir, 'link.pptx'))
  for (const a of ['a.pptx', '"a.pptx" --dpi 110']) assert.equal(c('render_deck.py', a), true, a)
  assert.equal(c('export_deck.py', 'a.pptx --no-images'), true)
  for (const a of ['a.pptx --out /tmp/x', 'a.pptx --out=x', far, 'link.pptx', '../b.pptx', 'none.pptx', '', 'a.pptx b.pptx']) assert.equal(c('render_deck.py', a), false, a)
  assert.equal(c('finalize_deck.py', 'a.pptx'), false)
})

test('通知只寫要做的事，同一件事不重複', () => {
  const p = { type: 'questions', questions: [1, 2], title: '機密' }
  assert.equal(message({ key: 'running:' }, { status: 'pending', key: 'pending:1' }, p), '有 2 題等你回答')
  assert.equal(message({ key: 'pending:1' }, { status: 'pending', key: 'pending:1' }, p), ''); assert.equal(message({ key: '' }, { status: 'running', key: 'running:' }), '')
  assert.equal(message({ key: '' }, { status: 'pending', key: 'a' }, { type: 'review', stage: 'final' }), '完稿等你審閱')
})

test('應用產生的製作版與 AI 初稿不算素材；舊 pptx 成為工作檔後不再重轉', { timeout: 60000 }, async t => {
  const make = w => ['-c', `from pptx import Presentation as P\np=P();p.slides.add_slide(p.slide_layouts[5]).shapes.title.text='${w}';p.save('舊.pptx')`]
  const { dir, engine, store, sent } = await setup(t, [[use('mcp__deck__request_review', { stage: 'final', pptx: '舊.pptx' }), say('請看')], [say('改好')], [say('好')]])
  store.drafts['l:舊.pptx'] = { at: 1, step: 5, list: [{ code: 'C1' }] }
  execFileSync('python3', make('原本'), { cwd: dir }); await engine.send('開始'); assert.ok(store.texts['舊.pptx'].out); assert.equal(store.drafts['l:舊.pptx'].doneStep, store.step)
  execFileSync('python3', make('新的'), { cwd: dir }); for (const n of ['舊_製作版.pptx', '舊_AI初稿.pptx']) fs.copyFileSync(path.join(dir, '舊.pptx'), path.join(dir, n))
  await engine.send('再改'); assert.deepEqual(Object.keys(store.texts), ['舊.pptx']); assert.ok(!Object.keys(store.sources).some(n => /_製作版|_AI初稿/.test(n)))
  assert.ok(fs.readFileSync(path.join(dir, store.texts['舊.pptx'].out), 'utf8').includes('原本')); assert.equal(sent().split('素材文字/舊.pptx.md').length, 2)
})

test('只寫到一半的 pptx 不當成一份內容，再小也一樣', () => {
  const end = Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)]), body = n => Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(n)])
  for (const n of [400, 90000]) { assert.equal(whole(body(n)), false); assert.equal(whole(Buffer.concat([body(n), end])), true) }
})

test('簡報資料夾含空格、中文或括號時，不誤報成資料夾外；真的在外面仍會提示', t => {
  const base = folder(t)
  for (const name of ['ptt tutorial/簡報製作教學', '月報 (終稿)/a & b', '一般']) {
    const dir = path.join(base, name), plugin = path.join(base, 'deck kit/plugins/deck-kit'), S = path.join(plugin, 'scripts'), esc = dir.replace(/[ ()&]/g, '\\$&')
    fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(S, { recursive: true })
    const look = c => reaches(c, scriptsIn(c, dir, plugin), dir, [plugin]).paths
    const jeff = `cd "${dir}" && S="${S}"\ncp 簡報.pptx 簡報_AI初稿.pptx\nsh "$S/py.sh" "$S/finalize_deck.py" 簡報.pptx --edition 製作版 --write 2>&1 | tail -5\nsh $S/py.sh $S/check_deck.py 簡報_製作版.pptx --ghostdeck ghostdeck.md 2>&1 | grep -E "密度問題|引用" -A2 | head`
    for (const c of [jeff, `cd '${dir}' && ls`, `cd ${esc} && ls`, `cat "${dir}/子 目錄/a.md"`, `cat ${esc}/a.md`, `sh "${S}/py.sh" x`]) assert.deepEqual(look(c), [], c)
    for (const c of [`cat "${dir}/../x.md"`, `cat "${dir}/子 目錄/../../../x.md"`, `ls "${path.dirname(dir)}"`, `cat "${dir}2/a"`, `cd "${dir}" && cat /etc/hosts`, `sh -c 'cat "${dir}/a" /etc/hosts'`, `cat "${S}/../../../../x"`]) assert.ok(look(c).length, c)
    if (name.includes(' ')) assert.ok(look(`cat ${dir}/a.md`).length) // 沒有引號時，shell 會在空格切開
  }
})

test('先 cd 到子資料夾再用 ../ 讀簡報資料夾內的檔案，不誤報；真的跑到外面仍會提示', t => {
  const dir = path.join(folder(t), 'ptt tutorial'), plugin = path.join(folder(t), 'deck-kit')
  for (const d of ['deck_bian_intro/a', '.deck/versions']) fs.mkdirSync(path.join(dir, d), { recursive: true })
  fs.mkdirSync(plugin, { recursive: true }); fs.symlinkSync(path.dirname(dir), path.join(dir, 'link'))
  const put = (n, s) => fs.writeFileSync(path.join(dir, n), s)
  put('.deck/app.json', '{"id":"x"}'); put('a.sh', 'cat ../.deck/app.json'); put('up.py', "open('../.deck/app.json')"); put('file.py', "open(os.path.join(os.path.dirname(__file__), '../x'))"); put('go.sh', 'cd ..\ncat ../x')
  const scripts = c => scriptsIn(c, dir, plugin).map(s => s.path), look = c => reaches(c, scriptsIn(c, dir, plugin), dir, [plugin]).paths
  const jeff = 'cd deck_bian_intro; cat brief.md; echo ======; head -c 3000 storyline.md; echo ======; head -c 1500 ghostdeck.md; ls -la . ../.deck/versions | head -30; ls ../.deck/*.json; cat ../.deck/app.json | head -30'
  assert.deepEqual(look(jeff), []); assert.deepEqual(scripts(jeff), [])
  for (const c of ['cd deck_bian_intro && cat ../.deck/app.json', 'cd deck_bian_intro/a && cat ../../a.sh && cd .. && cat ../a.sh', `cd "${dir}/deck_bian_intro" && cat ../a.sh`, `cd deck_bian_intro; cd "${dir}"; ls`, '(cd deck_bian_intro && cat ../a.sh); ls', 'mkdir -p new && cd new && cat ../a.sh', 'cd deck_bian_intro 2>/dev/null; cat ../a.sh',
    'cd deck_bian_intro\nfor f in ../a.sh; do cat $f; done', "cd deck_bian_intro && python3 - <<'EOF'\nprint('don')\nEOF\ncat ../a.sh", 'cd deck_bian_intro && sh ../a.sh', 'cd deck_bian_intro && python3 ../up.py']) assert.deepEqual(look(c), [], c)
  for (const c of ['cat ../x', 'cd deck_bian_intro; cat ../../x', '(cd deck_bian_intro); cat ../x', 'cd deck_bian_intro | cat ../x', 'cd deck_bian_intro & cat ../x', 'cd nope; cat ../x', 'cd nope || cat ../x', 'test -f z && cd deck_bian_intro; cat ../x', 'if false; then cd deck_bian_intro; fi; cat ../x', 'f() { cd deck_bian_intro; }; cat ../x', 'cd $D; cat ../x',
    `cd deck_bian_intro; cd "${dir}"; cat ../x`, `cd deck_bian_intro; cat "${dir}/../x"`, "cd deck_bian_intro; bash -c 'cd ..; cat ../x'", "cd deck_bian_intro; sh <<EOF\ncd ..\ncat ../x\nEOF", 'cd link; ls', 'cd deck_bian_intro; cd ../..; ls', 'sh a.sh', 'python3 up.py', 'cd deck_bian_intro && python3 ../file.py', 'cd deck_bian_intro && sh ../go.sh', 'cd deck_bian_intro; echo "cd x"; cat ../../x', '# cd deck_bian_intro\ncat ../x', 'echo cd deck_bian_intro; cat ../x', 'cd deck_bian_intro; cat ~/x /etc/hosts']) assert.ok(look(c).length, c)
  // 只讀出內容的不算腳本；內容會被執行的仍要列出來
  for (const c of ['cat a.sh', 'head -5 a.sh | wc -l', 'ls a.sh 2>/dev/null']) assert.deepEqual(scripts(c), [], c)
  for (const c of ['sh a.sh', 'cat a.sh | sh', 'cat a.sh > b.sh; sh b.sh', 'sh <(cat a.sh)', 'eval "$(cat a.sh)"', 'eval $(cat a.sh)', 'cat a.sh; sh a.sh', './a.sh', 'cat x && sh a.sh', 'cat a.sh |\nsh']) assert.ok(scripts(c).includes('a.sh'), c)
})
