// 第二轮审计修复的回归测试：并发配额、超限上传硬上限、墓碑拒绝重连、
// 撤销设备踢连接、cleanup 扫描内存文档、墓碑过期清理、坏哈希、CLI 报错。
// 与 api.test.mjs 一样起真实子进程；容量环境变量同前：
//   IMAGE_MAX_MB=0.01 -> 单文件上限 10485 字节
//   IMAGE_QUOTA_MB=0.02 -> 每用户容量 20971 字节（两张 8000 字节图）
//   IMAGE_CLEANUP_MIN_AGE_MS 不设（默认 1 小时），需要时直接改库里的 created_at
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'

const execFileAsync = promisify(execFile)
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const mainJs = join(serverDir, 'src', 'main.js')
const IMAGE_SIZE = 8000

let tmpDir
let dbPath
let base
let wsBase
let child
let childOutput = ''
let adminCookie
let aliceId
let aliceToken

async function freePort() {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function req(path, { method = 'GET', token, cookie, origin, json, body, contentType } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (cookie) headers.Cookie = cookie
  if (origin) headers.Origin = origin
  let payload = body
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(json)
  } else if (contentType) {
    headers['Content-Type'] = contentType
  }
  const res = await fetch(base + path, { method, headers, body: payload })
  const buffer = Buffer.from(await res.arrayBuffer())
  let parsed = null
  if (res.headers.get('content-type')?.includes('application/json') && buffer.length) {
    parsed = JSON.parse(buffer.toString())
  }
  return { status: res.status, headers: res.headers, json: parsed, buffer }
}

function pngBytes(size) {
  const buf = Buffer.alloc(size)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf)
  return buf
}

const upload = (token, bytes) =>
  req('/api/images', { method: 'POST', token, body: bytes, contentType: 'image/png' })

// 原生端登录并改掉临时密码，返回可用令牌
async function loginNative(username, password, newPassword) {
  const login = await req('/api/auth/login', {
    method: 'POST', origin: 'app://local',
    json: { username, password, device: 'hardening-test' },
  })
  assert.equal(login.status, 200)
  const token = login.json.token
  if (login.json.user.mustChange) {
    const changed = await req('/api/auth/password', {
      method: 'POST', token, origin: 'app://local',
      json: { oldPassword: password, newPassword },
    })
    assert.equal(changed.status, 200)
  }
  return { token, id: login.json.user.id }
}

async function ticket(token) {
  const res = await req('/api/auth/ticket', { method: 'POST', token })
  assert.equal(res.status, 200)
  return res.json.ticket
}

// 连一个文档，等同步完成；鉴权失败则 reject
function connectDoc(tokenValue, name, doc = new Y.Doc()) {
  return new Promise((resolve, reject) => {
    const provider = new HocuspocusProvider({
      url: `${wsBase}/collab`,
      name,
      document: doc,
      token: tokenValue,
      onSynced: () => resolve({ provider, doc }),
      onAuthenticationFailed: ({ reason }) => {
        provider.destroy()
        reject(new Error(`auth failed: ${reason}`))
      },
    })
    setTimeout(() => { provider.destroy(); reject(new Error('connect timeout')) }, 10_000).unref()
  })
}

before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'notes-hardening-test-'))
  dbPath = join(tmpDir, 'db.sqlite')
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  wsBase = `ws://127.0.0.1:${port}`
  const env = {
    ...process.env,
    DB_PATH: dbPath,
    PORT: String(port),
    PUBLIC_ORIGIN: 'http://localhost:5173',
    IMAGE_MAX_MB: '0.01',
    IMAGE_QUOTA_MB: '0.02',
  }
  const { stdout } = await execFileAsync(process.execPath, [mainJs, 'create-admin', 'admin'],
    { cwd: serverDir, env })
  const adminTemp = /临时密码：(.+)/.exec(stdout)[1].trim()

  child = spawn(process.execPath, [mainJs], { cwd: serverDir, env })
  child.stdout.on('data', (d) => { childOutput += d })
  child.stderr.on('data', (d) => { childOutput += d })
  const deadline = Date.now() + 15_000
  for (;;) {
    if (child.exitCode !== null) throw new Error(`服务端提前退出：\n${childOutput}`)
    try {
      const res = await fetch(`${base}/api/health`)
      if (res.ok) break
    } catch { /* 还没起来 */ }
    if (Date.now() > deadline) throw new Error(`服务端启动超时：\n${childOutput}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  const login = await req('/api/auth/login', {
    method: 'POST', origin: 'http://localhost:5173',
    json: { username: 'admin', password: adminTemp, device: 'test-web' },
  })
  assert.equal(login.status, 200)
  adminCookie = login.headers.get('set-cookie').split(';')[0]
  const changed = await req('/api/auth/password', {
    method: 'POST', cookie: adminCookie, origin: 'http://localhost:5173',
    json: { oldPassword: adminTemp, newPassword: 'admin-password-123' },
  })
  assert.equal(changed.status, 200)

  const created = await req('/api/admin/users', {
    method: 'POST', cookie: adminCookie, origin: 'http://localhost:5173',
    json: { username: 'alice', role: 'user' },
  })
  assert.equal(created.status, 201)
  const alice = await loginNative('alice', created.json.password, 'alice-password-123')
  aliceId = alice.id
  aliceToken = alice.token
})

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGTERM')
    const timeout = new Promise((resolve) => setTimeout(resolve, 5000))
    if (await Promise.race([exited.then(() => true), timeout.then(() => false)]) === false) {
      child.kill('SIGKILL')
      await exited
    }
  }
  if (tmpDir) await rm(tmpDir, { recursive: true, force: true })
})

test('并发上传不能突破每用户配额', async () => {
  // 配额只够两张，六张同时传：恰好两张成功，其余 quota_exceeded
  const results = await Promise.all(
    Array.from({ length: 6 }, () => upload(aliceToken, pngBytes(IMAGE_SIZE))))
  const ok = results.filter((r) => r.status === 201)
  const denied = results.filter((r) => r.status === 413 && r.json.error === 'quota_exceeded')
  assert.equal(ok.length, 2)
  assert.equal(denied.length, 4)
  const usage = await req('/api/images', { token: aliceToken })
  assert.equal(usage.json.count, 2)
  assert.equal(usage.json.usedBytes, IMAGE_SIZE * 2)
})

test('远超上限的上传被硬上限截断，服务端不受影响', async () => {
  const usageBefore = await req('/api/images', { token: aliceToken })
  // 3MB >> 单文件上限 10485 + 硬上限余量 2MB：应收到 413 或连接被断开，
  // 而不是服务端把整个请求体读完
  let status = null
  try {
    const res = await upload(aliceToken, pngBytes(3 * 1024 * 1024))
    status = res.status
    assert.equal(res.json.error, 'image_too_large')
  } catch {
    status = 'connection-reset'
  }
  assert.ok(status === 413 || status === 'connection-reset', `unexpected: ${status}`)
  const health = await req('/api/health')
  assert.equal(health.status, 200)
  const usageAfter = await req('/api/images', { token: aliceToken })
  assert.deepEqual(usageAfter.json, usageBefore.json)
})

test('客户端上传中途断开不打崩服务端', async () => {
  const { request } = await import('node:http')
  await new Promise((resolve) => {
    const req = request(`${base}/api/images`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        'Content-Type': 'image/png',
        'Content-Length': String(1024 * 1024),
      },
    }, () => {})
    req.on('error', () => {})
    req.write(pngBytes(4096))
    setTimeout(() => { req.destroy(); resolve() }, 100)
  })
  await sleep(300)
  const health = await req('/api/health')
  assert.equal(health.status, 200)
})

test('cleanup 扫描内存中未落盘的文档引用，删页后可清理', async () => {
  // 腾出配额：删掉并发测试的两张图
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout = 5000')
  const old = db.prepare('SELECT id FROM images WHERE owner_id = ?').all(aliceId)
  db.close()
  for (const row of old) {
    const res = await req(`/api/images/${row.id}`, { method: 'DELETE', token: aliceToken })
    assert.equal(res.status, 200)
  }

  const up = await upload(aliceToken, pngBytes(IMAGE_SIZE))
  assert.equal(up.status, 201)
  const imageId = up.json.id
  // 把图片改老，绕过 cleanup 的最小年龄保护
  const db2 = new DatabaseSync(dbPath)
  db2.exec('PRAGMA busy_timeout = 5000')
  db2.prepare('UPDATE images SET created_at = ? WHERE id = ?')
    .run(Date.now() - 2 * 3600_000, imageId)
  db2.close()

  // 在页面文档里引用这张图；debounce 2 秒内库里还没有这份引用
  const pageId = randomUUID()
  const docName = `u/${aliceId}/page/${pageId}`
  const { provider, doc } = await connectDoc(await ticket(aliceToken), docName)
  doc.getText('body').insert(0, `image:${imageId}`)
  await sleep(400) // 等更新到达服务端内存，但还没到落盘时间

  const kept = await req('/api/images/cleanup', { method: 'POST', token: aliceToken })
  assert.equal(kept.status, 200)
  assert.deepEqual(kept.json, { deleted: 0, freedBytes: 0 })
  const stillThere = await req(`/api/images/${imageId}`, { token: aliceToken })
  assert.equal(stillThere.status, 200)

  // 彻底删除页面后，引用失效，图片可被清理（内存文档仍在也不算引用）
  provider.destroy()
  doc.destroy()
  const deleted = await req(`/api/docs/page/${pageId}`, { method: 'DELETE', token: aliceToken })
  assert.equal(deleted.status, 200)
  const cleaned = await req('/api/images/cleanup', { method: 'POST', token: aliceToken })
  assert.deepEqual(cleaned.json, { deleted: 1, freedBytes: IMAGE_SIZE })

  // 墓碑：旧设备带着本地旧状态重连同 ID 文档，鉴权直接拒绝，库里不复活
  const zombie = new Y.Doc()
  zombie.getText('body').insert(0, '旧设备上的内容')
  await assert.rejects(
    connectDoc(await ticket(aliceToken), docName, zombie), /auth failed/)
  zombie.destroy()
  await sleep(300)
  const docs = await req('/api/docs', { token: aliceToken })
  assert.ok(!docs.json.some((d) => d.name === docName))
})

test('撤销设备立即踢掉该会话的在线连接', async () => {
  const second = await loginNative('alice', 'alice-password-123')
  const pageId = randomUUID()
  let closed = false
  const provider = new HocuspocusProvider({
    url: `${wsBase}/collab`,
    name: `u/${aliceId}/page/${pageId}`,
    document: new Y.Doc(),
    token: await ticket(second.token),
    onClose: () => { closed = true },
  })
  await new Promise((resolve, reject) => {
    provider.on('synced', resolve)
    setTimeout(() => reject(new Error('sync timeout')), 10_000).unref()
  })

  const sessions = await req('/api/sessions', { token: aliceToken })
  const target = sessions.json.find((s) => !s.current)
  assert.ok(target)
  const revoke = await req(`/api/sessions/${target.id}`, { method: 'DELETE', token: aliceToken })
  assert.equal(revoke.status, 200)

  const deadline = Date.now() + 5000
  while (!closed && Date.now() < deadline) await sleep(100)
  provider.destroy()
  assert.equal(closed, true)
  const me = await req('/api/auth/me', { token: second.token })
  assert.equal(me.status, 401)
})

test('墓碑过期后被清理，未过期保留', async () => {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout = 5000')
  const staleName = `u/${aliceId}/page/${randomUUID()}`
  db.prepare('INSERT OR REPLACE INTO deleted_docs VALUES (?,?)')
    .run(staleName, Date.now() - 200 * 86400_000)
  db.close()

  // 删任意一页会触发墓碑清理
  const res = await req(`/api/docs/page/${randomUUID()}`, { method: 'DELETE', token: aliceToken })
  assert.equal(res.status, 200)

  const db2 = new DatabaseSync(dbPath)
  const stale = db2.prepare('SELECT 1 FROM deleted_docs WHERE name = ?').get(staleName)
  const fresh = db2.prepare('SELECT COUNT(*) AS c FROM deleted_docs').get()
  db2.close()
  assert.equal(stale, undefined)
  assert.ok(fresh.c >= 1)
})

test('损坏的密码哈希按密码错误处理，不抛错', async () => {
  const previousDbPath = process.env.DB_PATH
  process.env.DB_PATH = join(tmpDir, 'unit.sqlite')

  // auth.js 会加载 db.js 并持有一个 SQLite 连接。
  // Windows 不允许删除仍被打开的数据库文件，因此测试结束必须显式关闭。
  const auth = await import('../src/auth.js')
  const { db } = await import('../src/db.js')

  try {
    assert.equal(await auth.verifyPassword('whatever', 'garbage'), false)
    assert.equal(await auth.verifyPassword('whatever', 'a:b'), false)
    assert.equal(await auth.verifyPassword('whatever', ''), false)
    assert.equal(await auth.verifyPassword('whatever', null), false)

    const hash = await auth.hashPassword('correct-password')
    assert.equal(await auth.verifyPassword('correct-password', hash), true)
    assert.equal(await auth.verifyPassword('wrong-password', hash), false)
  } finally {
    db.close()
    if (previousDbPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previousDbPath
  }
})

test('CLI 未知命令给出人话报错并以非零码退出', async () => {
  const env = { ...process.env, DB_PATH: join(tmpDir, 'cli.sqlite') }
  await assert.rejects(
    execFileAsync(process.execPath, [mainJs, 'bogus-command', 'admin'], { cwd: serverDir, env }),
    (error) => {
      assert.equal(error.code, 1)
      assert.match(error.stderr, /命令只有 create-admin 和 reset-admin/)
      assert.doesNotMatch(error.stderr, /\n\s+at /) // 不甩堆栈
      return true
    })
})
