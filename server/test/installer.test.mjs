// 一键安装脚本里的菜单函数：真实用 bash 跑一遍
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const script = readFileSync(new URL('../../deploy/install.sh', import.meta.url), 'utf8')
const fn = script.match(/^ask_choice\(\) \{[\s\S]*?^\}/m)[0]
const run = (input) => spawnSync('bash', ['-c', `set -Eeuo pipefail\n${fn}\nc=$(ask_choice 'pick: ' 0 1 2); printf '%s' "$c"`],
  { input, encoding: 'utf8', timeout: 5000 })
const skip = process.platform === 'win32'

test('接受有效选项', { skip }, () => {
  for (const value of ['0', '1', '2']) assert.equal(run(`${value}\n`).stdout, value)
})

test('无效输入提示后重试，结果里不混入提示文字', { skip }, () => {
  const result = run('9\n\n1 2\n2\n')
  assert.equal(result.stdout, '2')
  assert.match(result.stderr, /选项无效/)
})

test('输入结束时退出而不是死循环', { skip }, () => {
  const result = run('')
  assert.equal(result.signal, null)
  assert.notEqual(result.status, 0)
})
