import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './theme.css'
import './ios.css'
import { Capacitor } from '@capacitor/core'

if (Capacitor.getPlatform() === 'ios') document.documentElement.classList.add('ios')

class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return <div className="auth-card"><p>页面出错了。</p><button onClick={() => location.reload()}>重新载入</button></div>
  }
}
createRoot(document.getElementById('root')!).render(<Guard><App /></Guard>)

// 只在网页版（http/https）注册 Service Worker 做 PWA 离线外壳；
// 桌面 app:// 与 iOS capacitor:// 不注册。
// 更新：注册后主动查新版（回到前台/每小时），新 SW 接管后刷新一次拿新版，
// 避免已安装的 PWA 长时间卡在旧版本。首次安装不刷新。
if (
  import.meta.env.PROD
  && (location.protocol === 'http:' || location.protocol === 'https:')
  && 'serviceWorker' in navigator
) {
  const hadController = !!navigator.serviceWorker.controller
  let refreshing = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshing) return
    refreshing = true
    location.reload()
  })
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((registration) => {
      const check = () => { registration.update().catch(() => {}) }
      check()
      // 首次访问时资源在 SW 接管前已下载，这里补进缓存
      navigator.serviceWorker.ready.then(async () => {
        const urls = performance.getEntriesByType('resource').map((e) => e.name)
          .filter((u) => u.startsWith(`${location.origin}/assets/`))
        await (await caches.open('notes-shell-v2')).addAll(urls)
      }).catch(() => {})
      setInterval(check, 60 * 60_000)
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) check()
      })
    }).catch(() => { /* 注册失败不影响使用 */ })
  })
}
