// 同意卡片的內容：指令會執行哪些腳本、看起來會不會碰到簡報資料夾外或網路。
// 這是依文字判斷的提示，不是沙箱；刻意隱藏的寫法看不出來。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { T } from './i18n.js'

const EXT = '(?:py|js|mjs|cjs|ts|sh|bash|zsh|command|ps1|bat|cmd|rb|pl)'
const MAX = 200000
const MARK = 0xE000 // 私用區字元，代表簡報或 deck-kit 資料夾的完整路徑
const inside = (p, root) => { const r = path.relative(root, p); return !r || (!r.startsWith('..') && !path.isAbsolute(r)) }
const real = p => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }

/** 只會讀出內容的指令。它們的參數是資料，不是會執行的腳本。 */
const READERS = /^(?:cat|head|tail|ls|wc|grep|egrep|less|more|stat|file|du|diff|echo|printf|true|cut|tr)$/

/**
 * 依序讀過指令，找出每一段執行時所在的資料夾。
 * at(i)：第 i 個字所在位置可能的資料夾；data(i)：那個位置是不是純讀取指令的參數。
 * 能確定 cd 會成功時只留新的資料夾；看不懂的寫法（變數、迴圈、引號裡的 cd 等）一律保留起始資料夾，寧可多問。
 */
function places(text, starts, resolve = path.resolve) {
  const first = [...new Set(starts)], union = (...l) => [...new Set(l.flat())]
  const segs = [], stack = [], heredocs = []
  let cur = first, before = null, unsure = false, depth = 0, start = 0, words = [], word = null, piped = false, writes = false, chain = true, pipe = 0
  let target = false // 下一個字是轉向的檔名，不是參數
  const flush = () => { if (word !== null) { if (!target) words.push(word); target = false } word = null }
  const isDir = d => { try { return fs.statSync(d).isDirectory() } catch { return false } }
  // sep：這一段後面的分隔符號
  const end = (i, sep) => {
    flush()
    const w = [...words]
    while (/^(?:then|do|else|elif|if|while|until|!|\{)$/.test(w[0])) { if (/^(?:if|while|until|\{)$/.test(w[0])) depth++; w.shift() }
    if (/^(?:for|case|select|function)$/.test(w[0])) depth++
    segs.push({ start, end: i, cur, cmd: w[0], pipe, writes, sub: stack.length > 0 })
    if (w[0] === 'cd') {
      const lone = !piped && sep !== '|' && sep !== '&' && !depth, to = w[1]
      if (w.length !== 2 || !to || /[$`*?[~]/.test(to) || to.startsWith('-') || !lone) unsure = true
      const next = to ? union(...cur.map(b => { const t = resolve(b, to); return [t, real(t)] })) : cur
      if (!(chain && cur.every(b => isDir(resolve(b, to || '.'))))) { before = union(before || [], cur); chain = false }
      cur = next
    } else if (w.length) {
      chain = false
      if (w.includes('cd') || /^(?:pushd|popd|eval|source|\.)$/.test(w[0])) unsure = true
    }
    if (/^(?:fi|done|esac|\})$/.test(w[0])) depth--
    // && 後面只有前面成功才會執行；其他分隔符號之後，前面的 cd 可能沒有成功
    if (sep !== '&&') { if (before) cur = union(cur, before); before = null; chain = sep !== '||' && sep !== '|' }
    piped = sep === '|'; if (!piped) pipe++
    words = []; writes = false; target = false; start = i
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') { if (text[i + 1] !== '\n') word = (word || '') + (text[i + 1] || ''); i++; continue }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== c) j += c === '"' && text[j] === '\\' ? 2 : 1
      const q = text.slice(i + 1, j)
      if (/\bcd\b|chdir/.test(q)) unsure = true
      word = (word || '') + q; i = j; continue
    }
    if (c === '#' && word === null) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue }
    if (c === '<' && text.startsWith('<<<', i)) { flush(); i += 2; continue }
    const h = c === '<' && /^<<-?\s*(["']?)([\w-]+)\1/.exec(text.slice(i, i + 80))
    if (h) { flush(); heredocs.push(h[2]); i += h[0].length - 1; continue }
    if (c === '\n' && heredocs.length) {
      end(i, ';')
      while (heredocs.length) {
        const tag = heredocs.shift(), m = new RegExp(`\\n[\\t ]*${tag}[\\t ]*(?=\\n|$)`).exec(text.slice(i)), stop = m ? i + m.index + m[0].length : text.length
        if (/\bcd\b|chdir/.test(text.slice(i, stop))) unsure = true
        // 內容屬於前一段指令，用那一段的資料夾判斷
        segs.push({ ...segs.at(-1), start: i, end: stop }); i = stop
      }
      start = i; i--; if (text[i + 1] === '\n') i++
      continue
    }
    if (c === '>' || (c === '&' && (text[i + 1] === '>' || /[<>]/.test(text[i - 1] || '')))) {
      const dest = text.slice(i).replace(/^[&>|]+/, '')
      if (c === '>' && !/^\s*(?:\/dev\/null|[12]\b)/.test(dest)) writes = true
      if (/^\d$/.test(word || '')) word = null
      flush(); target = true; continue
    }
    if (/\s/.test(c) && c !== '\n') { flush(); continue }
    if (c === '\n' || c === ';') { end(i, ';'); continue }
    if (c === '&' || c === '|') { const two = text[i + 1] === c; end(i, two ? c + c : c); if (two) i++; continue }
    if (c === '(') { const save = { cur: null, before, chain, piped }; if (word !== null || words.length) flush(); end(i, '&&'); save.cur = cur; stack.push(save); before = null; continue }
    if (c === ')') { end(i, ';'); const s = stack.pop(); if (s) ({ cur, before, piped } = s); chain = false; continue }
    if (c === '`') unsure = true
    word = (word || '') + c
  }
  end(text.length, ';')
  const all = union(first, ...segs.map(s => s.cur)), find = i => segs.find(s => i >= s.start && i < s.end)
  return {
    all, at: i => (unsure ? all : find(i)?.cur || all),
    data: i => { const s = find(i); return !!s && !s.sub && segs.every(o => o.pipe !== s.pipe || (READERS.test(o.cmd || '') && !o.writes)) },
  }
}

/** 指令會執行的腳本，連同它再呼叫或匯入的腳本。讀不完整時 cut 為 true。 */
export function scriptsIn(cmd, dir, pluginDir) {
  const out = new Map(), root = real(pluginDir)
  const visit = (text, bases, depth, py, skip) => {
    const names = [...text.matchAll(new RegExp(`"([^"\\n]+\\.${EXT})"|'([^'\\n]+\\.${EXT})'|([^\\s"'\`;|&<>()$=,]+\\.${EXT})(?![\\w.])|(?:^|[\\s;&|])(\\.{1,2}/[^\\s"'\`;|&<>()$]+)`, 'gi'))].filter(m => !skip?.(m.index + m[0].length - 1)).map(m => m[1] || m[2] || m[3] || m[4])
    for (const m of text.matchAll(/\s-m\s+([\w.]+)/g)) names.push(m[1].replaceAll('.', '/') + '.py')
    if (py) for (const m of text.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w., ]+))/gm)) for (const n of (m[1] || m[2]).split(',')) names.push(n.trim().split(' ')[0].replace(/^\.+/, '').replaceAll('.', '/') + '.py')
    for (const n of names) for (const b of bases) {
      const f = path.resolve(b, n)
      try { if (!fs.statSync(f).isFile()) continue } catch { continue }
      const id = real(f)
      if (out.has(id) || inside(id, root) || out.size >= 30) break
      const all = fs.readFileSync(f, 'utf8')
      out.set(id, { path: inside(id, real(dir)) ? path.relative(real(dir), id) : id, text: all.slice(0, MAX), cut: all.length > MAX })
      if (depth) visit(all, [path.dirname(f), dir], depth - 1, /\.py$/i.test(f))
      break
    }
  }
  const cds = [...cmd.matchAll(/(?:^|[;&|\s])cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g)].map(m => path.resolve(dir, m[1] || m[2] || m[3]))
  const where = places(cmd, [dir])
  visit(cmd, [...new Set([...cds, ...where.all, dir])], 3, /python/i.test(cmd), where.data)
  return [...out.values()]
}

const PROGRAMS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/dev/null', '/dev/stdout', '/dev/stderr', '/dev/stdin']
const FONTS = ['/System/Library/Fonts', '/Library/Fonts', '/usr/share/fonts', 'C:\\Windows\\Fonts']
const NET_CMD = /(?:^|[\s;&|(/])(curl|wget|nc|ncat|ssh|scp|sftp|rsync|ftp|telnet)(?=\s|$)|\b(git\s+(?:push|pull|fetch|clone)|pip3?\s+install|npm\s+(?:i|install|publish)|npx)\b|(https?:\/\/(?!schemas\.|www\.w3\.org)[^\s"'`;|&<>()]+)/
const NET_CODE = /\b(?:import|from)\s+(requests|urllib|http\.client|socket|httpx|aiohttp|smtplib|ftplib)\b|require\(\s*['"](?:node:)?(https?|net)['"]|\b(fetch)\(/
const APP_CMD = /(?:^|[;&|(\n]|\b(?:sudo|xargs|then|do|exec|nohup)\s)\s*(?:\/usr\/bin\/)?(open|osascript|xdg-open|start|explorer|launchctl|defaults|sudo)(?=\s|$)/g

/** 看起來會碰到資料夾外、其他應用或網路的地方；空陣列代表沒看出來。allowed 是可以使用的資料夾。 */
export function reaches(cmd, scripts, dir, allowed = []) {
  const hits = new Set(), roots = [dir, ...allowed].map(real), ok = [...PROGRAMS, ...FONTS]
  const start = [real(dir)]
  const check = (raw, bases = start) => { for (const b of bases) checkFrom(raw, b) }
  const checkFrom = (raw, base) => {
    let p = full(raw)
    if (p !== raw) raw = p
    if (/^(~|\$\{?HOME\b|%USERPROFILE%)/i.test(p)) p = p.replace(/^(~|\$\{?HOME\}?|%USERPROFILE%)/i, os.homedir())
    const drive = /^[A-Za-z]:[\\/]/.test(p)
    if (p.startsWith('/')) {
      // 像 /ppt/slides/slide1.xml 這種檔案內部的路徑，不是電腦上的位置
      const top = p.split('/').find(Boolean)
      if (top && !/[*?[{]/.test(top) && !fs.existsSync('/' + top)) return
    } else if (!drive) { if (!/(^|[\\/])\.\.([\\/]|$)/.test(p)) return; p = path.resolve(base, p) }
    if (ok.some(o => inside(p, o)) || roots.some(r => inside(real(p), r) || inside(p, r)) || /[\\/]deck-kit-(render|review)-\w+/.test(p)) return
    hits.add(raw)
  }
  // 簡報資料夾與 deck-kit 的完整路徑先換成一個代號。路徑含空格、括號時，後面依空格切開的比對才不會切到一半。
  // 含特殊字元的路徑，只有放在引號裡或加了反斜線時才算；沒有這樣寫時，指令真的會碰到別的位置
  const home = os.homedir(), known = [...new Set([dir, ...allowed].flatMap(r => [path.resolve(r), real(r)]))].sort((a, b) => b.length - a.length)
  const spelled = known.flatMap((r, i) => [r, ...(r.startsWith(home + path.sep) ? ['$HOME', '${HOME}'].map(h => h + r.slice(home.length)) : [])].map(t => [t, String.fromCharCode(MARK + i)]))
  const full = p => { const r = known[p.charCodeAt(0) - MARK]; return r ? r + p.slice(1) : p }
  const quote = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hideOwn = text => spelled.reduce((t, [r, mark]) => t.replace(new RegExp(`(["'])${quote(r)}(?=/[^"'\\n]*\\1|\\1)`, 'g'), '$1' + mark)
    .replace(new RegExp(`(^|[\\s=])${quote(r.replace(/[^\w\u0080-\uffff/.${}-]/g, '\\$&'))}(?=[/\\s;&|)]|$)`, 'g'), '$1' + mark), text)
  // shell 語法：指令本身與 .sh 腳本
  const shell = (raw, bases = start) => {
    const text = hideOwn(raw), where = places(text, bases, (b, t) => path.resolve(b, full(t)))
    for (const m of text.matchAll(/(^|[\s"'=:(<>])((?:\/|~|\.\.|\$\{?HOME|[A-Za-z]:[\\/])[^\s"'`;|&<>(),]*|[^\s"'`;|&<>(),=]*\/\.\.(?:\/[^\s"'`;|&<>(),]*)?)/g)) {
      if (m[1] === ':' && m[2].startsWith('//')) continue // 網址
      if (/^\/+$/.test(m[2]) && /["']/.test(m[1]) && /[(,+]\s*$/.test(text.slice(0, m.index))) continue // 程式裡的分隔字元，例如 split('/')
      check(m[2], where.at(m.index + m[1].length))
    }
    const own = new Set(['HOME', 'PWD', ...[...text.matchAll(/(?:^|[\s;&|(])(\w+)=|\bfor\s+(\w+)\s+in\b|\bread\s+(?:-\w+\s+)*(\w+)/g)].flatMap(m => m.slice(1).filter(Boolean))])
    for (const m of text.matchAll(/\$\{?([A-Za-z_]\w*)\}?(?=["']?(?:[/\s;|&]|$))/g)) if (!own.has(m[1]) && (/^(TMPDIR|TMP|TEMP|OLDPWD)$/.test(m[1]) || text[m.index + m[0].length] === '/')) hits.add(m[0])
    if (/(?:^|[;&|(\n])\s*cd\s*(?:-\s*)?(?=$|[;&|\n])/.test(text)) hits.add('cd')
    for (const m of text.matchAll(APP_CMD)) hits.add(T`${m[1]}（會操作其他應用或系統）`)
    // 用捷徑（symlink）cd 到資料夾外
    for (const d of where.all) if (roots.some(r => inside(d, r)) && !roots.some(r => inside(real(d), r))) hits.add(d)
    return where
  }
  const top = shell(cmd), plain = places(cmd, start)
  const from = s => { const n = path.basename(s.path), l = []; for (let i = cmd.indexOf(n); i >= 0; i = cmd.indexOf(n, i + 1)) l.push(...plain.at(i)); return l }
  const moves = scripts.some(s => /\b(?:cd|chdir|cwd|pushd)\b/.test(s.text)), called = scripts.flatMap(from)
  for (const s of scripts) {
    // 腳本從哪個資料夾執行。腳本自己會換資料夾時，看所有可能；用腳本所在位置組路徑時，也從那裡算
    const own = from(s), bases = [...new Set([...(moves ? top.all : own.length ? own : called), ...(/__file__|__dirname|import\.meta|BASH_SOURCE|\$0|__dir__/.test(s.text) ? [real(path.dirname(path.resolve(dir, s.path)))] : [])])]
    if (!bases.length) bases.push(...top.all)
    if (path.isAbsolute(s.path)) hits.add(s.path)
    if (s.cut) hits.add(T`${s.path}（太長，沒有全部檢查）`)
    if (/\.(sh|bash|zsh|command)$/i.test(s.path)) { shell(s.text.replace(/^#.*$/gm, ''), bases); continue }
    for (const m of s.text.matchAll(/["'`]((?:\/|~|\.\.|[A-Za-z]:[\\/])[^"'`\n]*)["'`]/g)) if (!/^(\/+|~)$/.test(m[1]) && !m[1].startsWith('//')) check(m[1], bases)
    if (/\b(?:listdir|walk|scandir|Path|rmtree|glob|chdir|readdirSync|rmSync)\(\s*["'](?:\/|~)["']/.test(s.text)) hits.add(T`${s.path}：/`)
    if (/Path\.home\(|expanduser\(|homedir\(/.test(s.text)) hits.add(T`${s.path}：使用者資料夾`)
    const app = /subprocess|os\.system|child_process/.test(s.text) && /["'](osascript|open|xdg-open)(?=["'\s])/.exec(s.text)
    if (app) hits.add(T`${app[1]}（會操作其他應用或系統）`)
  }
  const net = NET_CMD.exec(cmd) || [cmd, ...scripts.map(s => s.text)].map(t => NET_CODE.exec(t)).find(Boolean) || scripts.filter(s => /sh$/i.test(s.path)).map(s => NET_CMD.exec(s.text)).find(Boolean)
  return { paths: [...hits].slice(0, 8), net: net ? net.slice(1).find(Boolean) : '' }
}
