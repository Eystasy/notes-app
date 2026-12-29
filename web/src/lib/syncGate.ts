// 按需同步：本机内容与云端指纹一致时不建立协同连接；本机一旦改动，或指纹不一致，才走原有同步。
// 本文件不 import yjs，方便单测；指纹算法必须与 server/src/digest.js 保持一致。

export interface SnapshotLike {
  sv: Map<number, number>
  ds: { clients: Map<number, Array<{ clock: number; len: number }>> }
}

/** 状态向量 + 删除集按 clientID 排序后的字符串；同样的内容一定得到同样的结果 */
export function canonical({ sv, ds }: SnapshotLike): string {
  const vector = [...sv].sort((a, b) => a[0] - b[0]).map(([c, n]) => `${c}:${n}`).join(',')
  const deleted = [...ds.clients].filter(([, items]) => items.length > 0).sort((a, b) => a[0] - b[0])
    .map(([c, items]) => `${c}:${items.map((i) => `${i.clock}-${i.len}`).join('.')}`).join(',')
  return `${vector}|${deleted}`
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

type Handler = (payload?: any) => void

export interface ProviderLike {
  isSynced: boolean
  hasUnsyncedChanges: boolean
  on(event: string, handler: Handler): unknown
  destroy(): void
}

export interface GateOptions {
  doc: { on(e: 'update', h: (u: Uint8Array, origin: unknown) => void): void; off(e: 'update', h: (u: Uint8Array, origin: unknown) => void): void }
  /** IndexedDB 载入本机内容时使用的 origin，这类更新不算“修改” */
  localOrigin: unknown
  localReady: Promise<unknown>
  isEmpty: () => boolean
  localDigest: () => Promise<string>
  remoteDigest: () => Promise<string | null>
  connect: () => ProviderLike
}

const EVENTS = ['synced', 'unsyncedChanges', 'status', 'authenticationFailed']

export function createGate(options: GateOptions) {
  const listeners = new Map<string, Set<Handler>>()
  let provider: ProviderLike | null = null
  let matched = false
  let closed = false
  let checking: Promise<void> | null = null

  const emit = (event: string, payload?: unknown) => listeners.get(event)?.forEach((h) => h(payload))

  function connect() {
    if (provider || closed) return
    matched = false
    provider = options.connect()
    for (const event of EVENTS) provider.on(event, (payload) => emit(event, payload))
    emit('unsyncedChanges')
  }

  const onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin !== options.localOrigin) connect()
  }
  options.doc.on('update', onUpdate)

  async function compare() {
    try {
      await options.localReady
      if (closed || provider) return
      // 本机还没有内容：直接同步下载，省一次比对请求
      if (options.isEmpty()) return connect()
      const server = await options.remoteDigest()
      const local = await options.localDigest()
      if (closed || provider) return
      if (server === null || server !== local) return connect()
      matched = true
      emit('status', { status: 'matched' })
      emit('synced')
    } catch {
      // 离线、旧版服务端没有比对接口等：退回原来的同步方式
      connect()
    }
  }

  /** 已经连接就什么都不做；否则重新比对一次（回到前台、网络恢复时） */
  function check(): Promise<void> {
    if (provider || closed) return Promise.resolve()
    checking ??= compare().finally(() => { checking = null })
    return checking
  }
  void check()

  return {
    get isSynced() { return provider ? provider.isSynced : matched },
    get hasUnsyncedChanges() { return provider ? provider.hasUnsyncedChanges : false },
    get connected() { return !!provider },
    on(event: string, handler: Handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(handler)
    },
    off(event: string, handler: Handler) { listeners.get(event)?.delete(handler) },
    check,
    destroy() {
      closed = true
      options.doc.off('update', onUpdate)
      listeners.clear()
      provider?.destroy()
    },
  }
}
