// 桌面端令牌存储与路径守卫单测（脱离 Electron，注入假的 safeStorage）。
// 运行：node --test "desktop/test/*.test.mjs"（CI 里有对应步骤）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createTokenStore, resolveInsideRoot } = require('../token-store.js')

// 假加密：加前缀并反转，足够验证落盘的不是明文
const fakeStorage = (overrides = {}) => ({
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`enc:${[...s].reverse().join('')}`),
  decryptString: (buf) => {
    const text = buf.toString()
    if (!text.startsWith('enc:')) throw new Error('bad ciphertext')
    return [...text.slice(4)].reverse().join('')
  },
  ...overrides,
})

async function withStore(safeStorage, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'notes-token-test-'))
  const file = join(dir, 'userData', 'notes-token.bin')
  try {
    await fn(createTokenStore({ safeStorage, file }), file)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('加密可用时往返一致，落盘不是明文，权限 600，无临时文件残留', async () => {
  await withStore(fakeStorage(), async (store, file) => {
    assert.equal(store.get(), null)
    assert.equal(store.set('secret-token-123'), true)
    assert.equal(store.get(), 'secret-token-123')
    const onDisk = await readFile(file, 'utf8')
    assert.ok(!onDisk.includes('secret-token-123'))
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal(existsSync(`${file}.tmp`), false)
    store.remove()
    assert.equal(store.get(), null)
    assert.equal(existsSync(file), false)
  })
})

test('加密不可用时 set 返回 false 且绝不落盘', async () => {
  const storage = fakeStorage({ isEncryptionAvailable: () => false })
  await withStore(storage, async (store, file) => {
    assert.equal(store.set('secret-token-123'), false)
    assert.equal(existsSync(file), false)
    assert.equal(store.get(), null)
  })
})

test('Linux basic_text（假加密）按不可用处理，不明文落盘', async () => {
  const storage = fakeStorage({ getSelectedStorageBackend: () => 'basic_text' })
  await withStore(storage, async (store, file) => {
    assert.equal(store.set('secret-token-123'), false)
    assert.equal(existsSync(file), false)
    assert.equal(store.get(), null)
  })
})

test('Linux 真加密后端（gnome_libsecret）正常存取', async () => {
  const storage = fakeStorage({ getSelectedStorageBackend: () => 'gnome_libsecret' })
  await withStore(storage, async (store) => {
    assert.equal(store.set('tok'), true)
    assert.equal(store.get(), 'tok')
  })
})

test('令牌文件损坏时 get 返回 null；空值不写入', async () => {
  await withStore(fakeStorage(), async (store, file) => {
    assert.equal(store.set(''), false)
    assert.equal(store.set(null), false)
    assert.equal(existsSync(file), false)
    assert.equal(store.set('tok'), true)
    await writeFile(file, 'corrupted')
    assert.equal(store.get(), null)
  })
})

test('静态文件路径守卫：正常路径放行，越界拒绝', () => {
  const root = join(tmpdir(), 'notes-web-root')
  assert.equal(resolveInsideRoot(root, '/'), join(root, 'index.html'))
  assert.equal(resolveInsideRoot(root, '/index.html'), join(root, 'index.html'))
  assert.equal(resolveInsideRoot(root, '/assets/app.js'), join(root, 'assets', 'app.js'))
  assert.equal(resolveInsideRoot(root, '/../secret.txt'), null)
  assert.equal(resolveInsideRoot(root, '/assets/../../secret.txt'), null)
  assert.equal(resolveInsideRoot(root, '/..'), null)
})
