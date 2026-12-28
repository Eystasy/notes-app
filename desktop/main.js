const { app, BrowserWindow, protocol, net, ipcMain, safeStorage, shell, Menu, Tray } = require('electron')
const path = require('path')
const fs = require('fs')
const { pathToFileURL } = require('url')
const { createTokenStore, resolveInsideRoot } = require('./token-store')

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
  let tray // 必须保留引用，否则会被垃圾回收，托盘图标消失
  let quitting = false
  function showWindow() {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  // 再次双击桌面/开始菜单图标：弹出已在运行的窗口
  app.on('second-instance', showWindow)
  app.on('before-quit', () => { quitting = true })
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
    // 点关闭按钮只隐藏到托盘；最小化按钮保持系统默认（留在任务栏）
    win.on('close', (event) => {
      if (quitting) return
      event.preventDefault()
      win.hide()
    })
    tray = new Tray(path.join(__dirname, 'icon.png'))
    tray.setToolTip('极简notes')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开', click: showWindow },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]))
    tray.on('click', showWindow)
    tray.on('double-click', showWindow)
    // 外链用系统浏览器打开，不在应用窗口里导航走（否则整个应用被替换掉）
    // Electron 不保证网页默认上下文菜单在所有焦点/选区状态下都出现。
    // 显式提供系统原生编辑菜单，选中文本后右键可复制/剪切/删除，输入框可粘贴。
    win.webContents.on('context-menu', (_event, params) => {
      const template = []
      if (params.isEditable) {
        template.push(
          { role: 'undo', label: '撤销', enabled: params.editFlags.canUndo },
          { role: 'redo', label: '重做', enabled: params.editFlags.canRedo },
          { type: 'separator' },
          { role: 'cut', label: '剪切', enabled: params.editFlags.canCut },
          { role: 'copy', label: '复制', enabled: params.editFlags.canCopy },
          { role: 'paste', label: '粘贴', enabled: params.editFlags.canPaste },
          { role: 'delete', label: '删除', enabled: params.editFlags.canDelete },
          { type: 'separator' },
          { role: 'selectAll', label: '全选', enabled: params.editFlags.canSelectAll },
        )
      } else if (params.selectionText) {
        template.push({ role: 'copy', label: '复制', enabled: true }, { type: 'separator' }, { role: 'selectAll', label: '全选' })
      }
      if (template.length) Menu.buildFromTemplate(template).popup({ window: win })
    })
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
  })
  app.on('window-all-closed', () => app.quit())
}
