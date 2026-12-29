import { useEffect, useState } from 'react'
import type { openDoc } from './lib/sync'

type State = 'saved' | 'syncing' | 'offline'
const LABEL: Record<State, string> = {
  saved: '已同步',
  syncing: '正在同步…',
  offline: '未同步：已存本机，联网后自动上传',
}

/** 同步状态点：常驻显示，点一下看文字说明。自己订阅事件，不引起编辑器重渲染 */
// 圆点左侧常驻的短文字
const SHORT: Record<State, string> = { saved: '已同步', syncing: '同步中', offline: '未同步' }

export function StatusDot({ opened, offline }: { opened: ReturnType<typeof openDoc>; offline: boolean }) {
  const [state, setState] = useState<State>('syncing')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const { remote } = opened
    let timer: ReturnType<typeof setTimeout> | undefined
    let disconnected = false
    const update = () => {
      clearTimeout(timer)
      if (disconnected) setState('offline')
      else if (!remote.isSynced || remote.hasUnsyncedChanges) setState('syncing')
      // 稳定 1.5 秒才变绿，连续打字时不来回闪
      else timer = setTimeout(() => setState('saved'), 1500)
    }
    const onStatus = ({ status }: { status: string }) => {
      disconnected = status === 'disconnected'
      update()
    }
    remote.on('status', onStatus)
    remote.on('synced', update)
    remote.on('unsyncedChanges', update)
    update()
    return () => {
      clearTimeout(timer)
      remote.off('status', onStatus)
      remote.off('synced', update)
      remote.off('unsyncedChanges', update)
    }
  }, [opened])
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => setOpen(false), 3000)
    return () => clearTimeout(timer)
  }, [open])
  const shown: State = offline ? 'offline' : state
  return (
    <span className="sync-status">
      <button type="button" className="sync-button" title={LABEL[shown]} aria-label={LABEL[shown]}
        onClick={() => setOpen((v) => !v)}>
        <span className="sync-text">{SHORT[shown]}</span>
        <span className={`sync-indicator ${shown}`} />
      </button>
      {open && <span className="sync-tip" role="status">{LABEL[shown]}</span>}
    </span>
  )
}
