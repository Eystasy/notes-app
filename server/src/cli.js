import { randomUUID } from 'node:crypto'
import { get, run } from './db.js'
import { hashPassword, tempPassword } from './auth.js'

export async function cli(command, username) {
  if (command !== 'create-admin' && command !== 'reset-admin') {
    throw new Error('命令只有 create-admin 和 reset-admin，用法：server.mjs create-admin 用户名')
  }
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username || '')) {
    throw new Error('用户名为 3–32 位字母、数字或 _ . -')
  }
  const password = tempPassword()
  const user = get('SELECT id FROM users WHERE username = ?', username)
  if (command === 'create-admin') {
    if (user) throw new Error('用户名已存在')
    try {
      run(`INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?,?,?,'admin',?)`,
        randomUUID(), username, await hashPassword(password), Date.now())
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint')) throw new Error('用户名已存在')
      throw error
    }
  } else {
    if (!user) throw new Error('用户不存在')
    run(`UPDATE users SET password_hash = ?, role = 'admin', disabled = 0, must_change = 1 WHERE id = ?`,
      await hashPassword(password), user.id)
    run('DELETE FROM sessions WHERE user_id = ?', user.id)
  }
  console.log(`用户名：${username}\n临时密码：${password}\n首次登录后必须修改。`)
}
