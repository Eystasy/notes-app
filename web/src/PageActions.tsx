import { useEffect, useRef, useState } from 'react'

const PATHS: Record<string, string> = {
  ai: 'M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z',
  child: 'M6 3h9l4 4v14H6zM12 10v6M9 13h6',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  indent: 'M3 5h18M11 12h10M3 19h18M3 9l4 3-4 3',
  outdent: 'M3 5h18M11 12h10M3 19h18M7 9l-4 3 4 3',
  export: 'M12 3v12M7 10l5 5 5-5M4 20h16',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
}

export function PageActions({ onAct, disabled }: { onAct: (action: string) => void; disabled: Record<string, boolean> }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  const items = [['ai', '与 AI 一起使用'], ['child', '新建子页面'], ['up', '上移'], ['down', '下移'],
    ['indent', '缩进为子页面'], ['outdent', '减少缩进'], ['export', '导出 Markdown'], ['delete', '删除页面']]
  return (
    <span className="page-actions" ref={root}>
      <button className="page-menu" aria-label="页面操作" aria-expanded={open} onClick={() => setOpen(!open)}>•••</button>
      {open && (
        <span className="page-popover">
          {items.map(([id, label]) => (
            <button key={id} className={id === 'delete' ? 'danger' : ''} disabled={disabled[id]}
              onClick={() => { setOpen(false); onAct(id) }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[id]} /></svg>{label}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}
