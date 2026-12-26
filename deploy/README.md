# 部署文件说明

现有部署位置（与 v3/v4 文档一致）：

| 项目 | 位置 |
| --- | --- |
| 服务 | systemd `notes`，用户 `notes` |
| 程序 | `/opt/notes/server.mjs` |
| 数据库 | `/var/lib/notes/db.sqlite`（图片也存这里，随备份走） |
| 网页 | `/var/www/notes` |
| Caddy 站点 | `/etc/caddy/conf.d/notes.caddy` |
| 备份 | `/var/backups/notes/` |

## 首次安装备份（若尚未设置）

```bash
install -d -o notes -g notes -m 700 /var/backups/notes
install -m 644 deploy/backup.sh /opt/notes/backup.sh
install -m 644 deploy/restore.sh /opt/notes/restore.sh
install -m 644 deploy/notes-backup.cron /etc/cron.d/notes-backup
install -m 644 deploy/notes-backup.logrotate /etc/logrotate.d/notes-backup
# 立即备份一次并检查
sudo -u notes bash /opt/notes/backup.sh
ls -lh /var/backups/notes/
```

备份和数据库在同一台机器上，要定期把 `/var/backups/notes/` 下载到电脑。

`backup.sh` 行为：先备份到临时文件并校验完整性，通过才改名为当日备份；
校验失败丢弃本次备份、不覆盖已有的好备份。源库不存在、缺 `sqlite3`、
`KEEP_DAYS` 非法都会明确报错退出。过期清理只删日期命名的备份文件。
路径可用 `DB_PATH` / `BACKUP_DIR` / `KEEP_DAYS` 覆盖，含空格与单引号均可。

## 恢复

```bash
sudo bash /opt/notes/restore.sh /var/backups/notes/日期.sqlite
```

会覆盖现有数据。已同步设备联网后会把较新内容合并回来，所以恢复备份不能用来撤销编辑。

`restore.sh` 行为：先校验备份完整性，再停服务、把当前库另存为
`db.sqlite.pre-restore-<时间>`、原子换库、起服务并等它稳定运行；
中途失败原库保持完整并尝试重新拉起服务。损坏的备份会被拒绝。
本地演练（服务不在 systemd 管理）可用 `SERVICE=none` 跳过停启与属主设置，
配合 `DB_PATH` 指向副本库，默认行为不变。

## 更新（v4）

先备份，再换服务端与网页，最后重启验证。完整步骤见 `docs/开发文档-v4.md` 第 7 节。

## 文件清单

- `backup.sh` 每日备份（在线备份 + 完整性校验 + 保留 14 天，失败不覆盖好备份）
- `restore.sh` 恢复备份（先校验、停服务、留恢复前副本、原子换库、起服务）
- `notes-backup.cron` 每天 3 点执行备份
- `notes-backup.logrotate` backup.log 每月轮转
- `notes.service` systemd 单元示例（含图片上限环境变量注释）
- `notes.caddy` Caddy 站点示例（含上传大小与 PWA 缓存头）
