// Tiptap / ProseMirror JSON 转 Markdown。纯函数，不依赖 tiptap 类型。

export interface MdMark {
  type: string
  attrs?: Record<string, unknown>
}

export interface MdNode {
  type: string
  attrs?: Record<string, unknown>
  content?: MdNode[]
  text?: string
  marks?: MdMark[]
}

function escapeText(text: string): string {
  return text.replace(/([\\`*_[\]])/g, '\\$1')
}

function escapeAlt(text: string): string {
  return text.replace(/([\\[\]])/g, '\\$1').replace(/\s+/g, ' ').trim()
}

function codeSpan(text: string): string {
  // 选比内容里最长反引号串多一个的围栏
  let longest = 0
  let run = 0
  for (const ch of text) {
    run = ch === '`' ? run + 1 : 0
    if (run > longest) longest = run
  }
  const fence = '`'.repeat(longest + 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

function applyMarks(text: string, marks: MdMark[] | undefined): string {
  if (!text) return ''
  const list = marks ?? []
  const has = (type: string) => list.some((m) => m.type === type)
  // 首尾空白放到标记外，避免 ** 文字 ** 失效
  const lead = text.match(/^\s*/)?.[0] ?? ''
  const trail = text.match(/\s*$/)?.[0] ?? ''
  const core = text.slice(lead.length, text.length - trail.length || undefined)
  if (!core) return text
  let out = has('code') ? codeSpan(core) : escapeText(core)
  if (has('strike')) out = `~~${out}~~`
  if (has('italic') || has('em')) out = `*${out}*`
  if (has('bold') || has('strong')) out = `**${out}**`
  const link = list.find((m) => m.type === 'link')
  const href = link?.attrs?.href
  if (typeof href === 'string' && href) {
    out = `[${out}](${href.replace(/ /g, '%20').replace(/\)/g, '%29')})`
  }
  return lead + out + trail
}

function inline(node: MdNode): string {
  if (node.type === 'text') return applyMarks(node.text ?? '', node.marks)
  if (node.type === 'hardBreak') return '  \n'
  if (node.type === 'image') return imageMarkdown(node)
  return (node.content ?? []).map(inline).join('')
}

function inlineChildren(node: MdNode): string {
  return (node.content ?? []).map(inline).join('')
}

function imageMarkdown(node: MdNode): string {
  const attrs = node.attrs ?? {}
  const id = attrs.imageId ?? attrs.id
  const alt = escapeAlt(typeof attrs.alt === 'string' ? attrs.alt : '')
  if (typeof id === 'string' && id) return `![${alt}](image:${id})`
  const src = attrs.src
  if (typeof src === 'string' && src) return `![${alt}](${src})`
  return alt ? `![${alt}]()` : ''
}

/** 列表项：第一段跟标记同行，其余块（嵌套列表等）缩进 */
function listItemLines(node: MdNode, marker: string): string[] {
  const blocks = (node.content ?? []).map(block).filter((s) => s !== '')
  if (blocks.length === 0) return [marker.trimEnd()]
  const indent = ' '.repeat(marker.length)
  const lines: string[] = []
  blocks.forEach((text, index) => {
    const blockLines = text.split('\n')
    blockLines.forEach((line, i) => {
      if (index === 0 && i === 0) lines.push(marker + line)
      else lines.push(line ? indent + line : '')
    })
  })
  return lines
}

function listMarkdown(node: MdNode): string {
  const items = (node.content ?? []).filter(
    (child) => child.type === 'listItem' || child.type === 'taskItem',
  )
  const start = typeof node.attrs?.start === 'number' ? node.attrs.start : 1
  const lines: string[] = []
  items.forEach((item, index) => {
    let marker: string
    if (item.type === 'taskItem' || node.type === 'taskList') {
      const checked = item.attrs?.checked === true || item.attrs?.checked === 'true'
      marker = `- [${checked ? 'x' : ' '}] `
    } else if (node.type === 'orderedList') {
      marker = `${start + index}. `
    } else {
      marker = '- '
    }
    lines.push(...listItemLines(item, marker))
  })
  return lines.join('\n')
}

/** 表格单元格：块内容压成一行，多段用 <br> 连接，| 转义避免破坏列结构 */
function cellMarkdown(cell: MdNode): string {
  const parts = (cell.content ?? [])
    .map((child) => (child.type === 'paragraph' || child.type === 'heading'
      ? inlineChildren(child).trim()
      : block(child).trim()))
    .filter((s) => s !== '')
  const text = parts.length ? parts.join('<br>') : inlineChildren(cell).trim()
  return text.replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|')
}

function tableMarkdown(node: MdNode): string {
  const rows = (node.content ?? []).filter((child) => child.type === 'tableRow')
  if (rows.length === 0) return ''
  const grid = rows.map((row) => {
    const cells: string[] = []
    for (const cell of row.content ?? []) {
      if (cell.type !== 'tableCell' && cell.type !== 'tableHeader') continue
      cells.push(cellMarkdown(cell))
      // 合并单元格（colspan>1）用空单元格补齐列数；rowspan 无法在 GFM 表达，按普通单元格导出
      const span = Number(cell.attrs?.colspan)
      if (Number.isFinite(span) && span > 1) {
        for (let i = 1; i < Math.min(Math.floor(span), 32); i++) cells.push('')
      }
    }
    return cells
  })
  const cols = Math.max(1, ...grid.map((cells) => cells.length))
  const pad = (cells: string[]) => {
    const out = cells.slice(0, cols)
    while (out.length < cols) out.push('')
    return `| ${out.join(' | ')} |`
  }
  const firstRow = rows[0]
  const hasHeader = (firstRow.content ?? []).some((cell) => cell.type === 'tableHeader')
  const lines: string[] = []
  // 列对齐取首行单元格的设置，用 GFM 的冒号语法表示
  const marks: string[] = []
  for (const cell of firstRow.content ?? []) {
    const align = cell.attrs?.align
    marks.push(align === 'center' ? ':---:' : align === 'right' ? '---:' : '---')
  }
  const divider = `| ${Array.from({ length: cols }, (_, i) => marks[i] ?? '---').join(' | ')} |`
  if (hasHeader) {
    lines.push(pad(grid[0]))
    lines.push(divider)
    for (const cells of grid.slice(1)) lines.push(pad(cells))
  } else {
    // 无表头时补空表头，全部行作数据行，避免第一行被误当表头
    lines.push(pad([]))
    lines.push(divider)
    for (const cells of grid) lines.push(pad(cells))
  }
  return lines.join('\n')
}

function block(node: MdNode): string {
  switch (node.type) {
    case 'doc':
      return (node.content ?? []).map(block).filter((s) => s !== '').join('\n\n')
    case 'paragraph':
      return inlineChildren(node).trim()
    case 'heading': {
      const raw = Number(node.attrs?.level)
      const level = raw >= 1 && raw <= 6 ? Math.floor(raw) : 2
      const text = inlineChildren(node).trim()
      return text ? `${'#'.repeat(level)} ${text}` : ''
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listMarkdown(node)
    case 'listItem':
    case 'taskItem':
      return listItemLines(node, '- ').join('\n')
    case 'blockquote': {
      const inner = (node.content ?? []).map(block).filter((s) => s !== '').join('\n\n')
      if (!inner) return ''
      return inner.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')
    }
    case 'codeBlock': {
      const language = typeof node.attrs?.language === 'string' ? node.attrs.language : ''
      const text = (node.content ?? []).map((child) => child.text ?? inline(child)).join('')
      // 围栏要比内容里最长的 ``` 串更长
      let fence = '```'
      while (text.includes(fence)) fence += '`'
      return `${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}`
    }
    case 'table':
      return tableMarkdown(node)
    case 'tableRow':
    case 'tableCell':
    case 'tableHeader':
      // 表格外的孤立行/单元格（异常数据）按文本兜底
      return inlineChildren(node).trim()
    case 'horizontalRule':
      return '---'
    case 'image':
      return imageMarkdown(node)
    case 'hardBreak':
      return ''
    default:
      // 未知节点：有子块按块拼，只有文本按行内处理
      if (node.content && node.content.some((child) => child.type !== 'text')) {
        return node.content.map(block).filter((s) => s !== '').join('\n\n')
      }
      return inlineChildren(node).trim()
  }
}

/**
 * Tiptap JSON 转 Markdown。title 非空时作为一级标题放在最前面。
 * 结果非空时以换行结尾。
 */
export function jsonToMarkdown(json: MdNode | null | undefined, title?: string): string {
  const parts: string[] = []
  const heading = (title ?? '').trim()
  if (heading) parts.push(`# ${heading}`)
  if (json) {
    const body = block(json.type === 'doc' ? json : { type: 'doc', content: [json] })
    if (body) parts.push(body)
  }
  return parts.length ? parts.join('\n\n') + '\n' : ''
}

/** 触发浏览器下载文本文件 */
export function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
