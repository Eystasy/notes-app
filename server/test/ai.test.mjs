import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

process.env.DB_PATH = `${mkdtempSync(`${tmpdir()}/ai-`)}/db.sqlite`
const { askAi, listModels } = await import('../src/ai.js')

const sse = (...events) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')
const replies = {
  '/o/v1/chat/completions': sse({ choices: [{ delta: { content: '你' } }] }, { choices: [{ delta: { content: '好' } }] }) + 'data: [DONE]\n\n',
  '/a/v1/messages': sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: '你好' } }),
  '/g/v1beta/models/m:streamGenerateContent': sse({ candidates: [{ content: { parts: [{ text: '你好' }] } }] }),
  '/r/v1/responses': sse({ type: 'response.output_text.delta', delta: '你好' }, { type: 'response.completed', response: {} }),
}

test('各协议流式解析、自动识别和模型列表', async (t) => {
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0]
    if (path === '/g/v1beta/models') return res.end(JSON.stringify({ models: [{ name: 'models/m' }] }))
    if (!replies[path]) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const bytes = Buffer.from(replies[path])
    for (let i = 0; i < bytes.length; i += 7) res.write(bytes.subarray(i, i + 7)) // 故意拆包
    res.end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  const ask = (p, protocol) => askAi({ baseUrl: base + p, apiKey: 'k', model: 'm', protocol }, 's', [{ role: 'user', content: 'hi' }])
  for (const [p, protocol] of [['/o', 'auto'], ['/a', 'auto'], ['/g', 'auto'], ['/r', 'responses']]) assert.equal(await ask(p, protocol), '你好', p)
  assert.deepEqual(await listModels({ baseUrl: `${base}/g`, apiKey: '', protocol: 'auto' }), ['m'])
})
