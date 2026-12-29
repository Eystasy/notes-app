import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { PageMenu } from './PageMenu'
import { Shortcuts } from './lib/shortcuts'
import { Icon } from './Icon'
import { iconSvg } from './lib/icons'
import * as Y from 'yjs'
import { useEditor, useEditorState, EditorContent } from '@tiptap/react'
import type { EditorProps } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import Collaboration from '@tiptap/extension-collaboration'
import { TableKit } from '@tiptap/extension-table'
import { AlignedCell, AlignedHeader, alignCells, alignTable } from './lib/tableAlign'
import DragHandle from '@tiptap/extension-drag-handle'
import { Capacitor } from '@capacitor/core'
import { Keyboard } from '@capacitor/keyboard'
import { openDoc, prefetchPages, readLocalPage, duplicatePageDoc } from './lib/sync'
import {
  cleanupImages, deletePageDoc, getImageUsage, listSessions, revokeSession,
  type ImageUsage, type SessionRow, type User,
} from './lib/api'
import { jsonToMarkdown } from './lib/markdown'
import { clearImageCache, prepareAndUpload } from './lib/images'
import { SlashMenu } from './lib/slashMenu'
import { SelectionMenu } from './SelectionMenu'
import { EditorStats } from './EditorStats'
import { StatusDot } from './StatusDot'
import { CodeBlockWithBar } from './lib/codeBlock'
import {
  buildTree, cascadeDeleteTargets, purgePlan, readInfo, restoreTargets,
  type PageInfo,
} from './lib/pageTree'
import { saveText } from './lib/download'
import { ImageNode } from './lib/imageNode'
import { errorText } from './errors'
import { ChangePassword } from './App'
import { Admin } from './Admin'
import { AiPanel } from './AiPanel'
import { DbTools } from './DbTools'
import { AiSettings } from './AiSettings'
import { PageActions } from './PageActions'
import { isIOS } from './ios/platform'
import { IosHome } from './ios/IosHome'
import { IosToolbar } from './ios/IosToolbar'

// trackSync=false 时不订阅同步事件：页面组件不必随每次同步重渲染
function useDoc(userId: string, key: string, checkSession: () => void, trackSync = true) {
  const [opened, setOpened] = useState<(ReturnType<typeof openDoc> & { key: string }) | null>(null)
  const [synced, setSynced] = useState(false)
  useEffect(() => {
    const next = { ...openDoc(userId, key, checkSession), key }
    const update = () => setSynced(next.remote.isSynced && !next.remote.hasUnsyncedChanges)
    if (trackSync) {
      next.remote.on('synced', update)
      next.remote.on('unsyncedChanges', update)
      next.remote.on('status', update)
    }
    setOpened(next); setSynced(false)
    return next.close
  }, [userId, key, checkSession, trackSync])
  return { opened: opened?.key === key ? opened : null, synced }
}

type View =
  | { name: 'list' } | { name: 'page'; id: string }
  | { name: 'account' } | { name: 'trash' }
interface Props { user: User; offline: boolean; checkSession: () => void; logout: () => void }

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

const formatTime = (t: number) => new Date(t).toLocaleString('zh-CN')

function deleteLocalDb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
    // 被占用时删除会排队等连接关闭，先继续，不卡住彻底删除流程
    req.onblocked = () => resolve()
  })
}

const SIDE_DEFAULT = 240
const ROOT_LIMIT = 10
const clampSide = (w: number) => Math.min(480, Math.max(200, Math.round(w)))

interface PrefetchState { running: boolean; done: number; total: number; failed: number; error?: boolean }

export function Workspace({ user, offline: initialOffline, checkSession, logout }: Props) {
  const [networkOnline, setNetworkOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine)
  useEffect(() => {
    const online = () => setNetworkOnline(true)
    const offlineEvent = () => setNetworkOnline(false)
    window.addEventListener('online', online)
    window.addEventListener('offline', offlineEvent)
    return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offlineEvent) }
  }, [])
  const offline = initialOffline || !networkOnline
  // 记住正在看的页面：应用被系统回收或网页更新刷新后回到原处，而不是页面列表
  const viewKey = `notes:view:${user.id}`
  const [view, setView] = useState<View>(() => {
    try {
      const id = localStorage.getItem(viewKey)
      // restoring 还在，说明上次恢复后 15 秒内又退出了：这次不恢复，避免反复崩
      const failed = localStorage.getItem(`${viewKey}:restoring`)
      localStorage.removeItem(`${viewKey}:restoring`)
      if (id && !failed) {
        localStorage.setItem(`${viewKey}:restoring`, '1')
        return { name: 'page', id }
      }
    } catch { /* 存储不可用时从列表开始 */ }
    return { name: 'list' }
  })
  useEffect(() => {
    try {
      if (view.name === 'page') localStorage.setItem(viewKey, view.id)
      else localStorage.removeItem(viewKey)
    } catch { /* 只影响下次启动 */ }
  }, [view, viewKey])
  useEffect(() => {
    const timer = setTimeout(() => {
      try { localStorage.removeItem(`${viewKey}:restoring`) } catch { /* 忽略 */ }
    }, 15_000)
    return () => clearTimeout(timer)
  }, [viewKey])
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('notes-theme')
      if (saved === 'light' || saved === 'dark') return saved
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    } catch { return 'light' }
  })
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('notes-theme', theme) } catch { /* 本次会话仍可切换 */ }
  }, [theme])
  const { opened, synced } = useDoc(user.id, 'workspace', checkSession)
  // iOS 侧边栏抽屉；切换页面后自动收起
  const [drawer, setDrawer] = useState(false)
  const swipe = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => { setDrawer(false) }, [view])
  // 回到列表或打开侧栏时，向云端核对一次目录是否有变化（只比指纹）
  useEffect(() => {
    if (view.name === 'list' || drawer) window.dispatchEvent(new Event('notes-recheck'))
  }, [view.name, drawer])
  // “正在连接”只在首次同步前显示，之后的状态看圆点
  const [connected, setConnected] = useState(false)
  useEffect(() => { if (synced) setConnected(true) }, [synced])
  const [, redraw] = useState(0)
  const pages = opened?.doc.getMap<Y.Map<any>>('pages')
  const pagesRef = useRef(pages)
  pagesRef.current = pages
  const docRef = useRef(opened?.doc)
  docRef.current = opened?.doc

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [searchIndex, setSearchIndex] = useState<Record<string, { text: string; updatedAt: number | null }>>({})
  const indexRef = useRef(searchIndex)
  const [searching, setSearching] = useState(false)
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [sideHidden, setSideHidden] = useState(() => {
    try { return localStorage.getItem('notes-side') === 'hidden' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('notes-side', sideHidden ? 'hidden' : 'shown') } catch { /* 不可用时只在本次生效 */ }
  }, [sideHidden])
  const [sideWidth, setSideWidth] = useState(() => {
    try { return clampSide(Number(localStorage.getItem('notes-side-width')) || SIDE_DEFAULT) }
    catch { return SIDE_DEFAULT }
  })
  useEffect(() => {
    try { localStorage.setItem('notes-side-width', String(sideWidth)) } catch { /* 只在本次生效 */ }
  }, [sideWidth])
  // Ctrl/⌘ + \ 折叠侧栏，Ctrl/⌘ + K 搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      if (e.key === '\\') { e.preventDefault(); setSideHidden((v) => !v) }
      else if (e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSideHidden(false)
        setTimeout(() => searchRef.current?.focus())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const [prefetch, setPrefetch] = useState<PrefetchState | null>(null)
  const [trashBusy, setTrashBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [menu, setMenu] = useState<{ id: string; anchor: DOMRect } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  useEffect(() => {
    if (!pages) return
    const onChange = () => redraw((n) => n + 1)
    pages.observeDeep(onChange)
    onChange()
    return () => pages.unobserveDeep(onChange)
  }, [pages])

  // ---- 键盘高度：网页端用 visualViewport 写 --kb；原生端 webview 已缩放，不叠加 ----
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return
    const vv = window.visualViewport
    if (!vv) return
    const update = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      document.documentElement.style.setProperty('--kb', `${kb > 80 ? Math.round(kb) : 0}px`)
    }
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      document.documentElement.style.setProperty('--kb', '0px')
    }
  }, [])

  // ---- 页面数据与树结构 ----
  const infos = new Map<string, PageInfo>()
  pages?.forEach((p, id) => infos.set(id, readInfo(id, p)))
  const tree = buildTree(infos)
  const { alive, childrenOf, roots, orderedAlive, trashRoots } = tree
  const effectiveParent = (p: PageInfo): string | null => tree.effectiveParent.get(p.id) ?? null
  const siblingsOf = (p: PageInfo) => childrenOf.get(effectiveParent(p)) ?? []
  const subtree = tree.subtree
  const isInSubtree = tree.isInSubtree
  const ancestorsOf = tree.ancestorsOf

  const current = view.name === 'page' ? infos.get(view.id) : undefined
  const currentMeta = view.name === 'page' ? pages?.get(view.id) : undefined

  // ---- updatedAt 节流更新 ----
  const touchState = useRef(new Map<string, { last: number; timer?: ReturnType<typeof setTimeout> }>())
  useEffect(() => () => {
    touchState.current.forEach((s) => { if (s.timer) clearTimeout(s.timer) })
  }, [])
  function touch(id: string) {
    const now = Date.now()
    const state = touchState.current.get(id) ?? { last: 0 }
    touchState.current.set(id, state)
    const apply = () => {
      state.last = Date.now()
      state.timer = undefined
      pagesRef.current?.get(id)?.set('updatedAt', state.last)
    }
    if (now - state.last > 10_000) apply()
    else if (!state.timer) state.timer = setTimeout(apply, 10_000 - (now - state.last))
  }

  // ---- 页面操作 ----
  function transact(job: () => void) {
    if (docRef.current) docRef.current.transact(job)
    else job()
  }
  function setField(id: string, key: string, value: unknown) {
    pagesRef.current?.get(id)?.set(key, value)
  }
  // 把一组同级页面按给定顺序规范化 order 为 0,1,2…
  function normalize(ordered: PageInfo[]) {
    ordered.forEach((p, i) => { if (p.order !== i) setField(p.id, 'order', i) })
  }

  function expand(id: string) {
    setCollapsed((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }
  function openPage(id: string) {
    const info = infos.get(id)
    if (info) ancestorsOf(info).forEach((a) => expand(a.id))
    // 内容可能刚改过，下次搜索时重新读本地文本
    invalidateIndex(id)
    setQuery('')
    setView({ name: 'page', id })
  }

  function create(parentId: string | null) {
    if (!pages) return
    const siblings = childrenOf.get(parentId) ?? []
    const order = siblings.length ? Math.max(...siblings.map((p) => p.order)) + 1 : 0
    const id = crypto.randomUUID()
    const now = Date.now()
    pages.set(id, new Y.Map<any>([
      ['title', ''], ['createdAt', now], ['parentId', parentId], ['order', order], ['updatedAt', now],
    ]))
    if (parentId) expand(parentId)
    setView({ name: 'page', id })
  }

  function move(id: string, dir: -1 | 1) {
    const info = infos.get(id)
    if (!info) return
    const siblings = [...siblingsOf(info)]
    const i = siblings.findIndex((p) => p.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= siblings.length) return
    const [item] = siblings.splice(i, 1)
    siblings.splice(j, 0, item)
    transact(() => { normalize(siblings); setField(id, 'updatedAt', Date.now()) })
  }

  function indent(id: string) {
    const info = infos.get(id)
    if (!info) return
    const siblings = siblingsOf(info)
    const i = siblings.findIndex((p) => p.id === id)
    if (i <= 0) return
    const target = siblings[i - 1]
    if (target.id === id || isInSubtree(id, target.id)) return // 防环
    const targetChildren = childrenOf.get(target.id) ?? []
    const order = targetChildren.length ? Math.max(...targetChildren.map((p) => p.order)) + 1 : 0
    transact(() => {
      setField(id, 'parentId', target.id)
      setField(id, 'order', order)
      setField(id, 'updatedAt', Date.now())
      normalize(siblings.filter((p) => p.id !== id))
    })
    expand(target.id)
  }

  function outdent(id: string) {
    const info = infos.get(id)
    if (!info) return
    const parentId = effectiveParent(info)
    if (!parentId) return
    const parent = infos.get(parentId)!
    const grandParentId = effectiveParent(parent)
    if (grandParentId && isInSubtree(id, grandParentId)) return // 防环（正常情况不会发生）
    const parentSiblings = [...(childrenOf.get(grandParentId) ?? [])]
    const at = parentSiblings.findIndex((p) => p.id === parentId)
    parentSiblings.splice(at + 1, 0, info) // 排在父级之后
    transact(() => {
      setField(id, 'parentId', grandParentId)
      setField(id, 'updatedAt', Date.now())
      normalize(parentSiblings)
      normalize(siblingsOf(info).filter((p) => p.id !== id))
    })
  }

  function moveTo(id: string, parentId: string | null) {
    const info = infos.get(id)
    if (!info || (parentId && isInSubtree(id, parentId))) return // 防环
    const siblings = childrenOf.get(parentId) ?? []
    const order = siblings.length ? Math.max(...siblings.map((p) => p.order)) + 1 : 0
    transact(() => {
      setField(id, 'parentId', parentId)
      setField(id, 'order', order)
      setField(id, 'updatedAt', Date.now())
    })
    if (parentId) expand(parentId)
  }

  // 分组就是一个父页面：建在顶层末尾，再把当前页移进去
  function newGroup(id: string, title: string) {
    if (!pages) return
    const groupId = crypto.randomUUID()
    const now = Date.now()
    const order = roots.length ? Math.max(...roots.map((p) => p.order)) + 1 : 0
    transact(() => {
      pages.set(groupId, new Y.Map<any>([
        ['title', title], ['createdAt', now], ['parentId', null], ['order', order], ['updatedAt', now],
      ]))
      setField(id, 'parentId', groupId)
      setField(id, 'order', 0)
      setField(id, 'updatedAt', now)
    })
  }

  async function duplicate(id: string) {
    const info = infos.get(id)
    if (!info || !pages) return
    const copyId = crypto.randomUUID()
    try {
      await duplicatePageDoc(user.id, id, copyId, checkSession)
    } catch {
      alert('创建副本失败，请联网后重试。')
      return
    }
    const now = Date.now()
    pagesRef.current?.set(copyId, new Y.Map<any>([
      ['title', `${info.title || '新页面'}（副本）`], ['createdAt', now], ['parentId', effectiveParent(info)],
      ['order', info.order + 0.5], ['updatedAt', now],
    ]))
  }

  function deleteCascade(id: string) {
    const info = infos.get(id)
    if (!info) return
    // 只标记尚未删除的：先前单独删除的子页保留原删除时间，恢复本页时不会被连带恢复
    const targets = cascadeDeleteTargets(tree, id)
    const extra = targets.length - 1
    const label = info.title || '未命名'
    if (!confirm(extra > 0
      ? `删除“${label}”和它的 ${extra} 个子页面？删除后可以在回收站恢复。`
      : `删除“${label}”？删除后可以在回收站恢复。`)) return
    const now = Date.now()
    transact(() => targets.forEach((p) => setField(p.id, 'deletedAt', now)))
    if (view.name === 'page' && targets.some((p) => p.id === view.id)) setView({ name: 'list' })
  }

  function restore(rootId: string) {
    // 只恢复同一次级联删除的页面；单独删除的子页留在回收站（恢复后会单独列出）
    const targets = restoreTargets(tree, rootId)
    transact(() => targets.forEach((p) => pagesRef.current?.get(p.id)?.delete('deletedAt')))
  }

  async function purge(rootsToPurge: PageInfo[], confirmText: string) {
    if (trashBusy || rootsToPurge.length === 0) return
    if (!confirm(confirmText)) return
    setTrashBusy(true)
    let failed = 0
    for (const root of rootsToPurge) {
      // 子树里若有未删除页面（并发恢复等）摘到顶层，绝不跟着彻底删除
      const plan = purgePlan(tree, root.id)
      if (plan.detach.length > 0) {
        transact(() => plan.detach.forEach((p) => setField(p.id, 'parentId', null)))
      }
      for (const p of plan.purge) {
        try {
          await deletePageDoc(p.id)
          await deleteLocalDb(`notes:${user.id}:page/${p.id}`)
          transact(() => pagesRef.current?.delete(p.id))
          if (p.id in indexRef.current) {
            const next = { ...indexRef.current }
            delete next[p.id]
            indexRef.current = next
            setSearchIndex(next)
          }
        } catch {
          failed++
        }
      }
    }
    setTrashBusy(false)
    if (failed > 0) alert(`有 ${failed} 个页面彻底删除失败，已保留在回收站，请联网后重试。`)
  }

  // ---- 搜索：标题 + 本地正文全文 ----
  // 索引条目带页面 updatedAt 快照：本机或远端编辑后 updatedAt 变化即重新读本地文本，
  // 保证刚编辑完搜新词能命中；没有本地副本的页面不缓存结果，预下载完成后下次搜索可命中。
  const aliveKey = alive.map((p) => `${p.id}:${p.updatedAt ?? 0}`).sort().join(',')
  useEffect(() => {
    if (!query.trim()) return
    let cancelled = false
    const timer = setTimeout(async () => {
      const stale = aliveKey ? aliveKey.split(',').filter((entry) => {
        const [id, updatedAt] = entry.split(':')
        const cached = indexRef.current[id]
        return !cached || cached.updatedAt !== Number(updatedAt)
      }) : []
      if (stale.length === 0) return
      setSearching(true)
      // 每次只展开两页：一次性把所有大页面读进内存会顶爆手机
      const entries: (readonly [string, { text: string; updatedAt: number }] | null)[] = []
      for (let i = 0; i < stale.length && !cancelled; i += 2) {
        entries.push(...await Promise.all(stale.slice(i, i + 2).map(async (entry) => {
          const [id, updatedAt] = entry.split(':')
          try {
            const local = await readLocalPage(user.id, id)
            return local ? [id, { text: local.text, updatedAt: Number(updatedAt) }] as const : null
          } catch { return null }
        })))
      }
      if (cancelled) return
      const next = { ...indexRef.current }
      for (const entry of entries) if (entry) next[entry[0]] = entry[1]
      indexRef.current = next
      setSearchIndex(next)
      setSearching(false)
    }, 250)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [query, aliveKey, user.id])

  // 本机编辑立即失效该页索引（updatedAt 节流 3 秒，靠它不够及时）
  function invalidateIndex(id: string) {
    if (!(id in indexRef.current)) return
    const next = { ...indexRef.current }
    delete next[id]
    indexRef.current = next
    setSearchIndex(next)
  }

  const q = query.trim().toLowerCase()
  const searchResults = q
    ? alive
      .map((p) => {
        const titleHit = p.title.toLowerCase().includes(q)
        const text = searchIndex[p.id]?.text ?? ''
        const at = text.toLowerCase().indexOf(q)
        if (!titleHit && at < 0) return null
        let snippet = ''
        if (at >= 0) {
          const start = Math.max(0, at - 30)
          const end = Math.min(text.length, at + q.length + 30)
          snippet = `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`
        }
        return { page: p, titleHit, snippet }
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => Number(b.titleHit) - Number(a.titleHit))
    : []

  // ---- 离线预下载全部页面（含回收站，恢复后也能离线看） ----
  const allIdsKey = [...infos.keys()].sort().join(',')
  const prefetchRunning = useRef(false)
  const prefetchPending = useRef<string[] | null>(null)
  const prefetchRetries = useRef(0)
  useEffect(() => {
    if (!opened || offline || !allIdsKey) return
    const ids = allIdsKey.split(',')
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const run = async (batch: string[]) => {
      prefetchRunning.current = true
      let currentIds: string[] | null = batch
      while (currentIds && !cancelled) {
        const current = currentIds
        currentIds = null
        setPrefetch({ running: true, done: 0, total: current.length, failed: 0 })
        let failed = 0
        try {
          const result = await prefetchPages(user.id, current, checkSession, (done, total) => {
            if (!cancelled) setPrefetch({ running: true, done, total, failed: 0 })
          }, () => cancelled)
          failed = result.failed
          if (!cancelled) {
            setPrefetch({ running: false, done: result.done, total: result.total, failed: result.failed })
          }
        } catch {
          failed = current.length
          if (!cancelled) {
            setPrefetch({ running: false, done: 0, total: current.length, failed: current.length, error: true })
          }
        }
        currentIds = prefetchPending.current
        prefetchPending.current = null
        // 有失败页时 30 秒后自动重试（最多 3 次）；页面集合变化会重置计数重新触发
        if (!currentIds && failed > 0 && !cancelled && prefetchRetries.current < 3) {
          prefetchRetries.current += 1
          retryTimer = setTimeout(() => {
            if (!cancelled && !prefetchRunning.current) void run(current)
          }, 30_000)
        } else if (failed === 0) {
          prefetchRetries.current = 0
        }
      }
      prefetchRunning.current = false
    }
    const timer = setTimeout(() => {
      if (cancelled) return
      if (prefetchRunning.current) { prefetchPending.current = ids; return }
      prefetchRetries.current = 0
      void run(ids)
    }, 600)
    return () => {
      // 卸载/离线/页面集合变化：停止后续批次，不再为已退出账号开新连接
      cancelled = true
      clearTimeout(timer)
      if (retryTimer) clearTimeout(retryTimer)
      prefetchPending.current = null
    }
  }, [opened, offline, allIdsKey, user.id, checkSession])

  // ---- 侧栏树渲染 ----
  function renderTree(list: PageInfo[], depth: number, path: Set<string>): ReactNode {
    return list.map((p) => {
      if (path.has(p.id)) return null
      const children = childrenOf.get(p.id) ?? []
      const isCollapsed = collapsed.has(p.id)
      const nextPath = new Set(path)
      nextPath.add(p.id)
      return (
        <div key={p.id}>
          <div className={`tree-row ${view.name === 'page' && view.id === p.id ? 'active' : ''}`}
            style={{ paddingLeft: 8 + Math.min(depth, 8) * 12 }}>
            <span className={`tree-lead ${children.length > 0 ? 'has-children' : ''}`}>
              <Icon name="page" />
              {children.length > 0 && (
                <button className={`tree-toggle ${isCollapsed ? '' : 'open'}`} aria-label={isCollapsed ? `展开 ${p.title || '未命名'}` : `收起 ${p.title || '未命名'}`}
                  aria-expanded={!isCollapsed}
                  onClick={() => setCollapsed((prev) => {
                    const next = new Set(prev)
                    if (next.has(p.id)) next.delete(p.id)
                    else next.add(p.id)
                    return next
                  })}><Icon name="chevron" /></button>
              )}
            </span>
            <button className="tree-title" onClick={() => openPage(p.id)}>{p.title || '新页面'}</button>
            <button className="tree-add" aria-label={`在 ${p.title || '未命名'} 下新建子页面`}
              title="新建子页面" onClick={() => create(p.id)}><Icon name="plus" /></button>
            {moreButton(p)}
          </div>
          {!isCollapsed && children.length > 0 && renderTree(children, depth + 1, nextPath)}
        </div>
      )
    })
  }

  // 顶层超过 10 个时收起多余的；正在看的页面即使排在后面也保留显示
  const activeRoot = current ? (ancestorsOf(current)[0] ?? current).id : null
  const shownRoots = showAll ? roots : roots.filter((p, i) => i < ROOT_LIMIT || p.id === activeRoot)

  // 底部“新建”按钮在编辑器里，通过事件通知这里
  const createRef = useRef(create)
  createRef.current = create
  useEffect(() => {
    const onNew = () => createRef.current(null)
    window.addEventListener('notes-new-page', onNew)
    return () => window.removeEventListener('notes-new-page', onNew)
  }, [])

  const menuPage = menu ? infos.get(menu.id) : undefined
  const favorites = orderedAlive.filter((p) => p.favorite)
  const searchList = (
    <div className="search-results">
      {searching && <p className="muted-note">正在搜索…</p>}
      {searchResults.map(({ page, snippet }) => (
        <button key={page.id} className="search-row" onClick={() => openPage(page.id)}>
          <span className="search-row-title">{page.title || '未命名'}</span>
          {snippet && <span className="search-row-snippet">{snippet}</span>}
        </button>
      ))}
      {!searching && searchResults.length === 0 && (
        <p className="muted-note">没有找到包含“{query.trim()}”的页面。</p>
      )}
    </div>
  )
  const moreButton = (p: PageInfo) => (
    <button className="tree-add tree-more" aria-label={`${p.title || '未命名'} 的更多操作`} title="删除、创建副本等…"
      onClick={(e) => setMenu({ id: p.id, anchor: e.currentTarget.getBoundingClientRect() })}><Icon name="more" /></button>
  )

  const prefetchText = offline
    ? '离线模式：显示已下载内容'
    : !prefetch || prefetch.total === 0
      ? ''
      : prefetch.running
        ? `正在预下载 ${prefetch.done}/${prefetch.total} 页…`
        : prefetch.error || prefetch.failed >= prefetch.total
          ? '预下载失败，稍后会自动重试'
          : prefetch.failed > 0
            ? `已预下载，可离线查看（${prefetch.failed} 页失败，稍后自动重试）`
            : ''

  return (
    <div className={`app ${view.name === 'list' ? 'show-list' : 'show-main'} ${sideHidden && !isIOS ? 'side-hidden' : ''} ${drawer ? 'drawer-open' : ''}`}
      style={{ '--side-w': `${sideWidth}px` } as CSSProperties}
      onTouchStart={isIOS ? (e) => { const t = e.touches[0]; swipe.current = { x: t.clientX, y: t.clientY } } : undefined}
      onTouchEnd={isIOS ? (e) => {
        const from = swipe.current
        swipe.current = null
        if (!from) return
        const dx = e.changedTouches[0].clientX - from.x
        const dy = e.changedTouches[0].clientY - from.y
        if (Math.abs(dx) < 60 || Math.abs(dy) > 50) return
        // 从屏幕左边缘右滑打开，抽屉打开时左滑关闭
        if (dx > 0 && from.x < 32) setDrawer(true)
        else if (dx < 0 && drawer) setDrawer(false)
      } : undefined}>
      <nav className="sidebar">
        <h1><span className="list-title">{isIOS ? '极简notes' : '页面'}</span></h1>
        <button className="gear" aria-label="设置" onClick={() => setView({ name: 'account' })}><Icon name="settings" /></button>
        <button className="side-toggle" aria-label="收起侧栏" title="收起侧栏（Ctrl+\\）" onClick={() => setSideHidden(true)}><Icon name="sidebar" /></button>
        <div className="side-actions">
          <div className="search-box">
            <Icon name="search" />
            <input ref={searchRef} className="search-input" type="search" aria-label="搜索页面" placeholder="搜索"
              value={query} onChange={(e) => setQuery(e.target.value)} />
            <kbd>Ctrl+K</kbd>
          </div>
          <button className="primary new-page" aria-label="新建页面" onClick={() => create(null)} disabled={!pages}><Icon name="compose" />新页面</button>
          {isIOS && <button className="page-row" onClick={() => { setDrawer(false); setView({ name: 'list' }) }}><Icon name="page" />所有页面</button>}
        </div>
        <div className="pages">
          {q ? searchList : (
            <>
              {favorites.length > 0 && <>
                <p className="tree-section">收藏</p>
                {favorites.map((p) => (
                  <div key={p.id} className={`tree-row ${view.name === 'page' && view.id === p.id ? 'active' : ''}`} style={{ paddingLeft: 8 }}>
                    <span className="tree-lead"><Icon name="page" /></span>
                    <button className="tree-title" onClick={() => openPage(p.id)}>{p.title || '新页面'}</button>
                    {moreButton(p)}
                  </div>
                ))}
                <p className="tree-section">页面</p>
              </>}
              {renderTree(shownRoots, 0, new Set())}
              {roots.length > ROOT_LIMIT && (
                <button className="page-row show-all" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
                  <Icon name={showAll ? 'up' : 'more'} />{showAll ? '收起' : '查看全部'}
                </button>
              )}
              {pages && alive.length === 0 && <p className="muted-note">还没有页面，点“新建页面”开始。</p>}
            </>
          )}
        </div>
        <button type="button" role="switch" className="theme-switch" aria-checked={theme === 'dark'} aria-label="深色模式"
          title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
          onClick={() => setTheme((value) => value === 'dark' ? 'light' : 'dark')}>
          <span className="knob" />
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19" /></svg>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" /></svg>
        </button>
        <button className="page-row" onClick={() => setView({ name: 'account' })} aria-label={`账号设置（${user.username}）`}><Icon name="settings" />设置</button>
        {prefetchText && <p className="prefetch-status" role="status">{prefetchText}</p>}
        {isIOS && (
          <div className="drawer-foot">
            <span className="avatar">{user.username.slice(0, 1).toUpperCase()}</span>
            <span className="drawer-user">{user.username}</span>
            <button aria-label="深色模式" aria-pressed={theme === 'dark'}
              onClick={() => setTheme((value) => value === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? '☀︎' : '☾'}</button>
            <button aria-label="设置" onClick={() => { setDrawer(false); setView({ name: 'account' }) }}><Icon name="settings" /></button>
          </div>
        )}
      </nav>
      {isIOS && <div className="drawer-scrim" onClick={() => setDrawer(false)} />}
      {menu && menuPage && !menuPage.deletedAt && (
        <PageMenu key={menu.id} page={menuPage} anchor={menu.anchor} onClose={closeMenu}
          targets={orderedAlive.filter((p) => !isInSubtree(menu.id, p.id))}
          parentId={effectiveParent(menuPage)}
          canUp={siblingsOf(menuPage).findIndex((p) => p.id === menu.id) > 0}
          canDown={siblingsOf(menuPage).findIndex((p) => p.id === menu.id) < siblingsOf(menuPage).length - 1}
          canCopy={!offline && synced}
          onFavorite={() => setField(menu.id, 'favorite', !menuPage.favorite)}
          onRename={(title) => { setField(menu.id, 'title', title); touch(menu.id) }}
          onCopy={() => void duplicate(menu.id)}
          onMoveTo={(parentId) => moveTo(menu.id, parentId)}
          onNewGroup={(title) => newGroup(menu.id, title)}
          onMove={(dir) => move(menu.id, dir)}
          onDelete={() => deleteCascade(menu.id)} />
      )}
      <div className="side-resizer" role="separator" aria-orientation="vertical" aria-label="调整侧栏宽度"
        aria-valuenow={sideWidth} aria-valuemin={200} aria-valuemax={480} tabIndex={0}
        title="拖动调整宽度，双击复原"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          // 侧栏贴着窗口左边，指针横坐标即宽度
          if (e.currentTarget.hasPointerCapture(e.pointerId)) setSideWidth(clampSide(e.clientX))
        }}
        onDoubleClick={() => setSideWidth(SIDE_DEFAULT)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setSideWidth((w) => clampSide(w - 16))
          else if (e.key === 'ArrowRight') setSideWidth((w) => clampSide(w + 16))
        }} />
      <main>
        <header>
          <button className="side-toggle open-side" aria-label="展开侧栏" title="展开侧栏（Ctrl+\\）" onClick={() => setSideHidden(false)}><Icon name="sidebar" /></button>
          <button className="back" aria-label="返回" onClick={() => setView({ name: 'list' })}>‹ 返回</button>
          {isIOS && <button className="ios-menu" aria-label="打开侧边栏" onClick={() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
            setDrawer(true)
          }}><Icon name="menu" /></button>}
          <span className="crumb">
            {current && ancestorsOf(current).map((a) => (
              <span key={a.id}><button onClick={() => openPage(a.id)}>{a.title || '新页面'}</button><span className="sep">/</span></span>
            ))}
            {current ? current.title || '新页面' : view.name === 'trash' ? '回收站' : view.name === 'account' ? '设置' : ''}
          </span>
          {(offline || !connected) && <span className="pill" role="status">{offline ? '离线' : '正在连接…'}</span>}
          <div className="header-actions" ref={setHeaderSlot} />
          {view.name !== 'page' && opened && <StatusDot opened={opened} offline={offline} />}
        </header>
        {isIOS && view.name === 'list' && (
          <IosHome userId={user.id} pages={alive} ready={!!pages}
            titles={new Map(alive.map((p) => [p.id, p.title]))}
            query={query} onQuery={setQuery} results={searchList}
            onOpen={openPage} onCreate={() => create(null)}
            onMore={(id, anchor) => setMenu({ id, anchor })} />
        )}
        {view.name === 'account' && (
          <AccountSettings trash={<section className="doc">
            <div className="page-tools">
              <h2 className="section-title">回收站</h2>
              {trashRoots.length > 0 && (
                <button className="danger" disabled={trashBusy}
                  onClick={() => void purge(trashRoots, '清空回收站？里面的页面会彻底删除，无法恢复。')}>
                  清空回收站
                </button>
              )}
            </div>
            {trashRoots.length === 0 && <p className="muted-note">回收站是空的。</p>}
            <ul className="trash-list">
              {trashRoots.map((p) => {
                const extra = subtree(p.id).length - 1
                return (
                  <li key={p.id}>
                    <div className="trash-info">
                      <strong>{p.title || '未命名'}</strong>
                      <p>删除于 {p.deletedAt ? formatTime(p.deletedAt) : ''}{extra > 0 ? `，含 ${extra} 个子页面` : ''}</p>
                    </div>
                    <div className="trash-actions">
                      <button disabled={trashBusy} onClick={() => restore(p.id)}>恢复</button>
                      <button className="danger" disabled={trashBusy}
                        onClick={() => void purge([p],
                          `彻底删除“${p.title || '未命名'}”${extra > 0 ? `和它的 ${extra} 个子页面` : ''}？无法恢复。`)}>
                        彻底删除
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>} user={user} offline={offline} orderedPages={orderedAlive}
            checkSession={checkSession} logout={logout} onHome={() => {
              // 宽屏回到第一个页面；窄屏回到页面列表
              if (!isIOS && !window.matchMedia('(max-width: 700px)').matches && orderedAlive[0]) openPage(orderedAlive[0].id)
              else setView({ name: 'list' })
            }} />
        )}
        {view.name === 'page' && current && !current.deletedAt && currentMeta && (
          <Page key={view.id} headerSlot={headerSlot} userId={user.id} info={current} meta={currentMeta}
            ancestors={ancestorsOf(current)}
            canUp={siblingsOf(current).findIndex((p) => p.id === current.id) > 0}
            canDown={(() => {
              const s = siblingsOf(current)
              const i = s.findIndex((p) => p.id === current.id)
              return i >= 0 && i < s.length - 1
            })()}
            canIndent={siblingsOf(current).findIndex((p) => p.id === current.id) > 0}
            canOutdent={effectiveParent(current) !== null}
            checkSession={checkSession}
            offline={offline}
            onNavigate={openPage}
            onCreateChild={() => create(current.id)}
            onMove={(dir) => move(current.id, dir)}
            onIndent={() => indent(current.id)}
            onOutdent={() => outdent(current.id)}
            onDelete={() => deleteCascade(current.id)}
            onTouch={() => { touch(current.id); invalidateIndex(current.id) }} />
        )}
      </main>
    </div>
  )
}

interface PageProps {
  headerSlot: HTMLElement | null
  userId: string
  info: PageInfo
  meta: Y.Map<any>
  ancestors: PageInfo[]
  canUp: boolean
  canDown: boolean
  canIndent: boolean
  canOutdent: boolean
  checkSession: () => void
  offline: boolean
  onNavigate: (id: string) => void
  onCreateChild: () => void
  onMove: (dir: -1 | 1) => void
  onIndent: () => void
  onOutdent: () => void
  onDelete: () => void
  onTouch: () => void
}

function Page(props: PageProps) {
  const { userId, info, checkSession, meta } = props
  const exportRef = useRef<() => void>(() => {})
  const { opened } = useDoc(userId, `page/${info.id}`, checkSession, false)
  // 传给编辑器的属性保持引用稳定，memo 才能挡住无关的重渲染
  const latest = useRef(props)
  latest.current = props
  const onTouch = useCallback(() => latest.current.onTouch(), [])
  const onCreateChild = useCallback(() => latest.current.onCreateChild(), [])
  const titleRef = useRef(info.title)
  titleRef.current = info.title

  function act(action: string) {
    if (action === 'child') props.onCreateChild()
    else if (action === 'up') props.onMove(-1)
    else if (action === 'down') props.onMove(1)
    else if (action === 'indent') props.onIndent()
    else if (action === 'outdent') props.onOutdent()
    else if (action === 'delete') props.onDelete()
    else if (action === 'export') exportRef.current()
    else if (action === 'ai') window.dispatchEvent(new Event('notes-ai-open'))
  }

  return (
    <article className="doc">
      {props.headerSlot && createPortal(
        <>
          {opened && <StatusDot opened={opened} offline={props.offline} />}
          <PageActions onAct={act} disabled={{ up: !props.canUp, down: !props.canDown, indent: !props.canIndent, outdent: !props.canOutdent }} />
        </>, props.headerSlot)}
      <input className="title" autoFocus={!info.title} aria-label="页面标题" placeholder="新页面" value={info.title}
        onChange={(e) => { meta.set('title', e.target.value); props.onTouch() }} />
      {opened && <Editor doc={opened.doc} titleRef={titleRef} onTouch={onTouch} onCreateChild={onCreateChild}
        exportRef={exportRef} headerSlot={props.headerSlot} />}
    </article>
  )
}

const Editor = memo(function Editor({ doc, titleRef, onTouch, onCreateChild, exportRef, headerSlot }: {
  doc: Y.Doc; titleRef: RefObject<string>; onTouch: () => void; onCreateChild: () => void; exportRef: RefObject<() => void>
  headerSlot: HTMLElement | null
}) {
  const createChildRef = useRef(onCreateChild)
  createChildRef.current = onCreateChild
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const touchRef = useRef(onTouch)
  touchRef.current = onTouch
  // “+”：空行直接弹菜单，否则在悬停块下面新开一行
  const hoveredRef = useRef(-1)
  const addBlockRef = useRef<() => void>(() => {})
  const insertRef = useRef<(files: File[], pos?: number) => Promise<void>>(async () => {})

  // 扩展和 editorProps 必须保持同一引用，否则每次渲染 Tiptap 都会重设编辑器选项
  const extensions = useMemo(() => [
      StarterKit.configure({ undoRedo: false, codeBlock: false }),
      CodeBlockWithBar,
      Shortcuts,
      TaskList,
      TaskItem.configure({ nested: true }),
      ImageNode,
      TableKit.configure({ table: { resizable: true }, tableCell: false, tableHeader: false }),
      AlignedCell,
      AlignedHeader,
      SlashMenu.configure({ onImage: () => fileInput.current?.click(), onPage: () => createChildRef.current() }),
      // 块拖拽手柄：只拖顶层块，避免列表/表格内部拖拽与同步、键盘工具栏冲突
      DragHandle.configure({
        render: () => {
          const handle = document.createElement('div')
          handle.className = 'block-handle'
          const add = document.createElement('button')
          add.type = 'button'
          add.className = 'block-add'
          add.draggable = false
          add.title = '插入区块'
          add.setAttribute('aria-label', '插入区块')
          add.innerHTML = iconSvg('plus')
          add.addEventListener('mousedown', (event) => event.stopPropagation())
          add.addEventListener('click', () => addBlockRef.current())
          const grip = document.createElement('span')
          grip.className = 'drag-handle'
          grip.title = '拖动'
          grip.innerHTML = iconSvg('grip')
          handle.append(add, grip)
          return handle
        },
        onNodeChange: (change) => {
          hoveredRef.current = (change as { pos?: number }).pos ?? -1
        },
      }),
      Collaboration.configure({ document: doc }),
  ], [doc])
  const editorProps = useMemo<EditorProps>(() => ({
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (files.length === 0) return false
        event.preventDefault()
        void insertRef.current(files)
        return true
      },
      handleDrop: (view, event) => {
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (files.length === 0) return false
        event.preventDefault()
        // 插到落点位置，而不是当前光标处
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        void insertRef.current(files, pos)
        return true
      },
    }), [])
  const editor = useEditor({
    enableContentCheck: true,
    onContentError: ({ editor, disableCollaboration }) => {
      disableCollaboration()
      editor.setEditable(false, false)
      alert('这个页面含有当前版本不支持的内容，请更新应用。')
    },
    extensions,
    editorProps,
    onUpdate: () => touchRef.current(),
  })
  const inTask = useEditorState({ editor, selector: ({ editor }) => editor?.isActive('taskItem') })
  const inTable = useEditorState({ editor, selector: ({ editor }) => editor?.isActive('table') })

  async function insertFiles(files: File[], pos?: number) {
    if (!editor || files.length === 0) return
    setUploading(true)
    let failed = 0
    let firstError: unknown = null
    let insertPos = pos
    for (const file of files) {
      try {
        const { id, alt } = await prepareAndUpload(file)
        // 上传期间切走页面/编辑器已销毁：不再往旧文档里插（图片会成孤儿，可在账号设置清理）
        if (editor.isDestroyed) break
        const content = { type: 'image', attrs: { imageId: id, alt } }
        if (insertPos !== undefined) {
          const at = Math.min(insertPos, editor.state.doc.content.size)
          editor.chain().focus().insertContentAt(at, content).run()
          insertPos = undefined // 后续图片跟随光标顺序插入
        } else {
          editor.chain().focus().insertContent(content).run()
        }
      } catch (e) {
        failed += 1
        firstError ??= e
      }
    }
    setUploading(false)
    if (failed > 0) {
      alert(files.length > 1
        ? `${failed} 张图片上传失败：${errorText(firstError)}`
        : errorText(firstError))
    }
  }
  function addBlock() {
    const pos = hoveredRef.current
    const node = editor && pos >= 0 ? editor.state.doc.nodeAt(pos) : null
    if (!editor || !node || !editor.isEditable) return
    if (node.type.name === 'paragraph' && node.content.size === 0) {
      editor.chain().focus().setTextSelection(pos + 1).insertContent('/').run()
    } else {
      const end = pos + node.nodeSize
      editor.chain().focus()
        .insertContentAt(end, { type: 'paragraph', content: [{ type: 'text', text: '/' }] })
        .setTextSelection(end + 2).run()
    }
  }
  useEffect(() => { insertRef.current = insertFiles; exportRef.current = exportMarkdown; addBlockRef.current = addBlock })

  if (!editor) return null
  const item = inTask ? 'taskItem' : 'listItem'
  const chain = () => editor.chain().focus()
  const tools: [string, () => void][] = [
    ['标题', () => chain().toggleHeading({ level: 1 }).run()],
    ['待办', () => chain().toggleTaskList().run()],
    ['列表', () => chain().toggleBulletList().run()],
    ['缩进', () => chain().sinkListItem(item).run()],
    ['减少缩进', () => chain().liftListItem(item).run()],
    ['表格', () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()],
    ['撤销', () => chain().undo().run()],
    ['重做', () => chain().redo().run()],
  ]
  const icons: Record<string, string> = { 标题: 'H1', 待办: '☐', 列表: '•≡', 缩进: '⇥', 减少缩进: '⇤', 表格: '⊞', 撤销: '↶', 重做: '↷' }
  const tableTools: [string, () => void][] = [
    ['居左', () => alignCells(editor, 'left')],
    ['居中', () => alignCells(editor, 'center')],
    ['居右', () => alignCells(editor, 'right')],
    ['整表居中', () => alignTable(editor, 'center')],
    ['表头开关', () => chain().toggleHeaderRow().run()],
    ['上方加行', () => chain().addRowBefore().run()],
    ['下方加行', () => chain().addRowAfter().run()],
    ['删除行', () => chain().deleteRow().run()],
    ['左侧加列', () => chain().addColumnBefore().run()],
    ['右侧加列', () => chain().addColumnAfter().run()],
    ['删除列', () => chain().deleteColumn().run()],
    ['删除表格', () => chain().deleteTable().run()],
  ]

  function exportMarkdown() {
    if (!editor) return
    const title = titleRef.current.trim() || '未命名'
    const name = title.replace(/[\\/:*?"<>|]/g, '-')
    // getJSON 的 JSONContent 与 markdown.ts 的 MdNode 结构相同，仅 type 字段可选性不同
    const json = editor.getJSON() as Parameters<typeof jsonToMarkdown>[0]
    void saveText(`${name}.md`, jsonToMarkdown(json, title))
  }

  function hideKeyboard() {
    editor.commands.blur()
    if (Capacitor.isNativePlatform()) void Keyboard.hide().catch(() => {})
  }

  return (
    <>
      {isIOS ? (
        <IosToolbar editor={editor} headerSlot={headerSlot} uploading={uploading}
          onPhoto={() => fileInput.current?.click()} onDone={hideKeyboard} />
      ) : (
      <div className="toolbar">
        {tools.map(([label, action]) => (
          <button key={label} onMouseDown={(e) => e.preventDefault()} onClick={action} aria-label={label} title={label}>{icons[label]}</button>
        ))}
        <button onMouseDown={(e) => e.preventDefault()} disabled={uploading}
          onClick={() => fileInput.current?.click()} aria-label="图片" title="图片">{uploading ? '…' : <Icon name="image" />}</button>
        <button onMouseDown={(e) => e.preventDefault()} onClick={hideKeyboard} aria-label="收起键盘" title="收起键盘"><Icon name="keyboard" /></button>
      </div>
      )}
      <input ref={fileInput} type="file" accept="image/*" multiple hidden aria-label="选择图片"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          void insertFiles(files)
        }} />
      {inTable && (
        <div className="toolbar table-toolbar" aria-label="表格操作">
          {tableTools.map(([label, action]) => (
            <button key={label} onMouseDown={(e) => e.preventDefault()} onClick={action}>{label}</button>
          ))}
        </div>
      )}
      {headerSlot && createPortal(<EditorStats editor={editor} />, headerSlot)}
      <SelectionMenu editor={editor} />
      <AiPanel editor={editor} titleRef={titleRef} />
      <EditorContent editor={editor} />
    </>
  )
})

function AccountSettings({ trash, user, offline, orderedPages, checkSession, logout, onHome }:
  { trash: ReactNode; onHome: () => void; user: User; offline: boolean; orderedPages: PageInfo[]; checkSession: () => void; logout: () => void }) {
  const [sessions, setSessions] = useState<SessionRow[] | null>(null)
  const [usage, setUsage] = useState<ImageUsage | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'account' | 'users' | 'ai' | 'trash'>('account')
  const back = <button type="button" className="settings-back" onClick={onHome}>‹ 返回首页</button>
  const tabs = (
    <div className="settings-tabs">
      <button type="button" aria-pressed={tab === 'account'} onClick={() => setTab('account')}>我的账号</button>
      {user.role === 'admin' && <>
      <button type="button" aria-pressed={tab === 'users'} onClick={() => setTab('users')}>用户管理</button>
      <button type="button" aria-pressed={tab === 'ai'} onClick={() => setTab('ai')}>AI 助手</button>
      </>}
      <button type="button" aria-pressed={tab === 'trash'} onClick={() => setTab('trash')}>回收站</button>
    </div>
  )

  async function loadSessions() {
    try { setSessions(await listSessions()) }
    catch (e) { setNotice(errorText(e)) }
  }
  async function loadUsage() {
    try { setUsage(await getImageUsage()) }
    catch (e) { setNotice(errorText(e)) }
  }
  useEffect(() => {
    if (offline) return
    void loadSessions()
    void loadUsage()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline])

  async function run(job: () => Promise<void>) {
    setBusy(true)
    setNotice('')
    try { await job() } catch (e) { setNotice(errorText(e)) }
    setBusy(false)
  }

  const others = (sessions ?? []).filter((s) => !s.current)

  async function exportAll() {
    await run(async () => {
      const parts: string[] = []
      let missing = 0
      for (const page of orderedPages) {
        const title = page.title.trim() || '未命名'
        let body = ''
        let hasLocal = false
        try {
          const local = await readLocalPage(user.id, page.id)
          hasLocal = local !== null
          body = local?.markdown?.trim() ?? ''
        } catch { hasLocal = false }
        // 本地 markdown 若已带同名一级标题，去掉避免重复
        if (body.startsWith(`# ${title}`)) body = body.slice(title.length + 2).trim()
        if (!hasLocal) {
          // 真正没有本地副本才算缺失；空页导出只有标题，不误报
          missing++
          body = '（本机暂无此页内容，未能导出正文。联网打开或等待预下载完成后再导出。）'
        }
        parts.push(body ? `# ${title}\n\n${body}` : `# ${title}`)
      }
      await saveText('全部页面.md', parts.join('\n\n---\n\n') + '\n')
      setNotice(missing > 0
        ? `已导出 ${orderedPages.length} 个页面，其中 ${missing} 个本机暂无内容。`
        : `已导出全部 ${orderedPages.length} 个页面。`)
    })
  }

  if (tab === 'trash') {
    return <><div className="doc settings-head">{back}{tabs}</div>{trash}</>
  }
  if (tab === 'ai' && user.role === 'admin') {
    return <><div className="doc settings-head">{back}{tabs}</div><AiSettings /></>
  }
  if (tab === 'users' && user.role === 'admin') {
    return <><div className="doc wide settings-head">{back}{tabs}</div><Admin me={user.id} /></>
  }

  return (
    <section className="doc">
      {back}
      {tabs}
      <h2>账号设置</h2>
      {location.protocol === 'app:' && user.role === 'admin' && <DbTools />}
      <ChangePassword onDone={checkSession} />
      <hr />
      <h3>登录设备</h3>
      {offline && <p className="muted-note">离线时无法查看登录设备，联网后再试。</p>}
      {!offline && sessions === null && !notice && <p className="muted-note">正在载入…</p>}
      {sessions && (
        <>
          <ul className="session-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <div className="session-info">
                  <strong>{s.device || '未知设备'}{s.current && '（当前设备）'}</strong>
                  <p>最后活跃 {formatTime(s.lastSeenAt)}</p>
                </div>
                {!s.current && (
                  <button className="danger" disabled={busy}
                    onClick={() => {
                      if (confirm(`退出设备“${s.device || '未知设备'}”？`)) {
                        void run(async () => {
                          await revokeSession(s.id)
                          setSessions((prev) => prev?.filter((row) => row.id !== s.id) ?? prev)
                          await loadSessions()
                        })
                      }
                    }}>退出</button>
                )}
              </li>
            ))}
          </ul>
          {others.length > 0 && (
            <button disabled={busy} onClick={() => {
              if (confirm(`退出其他 ${others.length} 台设备？`)) {
                void run(async () => {
                  let failed = 0
                  for (const s of others) {
                    try {
                      await revokeSession(s.id)
                      setSessions((prev) => prev?.filter((row) => row.id !== s.id) ?? prev)
                    } catch { failed += 1 }
                  }
                  await loadSessions()
                  if (failed > 0) setNotice(`${failed} 台设备退出失败，请重试。`)
                })
              }
            }}>退出其他全部设备</button>
          )}
        </>
      )}
      <hr />
      <h3>图片空间</h3>
      {offline && <p className="muted-note">离线时无法查看图片空间，联网后再试。</p>}
      {usage && (
        <>
          <p>已用 {formatBytes(usage.usedBytes)} / {formatBytes(usage.quotaBytes)}，共 {usage.count} 张图片。</p>
          <div className="usage-bar" aria-hidden="true">
            <div className="usage-fill"
              style={{ width: `${usage.quotaBytes > 0 ? Math.min(100, usage.usedBytes / usage.quotaBytes * 100) : 0}%` }} />
          </div>
          <button disabled={busy || offline} onClick={() => {
            if (confirm('清理没有被任何页面引用的图片？刚上传不久的图片不会被清理。')) {
              void run(async () => {
                const result = await cleanupImages()
                clearImageCache()
                setNotice(result.deleted > 0
                  ? `已清理 ${result.deleted} 张未引用图片，释放 ${formatBytes(result.freedBytes)}。`
                  : '没有可清理的未引用图片。')
                await loadUsage()
              })
            }
          }}>清理未引用图片</button>
        </>
      )}
      <hr />
      <h3>导出</h3>
      <p className="muted-note">把全部 {orderedPages.length} 个页面按页面树顺序导出为一个 Markdown 文件（使用本机已下载的内容）。</p>
      <button disabled={busy || orderedPages.length === 0} onClick={() => void exportAll()}>
        {busy ? '正在导出…' : '导出全部页面 Markdown'}
      </button>
      {notice && <p role="status">{notice}</p>}
      <hr />
      <button className="danger" onClick={logout}>退出登录</button>
    </section>
  )
}
