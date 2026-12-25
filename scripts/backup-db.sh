#!/usr/bin/env bash
# 每日数据库备份脚本：从 .env.production（或 ENV_FILE 指定文件）读取 DATABASE_URL，
# 使用 mysqldump 导出一份 gzip 压缩的逻辑备份，并按保留天数自动清理旧文件。
#
# 用法：
#   bash scripts/backup-db.sh
#   ENV_FILE=/opt/leixi/.env.production BACKUP_DIR=/data/backups bash scripts/backup-db.sh
#
# 建议加入 crontab（每天 02:30）：
#   30 2 * * * cd /opt/leixi && bash scripts/backup-db.sh >> /var/log/leixi-backup.log 2>&1
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env.production}"
if [[ ! -f "$ENV_FILE" ]]; then
  ENV_FILE="$ROOT_DIR/.env"
fi
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "[backup] 未找到环境变量文件: $ENV_FILE" >&2
  exit 1
fi

DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -n 1 | cut -d '=' -f 2- | tr -d '\r' | sed -e 's/^["'\'']//' -e 's/["'\'']$//')"
if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "[backup] $ENV_FILE 中未配置 DATABASE_URL" >&2
  exit 1
fi

if ! [[ "$DATABASE_URL" =~ ^mysql://([^:]+):([^@]+)@([^:/]+)(:([0-9]+))?/([^?]+) ]]; then
  echo "[backup] DATABASE_URL 格式无法解析（需要 mysql://user:pass@host:port/db）" >&2
  exit 1
fi
DB_USER="${BASH_REMATCH[1]}"
DB_PASS_RAW="${BASH_REMATCH[2]}"
DB_HOST="${BASH_REMATCH[3]}"
DB_PORT="${BASH_REMATCH[5]:-3306}"
DB_NAME="${BASH_REMATCH[6]}"
# 完整还原 URL 编码密码（%40 -> @、%23 -> #、%2F -> / 等任意 %XX）
url_decode() {
  local s="${1//+/ }"
  printf '%b' "${s//%/\\x}"
}
DB_PASS="$(url_decode "$DB_PASS_RAW")"

if ! command -v mysqldump >/dev/null 2>&1; then
  echo "[backup] 未找到 mysqldump，请先安装 mysql-client（或使用云数据库自带自动备份）" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d_%H%M%S)"
OUT_FILE="$BACKUP_DIR/${DB_NAME}_${STAMP}.sql.gz"
TMP_FILE="${OUT_FILE}.tmp"

echo "[backup] 开始备份 ${DB_HOST}:${DB_PORT}/${DB_NAME} -> ${OUT_FILE}"
MYSQL_PWD="$DB_PASS" mysqldump \
  -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" \
  --single-transaction --quick --no-tablespaces --triggers --routines \
  "$DB_NAME" | gzip -c > "$TMP_FILE"

# 校验备份文件非空且 gzip 完整，避免把损坏文件当成有效备份
if [[ ! -s "$TMP_FILE" ]] || ! gzip -t "$TMP_FILE" >/dev/null 2>&1; then
  rm -f "$TMP_FILE"
  echo "[backup] 备份文件为空或校验失败，已清理临时文件" >&2
  exit 1
fi
mv "$TMP_FILE" "$OUT_FILE"

# 清理超过保留天数的旧备份
find "$BACKUP_DIR" -name "${DB_NAME}_*.sql.gz" -type f -mtime "+${RETENTION_DAYS}" -delete

SIZE="$(du -h "$OUT_FILE" | cut -f 1)"
echo "[backup] 备份完成: ${OUT_FILE} (${SIZE})，保留 ${RETENTION_DAYS} 天"

# 可选异地同步：配置 BACKUP_SYNC_CMD 后，用环境变量 BACKUP_FILE 传入刚生成的备份路径
# 示例：BACKUP_SYNC_CMD='ossutil cp "$BACKUP_FILE" oss://your-bucket/leixi-backups/'
if [[ -n "${BACKUP_SYNC_CMD:-}" ]]; then
  echo "[backup] 开始同步备份到异地..."
  BACKUP_FILE="$OUT_FILE" bash -c "$BACKUP_SYNC_CMD"
  echo "[backup] 异地同步完成"
fi
