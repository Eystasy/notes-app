import { useCallback, useEffect, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { App as NativeApp } from '@capacitor/app'
import { api, boot, clearAuthStorage, configureServerOrigin, isNative, login, wipeLocal, type Boot, type User } from './lib/api'
import { closeSocket } from './lib/sync'
import { clearImageCache } from './lib/images'
import { errorText } from './errors'
import { Workspace } from './Workspace'

export function App() {
  const [state, setState] = useState<Boot | null>(null)
  const busy = useRef(false)

  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      const next = await boot()
      if (next.state === 'login') closeSocket()
      setState(next)
    } finally { busy.current = false }
  }, [])

  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 5 * 60_000)
    const onShow = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('online', refresh)
    // 原生端回到前台时重新确认账号状态
    let appHandle: { remove: () => Promise<void> } | null = null
    let dead = false
    if (Capacitor.isNativePlatform()) {
      NativeApp.addListener('appStateChange', ({ isActive }) => { if (isActive) refresh() })
        .then((handle) => {
          if (dead) void handle.remove()
          else appHandle = handle
        })
        .catch(() => { /* 插件不可用时靠 visibilitychange 兜底 */ })
    }
    return () => {
      dead = true
      if (appHandle) void appHandle.remove()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onShow)
      window.removeEventListener('online', refresh)
    }
  }, [refresh])

  async function logout(user: User) {
    if (!confirm('退出后会删除本机缓存，未同步的修改会丢失。确定退出？')) return
    // 离线/服务器故障时也要能退出本机：服务端会话可事后在设备列表撤销
    try { await api('/api/auth/logout', 'POST') } catch { /* 继续清本机 */ }
    clearImageCache()
    await wipeLocal(user.id)
    await clearAuthStorage()
    closeSocket()
    setState({ state: 'login' })
  }

  if (!state) return <p className="auth-card">正在载入…</p>
  if (state.state === 'login') return <Login onDone={refresh} />
  const { user } = state
  if (user.mustChange) {
    return <div className="auth-page"><div className="auth-card"><AuthHead title="设置新密码" sub="首次登录需要修改临时密码" /><ChangePassword onDone={refresh} /></div></div>
  }
  return <Workspace key={user.id} user={user} offline={state.offline} checkSession={refresh} logout={() => logout(user)} />
}

function AuthHead({ title, sub }: { title: string; sub: string }) {
  return (
    <header className="auth-head">
      <img src="/icon-192.png" alt="" width={40} height={40} />
      <h1>{title}</h1>
      <p>{sub}</p>
    </header>
  )
}

function Login({ onDone }: { onDone: () => Promise<void> }) {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [serverAddress, setServerAddress] = useState(() => {
    try { return localStorage.getItem('notes-server-origin') || 'https://ns.okkk.top' } catch { return 'https://ns.okkk.top' }
  })
  return (
    <div className="auth-page"><form className="auth-card" onSubmit={async (e) => {
      e.preventDefault()
      const data = new FormData(e.currentTarget)
      setPending(true); setError('')
      try {
        configureServerOrigin(serverAddress)
        await login(String(data.get('username')).trim(), String(data.get('password')))
        await onDone()
      } catch (err) { setError(errorText(err)) }
      setPending(false)
    }}>
      <AuthHead title="极简notes" sub="登录你的账号" />
      {isNative && <label>服务器域名<input value={serverAddress} onChange={(e) => setServerAddress(e.target.value)}
        autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://ns.okkk.top" enterKeyHint="next" required /></label>}
      <label>用户名<input name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="输入用户名" enterKeyHint="next" required /></label>
      <label>密码<input name="password" type="password" autoComplete="current-password" placeholder="输入密码" enterKeyHint="go" required /></label>
      {error && <p className="danger" role="alert">{error}</p>}
      <button className="primary" disabled={pending}>登录</button>
      <p className="auth-note">账号由管理员添加，忘记密码请联系管理员重置</p>
    </form></div>
  )
}

export function ChangePassword({ onDone }: { onDone: () => void }) {
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  return (
    <form onSubmit={async (e) => {
      e.preventDefault()
      const form = e.currentTarget
      const data = new FormData(form)
      if (data.get('next') !== data.get('again')) return setMessage('两次输入的新密码不一致')
      setPending(true)
      try {
        await api('/api/auth/password', 'POST', { oldPassword: data.get('old'), newPassword: data.get('next') })
        form.reset(); setMessage('密码已修改'); onDone()
      } catch (err) { setMessage(errorText(err)) }
      setPending(false)
    }}>
      <label>当前密码（首次登录填临时密码）<input name="old" type="password" autoComplete="current-password" required /></label>
      <label>新密码（至少 10 位）<input name="next" type="password" autoComplete="new-password" minLength={10} required /></label>
      <label>再输一次新密码<input name="again" type="password" autoComplete="new-password" required /></label>
      {message && <p role="status">{message}</p>}
      <button className="primary" disabled={pending}>修改密码</button>
    </form>
  )
}
