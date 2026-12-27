# 部署文件说明（v5.0.0）

全新安装请优先使用 [`install.sh`](install.sh)，支持 Debian/Ubuntu、Caddy/Nginx/自行管理反向代理、HTTP 域名验证/Cloudflare DNS Token 验证，以及服务端/服务端+网页端两种安装模式。完整说明见 [`docs/部署指南-v5.0.md`](../docs/部署指南-v5.0.md)。

现有服务器运维位置：

| 项目 | 位置 |
| --- | --- |
| 服务 | systemd `notes`，用户 `notes` |
| 程序 | `/opt/notes/server.mjs` |
| 数据库 | `/var/lib/notes/db.sqlite`（图片也存这里） |
| 网页 | `/var/www/notes` |
| 备份 | `/var/backups/notes/` |

## 备份与恢复

```bash
install -d -o notes -g notes -m 700 /var/backups/notes
install -m 644 deploy/backup.sh /opt/notes/backup.sh
install -m 644 deploy/restore.sh /opt/notes/restore.sh
install -m 644 deploy/notes-backup.cron /etc/cron.d/notes-backup
install -m 644 deploy/notes-backup.logrotate /etc/logrotate.d/notes-backup
sudo -u notes bash /opt/notes/backup.sh
ls -lh /var/backups/notes/
```

每日备份建议保留 14 天，并定期下载到 VPS 之外。恢复：

```bash
sudo bash /opt/notes/restore.sh /var/backups/notes/日期.sqlite
```

恢复会覆盖现有数据库，脚本会先验证备份并保留恢复前副本。

## v5 大文档参数

`notes.service` 默认设置 `WS_MAX_PAYLOAD_MB=64` 与 `MemoryMax=1G`。若服务器内存有限，可调低 systemd 内存上限；若确有超过 64MB 的单帧更新需求，可在 8–128MB 范围调整 `WS_MAX_PAYLOAD_MB`，并同步评估内存。

## 文件清单

- `install.sh`：全新服务器交互式安装器
- `backup.sh`：在线备份、完整性校验、保留周期清理
- `restore.sh`：校验后恢复，保留恢复前副本
- `notes-backup.cron`：每日定时备份
- `notes-backup.logrotate`：备份日志轮转
- `notes.service`：systemd 服务示例
- `notes.caddy`：Caddy 站点示例（兼容现有 ns.okkk.top）
