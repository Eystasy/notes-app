# 浏览器 E2E 实测

用 Playwright + Chromium 对网页版做真实浏览器断言，共 13 项：强制改密、
新建页面/子页面与页面树、斜杠命令、表格增删行列、图片上传、全文搜索、
回收站恢复、Markdown 导出、双上下文实时同步、离线预下载 + PWA 断网刷新、
手机视口底部工具栏、设备列表与用户管理搜索、普通用户隔离。

## 运行

```bash
cd e2e
npm install
npm run install-browser   # 下载 Playwright 自带 Chromium（首次需要）
npm test
```

`npm test` 会自动：

1. 构建网页（`web/` 下 `npm run build`；已有最新 `web/dist` 时可用
   `E2E_SKIP_BUILD=1 npm test` 跳过）；
2. 在临时目录建 SQLite，用 CLI 建管理员（临时密码），随机空闲端口起服务端；
3. 起一个静态服务托管 `web/dist` 并反代 `/api`、`/collab`（等价 vite preview
   代理），地址为 `http://localhost:<端口>`，保证 PWA Service Worker 能注册；
4. 跑完 13 项断言，清理浏览器、服务端进程与临时文件；全部通过退出码 0，
   任一失败退出码 1 并在 `artifacts/` 留失败截图。

## 环境变量

- `E2E_SKIP_BUILD=1`：跳过网页构建（需已有 `web/dist`）。
- `E2E_CHROMIUM_PATH=/path/to/chrome`：指定已装的 Chromium 可执行文件；
  未指定时用 Playwright 自带 Chromium（需先 `npm run install-browser`）。
- `E2E_DEBUG=1`：失败时打印主页面 HTML 截断，便于排查。

依赖 Node 24 与已安装的 `web/node_modules`、`server/node_modules`
（服务端以源码 `server/src/main.js` 启动，无需打包）。
