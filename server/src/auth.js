import { scrypt, randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { get, run } from './db.js'

const scryptAsync = promisify(scrypt)
// 每次约占 32MB 内存；串行执行，避免并发登录把内存顶高
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
let queue = Promise.resolve()
function derive(password, salt) {
  const job = queue.then(() => scryptAsync(password, salt, 32, COST))
  queue = job.catch(() => {})
  return job
}

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await derive(password, salt)
  return `${salt.toString('base64')}:${key.toString('base64')}`
}

export async function verifyPassword(password, stored) {
  // 存量哈希损坏或格式不对时按密码错误处理，不能让 timingSafeEqual 抛错变成 500
  const parts = typeof stored === 'string' ? stored.split(':') : []
  if (parts.length !== 2) return false
  const [salt, key] = parts.map((s) => Buffer.from(s, 'base64'))
  if (salt.length === 0 || key.length !== 32) return false
  return timingSafeEqual(await derive(password, salt), key)
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex')
export const tempPassword = () => randomBytes(12).toString('base64url')

export const SESSION_MS = 30 * 24 * 3600 * 1000

export function createSession(userId, device) {
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  run('DELETE FROM sessions WHERE expires_at < ?', now)
  run('INSERT INTO sessions VALUES (?,?,?,?,?,?,?)',
    randomUUID(), sha256(token), userId, device, now, now, now + SESSION_MS)
  return token
}

const SESSION_SQL = `
  SELECT s.id AS sessionId, s.expires_at, s.last_seen_at, u.id, u.username,
         u.role, u.disabled, u.must_change, u.password_hash
  FROM sessions s JOIN users u ON u.id = s.user_id`

function check(row) {
  const now = Date.now()
  if (!row || row.expires_at < now) return null
  // 滑动续期，每小时最多写一次库
  if (now - row.last_seen_at > 3600_000) {
    // 续期时发现会话已被撤销（并发删除），本次请求也必须拒绝
    const { changes } = run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?',
      now, now + SESSION_MS, row.sessionId)
    if (!changes) return null
  }
  return row
}

export const userByToken = (token) =>
  token ? check(get(`${SESSION_SQL} WHERE s.token_hash = ?`, sha256(token))) : null

// WebSocket 用的短期票据：网页端的 HttpOnly Cookie 读不到，所以单独换一张
const tickets = new Map()

export function createTicket(sessionId) {
  const now = Date.now()
  for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k)
  const ticket = randomBytes(24).toString('base64url')
  tickets.set(ticket, { sessionId, exp: now + 60_000 })
  return ticket
}

export function userByTicket(ticket) {
  const t = tickets.get(ticket)
  if (!t || t.exp < Date.now()) return null
  return check(get(`${SESSION_SQL} WHERE s.id = ?`, t.sessionId))
}
