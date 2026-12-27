// 字数与输入速度。纯函数，无依赖，可直接用 node 单测。
interface NodeLike { isText?: boolean; text?: string; forEach(fn: (child: NodeLike) => void): void }

// ProseMirror 节点不可变：没改过的块是同一个对象，可直接复用上次的结果
const cache = new WeakMap<object, number>()

/** 非空白字符数。只有改动过的节点（及其祖先）会重新计算 */
export function countChars(node: NodeLike): number {
  const hit = cache.get(node)
  if (hit !== undefined) return hit
  let total = 0
  if (node.isText) total = (node.text ?? '').replace(/\s/g, '').length
  else node.forEach((child) => { total += countChars(child) })
  cache.set(node, total)
  return total
}

const WINDOW_MS = 10_000
/** 单次增量超过这个值视为粘贴/导入，不计入打字速度 */
const PASTE_LIMIT = 100

/** 最近 10 秒新增字数换算成“字/分钟” */
export function createSpeedMeter() {
  let samples: { at: number; added: number }[] = []
  return {
    add(added: number, now: number) {
      if (added > 0 && added <= PASTE_LIMIT) samples.push({ at: now, added })
    },
    read(now: number) {
      samples = samples.filter((s) => now - s.at < WINDOW_MS)
      return samples.reduce((sum, s) => sum + s.added, 0) * (60_000 / WINDOW_MS)
    },
  }
}
