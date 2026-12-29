// 表格单元格对齐：给单元格加 align 属性，默认（左对齐）不写进文档，旧表格数据不变。
import { TableCell, TableHeader } from '@tiptap/extension-table'
import type { Editor } from '@tiptap/core'

export type Align = 'left' | 'center' | 'right'

const attributes = {
  align: {
    default: null as string | null,
    parseHTML: (el: HTMLElement) => {
      const value = el.style.textAlign || el.getAttribute('align')
      return value === 'center' || value === 'right' ? value : null
    },
    renderHTML: (attrs: Record<string, unknown>) =>
      attrs.align === 'center' || attrs.align === 'right' ? { style: `text-align: ${attrs.align}` } : {},
  },
}

export const AlignedCell = TableCell.extend({
  addAttributes() { return { ...this.parent?.(), ...attributes } },
})
export const AlignedHeader = TableHeader.extend({
  addAttributes() { return { ...this.parent?.(), ...attributes } },
})

const value = (align: Align) => (align === 'left' ? null : align)

/** 当前单元格；拖选了多个单元格则一起设置 */
export function alignCells(editor: Editor, align: Align) {
  editor.chain().focus().setCellAttribute('align', value(align)).run()
}

/** 光标所在的整张表格 */
export function alignTable(editor: Editor, align: Align) {
  editor.chain().focus().command(({ tr, state }) => {
    const { $from } = state.selection
    for (let depth = $from.depth; depth > 0; depth--) {
      const table = $from.node(depth)
      if (table.type.name !== 'table') continue
      const start = $from.start(depth)
      // setNodeMarkup 不改变节点大小，位置不会偏移
      table.descendants((node, pos) => {
        if (node.type.name !== 'tableCell' && node.type.name !== 'tableHeader') return true
        tr.setNodeMarkup(start + pos, undefined, { ...node.attrs, align: value(align) })
        return false
      })
      return true
    }
    return false
  }).run()
}
