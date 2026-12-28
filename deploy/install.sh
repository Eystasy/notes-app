#!/usr/bin/env bash
# Notes v5 一键安装器（Debian/Ubuntu；需 root）
set -Eeuo pipefail

REPO="https://github.com/Eystasy/notes-app.git"
BRANCH="main"
CADDY_RELEASE="https://github.com/Eystasy/notes-app/releases/download/caddy-cloudflare"
APP_DIR="/opt/notes"
WEB_DIR="/var/www/notes"
DB_DIR="/var/lib/notes"
BACKUP_DIR="/var/backups/notes"
NOTES_CMD="/usr/local/bin/notes"
SERVICE_FILE="/etc/systemd/system/notes.service"
DOMAIN=""
CF_API_TOKEN=""
PROXY="caddy"
INSTALL_WEB="false"
TLS_MODE="http"

say() { printf '\n\033[1;36m[Notes] %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m错误：%s\033[0m\n' "$*" >&2; exit 1; }
ask_choice() {
  local prompt="$1"; shift
  while true; do
    read -r -p "$prompt" choice || return 1
    local option
    for option in "$@"; do
      [[ "$choice" == "$option" ]] && { printf '%s' "$choice"; return 0; }
    done
    # 本函数在 $(...) 里调用，提示必须写到 stderr 才看得见
    echo '选项无效，请重新输入。' >&2
  done
}

# 用 Cloudflare API 把域名解析到本机（A 记录，仅 DNS，不开代理）
cf_dns_record() {
  CF_API_TOKEN="$CF_API_TOKEN" python3 - "$DOMAIN" <<'PY'
import json, os, sys, urllib.error, urllib.parse, urllib.request
api = os.environ.get('CF_API', 'https://api.cloudflare.com/client/v4')
trace = os.environ.get('CF_TRACE', 'https://www.cloudflare.com/cdn-cgi/trace')
domain = sys.argv[1]

def call(method, path, body=None):
    req = urllib.request.Request(api + path, method=method,
        data=json.dumps(body).encode() if body else None,
        headers={'Authorization': 'Bearer ' + os.environ['CF_API_TOKEN'], 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            return json.load(res)['result']
    except urllib.error.HTTPError as e:
        sys.exit('Cloudflare 接口返回 %s：%s' % (e.code, e.read().decode(errors='replace')[:300]))
    except urllib.error.URLError as e:
        sys.exit('无法连接 Cloudflare：%s' % e.reason)

labels = domain.split('.')
for i in range(len(labels) - 1):
    zones = call('GET', '/zones?name=' + '.'.join(labels[i:]))
    if zones:
        break
else:
    sys.exit('这个 Token 找不到 %s 所在的 Zone，请检查域名和 Token 权限范围。' % domain)
base = '/zones/%s/dns_records' % zones[0]['id']

try:
    # 服务器直连查询公网 IPv4
    text = urllib.request.urlopen(trace, timeout=20).read().decode()
    ip = dict(l.split('=', 1) for l in text.splitlines() if '=' in l)['ip']
except Exception as e:
    sys.exit('获取本机公网 IP 失败：%s' % e)
if ':' in ip:
    sys.exit('只检测到 IPv6 地址，请手动添加 AAAA 记录。')

records = call('GET', base + '?name=' + urllib.parse.quote(domain))
if any(r['type'] == 'CNAME' for r in records):
    sys.exit('%s 已有 CNAME 记录，请先在 Cloudflare 删除或换一个域名。' % domain)
if any(r['type'] == 'AAAA' for r in records):
    print('注意：%s 还有 AAAA 记录，请确认它指向本机，否则请删除。' % domain)
a = [r for r in records if r['type'] == 'A']
if len(a) > 1:
    sys.exit('%s 有多条 A 记录，请先在 Cloudflare 清理。' % domain)
if not a:
    call('POST', base, {'type': 'A', 'name': domain, 'content': ip, 'ttl': 1, 'proxied': False})
    print('已创建解析：%s -> %s' % (domain, ip))
elif a[0]['content'] == ip:
    print('解析已存在且指向本机：%s -> %s' % (domain, ip))
else:
    print('%s 现在指向 %s，本机是 %s。' % (domain, a[0]['content'], ip))
    with open('/dev/tty') as tty:
        print('改为指向本机请输入大写 YES：', end='', flush=True)
        if tty.readline().strip() != 'YES':
            sys.exit('未修改解析，安装已中止。')
    call('PATCH', base + '/' + a[0]['id'], {'content': ip})
    print('已更新解析。')
PY
}

backup_notes() {
  say '备份数据库'
  [[ -f "$DB_DIR/db.sqlite" ]] || fail "没有找到数据库：$DB_DIR/db.sqlite"
  command -v sqlite3 >/dev/null || fail '缺少 sqlite3，请先执行 apt-get install -y sqlite3'
  [[ -d "$BACKUP_DIR" ]] || install -d -o notes -g notes -m 700 "$BACKUP_DIR"
  # manual- 前缀：不会被每日备份覆盖或按 14 天清理
  local out="$BACKUP_DIR/manual-$(date +%F-%H%M%S).sqlite"
  (umask 077; sqlite3 "$DB_DIR/db.sqlite" ".backup '$out'")
  [[ "$(sqlite3 "$out" 'PRAGMA integrity_check;')" == ok ]] || { rm -f "$out"; fail '备份校验失败。'; }
  echo "备份完成：$out"
  echo '建议再下载到服务器以外的地方保存。'
}

restore_notes() {
  say '恢复数据库'
  local script="$APP_DIR/deploy/restore.sh" files=() f i choice answer
  [[ -f "$script" ]] || script="$APP_DIR/restore.sh"
  [[ -f "$script" ]] || fail '没有找到 restore.sh，请先安装 Notes。'
  for f in "$BACKUP_DIR"/*.sqlite /root/notes-*.sqlite; do
    [[ -f "$f" ]] && files+=("$f")
  done
  [[ ${#files[@]} -gt 0 ]] || fail "没有找到备份。请把备份放到 $BACKUP_DIR/（扩展名 .sqlite）。"
  for i in "${!files[@]}"; do
    printf '%d. %s（%s）\n' "$((i + 1))" "${files[$i]}" "$(date -r "${files[$i]}" '+%F %T')"
  done
  read -r -p '输入要恢复的编号（0 取消）：' choice || return 0
  [[ "$choice" =~ ^[1-9][0-9]{0,3}$ ]] && ((choice <= ${#files[@]})) || { echo '已取消。'; return 0; }
  echo '当前数据会被所选备份覆盖（恢复前的数据库会另存一份）。'
  read -r -p '确认恢复请输入大写 RESTORE：' answer || return 0
  [[ "$answer" == RESTORE ]] || { echo '已取消。'; return 0; }
  DB_PATH="$DB_DIR/db.sqlite" bash "$script" "${files[$((choice - 1))]}"
}

show_accounts() {
  say '账号与密码'
  [[ -f "$DB_DIR/db.sqlite" ]] || fail '没有找到数据库，请先安装。'
  echo '账号（用户名 | 角色 | 状态）：'
  sqlite3 "$DB_DIR/db.sqlite" "SELECT username || ' | ' || CASE role WHEN 'admin' THEN '管理员' ELSE '用户' END || ' | ' || CASE WHEN disabled THEN '已停用' WHEN must_change THEN '待改密' ELSE '正常' END FROM users;"
  if [[ -f /root/notes-admin-credentials.txt ]]; then
    echo; echo '安装时的初始密码（改过密码后即失效）：'
    cat /root/notes-admin-credentials.txt
  fi
  echo; echo '已修改过的密码只保存哈希值，无法查看，只能重置。'
  local name
  read -r -p '要重置哪个管理员的密码？输入用户名（直接回车跳过）：' name || return 0
  [[ -n "$name" ]] || return 0
  # reset-admin 会把账号设为管理员，所以这里只接受现有管理员
  [[ "$name" =~ ^[A-Za-z0-9_.-]{3,32}$ && "$(sqlite3 "$DB_DIR/db.sqlite" "SELECT role FROM users WHERE username = '$name';")" == admin ]] ||
    fail '没有这个管理员账号。普通用户的密码请在网页“用户管理”里重置。'
  runuser -u notes -- env DB_PATH="$DB_DIR/db.sqlite" node "$APP_DIR/server.mjs" reset-admin "$name"
}

# 等服务通过健康检查，最多约 30 秒
healthy() {
  local port i
  port=$(sed -n 's/^Environment=PORT=//p' "$SERVICE_FILE")
  for ((i = 0; i < 30; i++)); do
    curl -fsS --max-time 2 "http://127.0.0.1:${port:-1234}/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

# 一键更新：只换服务端程序和网页，不改服务、反向代理、证书配置
update_notes() {
  say '一键更新'
  [[ -f "$SERVICE_FILE" && -f "$APP_DIR/server.mjs" && -f "$DB_DIR/db.sqlite" ]] ||
    fail '没有检测到已安装的 Notes，请先选 1-3 完整安装。'
  command -v git >/dev/null && command -v npm >/dev/null || fail '缺少 git 或 npm，请走一遍完整安装。'
  local web=false
  [[ ! -f "$WEB_DIR/index.html" ]] || web=true
  backup_notes

  say '下载最新源码'
  TMP_DIR=$(mktemp -d /var/tmp/notes-update.XXXXXX)
  trap 'rm -rf "$TMP_DIR"' EXIT
  local src="$TMP_DIR/source" old="$TMP_DIR/old"
  git clone --depth 1 --branch "$BRANCH" "$REPO" "$src" || fail '下载源码失败，线上版本未改动。'

  # 全部构建成功后才替换线上文件
  say '构建服务端'
  (cd "$src/server" && npm ci && npm run build) || fail '服务端构建失败，线上版本未改动。'
  if [[ "$web" == true ]]; then
    say '构建网页端'
    (cd "$src/web" && npm ci && npm run build) || fail '网页端构建失败，线上版本未改动。'
  fi

  say '替换文件并重启'
  mkdir "$old"
  cp -a "$APP_DIR/server.mjs" "$old/server.mjs"
  [[ "$web" != true ]] || cp -a "$WEB_DIR" "$old/web"
  if ! { install -m 755 "$src/server/dist/server.mjs" "$APP_DIR/server.mjs" &&
         { [[ "$web" != true ]] || cp -r "$src/web/dist/." "$WEB_DIR/"; } &&
         systemctl restart notes && healthy; }; then
    say '新版本启动失败，换回旧版本'
    install -m 755 "$old/server.mjs" "$APP_DIR/server.mjs"
    if [[ "$web" == true ]]; then
      rm -rf "$WEB_DIR"
      cp -a "$old/web" "$WEB_DIR"
    fi
    systemctl restart notes && healthy || fail '旧版本也没有启动成功，请查看：journalctl -u notes -n 80'
    fail '更新失败，已换回旧版本。原因请查看：journalctl -u notes -n 80'
  fi

  # 同步维护脚本；每日备份装过的话一并更新
  cp -r "$src/deploy/." "$APP_DIR/deploy/"
  local f
  for f in backup.sh restore.sh; do
    [[ ! -f "$APP_DIR/$f" ]] || install -m 644 "$src/deploy/$f" "$APP_DIR/$f"
  done
  say "更新完成：版本 $(node -p "require('$src/server/package.json').version")"
}

# 创建快捷命令：以后输入 notes 打开本菜单。不覆盖别人的同名文件
install_command() {
  if [[ -e "$NOTES_CMD" ]] && ! grep -q 'Eystasy/notes-app' "$NOTES_CMD"; then
    echo "$NOTES_CMD 已被其他程序占用，跳过创建快捷命令。"
    return 0
  fi
  cat > "$NOTES_CMD" <<'CMD'
#!/usr/bin/env bash
# Notes 菜单（https://github.com/Eystasy/notes-app）
# 直接运行本地脚本，不联网；先整个读入内存，更新时覆盖文件也不受影响
local_script=/opt/notes/deploy/install.sh
if [[ -f "$local_script" ]]; then
  script=$(cat "$local_script")
else
  script=$(curl -fsSL https://raw.githubusercontent.com/Eystasy/notes-app/main/deploy/install.sh) || exit 1
fi
exec bash -c "$script"
CMD
  chmod 755 "$NOTES_CMD"
  echo '快捷命令已就绪：以后用 root 输入 notes 即可打开菜单。'
}

uninstall_notes() {
  say '卸载 Notes'
  echo '将删除服务、程序、网页、数据库（含全部笔记和图片）以及本项目的反向代理配置。'
  echo 'Caddy、Nginx、Node.js 和 /var/backups/notes 会保留。'
  local answer backup f
  read -r -p '确认卸载请输入大写 DELETE：' answer || return 0
  [[ "$answer" == DELETE ]] || { echo '已取消。'; return 0; }

  # 删除前先备份数据库，备份失败就中止
  if [[ -f "$DB_DIR/db.sqlite" ]]; then
    command -v sqlite3 >/dev/null || fail '缺少 sqlite3，无法备份，已中止。请先执行 apt-get install -y sqlite3'
    backup="/root/notes-final-$(date +%F-%H%M%S).sqlite"
    (umask 077; sqlite3 "$DB_DIR/db.sqlite" ".backup '$backup'")
    [[ "$(sqlite3 "$backup" 'PRAGMA integrity_check;')" == ok ]] || fail '备份校验失败，已中止，未删除任何内容。'
    echo "数据库已备份到 $backup"
  fi

  systemctl disable --now notes 2>/dev/null || true
  rm -rf /etc/systemd/system/notes.service /etc/systemd/system/notes.service.d
  rm -f /etc/cron.d/notes-backup /etc/logrotate.d/notes-backup /root/notes-admin-credentials.txt
  rm -rf "$APP_DIR" "$WEB_DIR" "$DB_DIR"
  if id notes >/dev/null 2>&1; then userdel notes || echo '用户 notes 未能删除，请手动处理。'; fi
  systemctl daemon-reload

  if compgen -G '/etc/caddy/conf.d/notes.caddy*' >/dev/null; then
    rm -f /etc/caddy/conf.d/notes.caddy*
    # 没有其他 Caddy 配置引用该 Token 时才删除
    if [[ -f /etc/caddy/cloudflare.env ]] &&
       ! grep -rqs --exclude=cloudflare.env --exclude='*.bak-*' 'CF_API_TOKEN' /etc/caddy; then
      rm -f /etc/caddy/cloudflare.env /etc/systemd/system/caddy.service.d/cloudflare.conf
      systemctl daemon-reload
    fi
    if systemctl is-active --quiet caddy; then
      systemctl restart caddy || echo 'Caddy 重启失败，请检查 /etc/caddy/Caddyfile'
    fi
  fi

  if [[ -f /etc/nginx/sites-available/notes ]]; then
    rm -f /etc/nginx/sites-enabled/notes /etc/nginx/sites-available/notes
    if nginx -t; then systemctl reload nginx || true; fi
    echo '如用过 DNS 验证，证书和 /etc/letsencrypt/cloudflare.ini 需手动删除。'
  fi

  if grep -qs 'Eystasy/notes-app' "$NOTES_CMD"; then rm -f "$NOTES_CMD"; fi
  say '卸载完成'
  echo '使用过“其他”模式的，请自行删除反向代理配置。'
}

[[ $EUID -eq 0 ]] || fail '请使用 root 运行：sudo bash install.sh'
command -v apt-get >/dev/null || fail '当前安装器仅支持 Debian/Ubuntu（apt）。'

cat <<'BANNER'
 _   _       _            
| \ | | ___ | |_ ___  ___ 
|  \| |/ _ \| __/ _ \/ __|
| |\  | (_) | ||  __/\__ \
|_| \_|\___/ \__\___||___/

Notes v5.0.0 一键部署
BANNER

say '选择操作（安装请选 Web 服务管理方式）'
choice=$(ask_choice $'  1. Caddy（推荐）\n  2. Nginx\n  3. 其他/自行管理\n  4. 卸载 Notes\n  5. 备份数据库\n  6. 恢复数据库\n  7. 查看账号密码\n  8. 一键更新（沿用现有配置）\n  0. 退出\n请输入编号：' 0 1 2 3 4 5 6 7 8)
[[ "$choice" != 0 ]] || exit 0
if [[ "$choice" == 4 ]]; then uninstall_notes; exit 0; fi
if [[ "$choice" == 5 ]]; then backup_notes; install_command; exit 0; fi
if [[ "$choice" == 6 ]]; then restore_notes; install_command; exit 0; fi
if [[ "$choice" == 7 ]]; then show_accounts; install_command; exit 0; fi
if [[ "$choice" == 8 ]]; then update_notes; install_command; exit 0; fi
case "$choice" in 1) PROXY=caddy ;; 2) PROXY=nginx ;; 3) PROXY=other ;; esac

say '选择 TLS 验证方式'
choice=$(ask_choice $'  1. 输入域名（HTTP 验证）\n  2. 输入 Cloudflare API Token（DNS 验证）\n  0. 退出\n请输入编号：' 0 1 2)
[[ "$choice" != 0 ]] || exit 0
if [[ "$choice" == 1 ]]; then
  read -r -p '请输入域名（例如 notes.example.com）：' DOMAIN
  TLS_MODE=http
else
  read -r -s -p '请输入 Cloudflare API Token（需要 Zone:DNS:Edit 权限）：' CF_API_TOKEN; echo
  [[ -n "$CF_API_TOKEN" ]] || fail 'Cloudflare API Token 不能为空。'
  read -r -p '请输入网站域名（需托管在 Cloudflare，解析记录会自动创建）：' DOMAIN
  TLS_MODE=dns
fi
DOMAIN=${DOMAIN,,}
[[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$ ]] || fail '域名格式不正确。'

say '选择安装内容'
choice=$(ask_choice $'  1. 仅部署服务端\n  2. 部署服务端 + 网页端\n  0. 退出\n请输入编号：' 0 1 2)
[[ "$choice" != 0 ]] || exit 0
[[ "$choice" == 2 ]] && INSTALL_WEB=true

say '安装系统依赖'
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git sqlite3 build-essential python3
if ! command -v node >/dev/null || [[ "$(node -p 'Number(process.versions.node.split(".")[0])')" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if [[ "$TLS_MODE" == dns ]]; then
  say '配置 Cloudflare DNS 解析'
  cf_dns_record || fail 'DNS 解析配置失败。'
fi

say '下载 Notes 源码'
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT
git clone --depth 1 --branch "$BRANCH" "$REPO" "$TMP_DIR/source" || fail '下载源码失败，请检查 GitHub 访问和仓库可见性。'
mkdir -p "$APP_DIR" "$DB_DIR"
cp -a "$TMP_DIR/source/server" "$APP_DIR/"
cp -a "$TMP_DIR/source/deploy" "$APP_DIR/"
if [[ "$INSTALL_WEB" == true ]]; then cp -a "$TMP_DIR/source/web" "$APP_DIR/"; fi

say '构建服务端'
cd "$APP_DIR/server"
npm ci
npm run build
install -m 755 dist/server.mjs "$APP_DIR/server.mjs"

if [[ "$INSTALL_WEB" == true ]]; then
  say '构建网页端'
  cd "$APP_DIR/web"
  npm ci
  npm run build
  install -d -o root -g root "$WEB_DIR"
  cp -a dist/. "$WEB_DIR/"
fi

say '创建服务账户和 systemd 服务'
getent group notes >/dev/null || groupadd --system notes
id notes >/dev/null 2>&1 || useradd --system --gid notes --home-dir "$DB_DIR" --shell /usr/sbin/nologin notes
chown -R root:root "$APP_DIR"
chown -R notes:notes "$DB_DIR"
chmod 700 "$DB_DIR"
cat > /etc/systemd/system/notes.service <<SERVICE
[Unit]
Description=Notes v5 sync server
After=network.target
[Service]
Type=simple
User=notes
Group=notes
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=DB_PATH=$DB_DIR/db.sqlite
Environment=PORT=1234
Environment=PUBLIC_ORIGIN=https://$DOMAIN
Environment=WS_MAX_PAYLOAD_MB=64
ExecStart=/usr/bin/node $APP_DIR/server.mjs
Restart=on-failure
RestartSec=3
MemoryMax=1G
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$DB_DIR
[Install]
WantedBy=multi-user.target
SERVICE

say '创建默认超级管理员'
ADMIN_USER=admin
if [[ ! -f "$DB_DIR/db.sqlite" ]]; then
  umask 077
  runuser -u notes -- env DB_PATH="$DB_DIR/db.sqlite" node "$APP_DIR/server.mjs" create-admin "$ADMIN_USER" | tee /root/notes-admin-credentials.txt
  umask 022
else
  echo '检测到已有数据库，跳过创建管理员，避免覆盖现有账号。'
fi

say '配置反向代理'
if [[ "$PROXY" == caddy ]]; then
  if ! command -v caddy >/dev/null; then
    apt-get install -y debian-keyring debian-archive-keyring apt-transport-https gnupg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update && apt-get install -y caddy
  fi
  if [[ "$TLS_MODE" == dns ]]; then
    if ! caddy list-modules | grep -q '^dns.providers.cloudflare'; then
      ARCH=$(dpkg --print-architecture)
      case "$ARCH" in amd64|arm64) ;; *) fail "不支持的架构：$ARCH" ;; esac
      # 优先下载 GitHub Actions 编译好的版本（.github/workflows/caddy.yml）
      if curl -fsSL "$CADDY_RELEASE/caddy-linux-$ARCH" -o "$TMP_DIR/caddy-linux-$ARCH" &&
         curl -fsSL "$CADDY_RELEASE/SHA256SUMS" -o "$TMP_DIR/SHA256SUMS" &&
         (cd "$TMP_DIR" && sha256sum --check --ignore-missing --status SHA256SUMS); then
        mv "$TMP_DIR/caddy-linux-$ARCH" "$TMP_DIR/caddy"
      else
        say '下载预编译 Caddy 失败，改为本机编译（需要十几分钟）'
        # Debian 12 自带 Go 版本可能过旧；使用 go.dev 当前稳定版构建 Cloudflare DNS 模块。
        GO_ARCH=$ARCH
        case "$GO_ARCH" in amd64|arm64) ;; *) fail "不支持的 Go 架构：$GO_ARCH" ;; esac
        GO_VERSION=$(python3 -c "import json,urllib.request; print(json.load(urllib.request.urlopen('https://go.dev/dl/?mode=json'))[0]['version'])")
        curl -fsSL "https://go.dev/dl/${GO_VERSION}.linux-${GO_ARCH}.tar.gz" -o "$TMP_DIR/go.tar.gz"
        rm -rf /usr/local/go
        tar -C /usr/local -xzf "$TMP_DIR/go.tar.gz"
        export PATH="/usr/local/go/bin:/root/go/bin:$PATH"
        go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest
        (cd "$TMP_DIR" && "$(go env GOPATH)/bin/xcaddy" build --with github.com/caddy-dns/cloudflare)
      fi
      # 保留原二进制备份
      cp -a /usr/bin/caddy "/usr/bin/caddy.bak-$(date +%s)"
      install -m 755 "$TMP_DIR/caddy" /usr/bin/caddy
      apt-mark hold caddy || true
    fi
    install -d -m 755 /etc/caddy
    printf 'CF_API_TOKEN=%q\n' "$CF_API_TOKEN" > /etc/caddy/cloudflare.env
    chmod 600 /etc/caddy/cloudflare.env
    mkdir -p /etc/systemd/system/caddy.service.d
    cat > /etc/systemd/system/caddy.service.d/cloudflare.conf <<'DROPIN'
[Service]
EnvironmentFile=/etc/caddy/cloudflare.env
DROPIN
    # 部分服务器访问 8.8.8.8 超时，Caddy 的 DNS 自检会卡住：指定 1.1.1.1，等 30 秒后直接验证
    TLS_LINE=$'  tls {\n    dns cloudflare {env.CF_API_TOKEN}\n    resolvers 1.1.1.1 1.0.0.1\n    propagation_delay 30s\n    propagation_timeout -1\n  }'
  else TLS_LINE=''; fi
  # 只写本项目的站点文件，不覆盖服务器上已有的其他站点
  install -d -m 755 /etc/caddy/conf.d
  touch /etc/caddy/Caddyfile
  cp -a /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date +%s)"
  grep -Eq '^[[:space:]]*import[[:space:]]+(/etc/caddy/)?conf\.d/' /etc/caddy/Caddyfile ||
    printf '\nimport conf.d/*.caddy\n' >> /etc/caddy/Caddyfile
  SITE=/etc/caddy/conf.d/notes.caddy
  [[ ! -f "$SITE" ]] || cp -a "$SITE" "$SITE.bak-$(date +%s)"
  cat > "$SITE" <<CADDY
$DOMAIN {
  encode zstd gzip
  request_body {
    max_size 12MB
  }
$TLS_LINE
  handle /api/* {
    reverse_proxy 127.0.0.1:1234
  }
  handle /collab {
    reverse_proxy 127.0.0.1:1234
  }
CADDY
  if [[ "$INSTALL_WEB" == true ]]; then
    cat >> "$SITE" <<CADDY
  handle {
    root * $WEB_DIR
    @fresh path / /sw.js /index.html /manifest.webmanifest
    header @fresh Cache-Control "no-cache"
    try_files {path} /index.html
    file_server
  }
CADDY
  else
    printf '  handle {\n    respond \"Notes API server is running\" 200\n  }\n' >> "$SITE"
  fi
  echo '}' >> "$SITE"
  CF_API_TOKEN="$CF_API_TOKEN" caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile ||
    fail "Caddy 配置校验失败（域名是否已在别处配置？），请检查 $SITE"
  systemctl enable caddy
elif [[ "$PROXY" == nginx ]]; then
  apt-get install -y nginx
  if [[ "$TLS_MODE" == dns ]]; then
    apt-get install -y certbot python3-certbot-dns-cloudflare
    install -d -m 700 /etc/letsencrypt
    printf 'dns_cloudflare_api_token = %s\n' "$CF_API_TOKEN" > /etc/letsencrypt/cloudflare.ini
    chmod 600 /etc/letsencrypt/cloudflare.ini
    certbot certonly --non-interactive --agree-tos --register-unsafely-without-email --dns-cloudflare --dns-cloudflare-credentials /etc/letsencrypt/cloudflare.ini -d "$DOMAIN"
  else
    apt-get install -y certbot python3-certbot-nginx
  fi
  NGINX_TLS=''
  if [[ "$TLS_MODE" == dns ]]; then
    NGINX_TLS="listen 443 ssl; ssl_certificate /etc/letsencrypt/live/$DOMAIN/fullchain.pem; ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;"
  fi
  cat > /etc/nginx/sites-available/notes <<NGINX
server {
  listen 80;
  $NGINX_TLS
  server_name $DOMAIN;
  client_max_body_size 12m;
  location /api/ { proxy_pass http://127.0.0.1:1234; proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for; }
  location /collab { proxy_pass http://127.0.0.1:1234; proxy_http_version 1.1; proxy_set_header Upgrade \$http_upgrade; proxy_set_header Connection "upgrade"; proxy_set_header Host \$host; proxy_read_timeout 3600s; }
NGINX
  if [[ "$INSTALL_WEB" == true ]]; then
    cat >> /etc/nginx/sites-available/notes <<NGINX
  location / { root $WEB_DIR; try_files \$uri \$uri/ /index.html; }
NGINX
  else echo '  location / { return 200 "Notes API server is running\\n"; }' >> /etc/nginx/sites-available/notes; fi
  echo '}' >> /etc/nginx/sites-available/notes
  ln -sfn /etc/nginx/sites-available/notes /etc/nginx/sites-enabled/notes
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  if [[ "$TLS_MODE" == http ]]; then certbot --nginx --non-interactive --agree-tos --register-unsafely-without-email -d "$DOMAIN"; fi
  systemctl enable nginx
else
  echo '已选择自行管理反向代理。请将 /api/* 和 /collab 反代到 127.0.0.1:1234，并配置 WebSocket Upgrade。'
fi

systemctl daemon-reload
systemctl enable notes
# 重复运行时也要重启，让新构建的服务端生效
systemctl restart notes
if [[ "$PROXY" == caddy ]]; then systemctl restart caddy; elif [[ "$PROXY" == nginx ]]; then systemctl restart nginx; fi

say '安装完成'
install_command
echo "域名：https://$DOMAIN"
echo '服务端口：127.0.0.1:1234'
echo '管理员用户名：admin'
if [[ -f /root/notes-admin-credentials.txt ]]; then echo '管理员临时密码已保存到 /root/notes-admin-credentials.txt（仅 root 可读），首次登录必须修改。'; fi
echo '检查服务：systemctl status notes --no-pager'
echo '健康检查：curl -fsS https://域名/api/health'
if [[ "$TLS_MODE" == dns ]]; then echo '重要：请在防火墙开放 80/443。'; else echo '重要：请确认域名 DNS 已指向本服务器，并在防火墙开放 80/443。'; fi
