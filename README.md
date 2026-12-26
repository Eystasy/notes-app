# 备忘录（类 Notion，三端同步）

网页 + Win11（Electron）+ iOS 15.5（Capacitor 8）三端共用一套 React 界面，
经自建 Node 服务端 + SQLite 同步（Yjs + Hocuspocus）。仅限管理员授权的账号使用，无注册接口。

完整文档见 [`docs/开发文档-v4.md`](docs/开发文档-v4.md)（架构、账号权限、接口、部署更新、待测清单）。
部署文件见 [`deploy/README.md`](deploy/README.md)。

## 功能（v4.1）

- 页面树：子页面嵌套、展开收起、上移下移、缩进/减少缩进、面包屑
- 回收站：软删除级联子树、恢复、彻底删除（含服务端文档）、清空
- 离线预下载：联网后自动把全部页面同步进本机，断网可看全文
- 全文搜索：标题 + 正文（基于本机已下载内容），带摘要
- 图片：工具栏插入/粘贴/拖放，客户端压缩，服务端鉴权与容量上限，未引用图片可清理
- 导出 Markdown：单页与全部页面
- 网页端 PWA：可安装、断网刷新可打开（`/api`、`/collab` 不缓存）
- 手机键盘上方工具栏（含收起键盘）；账号设置含登录设备列表与图片空间
- 用户管理可搜索用户；桌面端令牌用 Electron safeStorage 加密存储
- 斜杠命令：输入 / 插入标题/待办/列表/引用/代码块/分割线/图片/表格（键盘选择、中文组字不误触发）
- 表格：增删行列、Markdown 导出、全文搜索可命中；块拖拽排序（桌面悬停手柄）

不做共享页面/数据库视图（与账号隔离设计冲突，见 v4.1 文档说明）。

## 本地开发（PowerShell，开两个窗口）

```powershell
# 窗口 1：服务端
cd server; npm ci
$env:PUBLIC_ORIGIN="http://localhost:5173"
node src/main.js create-admin boss   # 只需第一次
node --watch src/main.js

# 窗口 2：网页
cd web; npm ci; npm run dev
```

本地数据库是 `server/db.sqlite`，与线上无关。Node 22.23 可用（会提示 SQLite 实验性），推荐 Node 24。

## 测试与构建

```powershell
cd server;  npm test; npm run build   # 29 个测试；产物 dist/server.mjs（单文件）
cd web;     npm test; npm run build   # 20 个测试；产物 dist/（网页静态文件）
cd desktop; npm test                  # 6 个令牌存储测试
cd e2e; npm ci; npm run install-browser; npm test   # 浏览器 E2E 13 项全流程
```

CI（`.github/workflows/ci.yml`）：push/PR 时跑 web 与 server 的测试和构建，
并检查 dist 无正则后行断言、Capacitor 锁 8.x（iOS 15.5 兼容）。

## 打包 Win11 / iOS

推送到 GitHub 私有仓库，在 Actions 里手动运行 `apps`，下载 `Notes-windows` 和 `Notes-ipa`。

- Windows 安装包未签名，SmartScreen 提示时选“更多信息 → 仍要运行”。
- IPA 未签名，用 TrollStore 安装。装 TrollStore 前后不要升级 iOS。
- 两端的服务器地址写在 `web/src/lib/api.ts`。换域名要重新打包。
- Capacitor 只能用 8.x（9.x 最低 iOS 16），构建目标保持 `safari15`。

## 目录

```
notes-app/
  .github/workflows/   ci.yml（测试构建） apps.yml（打包 Win/IPA）
  web/                 React + TypeScript + Vite，三端共用；public/ 含 PWA 文件
  desktop/             Electron（main.js、preload.js、token-store.js）
  e2e/                 浏览器 E2E（playwright）
  server/src/          main.js api.js auth.js collab.js db.js cli.js
  server/test/         服务端自动化测试
  deploy/              备份/恢复脚本、systemd、Caddy 示例
  docs/                开发文档 v4.1
```
