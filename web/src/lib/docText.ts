// 从 Y.Doc 的 XmlFragment('default') 提取纯文本 / Markdown（搜索与导出用）。
// 只用鸭子类型读 Y.XmlElement / Y.XmlText，不在运行时 import yjs，可直接单测。
import type * as Y from 'yjs'
import { jsonToMarkdown, type MdMark, type MdNode } from './markdown'

interface XmlTextLike {
  toDelta(): Array<{ insert?: unknown; attributes?: Record<string, unknown> }>
}

interface XmlElementLike {
  nodeName: string
  getAttributes(): Record<string, unknown>
  toArray(): unknown[]
}

function isXmlText(value: unknown): value is XmlTextLike {
  return !!value && typeof value === 'object'
    && typeof (value as XmlTextLike).toDelta === 'function'
    && !(value as XmlElementLike).nodeName
}

function isXmlElement(value: unknown): value is XmlElementLike {
  return !!value && typeof value === 'object'
    && typeof (value as XmlElementLike).nodeName === 'string'
    && typeof (value as XmlElementLike).toArray === 'function'
}

/** y-tiptap 给重叠 mark 的属性名加了 --哈希 后缀，去掉还原 mark 名 */
function markName(name: string): string {
  const match = name.match(/^(.*)--[A-Za-z0-9+/=]{8}$/)
  return match ? match[1] : name
}

function deltaToNodes(text: XmlTextLike): MdNode[] {
  const nodes: MdNode[] = []
  for (const part of text.toDelta()) {
    if (typeof part.insert !== 'string' || part.insert === '') continue
    const marks: MdMark[] = []
    const attributes = part.attributes ?? {}
    for (const key of Object.keys(attributes)) {
      const value = attributes[key]
      if (value === false || value === null || value === undefined) continue
      marks.push({
        type: markName(key),
        attrs: value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined,
      })
    }
    nodes.push({ type: 'text', text: part.insert, marks: marks.length ? marks : undefined })
  }
  return nodes
}

function elementToNode(element: XmlElementLike): MdNode {
  const content: MdNode[] = []
  for (const child of element.toArray()) {
    if (isXmlText(child)) content.push(...deltaToNodes(child))
    else if (isXmlElement(child)) content.push(elementToNode(child))
  }
  return { type: element.nodeName, attrs: element.getAttributes(), content }
}

function docToJson(doc: Y.Doc): MdNode {
  const fragment = doc.getXmlFragment('default')
  const content: MdNode[] = []
  for (const child of fragment.toArray()) {
    if (isXmlText(child)) {
      content.push({ type: 'paragraph', content: deltaToNodes(child) })
    } else if (isXmlElement(child)) {
      content.push(elementToNode(child))
    }
  }
  return { type: 'doc', content }
}

const BLOCK_TYPES = new Set([
  'paragraph', 'heading', 'listItem', 'taskItem', 'blockquote', 'codeBlock',
  'table', 'tableRow', 'tableCell', 'tableHeader',
])

function nodeText(node: MdNode): string {
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return '\n'
  if (node.type === 'image') {
    const alt = node.attrs?.alt
    return typeof alt === 'string' && alt ? alt : ''
  }
  if (node.type === 'horizontalRule') return ''
  const children = node.content ?? []
  if (children.some((child) => BLOCK_TYPES.has(child.type)
    || child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList')) {
    return children.map(nodeText).filter((s) => s !== '').join('\n')
  }
  return children.map(nodeText).join('')
}

/** 页面正文纯文本，块与块之间换行（搜索用） */
export function extractText(doc: Y.Doc): string {
  const json = docToJson(doc)
  return (json.content ?? [])
    .map(nodeText)
    .filter((s) => s.trim() !== '')
    .join('\n')
}

/** 页面正文转 Markdown，title 作为一级标题（为空则不加） */
export function docToMarkdown(doc: Y.Doc, title: string): string {
  return jsonToMarkdown(docToJson(doc), title)
}
