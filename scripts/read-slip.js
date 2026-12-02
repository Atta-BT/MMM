// อ่านสลิปจากไฟล์รูปในเครื่อง ใช้ตรวจ/ปรับตัวแยกข้อมูล ไม่แตะฐานข้อมูล
// รัน: node scripts\read-slip.js <ไฟล์รูป หรือโฟลเดอร์> [--text]
//   --text  แสดงข้อความที่ OCR อ่านได้ด้วย (มีชื่อและเลขบัญชี อย่าแชร์ต่อ)
import fs from 'node:fs';
import path from 'node:path';
import { ocrImage, parseSlip } from '../src/slip.js';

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
  const started = Date.now();
  const text = await ocrImage(fs.readFileSync(file));
  console.log(`\n=== ${path.basename(file)} (${Date.now() - started} ms)`);
  if (showText) console.log(`--- ข้อความ OCR ---\n${text.trim()}\n--- ผลที่แยกได้ ---`);
  console.log(parseSlip(text));
}
