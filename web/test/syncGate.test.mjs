import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canonical, createGate, sha256Hex } from '../src/lib/syncGate.ts'
import { digestSnapshot } from '../../server/src/digest.js'

const snap = (sv, ds = []) => ({ sv: new Map(sv), ds: { clients: new Map(ds) } })
const tick = () => new Promise((r) => setTimeout(r, 10))

function setup(over = {}) {
  let handler
  let connects = 0
  const gate = createGate({
    doc: { on: (_e, h) => { handler = h }, off: () => {} },
    localOrigin: 'idb',
    localReady: Promise.resolve(),
    isEmpty: () => false,
    localDigest: async () => 'a',
    remoteDigest: async () => 'a',
    connect: () => { connects += 1; return { isSynced: false, hasUnsyncedChanges: true, on() {}, destroy() {} } },
    ...over,
  })
  return { gate, edit: (origin) => handler(new Uint8Array(), origin), connects: () => connects }
}

test('指纹与插入顺序无关，且客户端与服务端一致', async () => {
  const a = snap([[2, 5], [1, 3]], [[1, [{ clock: 0, len: 2 }]]])
  const b = snap([[1, 3], [2, 5]], [[1, [{ clock: 0, len: 2 }]]])
  assert.equal(canonical(a), canonical(b))
  assert.equal(await sha256Hex(canonical(a)), digestSnapshot(b))
  assert.notEqual(canonical(a), canonical(snap([[1, 3], [2, 5]])))
})

test('内容一致时不连接，载入本机数据不算修改', async () => {
  const s = setup()
  s.edit('idb')
  await tick()
  assert.equal(s.connects(), 0)
  assert.equal(s.gate.isSynced, true)
})

test('一致之后本机修改才开始同步，且只连一次', async () => {
  const s = setup()
  await tick()
  s.edit('editor'); s.edit('editor')
  assert.equal(s.connects(), 1)
  assert.equal(s.gate.isSynced, false)
})

test('不一致、比对失败、本机为空都会同步', async () => {
  for (const over of [
    { remoteDigest: async () => 'b' },
    { remoteDigest: async () => { throw new Error('offline') } },
    { isEmpty: () => true },
  ]) {
    const s = setup(over)
    await tick()
    assert.equal(s.connects(), 1)
  }
})

test('回到前台重新比对能发现其他设备的修改', async () => {
  let server = 'a'
  const s = setup({ remoteDigest: async () => server })
  await tick()
  server = 'b'
  await s.gate.check()
  assert.equal(s.connects(), 1)
})

test('关闭之后不再连接', async () => {
  const s = setup({ remoteDigest: async () => 'b' })
  s.gate.destroy()
  await tick()
  assert.equal(s.connects(), 0)
})
