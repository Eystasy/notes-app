// 文档指纹：客户端用它判断本机与云端是否一致。算法必须与 web/src/lib/syncGate.ts 保持一致。
import { createHash } from 'node:crypto'

export function digestSnapshot({ sv, ds }) {
  const vector = [...sv].sort((a, b) => a[0] - b[0]).map(([c, n]) => `${c}:${n}`).join(',')
  const deleted = [...ds.clients].filter(([, items]) => items.length > 0).sort((a, b) => a[0] - b[0])
    .map(([c, items]) => `${c}:${items.map((i) => `${i.clock}-${i.len}`).join('.')}`).join(',')
  return createHash('sha256').update(`${vector}|${deleted}`).digest('hex')
}
