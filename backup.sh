#!/bin/sh
# สำรองฐานข้อมูลไปไว้ที่โฟลเดอร์ backups/ และเก็บย้อนหลัง 30 วัน
# ใช้: ./backup.sh   (หรือตั้ง cron ให้รันทุกคืน)
set -e
cd "$(dirname "$0")"
mkdir -p backups
STAMP=$(date +%Y-%m-%d_%H%M)

# VACUUM INTO = คัดลอกฐานข้อมูลแบบปลอดภัย แม้ระบบกำลังทำงานอยู่
docker compose exec -T app node --disable-warning=ExperimentalWarning -e "
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const out = '/app/data/backup.tmp.db';
try { fs.unlinkSync(out); } catch {}
new DatabaseSync('/app/data/money.db').exec(\"VACUUM INTO '\" + out + \"'\");
"

docker compose cp app:/app/data/backup.tmp.db "backups/money-$STAMP.db"
docker compose exec -T app rm -f /app/data/backup.tmp.db

# ลบไฟล์สำรองที่เก่ากว่า 30 วัน
find backups -name 'money-*.db' -mtime +30 -delete

echo "สำรองแล้ว: backups/money-$STAMP.db"
