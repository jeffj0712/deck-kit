// 同意卡片的內容：指令會執行哪些腳本、看起來會不會碰到簡報資料夾外或網路。
// 這是依文字判斷的提示，不是沙箱；刻意隱藏的寫法看不出來。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const EXT = '(?:py|js|mjs|cjs|ts|sh|bash|zsh|command|ps1|bat|cmd|rb|pl)'
const MAX = 200000
const inside = (p, root) => { const r = path.relative(root, p); return !r || (!r.startsWith('..') && !path.isAbsolute(r)) }
const real = p => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }

/** 指令會執行的腳本，連同它再呼叫或匯入的腳本。讀不完整時 cut 為 true。 */
export function scriptsIn(cmd, dir, pluginDir) {
  const out = new Map(), root = real(pluginDir)
  const visit = (text, bases, depth, py) => {
    const names = [...text.matchAll(new RegExp(`"([^"\\n]+\\.${EXT})"|'([^'\\n]+\\.${EXT})'|([^\\s"'\`;|&<>()$=,]+\\.${EXT})(?![\\w.])|(?:^|[\\s;&|])(\\.{1,2}/[^\\s"'\`;|&<>()$]+)`, 'gi'))].map(m => m[1] || m[2] || m[3] || m[4])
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
  visit(cmd, [...cds, dir], 3, /python/i.test(cmd))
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
  const check = raw => {
    let p = raw
    if (/^(~|\$\{?HOME\b|%USERPROFILE%)/i.test(p)) p = p.replace(/^(~|\$\{?HOME\}?|%USERPROFILE%)/i, os.homedir())
    const drive = /^[A-Za-z]:[\\/]/.test(p)
    if (p.startsWith('/')) {
      // 像 /ppt/slides/slide1.xml 這種檔案內部的路徑，不是電腦上的位置
      const top = p.split('/').find(Boolean)
      if (top && !/[*?[{]/.test(top) && !fs.existsSync('/' + top)) return
    } else if (!drive) { if (!/(^|[\\/])\.\.([\\/]|$)/.test(p)) return; p = path.resolve(dir, p) }
    if (ok.some(o => inside(p, o)) || roots.some(r => inside(real(p), r) || inside(p, r)) || /[\\/]deck-kit-(render|review)-\w+/.test(p)) return
    hits.add(raw)
  }
  // 簡報資料夾與 deck-kit 的完整路徑先換成「.」。路徑含空格、括號時，後面依空格切開的比對才不會切到一半。
  // 含特殊字元的路徑，只有放在引號裡或加了反斜線時才算；沒有這樣寫時，指令真的會碰到別的位置
  const home = os.homedir(), known = [...new Set([dir, ...allowed].flatMap(r => [path.resolve(r), real(r)]))].sort((a, b) => b.length - a.length)
    .flatMap(r => [r, ...(r.startsWith(home + path.sep) ? ['$HOME', '${HOME}'].map(h => h + r.slice(home.length)) : [])])
  const quote = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hideOwn = text => known.reduce((t, r) => t.replace(new RegExp(`(["'])${quote(r)}(?=/[^"'\\n]*\\1|\\1)`, 'g'), '$1.')
    .replace(new RegExp(`(^|[\\s=])${quote(r.replace(/[^\w\u0080-\uffff/.${}-]/g, '\\$&'))}(?=[/\\s;&|)]|$)`, 'g'), '$1.'), text)
  // shell 語法：指令本身與 .sh 腳本
  const shell = raw => {
    const text = hideOwn(raw)
    for (const m of text.matchAll(/(^|[\s"'=:(<>])((?:\/|~|\.\.|\$\{?HOME|[A-Za-z]:[\\/])[^\s"'`;|&<>(),]*|[^\s"'`;|&<>(),=]*\/\.\.(?:\/[^\s"'`;|&<>(),]*)?)/g)) {
      if (m[1] === ':' && m[2].startsWith('//')) continue // 網址
      if (/^\/+$/.test(m[2]) && /["']/.test(m[1]) && /[(,+]\s*$/.test(text.slice(0, m.index))) continue // 程式裡的分隔字元，例如 split('/')
      check(m[2])
    }
    const own = new Set(['HOME', 'PWD', ...[...text.matchAll(/(?:^|[\s;&|(])(\w+)=|\bfor\s+(\w+)\s+in\b|\bread\s+(?:-\w+\s+)*(\w+)/g)].flatMap(m => m.slice(1).filter(Boolean))])
    for (const m of text.matchAll(/\$\{?([A-Za-z_]\w*)\}?(?=["']?(?:[/\s;|&]|$))/g)) if (!own.has(m[1]) && (/^(TMPDIR|TMP|TEMP|OLDPWD)$/.test(m[1]) || text[m.index + m[0].length] === '/')) hits.add(m[0])
    if (/(?:^|[;&|(\n])\s*cd\s*(?:-\s*)?(?=$|[;&|\n])/.test(text)) hits.add('cd')
    for (const m of text.matchAll(APP_CMD)) hits.add(`${m[1]}（會操作其他應用或系統）`)
  }
  shell(cmd)
  for (const s of scripts) {
    if (path.isAbsolute(s.path)) hits.add(s.path)
    if (s.cut) hits.add(`${s.path}（太長，沒有全部檢查）`)
    if (/\.(sh|bash|zsh|command)$/i.test(s.path)) { shell(s.text.replace(/^#.*$/gm, '')); continue }
    for (const m of s.text.matchAll(/["'`]((?:\/|~|\.\.|[A-Za-z]:[\\/])[^"'`\n]*)["'`]/g)) if (!/^(\/+|~)$/.test(m[1]) && !m[1].startsWith('//')) check(m[1])
    if (/\b(?:listdir|walk|scandir|Path|rmtree|glob|chdir|readdirSync|rmSync)\(\s*["'](?:\/|~)["']/.test(s.text)) hits.add(`${s.path}：/`)
    if (/Path\.home\(|expanduser\(|homedir\(/.test(s.text)) hits.add(`${s.path}：使用者資料夾`)
    const app = /subprocess|os\.system|child_process/.test(s.text) && /["'](osascript|open|xdg-open)(?=["'\s])/.exec(s.text)
    if (app) hits.add(`${app[1]}（會操作其他應用或系統）`)
  }
  const net = NET_CMD.exec(cmd) || [cmd, ...scripts.map(s => s.text)].map(t => NET_CODE.exec(t)).find(Boolean) || scripts.filter(s => /sh$/i.test(s.path)).map(s => NET_CMD.exec(s.text)).find(Boolean)
  return { paths: [...hits].slice(0, 8), net: net ? net.slice(1).find(Boolean) : '' }
}
