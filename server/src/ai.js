import { db } from './db.js'

db.exec('CREATE TABLE IF NOT EXISTS ai_config (id INTEGER PRIMARY KEY CHECK (id = 1), base_url TEXT NOT NULL, api_key TEXT NOT NULL, model TEXT NOT NULL)')

export const aiConfig = () => db.prepare('SELECT base_url AS baseUrl, api_key AS apiKey, model FROM ai_config WHERE id = 1').get()

// 表单值整理；Key 留空时只在接口地址没变的情况下沿用已存的 Key，避免发给别的服务器
export function resolveAi({ baseUrl, apiKey, model } = {}) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\/[^\s]+$/.test(baseUrl.trim()) || typeof apiKey !== 'string') return null
  const url = baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '')
  const old = aiConfig()
  const key = apiKey.trim() || (old?.baseUrl === url ? old.apiKey : '')
  return { baseUrl: url, apiKey: key, model: typeof model === 'string' ? model.trim() : '' }
}

export function saveAiConfig(input) {
  const c = resolveAi(input)
  if (!c?.model) return false
  db.prepare('INSERT OR REPLACE INTO ai_config (id, base_url, api_key, model) VALUES (1,?,?,?)').run(c.baseUrl, c.apiKey, c.model)
  return true
}

const headersFor = (apiKey) => ({
  'Content-Type': 'application/json', 'anthropic-version': '2023-06-01',
  ...(apiKey ? { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey } : {}),
})

export async function listModels({ baseUrl, apiKey }) {
  const res = await fetch(`${baseUrl}/v1/models`, { redirect: 'error', signal: AbortSignal.timeout(25_000), headers: headersFor(apiKey) })
  if (!res.ok) throw new Error(`upstream ${res.status}`)
  const body = await res.json()
  return [...new Set((body.data ?? body.models ?? []).map((m) => m?.id ?? m?.name).filter((v) => typeof v === 'string'))].sort()
}

export async function askAi({ baseUrl, apiKey, model }, system, messages, { maxTokens = 4096, timeout = 120_000 } = {}) {
  const res = await fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
    headers: headersFor(apiKey),
    body: JSON.stringify({ model, system, messages, max_tokens: maxTokens, stream: false }),
  })
  if (!res.ok) throw new Error(`upstream ${res.status}`)
  if (!res.headers.get('content-type')?.includes('event-stream')) {
    return (await res.json()).content.filter((b) => b.type === 'text').map((b) => b.text).join('')
  }
  // 有些接口即使要求非流式也返回 SSE
  return (await res.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => {
    try { const d = JSON.parse(l.slice(5)).delta; return d?.type === 'text_delta' ? d.text : '' } catch { return '' }
  }).join('')
}
