import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const pages = vm.runInNewContext(fs.readFileSync(new URL('../src/ui/pages.js', import.meta.url), 'utf8') + '\npages')
const deck = l => pages.note(l.map(([title, text, sig], i) => ({ page: i + 1, sig: sig || title + text, title, shapes: [{ text: title }, { text }] })))
const A = [['現況', '三成案件卡在徵審'], ['方案比較', '甲案兩個月，乙案五個月'], ['時程', '三月上線，六月檢討'], ['風險', '人力不足時延後第二階段']]
const run = (a, b) => { const r = pages.pair(deck(a), deck(b)); return JSON.parse(JSON.stringify({ of: r.of, gone: r.gone, moved: [...r.moved] })) }

test('插入一頁：後面的頁只是順延，不算移動或修改', () => {
  assert.deepEqual(run(A, [A[0], ['成本', '投資三千萬元'], ...A.slice(1)]), { of: [0, -1, 1, 2, 3], gone: [], moved: [] })
})
test('刪除、移動與改寫可以分辨', () => {
  assert.deepEqual(run(A, [A[0], A[2], A[3]]), { of: [0, 2, 3], gone: [1], moved: [] })
  assert.deepEqual(run(A, [A[0], A[2], A[3], A[1]]), { of: [0, 2, 3, 1], gone: [], moved: [3] })
  assert.deepEqual(run(A, [A[0], ['方案比較', '改成比較三個方案'], ['上線時程', '三月上線，九月檢討'], A[3]]), { of: [0, 1, 2, 3], gone: [], moved: [] })
})
test('標題重複時不會亂配；舊版只有指紋時用頁碼對', () => {
  assert.deepEqual(run([['附錄', '甲表'], ['附錄', '乙表']], [['附錄', '新增的說明文字很長'], ['附錄', '甲表'], ['附錄', '乙表']]).of, [-1, 0, 1])
  const r = pages.pair([{ sig: 'a', page: 1 }, { sig: 'b', page: 2 }], deck([['一', '甲', 'a'], ['二', '乙', 'c']]))
  assert.deepEqual([...r.of], [0, 1])
})

test('題目和哪幾頁有關：看 AI 標的頁碼與題目裡的頁碼', () => {
  const f = (question, page) => [...pages.asked({ question, page, basis: '出處是 P25' })]
  assert.deepEqual(f('P6 要補「BIAN 組織歷史背景」，內容怎麼寫？'), [6])
  assert.deepEqual(f('第 3 頁與 P 12 的數字要一致嗎？'), [3, 12])
  assert.deepEqual(f('費用要在會前補上嗎？', 5), [5]); assert.deepEqual(f('P5 和 P7 要合併嗎？', 7), [7, 5])
  assert.deepEqual(f('要納入 P2P 業務、MVP3 與 P1.5 版嗎？共 6 頁夠嗎？'), [])
})
