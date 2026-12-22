import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const md = vm.runInNewContext(fs.readFileSync(new URL('../src/ui/markdown.js', import.meta.url), 'utf8') + '\nmd')

test('行內格式：中文標點旁的粗體、檔名底線、程式碼內不處理', () => {
  assert.equal(md.inline('**「重點」**說明，**審稿意見：已採納**'), '<strong>「重點」</strong>說明，<strong>審稿意見：已採納</strong>')
  assert.equal(md.inline('`{ref:}` 與 `a**b**` 在 簡報_AI_初稿.pptx'), '<code>{ref:}</code> 與 <code>a**b**</code> 在 簡報_AI_初稿.pptx')
  assert.equal(md.inline('3 * 4 * 5，*斜*，***都要***，**粗 *斜* 字**'), '3 * 4 * 5，<em>斜</em>，<strong><em>都要</em></strong>，<strong>粗 <em>斜</em> 字</strong>')
  assert.equal(md.inline('**沒有結尾 `也是'), '**沒有結尾 &#96;也是'.replace('&#96;', '`'))
})
test('原文的 HTML 與危險連結只當文字', () => {
  assert.doesNotMatch(md.block('<img src=x onerror=alert(1)>\n\n```\n<script>\n```\n|<b>|b|\n|-|-|\n|<i>|`<u>`|'), /<(img|script|b|i|u)\b/)
  assert.doesNotMatch(md.inline('[x](javascript:alert(1)) [y](http://a.b) [z](https://a.b/"onclick="x)'), /javascript:[^<]*"|href="http:|"onclick/)
  assert.match(md.inline('[文件](https://a.b/c_d*e*)'), /<a href="https:\/\/a\.b\/c_d\*e\*" target="_blank" rel="noreferrer">文件<\/a><span class="dom">（a\.b）<\/span>/)
  assert.equal(md.inline('\x000\x00'), '0')
})
test('區塊：標題、巢狀清單、表格、引用、分隔線', () => {
  assert.equal(md.block('**變更**\n- 甲\n  - 乙\n- 丙\n\n1. 一\n\n2. 二\n   續行\n結尾'), '<p><strong>變更</strong></p><ul><li>甲<ul><li>乙</li></ul></li><li>丙</li></ul><ol><li value="1">一</li><li value="2">二<br>續行</li></ol><p>結尾</p>')
  assert.equal(md.block('## 標題\n第一行\n第二行\n---\n> 引用'), '<h4 class="h2">標題</h4><p>第一行<br>第二行</p><hr><blockquote><p>引用</p></blockquote>')
  assert.equal(md.block('| 頁 | 說明 |\n|---|:-:|\n| P1 | **甲** |\n後文'), '<div class="table"><table><thead><tr><th>頁</th><th>說明</th></tr></thead><tbody><tr><td>P1</td><td><strong>甲</strong></td></tr></tbody></table></div><p>後文</p>')
  for (const odd of ['', '- ', '-', '|', '| a |\n|', '```\n沒有結尾', '    - 縮排開頭\n- 外層', '1. a\n    - b\n  - c', undefined]) assert.equal(typeof md.block(odd), 'string')
  assert.match(md.block('    - 縮排開頭\n- 外層'), /縮排開頭.*外層/)
})
test('逐行檢視', () => {
  assert.equal(md.line('|---|---|'), null); assert.equal(md.line('  '), null)
  assert.equal(JSON.stringify(md.line('  - **甲**')), JSON.stringify({ cls: 'item', indent: 1, html: '<span>•</span> <span><strong>甲</strong></span>' }))
  assert.equal(md.line('## 主張').cls, 'h'); assert.equal(md.line('| a | b |').html, '<span>a</span> <span>b</span>')
})
