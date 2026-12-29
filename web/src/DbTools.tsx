import { useState } from 'react'
import { exportDb, importDb } from './lib/api'
import { errorText } from './errors'

export function DbTools() {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (job: () => Promise<string>) => {
    setBusy(true); setNote('处理中…')
    try { setNote(await job()) } catch (e) { setNote(errorText(e)) }
    setBusy(false)
  }
  return (
    <section>
      <h3>数据库导入导出</h3>
      <p className="muted-note">包含所有账号、笔记、图片和 AI Key，请妥善保管。导入会整库覆盖服务器数据。</p>
      <p><button disabled={busy} onClick={() => run(async () => {
        const url = URL.createObjectURL(await exportDb())
        const a = document.createElement('a')
        a.href = url; a.download = `notes-${new Date().toISOString().slice(0, 10)}.db`; a.click()
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
        return '已导出'
      })}>导出数据库</button></p>
      <label>导入数据库<input type="file" accept=".db,.sqlite" disabled={busy} onChange={(e) => {
        const input = e.currentTarget, file = input.files?.[0]
        input.value = ''
        if (!file || !confirm(`用“${file.name}”覆盖服务器上的全部数据？服务器会自动重启。`)) return
        void run(async () => { await importDb(file); return '导入完成，服务器正在重启，请稍后重新登录' })
      }} /></label>
      {note && <p role="status">{note}</p>}
    </section>
  )
}
