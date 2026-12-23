// 連線設定：Anthropic 官方 API，或公司提供的 base_url 加 API key。不依賴 Electron，方便測試。
import { Err, T } from './i18n.js'

export const OFFICIAL = 'https://api.anthropic.com'

/** 整理使用者貼上的網址：補協定、去掉結尾斜線與 API 路徑（引擎會自己加上 /v1/messages）。 */
export function normalizeBase(raw) {
  let s = String(raw || '').trim()
  if (!s) throw Err`請填寫服務網址`
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s
  let u
  try { u = new URL(s) } catch { throw Err`服務網址格式不正確` }
  if (!/^https?:$/.test(u.protocol)) throw Err`服務網址必須以 https:// 或 http:// 開頭`
  if (u.username || u.password) throw Err`請不要把帳號密碼寫在服務網址裡`
  const path = u.pathname.replace(/\/+$/, '').replace(/\/v1(\/(messages|models|chat\/completions|responses))?$/, '')
  return u.origin + path
}

const DEFAULT_MODEL = 'claude-sonnet-5-6'

/** 非本機的 http 網址：金鑰與內容會以明文傳送，要先請使用者確認。 */
export const isPlain = base => /^http:\/\//i.test(base) && !/^http:\/\/(localhost|127\.[\d.]+|\[::1\])(:\d+)?(\/|$)/i.test(base)

const headersFor = (auth, key) => (auth === 'bearer' ? { authorization: 'Bearer ' + key } : { 'x-api-key': key })

/** 常見的連線錯誤換成中文，保留原本的代碼供資訊單位查詢。 */
function netError(m) {
  const t = [[/NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/, T`找不到這個網址`], [/CONNECTION_REFUSED|ECONNREFUSED/, T`對方拒絕連線`], [/CERT|certificate|SSL/i, T`憑證驗證失敗，可能需要公司根憑證`], [/PROXY|TUNNEL/, T`公司的代理伺服器擋下連線`], [/INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|ENETUNREACH/, T`沒有網路連線`], [/TIMED_OUT|ETIMEDOUT/, T`連線逾時`], [/CONNECTION_(RESET|CLOSED)|ECONNRESET/, T`連線中途中斷`]].find(([r]) => r.test(m))
  return t ? T`${t[1]}（${m}）` : m
}

async function call(fetchFn, url, init) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 20000)
  try {
    // 不跟隨轉址，避免把金鑰帶到其他主機
    const r = await fetchFn(url, { ...init, redirect: 'manual', signal: ctl.signal })
    const text = await r.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* 不是 JSON */ }
    return { status: r.status, json, text }
  } catch (e) {
    return { status: 0, error: ctl.signal.aborted ? T`連線逾時` : netError(e.message) }
  } finally { clearTimeout(t) }
}

const errText = r => String(r.json?.error?.message || r.json?.message || r.json?.detail || '').slice(0, 300)
const looksAnthropic = r => r.json?.type === 'message' || r.json?.type === 'error'

/**
 * 送出一個最小的請求，判斷金鑰放在哪個標頭、端點是哪一種格式。
 * 回傳 { ok, auth, message, warning }。
 */
export async function testConnection({ mode, baseUrl, apiKey, model }, fetchFn) {
  if (!apiKey) return { ok: false, message: T`請填寫 API key` }
  let base
  try { base = mode === 'gateway' ? normalizeBase(baseUrl) : OFFICIAL } catch (e) { return { ok: false, message: e.message } }
  const useModel = (model || '').trim() || DEFAULT_MODEL
  const body = JSON.stringify({ model: useModel, max_tokens: 1, messages: [{ role: 'user', content: '.' }] })
  const warning = isPlain(base)
    ? T`這個網址沒有加密，金鑰與簡報內容會以明文傳送，請確認只在公司內網使用。` : ''

  let last
  for (const auth of mode === 'gateway' ? ['bearer', 'x-api-key'] : ['x-api-key']) {
    const r = await call(fetchFn, base + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...headersFor(auth, apiKey) },
      body,
    })
    last = r
    if (r.status === 0) return { ok: false, message: T`連不到 ${base}：${r.error}。請確認網址、VPN 與公司網路。` }
    if (r.status === 200 && r.json?.type === 'message') return { ok: true, auth, message: T`連線成功（模型 ${r.json.model || useModel}）`, warning }
    if (r.status === 401 || r.status === 403) continue
    if (r.status === 429) return { ok: true, auth, message: T`金鑰有效，但目前達到用量上限。` + errText(r), warning }
    if (r.status >= 500) return { ok: false, auth, message: T`端點暫時異常（狀態 ${r.status}），請稍後再試。${errText(r)}` }
    if (looksAnthropic(r) || (r.status === 400 && /model/i.test(errText(r)))) {
      return { ok: false, auth, message: T`端點有回應，但不接受這個請求：${errText(r) || T`狀態 ${r.status}`}。請確認模型名稱「${useModel}」。` }
    }
    break
  }

  if (mode === 'gateway') {
    // 不是 Claude 格式時，看看是不是 OpenAI 相容端點，讓使用者知道差在哪裡
    const o = await call(fetchFn, base + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey }, body,
    })
    if (o.json && (o.json.object === 'chat.completion' || (o.status !== 404 && o.status !== 405 && o.status !== 401 && o.status !== 403 && o.json.error))) {
      return { ok: false, format: 'openai', message: T`這是 OpenAI 相容端點，沒有提供 Claude 格式的 /v1/messages。目前版本只支援 Claude 格式，請向公司詢問是否有 Claude 格式的網址。` }
    }
  }
  if (last.status === 401 || last.status === 403) return { ok: false, message: T`金鑰被拒絕（狀態 ${last.status}）。${errText(last)}` }
  if (last.status >= 300 && last.status < 400) return { ok: false, message: T`這個網址會轉址到其他位置，請填寫最終的 API 網址。` }
  return { ok: false, message: T`這個網址沒有提供 Claude 格式的 API（狀態 ${last.status}）。請確認服務網址。${errText(last)}` }
}

/** AI 指令的外層腳本：先移除金鑰，再用同一個 shell 執行。 */
export const WRAPPER = '#!/bin/sh\nunset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN\nexec "$CLAUDE_CODE_SHELL" -c "$1"\n'

/** 組出 AI 引擎的環境變數。先清掉系統上既有的 Claude 設定，確保只用使用者在這裡填的金鑰。 */
export function buildEnv(conn, { base = process.env, configDir, extraPath = [], wrapper } = {}) {
  // 每個指令都從簡報資料夾開始，同意卡片的判斷才會和實際位置一致
  const env = { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' }
  for (const [k, v] of Object.entries(base)) {
    if (/^(ANTHROPIC_|CLAUDE|AWS_BEARER_TOKEN_BEDROCK$|ELECTRON_|NODE_OPTIONS$)/i.test(k)) continue
    env[k] = v
  }
  const sep = process.platform === 'win32' ? ';' : ':'
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'PATH'
  env[pathKey] = [...extraPath, env[pathKey]].filter(Boolean).join(sep)
  env.CLAUDE_CONFIG_DIR = configDir
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'deck-kit-app/0.1.0'
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1' // 引擎的自動記憶會讓名稱相近的簡報互通內容
  env.PYTHONUTF8 = '1'
  if (wrapper) {
    // AI 執行的指令都經過 wrapper，拿掉環境變數裡的金鑰
    env.CLAUDE_CODE_SHELL = /\/(ba|z)sh$/.test(env.SHELL || '') ? env.SHELL : '/bin/bash'
    env.CLAUDE_CODE_SHELL_PREFIX = wrapper
  }
  if (conn.mode === 'gateway') {
    env.ANTHROPIC_BASE_URL = normalizeBase(conn.baseUrl)
    env[conn.auth === 'x-api-key' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN'] = conn.apiKey
    env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = '1'
    if (conn.model) for (const n of ['OPUS', 'SONNET', 'HAIKU']) env[`ANTHROPIC_DEFAULT_${n}_MODEL`] = conn.model
  } else {
    env.ANTHROPIC_API_KEY = conn.apiKey
  }
  if (conn.caFile) env.NODE_EXTRA_CA_CERTS = conn.caFile
  return env
}
