import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import * as Y from 'yjs'
import { jsonToMarkdown } from '../src/lib/markdown.ts'

// docText.ts 里是无扩展名 import（Vite/tsc 风格），Node 需要补 .ts 才能解析
register(
  'data:text/javascript,' + encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      try {
        return await next(specifier, context)
      } catch (error) {
        if (specifier.startsWith('./') || specifier.startsWith('../')) {
          return next(specifier + '.ts', context)
        }
        throw error
      }
    }
  `),
)
const { extractText, docToMarkdown } = await import('../src/lib/docText.ts')

const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) })
const para = (...content) => ({ type: 'paragraph', content })
const doc = (...content) => ({ type: 'doc', content })

test('jsonToMarkdown: 标题参数与段落', () => {
  assert.equal(
    jsonToMarkdown(doc(para(text('你好'))), '我的页面'),
    '# 我的页面\n\n你好\n',
  )
  assert.equal(jsonToMarkdown(doc(para(text('你好')))), '你好\n')
  assert.equal(jsonToMarkdown(doc(), ''), '')
  assert.equal(jsonToMarkdown(null, '只有标题'), '# 只有标题\n')
})

test('jsonToMarkdown: heading 与 marks', () => {
  const json = doc(
    { type: 'heading', attrs: { level: 2 }, content: [text('小节')] },
    para(
      text('粗', [{ type: 'bold' }]),
      text('斜', [{ type: 'italic' }]),
      text('删', [{ type: 'strike' }]),
      text('code', [{ type: 'code' }]),
      text('链接', [{ type: 'link', attrs: { href: 'https://example.com/a b' } }]),
      text(' 粗斜 ', [{ type: 'bold' }, { type: 'italic' }]),
    ),
  )
  assert.equal(
    jsonToMarkdown(json),
    '## 小节\n\n**粗***斜*~~删~~`code`[链接](https://example.com/a%20b) ***粗斜***\n',
  )
})

test('jsonToMarkdown: 无序/有序/待办列表与嵌套', () => {
  const json = doc(
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [para(text('甲'))] },
        {
          type: 'listItem',
          content: [
            para(text('乙')),
            {
              type: 'bulletList',
              content: [{ type: 'listItem', content: [para(text('乙一'))] }],
            },
          ],
        },
      ],
    },
    {
      type: 'orderedList',
      attrs: { start: 3 },
      content: [
        { type: 'listItem', content: [para(text('三'))] },
        { type: 'listItem', content: [para(text('四'))] },
      ],
    },
    {
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { checked: true }, content: [para(text('做完'))] },
        { type: 'taskItem', attrs: { checked: false }, content: [para(text('待做'))] },
      ],
    },
  )
  assert.equal(
    jsonToMarkdown(json),
    '- 甲\n- 乙\n  - 乙一\n\n3. 三\n4. 四\n\n- [x] 做完\n- [ ] 待做\n',
  )
})

test('jsonToMarkdown: 引用、代码块、分隔线、图片', () => {
  const json = doc(
    { type: 'blockquote', content: [para(text('引文')), para(text('第二段'))] },
    { type: 'codeBlock', attrs: { language: 'js' }, content: [text('const a = 1\n')] },
    { type: 'horizontalRule' },
    { type: 'image', attrs: { imageId: 'img-1', alt: '猫' } },
  )
  assert.equal(
    jsonToMarkdown(json),
    '> 引文\n>\n> 第二段\n\n```js\nconst a = 1\n```\n\n---\n\n![猫](image:img-1)\n',
  )
})

test('jsonToMarkdown: 转义与空段落', () => {
  const json = doc(para(), para(text('a_b [x] *y*')), para())
  assert.equal(jsonToMarkdown(json), 'a\\_b \\[x\\] \\*y\\*\n')
})

function element(name, attrs, children) {
  const el = new Y.XmlElement(name)
  for (const [key, value] of Object.entries(attrs ?? {})) el.setAttribute(key, value)
  if (children?.length) el.insert(0, children)
  return el
}

function xmlText(parts) {
  // 和 y-tiptap 一样用 applyDelta 写 marks（insert 会继承前一段格式）
  const node = new Y.XmlText()
  node.applyDelta(parts.map(([insert, attributes]) =>
    attributes ? { insert, attributes } : { insert }))
  return node
}

function buildDoc() {
  const ydoc = new Y.Doc()
  const fragment = ydoc.getXmlFragment('default')
  fragment.insert(0, [
    element('heading', { level: 2 }, [xmlText([['标题二']])]),
    element('paragraph', null, [xmlText([
      ['普通'],
      ['粗体', { bold: {} }],
      ['和'],
      ['链接', { link: { href: 'https://example.com' } }],
      ['代码', { code: {} }],
    ])]),
    element('taskList', null, [
      element('taskItem', { checked: true }, [
        element('paragraph', null, [xmlText([['已完成']])]),
      ]),
      element('taskItem', { checked: false }, [
        element('paragraph', null, [xmlText([['未完成']])]),
      ]),
    ]),
    element('image', { imageId: 'abc123', alt: '风景' }),
    element('blockquote', null, [
      element('paragraph', null, [xmlText([['引用一句']])]),
    ]),
    element('codeBlock', { language: 'py' }, [xmlText([['print(1)']])]),
    element('horizontalRule'),
  ])
  return ydoc
}

test('docToMarkdown: Y.Doc 全节点', () => {
  assert.equal(
    docToMarkdown(buildDoc(), '页面名'),
    '# 页面名\n\n## 标题二\n\n普通**粗体**和[链接](https://example.com)`代码`\n\n'
      + '- [x] 已完成\n- [ ] 未完成\n\n![风景](image:abc123)\n\n> 引用一句\n\n'
      + '```py\nprint(1)\n```\n\n---\n',
  )
})

test('extractText: 纯文本按块换行', () => {
  assert.equal(
    extractText(buildDoc()),
    '标题二\n普通粗体和链接代码\n已完成\n未完成\n风景\n引用一句\nprint(1)',
  )
})

test('docText: 空文档', () => {
  const ydoc = new Y.Doc()
  assert.equal(extractText(ydoc), '')
  assert.equal(docToMarkdown(ydoc, ''), '')
  assert.equal(docToMarkdown(ydoc, '空页'), '# 空页\n')
})

test('docText: 嵌套列表与斜体删除线', () => {
  const ydoc = new Y.Doc()
  ydoc.getXmlFragment('default').insert(0, [
    element('bulletList', null, [
      element('listItem', null, [
        element('paragraph', null, [xmlText([
          ['外层', { italic: {} }],
          ['划掉', { strike: {} }],
        ])]),
        element('orderedList', null, [
          element('listItem', null, [
            element('paragraph', null, [xmlText([['内层']])]),
          ]),
        ]),
      ]),
    ]),
  ])
  assert.equal(docToMarkdown(ydoc, ''), '- *外层*~~划掉~~\n  1. 内层\n')
  assert.equal(extractText(ydoc), '外层划掉\n内层')
})

const cell = (value, header = false) => ({
  type: header ? 'tableHeader' : 'tableCell',
  content: [para(text(value))],
})
const row = (...cells) => ({ type: 'tableRow', content: cells })

test('jsonToMarkdown: 表格带表头、转义竖线、补齐列数', () => {
  const json = doc({
    type: 'table',
    content: [
      row(cell('名称', true), cell('数量', true)),
      row(cell('苹果|梨'), cell('3')),
      row(cell('只有一列')),
    ],
  })
  assert.equal(
    jsonToMarkdown(json),
    '| 名称 | 数量 |\n| --- | --- |\n| 苹果\\|梨 | 3 |\n| 只有一列 |  |\n',
  )
})

test('jsonToMarkdown: 无表头表格补空表头，单元格多段用 <br>', () => {
  const json = doc({
    type: 'table',
    content: [
      row(
        { type: 'tableCell', content: [para(text('第一段')), para(text('第二段'))] },
        cell('乙'),
      ),
    ],
  })
  assert.equal(
    jsonToMarkdown(json),
    '|  |  |\n| --- | --- |\n| 第一段<br>第二段 | 乙 |\n',
  )
})

test('docText: 表格 Markdown 导出与搜索文本包含单元格', () => {
  const ydoc = new Y.Doc()
  ydoc.getXmlFragment('default').insert(0, [
    element('paragraph', null, [xmlText([['购物清单']])]),
    element('table', null, [
      element('tableRow', null, [
        element('tableHeader', null, [element('paragraph', null, [xmlText([['物品']])])]),
        element('tableHeader', null, [element('paragraph', null, [xmlText([['数量']])])]),
      ]),
      element('tableRow', null, [
        element('tableCell', null, [element('paragraph', null, [xmlText([['牛奶']])])]),
        element('tableCell', null, [element('paragraph', null, [xmlText([['两盒']])])]),
      ]),
    ]),
  ])
  assert.equal(
    docToMarkdown(ydoc, ''),
    '购物清单\n\n| 物品 | 数量 |\n| --- | --- |\n| 牛奶 | 两盒 |\n',
  )
  const plain = extractText(ydoc)
  assert.ok(plain.includes('牛奶'))
  assert.ok(plain.includes('两盒'))
})

test('jsonToMarkdown: 表格列对齐', () => {
  const cell = (value, align) => ({ type: 'tableHeader', attrs: { align }, content: [para(text(value))] })
  const table = { type: 'table', content: [{ type: 'tableRow', content: [cell('甲', null), cell('乙', 'center'), cell('丙', 'right')] }] }
  assert.match(jsonToMarkdown(doc(table)), /\| --- \| :---: \| ---: \|/)
})
