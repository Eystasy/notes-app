import CodeBlock from '@tiptap/extension-code-block'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as ProseNode } from '@tiptap/pm/model'
import { ALIASES, highlight } from './highlight'
import { iconSvg } from './icons'

// [存储值, 显示名]。存储值会写进 Markdown 围栏。
// 没指定语言的代码块默认按 Bash 处理；纯文本必须显式存成 'text'，否则重开后会变回默认值
const DEFAULT_LANGUAGE = 'bash'
const LANGUAGES: [string, string][] = [
  ['text', '纯文本'], ['bash', 'Bash'], ['c', 'C'], ['csharp', 'C#'], ['cpp', 'C++'], ['css', 'CSS'],
  ['dart', 'Dart'], ['diff', 'Diff'], ['dockerfile', 'Dockerfile'], ['go', 'Go'], ['graphql', 'GraphQL'],
  ['html', 'HTML'], ['ini', 'INI'], ['java', 'Java'], ['javascript', 'JavaScript'], ['json', 'JSON'],
  ['kotlin', 'Kotlin'], ['lua', 'Lua'], ['makefile', 'Makefile'], ['markdown', 'Markdown'],
  ['nginx', 'Nginx'], ['php', 'PHP'], ['powershell', 'PowerShell'], ['python', 'Python'], ['r', 'R'],
  ['ruby', 'Ruby'], ['rust', 'Rust'], ['scala', 'Scala'], ['sql', 'SQL'], ['swift', 'Swift'],
  ['toml', 'TOML'], ['typescript', 'TypeScript'], ['xml', 'XML'], ['yaml', 'YAML'],
]
// 节点不可变：没改过的代码块直接复用上次的分词结果
const tokenCache = new WeakMap<ProseNode, ReturnType<typeof highlight>>()

function blockDecorations(node: ProseNode, pos: number) {
  let tokens = tokenCache.get(node)
  if (!tokens) {
    tokens = highlight(node.textContent, String(node.attrs.language || DEFAULT_LANGUAGE))
    tokenCache.set(node, tokens)
  }
  return tokens.map((t) => Decoration.inline(pos + 1 + t.from, pos + 1 + t.to, { class: `tok-${t.type}` }))
}

function decorate(doc: ProseNode, name: string) {
  const list: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== name) return !node.isTextblock
    list.push(...blockDecorations(node, pos))
    return false
  })
  return DecorationSet.create(doc, list)
}

/** 本次事务改动的区间（以事务后的文档坐标表示） */
function changedRanges(tr: Transaction) {
  const ranges: [number, number][] = []
  tr.steps.forEach((step, i) => {
    const rest = tr.mapping.slice(i + 1)
    step.getMap().forEach((_a, _b, from, to) => ranges.push([rest.map(from, -1), rest.map(to, 1)]))
    // 改属性（如切换语言）的步骤不产生位移，单独记它的位置
    const { pos } = step as unknown as { pos?: unknown }
    if (typeof pos === 'number') {
      const at = rest.map(pos, -1)
      ranges.push([at, at + 1])
    }
  })
  return ranges
}

function updateDecorations(tr: Transaction, old: DecorationSet, name: string) {
  let set = old.map(tr.mapping, tr.doc)
  const size = tr.doc.content.size
  for (const [from, to] of changedRanges(tr)) {
    tr.doc.nodesBetween(Math.max(0, Math.min(from, size)), Math.max(0, Math.min(to, size)), (node, pos) => {
      if (node.type.name !== name) return !node.isTextblock
      set = set.remove(set.find(pos + 1, pos + node.nodeSize - 1))
      set = set.add(tr.doc, blockDecorations(node, pos))
      return false
    })
  }
  return set
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  }
}

function button(className: string, label: string) {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = className
  el.title = label
  el.setAttribute('aria-label', label)
  return el
}

export const CodeBlockWithBar = CodeBlock.extend({
  addOptions() {
    return { ...this.parent!(), defaultLanguage: DEFAULT_LANGUAGE }
  },
  addProseMirrorPlugins() {
    const name = this.name
    const key = new PluginKey<DecorationSet>('codeHighlight')
    return [
      ...(this.parent?.() ?? []),
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) => decorate(state.doc, name),
          apply: (tr, old) => (tr.docChanged ? updateDecorations(tr, old, name) : old),
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ]
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node
      const dom = document.createElement('div')
      dom.className = 'code-block'
      const bar = document.createElement('div')
      bar.className = 'code-bar'
      bar.contentEditable = 'false'
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      pre.appendChild(code)

      const lang = button('code-lang', '选择语言')
      const copy = button('code-copy', '复制')
      copy.innerHTML = iconSvg('copy')
      const wrap = button('code-wrap', '自动换行')
      wrap.innerHTML = iconSvg('wrap')
      wrap.setAttribute('aria-pressed', 'true')
      bar.append(lang, copy, wrap)
      dom.append(bar, pre)

      const value = () => {
        const raw = String(current.attrs.language || DEFAULT_LANGUAGE)
        return ALIASES[raw] ?? raw
      }
      const showLanguage = () => {
        lang.textContent = LANGUAGES.find(([id]) => id === value())?.[1] ?? value()
      }
      showLanguage()

      let menu: HTMLDivElement | null = null
      const outside = (event: Event) => {
        if (!bar.contains(event.target as globalThis.Node)) close()
      }
      function close() {
        menu?.remove()
        menu = null
        dom.classList.remove('open')
        document.removeEventListener('pointerdown', outside, true)
      }
      function choose(id: string) {
        const pos = getPos()
        close()
        if (!editor.isEditable || typeof pos !== 'number') return
        editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'language', id))
        editor.view.focus()
      }
      function open() {
        if (!editor.isEditable) return
        menu = document.createElement('div')
        menu.className = 'code-menu'
        const search = document.createElement('input')
        search.placeholder = '搜索语言…'
        search.setAttribute('aria-label', '搜索语言')
        const list = document.createElement('div')
        list.className = 'code-menu-list'
        menu.append(search, list)
        let shown = LANGUAGES
        let active = Math.max(0, shown.findIndex(([id]) => id === value()))
        const render = () => {
          list.textContent = ''
          shown.forEach(([id, name], index) => {
            const item = button(index === active ? 'code-item active' : 'code-item', name)
            item.textContent = name
            if (id === value()) item.insertAdjacentHTML('beforeend', iconSvg('check'))
            item.addEventListener('click', () => choose(id))
            list.appendChild(item)
          })
          if (shown.length === 0) list.textContent = '没有匹配的语言'
          list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
        }
        search.addEventListener('input', () => {
          const query = search.value.trim().toLowerCase()
          shown = LANGUAGES.filter(([id, name]) =>
            name.toLowerCase().includes(query) || id.includes(query) || ALIASES[query] === id)
          active = 0
          render()
        })
        search.addEventListener('keydown', (event) => {
          if (event.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            close()
            editor.view.focus()
          } else if (event.key === 'Enter') {
            event.preventDefault()
            if (shown[active]) choose(shown[active][0])
          } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && shown.length) {
            event.preventDefault()
            active = (active + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length
            render()
          }
        })
        bar.appendChild(menu)
        dom.classList.add('open')
        document.addEventListener('pointerdown', outside, true)
        render()
        search.focus({ preventScroll: true })
      }

      lang.addEventListener('click', () => (menu ? close() : open()))
      let timer = 0
      copy.addEventListener('click', () => {
        void copyText(current.textContent).then((ok) => {
          copy.innerHTML = ok ? iconSvg('check') : iconSvg('copy')
          copy.title = ok ? '已复制' : '复制失败'
          window.clearTimeout(timer)
          timer = window.setTimeout(() => {
            copy.innerHTML = iconSvg('copy')
            copy.title = '复制'
          }, 1500)
        })
      })
      wrap.addEventListener('click', () => {
        const off = dom.classList.toggle('nowrap')
        wrap.setAttribute('aria-pressed', String(!off))
      })

      return {
        dom,
        contentDOM: code,
        update: (updated) => {
          if (updated.type !== current.type) return false
          current = updated
          showLanguage()
          return true
        },
        stopEvent: (event) => bar.contains(event.target as globalThis.Node),
        ignoreMutation: (mutation) => !code.contains(mutation.target),
        destroy: () => {
          close()
          window.clearTimeout(timer)
        },
      }
    }
  },
})
