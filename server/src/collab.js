import { Hocuspocus } from '@hocuspocus/server'
import * as Y from 'yjs'
import { get, run } from './db.js'
import { userByTicket } from './auth.js'
import { digestSnapshot } from './digest.js'

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const DOC_NAME = new RegExp(`^u/(${UUID})/(workspace|page/${UUID})$`)

// 已删除的页面文档墓碑（内存缓存 + deleted_docs 表持久化，重启后仍有效）。
// 页面 ID 不会复用；旧设备重连会被拒绝鉴权，即使把本地状态推上来也不会落盘复活。
// 墓碑保留 180 天足够旧设备联网一次，过期后内存与表中一并清理，
// 之后同 ID 文档按新建处理（正常流程不会复用 ID，这只是给墓碑表封顶）。
const TOMBSTONE_TTL_MS = 180 * 86400_000
const deletedDocs = new Map() // name -> deleted_at

function pruneTombstones(now = Date.now()) {
  const cutoff = now - TOMBSTONE_TTL_MS
  run('DELETE FROM deleted_docs WHERE deleted_at < ?', cutoff)
  for (const [name, deletedAt] of deletedDocs) {
    if (deletedAt < cutoff) deletedDocs.delete(name)
  }
}

export function isTombstoned(name) {
  const now = Date.now()
  const cached = deletedDocs.get(name)
  if (cached !== undefined) {
    if (now - cached < TOMBSTONE_TTL_MS) return true
    deletedDocs.delete(name)
    run('DELETE FROM deleted_docs WHERE name = ? AND deleted_at < ?', name, now - TOMBSTONE_TTL_MS)
    return false
  }
  const row = get('SELECT deleted_at FROM deleted_docs WHERE name = ?', name)
  if (!row) return false
  if (now - row.deleted_at >= TOMBSTONE_TTL_MS) {
    run('DELETE FROM deleted_docs WHERE name = ?', name)
    return false
  }
  deletedDocs.set(name, row.deleted_at)
  return true
}

export const hocuspocus = new Hocuspocus({
  debounce: 2000,
  maxDebounce: 10000,

  async onAuthenticate({ token, documentName }) {
    const user = userByTicket(token)
    const match = DOC_NAME.exec(documentName)
    if (!user || user.disabled || user.must_change) throw new Error('unauthorized')
    if (!match || match[1] !== user.id) throw new Error('forbidden')
    // 已彻底删除的页面直接拒绝连接：只挡落盘的话，旧设备仍能连上并把
    // 本地旧状态同步给其他同样连着该文档的设备，等于在客户端复活。
    if (isTombstoned(documentName)) throw new Error('document_deleted')
    return { userId: user.id, sessionId: user.sessionId }
  },

  async onLoadDocument({ document, documentName }) {
    const row = get('SELECT state FROM docs WHERE name = ?', documentName)
    if (row) Y.applyUpdate(document, row.state)
  },

  async onStoreDocument({ document, documentName }) {
    // 已删除的页面文档不再写回，避免踢下线时的落盘把文档复活
    if (isTombstoned(documentName)) return
    const match = DOC_NAME.exec(documentName)
    if (!match) return
    const owner = match[1]
    // 账号已删除时不再写入
    if (!get('SELECT 1 FROM users WHERE id = ?', owner)) return
    run(`INSERT INTO docs VALUES (?,?,?,?)
         ON CONFLICT(name) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
      documentName, owner, Y.encodeStateAsUpdate(document), Date.now())
  },
})

// 停用、重置密码、撤销设备后，立刻断开对应的在线连接。
// 尚未完成鉴权的连接 context 可能为空，逐个容错，
// 不能让一个坏连接把撤销/删除账号的接口打成 500。
export function kick(match) {
  for (const document of hocuspocus.documents.values()) {
    for (const connection of document.getConnections()) {
      try {
        if (connection.context && match(connection.context)) connection.close()
      } catch { /* 单个连接关闭失败不影响其余连接 */ }
    }
  }
}

// 删除页面文档时，立墓碑并踢掉该文档的全部在线连接
export function kickDoc(name) {
  const now = Date.now()
  deletedDocs.set(name, now)
  run('INSERT OR REPLACE INTO deleted_docs VALUES (?,?)', name, now)
  pruneTombstones(now)
  for (const [documentName, document] of hocuspocus.documents) {
    if (documentName !== name) continue
    for (const connection of document.getConnections()) {
      try { connection.close() } catch { /* 同上，逐个容错 */ }
    }
  }
}

// 文档指纹。优先用内存里的文档（可能比库里新）；已删除返回 null
export function docDigest(name) {
  if (isTombstoned(name)) return null
  const live = hocuspocus.documents.get(name)
  if (live) return digestSnapshot(Y.snapshot(live))
  const doc = new Y.Doc()
  const row = get('SELECT state FROM docs WHERE name = ?', name)
  if (row) Y.applyUpdate(doc, row.state)
  const digest = digestSnapshot(Y.snapshot(doc))
  doc.destroy()
  return digest
}

// 某用户当前在内存中的文档状态（可能还没 debounce 落盘）。
// 图片清理要连这些一起扫，否则刚插入页面、还没落盘引用的图片会被误删。
// 已立墓碑的文档不算引用：页面已彻底删除，它引用的图片应可清理。
export function inMemoryDocStates(ownerId) {
  const states = []
  for (const [name, document] of hocuspocus.documents) {
    const match = DOC_NAME.exec(name)
    if (!match || match[1] !== ownerId) continue
    if (isTombstoned(name)) continue
    states.push(Buffer.from(Y.encodeStateAsUpdate(document)))
  }
  return states
}
