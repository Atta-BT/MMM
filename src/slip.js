// อ่านสลิปโอนเงินจากรูป: OCR ด้วย Tesseract (โปรแกรมภายนอก ไม่ใช่ npm) แล้วแยกข้อมูลจากข้อความ
// รูปไม่ออกนอกเครื่อง: เขียนเป็นไฟล์ชั่วคราว อ่านเสร็จแล้วลบทันที
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { now } from './time.js';
import { DEFAULT_TESSERACT } from './config.js';

const TESSERACT = process.env.TESSERACT_PATH || DEFAULT_TESSERACT;
const OCR_TIMEOUT = 60_000;

// อ่านทีละรูป กันเครื่องทำงานหนักเมื่อส่งมาหลายรูปพร้อมกัน
let queue = Promise.resolve();

/**
 * OCR รูป (Buffer) คืนข้อความ; ถ้าไม่พบโปรแกรม tesseract จะ throw error ที่มี code = 'ENOENT'
 * psm 6 = อ่านเป็นบล็อกเดียว ให้หัวข้อกับค่าอยู่บรรทัดเดียวกัน (เช่น "จำนวนเงิน 1,500.00 บาท")
 * psm 4 = อ่านเป็นคอลัมน์ที่ตัวอักษรหลายขนาด (อ่านยอดตัวใหญ่ของ K PLUS ได้ แต่อ่านเลขอ้างอิงพลาดบ่อยกว่า)
 */
export function ocrImage(buf, psm = 6) {
  const job = queue.then(() => runTesseract(buf, psm));
  queue = job.catch(() => {});
  return job;
}

/** รวมผลอ่าน 2 รอบ: ใช้ค่าจากรอบแรกก่อน เติมเฉพาะช่องที่รอบแรกอ่านไม่ได้ */
export function mergeSlips(first, second) {
  const out = { ...first };
  for (const k of Object.keys(second)) out[k] ??= second[k];
  return out;
}

/** อ่านสลิปจากรูป: psm 6 ก่อน ถ้ายังขาดยอด/วันที่/เลขอ้างอิง อ่านซ้ำด้วย psm 4 */
export async function readSlip(buf, today = now().date) {
  const first = parseSlip(await ocrImage(buf, 6), today);
  if (first.amount && first.date && first.ref) return first;
  // วันที่ของแต่ละรอบเทียบกับเลขอ้างอิงของรอบนั้นแล้ว รวมผลแล้วเทียบอีกครั้ง (เลขอ้างอิงอาจได้จากอีกรอบ)
  return checkDateWithRef(mergeSlips(first, parseSlip(await ocrImage(buf, 4), today)), today);
}

async function runTesseract(buf, psm) {
  const file = path.join(os.tmpdir(), `money-bot-slip-${crypto.randomUUID()}.img`);
  await fs.writeFile(file, buf);
  try {
    return await new Promise((resolve, reject) => {
      execFile(
        TESSERACT,
        // preserve_interword_spaces: ถ้าไม่ใส่ Tesseract จะเว้นวรรคระหว่างอักษรไทยทุกตัว ("เล ข ท ี ่")
        [file, 'stdout', '-l', 'tha+eng', '--psm', String(psm), '-c', 'preserve_interword_spaces=1'],
        { timeout: OCR_TIMEOUT, maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => (err ? reject(err) : resolve(stdout))
      );
    });
  } finally {
    await fs.rm(file, { force: true });
  }
}

// ---------------- แยกข้อมูลจากข้อความ OCR ----------------
const THAI_MONTHS = [
  ['มค', 'มกราคม'], ['กพ', 'กุมภาพันธ์'], ['มีค', 'มีนาคม'], ['เมย', 'เมษายน'],
  ['พค', 'พฤษภาคม'], ['มิย', 'มิถุนายน'], ['กค', 'กรกฎาคม'], ['สค', 'สิงหาคม'],
  ['กย', 'กันยายน'], ['ตค', 'ตุลาคม'], ['พย', 'พฤศจิกายน'], ['ธค', 'ธันวาคม'],
];
const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function monthIndex(word) {
  const w = word.replace(/[.\s]/g, '').toLowerCase();
  if (!w) return -1;
  const th = THAI_MONTHS.findIndex(([short, full]) => w === short || w === full);
  if (th >= 0) return th;
  return EN_MONTHS.findIndex((m) => w.startsWith(m) && w.length <= 9);
}

/** ปีจากสลิป → ค.ศ. ("69" / "2569" / "2026" / "26") ปี 2 หลักเลือกแบบที่ใกล้ปีปัจจุบันที่สุด */
function toYear(y, thisYear) {
  const n = Number(y);
  if (y.length === 4) return n > 2400 ? n - 543 : n;
  const ce = 2000 + n;
  const be = 2500 + n - 543;
  return Math.abs(ce - thisYear) <= Math.abs(be - thisYear) ? ce : be;
}

const pad = (n) => String(n).padStart(2, '0');

function validDate(y, m, d, today) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  if (iso > today) return null; // สลิปจากอนาคต = อ่านผิด
  const [ty, tm, td] = today.split('-').map(Number);
  if ((Date.UTC(ty, tm - 1, td) - dt.getTime()) / 86400000 > 366 * 2) return null; // เก่าเกิน 2 ปี น่าจะอ่านผิด
  return iso;
}

const daysBefore = (iso, today) => (Date.parse(today) - Date.parse(iso)) / 86400000;

// ชื่อเดือนที่ OCR อ่านสลับกันได้ (เจอจริง: "ธ.ค." อ่านเป็น "ส.ค." ตัว ธ กับ ส คล้ายกัน)
const CONFUSABLE_MONTH = { 7: 11, 11: 7 }; // ส.ค. (index 7) ↔ ธ.ค. (index 11)
const RECENT_DAYS = 45;

/**
 * วันที่จากชื่อเดือน: ถ้าเป็นเดือนที่สับสนได้ และวันที่ที่อ่านได้เก่ากว่า 45 วัน
 * แต่ถ้าเป็นอีกเดือนจะอยู่ใน 45 วันล่าสุด → ใช้อีกเดือน (สลิปส่วนใหญ่ส่งไม่นานหลังโอน)
 */
function namedDate(y, mi, d, today) {
  const iso = validDate(y, mi + 1, d, today);
  const alt = CONFUSABLE_MONTH[mi];
  if (alt === undefined) return iso;
  // เดือนอื่นอาจตกไปปีก่อน (เช่น อ่าน "ธ.ค." ในเดือนสิงหาคม → ธ.ค. ปีที่แล้วเก่าเกินไป ส.ค. ปีนี้ใกล้กว่า)
  const alts = [validDate(y, alt + 1, d, today), validDate(y - 1, alt + 1, d, today)].filter(Boolean);
  const best = alts.find((a) => daysBefore(a, today) <= RECENT_DAYS);
  if (best && (!iso || daysBefore(iso, today) > RECENT_DAYS)) return best;
  return iso;
}

function findDate(text, today) {
  const thisYear = Number(today.slice(0, 4));
  // "2 ธ.ค. 69", "02 ธ.ค. 2569", "2 ธันวาคม 2569", "02 Dec 2025"
  const named = /(?<!\d)(\d{1,2})\s*([\u0E01-\u0E4F][\u0E01-\u0E4F.\s]{1,14}?|[A-Za-z]{3,9}\.?)\s*(\d{4}|\d{2})(?![\d:.])/g;
  for (const m of text.matchAll(named)) {
    const mi = monthIndex(m[2]);
    if (mi < 0) continue;
    // ชื่อเดือนภาษาอังกฤษไม่สับสนแบบนี้ ใช้ตามที่อ่านได้
    const iso = /[A-Za-z]/.test(m[2])
      ? validDate(toYear(m[3], thisYear), mi + 1, Number(m[1]), today)
      : namedDate(toYear(m[3], thisYear), mi, Number(m[1]), today);
    if (iso) return iso;
  }
  // "02/12/2569", "02-12-25"
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/g)) {
    const iso = validDate(toYear(m[3], thisYear), Number(m[2]), Number(m[1]), today);
    if (iso) return iso;
  }
  return null;
}

const AMOUNT_LABEL = /(จำนวนเงิน|จํานวนเงิน|จำนวน|จํานวน|ยอดเงิน|ยอดโอน|ยอดชำระ|ยอดชําระ|amount|total)/i;
const NOT_AMOUNT = /(ค่าธรรมเนียม|ค่าธรรม|ธรรมเนียม|fee|คงเหลือ|balance|ยอดเงินคงเหลือ)/i;
const NUMBER = /(?<![\d.,])(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d,]*\d)/;

function toAmount(s) {
  const a = Number(s.replace(/,/g, ''));
  return a > 0 && a < 1e9 ? Math.round(a * 100) / 100 : null;
}

/** ตัดเลขบัญชี/วันเวลาออกก่อนหาตัวเลขยอดเงิน */
const stripNoise = (s) =>
  s
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')        // เวลา
    .replace(/[xX*•%]{2,}[\dxX*•%-]*/g, ' ')              // เลขบัญชีที่ปิดบางส่วน (K PLUS อ่านได้เป็น %)
    .replace(/\d{3,4}-\d{1,6}-\d{1,6}(?:-\d+)?/g, ' ');   // เลขบัญชีมีขีด

function findAmount(lines) {
  // 1) บรรทัดที่มีหัวข้อ "จำนวนเงิน" → ตัวเลขหลังหัวข้อ หรือบรรทัดถัดไป
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(AMOUNT_LABEL);
    if (!m || NOT_AMOUNT.test(lines[i])) continue;
    const after = stripNoise(lines[i].slice(m.index + m[0].length));
    const here = after.match(NUMBER);
    if (here && toAmount(here[1])) return toAmount(here[1]);
    const next = lines[i + 1];
    if (next && !NOT_AMOUNT.test(next) && !AMOUNT_LABEL.test(next)) {
      const n = stripNoise(next).match(NUMBER);
      if (n && toAmount(n[1])) return toAmount(n[1]);
    }
  }
  // 2) ไม่มีหัวข้อ: ตัวเลขที่ตามด้วย "บาท"/THB หรือมีทศนิยม 2 ตำแหน่ง
  for (const line of lines) {
    if (NOT_AMOUNT.test(line)) continue;
    const s = stripNoise(line);
    const m =
      s.match(/(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:บาท|บ\.|THB|฿)/i) ||
      s.match(/(?<![\d.,])(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?![\d,]*\d)/);
    if (m && toAmount(m[1])) return toAmount(m[1]);
  }
  return null;
}

const REF_LABEL =
  /(เลขที่รายการ|รหัสอ้างอิง|เลขอ้างอิง|หมายเลขอ้างอิง|เลขที่อ้างอิง|transaction\s*(?:id|no\.?|ref\.?)|ref(?:erence)?\.?\s*(?:no\.?|number|id)?)\s*[:：]?/i;

/** เลขอ้างอิงที่ขึ้นต้นด้วยวันที่ทำรายการ (เช่น "20261205..." หลายธนาคารเป็นแบบนี้) → "2026-12-05" */
export function refDate(ref, today = now().date) {
  const m = String(ref || '').match(/^(20\d{2})(\d{2})(\d{2})/);
  return m ? validDate(Number(m[1]), Number(m[2]), Number(m[3]), today) : null;
}

// เลขอ้างอิงที่ขึ้นต้นด้วยวันที่จริงยาว 20 ตัวขึ้นไป ถ้าสั้นกว่านี้ = OCR อ่านได้แค่ส่วนหน้า
// (เจอจริง: ได้แค่ 9 หลัก "YYYYMMDD" + 1 ตัว สลิปคนละใบในวันเดียวกันจะได้เลขเดียวกัน ถูกมองว่าซ้ำ)
const MIN_DATED_REF = 16;

function findRef(lines, today) {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(REF_LABEL);
    if (!m) continue;
    // K PLUS: เลขอ้างอิงอยู่ใต้หัวข้อ 2 บรรทัด (มีคำว่า "สแกน" คั่น)
    for (const s of [lines[i].slice(m.index + m[0].length), lines[i + 1] || '', lines[i + 2] || '']) {
      const code = s.replace(/\s+/g, '').match(/[A-Za-z0-9]{8,40}/);
      if (!code || !/\d{4}/.test(code[0])) continue;
      if (refDate(code[0], today) && code[0].length < MIN_DATED_REF) return null; // ถูกตัด ไม่ใช้ (รอบ psm 4 อาจอ่านได้เต็ม)
      return code[0];
    }
  }
  return null;
}

/**
 * เทียบวันที่ที่อ่านได้กับวันที่ในเลขอ้างอิง (ตัวเลขใน OCR แม่นกว่าชื่อเดือนภาษาไทย)
 * - อ่านวันที่ไม่ได้ → ใช้วันที่จากเลขอ้างอิง
 * - วันตรงกันแต่เดือนหรือปีต่าง (อ่านชื่อเดือน/ปีผิด) → ใช้วันที่จากเลขอ้างอิง
 * - ต่างกันแบบอื่น (เช่น โอนตอนเที่ยงคืน วันในเลขอ้างอิงคลาดไป 1 วัน) → ใช้ที่อ่านได้ตามเดิม
 */
export function checkDateWithRef(slip, today = now().date) {
  const rd = refDate(slip.ref, today);
  if (!rd || rd === slip.date) return slip;
  if (!slip.date || slip.date.slice(8) === rd.slice(8)) return { ...slip, date: rd };
  return slip;
}

// คำนำหน้าชื่อบุคคล/ร้าน ใช้เดาบรรทัดชื่อในสลิปที่ไม่มีหัวข้อ (เช่น K PLUS)
const NAME_PREFIX = /^(น[่้]?าย|นางสาว|นาง|น\.ส\.?|ด\.ช\.?|ด\.ญ\.?|mr\.?|mrs\.?|ms\.?|miss|บริษัท|บจก\.?|หจก\.?|ร้าน)\s*\S/i;
const TO_LABEL = /^(ไปยัง|ไปที่|ไปที|โอนให้|โอนไปยัง|ผู้รับ(?:เงิน)?|ถึง|to|receiver)\s*[:：]?\s*/i;
const FROM_LABEL = /^(จาก|ผู้โอน|ผู้ส่ง|from|sender)\s*[:：]?\s*/i;

function cleanName(s) {
  const name = stripNoise(String(s))
    .replace(/\s(?:เลขที่บัญชี|บัญชี|ธนาคาร|account|acc\.|bank)[\s\S]*$/i, '') // \b ใช้กับอักษรไทยไม่ได้
    .replace(/[|\\_=<>~^`"@©®•→↓]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // ต้องมีตัวอักษรอย่างน้อย 2 ตัว (ไม่ใช่เลขบัญชีล้วน)
  if ((name.match(/[A-Za-z\u0E01-\u0E2E]/g) || []).length < 2) return null;
  return Array.from(name).slice(0, 60).join('');
}

function findByLabel(lines, label) {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(label);
    if (!m) continue;
    const name = cleanName(lines[i].slice(m[0].length)) || cleanName(lines[i + 1] || '');
    if (name) return name;
  }
  return null;
}

/**
 * แยกข้อมูลจากข้อความ OCR ของสลิป
 * คืน { amount, date, ref, receiver, sender } (ช่องที่อ่านไม่ได้เป็น null)
 */
export function parseSlip(text, today = now().date) {
  const lines = String(text || '')
    .replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0x0e50)) // เลขไทย → อารบิก
    .replace(/\u0E4D\u0E32/g, 'ำ') // "ํา" ที่ OCR แยกเป็น 2 ตัว → "ำ"
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t\u00A0]+/g, ' ').trim())
    .filter(Boolean);

  let receiver = findByLabel(lines, TO_LABEL);
  let sender = findByLabel(lines, FROM_LABEL);
  if (!receiver || !sender) {
    // สลิปไม่มีหัวข้อ: ชื่อแรกคือผู้โอน ชื่อที่สองคือผู้รับ
    const names = lines
      .map((l) => l.replace(/^[^A-Za-zก-ฮเ-ไ]+/, '')) // ตัดสัญลักษณ์ที่ OCR อ่านเกินมาหน้าชื่อ
      .filter((l) => NAME_PREFIX.test(l))
      .map((l) => cleanName(l.replace(/^น[่้]าย/, 'นาย'))) // OCR อ่าน "นาย" เป็น "น่าย"
      .filter(Boolean);
    if (names.length >= 2) {
      sender ||= names[0];
      receiver ||= names[1];
    }
  }

  return checkDateWithRef({
    amount: findAmount(lines),
    date: findDate(lines.join('\n'), today),
    ref: findRef(lines, today),
    receiver,
    sender,
  }, today);
}
