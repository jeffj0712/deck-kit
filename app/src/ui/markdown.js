'use strict'
// 把 AI 寫的 Markdown 轉成 HTML。先跳脫再加標籤，原文裡的 HTML 一律當文字顯示。
// 自己處理而不用套件，因為標準規則在中文標點旁不認粗體，例如 **「重點」**說明。
const md = (() => {
  const esc = s => s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')

  /** 連結真正的網域，寫在連結文字後面。u 已經跳脫過。 */
  const host = u => /^https:\/\/([^/?#\\]+)/.exec(u)?.[1].replace(/^.*@/, '') || u

  /** 單行：粗體、斜體、刪除線、程式碼、連結。底線不當斜體，避免弄壞檔名。 */
  function inline(text, { links = true } = {}) {
    const keep = [], hold = h => `\0${keep.push(h) - 1}\0`
    let s = String(text ?? '').replace(/\0/g, '').replace(/(`+)(.+?)\1(?!`)/g, (_, _t, c) => hold(`<code>${esc(c.trim() || c)}</code>`))
    s = esc(s).replace(/\[([^[\]\n]+)\]\((https:\/\/[^\s()]+)\)/g, (_, t, u) => links ? hold(`<a href="${u}" target="_blank" rel="noreferrer">`) + t + hold(`</a><span class="dom">（${host(u)}）</span>`) : t)
    s = s.replace(/\*\*\*(?!\s)([^*]+?)(?<!\s)\*\*\*/g, '<strong><em>$1</em></strong>').replace(/\*\*(?![\s*])(.+?)(?<!\s)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<![*\w])\*(?![\s*])([^*<\n]+?)(?<!\s)\*(?![*\w])/g, '<em>$1</em>').replace(/~~(?!\s)([^~<]+?)~~/g, '<del>$1</del>')
    return s.replace(/\0(\d+)\0/g, (_, n) => keep[n])
  }

  const ITEM = /^(\s*)(?:([-*+•])|(\d+)[.)])\s+(.*)$/
  const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/
  const SPLIT = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
  const cells = l => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'))
  const task = t => t.replace(/^\[ \]\s+/, '☐ ').replace(/^\[x\]\s+/i, '☑ ')

  function list(items) {
    let out = ''
    for (let i = 0; i < items.length;) {
      const tag = items[i].n ? 'ol' : 'ul', base = items[i].indent
      out += `<${tag}>`
      while (i < items.length && (items[i].n ? 'ol' : 'ul') === tag) {
        const it = items[i++], kids = []
        while (i < items.length && items[i].indent > base + 1) kids.push(items[i++])
        out += `<li${it.n ? ` value="${it.n}"` : ''}>${it.text.map(t => inline(task(t))).join('<br>')}${kids.length ? list(kids) : ''}</li>`
      }
      out += `</${tag}>`
    }
    return out
  }

  /** 整段文字。單一換行照原樣換行。 */
  function block(text) {
    const L = String(text ?? '').replace(/\t/g, '    ').split(/\r?\n/), out = []
    let para = []
    const flush = () => { if (para.length) out.push(`<p>${para.map(l => inline(l)).join('<br>')}</p>`); para = [] }
    for (let i = 0; i < L.length; i++) {
      const l = L[i]
      let m
      if (!l.trim()) flush()
      else if ((m = /^\s*(```+|~~~+)/.exec(l))) {
        flush(); const code = []
        while (++i < L.length && !L[i].trim().startsWith(m[1])) code.push(L[i])
        out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`)
      } else if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(l))) { flush(); out.push(`<h4 class="h${m[1].length}">${inline(m[2])}</h4>`) }
      else if (RULE.test(l)) { flush(); out.push('<hr>') }
      else if (l.includes('|') && L[i + 1]?.includes('-') && L[i + 1].includes('|') && SPLIT.test(L[i + 1])) {
        flush(); const head = cells(l), rows = []
        for (i++; L[i + 1]?.includes('|'); i++) rows.push(cells(L[i + 1]))
        out.push(`<div class="table"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, k) => `<td>${inline(r[k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`)
      } else if (/^\s*>/.test(l)) {
        flush(); const q = [l]
        while (/^\s*>/.test(L[i + 1] || '')) q.push(L[++i])
        out.push(`<blockquote>${block(q.map(x => x.replace(/^\s*> ?/, '')).join('\n'))}</blockquote>`)
      } else if (ITEM.test(l)) {
        flush(); const items = []
        for (;; i++) {
          if ((m = ITEM.exec(L[i] || '')) && !RULE.test(L[i])) items.push({ indent: m[1].length, n: m[3], text: [m[4]] })
          else if (L[i]?.trim() && /^\s{2,}/.test(L[i])) items.at(-1).text.push(L[i].trim()) // 項目內換行
          else if (L[i] !== undefined && !L[i].trim() && ITEM.test(L[i + 1] || '') && !RULE.test(L[i + 1])) continue
          else break
        }
        i--; out.push(list(items))
      } else para.push(l)
    }
    flush()
    return out.join('')
  }

  /** 逐行可點選的檢視：回傳 { cls, indent, html }；不必顯示的行回傳 null。 */
  function line(l) {
    if (!l.trim() || RULE.test(l) || /^\s*(```|~~~)/.test(l) || (l.includes('|') && SPLIT.test(l))) return null
    const o = { links: false }
    let m
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(l))) return { cls: 'h', indent: 0, html: inline(m[2], o) }
    if ((m = ITEM.exec(l))) return { cls: 'item', indent: Math.floor(m[1].length / 2), html: `<span>${m[3] ? m[3] + '.' : '•'}</span> <span>${inline(task(m[4]), o)}</span>` }
    if (/^\s*\|.*\|\s*$/.test(l)) return { cls: 'cells', indent: 0, html: cells(l).map(c => `<span>${inline(c, o)}</span>`).join(' ') }
    if ((m = /^\s*> ?(.*)$/.exec(l))) return { cls: 'quote', indent: 0, html: inline(m[1], o) }
    return { cls: '', indent: 0, html: inline(l.trim(), o) }
  }
  const plain = s => String(s ?? '').replace(/\*\*|`/g, '')
  return { inline, block, line, plain }
})()
