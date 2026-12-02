// สำรองฐานข้อมูล ใช้ได้ทั้ง Windows และ Linux
// รัน: node scripts/backup.js  (รันจากโฟลเดอร์ money-bot)
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.DATA_DIR || path.resolve('data');
const outDir = process.env.BACKUP_DIR || path.resolve('backups');
const keepDays = Number(process.env.BACKUP_KEEP_DAYS || 30);
const tz = process.env.APP_TZ || 'Asia/Bangkok';

const src = path.join(dataDir, 'money.db');
if (!fs.existsSync(src)) {
  console.error('ไม่พบฐานข้อมูล:', src);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
// "2026-12-02 10:05:33" -> "2026-12-02_1005"
const stamp = new Date()
  .toLocaleString('sv-SE', { timeZone: tz })
  .replace(' ', '_')
  .replace(/:/g, '')
  .slice(0, 15);
const out = path.join(outDir, `money-${stamp}.db`);
try { fs.unlinkSync(out); } catch {}

// VACUUM INTO = คัดลอกแบบปลอดภัย แม้ระบบกำลังทำงานอยู่
const db = new DatabaseSync(src);
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();

// ลบไฟล์สำรองที่เก่ากว่ากำหนด
const cutoff = Date.now() - keepDays * 86400000;
for (const f of fs.readdirSync(outDir)) {
  if (!/^money-.*\.db$/.test(f)) continue;
  const p = path.join(outDir, f);
  if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
}

console.log(`[${new Date().toLocaleString('sv-SE', { timeZone: tz })}] สำรองแล้ว: ${out}`);
