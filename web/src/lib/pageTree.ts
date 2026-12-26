// 页面目录树纯逻辑（无 React/Yjs 依赖，可单测）。
// 目录字段兼容旧数据：parentId/order/deletedAt/updatedAt 可能缺失。

export interface PageInfo {
  id: string
  title: string
  createdAt: number
  deletedAt: number | null
  parentId: string | null
  order: number
  updatedAt: number | null
  favorite?: boolean
}

interface MetaLike { get(key: string): unknown }

export function readInfo(id: string, p: MetaLike): PageInfo {
  const createdAt = typeof p.get('createdAt') === 'number' ? (p.get('createdAt') as number) : 0
  const parentId = p.get('parentId')
  const order = p.get('order')
  return {
    id,
    title: typeof p.get('title') === 'string' ? (p.get('title') as string) : '',
    createdAt,
    favorite: p.get('favorite') === true,
    deletedAt: typeof p.get('deletedAt') === 'number' ? (p.get('deletedAt') as number) : null,
    parentId: typeof parentId === 'string' && parentId ? parentId : null,
    // 旧数据没有 order（或 order 不是有限数）时用 createdAt 排序
    order: typeof order === 'number' && Number.isFinite(order) ? order : createdAt,
    updatedAt: typeof p.get('updatedAt') === 'number' ? (p.get('updatedAt') as number) : null,
  }
}

/** 同级排序：order → createdAt → id，完全确定，不随渲染顺序漂移 */
export const byOrder = (a: PageInfo, b: PageInfo) =>
  a.order - b.order || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * 在函数图（每节点至多一个父）里断环：每个环里 id 最小的节点父级置空，
 * 其余保持不变。确定性断环保证所有客户端算出同一棵树，且环上页面只出现一次。
 */
function breakCycles(parent: Map<string, string | null>): Map<string, string | null> {
  const result = new Map(parent)
  const state = new Map<string, 'visiting' | 'done'>()
  for (const start of result.keys()) {
    if (state.has(start)) continue
    const path: string[] = []
    let cur: string | null = start
    while (cur !== null && !state.has(cur)) {
      state.set(cur, 'visiting')
      path.push(cur)
      cur = result.get(cur) ?? null
    }
    if (cur !== null && state.get(cur) === 'visiting' && path.includes(cur)) {
      const cycle = path.slice(path.indexOf(cur))
      const breakAt = [...cycle].sort()[0]
      result.set(breakAt, null)
    }
    for (const id of path) state.set(id, 'done')
  }
  return result
}

export interface PageTree {
  infos: Map<string, PageInfo>
  alive: PageInfo[]
  /** 有效父级（父页不存在/已删除/成环断边后为 null），仅未删除页面 */
  effectiveParent: Map<string, string | null>
  childrenOf: Map<string | null, PageInfo[]>
  roots: PageInfo[]
  /** 先序排列的全部未删除页面 */
  orderedAlive: PageInfo[]
  /** 回收站要列出的已删除根（含已删除环的断边根） */
  trashRoots: PageInfo[]
  subtree(rootId: string): PageInfo[]
  ancestorsOf(page: PageInfo): PageInfo[]
  isInSubtree(rootId: string, id: string): boolean
}

export function buildTree(infos: Map<string, PageInfo>): PageTree {
  const alive = [...infos.values()].filter((p) => !p.deletedAt)

  // 有效父级候选：父页存在、未删除、不是自己
  const candidate = new Map<string, string | null>()
  for (const p of alive) {
    const parent = p.parentId && p.parentId !== p.id ? infos.get(p.parentId) : undefined
    candidate.set(p.id, parent && !parent.deletedAt ? parent.id : null)
  }
  const effectiveParent = breakCycles(candidate)

  const childrenOf = new Map<string | null, PageInfo[]>()
  for (const p of alive) {
    const key = effectiveParent.get(p.id) ?? null
    const list = childrenOf.get(key) ?? []
    list.push(p)
    childrenOf.set(key, list)
  }
  childrenOf.forEach((list) => list.sort(byOrder))
  const roots = [...(childrenOf.get(null) ?? [])].sort(byOrder)

  const orderedAlive: PageInfo[] = []
  {
    const seen = new Set<string>()
    const walk = (list: PageInfo[]) => {
      for (const p of list) {
        if (seen.has(p.id)) continue
        seen.add(p.id)
        orderedAlive.push(p)
        walk(childrenOf.get(p.id) ?? [])
      }
    }
    walk(roots)
    // 理论上断环后全部可达；兜底补上，避免页面消失
    for (const p of [...alive].sort(byOrder)) {
      if (!seen.has(p.id)) { seen.add(p.id); orderedAlive.push(p); roots.push(p) }
    }
  }

  // 原始父子关系（不看删除状态），用于级联删除/恢复/彻底删除
  const rawChildren = new Map<string, PageInfo[]>()
  for (const p of infos.values()) {
    if (!p.parentId || p.parentId === p.id || !infos.has(p.parentId)) continue
    const list = rawChildren.get(p.parentId) ?? []
    list.push(p)
    rawChildren.set(p.parentId, list)
  }
  function subtree(rootId: string): PageInfo[] {
    const out: PageInfo[] = []
    const seen = new Set<string>()
    const stack = [rootId]
    while (stack.length) {
      const id = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      const info = infos.get(id)
      if (!info) continue
      out.push(info)
      for (const child of rawChildren.get(id) ?? []) stack.push(child.id)
    }
    return out
  }

  function ancestorsOf(page: PageInfo): PageInfo[] {
    const chain: PageInfo[] = []
    const seen = new Set<string>([page.id])
    let parentId = effectiveParent.get(page.id) ?? null
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId)
      const parent = infos.get(parentId)
      if (!parent) break
      chain.unshift(parent)
      parentId = effectiveParent.get(parentId) ?? null
    }
    return chain
  }

  // 回收站根：已删除且父页未删除/不存在；已删除页面成环时断边根也要列出，
  // 否则环上页面在回收站不可见、无法恢复或彻底删除。
  const deletedParent = new Map<string, string | null>()
  for (const p of infos.values()) {
    if (!p.deletedAt) continue
    const parent = p.parentId && p.parentId !== p.id ? infos.get(p.parentId) : undefined
    deletedParent.set(p.id, parent && parent.deletedAt ? parent.id : null)
  }
  const brokenDeleted = breakCycles(deletedParent)
  const trashRoots = [...infos.values()]
    .filter((p) => p.deletedAt && (brokenDeleted.get(p.id) ?? null) === null)
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0) || byOrder(a, b))

  return {
    infos, alive, effectiveParent, childrenOf, roots, orderedAlive, trashRoots,
    subtree, ancestorsOf,
    isInSubtree: (rootId, id) => subtree(rootId).some((p) => p.id === id),
  }
}

/** 级联删除只标记尚未删除的页面，不覆盖子页先前单独删除的时间 */
export function cascadeDeleteTargets(tree: PageTree, rootId: string): PageInfo[] {
  return tree.subtree(rootId).filter((p) => !p.deletedAt)
}

/**
 * 恢复只恢复与根同一次级联删除（deletedAt 相同）的页面；
 * 先前单独删除的子页保持在回收站，恢复后会作为回收站根出现。
 */
export function restoreTargets(tree: PageTree, rootId: string): PageInfo[] {
  const root = tree.infos.get(rootId)
  if (!root || !root.deletedAt) return []
  return tree.subtree(rootId).filter((p) => p.deletedAt === root.deletedAt)
}

/**
 * 彻底删除只删已删除的页面；子树里若有未删除页面（并发恢复等），
 * 把它们摘到顶层而不是跟着删掉。
 */
export function purgePlan(tree: PageTree, rootId: string): { purge: PageInfo[]; detach: PageInfo[] } {
  const all = tree.subtree(rootId)
  return {
    purge: all.filter((p) => p.deletedAt),
    detach: all.filter((p) => !p.deletedAt && p.id !== rootId),
  }
}
