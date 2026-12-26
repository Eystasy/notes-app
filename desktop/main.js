const { app, BrowserWindow, protocol, net, ipcMain, safeStorage, shell, Tray, Menu } = require('electron')
const path = require('path')
const fs = require('fs')
const { pathToFileURL } = require('url')
const { createTokenStore, resolveInsideRoot } = require('./token-store')

// 与安装包的 appId 一致，任务栏固定的图标才能和运行中的窗口归为一组
app.setAppUserModelId('top.okkk.notes')

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

// 登录令牌用系统加密（Windows DPAPI / macOS 钥匙串）存 userData，
// preload 以 window.notesSecure 暴露。加密不可用（含 Linux basic_text 假加密）
// 时 get 返回 null、set 返回 false，绝不明文落盘冒充加密；
// 前端收到 false 后回退 Preferences（明文），约定见 token-store.js。
let tokenStore = null
function store() {
  tokenStore ??= createTokenStore({
    safeStorage,
    file: path.join(app.getPath('userData'), 'notes-token.bin'),
  })
  return tokenStore
}
ipcMain.handle('notes-secure:get', () => store().get())
ipcMain.handle('notes-secure:set', (_event, value) => store().set(value))
ipcMain.handle('notes-secure:remove', () => store().remove())

// 只开一个实例，避免两个窗口同时读写本地数据
if (!app.requestSingleInstanceLock()) app.quit()
else {
  let win
  let tray // 保持引用，否则托盘图标会被回收后消失
  let quitting = false
  function showWindow() {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  app.on('second-instance', showWindow)
  app.on('before-quit', () => { quitting = true })
  async function createTray() {
    // 直接取 exe 自带的应用图标，不用另外打包图标文件
    tray = new Tray(await app.getFileIcon(process.execPath, { size: 'small' }))
    tray.setToolTip('备忘录')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开备忘录', click: showWindow },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]))
    tray.on('click', showWindow)
  }
  app.whenReady().then(() => {
    const root = path.join(__dirname, 'web')
    protocol.handle('app', (req) => {
      let pathname
      try {
        pathname = decodeURIComponent(new URL(req.url).pathname)
      } catch {
        return new Response('', { status: 400 }) // 畸形百分号编码
      }
      const file = resolveInsideRoot(root, pathname)
      if (!file) return new Response('', { status: 403 })
      // 文件不存在或请求的是目录：回 404，不要让 net.fetch 抛错把页面打空白
      try {
        if (!fs.statSync(file).isFile()) return new Response('', { status: 404 })
      } catch {
        return new Response('', { status: 404 })
      }
      return net.fetch(pathToFileURL(file).toString())
    })
    win = new BrowserWindow({
      width: 1200,
      height: 800,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    // 外链用系统浏览器打开，不在应用窗口里导航走（否则整个应用被替换掉）
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url)
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('app://local/')) {
        event.preventDefault()
        if (/^https?:\/\//.test(url)) shell.openExternal(url)
      }
    })
    win.loadURL('app://local/index.html')
    // 点关闭按钮只收到托盘；托盘创建成功后才拦截，避免窗口藏了却找不回来
    win.on('close', (event) => {
      if (quitting || !tray) return
      event.preventDefault()
      win.hide()
    })
    win.on('session-end', () => { quitting = true }) // 关机、注销时不拦
    createTray().catch((err) => console.error('托盘创建失败', err))
  })
  app.on('window-all-closed', () => app.quit())
}
