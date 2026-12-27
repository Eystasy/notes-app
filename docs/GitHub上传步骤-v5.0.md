# GitHub 上传与发布 Notes v5.0.0

仓库已存在：`Eystasy/notes-app`。必须在已有仓库的 Git clone 中覆盖源码，保留 `.git` 历史；不要在解压目录重新 `git init`。

## 1. 配置 Windows 代理与 GitHub CLI

PowerShell：

```powershell
$env:HTTP_PROXY="http://127.0.0.1:10808"
$env:HTTPS_PROXY="http://127.0.0.1:10808"
$env:ALL_PROXY="socks5://127.0.0.1:10808"

gh auth status
```

如未登录：

```powershell
gh auth login -h github.com -p https -w
```

让 git 推送时使用 gh 的登录凭据（只需一次）：

```powershell
gh auth setup-git
```

## 2. 克隆现有仓库

```powershell
$base = "F:\Self_Media\2.Software"
$repo = Join-Path $base "notes-app-v5.0.0"
New-Item -ItemType Directory -Force $base | Out-Null
git clone https://github.com/Eystasy/notes-app.git $repo
Set-Location $repo
git remote -v
git branch --show-current
```

如果默认分支不是 `main`，后续命令中的 `main` 应替换成实际默认分支。

## 3. 覆盖 v5.0.0 源码

假设下载的源码压缩包已保存到 `$env:USERPROFILE\Downloads\notes-app-v5.0.0.zip`：

```powershell
$zip = "$env:USERPROFILE\Downloads\notes-app-v5.0.0.zip"
$tmp = Join-Path $env:TEMP "notes-v5.0.0-source"
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force

# -Force 同时复制 .github、.gitignore 等隐藏项目文件；压缩包不含 .git，不会覆盖 Git 历史
Get-ChildItem -LiteralPath $tmp -Force | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination $repo -Recurse -Force
}
Set-Location $repo
```

## 4. 本地检查（必须全部通过再推送）

```powershell
cd server
npm ci
npm test
npm run build
cd ..

cd web
npm ci
npm test
npm run build
cd ..

cd desktop
npm ci
npm test
cd ..

node --check desktop/main.js
git diff --check
git status --short
```

任何一步报错就停下，把完整报错发回来处理。

检查版本号：

```powershell
node -p "require('./web/package.json').version"
node -p "require('./desktop/package.json').version"
```

两项都应为 `5.0.0`。

## 5. 开源前安全检查

仓库公开后，所有人都能看到当前文件和 Git 历史。先检查当前文件和历史，确认没有 `.env`、Cloudflare Token、管理员密码、SQLite 数据库、私钥或服务器备份：

```powershell
git status --short
git ls-files | Select-String -Pattern '(^|/)(\.env|.*\.sqlite|.*\.pem|.*\.key)$|backup'
git log --all --name-only --pretty=format: | Select-String -Pattern '(^|/)(\.env|.*\.sqlite|.*\.pem|.*\.key)$|backup'
```

若密钥曾经进入 Git 历史，仅从当前文件删除不够；必须先轮换密钥，再清理历史后才能公开。

## 6. 提交并推送 v5.0.0

```powershell
git add -A
git commit -m "Release Notes v5.0.0"
git push origin main
```

推送成功后，将仓库切换为公开仓库（确认安全检查完成后再执行）：

```powershell
gh repo edit Eystasy/notes-app --visibility public --accept-visibility-change-consequences
```

## 7. 等待 CI 并打包 Windows/iOS

```powershell
# 等待 push 触发的 CI 完成
gh run list --repo Eystasy/notes-app --limit 5
gh run watch --exit-status

# 手动触发 apps 工作流打包
gh workflow run apps.yml --repo Eystasy/notes-app --ref main
gh run list --repo Eystasy/notes-app --workflow apps.yml --limit 3
```

确认最新一次 apps 工作流成功后：

```powershell
$id = gh run list --repo Eystasy/notes-app --workflow apps.yml --status success --limit 1 --json databaseId --jq '.[0].databaseId'
$out = Join-Path $base "release-5.0.0"
New-Item -ItemType Directory -Force $out | Out-Null
gh run download $id --repo Eystasy/notes-app -n Notes-windows -n Notes-ipa -D $out
Get-ChildItem $out -Recurse -Include *.exe,*.ipa
```

确认下载到 Windows `.exe` 和 iOS `.ipa` 后，创建版本标签和 Release：

```powershell
git tag v5.0.0
git push origin v5.0.0
$files = @(Get-ChildItem $out -Recurse -Include *.exe,*.ipa | ForEach-Object FullName)
if ($files.Count -lt 2) { throw "没有找到完整的 Windows/iOS 构建产物" }
gh release create v5.0.0 $files --repo Eystasy/notes-app --target main --title "Notes v5.0.0" --notes "大文档同步优化、弱网离线保存、字数与同步状态、桌面右键菜单、明暗主题、自定义服务器域名和一键部署。"
```

## 8. 发布后一键安装地址

公开仓库推送完成后，服务器可运行：

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Eystasy/notes-app/main/deploy/install.sh)
```

安装器默认从 `main` 拉取源码。若未来要固定安装版本，应在安装器中将 `BRANCH="main"` 改为指定标签，例如 `v5.0.0`，或在后续版本增加版本选择。
