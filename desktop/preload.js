const { contextBridge, ipcRenderer } = require('electron')

// 只暴露令牌存取三个方法，主进程用 safeStorage 加密落盘（见 main.js、token-store.js）。
// 加密不可用（含 Linux basic_text 假加密）时 get 返回 null、set 返回 false，
// 主进程绝不明文落盘冒充加密；前端收到 false 后回退 Preferences（明文）。
contextBridge.exposeInMainWorld('notesSecure', {
  get: () => ipcRenderer.invoke('notes-secure:get'),
  set: (value) => ipcRenderer.invoke('notes-secure:set', value),
  remove: () => ipcRenderer.invoke('notes-secure:remove'),
})
