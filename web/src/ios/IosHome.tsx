import { useEffect, useState, type ReactNode } from 'react'
import { Icon } from '../Icon'
import type { PageInfo } from '../lib/pageTree'
import { readLocalPage } from '../lib/sync'

// 预览只读本机副本，一页一页读，且只读前 30 页，避免占用手机内存
const PREVIEW_LIMIT = 30
const previews = new Map<string, string>()
const stamp = (p: PageInfo) => `${p.id}:${p.updatedAt ?? 0}`

function dateText(t: number): string {
  const d = new Date(t)
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

interface Props {
  userId: string
  pages: PageInfo[]
  titles: Map<string, string>
  query: string
  onQuery: (value: string) => void
  results: ReactNode
  onOpen: (id: string) => void
  onCreate: () => void
  onMore: (id: string, anchor: DOMRect) => void
  ready: boolean
}

export function IosHome(props: Props) {
  const sorted = [...props.pages].sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt))
  const [, redraw] = useState(0)
  const top = sorted.slice(0, PREVIEW_LIMIT)
  const key = top.map(stamp).join(',')
  useEffect(() => {
    let cancelled = false
    void (async () => {
      for (const page of top) {
        if (cancelled) return
        if (previews.has(`${props.userId}:${stamp(page)}`)) continue
        const local = await readLocalPage(props.userId, page.id)
        if (!local || cancelled) continue
        previews.set(`${props.userId}:${stamp(page)}`, local.text.trim().split('\n')[0]?.slice(0, 60) || '无附加文本')
        redraw((n) => n + 1)
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, props.userId])

  const week = Date.now() - 7 * 86400_000
  const today = new Date().setHours(0, 0, 0, 0)
  const time = (p: PageInfo) => p.updatedAt ?? p.createdAt
  const rest = sorted.filter((p) => !p.favorite)
  const groups: [string, PageInfo[]][] = [
    ['置顶', sorted.filter((p) => p.favorite)],
    ['今天', rest.filter((p) => time(p) >= today)],
    ['过去 7 天', rest.filter((p) => time(p) < today && time(p) >= week)],
    ['更早', rest.filter((p) => time(p) < week)],
  ]

  return (
    <section className="ios-home">
      <h1>所有页面</h1>
      <div className="ios-search">
        <Icon name="search" />
        <input type="search" aria-label="搜索页面" placeholder="搜索" value={props.query}
          onChange={(e) => props.onQuery(e.target.value)} />
      </div>
      {props.query.trim() ? props.results : groups.map(([name, list]) => list.length > 0 && (
        <div key={name}>
          <h2>{name}</h2>
          <ul className="ios-card">
            {list.map((p) => (
              <li key={p.id}>
                <button className="ios-note" onClick={() => props.onOpen(p.id)}>
                  <strong>{p.title || '新页面'}</strong>
                  <span>{dateText(time(p))}　{previews.get(`${props.userId}:${stamp(p)}`) ?? ''}</span>
                  {p.parentId && props.titles.has(p.parentId) && (
                    <span className="ios-folder"><Icon name="page" />{props.titles.get(p.parentId) || '新页面'}</span>
                  )}
                </button>
                <button className="ios-note-more" aria-label={`${p.title || '未命名'} 的更多操作`}
                  onClick={(e) => props.onMore(p.id, e.currentTarget.getBoundingClientRect())}><Icon name="more" /></button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {props.ready && sorted.length === 0 && <p className="muted-note">还没有页面，点右下角新建。</p>}
      <div className="ios-bar ios-home-bar">
        <span />
        <span className="ios-count">{sorted.length} 个页面</span>
        <button aria-label="新建页面" disabled={!props.ready} onClick={props.onCreate}><Icon name="compose" /></button>
      </div>
    </section>
  )
}
