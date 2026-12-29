import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countChars, createSpeedMeter } from '../src/lib/textStats.ts'

const text = (value) => ({ isText: true, text: value, forEach() {} })
const block = (...children) => ({ forEach: (fn) => children.forEach(fn) })

test('字数忽略空白，嵌套累加', () => {
  assert.equal(countChars(block(block(text('你 好\n ab')), block(text(' c ')))), 5)
})

test('没改过的块不重新遍历', () => {
  let visits = 0
  const same = { forEach: (fn) => { visits += 1; fn(text('abc')) } }
  assert.equal(countChars(block(same)), 3)
  assert.equal(countChars(block(same, block(text('d')))), 4)
  assert.equal(visits, 1)
})

test('速度：10 秒窗口，忽略粘贴和删除，停下后归零', () => {
  const meter = createSpeedMeter()
  meter.add(5, 0)
  meter.add(5, 1000)
  meter.add(5000, 2000)
  meter.add(-3, 2000)
  assert.equal(meter.read(2000), 60)
  assert.equal(meter.read(20_000), 0)
})
