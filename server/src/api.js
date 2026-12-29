import { aiConfig, saveAiConfig, resolveAi, listModels, askAi } from './ai.js'
import { randomUUID } from 'node:crypto'
import { get, all, run, db, dbPath } from './db.js'
import { DatabaseSync } from 'node:sqlite'
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import * as auth from './auth.js'
import { kick, kickDoc, inMemoryDocStates, docDigest } from './collab.js'

const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN || 'https://ns.okkk.top'
const NATIVE_ORIGINS = new Set(['app://local', 'capacitor://localhost'])
// 本地开发（http://localhost）时不能用 __Host- 前缀和 Secure
const SECURE = PUBLIC_ORIGIN.startsWith('https:')
const COOKIE = SECURE ? '__Host-session' : 'session'

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code }
}
const fail = (status, code) => { throw new HttpError(status, code) }

async function readJson(req, limit = 16 * 1024) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'json_required')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) fail(413, 'too_large')
    chunks.push(chunk)
  }
  let body
  try { body = JSON.parse(Buffer.concat(chunks)) } catch { fail(400, 'bad_json') }
  if (!body || typeof body !== 'object') fail(400, 'bad_json')
  return body
}

// 图片限制，单位 MB，可用小数（测试时设小值）。非法值回退默认值
const envNumber = (name, fallback) => {
  const value = Number(process.env[name])
  return process.env[name] !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback
}
const IMAGE_MAX_BYTES = Math.floor(envNumber('IMAGE_MAX_MB', 10) * 1024 * 1024)
const IMAGE_QUOTA_BYTES = Math.floor(envNumber('IMAGE_QUOTA_MB', 500) * 1024 * 1024)
const IMAGE_CLEANUP_MIN_AGE_MS = envNumber('IMAGE_CLEANUP_MIN_AGE_MS', 3600_000)

// 只认这四种图片，Content-Type 与文件魔数必须同时对上
const IMAGE_MAGIC = {
  'image/png': (b) => b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  'image/jpeg': (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => b.length >= 6 && b.toString('latin1', 0, 6).match(/^GIF8[79]a$/) !== null,
  'image/webp': (b) => b.length >= 12 &&
    b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
}

// 读原始字节。超过上限后只丢弃不累积，避免大文件把内存顶高；
// 适度超限读完再报错，连接保持干净，客户端能稳定收到 413。
// 但不能无限读下去：超过硬上限（上限 + 2MB，与 Caddy 的 12MB 对齐）
// 就停读并标记 overflow，调用方回 413 后断开连接，防慢速无限上传占连接。
function readRaw(req, limit) {
  const hardCap = limit + 2 * 1024 * 1024
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
    }
    const onData = (chunk) => {
      size += chunk.length
      if (size > hardCap) {
        // 停读但不销毁流：销毁会连带关掉 socket，413 就发不出去了。
        // 调用方回完 413 后负责断开连接。
        cleanup()
        req.pause()
        resolve({ body: null, size, tooLarge: true, overflow: true })
        return
      }
      if (size > limit) { tooLarge = true; chunks.length = 0; return }
      if (!tooLarge) chunks.push(chunk)
    }
    const onEnd = () => {
      cleanup()
      resolve({ body: tooLarge ? null : Buffer.concat(chunks), size, tooLarge, overflow: false })
    }
    const onError = (error) => { cleanup(); reject(error) }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

const imageUsage = (ownerId) => {
  const row = get('SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS usedBytes FROM images WHERE owner_id = ?', ownerId)
  return { count: row.count, usedBytes: row.usedBytes, quotaBytes: IMAGE_QUOTA_BYTES, maxBytes: IMAGE_MAX_BYTES }
}

async function uploadImage(req, res, me) {
  const mime = req.headers['content-type']?.split(';')[0].trim().toLowerCase()
  const { body, tooLarge, overflow } = await readRaw(req, IMAGE_MAX_BYTES)
  if (overflow) {
    // 请求体还没读完：先回 413，响应发完立刻断开，不陪它传完
    send(res, 413, { error: 'image_too_large' })
    res.on('finish', () => req.socket.destroy())
    return
  }
  if (!IMAGE_MAGIC[mime]) fail(415, 'unsupported_image')
  if (tooLarge) fail(413, 'image_too_large')
  if (!IMAGE_MAGIC[mime](body)) fail(415, 'unsupported_image')
  // 容量检查与写入之间没有 await，同一进程内不会被并发上传插队
  const { usedBytes } = imageUsage(me.id)
  if (usedBytes + body.length > IMAGE_QUOTA_BYTES) fail(413, 'quota_exceeded')
  const id = randomUUID()
  run('INSERT INTO images VALUES (?,?,?,?,?,?)', id, me.id, mime, body.length, body, Date.now())
  send(res, 201, { id, mime, size: body.length, usedBytes: usedBytes + body.length, quotaBytes: IMAGE_QUOTA_BYTES })
}

const UUID_IN_STATE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

function cleanupImages(res, me) {
  const cutoff = Date.now() - IMAGE_CLEANUP_MIN_AGE_MS
  const candidates = all('SELECT id, size FROM images WHERE owner_id = ? AND created_at <= ?', me.id, cutoff)
  // 引用扫描范围：库里已落盘的全部文档 + 内存中还没 debounce 落盘的文档。
  // 只扫库的话，刚把旧图插入页面（引用只在内存文档里）就清理会误删。
  // 图片 ID 以文本形式存在 Yjs 状态里，抽出全部 UUID 组成引用集合。
  // 注意：离线设备上未同步的引用服务端无从得知，靠最小年龄（默认 1 小时）
  // 和用户手动触发兜底；已删除内容在 Yjs 状态里留下的 ID 只会多保留，不会误删。
  const referenced = new Set()
  const states = all('SELECT state FROM docs WHERE owner_id = ?', me.id)
    .map((row) => Buffer.from(row.state))
    .concat(inMemoryDocStates(me.id))
  for (const state of states) {
    for (const id of state.toString('latin1').match(UUID_IN_STATE) || []) {
      referenced.add(id.toLowerCase())
    }
  }
  let deleted = 0
  let freedBytes = 0
  // 全程同步执行，检查引用与删除之间不会有新文档落盘插队
  for (const image of candidates) {
    if (referenced.has(image.id)) continue
    if (run('DELETE FROM images WHERE id = ? AND owner_id = ?', image.id, me.id).changes) {
      deleted += 1
      freedBytes += image.size
    }
  }
  send(res, 200, { deleted, freedBytes })
}

const validUsername = (s) => typeof s === 'string' && /^[A-Za-z0-9_.-]{3,32}$/.test(s)
const validPassword = (s) => typeof s === 'string' && s.length >= 10 && s.length <= 128

// 登录限速：同一 IP + 用户名 连续错 5 次，锁 15 分钟
const attempts = new Map()
function throttle(key) {
  const now = Date.now()
  for (const [k, v] of attempts) if (v.until < now) attempts.delete(k)
  if (attempts.size > 5000) fail(429, 'too_many_attempts')
  const a = attempts.get(key) || { count: 0, until: 0 }
  if (a.count >= 5) fail(429, 'too_many_attempts')
  a.count += 1
  a.until = now + 15 * 60_000
  attempts.set(key, a)
}

const dummyHash = await auth.hashPassword('not-a-real-password')

const getCookie = (req) =>
  req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
const setCookie = (res, value, maxAge) =>
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${SECURE ? '; Secure' : ''}`)

function currentUser(req, res) {
  const bearer = req.headers.authorization?.replace(/^Bearer /, '')
  const token = bearer || getCookie(req)
  const user = auth.userByToken(token)
  if (!user) fail(401, 'unauthorized')
  if (user.disabled) fail(403, 'account_disabled')
  if (!bearer) setCookie(res, token, auth.SESSION_MS / 1000)
  return user
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data ?? {}))
}

// SSE：data: {"t":"片段"}，结束发 {"done":true}，出错发 {"error":"ai_failed"}
async function streamChat(res, config, system, messages) {
  const gone = new AbortController()
  res.on('close', () => gone.abort()) // 用户点停止或断线时，同时掐掉上游请求
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  const event = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`)
  // 心跳：推理模型长时间不出字时，避免反向代理断开连接
  const beat = setInterval(() => res.write(': ping\n\n'), 15_000)
  try {
    const text = await askAi(config, system, messages, { signal: gone.signal, onText: (t) => event({ t }) })
    event(text ? { done: true } : { error: 'ai_failed' })
  } catch (e) {
    if (!gone.signal.aborted) {
      console.error('AI 请求失败:', e.message)
      event({ error: 'ai_failed' })
    }
  } finally {
    clearInterval(beat)
    res.end()
  }
}

async function login(req, res) {
  const origin = req.headers.origin
  const native = NATIVE_ORIGINS.has(origin)
  if (!native && origin !== PUBLIC_ORIGIN) fail(403, 'bad_origin')
  const { username, password, device } = await readJson(req)
  if (!validUsername(username) || typeof password !== 'string' || password.length > 128) {
    fail(401, 'bad_credentials')
  }
  const ip = req.headers['x-forwarded-for']?.split(',').pop().trim() || req.socket.remoteAddress
  const key = `${ip}|${username.toLowerCase()}`
  throttle(key)
  const user = get('SELECT * FROM users WHERE username = ?', username)
  const ok = await auth.verifyPassword(password, user?.password_hash ?? dummyHash)
  if (!user || !ok || user.disabled) fail(401, 'bad_credentials')
  attempts.delete(key)
  run('UPDATE users SET last_login_at = ? WHERE id = ?', Date.now(), user.id)
  const deviceName = typeof device === 'string' && device ? device.slice(0, 60) : 'unknown'
  const token = auth.createSession(user.id, deviceName)
  const info = { id: user.id, username: user.username, role: user.role, mustChange: !!user.must_change }
  if (native) return send(res, 200, { user: info, token })
  setCookie(res, token, auth.SESSION_MS / 1000)
  send(res, 200, { user: info })
}

const LIST_USERS = `
  SELECT id, username, role, disabled, must_change AS mustChange,
         created_at AS createdAt, last_login_at AS lastLoginAt,
         (SELECT COUNT(*) FROM sessions s WHERE s.user_id = users.id AND s.expires_at > ?) AS devices
  FROM users ORDER BY created_at`

// 整库导出与分块导入。导入的文件先校验，再重启服务由 db.js 换库
async function database(req, res) {
  if (req.method === 'GET') {
    const out = `${dbPath}.export-${randomUUID()}`
    try {
      db.exec(`VACUUM INTO '${out.replaceAll("'", "''")}'`)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': statSync(out).size, 'Cache-Control': 'no-store' })
      await pipeline(createReadStream(out), res)
    } finally { rmSync(out, { force: true }) }
    return
  }
  if (req.method !== 'POST') fail(405, 'method_not_allowed')
  const query = new URL(req.url, 'http://x').searchParams
  const offset = Number(query.get('offset'))
  const part = `${dbPath}.import.part`
  if (offset !== 0 && (!existsSync(part) || statSync(part).size !== offset)) fail(409, 'bad_offset')
  await pipeline(req, createWriteStream(part, { flags: offset ? 'a' : 'w', mode: 0o600 }))
  if (query.get('done') !== '1') return send(res, 200)
  let valid = false
  try {
    const check = new DatabaseSync(part, { readOnly: true })
    try {
      valid = check.prepare('PRAGMA integrity_check').get().integrity_check === 'ok' &&
        !!check.prepare("SELECT 1 FROM users WHERE role = 'admin' AND disabled = 0").get()
    } finally { check.close() }
  } catch { /* 不是 Notes 数据库 */ }
  if (!valid) { rmSync(part, { force: true }); fail(400, 'bad_database') }
  renameSync(part, `${dbPath}.import`)
  send(res, 200)
  // 非零退出码让 systemd（Restart=on-failure）拉起服务
  setTimeout(() => process.exit(1), 500)
}

async function admin(req, res, me, path) {
  if (me.role !== 'admin') fail(403, 'admin_only')
  if (path === '/api/admin/db') return database(req, res)
  if (path === '/api/admin/users') {
    if (req.method === 'GET') return send(res, 200, all(LIST_USERS, Date.now()))
    if (req.method === 'POST') {
      const { username, role = 'user' } = await readJson(req)
      if (!validUsername(username)) fail(400, 'bad_username')
      if (!['admin', 'user'].includes(role)) fail(400, 'bad_role')
      const password = auth.tempPassword()
      const hash = await auth.hashPassword(password)
      if (get('SELECT 1 FROM users WHERE username = ?', username)) fail(409, 'username_taken')
      const id = randomUUID()
      try {
        run('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?,?,?,?,?)',
          id, username, hash, role, Date.now())
      } catch (error) {
        // 与 CLI 等其他进程并发建同名用户时，唯一约束冲突也应是 409 不是 500
        if (String(error.message).includes('UNIQUE constraint')) fail(409, 'username_taken')
        throw error
      }
      return send(res, 201, { id, password })
    }
  }
  const [, id, action] = /^\/api\/admin\/users\/([^/]+)(?:\/([a-z-]+))?$/.exec(path) || []
  const target = id && get('SELECT * FROM users WHERE id = ?', id)
  if (!target) fail(404, 'not_found')
  // 不能对自己做这些操作，因此系统里始终至少保留一个可用管理员
  if (target.id === me.id) fail(409, 'cannot_modify_self')
  const revoke = () => {
    run('DELETE FROM sessions WHERE user_id = ?', id)
    kick((c) => c.userId === id)
  }

  if (req.method === 'PATCH' && !action) {
    const { role, disabled } = await readJson(req)
    if (role !== undefined && !['admin', 'user'].includes(role)) fail(400, 'bad_role')
    if (disabled !== undefined && typeof disabled !== 'boolean') fail(400, 'bad_value')
    if (role) run('UPDATE users SET role = ? WHERE id = ?', role, id)
    if (disabled !== undefined) {
      run('UPDATE users SET disabled = ? WHERE id = ?', disabled ? 1 : 0, id)
      // 保留会话记录，客户端下次请求拿到 account_disabled 后清除本地数据
      if (disabled) kick((c) => c.userId === id)
      else if (target.disabled) run('DELETE FROM sessions WHERE user_id = ?', id)
    }
    return send(res, 200)
  }
  if (req.method === 'POST' && action === 'set-password') {
    const { password } = await readJson(req)
    if (!validPassword(password)) fail(400, 'weak_password')
    run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?', await auth.hashPassword(password), id)
    revoke()
    return send(res, 200, { ok: true })
  }
  if (req.method === 'POST' && action === 'reset-password') {
    const password = auth.tempPassword()
    run('UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?',
      await auth.hashPassword(password), id)
    revoke()
    return send(res, 200, { password })
  }
  if (req.method === 'POST' && action === 'revoke-sessions') { revoke(); return send(res, 200) }
  if (req.method === 'DELETE' && !action) {
    kick((c) => c.userId === id)
    run('DELETE FROM users WHERE id = ?', id) // 会话和文档级联删除
    return send(res, 200)
  }
  fail(404, 'not_found')
}

async function route(req, res) {
  const path = new URL(req.url, 'http://x').pathname
  const { method } = req
  // 健康检查公开，不要求登录，也不受强制改密拦截
  if (path === '/api/health' && method === 'GET') return send(res, 200, { ok: true })
  if (path === '/api/auth/login' && method === 'POST') return login(req, res)

  const me = currentUser(req, res)
  // Cookie 会话的写操作必须来自本站
  if (method !== 'GET' && !req.headers.authorization && req.headers.origin !== PUBLIC_ORIGIN) {
    fail(403, 'bad_origin')
  }
  if (path === '/api/auth/me' && method === 'GET') {
    return send(res, 200, { id: me.id, username: me.username, role: me.role, mustChange: !!me.must_change })
  }
  if (path === '/api/auth/logout' && method === 'POST') {
    run('DELETE FROM sessions WHERE id = ?', me.sessionId)
    kick((c) => c.sessionId === me.sessionId)
    setCookie(res, '', 0)
    return send(res, 200)
  }
  if (path === '/api/auth/password' && method === 'POST') {
    const { oldPassword, newPassword } = await readJson(req)
    if (!validPassword(newPassword)) fail(400, 'weak_password')
    if (newPassword === oldPassword) fail(400, 'same_password')
    throttle(`pw|${me.id}`)
    if (typeof oldPassword !== 'string' || !(await auth.verifyPassword(oldPassword, me.password_hash))) {
      fail(400, 'wrong_password')
    }
    attempts.delete(`pw|${me.id}`)
    run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?',
      await auth.hashPassword(newPassword), me.id)
    run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', me.id, me.sessionId)
    kick((c) => c.userId === me.id && c.sessionId !== me.sessionId)
    return send(res, 200)
  }
  // 首次登录必须先改密码
  if (me.must_change) fail(403, 'password_change_required')

  if (path === '/api/auth/ticket' && method === 'POST') {
    return send(res, 200, { ticket: auth.createTicket(me.sessionId) })
  }
  if (path === '/api/docs' && method === 'GET') {
    return send(res, 200, all('SELECT name, updated_at AS updatedAt FROM docs WHERE owner_id = ?', me.id))
  }
  if (path === '/api/docs/digest' && method === 'GET') {
    const key = new URL(req.url, 'http://x').searchParams.get('key') ?? ''
    if (!/^(workspace|page\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(key)) fail(400, 'bad_value')
    // 名称里固定带当前用户 ID，只能查自己的文档
    return send(res, 200, { digest: docDigest(`u/${me.id}/${key}`) })
  }
  if (path.startsWith('/api/docs/page/') && method === 'DELETE') {
    const uuid = path.slice('/api/docs/page/'.length).toLowerCase()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid)) {
      fail(400, 'bad_uuid')
    }
    const name = `u/${me.id}/page/${uuid}`
    // 先踢连接再删行；文档从未同步到服务器时没有行，同样算删除成功
    kickDoc(name)
    run('DELETE FROM docs WHERE name = ? AND owner_id = ?', name, me.id)
    return send(res, 200, { deleted: true })
  }
  if (path === '/api/images' && method === 'POST') return uploadImage(req, res, me)
  if (path === '/api/images' && method === 'GET') return send(res, 200, imageUsage(me.id))
  if (path === '/api/images/cleanup' && method === 'POST') return cleanupImages(res, me)
  if (path.startsWith('/api/images/') && (method === 'GET' || method === 'DELETE')) {
    let id = path.slice('/api/images/'.length)
    try { id = decodeURIComponent(id) } catch { /* 保持原样，查不到就是 404 */ }
    if (method === 'DELETE') {
      if (!run('DELETE FROM images WHERE id = ? AND owner_id = ?', id, me.id).changes) {
        fail(404, 'not_found')
      }
      return send(res, 200, { deleted: true })
    }
    // 只能读自己的图；别人的和不存在的一律 404，不透露是否存在
    const row = get('SELECT mime, data FROM images WHERE id = ? AND owner_id = ?', id, me.id)
    if (!row) fail(404, 'not_found')
    const data = Buffer.from(row.data)
    res.writeHead(200, {
      'Content-Type': row.mime,
      'Content-Length': data.length,
      'X-Content-Type-Options': 'nosniff',
      // 图片内容不可变，按 ID 长期缓存；private 表示只许本人浏览器缓存
      'Cache-Control': 'private, max-age=31536000, immutable',
    })
    return res.end(data)
  }
  if (path === '/api/ai/config') {
    if (me.role !== 'admin') fail(403, 'admin_only')
    if (method === 'POST') {
      if (!saveAiConfig(await readJson(req))) fail(400, 'bad_ai_config')
      return send(res, 200)
    }
    const c = aiConfig()
    return send(res, 200, { baseUrl: c?.baseUrl ?? '', model: c?.model ?? '', protocol: c?.protocol ?? 'auto', hasKey: !!c?.apiKey })
  }
  if ((path === '/api/ai/models' || path === '/api/ai/test') && method === 'POST') {
    if (me.role !== 'admin') fail(403, 'admin_only')
    const config = resolveAi(await readJson(req))
    const testing = path === '/api/ai/test'
    if (!config || (testing && !config.model)) fail(400, 'bad_ai_config')
    const started = Date.now()
    let result
    try {
      result = testing
        ? { text: (await askAi(config, '你在做连接测试，请用一句话回复。', [{ role: 'user', content: '你好' }], { maxTokens: 64, timeout: 25_000 })).slice(0, 200) }
        : { models: await listModels(config) }
    } catch (e) {
      console.error('AI 检测失败:', e.message)
      fail(502, 'ai_failed')
    }
    return send(res, 200, { ...result, ms: Date.now() - started })
  }
  if (path === '/api/ai/chat' && method === 'POST') {
    const { system, messages, stream } = await readJson(req, 512 * 1024)
    const valid = typeof system === 'string' && Array.isArray(messages) && messages.length > 0 &&
      messages.every((m) => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')
    if (!valid) fail(400, 'bad_value')
    const config = aiConfig()
    if (!config) fail(400, 'ai_not_configured')
    if (stream === true) return streamChat(res, config, system, messages)
    let text
    try { text = await askAi(config, system, messages) } catch (e) {
      console.error('AI 请求失败:', e.message)
      fail(502, 'ai_failed')
    }
    return send(res, 200, { text })
  }
  if (path === '/api/sessions' && method === 'GET') {
    return send(res, 200, all(`SELECT id, device, last_seen_at AS lastSeenAt, id = ? AS current
      FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC`,
    me.sessionId, me.id, Date.now()))
  }
  if (path.startsWith('/api/sessions/') && method === 'DELETE') {
    const id = path.slice('/api/sessions/'.length)
    if (run('DELETE FROM sessions WHERE id = ? AND user_id = ?', id, me.id).changes) {
      kick((c) => c.sessionId === id)
    }
    return send(res, 200)
  }
  if (path.startsWith('/api/admin/')) return admin(req, res, me, path)
  fail(404, 'not_found')
}

export async function handleHttp(req, res) {
  // 客户端中途断开时 req/res 会 emit error，没人监听就会把进程打崩
  req.on('error', () => {})
  res.on('error', () => {})
  const origin = req.headers.origin
  if (NATIVE_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE')
    res.setHeader('Vary', 'Origin')
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
  try {
    await route(req, res)
  } catch (error) {
    // 客户端已断开（上传中途取消等）不是服务端错误，不打日志也不用回响应。
    // 注意不能用 req.destroyed 判断：请求体读完后它本来就是 true，
    // 那样所有读完 body 才抛的错误（413/415 等）都会不回响应、把客户端挂死。
    if (res.destroyed || res.writableEnded) return
    if (!(error instanceof HttpError)) console.error(error)
    try {
      if (!res.headersSent) send(res, error.status || 500, { error: error.code && error.status ? error.code : 'server_error' })
      else res.destroy() // 响应头已发出去，只能断开，不能让连接挂着
    } catch {
      res.destroy()
    }
  }
}
