import { useEffect, useState } from 'react'
import { api } from './lib/api'
import { errorText } from './errors'

interface Row {
  id: string; username: string; role: 'admin' | 'user'; disabled: number
  mustChange: number; lastLoginAt: number | null; devices: number
}

export function Admin({ me }: { me: string }) {
  const [users, setUsers] = useState<Row[]>([])
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [secret, setSecret] = useState<{ name: string; password: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const [doomed, setDoomed] = useState<Row | null>(null)
  const [typed, setTyped] = useState('')
  const [editing, setEditing] = useState<Row | null>(null)
  const [newPassword, setNewPassword] = useState('')

  const load = () => api<Row[]>('/api/admin/users').then(setUsers).catch((e) => setNotice(errorText(e)))
  useEffect(() => { load() }, [])

  async function run(job: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try { await job() } catch (e) { setNotice(errorText(e)) }
    await load()
    setBusy(false)
  }

  function act(u: Row, action: string) {
    const path = `/api/admin/users/${u.id}`
    if (action === 'role') {
      const role = u.role === 'admin' ? 'user' : 'admin'
      if (confirm(`把 ${u.username} 设为${role === 'admin' ? '管理员' : '普通用户'}？`)) run(() => api(path, 'PATCH', { role }))
    } else if (action === 'reset') {
      if (confirm(`重置 ${u.username} 的密码？对方所有设备会退出。`)) run(async () => {
        const { password } = await api<{ password: string }>(`${path}/reset-password`, 'POST')
        setSecret({ name: u.username, password })
      })
    } else if (action === 'password') {
      setEditing(u); setNewPassword('')
    } else if (action === 'revoke') {
      if (confirm(`退出 ${u.username} 的全部设备？`)) run(() => api(`${path}/revoke-sessions`, 'POST'))
    } else if (action === 'toggle') {
      if (u.disabled || confirm(`停用 ${u.username}？对方联网后本机缓存会被删除。`)) {
        run(() => api(path, 'PATCH', { disabled: !u.disabled }))
      }
    } else if (action === 'delete') {
      setDoomed(u); setTyped('')
    }
  }

  const keyword = query.trim().toLowerCase()
  const visible = keyword
    ? users.filter((u) => u.username.toLowerCase().includes(keyword))
    : users

  return (
    <section className="doc wide">
      <h2>用户管理</h2>
      <form className="add" onSubmit={(e) => {
        e.preventDefault()
        const form = e.currentTarget
        const data = new FormData(form)
        const username = String(data.get('username')).trim()
        run(async () => {
          const { password } = await api<{ password: string }>('/api/admin/users', 'POST', { username, role: data.get('role') })
          setSecret({ name: username, password }); form.reset()
        })
      }}>
        <input name="username" aria-label="新用户名" placeholder="新用户名" autoCapitalize="none" required />
        <select name="role" aria-label="角色"><option value="user">普通用户</option><option value="admin">管理员</option></select>
        <button className="primary" disabled={busy}>添加用户</button>
      </form>
      {secret && (
        <div className="secret">
          <p>{secret.name} 的临时密码（关闭后无法再查看）：<code>{secret.password}</code></p>
          <button onClick={() => {
            navigator.clipboard?.writeText(secret.password)
              .then(() => setNotice('临时密码已复制'))
              .catch(() => setNotice('复制失败，请手动选中密码复制'))
          }}>复制</button>
          <button onClick={() => setSecret(null)}>关闭</button>
        </div>
      )}
      {editing && (
        <form className="secret" onSubmit={(e) => {
          e.preventDefault()
          const { id, username } = editing
          run(async () => {
            await api(`/api/admin/users/${id}/set-password`, 'POST', { password: newPassword })
            setEditing(null)
            alert(`${username} 的密码已修改，对方需要用新密码重新登录。`)
          })
        }}>
          <p>给 {editing.username} 设置新密码（至少 10 位）</p>
          <input type="password" aria-label="新密码" autoComplete="new-password" minLength={10} maxLength={128} required
            value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          <button className="primary" disabled={busy}>保存密码</button>
          <button type="button" onClick={() => setEditing(null)}>取消</button>
        </form>
      )}
      {doomed && (
        <div className="secret">
          <p>删除账号和其全部页面，无法恢复。请输入 {doomed.username} 确认。</p>
          <input aria-label="输入用户名确认" autoCapitalize="none" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <button className="danger" disabled={typed !== doomed.username} onClick={() => {
            const id = doomed.id
            setDoomed(null)
            run(() => api(`/api/admin/users/${id}`, 'DELETE'))
          }}>删除</button>
          <button onClick={() => setDoomed(null)}>取消</button>
        </div>
      )}
      {notice && <p className="danger" role="alert">{notice}</p>}
      <div className="admin-search">
        <input type="search" aria-label="搜索用户" placeholder="按用户名搜索"
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <span role="status">{keyword ? `找到 ${visible.length} 个用户` : `共 ${users.length} 个用户`}</span>
      </div>
      {keyword && visible.length === 0 && <p className="muted-note">没有用户名包含“{query.trim()}”的用户。</p>}
      <ul className="users">
        {visible.map((u) => (
          <li key={u.id}>
            <div>
              <strong>{u.username}{u.id === me && '（我）'}</strong>
              <p>{u.role === 'admin' ? '管理员' : '用户'}，{u.disabled ? '已停用' : u.mustChange ? '待改密' : '正常'}，
                {u.devices} 台设备，最后登录 {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('zh-CN') : '从未'}</p>
            </div>
            {u.id !== me && (
              <select aria-label={`操作 ${u.username}`} value="" disabled={busy} onChange={(e) => act(u, e.target.value)}>
                <option value="" disabled>操作</option>
                <option value="role">{u.role === 'admin' ? '设为普通用户' : '设为管理员'}</option>
                <option value="password">修改密码</option>
                <option value="reset">重置为临时密码</option>
                <option value="revoke">退出全部设备</option>
                <option value="toggle">{u.disabled ? '启用' : '停用'}</option>
                <option value="delete">删除</option>
              </select>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
