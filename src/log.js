// log ของระบบ: ทุกบรรทัดมีเวลาไทยนำหน้า เช่น [2026-12-02 13:45:01] INFO ...
// ตั้ง LOG_FILE (เช่น logs\app.log) เพื่อเขียนลงไฟล์ และหมุนไฟล์เองเมื่อเกิน 5 MB
// (app.log → app.1.log → … เก็บไว้ทั้งหมด 5 ไฟล์) ถ้าไม่ตั้ง จะเขียนออกหน้าจอ (stdout/stderr)
// ห้าม log รหัสผ่าน token หรือข้อความเต็มที่ผู้ใช้พิมพ์
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { now } from './time.js';

const MB = 1024 * 1024;

export function createLogger({ file = '', maxBytes = 5 * MB, keep = 5 } = {}) {
  let size = -1;          // ขนาดไฟล์ปัจจุบัน (-1 = ยังไม่ได้อ่าน)
  let retryRotateAt = 0;  // ถ้าหมุนไฟล์ไม่สำเร็จ รอเวลานี้ก่อนลองใหม่

  const { dir, name, ext } = file ? path.parse(file) : {};
  const nth = (i) => path.join(dir, `${name}.${i}${ext}`);

  function rotate() {
    try {
      fs.rmSync(nth(keep - 1), { force: true });
      for (let i = keep - 2; i >= 1; i--) {
        if (fs.existsSync(nth(i))) fs.renameSync(nth(i), nth(i + 1));
      }
      if (keep > 1) fs.renameSync(file, nth(1));
      else fs.rmSync(file, { force: true });
      size = 0;
    } catch (err) {
      // เช่น มีโปรแกรมอื่นเปิดไฟล์ค้างไว้บน Windows: เขียนต่อไฟล์เดิมไปก่อน แล้วลองใหม่ใน 1 นาที
      retryRotateAt = Date.now() + 60_000;
      process.stderr.write(`[log] หมุนไฟล์ log ไม่สำเร็จ: ${err.message}\n`);
    }
  }

  function toFile(line) {
    if (size < 0) {
      fs.mkdirSync(dir, { recursive: true });
      try { size = fs.statSync(file).size; } catch { size = 0; }
    }
    if (size >= maxBytes && Date.now() >= retryRotateAt) rotate();
    fs.appendFileSync(file, line);
    size += Buffer.byteLength(line);
  }

  function write(level, args) {
    let stamp;
    try {
      stamp = now().stamp;
    } catch {
      stamp = `${new Date().toISOString()} UTC`; // APP_TZ ผิด: ยังต้องเขียน log บอกวิธีแก้ได้
    }
    const line = `[${stamp}] ${level} ${util.format(...args)}\n`;
    if (file) {
      try { return toFile(line); } catch (err) {
        process.stderr.write(`[log] เขียนไฟล์ log ไม่ได้: ${err.message}\n`);
      }
    }
    (level === 'INFO' ? process.stdout : process.stderr).write(line);
  }

  return {
    info: (...a) => write('INFO', a),
    warn: (...a) => write('WARN', a),
    error: (...a) => write('ERROR', a),
  };
}

export const log = createLogger({ file: process.env.LOG_FILE ? path.resolve(process.env.LOG_FILE) : '' });
