import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { normalizeBase, testConnection, buildEnv, isPlain } from '../src/connection.js'

async function server(handler) {
  const seen = []
  const s = http.createServer((q, r) => {
    q.resume().on('end', () => {
      seen.push([q.url, q.headers.authorization, q.headers['x-api-key']])
      const [status, body, headers] = handler(q)
      r.writeHead(status, { 'content-type': 'application/json', ...headers }); r.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
  })
  await new Promise(k => s.listen(0, '127.0.0.1', k))
  return { url: `http://127.0.0.1:${s.address().port}`, seen, close: () => { s.closeAllConnections(); s.close() } }
}
const ok = { type: 'message', id: 'msg_1', model: 'm', content: [] }

test('整理 base_url', () => {
  for (const s of ['https://a.tw/llm', 'https://a.tw/llm/', 'https://a.tw/llm/v1', 'https://a.tw/llm/v1/messages', 'a.tw/llm/v1/chat/completions ']) assert.equal(normalizeBase(s), 'https://a.tw/llm')
  assert.equal(normalizeBase('http://10.0.0.1:4000/'), 'http://10.0.0.1:4000')
  for (const s of ['', 'ftp://a.tw', 'https://u:p@a.tw', 'https://']) assert.throws(() => normalizeBase(s))
})

test('先試 Bearer，被拒絕再試 x-api-key', async () => {
  const s = await server(q => (q.headers['x-api-key'] === 'k' ? [200, ok] : [401, { error: { message: 'no' } }]))
  const r = await testConnection({ mode: 'gateway', baseUrl: s.url + '/v1', apiKey: 'k' }, fetch)
  assert.equal(r.ok, true); assert.equal(r.auth, 'x-api-key'); assert.equal(s.seen[0][0], '/v1/messages'); s.close()
})

test('認出 OpenAI 相容端點', async () => {
  const s = await server(q => (q.url === '/v1/chat/completions' ? [200, { object: 'chat.completion' }] : [404, {}]))
  const r = await testConnection({ mode: 'gateway', baseUrl: s.url, apiKey: 'k' }, fetch)
  assert.equal(r.ok, false); assert.equal(r.format, 'openai'); s.close()
})

test('模型名稱錯誤、金鑰錯誤、連不到、轉址', async () => {
  let s = await server(() => [404, { type: 'error', error: { message: 'model: x not found' } }])
  let r = await testConnection({ mode: 'gateway', baseUrl: s.url, apiKey: 'k', model: 'x' }, fetch)
  assert.match(r.message, /模型名稱「x」/); s.close()
  s = await server(() => [401, {}])
  r = await testConnection({ mode: 'gateway', baseUrl: s.url, apiKey: 'k' }, fetch)
  assert.match(r.message, /金鑰被拒絕/); s.close()
  r = await testConnection({ mode: 'gateway', baseUrl: s.url, apiKey: 'k' }, fetch)
  assert.match(r.message, /連不到/)
  const other = await server(() => [200, ok])
  s = await server(() => [302, '', { location: other.url }])
  r = await testConnection({ mode: 'gateway', baseUrl: s.url, apiKey: 'k' }, fetch)
  assert.equal(r.ok, false); assert.equal(other.seen.length, 0, '金鑰不可跟著轉址送出'); s.close(); other.close()
})

test('環境變數只帶使用者填的金鑰', () => {
  const base = { PATH: '/bin', ANTHROPIC_API_KEY: 'old', CLAUDE_CODE_OAUTH_TOKEN: 'sub', HOME: '/h' }
  const g = buildEnv({ mode: 'gateway', baseUrl: 'https://a.tw/v1', apiKey: 'k', auth: 'bearer', model: 'corp' }, { base, configDir: '/c' })
  assert.equal(g.ANTHROPIC_API_KEY, undefined); assert.equal(g.CLAUDE_CODE_OAUTH_TOKEN, undefined)
  assert.equal(g.ANTHROPIC_AUTH_TOKEN, 'k'); assert.equal(g.ANTHROPIC_BASE_URL, 'https://a.tw'); assert.equal(g.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'corp')
  const o = buildEnv({ mode: 'anthropic', apiKey: 'k2' }, { base, configDir: '/c' })
  assert.equal(o.ANTHROPIC_API_KEY, 'k2'); assert.equal(o.ANTHROPIC_BASE_URL, undefined)
})

test('非本機的 http 網址需要確認', () => {
  for (const u of ['http://10.0.0.1:4000', 'http://ai.corp', 'http://127.evil.tw', 'http://localhost.evil.tw']) assert.equal(isPlain(u), true, u)
  for (const u of ['https://ai.corp', 'http://localhost:80', 'http://127.0.0.1:4000/x', 'http://[::1]:80']) assert.equal(isPlain(u), false, u)
})
