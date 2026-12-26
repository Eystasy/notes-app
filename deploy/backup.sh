#!/bin/bash
# 每日备份：SQLite 在线备份（含图片 BLOB），保留 14 天。
# 安装见 deploy/README.md。可用环境变量覆盖路径：DB_PATH / BACKUP_DIR / KEEP_DAYS。
# 路径含空格、单引号均可；先备份到临时文件、校验通过才改名为当日备份，
# 校验失败不会覆盖已有的好备份，也不会留下坏文件冒充好备份。
set -euo pipefail
cd / # 调用者所在目录可能不允许 notes 用户访问，否则 find 会失败
DB_PATH="${DB_PATH:-/var/lib/notes/db.sqlite}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/notes}"
KEEP_DAYS="${KEEP_DAYS:-14}"

command -v sqlite3 >/dev/null 2>&1 || { echo "缺少 sqlite3 命令，请先安装" >&2; exit 1; }
# 源库不存在时 sqlite3 会新建空库再备份，得到一份假备份，必须先拦
[ -f "$DB_PATH" ] || { echo "数据库文件不存在: $DB_PATH" >&2; exit 1; }
case "$KEEP_DAYS" in
  ''|*[!0-9]*) echo "KEEP_DAYS 必须是非负整数: $KEEP_DAYS" >&2; exit 1 ;;
esac
[ "$BACKUP_DIR" != "/" ] || { echo "BACKUP_DIR 不能是根目录" >&2; exit 1; }

install -d -m 700 "$BACKUP_DIR"
out="$BACKUP_DIR/$(date +%F).sqlite"
tmp="$(mktemp "$BACKUP_DIR/.backup-XXXXXX.sqlite")"
trap 'rm -f "$tmp"' EXIT
chmod 600 "$tmp"
# .backup 的目标用双引号包住（sqlite 点命令的单引号不认 '' 转义，
# 路径含单引号会截断）；路径里的反斜杠和双引号要转义
escaped="${tmp//\\/\\\\}"
escaped="${escaped//\"/\\\"}"
sqlite3 "$DB_PATH" ".backup \"$escaped\""
result="$(sqlite3 "$tmp" 'PRAGMA integrity_check;' 2>/dev/null || true)"
if [ "$result" != "ok" ]; then
  echo "备份校验失败，已丢弃本次备份: $result" >&2
  exit 1
fi
mv -f "$tmp" "$out"
trap - EXIT
chmod 600 "$out"
# 只清理本脚本命名的日期备份，不误删目录里其他 .sqlite 文件
find "$BACKUP_DIR" -maxdepth 1 -name '????-??-??.sqlite' -mtime +"$KEEP_DAYS" -delete
echo "备份完成: $out"
