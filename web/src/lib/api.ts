import { Preferences } from '@capacitor/preferences'

declare global {
  interface Window {
    /** 桌面端 preload 通过 Electron safeStorage 提供的令牌存储，可能不存在 */
    notesSecure?: {
      get(): Promise<string | null>
      set(value: string): Promise<boolean>
      remove(): Promise<void>
    }
  }
}

const protocol = typeof location !== 'undefined' ? location.protocol : ''
export const isNative = ['app:', 'capacitor:'].includes(protocol)
const DEFAULT_SERVER = 'https://ns.okkk.top'
function savedServer(): string {
  if (!isNative) return typeof location !== 'undefined' ? location.origin : ''
  try { return localStorage.getItem('notes-server-origin') || DEFAULT_SERVER } catch { return DEFAULT_SERVER }
}
export let SERVER = savedServer()

/** 桌面/iOS 首次登录前可配置服务端域名；更新当前模块绑定并持久化。 */
export function configureServerOrigin(value: string): string {
  const raw = value.trim()
  const url = new URL(raw.includes('://') ? raw : `https://${raw}`)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('服务器地址无效，请输入域名或 http(s) 地址')
  }
  const origin = url.origin.replace(/\/$/, '')
  if (isNative) { try { localStorage.setItem('notes-server-origin', origin) } catch { /* 当前会话仍使用该地址 */ } }
  SERVER = isNative ? origin : (typeof location !== 'undefined' ? location.origin : origin)
  return SERVER
}

/** 带超时的 fetch：网络挂死时不无限等待（Safari 15 无 AbortSignal.timeout，手动实现） */
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

// 令牌优先存桌面端安全存储（window.notesSecure），失败或不存在时回退 Preferences。
// profile（离线登录缓存）始终用 Preferences。
async function getToken(): Promise<string | null> {
  const secure = typeof window !== 'undefined' ? window.notesSecure : undefined
  if (secure) {
    try {
      const value = await secure.get()
      if (value) return value
    } catch { /* 回退 Preferences */ }
  }
  try { return (await Preferences.get({ key: 'token' })).value } catch { return null }
}

async function setToken(value: string) {
  const secure = typeof window !== 'undefined' ? window.notesSecure : undefined
  if (secure) {
    try {
      if (await secure.set(value)) {
        await Preferences.remove({ key: 'token' }).catch(() => {})
        return
      }
    } catch { /* 回退 Preferences */ }
  }
  await Preferences.set({ key: 'token', value })
}

async function removeToken() {
  const secure = typeof window !== 'undefined' ? window.notesSecure : undefined
  if (secure) await secure.remove().catch(() => {})
  await Preferences.remove({ key: 'token' }).catch(() => {})
}

/** 清除本机登录状态：令牌（安全存储 + Preferences）与 profile 缓存 */
export async function clearAuthStorage() {
  await removeToken()
  await Preferences.remove({ key: 'profile' }).catch(() => {})
}

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {}
  if (isNative) {
    const token = await getToken()
    if (token) headers.Authorization = `Bearer ${token}`
  }
  return headers
}

async function throwIfError(res: Response) {
  if (res.ok) return
  const data = await res.json().catch(() => ({}))
  throw new ApiError(res.status, data.error ?? 'server_error')
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const headers = await authHeaders()
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetchWithTimeout(SERVER + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }, 30_000)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'server_error')
  return data as T
}

/** AI 对话（流式）。onText 收到的是累计全文；旧版服务端返回 JSON 时也兼容 */
export async function aiChat(system: string, messages: { role: string; content: string }[], onText: (full: string) => void, signal: AbortSignal): Promise<void> {
  const headers = await authHeaders()
  headers['Content-Type'] = 'application/json'
  const controller = new AbortController()
  const stop = () => controller.abort()
  signal.addEventListener('abort', stop)
  let timer = setTimeout(stop, 130_000)
  try {
    const res = await fetch(SERVER + '/api/ai/chat', { method: 'POST', headers, body: JSON.stringify({ system, messages, stream: true }), signal: controller.signal })
    if (!res.ok || !res.headers.get('content-type')?.includes('event-stream') || !res.body) {
      await throwIfError(res)
      onText(((await res.json()) as { text: string }).text)
      return
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = '', full = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      clearTimeout(timer)
      timer = setTimeout(stop, 130_000)
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = JSON.parse(line.slice(5)) as { t?: string; done?: boolean; error?: string }
        if (data.error) throw new ApiError(502, data.error)
        if (data.done) return
        if (data.t) onText(full += data.t)
      }
    }
    throw new ApiError(502, 'ai_failed') // 没收到结束标记：连接中途断了
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

/** 带鉴权取二进制（如图片），失败抛 ApiError */
export async function apiBlob(path: string): Promise<Blob> {
  const res = await fetchWithTimeout(SERVER + path, { headers: await authHeaders() }, 60_000)
  await throwIfError(res)
  return res.blob()
}

export interface UploadedImage {
  id: string
  mime: string
  size: number
  usedBytes: number
  quotaBytes: number
}

/** 上传图片原始字节，Content-Type 取 blob.type */
export async function uploadImage(blob: Blob): Promise<UploadedImage> {
  const headers = await authHeaders()
  headers['Content-Type'] = blob.type || 'application/octet-stream'
  const res = await fetchWithTimeout(SERVER + '/api/images', { method: 'POST', headers, body: blob }, 120_000)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'server_error')
  return data as UploadedImage
}

export interface ImageUsage {
  count: number
  usedBytes: number
  quotaBytes: number
  maxBytes: number
}

export function getImageUsage(): Promise<ImageUsage> {
  return api<ImageUsage>('/api/images')
}

export function cleanupImages(): Promise<{ deleted: number; freedBytes: number }> {
  return api('/api/images/cleanup', 'POST')
}

/** 删除服务端保存的页面正文文档（软删除目录后清理用） */
export function deletePageDoc(pageId: string): Promise<{ deleted: boolean }> {
  return api(`/api/docs/page/${encodeURIComponent(pageId)}`, 'DELETE')
}

export interface SessionRow {
  id: string
  device: string
  lastSeenAt: number
  current: boolean
}

export async function listSessions(): Promise<SessionRow[]> {
  const rows = await api<Array<Omit<SessionRow, 'current'> & { current: boolean | number }>>('/api/sessions')
  return rows.map((row) => ({ ...row, current: !!row.current }))
}

export function revokeSession(id: string): Promise<unknown> {
  return api(`/api/sessions/${encodeURIComponent(id)}`, 'DELETE')
}

export interface User {
  id: string
  username: string
  role: 'admin' | 'user'
  mustChange: boolean
}

export async function login(username: string, password: string) {
  const data = await api<{ user: User; token?: string }>('/api/auth/login', 'POST', {
    username,
    password,
    device: isNative ? (protocol === 'app:' ? 'Windows' : 'iPhone') : '网页',
  })
  if (data.token) await setToken(data.token)
  return data.user
}

const OFFLINE_DAYS = 14

export async function wipeLocal(userId: string) {
  try { localStorage.removeItem(`notes:prefetched:${userId}`) } catch { /* 忽略 */ }
  // databases() 在个别旧浏览器不存在；失败不能卡住退出登录流程
  try {
    if (typeof indexedDB.databases !== 'function') return
    for (const { name } of await indexedDB.databases()) {
      if (name?.startsWith(`notes:${userId}:`)) indexedDB.deleteDatabase(name)
    }
  } catch { /* 忽略，令牌清除仍会继续 */ }
}

export type Boot = { state: 'login' } | { state: 'ready'; user: User; offline: boolean }

/** 应用启动、回到前台、同步鉴权失败时调用 */
export async function boot(): Promise<Boot> {
  // profile 缓存损坏/不可读时按无缓存处理，不能让启动卡在“正在载入”
  let profile: { user: User; verifiedAt: number } | null = null
  try {
    const saved = (await Preferences.get({ key: 'profile' })).value
    const parsed = saved ? JSON.parse(saved) : null
    if (parsed && parsed.user && typeof parsed.user.id === 'string'
      && typeof parsed.verifiedAt === 'number') profile = parsed
  } catch { profile = null }
  try {
    const user = await api<User>('/api/auth/me')
    await Preferences.set({ key: 'profile', value: JSON.stringify({ user, verifiedAt: Date.now() }) }).catch(() => {})
    return { state: 'ready', user, offline: false }
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      if (error.code === 'account_disabled' && profile) await wipeLocal(profile.user.id)
      await clearAuthStorage()
      return { state: 'login' }
    }
    // 断网或服务器故障：近期验证过的账号可以离线使用
    if (profile && Date.now() - profile.verifiedAt < OFFLINE_DAYS * 86400_000) {
      return { state: 'ready', user: profile.user, offline: true }
    }
    return { state: 'login' }
  }
}

export async function exportDb(): Promise<Blob> {
  const res = await fetchWithTimeout(SERVER + '/api/admin/db', { headers: await authHeaders() }, 600_000)
  if (!res.ok) throw new ApiError(res.status, 'export_failed')
  return res.blob()
}

/** 分块上传，单个请求不超过反向代理的 12MB 上限 */
export async function importDb(file: File) {
  const size = 8 * 1024 * 1024
  for (let offset = 0; offset < file.size; offset += size) {
    const done = offset + size >= file.size ? 1 : 0
    const res = await fetchWithTimeout(`${SERVER}/api/admin/db?offset=${offset}&done=${done}`, {
      method: 'POST', body: file.slice(offset, offset + size),
      headers: { ...await authHeaders(), 'Content-Type': 'application/octet-stream' },
    }, 600_000)
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? 'import_failed')
  }
}
