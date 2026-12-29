import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import type { PageInfo } from './lib/pageTree'

interface Props {
  page: PageInfo
  anchor: DOMRect
  /** 可作为新父级的页面（已排除自己和子孙） */
  targets: PageInfo[]
  parentId: string | null
  canUp: boolean
  canDown: boolean
  canCopy: boolean
  onClose: () => void
  onFavorite: () => void
  onRename: (title: string) => void
  onCopy: () => void
  onMoveTo: (parentId: string | null) => void
  onNewGroup: (title: string) => void
  onMove: (dir: -1 | 1) => void
  onDelete: () => void
}

export function PageMenu(props: Props) {
  const { page, anchor, onClose } = props
  const [mode, setMode] = useState<'main' | 'rename' | 'move'>('main')
  const [text, setText] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  // 贴着按钮弹出，超出窗口时往回收（手机上由 CSS 改为底部面板）
  useLayoutEffect(() => {
    const el = ref.current!
    el.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - el.offsetWidth - 8))}px`
    el.style.top = `${Math.max(8, Math.min(anchor.bottom + 4, window.innerHeight - el.offsetHeight - 8))}px`
  }, [anchor, mode, text])

  useEffect(() => {
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key)
    }
  }, [onClose])

  const run = (job: () => void) => () => { onClose(); job() }
  const name = text.trim()

  return (
    <div className="row-menu" ref={ref} role="dialog" aria-label="页面菜单">
      {mode === 'main' && <>
        <p className="row-menu-head">页面</p>
        <button onClick={run(props.onFavorite)}><Icon name="star" />{page.favorite ? '取消收藏' : '添加到收藏'}</button>
        <hr />
        <button onClick={() => { setText(page.title); setMode('rename') }}><Icon name="compose" />重命名</button>
        <button disabled={!props.canCopy} title={props.canCopy ? '' : '联网后可用'} onClick={run(props.onCopy)}><Icon name="copy" />创建副本</button>
        <button onClick={() => { setText(''); setMode('move') }}><Icon name="move" />移动到…</button>
        <button disabled={!props.canUp} onClick={run(() => props.onMove(-1))}><Icon name="up" />上移</button>
        <button disabled={!props.canDown} onClick={run(() => props.onMove(1))}><Icon name="down" />下移</button>
        <hr />
        <button className="danger" onClick={run(props.onDelete)}><Icon name="trash" />移至回收站</button>
        {page.updatedAt && <p className="row-menu-head">上次编辑 {new Date(page.updatedAt).toLocaleString('zh-CN')}</p>}
      </>}
      {mode === 'rename' && (
        <input autoFocus aria-label="新名称" placeholder="新页面" value={text}
          onChange={(e) => { setText(e.target.value); props.onRename(e.target.value) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) onClose() }} />
      )}
      {mode === 'move' && <>
        <input autoFocus aria-label="搜索或新建分组" placeholder="搜索页面，或输入新分组名" value={text}
          onChange={(e) => setText(e.target.value)} />
        <div className="row-menu-list">
          {name && <button onClick={run(() => props.onNewGroup(name))}><Icon name="plus" />新建分组“{name}”并移入</button>}
          {props.parentId && <button onClick={run(() => props.onMoveTo(null))}><Icon name="up" />移到顶层</button>}
          {props.targets
            .filter((p) => p.id !== props.parentId && (p.title || '新页面').toLowerCase().includes(name.toLowerCase()))
            .map((p) => <button key={p.id} onClick={run(() => props.onMoveTo(p.id))}><Icon name="page" />{p.title || '新页面'}</button>)}
        </div>
      </>}
    </div>
  )
}
