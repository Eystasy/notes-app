# Notes v5.0.0（跨设备同步备忘录）

网页 + Windows（Electron）+ iOS（Capacitor 8）共用 React 编辑器。服务端使用 Node.js + SQLite，Yjs + Hocuspocus 提供实时协同；账号由管理员添加，不开放公开注册。

## v5.0.0 更新

- 长文输入优化：后台合并发送、增量代码高亮与字数统计、减少编辑器重渲染。
- 应用意外重载后回到上次打开的页面。
- 一键安装脚本修复菜单无法选择、amd64 误下载 arm64 Go、覆盖现有 Caddy 配置等问题。
- 大文档同步容量优化：WebSocket 默认帧上限 64MB（可配置），本地 IndexedDB 持久化与离线续传。
- 编辑器统计采用节流更新，显示字数与输入速度。
- 桌面端增加原生右键编辑菜单：复制、剪切、粘贴、删除、全选等。
- 同步状态点：绿色已同步、黄色同步中、红色离线等待同步。
- 明暗主题切换并保存本机偏好。
- Windows/iOS 首次登录可填写自建服务器域名。
- 新增 Caddy/Nginx/Cloudflare DNS 一键部署脚本。

## 一键部署

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Eystasy/notes-app/main/deploy/install.sh)
```

完整步骤、升级说明和注意事项见 [`docs/部署指南-v5.0.md`](docs/部署指南-v5.0.md)。

## 本地开发

推荐 Node.js 22 或 24。Windows PowerShell：

```powershell
$env:HTTP_PROXY="http://127.0.0.1:10808"
$env:HTTPS_PROXY="http://127.0.0.1:10808"

# 服务端
cd server; npm ci
$env:PUBLIC_ORIGIN="http://localhost:5173"
node src/main.js create-admin boss   # 仅第一次
node --watch src/main.js

# 新终端：网页端
cd web; npm ci; npm run dev
```

## 测试与构建

```powershell
cd server; npm test; npm run build; cd ..
cd web; npm test; npm run build; cd ..
cd desktop; npm test; cd ..
```

## 发布 v5.0.0

```powershell
git status
git add -A
git commit -m "Release Notes v5.0.0"
git push origin main
git tag v5.0.0
git push origin v5.0.0
gh run watch
gh workflow run apps.yml
gh run watch
```

在 GitHub Actions 下载 `Notes-windows` 和 `Notes-ipa` 工件，确认通过后创建 GitHub Release `v5.0.0`。

## 项目文档

- [`docs/开发文档-v5.0.md`](docs/开发文档-v5.0.md)
- [`docs/部署指南-v5.0.md`](docs/部署指南-v5.0.md)
- [`deploy/README.md`](deploy/README.md)

## 安全

不要提交 `.env`、令牌、管理员密码、SQLite 数据库、用户图片和服务器备份。公开仓库前检查 Git 历史中是否曾经提交过密钥；仅从当前工作区删除并不能清除历史泄漏。
