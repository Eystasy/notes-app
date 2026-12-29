#!/usr/bin/env bash
# 构建网页发布包。加参数 deploy 则构建成功后备份并更新 /var/www/notes
set -euo pipefail
cd "$(dirname "$0")"
(cd web && npm ci --include=dev && npm test && npm run build)
if grep -rqF -e '(?<=' -e '(?<!' web/dist/assets/; then
  echo '构建产物含正则后行断言（iOS 15.5 会白屏），已停止' >&2
  exit 1
fi
tar -czf notes-web-dist.tar.gz -C web/dist .
gzip -t notes-web-dist.tar.gz
sha256sum notes-web-dist.tar.gz
stat -c '%s 字节' notes-web-dist.tar.gz
if [ "${1:-}" = deploy ]; then
  backup="/root/notes-web.bak-$(date +%F-%H%M%S)"
  cp -a /var/www/notes "$backup"
  tar -xzf notes-web-dist.tar.gz -C /var/www/notes
  chmod -R a+rX /var/www/notes
  echo "更新成功。回滚：cp -a $backup/. /var/www/notes/"
else
  echo '构建成功（未部署）'
fi
