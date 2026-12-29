import { db } from './db.js'

db.exec('CREATE TABLE IF NOT EXISTS ai_config (id INTEGER PRIMARY KEY CHECK (id = 1), base_url TEXT NOT NULL, api_key TEXT NOT NULL, model TEXT NOT NULL)')
if (!db.prepare('PRAGMA table_info(ai_config)').all().some((c) => c.name === 'protocol')) {
  db.exec("ALTER TABLE ai_config ADD COLUMN protocol TEXT NOT NULL DEFAULT 'auto'")
}

export const PROTOCOLS = ['auto', 'openai', 'anthropic', 'gemini', 'responses']
export const aiConfig = () => db.prepare('SELECT base_url AS baseUrl, api_key AS apiKey, model, protocol FROM ai_config WHERE id = 1').get()

// 表单值整理；Key 留空时只在接口地址没变的情况下沿用已存的 Key，避免发给别的服务器
export function resolveAi({ baseUrl, apiKey, model, protocol = 'auto' } = {}) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\/[^\s]+$/.test(baseUrl.trim()) || typeof apiKey !== 'string' || !PROTOCOLS.includes(protocol)) return null
  // 允许直接粘贴完整的调用地址
  const url = baseUrl.trim().replace(/\/+$/, '').replace(/\/(chat\/completions|messages|responses|models)$/, '')
  const old = aiConfig()
  const key = apiKey.trim() || (old?.baseUrl === url ? old.apiKey : '')
  return { baseUrl: url, apiKey: key, model: typeof model === 'string' ? model.trim() : '', protocol }
}

export function saveAiConfig(input) {
  const c = resolveAi(input)
  if (!c?.model) return false
  db.prepare('INSERT OR REPLACE INTO ai_config (id, base_url, api_key, model, protocol) VALUES (1,?,?,?,?)').run(c.baseUrl, c.apiKey, c.model, c.protocol)
  return true
}

// 自动模式按顺序尝试；遇到这些状态码说明协议多半不对，换下一种
const WRONG_PROTOCOL = [401, 403, 404, 405, 501]
function candidates({ baseUrl, protocol }) {
  if (protocol && protocol !== 'auto') return [protocol]
  const { hostname, pathname } = new URL(baseUrl)
  if (hostname === 'api.anthropic.com') return ['anthropic']
  if (hostname === 'generativelanguage.googleapis.com') return [pathname.includes('/openai') ? 'openai' : 'gemini']
  return ['openai', 'anthropic', 'gemini']
}

// 地址里已带版本段（/v1、/v3、/v4、/v1beta、/openai）就原样使用，否则补默认版本
const root = (baseUrl, protocol) => /\/(v\d+(beta)?|openai)$/.test(baseUrl) ? baseUrl : `${baseUrl}/${protocol === 'gemini' ? 'v1beta' : 'v1'}`

function headersFor(protocol, key) {
  const h = { 'Content-Type': 'application/json' }
  if (protocol === 'anthropic') h['anthropic-version'] = '2023-06-01'
  if (!key) return h
  if (protocol === 'gemini') h['x-goog-api-key'] = key
  else if (protocol === 'anthropic') {
    h['x-api-key'] = key
    h.Authorization = `Bearer ${key}` // 不少中转站只认 Bearer
    if (key.startsWith('sk-ant-api')) delete h.Authorization
  } else { h.Authorization = `Bearer ${key}`; h['api-key'] = key }
  return h
}

async function upstreamError(res) {
  const detail = (await res.text().catch(() => '')).slice(0, 300)
  return Object.assign(new Error(`upstream ${res.status}: ${detail}`), { status: res.status, detail })
}

async function tryEach(config, run) {
  let first
  for (const protocol of candidates(config)) {
    try { return await run(protocol) } catch (e) {
      first ??= e
      if (!WRONG_PROTOCOL.includes(e.status)) throw e
    }
  }
  throw first
}

export function listModels(config) {
  return tryEach(config, async (protocol) => {
    const query = protocol === 'anthropic' ? '?limit=1000' : protocol === 'gemini' ? '?pageSize=1000' : ''
    const res = await fetch(`${root(config.baseUrl, protocol)}/models${query}`, { redirect: 'error', signal: AbortSignal.timeout(25_000), headers: headersFor(protocol, config.apiKey) })
    if (!res.ok) throw await upstreamError(res)
    const body = await res.json()
    const list = Array.isArray(body) ? body : body.data ?? body.models ?? []
    return [...new Set(list.map((m) => typeof m === 'string' ? m : m?.id ?? m?.name?.replace(/^models\//, '')).filter((v) => typeof v === 'string'))].sort()
  })
}

function request(protocol, { baseUrl, model }, system, messages, maxTokens, stream) {
  const base = root(baseUrl, protocol)
  if (protocol === 'gemini') {
    const name = model.replace(/^models\//, '')
    return [`${base}/models/${encodeURIComponent(name)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`, {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    }]
  }
  if (protocol === 'anthropic') return [`${base}/messages`, { model, system, messages, max_tokens: maxTokens, stream }]
  if (protocol === 'responses') return [`${base}/responses`, { model, instructions: system, input: messages, stream }]
  // 不传 max_tokens：部分新模型不接受该参数，推理模型也容易因此返回空内容
  return [`${base}/chat/completions`, { model, messages: [{ role: 'system', content: system }, ...messages], stream }]
}

const joined = (parts) => Array.isArray(parts) ? parts.filter((p) => !p.thought).map((p) => p.text ?? '').join('') : ''

// 从一个流式事件或一个完整响应里取出文字
export function textOf(d) {
  if (d?.error || d?.type === 'error' || d?.type === 'response.failed') {
    throw new Error(`upstream error: ${JSON.stringify(d.error ?? d).slice(0, 300)}`)
  }
  if (d?.type === 'response.output_text.delta') return d.delta ?? ''
  if (typeof d?.type === 'string' && d.type.startsWith('response.')) return ''
  if (d?.choices) {
    const c = d.choices[0]?.delta?.content ?? d.choices[0]?.message?.content ?? ''
    return typeof c === 'string' ? c : joined(c)
  }
  if (d?.candidates) return joined(d.candidates[0]?.content?.parts)
  if (d?.delta) return d.delta.type === 'text_delta' ? d.delta.text : ''
  if (d?.output) return d.output.map((o) => joined(o.content)).join('')
  return joined(d?.content)
}

const lineText = (line) => {
  if (!line.startsWith('data:')) return ''
  let data
  try { data = JSON.parse(line.slice(5)) } catch { return '' } // [DONE] 等
  return textOf(data)
}

// 流式调用：每收到一段文字回调 onText，返回全文。timeout 是“无数据”超时
export async function askAi(config, system, history, { maxTokens = 4096, timeout = 120_000, onText = () => {}, signal } = {}) {
  const start = history.findIndex((m) => m.role === 'user')
  const messages = history.slice(Math.max(start, 0)).map(({ role, content }) => ({ role, content }))
  const idle = new AbortController()
  let timer
  const touch = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(new Error('timeout')), timeout) }
  const abort = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal
  let full = ''
  const emit = (t) => { if (t) { full += t; onText(t) } }
  try {
    touch()
    await tryEach(config, async (protocol) => {
      const send = (stream) => {
        const [url, body] = request(protocol, config, system, messages, maxTokens, stream)
        return fetch(url, { method: 'POST', redirect: 'error', signal: abort, headers: headersFor(protocol, config.apiKey), body: JSON.stringify(body) })
      }
      let res = await send(true)
      if (!res.ok) {
        const error = await upstreamError(res)
        if (res.status !== 400 || !/stream/i.test(error.detail)) throw error
        res = await send(false) // 个别模型不支持流式
        if (!res.ok) throw await upstreamError(res)
      }
      const decoder = new TextDecoder()
      const isJson = res.headers.get('content-type')?.includes('application/json')
      let buffer = ''
      for await (const chunk of res.body) {
        touch()
        buffer += decoder.decode(chunk, { stream: true })
        if (isJson) continue
        const lines = buffer.split('\n')
        buffer = lines.pop()
        for (const line of lines) emit(lineText(line))
      }
      if (isJson && !buffer.startsWith('data:')) emit([JSON.parse(buffer)].flat().map(textOf).join(''))
      else for (const line of buffer.split('\n')) emit(lineText(line))
    })
  } finally { clearTimeout(timer) }
  return full
}
