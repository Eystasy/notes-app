#!/bin/bash
# 从备份恢复（会覆盖现有数据）。用法: sudo bash restore.sh /var/backups/notes/2026-12-25.sqlite
# 注意：已同步设备联网后会把较新内容合并回来，恢复备份不能用来撤销编辑。
# 环境变量：DB_PATH / SERVICE_USER 同前；SERVICE 为 systemd 服务名（默认 notes），
# 本地演练或服务不在 systemd 管理时设 SERVICE=none 跳过停启与属主设置，默认行为不变。
# 恢复前会把当前库另存为 DB_PATH.pre-restore-<时间>，换库用同目录临时文件+改名，
# 中途失败原库保持完整，并尝试把服务重新拉起。
set -euo pipefail
BACKUP_FILE="${1:?用法: restore.sh 备份文件路径}"
DB_PATH="${DB_PATH:-/var/lib/notes/db.sqlite}"
SERVICE_USER="${SERVICE_USER:-notes}"
SERVICE="${SERVICE:-notes}"

command -v sqlite3 >/dev/null 2>&1 || { echo "缺少 sqlite3 命令，请先安装" >&2; exit 1; }
[ -f "$BACKUP_FILE" ] || { echo "备份文件不存在: $BACKUP_FILE" >&2; exit 1; }
# 备份文件和目标库是同一个文件时恢复没有意义，且会先删 wal 再覆盖自己
if [ -f "$DB_PATH" ] && [ "$BACKUP_FILE" -ef "$DB_PATH" ]; then
  echo "备份文件与目标数据库是同一个文件，取消恢复" >&2
  exit 1
fi
result="$(sqlite3 "$BACKUP_FILE" 'PRAGMA integrity_check;' 2>/dev/null || true)"
[ "$result" = "ok" ] || { echo "备份文件损坏，取消恢复 ($result)" >&2; exit 1; }

db_dir="$(dirname "$DB_PATH")"
install -d "$db_dir"
tmp="$(mktemp "$db_dir/.restore-XXXXXX.sqlite")"
service_stopped=0
cleanup() {
  rm -f "$tmp"
  # 已停服务但恢复没走完：尽量把服务拉回来，别让它一直停着
  if [ "$service_stopped" = 1 ]; then
    systemctl start "$SERVICE" || echo "警告: 服务未能重新启动，看 journalctl -u $SERVICE" >&2
  fi
}
trap cleanup EXIT

if [ "$SERVICE" != "none" ]; then
  systemctl stop "$SERVICE"
  service_stopped=1
fi

# 当前库先留一份，恢复错了还能换回来。先把 WAL 合并进主文件，
# 否则只复制主文件会漏掉还在 wal 里的事务。
if [ -f "$DB_PATH" ]; then
  sqlite3 "$DB_PATH" 'PRAGMA wal_checkpoint(TRUNCATE);' >/dev/null 2>&1 || \
    echo "警告: WAL 合并失败，恢复前副本可能不完整" >&2
  keep="$DB_PATH.pre-restore-$(date +%Y%m%d%H%M%S)"
  cp -p "$DB_PATH" "$keep"
  chmod 600 "$keep"
  echo "恢复前的库已另存: $keep"
fi

if [ "$SERVICE" = "none" ]; then
  install -m 600 "$BACKUP_FILE" "$tmp"
else
  install -o "$SERVICE_USER" -g "$SERVICE_USER" -m 600 "$BACKUP_FILE" "$tmp"
fi
# 先删 wal/shm 再原子改名，避免新库配上旧 wal
rm -f "$DB_PATH-wal" "$DB_PATH-shm"
mv -f "$tmp" "$DB_PATH"
trap - EXIT

result="$(sqlite3 "$DB_PATH" 'PRAGMA integrity_check;' 2>/dev/null || true)"
[ "$result" = "ok" ] || { echo "恢复后校验失败 ($result)，原库副本见上" >&2; exit 1; }

if [ "$SERVICE" = "none" ]; then
  echo "恢复完成（SERVICE=none，未停启服务）: $DB_PATH"
  exit 0
fi
systemctl start "$SERVICE"
service_stopped=0
# 等服务真正进入 active 并稳定几秒；崩溃重启循环时 is-active 不会是 active
for _ in 1 2 3 4 5 6 7 8 9 10; do
  systemctl is-active --quiet "$SERVICE" && break
  sleep 1
done
sleep 2
if systemctl is-active --quiet "$SERVICE"; then
  echo "恢复完成，服务已启动"
else
  echo "服务启动失败，看 journalctl -u $SERVICE" >&2
  exit 1
fi
