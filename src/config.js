// ตรวจค่า config (.env) ตอนเปิดระบบ แล้วบอกวิธีแก้เป็นภาษาไทย
// - fatal: รันต่อไม่ได้อยู่แล้ว (ปล่อยไว้ก็พัง) → หยุดระบบพร้อมบอกวิธีแก้
// - warn: ระบบทำงานต่อได้ แต่บางส่วนจะใช้ไม่ได้หรือทำงานไม่ตรงที่ตั้งใจ
// ห้ามใส่ค่าของ secret / token ลงในข้อความ (ข้อความไปลง log)
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';

export const DEFAULT_REMIND_HOUR = 9;
export const DEFAULT_TESSERACT =
  process.platform === 'win32' ? 'C:\\Program Files\\Tesseract-OCR\\tesseract.exe' : 'tesseract';

/**
 * ชั่วโมงส่งแจ้งเตือน: 0–23 = ส่งตอนนั้น, ตั้งแต่ 24 ขึ้นไป = ปิดแจ้งเตือน (เทสต์ใช้ 99)
 * ว่างหรืออ่านไม่ออก → ค่าเริ่มต้น 9 โมง
 */
export function parseRemindHour(value) {
  const s = String(value ?? '').trim();
  if (!/^\d+$/.test(s)) return DEFAULT_REMIND_HOUR;
  return Number(s);
}

const validTimeZone = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/**
 * ตรวจค่าใน env คืนรายการปัญหา [{ level: 'fatal' | 'warn', key, message }]
 * exists: ใช้ตรวจว่ามีไฟล์ (เปลี่ยนได้ในเทสต์)
 */
export function checkConfig(env = process.env, { exists = fs.existsSync } = {}) {
  const issues = [];
  const fatal = (key, message) => issues.push({ level: 'fatal', key, message });
  const warn = (key, message) => issues.push({ level: 'warn', key, message });
  const get = (key) => env[key] ?? '';

  // ช่องว่างหัวท้าย: มักเกิดจากคัดลอกมาเกิน ทำให้ค่าผิดแบบมองไม่เห็น
  for (const key of ['LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN', 'PUBLIC_URL', 'LINE_OWNER_ID']) {
    const v = get(key);
    if (v && v !== v.trim()) warn(key, `${key} มีช่องว่างหัวหรือท้าย ลบช่องว่างใน .env ออก`);
  }

  // ---------- หยุดระบบ ----------
  const port = get('PORT').trim();
  if (port && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    fatal('PORT', `PORT="${port}" ไม่ใช่เลขพอร์ต ต้องเป็นตัวเลข 1–65535 (ค่าปกติคือ 3000 ซึ่ง Caddy ส่งต่อมาที่พอร์ตนี้)`);
  }
  const host = get('HOST').trim();
  if (host && !net.isIP(host) && host !== 'localhost') {
    fatal('HOST', `HOST="${host}" ต้องเป็น IP เช่น 127.0.0.1 (ค่าเริ่มต้น รับเฉพาะในเครื่องผ่าน Caddy) หรือ 0.0.0.0 (ใน Docker) หรือลบบรรทัดนี้ออก`);
  }
  const tz = get('APP_TZ').trim();
  if (tz && !validTimeZone(tz)) {
    fatal('APP_TZ', `APP_TZ="${tz}" ไม่ใช่ชื่อโซนเวลา ใช้แบบ Asia/Bangkok หรือลบบรรทัดนี้ออก (ค่าเริ่มต้นคือ Asia/Bangkok)`);
  }

  // ---------- LINE ----------
  const secret = get('LINE_CHANNEL_SECRET').trim();
  if (!secret) {
    warn('LINE_CHANNEL_SECRET', 'ยังไม่ได้ตั้ง LINE_CHANNEL_SECRET — LINE bot จะยังใช้ไม่ได้ (คัดลอกจาก LINE Developers > channel > Basic settings > Channel secret)');
  } else if (!/^[0-9a-f]{32}$/i.test(secret)) {
    const problem = secret.length !== 32
      ? `ควรยาว 32 ตัว แต่ที่ตั้งไว้ยาว ${secret.length} ตัว`
      : 'ยาวครบ 32 ตัว แต่มีตัวอักษรที่ไม่ใช่ 0-9 a-f ปนอยู่';
    warn('LINE_CHANNEL_SECRET', `LINE_CHANNEL_SECRET ${problem} — ตรวจลายเซ็น webhook จะไม่ผ่าน คัดลอกใหม่จาก Basic settings > Channel secret`);
  }
  const token = get('LINE_CHANNEL_ACCESS_TOKEN').trim();
  if (!token) {
    warn('LINE_CHANNEL_ACCESS_TOKEN', 'ยังไม่ได้ตั้ง LINE_CHANNEL_ACCESS_TOKEN — บอทจะตอบกลับและอ่านรูปสลิปไม่ได้ (ออกได้ที่ LINE Developers > Messaging API > Channel access token)');
  } else if (token.length < 100 || /\s/.test(token)) {
    warn('LINE_CHANNEL_ACCESS_TOKEN', `LINE_CHANNEL_ACCESS_TOKEN ดูไม่ครบ (ยาว ${token.length} ตัว ปกติยาวกว่า 100 ตัวและไม่มีช่องว่าง) คัดลอกใหม่จาก Messaging API > Channel access token`);
  }
  const owner = get('LINE_OWNER_ID').trim();
  if (owner && !/^U[0-9a-f]{32}$/.test(owner)) {
    warn('LINE_OWNER_ID', 'LINE_OWNER_ID ต้องขึ้นต้นด้วย U ตามด้วย 0-9 a-f 32 ตัว (ไม่ใช่ LINE ID ที่ใช้เพิ่มเพื่อน) ถ้าไม่แน่ใจให้ลบบรรทัดนี้ แล้วเชื่อมด้วยรหัสเชื่อมในหน้าเว็บแทน');
  }

  // ---------- เว็บ ----------
  const url = get('PUBLIC_URL').trim();
  if (!url) {
    warn('PUBLIC_URL', 'ยังไม่ได้ตั้ง PUBLIC_URL — บอทจะส่งลิงก์หน้าเว็บให้ผู้ใช้ไม่ได้ (ตั้งเป็น https://โดเมนของคุณ)');
  } else {
    let u = null;
    try { u = new URL(url); } catch {}
    if (!u || u.protocol !== 'https:') {
      warn('PUBLIC_URL', `PUBLIC_URL="${url}" ต้องเป็นลิงก์เต็มที่ขึ้นต้นด้วย https:// เช่น https://example.sslip.io (LINE เปิดลิงก์ http ในการ์ดไม่ได้)`);
    }
  }

  // ---------- แจ้งเตือน ----------
  const hour = get('REMIND_HOUR').trim();
  if (hour && !/^\d+$/.test(hour)) {
    warn('REMIND_HOUR', `REMIND_HOUR="${hour}" ไม่ใช่ตัวเลข จะใช้ ${DEFAULT_REMIND_HOUR} โมงแทน (ตั้งเป็น 0–23 ตามเวลาไทย)`);
  } else if (hour && Number(hour) > 23) {
    warn('REMIND_HOUR', `REMIND_HOUR=${hour} → ปิดแจ้งเตือนบิลรายวัน (ถ้าจะเปิด ตั้งเป็น 0–23)`);
  }

  // ---------- อ่านสลิป ----------
  const tesseract = get('TESSERACT_PATH').trim() || DEFAULT_TESSERACT;
  if (path.isAbsolute(tesseract)) {
    if (!exists(tesseract)) {
      warn('TESSERACT_PATH', `ไม่พบ Tesseract ที่ ${tesseract} — ส่งรูปสลิปแล้วบอทจะอ่านไม่ได้ ติดตั้งด้วย windows\\install-tesseract.ps1 (Admin) หรือตั้ง TESSERACT_PATH`);
    } else if (!exists(path.join(path.dirname(tesseract), 'tessdata', 'tha.traineddata'))) {
      warn('TESSERACT_PATH', 'Tesseract ยังไม่มีภาษาไทย (tessdata\\tha.traineddata) — อ่านชื่อในสลิปไม่ได้ รัน windows\\install-tesseract.ps1 อีกครั้ง');
    }
  }

  return issues;
}

/** ตรวจแล้วเขียนลง log; ถ้ามีปัญหาระดับ fatal คืน false (ผู้เรียกควรหยุดระบบ) */
export function reportConfig(log, env = process.env, opts) {
  const issues = checkConfig(env, opts);
  for (const i of issues) (i.level === 'fatal' ? log.error : log.warn)(`[config] ${i.message}`);
  return !issues.some((i) => i.level === 'fatal');
}
