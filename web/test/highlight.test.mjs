import { test } from 'node:test'
import assert from 'node:assert/strict'
import { highlight } from '../src/lib/highlight.ts'

const parts = (code, lang) => highlight(code, lang).map((t) => `${t.type}:${code.slice(t.from, t.to)}`)

test('highlight: Python 函数、字符串、中文行', () => {
  assert.deepEqual(parts('代码块也挺好\nprint("hello world!")', 'python'),
    ['function:print', 'punct:(', 'string:"hello world!"', 'punct:)'])
})
test('highlight: 注释和别名', () => {
  assert.ok(parts('const a = 1 // x', 'js').includes('comment:// x'))
  assert.ok(parts('echo a#b # c', 'sh').includes('comment:# c'))
  assert.ok(parts('SELECT 1 -- n', 'sql').includes('keyword:SELECT'))
})
test('highlight: 纯文本和未知语言不着色', () => {
  assert.deepEqual(highlight('if (1)', ''), [])
  assert.deepEqual(highlight('if (1)', 'brainfuck'), [])
})
test('highlight: 所有语言的区间有序且不越界', () => {
  const code = '<a b="1">\n# x // y /* z\n"未闭合 \'a $x 0x1F `t\n+ - @@ {key: fn(1.5)}'
  const langs = 'bash c csharp cpp css dart diff dockerfile go graphql html ini java javascript json kotlin lua makefile markdown nginx php powershell python r ruby rust scala sql swift toml typescript xml yaml'.split(' ')
  for (const lang of langs) {
    let end = 0
    for (const t of highlight(code, lang)) {
      assert.ok(t.from >= end && t.to > t.from && t.to <= code.length, lang)
      end = t.to
    }
  }
})

test('highlight: 常见写法补全', () => {
  const has = (code, lang, token) => assert.ok(parts(code, lang).includes(token), `${lang} ${token}: ${parts(code, lang)}`)
  has('Function A { If ($x) {} }', 'powershell', 'keyword:Function')
  has('from node:24', 'dockerfile', 'keyword:from')
  assert.ok(!parts('RUN pnpm run build', 'dockerfile').includes('keyword:run'))
  has('#include <stdio.h>', 'c', 'keyword:#include')
  has('<script>const a = 1</script>', 'html', 'keyword:const')
  has('<style>a { color: red }</style>', 'html', 'property:color')
  has('<script>x</script><b>', 'html', 'keyword:<b')
  has('my-key: http://a', 'yaml', 'property:my-key')
  assert.ok(!parts('url: http://a', 'yaml').includes('property:http'))
  has('my-name = 1', 'toml', 'property:my-name')
  has('- a **b** `c`', 'markdown', 'string:`c`')
  has('```py\ndef f(): pass\n```', 'markdown', 'keyword:def')
  has('app: main.o\n\t$(CC) -o app', 'makefile', 'variable:$(CC)')
  has('app: main.o', 'makefile', 'function:app')
  has('pnpm add -D electron', 'bash', 'function:pnpm')
  has('pnpm add -D electron', 'bash', 'property:-D')
  has('@app.route("/")\ndef f(): pass', 'python', 'function:@app.route')
})
