// 服务端接口自动化测试：临时数据库 + 随机端口起真实子进程，逐个接口验证。
// 容量相关环境变量设小值，方便测单文件上限和每用户容量：
//   IMAGE_MAX_MB=0.01   -> 单文件上限 10485 字节
//   IMAGE_QUOTA_MB=0.02 -> 每用户容量 20971 字节（两张 8000 字节图放得下，第三张超容量）
//   IMAGE_CLEANUP_MIN_AGE_MS=0 -> cleanup 不等图片变旧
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

const execFileAsync = promisify(execFile)
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const mainJs = join(serverDir, 'src', 'main.js')
const ORIGIN = 'http://localhost:5173'
const MAX_BYTES = Math.floor(0.01 * 1024 * 1024)
const QUOTA_BYTES = Math.floor(0.02 * 1024 * 1024)
const IMAGE_SIZE = 8000

let tmpDir
let dbPath
let base
let child
let childOutput = ''

// 各测试共享的登录状态（顶层 test 默认顺序执行）
let adminTempPassword
let adminCookie
let userId
let userTempPassword
let userToken
let imageA // 被文档引用，cleanup 应保留
let imageB // 未被引用，cleanup 应删除
const pageUuid = randomUUID()

async function freePort() {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}

before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'notes-server-test-'))
  dbPath = join(tmpDir, 'db.sqlite')
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  const env = {
    ...process.env,
    DB_PATH: dbPath,
    PORT: String(port),
    PUBLIC_ORIGIN: ORIGIN,
    IMAGE_MAX_MB: '0.01',
    IMAGE_QUOTA_MB: '0.02',
    IMAGE_CLEANUP_MIN_AGE_MS: '0',
  }

  // 先用命令行建第一个管理员，解析输出的临时密码
  const { stdout } = await execFileAsync(process.execPath, [mainJs, 'create-admin', 'admin'],
    { cwd: serverDir, env })
  adminTempPassword = /临时密码：(.+)/.exec(stdout)[1].trim()

  child = spawn(process.execPath, [mainJs], { cwd: serverDir, env })
  child.stdout.on('data', (d) => { childOutput += d })
  child.stderr.on('data', (d) => { childOutput += d })

  // 等健康检查通了再开始测；子进程提前退出就把输出抛出来
  const deadline = Date.now() + 15_000
  for (;;) {
    if (child.exitCode !== null) throw new Error(`服务端提前退出：\n${childOutput}`)
    try {
      const res = await fetch(`${base}/api/health`)
      if (res.ok) break
    } catch { /* 还没起来，继续等 */ }
    if (Date.now() > deadline) throw new Error(`服务端启动超时：\n${childOutput}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

after(async () => {
  // 自清理：停子进程（端口随之释放）、删临时目录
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

// 统一请求封装：json 传对象，body 传原始字节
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

// 只有魔数对的 PNG 字节（服务端只校验魔数，不解码图片）
function pngBytes(size) {
  const buf = Buffer.alloc(size)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf)
  return buf
}

const upload = (bytes, contentType = 'image/png') =>
  req('/api/images', { method: 'POST', token: userToken, body: bytes, contentType })

test('GET /api/health 公开可访问', async () => {
  const res = await req('/api/health')
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { ok: true })
})

test('未登录访问受保护接口返回 401', async () => {
  const res = await req('/api/images')
  assert.equal(res.status, 401)
  assert.equal(res.json.error, 'unauthorized')
})

test('管理员登录、强制改密拦截、改密后放行', async () => {
  const login = await req('/api/auth/login', {
    method: 'POST', origin: ORIGIN,
    json: { username: 'admin', password: adminTempPassword, device: 'test-web' },
  })
  assert.equal(login.status, 200)
  assert.equal(login.json.user.mustChange, true)
  const setCookie = login.headers.get('set-cookie')
  assert.match(setCookie, /session=/)
  assert.match(setCookie, /HttpOnly/)
  adminCookie = setCookie.split(';')[0]

  // 未改密时图片接口被拦截
  const blocked = await req('/api/images', { cookie: adminCookie })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.json.error, 'password_change_required')

  const changed = await req('/api/auth/password', {
    method: 'POST', cookie: adminCookie, origin: ORIGIN,
    json: { oldPassword: adminTempPassword, newPassword: 'admin-password-123' },
  })
  assert.equal(changed.status, 200)

  const me = await req('/api/auth/me', { cookie: adminCookie })
  assert.equal(me.status, 200)
  assert.equal(me.json.mustChange, false)
  assert.equal(me.json.role, 'admin')
})

test('管理员创建普通用户', async () => {
  const res = await req('/api/admin/users', {
    method: 'POST', cookie: adminCookie, origin: ORIGIN,
    json: { username: 'alice', role: 'user' },
  })
  assert.equal(res.status, 201)
  assert.ok(res.json.id)
  assert.ok(res.json.password)
  userId = res.json.id
  userTempPassword = res.json.password
})

test('普通用户登录（Bearer）、强制改密、改密后放行', async () => {
  const login = await req('/api/auth/login', {
    method: 'POST', origin: 'app://local',
    json: { username: 'alice', password: userTempPassword, device: 'test-phone' },
  })
  assert.equal(login.status, 200)
  assert.equal(login.json.user.id, userId)
  assert.equal(login.json.user.mustChange, true)
  assert.ok(login.json.token)
  // 原生端 CORS 头
  assert.equal(login.headers.get('access-control-allow-origin'), 'app://local')
  userToken = login.json.token

  const blocked = await req('/api/images', { token: userToken })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.json.error, 'password_change_required')

  const changed = await req('/api/auth/password', {
    method: 'POST', token: userToken, origin: 'app://local',
    json: { oldPassword: userTempPassword, newPassword: 'user-password-123' },
  })
  assert.equal(changed.status, 200)

  const me = await req('/api/auth/me', { token: userToken })
  assert.equal(me.json.mustChange, false)
})

test('普通用户访问管理员接口返回 403', async () => {
  const res = await req('/api/admin/users', { token: userToken })
  assert.equal(res.status, 403)
  assert.equal(res.json.error, 'admin_only')
})

test('图片上传成功、用量正确、读取字节一致', async () => {
  const bytesA = pngBytes(IMAGE_SIZE)
  const upA = await upload(bytesA)
  assert.equal(upA.status, 201)
  assert.equal(upA.json.mime, 'image/png')
  assert.equal(upA.json.size, IMAGE_SIZE)
  assert.equal(upA.json.usedBytes, IMAGE_SIZE)
  assert.equal(upA.json.quotaBytes, QUOTA_BYTES)
  imageA = { id: upA.json.id, bytes: bytesA }

  const upB = await upload(pngBytes(IMAGE_SIZE))
  assert.equal(upB.status, 201)
  assert.equal(upB.json.usedBytes, IMAGE_SIZE * 2)
  imageB = { id: upB.json.id }

  const usage = await req('/api/images', { token: userToken })
  assert.equal(usage.status, 200)
  assert.deepEqual(usage.json, {
    count: 2, usedBytes: IMAGE_SIZE * 2, quotaBytes: QUOTA_BYTES, maxBytes: MAX_BYTES,
  })

  const got = await req(`/api/images/${imageA.id}`, { token: userToken })
  assert.equal(got.status, 200)
  assert.equal(got.headers.get('content-type'), 'image/png')
  assert.equal(got.headers.get('content-length'), String(IMAGE_SIZE))
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(got.headers.get('cache-control'), 'private, max-age=31536000, immutable')
  assert.ok(got.buffer.equals(bytesA))
})

test('伪造图片类型返回 415 unsupported_image', async () => {
  // Content-Type 说是 png，魔数对不上
  const fake = await upload(Buffer.from('this is not an image at all'))
  assert.equal(fake.status, 415)
  assert.equal(fake.json.error, 'unsupported_image')

  // 魔数对，但 Content-Type 不在允许列表
  const wrongType = await upload(pngBytes(100), 'text/plain')
  assert.equal(wrongType.status, 415)
  assert.equal(wrongType.json.error, 'unsupported_image')

  // 魔数与 Content-Type 互相矛盾（png 字节冒充 jpeg）
  const mismatch = await upload(pngBytes(100), 'image/jpeg')
  assert.equal(mismatch.status, 415)
  assert.equal(mismatch.json.error, 'unsupported_image')
})

test('超过单文件上限返回 413 image_too_large', async () => {
  const res = await upload(pngBytes(MAX_BYTES + 1))
  assert.equal(res.status, 413)
  assert.equal(res.json.error, 'image_too_large')
})

test('超过每用户容量返回 413 quota_exceeded', async () => {
  // 已用 16000 / 20971，再传一张 8000 字节（单文件不超限）应超容量
  const res = await upload(pngBytes(IMAGE_SIZE))
  assert.equal(res.status, 413)
  assert.equal(res.json.error, 'quota_exceeded')
})

test('他人读图与读不存在的图都返回 404', async () => {
  const other = await req(`/api/images/${imageA.id}`, { cookie: adminCookie })
  assert.equal(other.status, 404)
  assert.deepEqual(other.json, { error: 'not_found' })

  const missing = await req(`/api/images/${randomUUID()}`, { token: userToken })
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.json, { error: 'not_found' })
})

test('Cookie 写操作校验 Origin', async () => {
  const res = await req('/api/images/cleanup', {
    method: 'POST', cookie: adminCookie, origin: 'https://evil.example',
  })
  assert.equal(res.status, 403)
  assert.equal(res.json.error, 'bad_origin')
})

test('cleanup 只删除未被文档引用的图片', async () => {
  // 文档只能经 WebSocket 创建，测试里直接往 docs 表插行：
  // 页面文档的 state 里引用 imageA，workspace 文档不引用任何图
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout = 5000')
  const insert = db.prepare('INSERT INTO docs VALUES (?,?,?,?)')
  insert.run(`u/${userId}/page/${pageUuid}`, userId,
    Buffer.from(`fake-yjs-state:${imageA.id}`), Date.now())
  insert.run(`u/${userId}/workspace`, userId, Buffer.from('fake-yjs-state'), Date.now())
  db.close()

  const res = await req('/api/images/cleanup', { method: 'POST', token: userToken })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { deleted: 1, freedBytes: IMAGE_SIZE })

  const gone = await req(`/api/images/${imageB.id}`, { token: userToken })
  assert.equal(gone.status, 404)
  const kept = await req(`/api/images/${imageA.id}`, { token: userToken })
  assert.equal(kept.status, 200)
  assert.ok(kept.buffer.equals(imageA.bytes))
})

test('DELETE /api/images/:id 删除自己的图', async () => {
  const res = await req(`/api/images/${imageA.id}`, { method: 'DELETE', token: userToken })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { deleted: true })

  const got = await req(`/api/images/${imageA.id}`, { token: userToken })
  assert.equal(got.status, 404)

  const again = await req(`/api/images/${imageA.id}`, { method: 'DELETE', token: userToken })
  assert.equal(again.status, 404)
  assert.deepEqual(again.json, { error: 'not_found' })
})

test('DELETE /api/docs/page/:uuid 删除页面文档', async () => {
  const before = await req('/api/docs', { token: userToken })
  assert.ok(before.json.some((d) => d.name === `u/${userId}/page/${pageUuid}`))

  const bad = await req('/api/docs/page/not-a-uuid', { method: 'DELETE', token: userToken })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error, 'bad_uuid')

  const res = await req(`/api/docs/page/${pageUuid}`, { method: 'DELETE', token: userToken })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { deleted: true })

  const after = await req('/api/docs', { token: userToken })
  assert.ok(!after.json.some((d) => d.name === `u/${userId}/page/${pageUuid}`))
  // 只删页面文档，workspace 还在
  assert.ok(after.json.some((d) => d.name === `u/${userId}/workspace`))

  // 重复删除同样成功（文档可能从未同步到服务器）
  const again = await req(`/api/docs/page/${pageUuid}`, { method: 'DELETE', token: userToken })
  assert.equal(again.status, 200)
  assert.deepEqual(again.json, { deleted: true })
})

test('sessions 列表与撤销单台设备', async () => {
  // 再登录一台设备
  const login2 = await req('/api/auth/login', {
    method: 'POST', origin: 'app://local',
    json: { username: 'alice', password: 'user-password-123', device: 'test-tablet' },
  })
  assert.equal(login2.status, 200)
  const token2 = login2.json.token

  const list = await req('/api/sessions', { token: userToken })
  assert.equal(list.status, 200)
  assert.equal(list.json.length, 2)
  const current = list.json.filter((s) => s.current)
  assert.equal(current.length, 1)
  assert.equal(current[0].device, 'test-phone')
  const other = list.json.find((s) => !s.current)
  assert.equal(other.device, 'test-tablet')

  const revoke = await req(`/api/sessions/${other.id}`, { method: 'DELETE', token: userToken })
  assert.equal(revoke.status, 200)

  // 被撤销的令牌立即失效，本机不受影响
  const revokedMe = await req('/api/auth/me', { token: token2 })
  assert.equal(revokedMe.status, 401)
  const listAfter = await req('/api/sessions', { token: userToken })
  assert.equal(listAfter.json.length, 1)
})
