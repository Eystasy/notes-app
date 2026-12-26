// deploy/backup.sh 与 restore.sh 的自动化测试：临时目录、路径含空格与单引号。
// 需要 sqlite3 命令（与生产环境一致）；没有则整组跳过。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, writeFile, readdir, utimes, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const execFileAsync = promisify(execFile)
const deployDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deploy')
const hasSqlite3 = spawnSync('sqlite3', ['--version']).status === 0

let root
let dbPath
let backupDir

function makeDb(path, rows) {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)')
  const insert = db.prepare('INSERT INTO notes VALUES (?,?)')
  for (const [id, body] of rows) insert.run(id, body)
  db.close()
}

function readRows(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  const rows = db.prepare('SELECT id, body FROM notes ORDER BY id').all()
  const integrity = db.prepare('PRAGMA integrity_check').get()
  db.close()
  return { rows: rows.map((r) => [r.id, r.body]), integrity: Object.values(integrity)[0] }
}

const runScript = (script, args, env) =>
  execFileAsync('bash', [join(deployDir, script), ...args],
    { env: { ...process.env, ...env } })

before(async () => {
  if (!hasSqlite3) return
  root = await mkdtemp(join(tmpdir(), 'notes-deploy-test-'))
  // 路径故意带空格和单引号，覆盖 shell 与 sqlite 字符串转义
  dbPath = join(root, "data dir's", 'db.sqlite')
  backupDir = join(root, "back up's")
  await import('node:fs/promises').then((fs) => fs.mkdir(dirname(dbPath), { recursive: true }))
  makeDb(dbPath, [[1, '第一条'], [2, '第二条']])
})

after(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

test('backup.sh 在含空格与单引号的路径下备份成功且完整', { skip: !hasSqlite3 }, async () => {
  const { stdout } = await runScript('backup.sh', [], { DB_PATH: dbPath, BACKUP_DIR: backupDir })
  assert.match(stdout, /备份完成/)
  const files = (await readdir(backupDir)).filter((f) => f.endsWith('.sqlite'))
  assert.equal(files.length, 1)
  assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.sqlite$/)
  const backup = join(backupDir, files[0])
  assert.equal((await stat(backup)).mode & 0o777, 0o600)
  const { rows, integrity } = readRows(backup)
  assert.equal(integrity, 'ok')
  assert.deepEqual(rows, [[1, '第一条'], [2, '第二条']])
})

test('backup.sh 源库不存在时失败且不生成假备份', { skip: !hasSqlite3 }, async () => {
  const missing = join(root, 'nope', 'db.sqlite')
  await assert.rejects(
    runScript('backup.sh', [], { DB_PATH: missing, BACKUP_DIR: join(root, 'b2') }),
    (error) => {
      assert.match(error.stderr, /数据库文件不存在/)
      return true
    })
  assert.equal(existsSync(missing), false) // 不能把空库建出来
})

test('backup.sh KEEP_DAYS 非法时失败；过期清理只删日期命名的备份', { skip: !hasSqlite3 }, async () => {
  await assert.rejects(
    runScript('backup.sh', [], { DB_PATH: dbPath, BACKUP_DIR: backupDir, KEEP_DAYS: 'abc' }),
    (error) => {
      assert.match(error.stderr, /KEEP_DAYS/)
      return true
    })

  const oldDate = join(backupDir, '2020-01-01.sqlite')
  const oldOther = join(backupDir, 'keepme.sqlite')
  await writeFile(oldDate, 'x')
  await writeFile(oldOther, 'x')
  const longAgo = new Date(Date.now() - 30 * 86400_000)
  await utimes(oldDate, longAgo, longAgo)
  await utimes(oldOther, longAgo, longAgo)
  await runScript('backup.sh', [], { DB_PATH: dbPath, BACKUP_DIR: backupDir, KEEP_DAYS: '14' })
  assert.equal(existsSync(oldDate), false)
  assert.equal(existsSync(oldOther), true)
})

test('restore.sh SERVICE=none 恢复到含空格路径，保留恢复前副本', { skip: !hasSqlite3 }, async () => {
  const files = (await readdir(backupDir)).filter((f) => /^\d{4}-/.test(f))
  const backup = join(backupDir, files[0])
  const target = join(root, 'restore dir', 'db.sqlite')
  await import('node:fs/promises').then((fs) => fs.mkdir(dirname(target), { recursive: true }))
  makeDb(target, [[9, '恢复前的数据']])

  const { stdout } = await runScript('restore.sh', [backup],
    { DB_PATH: target, SERVICE: 'none' })
  assert.match(stdout, /恢复完成/)
  const { rows, integrity } = readRows(target)
  assert.equal(integrity, 'ok')
  assert.deepEqual(rows, [[1, '第一条'], [2, '第二条']])

  const siblings = await readdir(dirname(target))
  const keep = siblings.find((f) => f.includes('.pre-restore-'))
  assert.ok(keep, '应保留恢复前副本')
  assert.deepEqual(readRows(join(dirname(target), keep)).rows, [[9, '恢复前的数据']])
})

test('restore.sh 损坏备份被拒绝且原库不变；同文件恢复被拒绝', { skip: !hasSqlite3 }, async () => {
  const target = join(root, 'restore dir', 'db.sqlite')
  const corrupt = join(root, 'corrupt.sqlite')
  await writeFile(corrupt, 'this is not a sqlite database at all, just text padding......')
  await assert.rejects(
    runScript('restore.sh', [corrupt], { DB_PATH: target, SERVICE: 'none' }),
    (error) => {
      assert.match(error.stderr, /备份文件损坏/)
      return true
    })
  assert.deepEqual(readRows(target).rows, [[1, '第一条'], [2, '第二条']])

  await assert.rejects(
    runScript('restore.sh', [target], { DB_PATH: target, SERVICE: 'none' }),
    (error) => {
      assert.match(error.stderr, /同一个文件/)
      return true
    })
})
