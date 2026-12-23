// 主程式用的多語系：讀取翻譯檔、決定語言。規則寫在 ui/i18n.js。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import './ui/i18n.js'

export const { NAME, SOURCE, T, Msg, Err, Key, List, dyn, keep, show, tr, zh, use } = globalThis.i18n
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'locales')
const read = l => JSON.parse(fs.readFileSync(path.join(DIR, l + '.json'), 'utf8'))

/** 可以選的語言：{ 代碼: 名稱 }。加語言時只要在 locales/ 放一個檔案，名稱寫在 "_name"。 */
export const LANGS = { [SOURCE]: '繁體中文', ...Object.fromEntries(fs.readdirSync(DIR).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).sort().map(l => [l, read(l)._name || l])) }

/** choice：使用者選的語言，'auto' 或沒有這個語言時依 system（系統的語言清單，喜好在前）決定。都不支援時用英文。 */
export function resolve(choice, system = []) {
  if (Object.hasOwn(LANGS, choice || '')) return choice
  for (const s of system) {
    if (/^zh\b/i.test(s)) return SOURCE
    const l = Object.keys(LANGS).find(l => l.toLowerCase() === s.toLowerCase()) || Object.keys(LANGS).find(l => l.split('-')[0].toLowerCase() === s.split('-')[0].toLowerCase())
    if (l) return l
  }
  return LANGS.en ? 'en' : SOURCE
}
/** 某個語言的翻譯表。缺的文字先用英文，再缺才用中文原文。 */
export const tablesOf = l => (l === SOURCE ? [] : [...new Set([l, 'en'])].filter(x => LANGS[x]).map(read))
