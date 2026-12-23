// 多語系：每個語言檔都要有程式裡的所有文字，代入的內容要一致，切換語言後舊紀錄也要跟著換。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAME, LANGS, T, Msg, Err, List, keep, show, resolve, tablesOf, tr, use, zh } from '../src/i18n.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), SRC = path.join(ROOT, 'src')
const table = l => JSON.parse(fs.readFileSync(path.join(SRC, 'locales', l + '.json'), 'utf8'))
const LOCALES = fs.readdirSync(path.join(SRC, 'locales')).map(n => n.replace(/\.json$/, ''))

/** 跳過 ${ … }，傳回右括號之後的位置。 */
function skip(s, i) {
  for (let depth = 1; i < s.length; i++) {
    if (s[i] === '`') i = template(s, i + 1).end
    else if (s[i] === "'" || s[i] === '"') { const q = s[i++]; while (s[i] !== q) i += s[i] === '\\' ? 2 : 1 }
    else if (s[i] === '{') depth++
    else if (s[i] === '}' && !--depth) return i + 1
  }
  throw new Error('括號沒有結束')
}
/** 從反引號之後開始讀，傳回翻譯用的鍵與結尾反引號的位置。 */
function template(s, i) {
  let key = '', n = 0
  while (s[i] !== '`') {
    if (s.startsWith('${', i)) { i = skip(s, i + 2); key += `{${n++}}` } else if (s[i] === '\\') { key += s[i + 1] === 'n' ? '\n' : s[i + 1]; i += 2 } else key += s[i++]
  }
  return { key, end: i }
}
function keys() {
  const out = new Set()
  for (const f of [...fs.readdirSync(SRC), 'ui/app.js', 'ui/i18n.js'].filter(n => n.endsWith('.js'))) {
    const s = fs.readFileSync(path.join(SRC, f), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    for (const m of s.matchAll(/(?<![\w`])(?:T|Msg|Err|Key)`/g)) out.add(template(s, m.index + m[0].length).key)
    for (const m of s.matchAll(/\bList\('([^'\\]*)'/g)) out.add(m[1])
  }
  return [...out].filter(k => /[一-鿿、，；：（）「」。]/.test(k))
}
const slots = s => [...new Set([...s.matchAll(/\{(\d+)(?:[:|][^{}]*)?\}/g)].map(m => m[1]))].sort().join()

test('每個語言檔都有程式裡的所有文字', () => {
  const all = [...new Set([...keys(), ...Object.keys(table('en'))])]
  assert.ok(all.length > 700, `只找到 ${all.length} 句`)
  for (const l of LOCALES) { const t = table(l); assert.deepEqual(all.filter(k => typeof t[k] !== 'string'), [], `${l}.json 缺少的文字`) }
})

test('翻譯代入的內容與原文一致，也不會破壞畫面', () => {
  for (const l of LOCALES) for (const [k, v] of Object.entries(table(l))) {
    assert.equal(slots(v), slots(k), `${l}：${k}`)
    // 翻譯會放進 HTML 的屬性，所以引號要用彎引號
    if (!/["<>&]/.test(k)) assert.doesNotMatch(v, /["<>&]/, `${l}：${k}`)
  }
})

test('語言跟隨系統，也可以自己選', () => {
  assert.equal(resolve('auto', ['zh-Hant-TW', 'en-US']), 'zh-Hant'); assert.equal(resolve(undefined, ['en-GB']), 'en')
  assert.equal(resolve('auto', ['xx-XX', 'zh-TW']), 'zh-Hant'); assert.equal(resolve('auto', ['xx-XX']), 'en'); assert.equal(resolve('auto', []), 'en')
  assert.equal(resolve('en', ['zh-TW']), 'en'); assert.equal(resolve('zh-Hant', ['en-US']), 'zh-Hant'); assert.equal(resolve('沒有這個語言', ['zh-TW']), 'zh-Hant')
  assert.equal(LANGS['zh-Hant'], '繁體中文'); assert.equal(LANGS.en, 'English')
})

test('切換語言後，存下的紀錄也會換', t => {
  t.after(() => use('zh-Hant'))
  const log = JSON.parse(JSON.stringify(keep('text', Msg`依${List('、', [Msg`你的回答`, Msg`${2} 則評語`])}修改`)))
  assert.equal(log.text, '依你的回答、2 則評語修改'); assert.equal(show(log, 'text'), log.text)
  const e = Err`無法存下版本：${new Error('disk')}`; assert.equal(e.message, '無法存下版本：disk')
  use('en', tablesOf('en'))
  assert.equal(show(log, 'text'), 'Revised from your answers, 2 comments'); assert.equal(tr(e), 'Could not save a version: disk'); assert.equal(zh(e), '無法存下版本：disk')
  assert.equal(T`${1} 則評語`, '1 comment'); assert.equal(T`${3} 則評語`, '3 comments')
  assert.equal(show({ text: '已停止。' }, 'text'), 'Stopped.', '舊版存的紀錄，查得到翻譯就換')
  assert.equal(tr({ o: '標題、表格「甲」、支撐點 2' }), 'Title, Table “甲”, Supporting point 2'); assert.equal(tr({ o: '使用者寫的標題' }), '使用者寫的標題')
  use('xx', [{ '已停止。': 'X' }, ...tablesOf('en')]); assert.equal(T`已停止。`, 'X'); assert.equal(T`重試`, 'Retry', '缺的文字先用英文')
})

test('應用名稱只有一個', () => {
  const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(p.productName, NAME); assert.equal(p.build.productName, NAME)
})
