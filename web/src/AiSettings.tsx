import { useEffect, useState } from 'react'
import { api } from './lib/api'
import { errorText } from './errors'

export function AiSettings() {
  const [form, setForm] = useState({ baseUrl: '', model: '', apiKey: '', protocol: 'auto' })
  const [hasKey, setHasKey] = useState(false)
  const [notice, setNotice] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  async function probe(kind: 'models' | 'test') {
    setBusy(true); setNotice(kind === 'test' ? '正在测试…' : '正在拉取模型…')
    try {
      const r = await api<{ models?: string[]; text?: string; ms: number }>(`/api/ai/${kind}`, 'POST', form)
      if (r.models) {
        setModels(r.models)
        setNotice(r.models.length ? `拉取到 ${r.models.length} 个模型，请选择后保存` : '接口没有返回模型，请手动填写')
      } else setNotice(r.text ? `连接正常（${(r.ms / 1000).toFixed(1)} 秒）：${r.text}` : '接口已响应，但没有返回文字，请换个模型试试')
    } catch (e) { setNotice(errorText(e)) }
    setBusy(false)
  }
  useEffect(() => {
    api<{ baseUrl: string; model: string; hasKey: boolean; protocol?: string }>('/api/ai/config')
      .then((c) => { setForm({ baseUrl: c.baseUrl, model: c.model, apiKey: '', protocol: c.protocol ?? 'auto' }); setHasKey(c.hasKey) })
      .catch((e) => setNotice(errorText(e)))
  }, [])
  const field = (key: keyof typeof form, label: string, placeholder: string, type = 'text') => (
    <label>{label}<input type={type} value={form[key]} placeholder={placeholder} autoComplete="off"
      required={key !== 'apiKey'} onChange={(e) => { if (key !== 'model') setModels([]); setForm({ ...form, [key]: e.target.value }) }} /></label>
  )
  return (
    <section className="doc">
      <h2>AI 助手</h2>
      <p className="muted-note">请求由笔记服务器转发，所有账号共用这项配置。页面内容会发送给你填写的接口。</p>
      <form className="ai-settings" onSubmit={async (e) => {
        e.preventDefault()
        try {
          await api('/api/ai/config', 'POST', form)
          setHasKey(hasKey || !!form.apiKey); setForm({ ...form, apiKey: '' }); setNotice('已保存')
        } catch (err) { setNotice(errorText(err)) }
      }}>
        {field('baseUrl', '接口地址', 'https://api.deepseek.com')}
        <label>接口类型<select value={form.protocol} onChange={(e) => { setModels([]); setForm({ ...form, protocol: e.target.value }) }}>
          <option value="auto">自动识别（推荐）</option>
          <option value="openai">OpenAI 兼容（DeepSeek、通义、Kimi、智谱、OpenRouter、Ollama 等）</option>
          <option value="anthropic">Anthropic Claude</option>
          <option value="gemini">Google Gemini</option>
          <option value="responses">OpenAI Responses</option>
        </select></label>
        {field('apiKey', 'API Key', hasKey ? '已保存，留空则不修改' : '接口没开鉴权可留空', 'password')}
        {models.length > 0 ? (
          <label>模型名称<select required value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })}>
            <option value="" disabled>请选择模型</option>
            {[...new Set([form.model, ...models].filter(Boolean))].map((m) => <option key={m}>{m}</option>)}
          </select></label>
        ) : field('model', '模型名称', 'nvidia_nim/nvidia/nemotron-3-ultra-550b-a55b')}
        <div className="ai-actions">
          <button className="primary" disabled={busy}>保存</button>
          <button type="button" disabled={busy || !form.baseUrl} onClick={() => probe('models')}>拉取模型</button>
          <button type="button" disabled={busy || !form.baseUrl || !form.model} onClick={() => probe('test')}>测试连接</button>
        </div>
        {notice && <p role="status">{notice}</p>}
      </form>
    </section>
  )
}
