import { useEffect, useState } from 'react'
import type { Editor, EditorEvents } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import { countChars, createSpeedMeter } from './lib/textStats'

/** 右上角字数/速度。状态留在本组件内，打字时不会带着整个编辑器重渲染 */
export function EditorStats({ editor }: { editor: Editor }) {
  const [stats, setStats] = useState(() => ({ chars: countChars(editor.state.doc), speed: 0 }))
  useEffect(() => {
    const meter = createSpeedMeter()
    let last = countChars(editor.state.doc)
    let typed = false
    let remote = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      timer = undefined
      const now = Date.now()
      const chars = countChars(editor.state.doc)
      // 混有远端改动的时段分不清是谁打的字，不计速度
      if (typed && !remote) meter.add(chars - last, now)
      typed = remote = false
      last = chars
      const speed = meter.read(now)
      setStats((prev) => (prev.chars === chars && prev.speed === speed ? prev : { chars, speed }))
      if (speed > 0) timer = setTimeout(tick, 1000)
    }
    const onUpdate = ({ transaction }: EditorEvents['update']) => {
      if (isChangeOrigin(transaction)) remote = true
      else typed = true
      // 正在按秒衰减速度时，下一次 tick 会一并统计
      timer ??= setTimeout(tick, 500)
    }
    editor.on('update', onUpdate)
    tick()
    return () => {
      editor.off('update', onUpdate)
      if (timer) clearTimeout(timer)
    }
  }, [editor])
  const chars = stats.chars.toLocaleString('zh-CN')
  return (
    <span className="editor-stats" title="按非空白字符统计；速度按最近 10 秒输入估算">
      <span className="wide-only">共 </span>{chars} 字 · {stats.speed.toLocaleString('zh-CN')}
      <span className="wide-only"> 字/分钟</span><span className="narrow-only">/分</span>
    </span>
  )
}
