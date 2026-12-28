import { useEffect, useState } from 'react'
import { api } from './lib/api'
import { errorText } from './errors'

export function AiSettings() {
  const [form, setForm] = useState({ baseUrl: '', model: '', apiKey: '' })
  const [hasKey, setHasKey] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    api<{ baseUrl: string; model: string; hasKey: boolean }>('/api/ai/config')
      .then((c) => { setForm({ baseUrl: c.baseUrl, model: c.model, apiKey: '' }); setHasKey(c.hasKey) })
      .catch((e) => setNotice(errorText(e)))
  }, [])
  const field = (key: keyof typeof form, label: string, placeholder: string, type = 'text') => (
    <label>{label}<input type={type} value={form[key]} placeholder={placeholder} autoComplete="off"
      required={key !== 'apiKey'} onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></label>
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
        {field('baseUrl', '接口地址', 'http://127.0.0.1:8082')}
        {field('model', '模型名称', 'nvidia_nim/nvidia/nemotron-3-ultra-550b-a55b')}
        {field('apiKey', 'API Key', hasKey ? '已保存，留空则不修改' : '接口没开鉴权可留空', 'password')}
        <button className="primary">保存</button>
        {notice && <p role="status">{notice}</p>}
      </form>
    </section>
  )
}
