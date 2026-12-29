import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'
import { Icon } from '../Icon'

interface Props {
  editor: Editor
  headerSlot: HTMLElement | null
  uploading: boolean
  onPhoto: () => void
  onDone: () => void
}

/** 备忘录式工具栏：浏览时底部几个图标；编辑时变成键盘上方的一条 */
export function IosToolbar({ editor, headerSlot, uploading, onPhoto, onDone }: Props) {
  const [focused, setFocused] = useState(editor.isFocused)
  const [format, setFormat] = useState(false)
  useEffect(() => {
    const on = () => setFocused(true)
    const off = () => { setFocused(false); setFormat(false) }
    editor.on('focus', on)
    editor.on('blur', off)
    return () => { editor.off('focus', on); editor.off('blur', off) }
  }, [editor])

  const chain = () => editor.chain().focus()
  const item = () => editor.isActive('taskItem') ? 'taskItem' : 'listItem'
  // 阻止默认行为，点按钮时键盘不收起
  const keep = (e: { preventDefault: () => void }) => e.preventDefault()
  const formats: [string, () => void][] = [
    ['标题', () => chain().toggleHeading({ level: 1 }).run()],
    ['小标题', () => chain().toggleHeading({ level: 2 }).run()],
    ['正文', () => chain().setParagraph().run()],
    ['加粗', () => chain().toggleBold().run()],
    ['斜体', () => chain().toggleItalic().run()],
    ['下划线', () => chain().toggleUnderline().run()],
    ['项目列表', () => chain().toggleBulletList().run()],
    ['编号列表', () => chain().toggleOrderedList().run()],
    ['缩进', () => chain().sinkListItem(item()).run()],
    ['减少缩进', () => chain().liftListItem(item()).run()],
    ['撤销', () => chain().undo().run()],
    ['重做', () => chain().redo().run()],
  ]

  return (
    <>
      {focused && headerSlot && createPortal(
        <button className="ios-done" onMouseDown={keep} onClick={onDone}>完成</button>, headerSlot)}
      {focused && format && (
        <div className="ios-format" role="group" aria-label="格式">
          {formats.map(([label, run]) => <button key={label} onMouseDown={keep} onClick={run}>{label}</button>)}
        </div>
      )}
      <div className={`ios-bar ${focused ? 'editing' : ''}`}>
        {focused && <>
          <button aria-label="表格" onMouseDown={keep}
            onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><Icon name="table" /></button>
          <button aria-label="格式" aria-expanded={format} className="ios-aa" onMouseDown={keep}
            onClick={() => setFormat((v) => !v)}>Aa</button>
        </>}
        <button aria-label="待办清单" onMouseDown={keep} onClick={() => chain().toggleTaskList().run()}><Icon name="checklist" /></button>
        <button aria-label="图片" disabled={uploading} onMouseDown={keep} onClick={onPhoto}>{uploading ? '…' : <Icon name="camera" />}</button>
        <button aria-label="AI 助手" onMouseDown={keep} onClick={() => window.dispatchEvent(new Event('notes-ai-open'))}><Icon name="spark" /></button>
        {focused
          ? <button aria-label="收起键盘" onMouseDown={keep} onClick={onDone}><Icon name="close" /></button>
          : <button aria-label="新建页面" onClick={() => window.dispatchEvent(new Event('notes-new-page'))}><Icon name="compose" /></button>}
      </div>
    </>
  )
}
