import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { iconSvg, type IconName } from './icons'
import { filterSlashItems, matchSlashTrigger, type SlashItem } from './slashItems'

// 自研斜杠命令菜单（ProseMirror 插件）：
// 输入 / 弹出，继续输入过滤，↑↓ 选择，Enter/Tab 确认，Esc 关闭，鼠标点击确认。
// 中文输入法组字（composition）期间不触发、不拦截按键。

interface SlashState {
  active: boolean
  from: number
  to: number
  query: string
  index: number
  composing: boolean
  /** Esc 关闭后记住触发位置，同一处不再自动弹出 */
  dismissedFrom: number | null
}

const INACTIVE: SlashState = {
  active: false, from: 0, to: 0, query: '', index: 0, composing: false, dismissedFrom: null,
}

type SlashMeta =
  | { type: 'dismiss' }
  | { type: 'setIndex'; index: number }
  | { type: 'composing'; value: boolean }

const slashKey = new PluginKey<SlashState>('slashMenu')

function computeState(
  selection: { empty: boolean; from: number; $from: import('@tiptap/pm/model').ResolvedPos },
  prev: SlashState,
): SlashState {
  if (prev.composing) return { ...INACTIVE, composing: true, dismissedFrom: prev.dismissedFrom }
  if (!selection.empty) return { ...INACTIVE, dismissedFrom: prev.dismissedFrom }
  const $from = selection.$from
  if ($from.parent.type.name !== 'paragraph') return { ...INACTIVE, dismissedFrom: prev.dismissedFrom }
  // 表格单元格里不弹菜单（标题/表格等块在单元格内不合法）
  for (let depth = $from.depth; depth > 0; depth--) {
    const name = $from.node(depth).type.name
    if (name === 'tableCell' || name === 'tableHeader') {
      return { ...INACTIVE, dismissedFrom: prev.dismissedFrom }
    }
  }
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', ' ')
  const match = matchSlashTrigger(textBefore)
  if (!match) return { ...INACTIVE } // 触发文本消失，清除 Esc 记忆
  const from = $from.start() + match.slashIndex
  if (prev.dismissedFrom === from) return { ...INACTIVE, dismissedFrom: from }
  const items = filterSlashItems(match.query)
  const sameTrigger = prev.active && prev.from === from && prev.query === match.query
  return {
    active: true,
    from,
    to: selection.from,
    query: match.query,
    index: sameTrigger ? Math.min(prev.index, Math.max(0, items.length - 1)) : 0,
    composing: false,
    dismissedFrom: null,
  }
}

export interface SlashMenuOptions {
  /** 选中“图片”时调用（打开现有图片选择/上传流程） */
  onImage: () => void
  onPage: () => void
}

export const SlashMenu = Extension.create<SlashMenuOptions>({
  name: 'slashMenu',

  addOptions() {
    return { onImage: () => {}, onPage: () => {} }
  },

  addProseMirrorPlugins() {
    const editor: Editor = this.editor
    const onImage = this.options.onImage
    const onPage = this.options.onPage

    const selectItem = (view: EditorView, item: SlashItem) => {
      const state = slashKey.getState(view.state)
      if (!state?.active) return
      const { from, to } = state
      // 触发文本前同段已有文字时，在本段之后新建段落再插入，避免把已有文字一起转成标题等
      const $from = view.state.doc.resolve(from)
      const preceding = $from.parent.textBetween(0, $from.parentOffset, '\n', ' ')
      const splitAfter = preceding.trim() !== '' && $from.depth === 1

      let chain = editor.chain().focus().deleteRange({ from, to })
      if (splitAfter) {
        // deleteRange 后位置前移 (to-from)，段后位置要相应修正
        const after = $from.after() - (to - from)
        chain = chain.insertContentAt(after, { type: 'paragraph' }).setTextSelection(after + 1)
      }
      // 非列表类块先从列表项里提出，避免嵌在列表里
      if (item.action !== 'task' && item.action !== 'bullet' && item.action !== 'ordered') {
        if (editor.isActive('taskItem')) chain = chain.liftListItem('taskItem')
        else if (editor.isActive('listItem')) chain = chain.liftListItem('listItem')
      }
      switch (item.action) {
        case 'text': chain.setParagraph().run(); break
        case 'heading1': chain.setHeading({ level: 1 }).run(); break
        case 'heading3': chain.setHeading({ level: 3 }).run(); break
        case 'ordered': chain.toggleOrderedList().run(); break
        case 'page':
          chain.run()
          onPage()
          break
        case 'heading': chain.setHeading({ level: 2 }).run(); break
        case 'task': chain.toggleTaskList().run(); break
        case 'bullet': chain.toggleBulletList().run(); break
        case 'quote': chain.toggleBlockquote().run(); break
        case 'code': chain.setCodeBlock().run(); break
        case 'divider': chain.setHorizontalRule().run(); break
        case 'table': chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break
        case 'image':
          chain.run()
          onImage()
          break
      }
    }

    return [
      new Plugin<SlashState>({
        key: slashKey,
        state: {
          init: () => INACTIVE,
          apply(tr, prev) {
            const meta = tr.getMeta(slashKey) as SlashMeta | undefined
            if (meta?.type === 'dismiss') {
              return { ...INACTIVE, composing: prev.composing, dismissedFrom: prev.active ? prev.from : prev.dismissedFrom }
            }
            if (meta?.type === 'setIndex') {
              return prev.active ? { ...prev, index: meta.index } : prev
            }
            if (meta?.type === 'composing') {
              const next = { ...prev, composing: meta.value }
              return meta.value ? { ...INACTIVE, composing: true, dismissedFrom: prev.dismissedFrom }
                : computeState(tr.selection, next)
            }
            return computeState(tr.selection, prev)
          },
        },
        props: {
          handleKeyDown(view, event) {
            if (view.composing) return false
            const state = slashKey.getState(view.state)
            if (!state?.active) return false
            const items = filterSlashItems(state.query)
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (items.length === 0) return false
              event.preventDefault()
              const delta = event.key === 'ArrowDown' ? 1 : -1
              const index = (state.index + delta + items.length) % items.length
              view.dispatch(view.state.tr.setMeta(slashKey, { type: 'setIndex', index } satisfies SlashMeta))
              return true
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              if (items.length === 0) return false // 无匹配时回车正常换行
              event.preventDefault()
              selectItem(view, items[state.index])
              return true
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              view.dispatch(view.state.tr.setMeta(slashKey, { type: 'dismiss' } satisfies SlashMeta))
              return true
            }
            return false
          },
          handleDOMEvents: {
            compositionstart(view) {
              view.dispatch(view.state.tr.setMeta(slashKey, { type: 'composing', value: true } satisfies SlashMeta))
              return false
            },
            compositionend(view) {
              view.dispatch(view.state.tr.setMeta(slashKey, { type: 'composing', value: false } satisfies SlashMeta))
              return false
            },
          },
        },
        view() {
          const menu = document.createElement('div')
          menu.className = 'slash-menu'
          menu.setAttribute('role', 'listbox')
          menu.setAttribute('aria-label', '插入块')
          menu.style.display = 'none'
          const list = document.createElement('div')
          list.className = 'slash-list'
          const footer = document.createElement('button')
          footer.type = 'button'
          footer.className = 'slash-footer'
          footer.innerHTML = '<span>关闭菜单</span><span>esc</span>'
          footer.addEventListener('mousedown', (event) => {
            event.preventDefault()
            currentView?.dispatch(currentView.state.tr.setMeta(slashKey, { type: 'dismiss' } satisfies SlashMeta))
          })
          menu.append(list, footer)
          document.body.appendChild(menu)
          let currentView: EditorView | null = null
          let renderedKey = ''

          const position = () => {
            if (!currentView) return
            const state = slashKey.getState(currentView.state)
            if (!state?.active) return
            let coords: { left: number; top: number; bottom: number }
            try {
              coords = currentView.coordsAtPos(state.from)
            } catch {
              return
            }
            const vv = window.visualViewport
            const viewHeight = vv ? vv.height : window.innerHeight
            const viewTop = vv ? vv.offsetTop : 0
            const width = menu.offsetWidth || 260
            const height = menu.offsetHeight || 0
            const left = Math.max(8, Math.min(coords.left, window.innerWidth - width - 8))
            let top = coords.bottom + 6
            if (top + height > viewTop + viewHeight - 8 && coords.top - height - 6 > viewTop + 8) {
              top = coords.top - height - 6
            }
            menu.style.left = `${left}px`
            menu.style.top = `${top}px`
          }
          const onScrollOrResize = () => position()
          document.addEventListener('scroll', onScrollOrResize, true)
          window.addEventListener('resize', onScrollOrResize)
          window.visualViewport?.addEventListener('resize', onScrollOrResize)

          const render = (view: EditorView) => {
            currentView = view
            const state = slashKey.getState(view.state)
            if (!state?.active || !view.editable) {
              menu.style.display = 'none'
              renderedKey = ''
              return
            }
            const items = filterSlashItems(state.query)
            const key = `${state.query}|${state.index}|${items.map((i) => i.action).join(',')}`
            if (key !== renderedKey) {
              renderedKey = key
              list.textContent = ''
              if (items.length === 0) {
                const empty = document.createElement('div')
                empty.className = 'slash-empty'
                empty.textContent = '没有匹配的块'
                list.appendChild(empty)
              }
              items.forEach((item, i) => {
                const row = document.createElement('button')
                row.type = 'button'
                row.className = `slash-item${i === state.index ? ' active' : ''}`
                row.setAttribute('role', 'option')
                row.setAttribute('aria-selected', i === state.index ? 'true' : 'false')
                if (item.group !== items[i - 1]?.group) {
                  const group = document.createElement('div')
                  group.className = 'slash-group'
                  group.textContent = item.group
                  list.appendChild(group)
                }
                const icon = document.createElement('span')
                icon.className = 'slash-icon'
                icon.setAttribute('aria-hidden', 'true')
                if (item.icon.startsWith('svg:')) icon.innerHTML = iconSvg(item.icon.slice(4) as IconName)
                else icon.textContent = item.icon
                row.appendChild(icon)
                const label = document.createElement('span')
                label.className = 'slash-label'
                label.textContent = item.label
                const hint = document.createElement('span')
                hint.className = 'slash-hint'
                hint.textContent = item.hint
                row.appendChild(label)
                row.appendChild(hint)
                row.addEventListener('mousedown', (event) => {
                  event.preventDefault()
                  selectItem(view, item)
                })
                row.addEventListener('mouseenter', () => {
                  const current = slashKey.getState(view.state)
                  if (current?.active && current.index !== i) {
                    view.dispatch(view.state.tr.setMeta(
                      slashKey, { type: 'setIndex', index: i } satisfies SlashMeta))
                  }
                })
                list.appendChild(row)
              })
              const activeRow = list.querySelector('.slash-item.active') as HTMLElement | null
              if (activeRow) {
                // 只滚菜单内部，不带动页面
                const top = activeRow.offsetTop
                const bottom = top + activeRow.offsetHeight
                if (top < list.scrollTop) list.scrollTop = top
                else if (bottom > list.scrollTop + list.clientHeight) {
                  list.scrollTop = bottom - list.clientHeight
                }
              }
            }
            menu.style.display = 'flex'
            position()
          }

          return {
            update: render,
            destroy() {
              document.removeEventListener('scroll', onScrollOrResize, true)
              window.removeEventListener('scroll', onScrollOrResize)
              window.removeEventListener('resize', onScrollOrResize)
              window.visualViewport?.removeEventListener('resize', onScrollOrResize)
              menu.remove()
            },
          }
        },
      }),
    ]
  },
})
