import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, existsSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'

export const dbPath = process.env.DB_PATH || 'db.sqlite'
// 首次部署时目录可能还不存在，先建好，避免直接崩在打开数据库上
if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })

// 有待导入的数据库：先另存当前库，再换上新库
if (existsSync(`${dbPath}.import`)) {
  if (existsSync(dbPath)) {
    const old = new DatabaseSync(dbPath)
    old.exec(`VACUUM INTO '${`${dbPath}.before-import-${Date.now()}`.replaceAll("'", "''")}'`)
    old.close()
  }
  for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
  renameSync(`${dbPath}.import`, dbPath)
}

export const db = new DatabaseSync(dbPath)

db.exec(`
  PRAGMA journal_mode = WAL;
  -- 笔记是用户数据，宁可慢一点也要断电不丢已提交的事务（WAL 默认 NORMAL 会丢）
  PRAGMA synchronous = FULL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','user')),
    disabled INTEGER NOT NULL DEFAULT 0,
    must_change INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS docs (
    name TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS docs_owner ON docs(owner_id);
  CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS images_owner ON images(owner_id);
  CREATE TABLE IF NOT EXISTS deleted_docs (
    name TEXT PRIMARY KEY,
    deleted_at INTEGER NOT NULL
  );
`)

export const get = (sql, ...args) => db.prepare(sql).get(...args)
export const all = (sql, ...args) => db.prepare(sql).all(...args)
export const run = (sql, ...args) => db.prepare(sql).run(...args)
