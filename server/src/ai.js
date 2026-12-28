import { db } from './db.js'

db.exec('CREATE TABLE IF NOT EXISTS ai_config (id INTEGER PRIMARY KEY CHECK (id = 1), base_url TEXT NOT NULL, api_key TEXT NOT NULL, model TEXT NOT NULL)')

export const aiConfig = () => db.prepare('SELECT base_url AS baseUrl, api_key AS apiKey, model FROM ai_config WHERE id = 1').get()

export function saveAiConfig({ baseUrl, apiKey, model }) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\/[^\s]+$/.test(baseUrl) || typeof model !== 'string' || !model.trim() || typeof apiKey !== 'string') return false
  const url = baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '')
  const old = aiConfig()
  // 换了接口地址就不沿用旧 Key，避免发给别的服务器
  const key = apiKey.trim() || (old?.baseUrl === url ? old.apiKey : '')
  db.prepare('INSERT OR REPLACE INTO ai_config (id, base_url, api_key, model) VALUES (1,?,?,?)').run(url, key, model.trim())
  return true
}

export async function askAi({ baseUrl, apiKey, model }, system, messages) {
  const res = await fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
    headers: {
      'Content-Type': 'application/json', 'anthropic-version': '2023-06-01',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey } : {}),
    },
    body: JSON.stringify({ model, system, messages, max_tokens: 4096, stream: false }),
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
