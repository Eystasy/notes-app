import { useState } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { NodeSelection } from '@tiptap/pm/state'

// 选中文字后弹出的格式工具条。只用 StarterKit 已有的格式，不改变文档结构。
export function SelectionMenu({ editor }: { editor: Editor }) {
  const [link, setLink] = useState<string | null>(null)
  const active = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor.isActive('bold'), italic: editor.isActive('italic'),
      underline: editor.isActive('underline'), strike: editor.isActive('strike'),
      code: editor.isActive('code'), link: editor.isActive('link'),
      block: [1, 2, 3].find((level) => editor.isActive('heading', { level })) ?? 0,
    }),
  })
  const chain = () => editor.chain().focus()
  const marks = [
    ['bold', 'B', '加粗', () => chain().toggleBold().run()],
    ['italic', 'I', '斜体', () => chain().toggleItalic().run()],
    ['underline', 'U', '下划线', () => chain().toggleUnderline().run()],
    ['strike', 'S', '删除线', () => chain().toggleStrike().run()],
    ['code', '</>', '行内代码', () => chain().toggleCode().run()],
  ] as const

  function applyLink() {
    const text = (link ?? '').trim()
    if (!text) chain().extendMarkRange('link').unsetLink().run()
    else {
      const href = /^(https?:|mailto:)/i.test(text) ? text : `https://${text}`
      chain().extendMarkRange('link').setLink({ href }).run()
    }
    setLink(null)
  }

  return (
    <BubbleMenu editor={editor} className="bubble-menu"
      options={{ placement: window.matchMedia('(hover: none)').matches ? 'bottom' : 'top', offset: 8, onHide: () => setLink(null) }}
      shouldShow={({ editor, state }) => editor.isEditable && !state.selection.empty
        && !(state.selection instanceof NodeSelection) && !editor.isActive('codeBlock')
        && state.doc.textBetween(state.selection.from, state.selection.to).length > 0}>
      {link === null ? (
        <>
          <select aria-label="块类型" value={active.block}
            onChange={(e) => {
              const level = Number(e.target.value) as 0 | 1 | 2 | 3
              if (level === 0) chain().setParagraph().run()
              else chain().setHeading({ level }).run()
            }}>
            <option value={0}>文本</option>
            <option value={1}>标题 1</option>
            <option value={2}>标题 2</option>
            <option value={3}>标题 3</option>
          </select>
          {marks.map(([name, icon, label, run]) => (
            <button key={name} type="button" className={`mark-${name} ${active[name] ? 'on' : ''}`}
              aria-label={label} aria-pressed={active[name]} title={label}
              onMouseDown={(e) => e.preventDefault()} onClick={run}>{icon}</button>
          ))}
          <button type="button" className={active.link ? 'on' : ''} onMouseDown={(e) => e.preventDefault()}
            onClick={() => setLink((editor.getAttributes('link').href as string) ?? '')}>链接</button>
        </>
      ) : (
        <>
          <input autoFocus aria-label="链接地址" placeholder="粘贴链接，留空则移除" value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyLink()
              if (e.key === 'Escape') { setLink(null); editor.commands.focus() }
            }} />
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={applyLink}>确定</button>
        </>
      )}
    </BubbleMenu>
  )
}
