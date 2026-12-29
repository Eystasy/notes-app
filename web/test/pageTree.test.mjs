import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTree, byOrder, cascadeDeleteTargets, purgePlan, readInfo, restoreTargets,
} from '../src/lib/pageTree.ts'
import { filterSlashItems, matchSlashTrigger } from '../src/lib/slashItems.ts'

const page = (id, extra = {}) => ({
  id, title: id, createdAt: 0, deletedAt: null, parentId: null, order: 0, updatedAt: null, ...extra,
})
const infos = (...pages) => new Map(pages.map((p) => [p.id, p]))

test('readInfo: 旧数据缺字段与异常类型兜底', () => {
  const meta = new Map([['createdAt', 100]])
  const info = readInfo('a', { get: (k) => meta.get(k) })
  assert.equal(info.parentId, null)
  assert.equal(info.order, 100) // 无 order 用 createdAt
  assert.equal(info.deletedAt, null)
  const bad = readInfo('b', { get: () => 'x' })
  assert.equal(bad.createdAt, 0)
  assert.equal(bad.title, 'x') // 字符串标题原样保留
  assert.equal(bad.order, 0)
})

test('byOrder: order → createdAt → id 确定排序', () => {
  const list = [page('b', { order: 1 }), page('a', { order: 1 }), page('c', { order: 0 })]
  assert.deepEqual([...list].sort(byOrder).map((p) => p.id), ['c', 'a', 'b'])
})

test('buildTree: 父子成环断边，环上页面只出现一次', () => {
  const tree = buildTree(infos(
    page('a', { parentId: 'b' }),
    page('b', { parentId: 'a' }),
    page('c', { parentId: 'a' }),
  ))
  assert.deepEqual(tree.roots.map((p) => p.id), ['a']) // id 最小者断边为根
  assert.deepEqual(tree.orderedAlive.map((p) => p.id).sort(), ['a', 'b', 'c'])
  assert.equal(new Set(tree.orderedAlive.map((p) => p.id)).size, 3)
  assert.deepEqual(tree.ancestorsOf(tree.infos.get('b')).map((p) => p.id), ['a'])
})

test('buildTree: 自引用与父页已删除按顶层显示', () => {
  const tree = buildTree(infos(
    page('self', { parentId: 'self' }),
    page('gone', { deletedAt: 10 }),
    page('kid', { parentId: 'gone' }),
    page('orphan', { parentId: 'missing' }),
  ))
  assert.deepEqual(tree.roots.map((p) => p.id).sort(), ['kid', 'orphan', 'self'])
})

test('buildTree: 已删除成环时回收站仍能列出根', () => {
  const tree = buildTree(infos(
    page('a', { parentId: 'b', deletedAt: 10 }),
    page('b', { parentId: 'a', deletedAt: 10 }),
  ))
  assert.equal(tree.trashRoots.length, 1)
})

test('回收站一致性: 单独删除的子页不被级联覆盖、恢复父页不连带恢复', () => {
  const tree = buildTree(infos(
    page('parent'),
    page('kid-old', { parentId: 'parent', deletedAt: 5 }), // 先前单独删除
    page('kid', { parentId: 'parent' }),
  ))
  assert.deepEqual(cascadeDeleteTargets(tree, 'parent').map((p) => p.id).sort(), ['kid', 'parent'])

  const after = buildTree(infos(
    page('parent', { deletedAt: 100 }),
    page('kid-old', { parentId: 'parent', deletedAt: 5 }),
    page('kid', { parentId: 'parent', deletedAt: 100 }),
  ))
  assert.deepEqual(restoreTargets(after, 'parent').map((p) => p.id).sort(), ['kid', 'parent'])
})

test('purgePlan: 子树里未删除页面摘到顶层而非彻底删除', () => {
  const tree = buildTree(infos(
    page('parent', { deletedAt: 10 }),
    page('kid-deleted', { parentId: 'parent', deletedAt: 10 }),
    page('kid-alive', { parentId: 'parent' }),
  ))
  const plan = purgePlan(tree, 'parent')
  assert.deepEqual(plan.purge.map((p) => p.id).sort(), ['kid-deleted', 'parent'])
  assert.deepEqual(plan.detach.map((p) => p.id), ['kid-alive'])
})

test('slash: 触发匹配与过滤', () => {
  assert.deepEqual(matchSlashTrigger('/'), { query: '', slashIndex: 0 })
  assert.deepEqual(matchSlashTrigger('/标题'), { query: '标题', slashIndex: 0 })
  assert.deepEqual(matchSlashTrigger('你好 /tab'), { query: 'tab', slashIndex: 3 })
  assert.deepEqual(matchSlashTrigger('、'), { query: '', slashIndex: 0 }) // 中文输入法
  assert.equal(matchSlashTrigger('苹果、香蕉'), null) // 正常顿号不触发
  assert.equal(matchSlashTrigger('a/b'), null) // 词中斜杠不触发
  assert.equal(matchSlashTrigger('没有斜杠'), null)
  assert.equal(matchSlashTrigger('/表 格'), null) // 过滤词含空白后不再匹配
  assert.equal(filterSlashItems('').length, 13)
  assert.deepEqual(filterSlashItems('表格').map((i) => i.action), ['table'])
  assert.deepEqual(filterSlashItems('todo').map((i) => i.action), ['task'])
  assert.deepEqual(filterSlashItems('不存在的东西'), [])
})
