// อ่านสลิปจากไฟล์รูปในเครื่อง ใช้ตรวจ/ปรับตัวแยกข้อมูล ไม่แตะฐานข้อมูล
// รัน: node scripts\read-slip.js <ไฟล์รูป หรือโฟลเดอร์> [--text]
//   --text  แสดงข้อความที่ OCR อ่านได้ทั้ง psm 6 และ psm 4 (มีชื่อและเลขบัญชี อย่าแชร์ต่อ)
import fs from 'node:fs';
import path from 'node:path';
import { ocrImage, readSlip } from '../src/slip.js';

const args = process.argv.slice(2);
const showText = args.includes('--text');
const target = args.find((a) => !a.startsWith('--'));
if (!target) {
  console.error('ใช้: node scripts\\read-slip.js <ไฟล์รูป หรือโฟลเดอร์> [--text]');
  process.exit(1);
}

const files = fs.statSync(target).isDirectory()
  ? fs.readdirSync(target).filter((f) => /\.(jpe?g|png|webp|bmp)$/i.test(f)).map((f) => path.join(target, f))
  : [target];

for (const file of files) {
  const buf = fs.readFileSync(file);
  console.log(`\n=== ${path.basename(file)}`);
  if (showText) {
    for (const psm of [6, 4]) console.log(`--- ข้อความ OCR (psm ${psm}) ---\n${(await ocrImage(buf, psm)).trim()}`);
    console.log('--- ผลที่แยกได้ ---');
  }
  const started = Date.now();
  const slip = await readSlip(buf);
  console.log(slip, `(${Date.now() - started} ms)`);
}
