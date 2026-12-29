import { Extension } from '@tiptap/core'

/** Ctrl/⌘ + Shift + 8 插入代码块；优先级高于默认键位（原为项目符号列表） */
export const Shortcuts = Extension.create({
  name: 'appShortcuts',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-8': () => {
        const { $from, empty } = this.editor.state.selection
        const block = $from.parent
        // 已在代码块里则转回正文；空行或有选区则直接转换
        if (block.type.name === 'codeBlock' || !empty || block.content.size === 0) {
          this.editor.commands.toggleCodeBlock()
        } else {
          // 光标在有内容的行：在下方新开代码块，不改原文
          const at = $from.after()
          this.editor.chain().insertContentAt(at, { type: 'codeBlock' }).setTextSelection(at + 1).scrollIntoView().run()
        }
        return true
      },
    }
  },
})
