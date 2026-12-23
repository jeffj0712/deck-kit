'use strict'
/** 依內容配對兩份投影片，不看頁碼：插頁、刪頁或移頁之後，仍對得到同一頁。 */
const pages = (() => {
  /** 配對需要的內容。sig 是整頁內容的指紋。 */
  const note = sl => sl.map(s => ({ sig: s.sig, page: s.page, n: s.nsig, title: s.title, text: s.shapes.map(x => x.text || '').join(' ').slice(0, 300) }))
  const grams = t => { const s = String(t || '').replace(/\s+/g, ''), m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1) } return { m, n: Math.max(0, s.length - 1) } }
  const like = (a, b) => { if (!a.n && !b.n) return 1; let hit = 0; for (const [g, k] of a.m) hit += Math.min(k, b.m.get(g) || 0); return 2 * hit / (a.n + b.n || 1) }
  /** 最長遞增子序列以外的，就是真的被搬動的頁；只是頁碼順延的不算。 */
  function movedIn(of) {
    const best = [], prev = []
    of.forEach((v, i) => { best[i] = v < 0 ? 0 : 1; prev[i] = -1; if (v >= 0) for (let j = 0; j < i; j++) if (of[j] >= 0 && of[j] < v && best[j] + 1 > best[i]) { best[i] = best[j] + 1; prev[i] = j } })
    const stay = new Set(); let i = best.indexOf(Math.max(...best, 0)); while (i >= 0 && best[i]) { stay.add(i); i = prev[i] }
    return new Set(of.flatMap((v, k) => (v >= 0 && !stay.has(k) ? [k] : [])))
  }
  /** 回傳 { of, gone, moved }：of[i] 是新的第 i 頁對應的舊頁索引（-1 是新增），gone 是不在的舊頁，moved 是換過位置的新頁。 */
  function pair(old, now) {
    const of = now.map(() => -1), left = new Set(old.keys()), take = (i, j) => { of[j] = i; left.delete(i) }, free = () => [...of.keys()].filter(j => of[j] < 0)
    for (const j of free()) { const i = [...left].find(i => old[i].sig === now[j].sig); if (i !== undefined) take(i, j) }
    for (const j of free()) { const t = now[j].title, a = [...left].filter(i => t && old[i].title === t); if (a.length === 1 && free().filter(k => now[k].title === t).length === 1) take(a[0], j) }
    const G = new Map(), g = t => { if (!G.has(t)) G.set(t, grams(t)); return G.get(t) }, score = []
    for (const i of left) for (const j of free()) if (old[i].title !== undefined) score.push([.5 * like(g(old[i].title), g(now[j].title)) + .5 * like(g(old[i].text), g(now[j].text)) + (old[i].page === now[j].page ? .1 : 0), i, j])
    for (const [s, i, j] of score.sort((a, b) => b[0] - a[0])) if (s >= .45 && left.has(i) && of[j] < 0) take(i, j)
    for (const i of [...left]) if (old[i].title === undefined && of[i] === -1) take(i, i) // 舊版只記了指紋，用頁碼對
    return { of, gone: [...left], moved: movedIn(of) }
  }
  /** 題目和哪幾頁有關：AI 標的頁碼優先，再加上題目裡寫到的「P6」「第 6 頁」。依據裡的頁碼常是出處，不算。 */
  function asked(q) {
    const l = [q.page, ...[...String(q.question || '').matchAll(/(?<![A-Za-z0-9])P\s?(\d{1,3})(?![\dA-Za-z%]|\.\d)|第\s*(\d{1,3})\s*頁/g)].map(m => +(m[1] || m[2]))]
    return [...new Set(l.filter(n => Number.isInteger(n) && n > 0))].slice(0, 6)
  }
  return { note, pair, asked }
})()
