import { createServer } from 'node:http'
import crossws from 'crossws/adapters/node'

const [command, username] = process.argv.slice(2)

if (command) {
  const { cli } = await import('./cli.js')
  try {
    await cli(command, username)
  } catch (error) {
    // 命令行错误只打一句人话并以非零码退出，不甩堆栈
    console.error(`错误：${error.message}`)
    process.exit(1)
  }
} else {
  const { handleHttp } = await import('./api.js')
  const { hocuspocus } = await import('./collab.js')

  const server = createServer(handleHttp)
  // 畸形请求/握手一半就断开：直接关 socket，别让默认处理把进程带走
  server.on('clientError', (_error, socket) => socket.destroy())
  const configuredPayloadMb = Number(process.env.WS_MAX_PAYLOAD_MB || 64)
  const wsPayloadMb = Number.isFinite(configuredPayloadMb)
    ? Math.min(128, Math.max(8, configuredPayloadMb))
    : 64
  const ws = crossws({
    // 大型 Yjs 文档首次连接会传输较大的状态更新；8MB 会导致 WebSocket 被动断开。
    // 默认 64MB，可通过 WS_MAX_PAYLOAD_MB 在 8-128MB 范围调整。
    serverOptions: { maxPayload: wsPayloadMb * 1024 * 1024 },
    hooks: {
      open(peer) {
        peer.context.client = hocuspocus.handleConnection(peer.websocket, peer.request)
      },
      message(peer, message) {
        peer.context.client?.handleMessage(message.uint8Array())
      },
      close(peer, event) {
        peer.context.client?.handleClose({ code: event.code, reason: event.reason })
      },
    },
  })
  server.on('upgrade', (req, socket, head) => {
    let pathname
    try { pathname = new URL(req.url, 'http://x').pathname } catch { return socket.destroy() }
    if (pathname !== '/collab') return socket.destroy()
    ws.handleUpgrade(req, socket, head)
  })
  const port = Number(process.env.PORT || 1234)
  server.on('error', (error) => {
    console.error(`监听 127.0.0.1:${port} 失败：${error.message}`)
    process.exit(1)
  })
  server.listen(port, '127.0.0.1', () => console.log(`listening on 127.0.0.1:${port}`))

  let stopping = false
  const stop = async () => {
    if (stopping) return // 连发 SIGTERM 只停一次
    stopping = true
    // destroy 卡住时也不能无限挂着等 systemd 强杀，10 秒后自己退
    setTimeout(() => process.exit(1), 10_000).unref()
    server.close()
    server.closeIdleConnections?.()
    await hocuspocus.destroy() // 会把 debounce 中未落盘的文档存完
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
