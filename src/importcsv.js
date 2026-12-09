// นำเข้ารายการจากไฟล์ CSV (PLAN 4.4): อ่าน CSV, เดาคอลัมน์, แปลงวันที่/จำนวนเงิน/ประเภท/หมวด, หารายการซ้ำ
// ไฟล์นี้ไม่แตะฐานข้อมูล (server.js ส่งกระเป๋าและรายการเดิมมาให้) จึงทดสอบได้ตรงๆ
import { ALL_CATEGORIES, INCOME_CATEGORY, DEFAULT_CATEGORY } from './categories.js';
import { guessCategory } from './parser.js';
import { findAccount } from './accounts.js';
import { monthIndex } from './slip.js';
import { addDays } from './time.js';

export const IMPORT_FIELDS = ['date', 'type', 'amount', 'category', 'note', 'account'];
export const DEFAULT_TYPES = ['expense', 'income', 'sign']; // ไม่มีคอลัมน์ประเภท: รายจ่ายทั้งหมด / รายรับทั้งหมด / ดูจากเครื่องหมาย
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_CHARS = 3_000_000;
export const OLDEST_DATE = '2000-01-01';
const NOTE_MAX = 200;
const CATEGORY_MAX = 50;
const round2 = (n) => Math.round(n * 100) / 100;

// ---------------- อ่าน CSV ----------------
/** ตัวคั่นจากบรรทัดแรก (นับเฉพาะนอกเครื่องหมายคำพูด): , ; หรือ tab */
function detectDelimiter(text) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (const c of text) {
    if (c === '"') q = !q;
    else if (!q && (c === '\n' || c === '\r')) break;
    else if (!q && c in counts) counts[c]++;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]; // เท่ากัน = , ก่อน
  return n ? best : ',';
}

/** CSV ตามมาตรฐาน (ช่องที่มี , " หรือขึ้นบรรทัดใหม่อยู่ใน "...") คืน { delimiter, rows: [[ช่อง]] } ข้ามบรรทัดว่าง */
export function parseCsv(input) {
  const text = String(input ?? '').replace(/^﻿/, '');
  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let wasQuoted = false;
  const endCell = () => { row.push(wasQuoted ? cell : cell.trim()); cell = ''; wasQuoted = false; };
  const endRow = () => { endCell(); if (row.some((c) => c !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell.trim() === '' && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
      cell = '';
    } else if (c === delimiter) endCell();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else if (!(wasQuoted && /\s/.test(c))) cell += c; // ช่องว่างหลัง "..." ไม่นับ
  }
  if (cell !== '' || row.length) endRow();
  return { delimiter, rows };
}

// ---------------- แปลงค่าในช่อง ----------------
const pad = (n) => String(n).padStart(2, '0');
/** ปีในไฟล์ → ค.ศ.: 69 = พ.ศ. 2569, 26 = ค.ศ. 2026, 2569 = พ.ศ. */
export const fullYear = (y) => (y < 100 ? (y >= 50 ? 2500 + y - 543 : 2000 + y) : y > 2400 ? y - 543 : y);

export function isoDate(y, m, d) {
  y = fullYear(y);
  const s = `${y}-${pad(m)}-${pad(d)}`;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
}

/**
 * วันที่ในไฟล์ → YYYY-MM-DD หรือ null
 * รับ 2026-12-09, 2026/12/09, 9/12/2569, 09-12-26, 9 ธ.ค. 69, 9 ธันวาคม 2569, 9 Dec 2026 (มีเวลาต่อท้ายได้)
 * แบบ วัน/เดือน/ปี ก่อนเสมอ เว้นแต่ช่องที่สองเกิน 12 (เช่น 12/25/2026 จาก Excel แบบอเมริกัน)
 */
export function parseDateCell(input) {
  const s = String(input ?? '').trim().replace(/[T\s]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:น\.|[AaPp][Mm]))?(?:Z|[+-]\d{2}:?\d{2})?$/, '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/);
  if (m) {
    const [a, b] = [+m[1], +m[2]];
    return b > 12 && a <= 12 ? isoDate(+m[3], a, b) : isoDate(+m[3], b, a);
  }
  m = s.match(/^(\d{1,2})[\s-]*([^\d\s-][^\d]*?)[\s-]*(\d{4}|\d{2})$/);
  if (m) {
    const mi = monthIndex(m[2]);
    return mi >= 0 ? isoDate(+m[3], mi + 1, +m[1]) : null;
  }
  return null;
}

/** จำนวนเงิน → ตัวเลข (ติดลบได้) หรือ null: 1,234.50 / -60 / (60) / 60- / ฿60 / 60 บาท */
export function parseAmountCell(input) {
  let t = String(input ?? '').replace(/[\s฿]|บาท|thb/gi, '');
  // จุลภาคตามด้วยเลข 1–2 ตัวท้ายสุด = จุดทศนิยมแบบยุโรป (1.234,50 / 60,5) เพราะหลักพันมี 3 ตัวเสมอ
  if (/,\d{1,2}\)?-?$/.test(t)) t = t.replace(/\./g, '').replace(/,(?=\d{1,2}\)?-?$)/, '.');
  t = t.replace(/,/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (/^[-−]/.test(t)) { neg = !neg; t = t.slice(1); } else if (t.startsWith('+')) t = t.slice(1);
  if (t.endsWith('-')) { neg = !neg; t = t.slice(0, -1); }
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const v = Number(t);
  return neg ? -v : v;
}

const EXPENSE_WORDS = ['expense', 'รายจ่าย', 'จ่าย', 'ออก', 'เงินออก', 'ถอน', 'debit', 'dr', 'withdrawal', '-'];
const INCOME_WORDS = ['income', 'รายรับ', 'รับ', 'เข้า', 'เงินเข้า', 'ฝาก', 'credit', 'cr', 'deposit', '+'];
/** ประเภทในไฟล์ → 'expense' | 'income' | '' (ว่าง) | null (อ่านไม่ออก) */
export function parseTypeCell(input) {
  const w = String(input ?? '').trim().toLowerCase();
  if (!w) return '';
  if (EXPENSE_WORDS.includes(w)) return 'expense';
  if (INCOME_WORDS.includes(w)) return 'income';
  return null;
}

// ---------------- เดาคอลัมน์ ----------------
const HEADER_PATTERNS = {
  date: /^(date|วันที่|วัน|วันเดือนปี|transaction ?date|วันที่ทำรายการ|วันที่รายการ)$/,
  type: /^(type|ประเภท|ชนิด|รายรับ ?\/ ?รายจ่าย|รับ ?\/ ?จ่าย)$/,
  amount: /^(amount|จำนวน|จำนวนเงิน|ยอด|ยอดเงิน|เงิน|ราคา|บาท|ค่าใช้จ่าย)$/,
  category: /^(category|หมวด|หมวดหมู่)$/,
  note: /^(note|notes|รายละเอียด|รายการ|โน้ต|บันทึก|description|memo|detail|details|ชื่อรายการ|ชื่อ)$/,
  account: /^(account|wallet|กระเป๋า|กระเป๋าเงิน|บัญชี)$/,
};
const normHeader = (h) => String(h ?? '').toLowerCase().replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();
const headerField = (h) => IMPORT_FIELDS.find((f) => HEADER_PATTERNS[f].test(normHeader(h))) || null;

/** แถวแรกเป็นชื่อคอลัมน์: มีชื่อที่รู้จัก หรือแถวแรกไม่มีวันที่เลยแต่แถวถัดไปมี */
export function guessHeader(rows) {
  if (!rows.length) return false;
  if (rows[0].some((c) => headerField(c))) return true;
  const hasDate = (r) => r?.some((c) => parseDateCell(c));
  return !hasDate(rows[0]) && rows.length > 1 && hasDate(rows[1]);
}

/** เดาว่าช่องไหนคืออะไร (จากชื่อคอลัมน์ก่อน แล้วดูจากข้อมูล) คืน { date: index | -1, ... } */
export function guessMapping(headerRow, data) {
  const width = Math.max(headerRow?.length || 0, ...data.slice(0, 50).map((r) => r.length), 0);
  const mapping = Object.fromEntries(IMPORT_FIELDS.map((f) => [f, -1]));
  if (headerRow) {
    headerRow.forEach((h, i) => {
      const f = headerField(h);
      if (f && mapping[f] < 0) mapping[f] = i;
    });
  }
  const used = () => new Set(Object.values(mapping).filter((i) => i >= 0));
  const sample = data.slice(0, 30);
  const share = (i, fn) => {
    const vals = sample.map((r) => r[i] ?? '').filter((v) => v !== '');
    return vals.length ? vals.filter(fn).length / vals.length : 0;
  };
  const pick = (field, fn, min = 0.8) => {
    if (mapping[field] >= 0) return;
    for (let i = 0; i < width; i++) {
      if (!used().has(i) && share(i, fn) >= min) { mapping[field] = i; return; }
    }
  };
  pick('date', (v) => parseDateCell(v) !== null);
  pick('amount', (v) => parseAmountCell(v) !== null);
  if (!headerRow) {
    pick('type', (v) => parseTypeCell(v) !== null);
    pick('note', (v) => parseAmountCell(v) === null && parseDateCell(v) === null, 0.6);
  }
  return mapping;
}

// ---------------- แปลงทั้งไฟล์ ----------------
const categoryByLower = new Map(ALL_CATEGORIES.map((c) => [c.toLowerCase(), c]));

/** คีย์ตรวจซ้ำ: วันที่ + จำนวนเงิน + รายละเอียด (ไม่สนตัวพิมพ์เล็กใหญ่/ช่องว่างซ้ำ) */
export const dupKey = (t) => `${t.date}|${round2(Number(t.amount))}|${String(t.note ?? '').trim().replace(/\s+/g, ' ').toLowerCase()}`;

/**
 * แปลงแต่ละแถวเป็นรายการ: { line, date, type, amount, category, note, account_id, account, status: 'ok' | 'error', error, warning }
 * opts: { mapping, defaultType, firstLine (เลขบรรทัดของแถวแรกในไฟล์), today, accounts }
 */
export function buildItems(data, { mapping, defaultType = 'expense', firstLine = 1, today, accounts = [] }) {
  const latest = addDays(today, 366);
  return data.map((cells, i) => {
    const get = (f) => (mapping[f] >= 0 ? String(cells[mapping[f]] ?? '').trim() : '');
    const item = { line: firstLine + i, status: 'ok' };
    const fail = (error) => ({ ...item, status: 'error', error });

    const rawDate = get('date');
    const date = parseDateCell(rawDate);
    if (!date) return fail(rawDate ? `อ่านวันที่ไม่ได้ "${rawDate.slice(0, 30)}"` : 'ไม่มีวันที่');
    if (date < OLDEST_DATE || date > latest) return fail(`วันที่ ${date} อยู่นอกช่วงที่รับได้`);
    item.date = date;

    const rawAmount = get('amount');
    const signed = parseAmountCell(rawAmount);
    if (signed === null) return fail(rawAmount ? `อ่านจำนวนเงินไม่ได้ "${rawAmount.slice(0, 30)}"` : 'ไม่มีจำนวนเงิน');
    const amount = round2(Math.abs(signed));
    if (!amount) return fail('จำนวนเงินเป็น 0');
    if (amount >= 1e9) return fail('จำนวนเงินมากเกินไป');
    item.amount = amount;

    const rawType = get('type');
    const t = parseTypeCell(rawType);
    if (t === null) return fail(`ประเภทต้องเป็น รายรับ/รายจ่าย (ในไฟล์คือ "${rawType.slice(0, 20)}")`);
    item.type = t || (defaultType === 'sign' ? (signed < 0 ? 'expense' : 'income') : defaultType);

    item.note = get('note').replace(/\s+/g, ' ').slice(0, NOTE_MAX);
    const rawCat = get('category');
    if (rawCat) item.category = categoryByLower.get(rawCat.toLowerCase()) || rawCat.slice(0, CATEGORY_MAX);
    else if (item.type === 'income') item.category = INCOME_CATEGORY;
    else {
      const g = item.note ? guessCategory(item.note) : DEFAULT_CATEGORY;
      item.category = g === INCOME_CATEGORY ? DEFAULT_CATEGORY : g;
    }

    const rawAcc = get('account');
    item.account_id = null; // null = กระเป๋าหลัก
    item.account = '';
    if (rawAcc) {
      // ชื่อตรงกันทุกตัว (รวมกระเป๋าที่ปิดใช้แล้ว เช่น ไฟล์ที่ส่งออกไว้ก่อนหน้า) แล้วค่อยหาแบบเดียวกับ @กระเป๋า
      const acc = accounts.find((a) => a.name.toLowerCase() === rawAcc.toLowerCase()) || findAccount(accounts, rawAcc);
      if (acc) {
        item.account_id = acc.id;
        item.account = acc.name;
      } else item.warning = `ไม่พบกระเป๋า "${rawAcc.slice(0, 30)}" จะใช้กระเป๋าหลัก`;
    }
    return item;
  });
}

/**
 * ทำเครื่องหมายรายการที่ซ้ำกับที่มีอยู่แล้ว (status = 'dup')
 * นับเป็นคู่: ในระบบมี "ข้าว 60" วันนั้น 1 รายการ แต่ในไฟล์มี 2 → ซ้ำ 1 ใหม่ 1 (กินข้าวสองมื้อราคาเท่ากันได้)
 */
export function markDuplicates(items, existing) {
  const left = new Map();
  for (const t of existing) left.set(dupKey(t), (left.get(dupKey(t)) || 0) + 1);
  for (const it of items) {
    if (it.status !== 'ok') continue;
    const k = dupKey(it);
    if (left.get(k) > 0) {
      left.set(k, left.get(k) - 1);
      it.status = 'dup';
    }
  }
  return items;
}

export const countStatus = (items) => ({
  ok: items.filter((t) => t.status === 'ok').length,
  dup: items.filter((t) => t.status === 'dup').length,
  error: items.filter((t) => t.status === 'error').length,
});
