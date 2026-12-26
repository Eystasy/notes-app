// 登录令牌的安全存储与静态文件路径守卫。抽成独立模块是为了能脱离 Electron 单测。
//
// 回退行为（明确约定，不假装加密）：
// - 系统加密不可用，或 Linux 上 safeStorage 只能用 basic_text
//   （本质是明文混淆，不是加密）时，get 返回 null、set 返回 false，
//   绝不把令牌明文写进 notes-token.bin 冒充加密存储。
// - set 返回 false 后前端会回退到 Preferences（明文，见 web/src/lib/api.ts）。
//   Windows（DPAPI）与 macOS（钥匙串）上加密始终可用，不会走到回退。
const fs = require('fs')
const path = require('path')

function encryptionUsable(safeStorage) {
  if (!safeStorage.isEncryptionAvailable()) return false
  // getSelectedStorageBackend 仅 Linux 有；basic_text 表示没有真加密后端
  if (typeof safeStorage.getSelectedStorageBackend === 'function' &&
      safeStorage.getSelectedStorageBackend() === 'basic_text') return false
  return true
}

function createTokenStore({ safeStorage, file }) {
  return {
    get() {
      if (!encryptionUsable(safeStorage)) return null
      try {
        return safeStorage.decryptString(fs.readFileSync(file))
      } catch {
        return null // 文件不存在或已损坏，按没有令牌处理
      }
    },
    set(value) {
      if (typeof value !== 'string' || value === '') return false
      if (!encryptionUsable(safeStorage)) return false
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        // 先写临时文件再改名，崩溃/断电不会留下写一半的令牌文件
        const tmp = `${file}.tmp`
        fs.writeFileSync(tmp, safeStorage.encryptString(value), { mode: 0o600 })
        fs.renameSync(tmp, file)
        return true
      } catch {
        return false
      }
    },
    remove() {
      try { fs.unlinkSync(file) } catch { /* 本来就没有 */ }
      try { fs.unlinkSync(`${file}.tmp`) } catch { /* 同上 */ }
    },
  }
}

// 把 app://local 的路径映射到 web 根目录内的文件；越界（../ 等）返回 null。
// pathname 必须是已 decodeURIComponent 的结果。
function resolveInsideRoot(root, pathname) {
  const p = pathname === '/' ? '/index.html' : pathname
  const file = path.join(root, p)
  if (file !== root && !file.startsWith(root + path.sep)) return null
  return file
}

module.exports = { createTokenStore, resolveInsideRoot, encryptionUsable }
