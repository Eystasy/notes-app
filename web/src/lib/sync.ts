import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { api, SERVER } from './api'
import { docToMarkdown, extractText } from './docText'
import { canonical, createGate, sha256Hex } from './syncGate'

// 所有页面共用一条 WebSocket
let socket: HocuspocusProviderWebsocket | null = null

// 当前已打开（编辑器/目录）的文档键，预下载跳过它们，避免同一页开第二条连接、
// 第二个 IndexedDB 实例。预下载自己的 quiet 连接不登记。
const openKeys = new Set<string>()
const downloading = new Map<string, () => void>() // 预下载中的页面 -> 中止

export interface OpenDocOptions {
  /** 预下载等批量开关连接时用：关闭/鉴权失败不触发 checkSession */
  quiet?: boolean
}

export function openDoc(
  userId: string,
  key: string,
  checkSession: () => void,
  options?: OpenDocOptions,
) {
  // 编辑器要打开的页面若在预下载，须在 attach 前中止
  if (!options?.quiet) downloading.get(`${userId}:${key}`)?.()
  const doc = new Y.Doc()
  const local = new IndexeddbPersistence(`notes:${userId}:${key}`, doc)
  let closed = false
  // 主动 close() 或 quiet 时，关闭/鉴权失败都不再触发 checkSession
  const notify = () => {
    if (!closed && !options?.quiet) checkSession()
  }
  const connect = () => {
    socket ??= new HocuspocusProviderWebsocket({ url: SERVER.replace(/^http/, 'ws') + '/collab' })
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: `u/${userId}/${key}`, // key 为 'workspace' 或 `page/${pageId}`
      document: doc,
      token: async () => (await api<{ ticket: string }>('/api/auth/ticket', 'POST')).ticket,
      // 只有明确的鉴权失败才重新确认账号状态。普通 WebSocket 断线（弱网、切换网络、
      // 大文档传输中断）由 Hocuspocus 自动重连；不能把普通断线误判成退出登录。
      onAuthenticationFailed: notify,
      // 后台合并发送：800ms 内的编辑合成一条消息。固定窗口（连续打字也会按时发出），
      // 关闭页面时先发完缓冲；断线丢弃的缓冲由重连时的状态向量交换补齐。
      flushDelay: 800,
    })
    provider.attach()
    return provider
  }
  // 先和云端比对指纹，一致就不连接；本机改动后才启用同步
  const remote = createGate({
    doc,
    localOrigin: local,
    localReady: local.whenSynced,
    isEmpty: () => doc.store.clients.size === 0,
    localDigest: () => sha256Hex(canonical(Y.snapshot(doc))),
    remoteDigest: async () => (await api<{ digest: string | null }>(`/api/docs/digest?key=${encodeURIComponent(key)}`)).digest,
    connect,
  })
  // 没连接时收不到其他设备的推送：回到前台、网络恢复时再比对一次
  const recheck = () => { if (!document.hidden) void remote.check() }
  document.addEventListener('visibilitychange', recheck)
  window.addEventListener('online', recheck)
  window.addEventListener('notes-recheck', recheck)
  const registryKey = `${userId}:${key}`
  if (!options?.quiet) openKeys.add(registryKey)
  const close = () => {
    if (closed) return
    closed = true
    if (!options?.quiet) openKeys.delete(registryKey)
    document.removeEventListener('visibilitychange', recheck)
    window.removeEventListener('online', recheck)
    window.removeEventListener('notes-recheck', recheck)
    remote.destroy()
    local.destroy()
    doc.destroy()
  }
  return { doc, local, remote, close }
}

export function closeSocket() {
  socket?.destroy()
  socket = null
}

const PREFETCH_TIMEOUT_MS = 20_000
const PREFETCH_CONCURRENCY = 2

function prefetchKey(userId: string) {
  return `notes:prefetched:${userId}`
}

function readPrefetchMarks(userId: string): Record<string, number> {
  try {
    const raw = localStorage.getItem(prefetchKey(userId))
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writePrefetchMarks(userId: string, marks: Record<string, number>) {
  try {
    localStorage.setItem(prefetchKey(userId), JSON.stringify(marks))
  } catch { /* 存储不可用时下次重新比对 */ }
}

/** 打开一页并等远程同步完成，超时或鉴权失败抛错 */
function downloadPage(userId: string, pageId: string, checkSession: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const opened = openDoc(userId, `page/${pageId}`, checkSession, { quiet: true })
    const registryKey = `${userId}:page/${pageId}`
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      downloading.delete(registryKey)
      opened.close()
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => finish(new Error('prefetch_timeout')), PREFETCH_TIMEOUT_MS)
    downloading.set(registryKey, () => finish(new Error('preempted')))
    const check = () => {
      if (opened.remote.isSynced && opened.local.synced) finish()
    }
    opened.remote.on('synced', check)
    opened.local.on('synced', check)
    opened.remote.on('authenticationFailed', () => finish(new Error('prefetch_auth_failed')))
    check()
  })
}

/**
 * 离线预下载：和 GET /api/docs 的 updatedAt 比对，只下载有更新的页面到 IndexedDB。
 * 并发 2，单页超时 20 秒；失败只计数不抛错。
 * done 为已处理页数（含已是最新跳过的），failed 为其中下载失败的页数。
 */
export async function prefetchPages(
  userId: string,
  pageIds: string[],
  checkSession: () => void,
  onProgress: (done: number, total: number) => void,
  isCancelled: () => boolean = () => false,
): Promise<{ done: number; total: number; failed: number }> {
  const ids = [...new Set(pageIds)]
  const total = ids.length
  let done = 0
  let failed = 0
  const report = () => {
    try { onProgress(done, total) } catch { /* 回调出错不影响下载 */ }
  }
  if (total === 0) return { done, total, failed }

  let serverUpdated: Map<string, number>
  try {
    const docs = await api<Array<{ name: string; updatedAt: number }>>('/api/docs')
    serverUpdated = new Map(docs.map((doc) => [doc.name, doc.updatedAt]))
  } catch {
    // 拿不到目录就无法比对，整批算失败，下次再试
    done = total
    failed = total
    report()
    return { done, total, failed }
  }

  const marks = readPrefetchMarks(userId)
  // 本机 IndexedDB 可能被浏览器清理而 localStorage 标记还在：
  // 跳过前核对本地库确实存在，否则会误报“已预下载”而实际离线打不开。
  let localDbs: Set<string> | null = null
  try {
    if (typeof indexedDB.databases === 'function') {
      localDbs = new Set((await indexedDB.databases()).map((db) => db.name ?? ''))
    }
  } catch { localDbs = null }
  const queue = [...ids]
  async function worker() {
    for (;;) {
      if (isCancelled()) return
      const pageId = queue.shift()
      if (pageId === undefined) return
      const updatedAt = serverUpdated.get(`u/${userId}/page/${pageId}`)
      const marked = marks[pageId]
      const hasLocal = localDbs === null || localDbs.has(`notes:${userId}:page/${pageId}`)
      if (openKeys.has(`${userId}:page/${pageId}`)) {
        // 正在编辑器里打开，本来就在同步，不重复连接（也不写标记，下次再比对）
        done += 1
        report()
        continue
      }
      if (updatedAt === undefined || (hasLocal && typeof marked === 'number' && marked >= updatedAt)) {
        // 服务端还没有正文，或本机已是最新
        done += 1
        report()
        continue
      }
      try {
        await downloadPage(userId, pageId, checkSession)
        marks[pageId] = updatedAt
        writePrefetchMarks(userId, marks)
      } catch (error) {
        if ((error as Error).message !== 'preempted') failed += 1
      }
      done += 1
      report()
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(PREFETCH_CONCURRENCY, total) }, () => worker()),
  )
  return { done, total, failed }
}

/**
 * 只读本机 IndexedDB 里的页面正文（不开远程连接）。
 * 没有本地副本返回 null；有副本但正文为空返回空字符串（两者要区分：
 * 搜索索引可以缓存空页，但不能把“还没下载”缓存成“搜不到”）。
 * markdown 不带标题（标题在目录里，调用方自行拼）。
 */
export async function readLocalPage(
  userId: string,
  pageId: string,
): Promise<{ text: string; markdown: string } | null> {
  const name = `notes:${userId}:page/${pageId}`
  try {
    if (typeof indexedDB.databases === 'function') {
      const databases = await indexedDB.databases()
      if (!databases.some((db) => db.name === name)) return null
    }
  } catch { /* 查不到就直接打开试试 */ }
  const doc = new Y.Doc()
  const local = new IndexeddbPersistence(name, doc)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      local.whenSynced,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('local_timeout')), 15_000) }),
    ])
    return { text: extractText(doc), markdown: docToMarkdown(doc, '') }
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
    local.destroy()
    doc.destroy()
  }
}

/** 把一页正文复制到新页面 ID；要求联网，确认写到服务端后才返回 */
export async function duplicatePageDoc(userId: string, fromId: string, toId: string, checkSession: () => void) {
  // 没在编辑器里打开的页面先拉到最新；已打开的本来就在同步
  if (!openKeys.has(`${userId}:page/${fromId}`)) await downloadPage(userId, fromId, checkSession)
  const source = new Y.Doc()
  const local = new IndexeddbPersistence(`notes:${userId}:page/${fromId}`, source)
  await local.whenSynced
  const update = Y.encodeStateAsUpdate(source)
  local.destroy()
  source.destroy()
  const target = openDoc(userId, `page/${toId}`, checkSession, { quiet: true })
  try {
    await target.local.whenSynced
    Y.applyUpdate(target.doc, update)
    const deadline = Date.now() + PREFETCH_TIMEOUT_MS
    while (!target.remote.isSynced || target.remote.hasUnsyncedChanges) {
      if (Date.now() > deadline) throw new Error('copy_timeout')
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  } finally {
    target.close()
  }
}
