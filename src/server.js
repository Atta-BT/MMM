import './preflight.js'; // ตรวจ .env ก่อนส่วนอื่นเริ่มทำงาน (ต้องอยู่บรรทัดแรก)
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as repo from './db.js';
import { parseEntry } from './parser.js';
import { ALL_CATEGORIES, BILL_CATEGORY, DEFAULT_ICON, publicCategories, icon as categoryIcon, EXPENSE_CATEGORIES } from './categories.js';
import { verifySignature, handleWebhook, startReminders, lineBotId, lineLinks } from './bot.js';
import { now, addMonths, daysInMonth, addDays } from './time.js';
import { budgetAlerts } from './budget.js';
import { goalView, cleanGoalName, checkDeadline, MAX_GOALS } from './goals.js';
import {
  parseCsv, guessHeader, guessMapping, buildItems, markDuplicates, countStatus,
  IMPORT_FIELDS, DEFAULT_TYPES, MAX_IMPORT_ROWS, MAX_IMPORT_CHARS,
} from './importcsv.js';
import { startRecurring, runRecurringFor, recurringView, pendingRecurringExpense, MAX_TIMES, MAX_RECURRING } from './recurring.js';
import { cleanAccountName, findAccount, parseEntryAccount, guessAccountType, ACCOUNT_TYPE_KEYS, MAX_ACCOUNTS, publicAccountTypes } from './accounts.js';
import { log } from './log.js';
import { parseRemindHour } from './config.js';

const PORT = Number(process.env.PORT || 3000);
// รับเฉพาะในเครื่อง (Caddy ส่งต่อมาที่ 127.0.0.1) ใน Docker ต้องตั้ง HOST=0.0.0.0
const HOST = (process.env.HOST || '127.0.0.1').trim();
const REMIND_HOUR = parseRemindHour(process.env.REMIND_HOUR);

/** ข้อมูลของตัวเองที่หน้าเว็บใช้: ข้อมูลผู้ใช้ + ค่าเริ่มต้นของระบบสำหรับหน้าตั้งค่า */
const meView = (u) => ({
  ...repo.publicUser(u),
  remind_default_hour: REMIND_HOUR < 24 ? REMIND_HOUR : null, // null = ระบบปิดแจ้งเตือนทั้งหมด
  sessions: repo.countSessions(u.id), // จำนวนเครื่องที่ล็อกอินอยู่
  line: u.line_user_id ? null : lineLinks(u.link_code), // ปุ่มเพิ่มเพื่อน/เชื่อม LINE (null = ไม่รู้ไอดีบอท)
  ...(u.is_admin ? { register_open: repo.registrationOpen() } : {}),
});
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// ---------- helpers ----------
const MONTH_RE = /^\d{4}-\d{2}$/;
const NOT_FOUND = { error: 'ไม่พบสิ่งที่ขอ' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------- ตรวจข้อมูลบิล ----------
/**
 * ตรวจข้อมูลบิลจากหน้าเว็บ partial = แก้บิล (ส่งมาเฉพาะช่องที่เปลี่ยน)
 * freq_months: 1 = รายเดือน, 12 = รายปี start_month: เดือนที่ครบกำหนดรอบหนึ่ง (YYYY-MM)
 * times: จ่ายกี่งวด (null = ไม่มีกำหนด)
 */
function parseBill(b, { partial = false } = {}) {
  const out = {};
  const has = (k) => b[k] !== undefined && !(partial && b[k] === null);
  if (has('name') || !partial) {
    const name = String(b.name ?? '').trim();
    if (!name || Array.from(name).length > 50) return { error: 'ต้องใส่ชื่อบิล (ไม่เกิน 50 ตัวอักษร)' };
    out.name = name;
  }
  if (has('amount') || !partial) {
    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e9) return { error: 'จำนวนเงินไม่ถูกต้อง' };
    out.amount = Math.round(amount * 100) / 100;
  }
  if (has('due_day') || !partial) {
    const day = Number(b.due_day);
    if (!Number.isInteger(day) || day < 1 || day > 31) return { error: 'วันที่ต้องเป็น 1–31' };
    out.due_day = day;
  }
  if (has('category') || !partial) {
    const cat = String(b.category || BILL_CATEGORY).trim();
    if (Array.from(cat).length > 30) return { error: 'ชื่อหมวดยาวเกินไป' };
    out.category = cat;
  }
  if (has('freq_months')) {
    const f = Number(b.freq_months);
    if (!repo.BILL_FREQS.includes(f)) return { error: 'เลือกได้แค่ รายเดือน (1) หรือ รายปี (12)' };
    out.freq_months = f;
  }
  if (b.times !== undefined) {
    if (b.times !== null && (!Number.isInteger(b.times) || b.times < 1 || b.times > repo.MAX_BILL_TIMES)) {
      return { error: `จำนวนงวดต้องเป็น 1–${repo.MAX_BILL_TIMES} หรือไม่กำหนด` };
    }
    out.times = b.times;
  }
  if (has('start_month')) {
    if (b.start_month !== null && (!MONTH_RE.test(b.start_month) || Number(b.start_month.slice(5)) < 1 || Number(b.start_month.slice(5)) > 12)) {
      return { error: 'เดือนที่ครบกำหนดต้องเป็น YYYY-MM' };
    }
    out.start_month = b.start_month;
  }
  if (has('variable')) {
    if (typeof b.variable !== 'boolean') return { error: 'variable ต้องเป็น true หรือ false' };
    out.variable = b.variable;
  }
  return { bill: out };
}

// ---------- security headers (ใส่ให้ทุกคำตอบ ที่ createServer) ----------
// หน้าเว็บโหลดสคริปต์จากไฟล์ของเราเท่านั้น (ไม่มี inline script) ส่วน style ยังต้อง 'unsafe-inline'
// เพราะมี style="..." ในหน้า (สีของไทล์ ความกว้างแถบกราฟ) ซึ่งเสี่ยงน้อยกว่าสคริปต์มาก
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY', // เบราว์เซอร์เก่าที่ไม่รู้จัก frame-ancestors
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

function setSecurityHeaders(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  // HSTS เฉพาะที่มาทาง HTTPS (Caddy) ไม่ใส่ includeSubDomains เพราะโดเมน sslip.io ไม่ใช่ของเรา
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

/** request body ใหญ่เกินกำหนด → ตอบ 413 (ไม่ใช่ 500) */
class BodyTooLarge extends Error {}

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': typeof data === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    ...headers,
  });
  res.end(body);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new BodyTooLarge('body too large')); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit) {
  const raw = await readBody(req, limit);
  try { return JSON.parse(raw.toString('utf8') || '{}'); } catch { return {}; }
}

// ---------- ล็อกอินด้วย session cookie ----------
const COOKIE = 'sid';

function clientIp(req) {
  // server รับเฉพาะ 127.0.0.1 (ผ่าน Caddy) และ Caddy ใส่ X-Forwarded-For เป็น IP จริงของผู้ใช้ให้
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** มาทาง HTTPS (Caddy บอกใน X-Forwarded-Proto) → cookie ต้องมี Secure */
const isHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

/** persistent = จำฉันไว้ (อยู่ 30 วัน) ไม่งั้นเป็น cookie ที่หายเมื่อปิดเบราว์เซอร์ */
function sessionCookie(req, token, persistent) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (persistent) parts.push(`Max-Age=${repo.SESSION_DAYS * 86400}`);
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

const clearCookie = (req) =>
  [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', ...(isHttps(req) ? ['Secure'] : [])].join('; ');

const PUBLIC_ORIGIN = (() => {
  try { return new URL(process.env.PUBLIC_URL).origin; } catch { return null; }
})();

/**
 * กัน CSRF สำหรับคำขอที่เปลี่ยนข้อมูล (cookie เป็น SameSite=Lax อยู่แล้ว เพิ่มอีกสองชั้น)
 * - ต้องส่งเป็น JSON: ฟอร์มจากเว็บอื่นส่ง application/json มาเองไม่ได้
 * - ถ้ามี Origin ต้องเป็นเว็บนี้ (ตรงกับ PUBLIC_URL หรือ Host ที่เรียกเข้ามา)
 * คืนข้อความ error หรือ null ถ้าผ่าน
 */
function csrfError(req) {
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch {}
    if (origin !== PUBLIC_ORIGIN && host !== req.headers.host) return 'คำขอนี้ไม่ได้มาจากหน้าเว็บของระบบ';
  }
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    return 'ต้องส่งข้อมูลเป็น JSON';
  }
  return null;
}

/** POST /api/login { username, password, remember } */
async function handleLogin(req, res) {
  const ip = clientIp(req);
  const b = await readJson(req);
  const username = String(b?.username ?? '').trim().slice(0, 64);
  const password = typeof b?.password === 'string' ? b.password.slice(0, 200) : '';
  const keys = [`ip:${ip}`, `user:${username.toLowerCase()}`];
  if (repo.loginLocked(keys)) {
    return send(res, 429, { error: `ลองผิดหลายครั้งเกินไป รอ ${repo.LOGIN_WINDOW_MIN} นาทีแล้วลองใหม่ครับ` });
  }

  const user = username ? repo.getUserByUsername(username) : null;
  const ok = repo.verifyPassword(password, user?.password_hash); // ไม่มีผู้ใช้ก็คำนวณเท่ากัน (เดาจากเวลาไม่ได้)
  if (!user || !ok) {
    repo.recordLoginFail(keys);
    // ไม่ลงชื่อที่พิมพ์ถ้าไม่มีผู้ใช้นี้: เผื่อพิมพ์รหัสผ่านลงช่องชื่อผู้ใช้
    log.warn(`[login] ล็อกอินไม่สำเร็จ: ${user ? user.username : '(ไม่มีชื่อผู้ใช้นี้)'} จาก ${ip}`);
    return send(res, 401, { error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
  }

  repo.clearLoginFails(`user:${user.username.toLowerCase()}`);
  const persistent = b.remember !== false;
  const token = repo.createSession(user.id, { persistent, userAgent: req.headers['user-agent'] });
  log.info(`[login] ${user.username} เข้าสู่ระบบ${persistent ? ' (จำไว้ 30 วัน)' : ''}`);
  return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token, persistent) });
}

/** ตรวจข้อมูลผู้ใช้ใหม่ (ผู้ดูแลเพิ่มให้ หรือสมัครเอง) คืน { username, name, password } หรือ { error } */
function checkNewUser(b) {
  const username = String(b?.username ?? '').trim();
  const name = String(b?.name ?? '').trim() ? repo.cleanDisplayName(b.name) : username;
  if (!repo.USERNAME_RE.test(username)) return { error: 'ชื่อผู้ใช้ต้องเป็น a-z, 0-9, _ . - ยาว 3–32 ตัว' };
  if (!name) return { error: `ชื่อยาวเกิน ${repo.NAME_MAX} ตัวอักษร` };
  if (!validPassword(b.password)) return { error: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว' };
  if (repo.getUserByUsernameCI(username)) return { error: 'ชื่อผู้ใช้นี้มีแล้ว ลองชื่ออื่นครับ' };
  return { username, name, password: b.password };
}

// สมัครใช้งานเอง: จำกัดจำนวนต่อ IP และทั้งระบบต่อชั่วโมง กันบอทสมัครรัวๆ
const SIGNUP_PER_IP_HOUR = 5;
const SIGNUP_ALL_HOUR = 30;

/** POST /api/register { username, name, password } สมัครแล้วเข้าสู่ระบบให้เลย (เชื่อม LINE ทีหลังได้ ไม่บังคับ) */
async function handleSignup(req, res) {
  if (!repo.registrationOpen()) return send(res, 403, { error: 'ตอนนี้ปิดรับสมัครครับ ติดต่อผู้ดูแลระบบ' });
  const ip = clientIp(req);
  const b = (await readJson(req)) || {};
  // ช่องดักบอท: คนมองไม่เห็นช่องนี้ ถ้ามีค่ามาแปลว่าเป็นโปรแกรมกรอกเอง
  if (b.website) return send(res, 400, { error: 'สมัครไม่สำเร็จ ลองใหม่อีกครั้งครับ' });
  if (repo.attemptsSince(`signup:${ip}`, 60) >= SIGNUP_PER_IP_HOUR || repo.attemptsSince('signup:all', 60) >= SIGNUP_ALL_HOUR) {
    return send(res, 429, { error: 'มีการสมัครหลายครั้งเกินไป รอสักชั่วโมงแล้วลองใหม่ครับ' });
  }
  // ชื่อผู้ใช้ที่สมัครเองเป็นตัวเล็กเสมอ (ล็อกอินบนมือถือไม่ต้องห่วงตัวพิมพ์ใหญ่)
  const r = checkNewUser({ ...b, username: String(b.username ?? '').trim().toLowerCase() });
  if (r.error) return send(res, 400, { error: r.error });

  const u = repo.createUser({ name: r.name, username: r.username, password: r.password });
  repo.recordLoginFail([`signup:${ip}`, 'signup:all']); // ใช้ตารางเดียวกับตัวนับล็อกอินผิด (เก็บ 1 วัน)
  const token = repo.createSession(u.id, { persistent: true, userAgent: req.headers['user-agent'] });
  log.info(`[signup] ${u.username} สมัครใช้งานจากหน้าเว็บ (${ip})`);
  return send(res, 201, {
    ok: true, name: u.name, username: u.username, link_code: u.link_code, line: lineLinks(u.link_code),
  }, { 'Set-Cookie': sessionCookie(req, token, true) });
}

function sendPage(res, file) {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, file));
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(html);
}

// ---------- ไฟล์ประกอบหน้าเว็บ (app.js, styles.css ฯลฯ) ----------
// ส่งเฉพาะนามสกุลที่รู้จัก (ไม่ส่ง .html ทางนี้ หน้าเว็บต้องผ่าน route ที่ตรวจการล็อกอิน)
const STATIC_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
};
// ชื่อไฟล์/โฟลเดอร์: ตัวอักษรอังกฤษ ตัวเลข - _ . ห้ามขึ้นต้นด้วยจุด (กัน .. และไฟล์ซ่อน) ห้ามมี % หรือ \
const STATIC_PATH_RE = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;

const FONT_DIR = path.resolve(PUBLIC_DIR, 'fonts') + path.sep;

function staticFile(p) {
  if (!STATIC_PATH_RE.test(p) || p.includes('..')) return null;
  const type = STATIC_TYPES[path.extname(p).toLowerCase()];
  if (!type) return null;
  const file = path.resolve(PUBLIC_DIR, '.' + p);
  if (!file.startsWith(path.resolve(PUBLIC_DIR) + path.sep)) return null; // กันหลุดออกนอก public อีกชั้น
  return { file, type };
}

/** ส่งไฟล์ static: เบราว์เซอร์ต้องถามทุกครั้ง (no-cache) แต่ถ้าไม่เปลี่ยนตอบ 304 ไม่ต้องโหลดใหม่ */
async function sendStatic(req, res, { file, type }) {
  let data;
  try {
    data = await fs.promises.readFile(file);
  } catch {
    return send(res, 404, NOT_FOUND);
  }
  const etag = '"' + crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20) + '"';
  const headers = {
    'Content-Type': type,
    // ฟอนต์ใน /fonts/ ไม่เปลี่ยน (ถ้าเปลี่ยนให้ตั้งชื่อไฟล์ใหม่) เก็บไว้ได้นาน ไม่ต้องถามซ้ำ
    'Cache-Control': file.startsWith(FONT_DIR) ? 'public, max-age=31536000, immutable' : 'no-cache',
    ETag: etag,
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, 'Content-Length': data.length });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// ---------- รายการที่เพิ่งลบ (สำหรับปุ่ม "เลิกทำ") เก็บในหน่วยความจำ รีสตาร์ตแล้วหาย ----------
const UNDO_MS = 2 * 60 * 1000;
const UNDO_MAX = 500;
const deleted = new Map(); // "userId:txId" → { row, until }

function keepDeleted(row) {
  const t = Date.now();
  for (const [k, v] of deleted) if (v.until < t) deleted.delete(k);
  while (deleted.size >= UNDO_MAX) deleted.delete(deleted.keys().next().value); // ทิ้งอันเก่าสุด
  deleted.set(`${row.user_id}:${row.id}`, { row, until: t + UNDO_MS });
}

/**
 * รายงานของเดือน (หน้าสรุป): 12 เดือนย้อนหลัง, หมวดเทียบเดือนก่อน, 10 รายจ่ายสูงสุด,
 * เฉลี่ยต่อวันและคาดการณ์ยอดสิ้นเดือน (เฉพาะเดือนปัจจุบัน)
 * คาดการณ์ = จ่ายแล้ว + ค่าใช้จ่ายทั่วไปเฉลี่ยต่อวัน × วันที่เหลือ + บิลที่ยังไม่จ่ายเดือนนี้ + รายการประจำที่ยังไม่ถึงวัน
 * ค่าใช้จ่ายทั่วไปไม่รวมบิล/ค่าที่พัก (จ่ายครั้งเดียวต่อเดือน ถ้าเอามาเฉลี่ยรายวัน คาดการณ์จะสูงเกินจริงมากตอนต้นเดือน)
 */
function buildReport(uid, month) {
  const n = now();
  // กราฟจบที่เดือนปัจจุบัน (เลื่อนดูเดือนก่อนๆ ภายใน 12 เดือน กราฟไม่ขยับ) ถ้าเลือกเดือนที่เก่ากว่าหรือในอนาคต กราฟจบที่เดือนนั้น
  const end = month < addMonths(n.month, -11) || month > n.month ? month : n.month;
  const first = addMonths(end, -11);
  const rows = new Map(repo.monthlyTotals(uid, first, end).map((r) => [r.month, r]));
  const monthly = Array.from({ length: 12 }, (_, i) => {
    const m = addMonths(first, i);
    const r = rows.get(m);
    return { month: m, income: r?.income ?? 0, expense: r?.expense ?? 0 };
  });

  const cur = repo.summary(uid, month);
  const before = repo.summary(uid, addMonths(month, -1));
  const prevTotals = new Map(before.byCategory.map((c) => [c.category, c.total]));
  const categories = cur.byCategory.map((c) => {
    const p = prevTotals.get(c.category) ?? 0;
    prevTotals.delete(c.category);
    return { category: c.category, total: c.total, prev: p };
  });
  // หมวดที่เดือนก่อนมีแต่เดือนนี้ยังไม่มี ต่อท้าย (เห็นว่าลดลง)
  for (const [category, p] of [...prevTotals].sort((a, b) => b[1] - a[1])) categories.push({ category, total: 0, prev: p });

  const days = daysInMonth(month);
  const daysPassed = month < n.month ? days : month === n.month ? Number(n.date.slice(8)) : 0;
  const { expense } = cur;
  const round2 = (v) => Math.round(v * 100) / 100;
  const fixed = repo.fixedExpense(uid, month, BILL_CATEGORY);
  const rate = daysPassed ? (expense - fixed) / daysPassed : null;
  const isCurrent = month === n.month;
  const unpaidBills = isCurrent
    ? repo.listBills(uid).map((b) => repo.billStatus(b, n)).filter((b) => b.this_month && !b.paid && !b.done).reduce((s, b) => s + b.amount, 0)
    : 0;
  const recurringDue = isCurrent ? pendingRecurringExpense(uid, n) : 0;
  const forecast = isCurrent && daysPassed ? round2(expense + rate * (days - daysPassed) + unpaidBills + recurringDue) : null;
  const avgPerDay = rate === null ? null : round2(rate);

  return {
    month,
    monthly,
    categories,
    top: repo.topExpenses(uid, month, 10),
    pace: { days, daysPassed, expense, fixed, avgPerDay, unpaidBills, recurringDue, forecast, prevExpense: before.expense },
  };
}

/**
 * แปลงข้อความแบบพิมพ์ด่วน + วันที่ที่เลือก → { type, amount, note, category, date, account }
 * account = กระเป๋าจาก @ชื่อ หรือกระเป๋าหลัก · คืน null ถ้าอ่านไม่ออก หรือ { error } ถ้าไม่รู้จักกระเป๋า
 */
function quickEntry(uid, b) {
  const text = String(b?.text ?? '').slice(0, 500);
  const accounts = repo.listAccounts(uid);
  const p = parseEntryAccount(text, accounts);
  if (!p) return null;
  const e = p.entry;
  const date = b.date && DATE_RE.test(b.date) ? b.date : now(e.dateOffset).date;
  const account = p.account || (!p.unknown && accounts.find((a) => a.is_default));
  if (!account) return { error: `ไม่รู้จักกระเป๋า "${p.unknown}" (มี: ${accounts.filter((a) => !a.archived).map((a) => a.name).join(', ')})` };
  return { type: e.type, amount: e.amount, note: e.note, category: e.category, date, account };
}

/**
 * กระเป๋าที่ส่งมากับรายการ: ไม่ส่ง = กระเป๋าหลัก (id: null) · ต้องเป็นของผู้ใช้และยังใช้อยู่
 * keepId = กระเป๋าเดิมของรายการที่แก้ (ปิดใช้ไปแล้วก็คงไว้ได้)
 */
function pickAccount(uid, raw, { keepId = null } = {}) {
  if (raw === undefined || raw === null || raw === '') return { id: null };
  const id = Number(raw);
  const a = Number.isInteger(id) && id > 0 ? repo.getAccount(uid, id) : null;
  if (!a) return { error: 'ไม่พบกระเป๋านี้' };
  if (a.archived && a.id !== keepId) return { error: `กระเป๋า "${a.name}" ปิดใช้แล้ว` };
  return { id: a.id };
}

/** ตรวจข้อมูลกระเป๋าที่ส่งมาสร้าง/แก้ (ทุกช่องไม่บังคับ ยกเว้น name ตอนสร้าง) คืน { changes } หรือ { error } */
function parseAccount(uid, b, { id = 0, create = false } = {}) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'ข้อมูลไม่ถูกต้อง' };
  const changes = {};
  if (b.name !== undefined || create) {
    const c = cleanAccountName(b.name);
    if (c.error) return c;
    if (repo.accountNameTaken(uid, c.name, id)) return { error: `มีกระเป๋าชื่อ "${c.name}" อยู่แล้ว` };
    changes.name = c.name;
  }
  if (b.type !== undefined) {
    if (!ACCOUNT_TYPE_KEYS.includes(b.type)) return { error: 'ชนิดกระเป๋าไม่ถูกต้อง' };
    changes.type = b.type;
  } else if (create) changes.type = guessAccountType(changes.name);
  if (b.opening_balance !== undefined) {
    const v = b.opening_balance === null || b.opening_balance === '' ? 0 : Number(b.opening_balance);
    if (!Number.isFinite(v) || Math.abs(v) >= 1e9) return { error: 'ยอดเงินตั้งต้นไม่ถูกต้อง' };
    changes.opening_balance = v;
  }
  if (b.archived !== undefined) {
    if (typeof b.archived !== 'boolean') return { error: 'archived ต้องเป็น true หรือ false' };
    changes.archived = b.archived;
  }
  return { changes };
}

/**
 * ตรวจข้อมูลรายการประจำ (สร้าง: ต้องมี type amount category day · แก้: ส่งเฉพาะช่องที่จะแก้)
 * คืน { changes } หรือ { error }
 */
function parseRecurring(uid, b, { create = false, old = null } = {}) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'ข้อมูลไม่ถูกต้อง' };
  const c = {};
  const has = (k) => b[k] !== undefined || (create && ['type', 'amount', 'category', 'day'].includes(k));
  if (has('type')) {
    if (!['expense', 'income'].includes(b.type)) return { error: 'type ต้องเป็น expense หรือ income' };
    c.type = b.type;
  }
  if (has('amount')) {
    const a = Number(b.amount);
    if (!Number.isFinite(a) || a <= 0 || a >= 1e9) return { error: 'จำนวนเงินไม่ถูกต้อง' };
    c.amount = a;
  }
  if (has('category')) {
    const cat = String(b.category ?? '').trim();
    if (!cat || cat.length > 50) return { error: 'ต้องระบุหมวด' };
    c.category = cat;
  }
  if (b.note !== undefined) c.note = String(b.note ?? '').trim().slice(0, 200);
  if (has('day')) {
    const d = Number(b.day);
    if (!Number.isInteger(d) || d < 1 || d > 31) return { error: 'วันที่ต้องเป็น 1–31 (31 = สิ้นเดือน)' };
    c.day = d;
  }
  if (b.times !== undefined) {
    const t = b.times === null || b.times === '' ? null : Number(b.times);
    if (t !== null && (!Number.isInteger(t) || t < 1 || t > MAX_TIMES)) return { error: `จำนวนงวดต้องเป็น 1–${MAX_TIMES} (เว้นว่าง = ไม่มีกำหนด)` };
    c.times = t;
  }
  if (b.start_date !== undefined) {
    const today = now().date;
    if (!realDate(String(b.start_date))) return { error: 'วันเริ่มไม่ถูกต้อง' };
    if (b.start_date < addDays(today, -366) || b.start_date > addDays(today, 366)) return { error: 'วันเริ่มต้องอยู่ภายใน 1 ปีจากวันนี้' };
    c.start_date = b.start_date;
  }
  if (b.account_id !== undefined) {
    const acc = pickAccount(uid, b.account_id, { keepId: old?.account_id ?? null });
    if (acc.error) return acc;
    c.account_id = acc.id; // null = กระเป๋าหลัก
  }
  if (b.active !== undefined) {
    if (typeof b.active !== 'boolean') return { error: 'active ต้องเป็น true หรือ false' };
    c.active = b.active;
  }
  return { changes: c };
}

const recurringList = (uid) =>
  repo.listRecurring(uid).map((r) => ({ ...recurringView(r), icon: categoryIcon(r.category) }));

/** กระเป๋าทั้งหมด + ยอดรวม สำหรับหน้าเว็บ */
function accountsView(uid) {
  const accounts = repo.listAccounts(uid);
  return {
    accounts,
    total: repo.accountsTotal(accounts),
    default_id: accounts.find((a) => a.is_default)?.id ?? null,
    types: publicAccountTypes(),
  };
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function validTx(b) {
  const amount = Number(b.amount);
  if (!['expense', 'income'].includes(b.type)) return 'type ต้องเป็น expense หรือ income';
  if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e9) return 'จำนวนเงินไม่ถูกต้อง';
  if (!b.category || String(b.category).length > 50) return 'ต้องระบุหมวด';
  if (b.date && !DATE_RE.test(b.date)) return 'วันที่ไม่ถูกต้อง';
  return null;
}

function validPassword(p) {
  return typeof p === 'string' && p.length >= 8 && p.length <= 200;
}

/** วันที่ YYYY-MM-DD ที่มีจริงในปฏิทิน */
function realDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const PAGE_MAX = 200;

/**
 * ตัวกรองรายการจาก query string (ใช้ทั้งหน้ารายการและ CSV)
 *   from, to   ช่วงวันที่ (ใส่อย่างเดียวก็ได้)
 *   month      YYYY-MM ใช้เมื่อไม่ได้ใส่ from/to
 *   all=1      ไม่จำกัดวันที่
 *   q          คำค้นในโน้ตและชื่อหมวด
 *   category   ชื่อหมวด (ตรงทั้งคำ)
 *   type       expense | income
 *   limit, offset  แบ่งหน้า
 * ถ้าไม่ระบุช่วงวันที่เลย ใช้ defaultMonth (null = ทั้งหมด)
 * คืน { filter, limit, offset } หรือ { error }
 */
function parseTxQuery(sp, { defaultMonth = null } = {}) {
  const get = (k) => (sp.get(k) ?? '').trim();
  const filter = {};
  const from = get('from');
  const to = get('to');
  const month = get('month');

  if (from || to) {
    if (from && !realDate(from)) return { error: 'from ต้องเป็นวันที่ YYYY-MM-DD' };
    if (to && !realDate(to)) return { error: 'to ต้องเป็นวันที่ YYYY-MM-DD' };
    if (from && to && from > to) return { error: 'วันเริ่มต้องไม่อยู่หลังวันสิ้นสุด' };
    if (from) filter.from = from;
    if (to) filter.to = to;
  } else if (get('all') !== '1') {
    const m = month || defaultMonth;
    if (m) {
      if (!MONTH_RE.test(m)) return { error: 'month ต้องเป็น YYYY-MM' };
      filter.from = `${m}-01`;
      filter.to = `${m}-31`; // เทียบแบบข้อความ ใช้ได้กับทุกเดือน
    }
  }

  const q = get('q');
  if (q.length > 100) return { error: 'คำค้นยาวเกินไป (ไม่เกิน 100 ตัวอักษร)' };
  if (q) filter.q = q;

  const category = get('category');
  if (category.length > 50) return { error: 'ชื่อหมวดยาวเกินไป' };
  if (category) filter.category = category;

  const type = get('type');
  if (type && !['expense', 'income'].includes(type)) return { error: 'type ต้องเป็น expense หรือ income' };
  if (type) filter.type = type;

  const account = get('account');
  if (account) {
    const id = Number(account);
    if (!Number.isInteger(id) || id < 1) return { error: 'account ต้องเป็นเลข id ของกระเป๋า' };
    filter.account_id = id;
  }

  let limit = null;
  let offset = 0;
  if (sp.has('limit')) {
    limit = Number(get('limit'));
    if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) return { error: `limit ต้องเป็น 1–${PAGE_MAX}` };
  }
  if (sp.has('offset')) {
    offset = Number(get('offset'));
    if (!Number.isInteger(offset) || offset < 0) return { error: 'offset ต้องเป็นจำนวนเต็มตั้งแต่ 0' };
  }
  return { filter, limit, offset };
}

/**
 * ตรวจข้อมูลโปรไฟล์ที่ส่งมาแก้ (ทุกช่องไม่บังคับ ส่งเฉพาะที่จะแก้)
 * คืน { name?, settings } หรือ { error }
 */
function parseProfile(b, { allowSettings = true } = {}) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'ข้อมูลไม่ถูกต้อง' };
  const out = { settings: {} };
  if (b.name !== undefined) {
    out.name = repo.cleanDisplayName(b.name);
    if (!out.name) return { error: `ชื่อต้องไม่ว่างและยาวไม่เกิน ${repo.NAME_MAX} ตัวอักษร` };
  }
  if (!allowSettings) return out;

  for (const k of ['remind_enabled', 'monthly_summary', 'weekly_summary']) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== 'boolean') return { error: `${k} ต้องเป็น true หรือ false` };
    out.settings[k] = b[k];
  }
  if (b.remind_hour !== undefined) {
    if (b.remind_hour !== null && !(Number.isInteger(b.remind_hour) && b.remind_hour >= 0 && b.remind_hour <= 23)) {
      return { error: 'เวลาแจ้งเตือนต้องเป็นชั่วโมง 0–23 (หรือ null = ค่าเริ่มต้นของระบบ)' };
    }
    out.settings.remind_hour = b.remind_hour;
  }
  if (b.bill_days_before !== undefined) {
    const d = b.bill_days_before;
    if (!(Number.isInteger(d) && d >= 0 && d <= repo.MAX_BILL_DAYS)) {
      return { error: `เตือนบิลล่วงหน้าได้ 0–${repo.MAX_BILL_DAYS} วัน` };
    }
    out.settings.bill_days_before = d;
  }
  return out;
}

/**
 * อ่านไฟล์ CSV ที่ส่งมา แล้วแปลง/ตรวจทุกแถว (ใช้ทั้งดูตัวอย่างและนำเข้าจริง ผลจึงตรงกันเสมอ)
 * b: { text, header?, mapping?: { date: index, ... }, default_type? }
 * คืน { error } หรือ { header, headers, mapping, default_type, sample, items, counts, problem }
 */
function analyzeImport(uid, b) {
  if (!b || typeof b.text !== 'string' || !b.text.trim()) return { error: 'ไฟล์ว่างหรืออ่านไม่ได้' };
  if (b.text.length > MAX_IMPORT_CHARS) return { error: 'ไฟล์ใหญ่เกินไป (ไม่เกินประมาณ 3 MB)' };
  const { rows } = parseCsv(b.text);
  if (!rows.length) return { error: 'ไม่พบข้อมูลในไฟล์' };
  const header = typeof b.header === 'boolean' ? b.header : guessHeader(rows);
  const data = header ? rows.slice(1) : rows;
  if (data.length > MAX_IMPORT_ROWS) return { error: `นำเข้าได้ครั้งละไม่เกิน ${MAX_IMPORT_ROWS.toLocaleString('en-US')} แถว (ไฟล์นี้มี ${data.length.toLocaleString('en-US')} แถว) แบ่งไฟล์ก่อนนะครับ` };
  const width = Math.max(...rows.slice(0, 200).map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) => (header && rows[0][i] ? String(rows[0][i]).slice(0, 40) : `คอลัมน์ ${i + 1}`));

  let mapping;
  if (b.mapping !== undefined) {
    if (!b.mapping || typeof b.mapping !== 'object' || Array.isArray(b.mapping)) return { error: 'การจับคู่คอลัมน์ไม่ถูกต้อง' };
    mapping = {};
    for (const f of IMPORT_FIELDS) {
      const v = b.mapping[f] ?? -1;
      if (!Number.isInteger(v) || v < -1 || v >= width) return { error: 'การจับคู่คอลัมน์ไม่ถูกต้อง' };
      mapping[f] = v;
    }
    const picked = Object.values(mapping).filter((i) => i >= 0);
    if (new Set(picked).size !== picked.length) return { error: 'เลือกคอลัมน์เดียวกันซ้ำหลายช่อง' };
  } else mapping = guessMapping(header ? rows[0] : null, data);

  const default_type = b.default_type ?? 'expense';
  if (!DEFAULT_TYPES.includes(default_type)) return { error: 'default_type ต้องเป็น expense, income หรือ sign' };

  const out = {
    header, headers, mapping, default_type, total: data.length,
    sample: data.slice(0, 3).map((r) => headers.map((_, i) => String(r[i] ?? '').slice(0, 60))),
  };
  if (mapping.date < 0 || mapping.amount < 0) {
    return { ...out, items: [], counts: { ok: 0, dup: 0, error: 0 }, problem: 'เลือกคอลัมน์ "วันที่" และ "จำนวนเงิน" ก่อน' };
  }
  const items = buildItems(data, {
    mapping, defaultType: default_type, firstLine: header ? 2 : 1, today: now().date, accounts: repo.listAccounts(uid),
  });
  const dates = items.filter((t) => t.date).map((t) => t.date).sort();
  if (dates.length) markDuplicates(items, repo.txKeysBetween(uid, dates[0], dates.at(-1)));
  return { ...out, items, counts: countStatus(items), problem: null };
}

/**
 * ตรวจข้อมูลเป้าหมาย (สร้าง: ต้องมี name target · แก้: ส่งเฉพาะช่องที่จะแก้) คืน { changes, saved } หรือ { error }
 */
function parseGoal(uid, b, { create = false, id = 0 } = {}) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'ข้อมูลไม่ถูกต้อง' };
  const c = {};
  if (create || b.name !== undefined) {
    const r = cleanGoalName(b.name);
    if (r.error) return r;
    if (repo.goalNameTaken(uid, r.name, id)) return { error: `มีเป้าชื่อ "${r.name}" อยู่แล้ว` };
    c.name = r.name;
  }
  if (create || b.target !== undefined) {
    const t = Number(b.target);
    if (!Number.isFinite(t) || t <= 0 || t >= 1e9) return { error: 'ยอดเป้าหมายต้องมากกว่า 0' };
    c.target = t;
  }
  if (b.deadline !== undefined) {
    if (b.deadline === null || b.deadline === '') c.deadline = null;
    else {
      if (!realDate(String(b.deadline))) return { error: 'วันที่ต้องการไม่ถูกต้อง' };
      const err = checkDeadline(b.deadline, now().date);
      // แก้เป้าเดิมที่เลยกำหนดไปแล้ว: ส่งวันเดิมกลับมาได้
      const old = id ? repo.getGoal(uid, id) : null;
      if (err && b.deadline !== old?.deadline) return { error: err };
      c.deadline = b.deadline;
    }
  }
  if (b.archived !== undefined) {
    if (typeof b.archived !== 'boolean') return { error: 'archived ต้องเป็น true หรือ false' };
    c.archived = b.archived;
  }
  if (b.account_id !== undefined) {
    // กระเป๋าที่เก็บเงินของเป้า (null = ไม่ผูก) · กระเป๋าที่ปิดใช้แล้วผูกใหม่ไม่ได้ แต่ส่งค่าเดิมกลับมาได้
    const old = id ? repo.getGoal(uid, id) : null;
    const a = pickAccount(uid, b.account_id, { keepId: old?.account_id ?? null });
    if (a.error) return a;
    c.account_id = a.id;
  }
  let saved = 0;
  if (create && b.saved !== undefined && b.saved !== null && b.saved !== '') {
    saved = Number(b.saved);
    if (!Number.isFinite(saved) || saved < 0 || saved >= 1e9) return { error: 'ยอดที่เก็บไว้แล้วไม่ถูกต้อง' };
  }
  return { changes: c, saved };
}

const goalsList = (uid) => {
  const today = now().date;
  return repo.listGoals(uid).map((g) => goalView(g, today));
};
const goalById = (uid, id) => goalsList(uid).find((g) => g.id === id);

const importItemView = (t) => ({
  line: t.line, status: t.status, error: t.error, warning: t.warning,
  date: t.date, type: t.type, amount: t.amount, category: t.category, note: t.note, account: t.account,
  icon: t.category ? categoryIcon(t.category) : undefined,
});

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---------- routes ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const method = req.method;

  if (p === '/health') return send(res, 200, 'ok');

  // LINE webhook (ไม่ต้องล็อกอิน แต่ต้องมีลายเซ็นถูกต้อง)
  if (p === '/webhook' && method === 'POST') {
    const raw = await readBody(req);
    if (!verifySignature(raw, req.headers['x-line-signature'])) return send(res, 401, { error: 'ลายเซ็นไม่ถูกต้อง' });
    send(res, 200, 'ok'); // ตอบ LINE ทันที แล้วค่อยประมวลผล
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
    handleWebhook(body);
    return;
  }

  // ไฟล์ประกอบหน้าเว็บ ไม่มีข้อมูลผู้ใช้ จึงไม่ต้องล็อกอิน (หน้าเข้าสู่ระบบก็ใช้)
  if ((method === 'GET' || method === 'HEAD') && !p.startsWith('/api/')) {
    const asset = staticFile(p);
    if (asset) return sendStatic(req, res, asset);
  }

  // ---------- ทุกอย่างที่เหลือต้องล็อกอิน ----------
  if (!repo.listUsers().length) {
    return send(res, 503, { error: 'ยังไม่มีผู้ใช้ในระบบ: ตั้งค่า WEB_PASSWORD ในไฟล์ .env แล้วรีสตาร์ต' });
  }
  const token = readCookie(req, COOKIE);
  const auth = token ? repo.getSession(token) : null;
  const isPage = method === 'GET' && (p === '/' || p === '/index.html');

  // หน้าเข้าสู่ระบบ (ไม่ต้องล็อกอิน) ล็อกอินอยู่แล้วไปหน้าหลักเลย
  if (method === 'GET' && p === '/login') return auth ? redirect(res, '/') : sendPage(res, 'login.html');
  if (p === '/api/login' && method === 'POST') {
    const err = csrfError(req);
    if (err) return send(res, 403, { error: err });
    return handleLogin(req, res);
  }

  // สมัครใช้งานเอง (ไม่ต้องล็อกอิน) ล็อกอินอยู่แล้วไปหน้าหลัก
  if (method === 'GET' && p === '/register') return auth ? redirect(res, '/') : sendPage(res, 'register.html');
  if (p === '/api/register' && method === 'GET') return send(res, 200, { open: repo.registrationOpen() });
  if (p === '/api/register' && method === 'POST') {
    const err = csrfError(req);
    if (err) return send(res, 403, { error: err });
    return handleSignup(req, res);
  }

  if (!auth) {
    const headers = token ? { 'Set-Cookie': clearCookie(req) } : {}; // cookie เก่าที่หมดอายุแล้ว ลบทิ้ง
    if (isPage) return redirect(res, '/login');
    return send(res, 401, { error: 'ต้องเข้าสู่ระบบ' }, headers);
  }
  const { user, session } = auth;
  const uid = user.id;

  if (method !== 'GET' && method !== 'HEAD') {
    const err = csrfError(req);
    if (err) return send(res, 403, { error: err });
  }
  // ต่ออายุเมื่อใช้งาน แบบจำฉันไว้ต้องส่ง cookie ใหม่ให้อายุนับจากวันนี้
  if (repo.touchSession(session) && session.persistent) res.setHeader('Set-Cookie', sessionCookie(req, token, true));

  if (isPage) return sendPage(res, 'index.html');

  if (!p.startsWith('/api/')) return send(res, 404, NOT_FOUND);

  // ---------- บัญชีของฉัน ----------
  if (p === '/api/logout' && method === 'POST') {
    repo.deleteSession(session.id_hash);
    log.info(`[login] ${user.username} ออกจากระบบ`);
    return send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(req) });
  }
  if (p === '/api/logout-all' && method === 'POST') {
    const count = repo.deleteUserSessions(uid);
    log.info(`[login] ${user.username} ออกจากระบบทุกเครื่อง (${count} เครื่อง)`);
    return send(res, 200, { ok: true, count }, { 'Set-Cookie': clearCookie(req) });
  }

  if (p === '/api/me' && method === 'GET') return send(res, 200, meView(user));

  if (p === '/api/me' && method === 'PATCH') {
    const r = parseProfile(await readJson(req));
    if (r.error) return send(res, 400, { error: r.error });
    if (r.name) repo.renameUser(uid, r.name);
    repo.updateRemindSettings(uid, r.settings);
    return send(res, 200, meView(repo.getUser(uid)));
  }

  if (p === '/api/me/password' && method === 'POST') {
    const b = await readJson(req);
    if (!repo.verifyPassword(b.current, user.password_hash)) return send(res, 400, { error: 'รหัสผ่านเดิมไม่ถูกต้อง' });
    if (!validPassword(b.password)) return send(res, 400, { error: 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 8 ตัว' });
    repo.setPassword(uid, b.password, { keepSession: session.id_hash }); // เครื่องอื่นหลุด เครื่องนี้อยู่ต่อ
    return send(res, 200, { ok: true });
  }

  if (p === '/api/me/link-code' && method === 'POST') {
    if (user.line_user_id) return send(res, 400, { error: 'เชื่อม LINE อยู่แล้ว' });
    return send(res, 200, { link_code: repo.newLinkCode(uid) });
  }

  if (p === '/api/me/line' && method === 'DELETE') {
    repo.unlinkLine(uid);
    return send(res, 200, repo.publicUser(repo.getUser(uid)));
  }

  // ---------- จัดการผู้ใช้ (เฉพาะผู้ดูแล) ----------
  if (p === '/api/users' || p.startsWith('/api/users/')) {
    if (!user.is_admin) return send(res, 403, { error: 'เฉพาะผู้ดูแลระบบ' });

    if (p === '/api/users' && method === 'GET') return send(res, 200, repo.listUsers().map(repo.publicUser));

    if (p === '/api/users' && method === 'POST') {
      const b = (await readJson(req)) || {};
      const r = checkNewUser(b);
      if (r.error) return send(res, 400, { error: r.error });
      const u = repo.createUser({ name: r.name, username: r.username, password: r.password, is_admin: !!b.is_admin });
      return send(res, 201, repo.publicUser(u));
    }

    // เปิด/ปิดให้สมัครใช้งานเองจากหน้าเว็บ
    if (p === '/api/users/register' && method === 'PUT') {
      const b = (await readJson(req)) || {};
      if (typeof b.open !== 'boolean') return send(res, 400, { error: 'ต้องส่ง open เป็น true/false' });
      repo.setRegistrationOpen(b.open);
      log.info(`[users] ${user.username} ${b.open ? 'เปิด' : 'ปิด'}รับสมัครใช้งาน`);
      return send(res, 200, { open: repo.registrationOpen() });
    }

    const m = p.match(/^\/api\/users\/(\d+)(?:\/(password|link-code|line))?$/);
    if (!m) return send(res, 404, NOT_FOUND);
    const target = repo.getUser(Number(m[1]));
    if (!target) return send(res, 404, { error: 'ไม่พบผู้ใช้' });
    const action = m[2];

    if (!action && method === 'PATCH') {
      // ผู้ดูแลแก้ได้แค่ชื่อ ค่าแจ้งเตือนเป็นเรื่องของเจ้าของบัญชี
      const r = parseProfile(await readJson(req), { allowSettings: false });
      if (r.error) return send(res, 400, { error: r.error });
      if (r.name) repo.renameUser(target.id, r.name);
      return send(res, 200, repo.publicUser(repo.getUser(target.id)));
    }
    if (!action && method === 'DELETE') {
      if (target.id === uid) return send(res, 400, { error: 'ลบบัญชีตัวเองไม่ได้' });
      if (target.is_admin && repo.countAdmins() <= 1) return send(res, 400, { error: 'ต้องมีผู้ดูแลอย่างน้อย 1 คน' });
      repo.deleteUser(target.id);
      return send(res, 200, { ok: true });
    }
    if (action === 'password' && method === 'POST') {
      const b = await readJson(req);
      if (!validPassword(b.password)) return send(res, 400, { error: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว' });
      // ทุกเครื่องของผู้ใช้นั้นหลุด (ถ้าตั้งรหัสให้ตัวเอง เครื่องนี้อยู่ต่อ)
      repo.setPassword(target.id, b.password, { keepSession: target.id === uid ? session.id_hash : null });
      return send(res, 200, { ok: true });
    }
    if (action === 'link-code' && method === 'POST') {
      if (target.line_user_id) return send(res, 400, { error: 'ผู้ใช้นี้เชื่อม LINE อยู่แล้ว' });
      return send(res, 200, { link_code: repo.newLinkCode(target.id) });
    }
    if (action === 'line' && method === 'DELETE') {
      repo.unlinkLine(target.id);
      return send(res, 200, repo.publicUser(repo.getUser(target.id)));
    }
    return send(res, 404, NOT_FOUND);
  }

  // ---------- ข้อมูลการเงิน (ของผู้ใช้ที่ล็อกอินเท่านั้น) ----------
  const month = url.searchParams.get('month') || now().month;
  if (!MONTH_RE.test(month)) return send(res, 400, { error: 'month ต้องเป็น YYYY-MM' });

  if (p === '/api/summary' && method === 'GET') return send(res, 200, repo.summary(uid, month));
  if (p === '/api/report' && method === 'GET') {
    const mm = Number(month.slice(5));
    if (mm < 1 || mm > 12) return send(res, 400, { error: 'month ต้องเป็น YYYY-MM' });
    return send(res, 200, buildReport(uid, month));
  }
  // ไม่ใส่ limit → คืน array ทั้งหมด (แบบเดิม: เดือนนี้ถ้าไม่ระบุช่วงวันที่)
  // ใส่ limit → คืน { items, count, income, expense, has_more } ยอดรวมคิดจากผลค้นหาทั้งหมด
  if (p === '/api/transactions' && method === 'GET') {
    const r = parseTxQuery(url.searchParams, { defaultMonth: now().month });
    if (r.error) return send(res, 400, { error: r.error });
    if (r.limit === null) return send(res, 200, repo.searchTx(uid, r.filter, { offset: r.offset }));
    const items = repo.searchTx(uid, r.filter, { limit: r.limit, offset: r.offset });
    const totals = repo.searchTotals(uid, r.filter);
    return send(res, 200, { items, ...totals, has_more: r.offset + items.length < totals.count });
  }

  if (p === '/api/transactions' && method === 'POST') {
    const b = await readJson(req);
    const err = validTx(b);
    if (err) return send(res, 400, { error: err });
    const acc = pickAccount(uid, b.account_id);
    if (acc.error) return send(res, 400, { error: acc.error });
    const tx = repo.addTx(uid, {
      type: b.type,
      amount: Math.round(Number(b.amount) * 100) / 100,
      category: String(b.category).trim(),
      note: String(b.note || '').trim().slice(0, 200),
      date: b.date,
      source: 'web',
      account_id: acc.id,
    });
    return send(res, 201, { ...tx, budget_alerts: budgetAlerts(uid, [tx]) });
  }

  // พิมพ์แบบเดียวกับใน LINE เช่น "ข้าว 60"
  if (p === '/api/quick' && method === 'POST') {
    const e = quickEntry(uid, await readJson(req));
    if (!e) return send(res, 400, { error: 'อ่านไม่ออก ลองพิมพ์ เช่น "ข้าว 60"' });
    if (e.error) return send(res, 400, { error: e.error });
    const { account, ...entry } = e;
    const tx = repo.addTx(uid, { ...entry, account_id: account.id, source: 'web' });
    return send(res, 201, { ...tx, budget_alerts: budgetAlerts(uid, [tx]) });
  }

  // ตัวอย่างผลการอ่านขณะพิมพ์ (ไม่บันทึก) ใช้ตัวแปลงเดียวกับ /api/quick ผลจึงตรงกับที่จะบันทึก
  // ใช้ POST เพื่อไม่ให้ข้อความที่พิมพ์ไปอยู่ใน URL / log ของ Caddy
  if (p === '/api/parse' && method === 'POST') {
    const e = quickEntry(uid, await readJson(req));
    if (!e) return send(res, 200, { ok: false });
    if (e.error) return send(res, 200, { ok: false, error: e.error });
    const { account, ...entry } = e;
    return send(res, 200, { ok: true, ...entry, icon: categoryIcon(e.category), account: { id: account.id, name: account.name, icon: account.icon } });
  }

  // ปุ่มลัด "ใช้บ่อย" ในหน้าจดรายการ
  if (p === '/api/frequent' && method === 'GET') {
    return send(res, 200, repo.frequentTx(uid).map((t) => ({ ...t, icon: categoryIcon(t.category) })));
  }

  let m = p.match(/^\/api\/transactions\/(\d+)$/);
  if (m && method === 'DELETE') {
    const row = repo.getTx(uid, Number(m[1]));
    if (!row || !repo.deleteTx(uid, row.id)) return send(res, 404, { error: 'ไม่พบรายการ' });
    keepDeleted(row);
    return send(res, 200, { ok: true, undo_seconds: UNDO_MS / 1000 });
  }

  // เลิกทำการลบ (หน้าเว็บให้กดได้ 5 วินาที ฝั่ง server เผื่อไว้ 2 นาที)
  const rm = p.match(/^\/api\/transactions\/(\d+)\/restore$/);
  if (rm && method === 'POST') {
    const key = `${uid}:${rm[1]}`;
    const kept = deleted.get(key);
    if (!kept || kept.until < Date.now()) return send(res, 404, { error: 'เลิกทำไม่ได้แล้ว รายการนี้ถูกลบไปนานเกินไป' });
    const tx = repo.restoreTx(uid, kept.row);
    deleted.delete(key);
    if (!tx) return send(res, 409, { error: 'กู้คืนรายการไม่ได้' });
    return send(res, 201, tx);
  }

  // แก้รายการ: ส่งมาเฉพาะช่องที่จะเปลี่ยนก็ได้ (PATCH และ PUT ทำงานเหมือนกัน)
  if (m && (method === 'PATCH' || method === 'PUT')) {
    const old = repo.getTx(uid, Number(m[1]));
    if (!old) return send(res, 404, { error: 'ไม่พบรายการ' });
    const b = await readJson(req);
    const merged = {
      type: b.type ?? old.type,
      amount: b.amount ?? old.amount,
      category: b.category ?? old.category,
      note: b.note ?? old.note,
      date: b.date || old.date,
    };
    const err = validTx(merged);
    if (err) return send(res, 400, { error: err });
    const acc = b.account_id === undefined ? { id: old.account_id } : pickAccount(uid, b.account_id, { keepId: old.account_id });
    if (acc.error) return send(res, 400, { error: acc.error });
    const tx = repo.updateTx(uid, old.id, {
      type: merged.type,
      amount: Math.round(Number(merged.amount) * 100) / 100,
      category: String(merged.category).trim(),
      note: String(merged.note || '').trim().slice(0, 200),
      date: merged.date,
      account_id: acc.id,
    });
    return send(res, 200, tx);
  }

  // หมวดของระบบ + หมวดอื่นที่ผู้ใช้คนนี้เคยใช้ (เช่น พิมพ์ #หมวดเอง) ต่อท้าย
  // หมวดที่พิมพ์เองยังไม่มีชนิดของตัวเอง (รอข้อ 1.4 หมวดของผู้ใช้) จึงถือเป็นรายจ่าย
  if (p === '/api/categories' && method === 'GET') {
    const extra = repo
      .categoriesUsed(uid)
      .filter((name) => !ALL_CATEGORIES.includes(name))
      .map((name) => ({ name, icon: DEFAULT_ICON, type: 'expense' }));
    return send(res, 200, [...publicCategories(), ...extra]);
  }

  if (p === '/api/export.csv' && method === 'GET') {
    // ตัวกรองเดียวกับหน้ารายการ ไม่ระบุช่วงวันที่ = ทั้งหมด
    const r = parseTxQuery(url.searchParams);
    if (r.error) return send(res, 400, { error: r.error });
    const rows = repo.searchTx(uid, r.filter, { oldest: true });
    const accName = new Map(repo.listAccounts(uid).map((a) => [a.id, a.name]));
    const header = 'date,type,amount,category,note,source,account';
    const lines = rows.map((t) =>
      [t.date, t.type, t.amount, t.category, t.note, t.source, accName.get(t.account_id) ?? ''].map(csvEscape).join(','));
    const sp = url.searchParams;
    const range = sp.get('from') || sp.get('to')
      ? `${r.filter.from || 'start'}_${r.filter.to || 'end'}`
      : sp.get('month') && sp.get('all') !== '1' ? month : 'all';
    const filtered = r.filter.q || r.filter.category || r.filter.type || r.filter.account_id ? '-filtered' : '';
    const name = `money-${range}${filtered}.csv`;
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
    });
    return res.end('﻿' + [header, ...lines].join('\n')); // BOM ให้ Excel อ่านภาษาไทยได้
  }

  // --- นำเข้า CSV: ดูตัวอย่าง → นำเข้า → (ยกเลิกได้) ---
  if ((p === '/api/import/preview' || p === '/api/import') && method === 'POST') {
    let b;
    try {
      b = await readJson(req, 4 * MAX_IMPORT_CHARS); // ตัวอักษรไทย 1 ตัว = 3 ไบต์
    } catch {
      return send(res, 413, { error: 'ไฟล์ใหญ่เกินไป (ไม่เกินประมาณ 3 MB)' });
    }
    const a = analyzeImport(uid, b);
    if (a.error) return send(res, 400, { error: a.error });
    if (p === '/api/import/preview') {
      const { items, ...rest } = a;
      const pick = (status, n) => items.filter((t) => t.status === status).slice(0, n).map(importItemView);
      return send(res, 200, {
        ...rest,
        preview: pick('ok', 20),
        dups: pick('dup', 100),
        errors: pick('error', 100),
        warnings: [...new Set(items.filter((t) => t.status !== 'error' && t.warning).map((t) => t.warning))].slice(0, 20),
        new_categories: [...new Set(items.filter((t) => t.status !== 'error' && !ALL_CATEGORIES.includes(t.category)).map((t) => t.category))].slice(0, 20),
      });
    }
    if (a.problem) return send(res, 400, { error: a.problem });
    const skipDup = b.skip_duplicates !== false;
    const todo = a.items.filter((t) => t.status === 'ok' || (!skipDup && t.status === 'dup'));
    if (!todo.length) return send(res, 400, { error: 'ไม่มีรายการให้นำเข้า' });
    const ids = repo.importTxs(uid, todo.map(({ type, amount, category, note, date, account_id }) => ({ type, amount, category, note, date, account_id })));
    const dates = todo.map((t) => t.date).sort();
    log.info(`[import] ${repo.getUser(uid)?.username ?? uid} นำเข้า ${ids.length} รายการ`);
    return send(res, 201, {
      imported: ids.length, ids,
      skipped_dup: skipDup ? a.counts.dup : 0, skipped_error: a.counts.error,
      from: dates[0], to: dates.at(-1),
    });
  }

  if (p === '/api/import/undo' && method === 'POST') {
    let b;
    try { b = await readJson(req, 200_000); } catch { return send(res, 413, { error: 'ข้อมูลใหญ่เกินไป' }); }
    const ids = b.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_IMPORT_ROWS || !ids.every((x) => Number.isInteger(x) && x > 0)) {
      return send(res, 400, { error: 'ids ไม่ถูกต้อง' });
    }
    return send(res, 200, { deleted: repo.deleteImported(uid, ids) });
  }

  // --- งบประมาณรายเดือน ---
  if (p === '/api/budgets' && method === 'GET') {
    return send(res, 200, { month, ...repo.budgetStatus(uid, month) }); // month ตรวจแล้วด้านบน
  }

  // ตั้งงบหลายหมวดพร้อมกัน: { budgets: { "": 20000, "อาหาร": 5000, "เดินทาง": null } } ("" = งบรวม, null/0 = ลบ)
  if (p === '/api/budgets' && method === 'PUT') {
    const b = await readJson(req);
    const entries = Object.entries(b?.budgets && typeof b.budgets === 'object' ? b.budgets : {});
    if (!entries.length || entries.length > 50) return send(res, 400, { error: 'ไม่มีงบที่จะบันทึก' });
    const changes = [];
    for (const [category, raw] of entries) {
      if (category !== repo.TOTAL_BUDGET && !EXPENSE_CATEGORIES.includes(category)) {
        return send(res, 400, { error: `ตั้งงบได้เฉพาะหมวดรายจ่าย (${category})` });
      }
      const amount = raw === null || raw === '' ? 0 : Number(raw);
      if (!Number.isFinite(amount) || amount < 0 || amount >= 1e9) return send(res, 400, { error: `จำนวนเงินของ ${category || 'งบรวม'} ไม่ถูกต้อง` });
      changes.push([category, amount]);
    }
    for (const [category, amount] of changes) repo.setBudget(uid, category, amount);
    const cur = now().month;
    return send(res, 200, { month: cur, ...repo.budgetStatus(uid, cur) });
  }

  // --- กระเป๋าเงิน ---
  if (p === '/api/accounts' && method === 'GET') return send(res, 200, accountsView(uid));

  if (p === '/api/accounts' && method === 'POST') {
    if (repo.countAccounts(uid) >= MAX_ACCOUNTS) return send(res, 400, { error: `มีกระเป๋าได้ไม่เกิน ${MAX_ACCOUNTS} ใบ` });
    const r = parseAccount(uid, await readJson(req), { create: true });
    if (r.error) return send(res, 400, { error: r.error });
    const a = repo.addAccount(uid, r.changes);
    return send(res, 201, repo.listAccounts(uid).find((x) => x.id === a.id));
  }

  m = p.match(/^\/api\/accounts\/(\d+)$/);
  if (m) {
    const acc = repo.getAccount(uid, Number(m[1]));
    if (!acc) return send(res, 404, { error: 'ไม่พบกระเป๋า' });
    const isDefault = repo.defaultAccountId(uid) === acc.id;
    if (method === 'PATCH') {
      const b = await readJson(req);
      const r = parseAccount(uid, b, { id: acc.id });
      if (r.error) return send(res, 400, { error: r.error });
      if (b.is_default !== undefined && b.is_default !== true) return send(res, 400, { error: 'is_default ใส่ได้แค่ true (เลือกกระเป๋าอื่นเป็นกระเป๋าหลักแทน)' });
      const archived = r.changes.archived ?? !!acc.archived;
      if (archived && (isDefault || b.is_default)) {
        return send(res, 400, { error: 'ปิดใช้กระเป๋าหลักไม่ได้ ตั้งกระเป๋าอื่นเป็นกระเป๋าหลักก่อน' });
      }
      repo.updateAccount(uid, acc.id, r.changes);
      if (b.is_default) repo.setDefaultAccount(uid, acc.id);
      return send(res, 200, accountsView(uid));
    }
    if (method === 'DELETE') {
      if (isDefault) return send(res, 400, { error: 'ลบกระเป๋าหลักไม่ได้ ตั้งกระเป๋าอื่นเป็นกระเป๋าหลักก่อน' });
      if (!repo.deleteAccount(uid, acc.id)) {
        return send(res, 409, { error: 'กระเป๋านี้มีรายการหรือการโอนอยู่ ลบไม่ได้ (ปิดใช้แทนได้ ประวัติจะยังอยู่)' });
      }
      return send(res, 200, accountsView(uid));
    }
  }

  // --- โอนระหว่างกระเป๋า (ไม่นับเป็นรายรับ/รายจ่าย) ---
  if (p === '/api/transfers' && method === 'GET') {
    const limit = Number(url.searchParams.get('limit') || 20);
    if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) return send(res, 400, { error: `limit ต้องเป็น 1–${PAGE_MAX}` });
    return send(res, 200, repo.listTransfers(uid, limit));
  }

  if (p === '/api/transfers' && method === 'POST') {
    const b = await readJson(req);
    const from = pickAccount(uid, b.from_id);
    const to = pickAccount(uid, b.to_id);
    if (from.error || to.error) return send(res, 400, { error: from.error || to.error });
    if (!from.id || !to.id) return send(res, 400, { error: 'เลือกกระเป๋าต้นทางและปลายทาง' });
    if (from.id === to.id) return send(res, 400, { error: 'กระเป๋าต้นทางกับปลายทางต้องไม่ใช่ใบเดียวกัน' });
    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e9) return send(res, 400, { error: 'จำนวนเงินไม่ถูกต้อง' });
    if (b.date && !realDate(b.date)) return send(res, 400, { error: 'วันที่ไม่ถูกต้อง' });
    const note = String(b.note ?? '').trim();
    if (note.length > 100) return send(res, 400, { error: 'บันทึกยาวไม่เกิน 100 ตัวอักษร' });
    const x = repo.addTransfer(uid, { from: from.id, to: to.id, amount, note, date: b.date || now().date });
    return send(res, 201, x);
  }

  m = p.match(/^\/api\/transfers\/(\d+)$/);
  if (m && method === 'DELETE') {
    const ge = repo.goalEntryByTransfer(uid, Number(m[1]));
    if (ge) return send(res, 400, { error: `การโอนนี้มาจากเป้า "${ge.goal_name}" ยกเลิกได้ที่ประวัติของเป้าในหน้าเป้าหมายการออม` });
    if (!repo.deleteTransfer(uid, Number(m[1]))) return send(res, 404, { error: 'ไม่พบรายการโอน' });
    return send(res, 200, { ok: true });
  }

  // --- เป้าหมายการออม ---
  if (p === '/api/goals' && method === 'GET') {
    const goals = goalsList(uid);
    return send(res, 200, { goals, total_saved: Math.round(goals.filter((g) => !g.archived).reduce((sum, g) => sum + g.saved, 0) * 100) / 100 });
  }

  if (p === '/api/goals' && method === 'POST') {
    if (repo.listGoals(uid).length >= MAX_GOALS) return send(res, 400, { error: `มีเป้าหมายได้ไม่เกิน ${MAX_GOALS} เป้า (ลบเป้าที่ไม่ใช้ก่อน)` });
    const r = parseGoal(uid, await readJson(req), { create: true });
    if (r.error) return send(res, 400, { error: r.error });
    const g = repo.addGoal(uid, { ...r.changes, saved: r.saved });
    return send(res, 201, goalById(uid, g.id));
  }

  m = p.match(/^\/api\/goals\/(\d+)(\/entries(?:\/(\d+))?)?$/);
  if (m) {
    const goal = repo.getGoal(uid, Number(m[1]));
    if (!goal) return send(res, 404, { error: 'ไม่พบเป้าหมาย' });
    if (!m[2]) {
      if (method === 'PATCH') {
        const r = parseGoal(uid, await readJson(req), { id: goal.id });
        if (r.error) return send(res, 400, { error: r.error });
        repo.updateGoal(uid, goal.id, r.changes);
        return send(res, 200, goalById(uid, goal.id));
      }
      if (method === 'DELETE') {
        repo.deleteGoal(uid, goal.id);
        return send(res, 200, { ok: true });
      }
    } else if (!m[3]) {
      if (method === 'GET') return send(res, 200, repo.listGoalEntries(uid, goal.id, 100));
      if (method === 'POST') {
        const b = await readJson(req);
        const amount = Number(b.amount);
        if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) >= 1e9) return send(res, 400, { error: 'จำนวนเงินไม่ถูกต้อง' });
        if (b.date !== undefined && (!realDate(String(b.date)) || b.date > now().date)) return send(res, 400, { error: 'วันที่ไม่ถูกต้อง (ต้องไม่เกินวันนี้)' });
        const note = String(b.note ?? '').trim();
        if (note.length > 100) return send(res, 400, { error: 'บันทึกยาวไม่เกิน 100 ตัวอักษร' });
        // เป้าที่ผูกกระเป๋า: account_id = กระเป๋าต้นทาง (เก็บ) / ปลายทาง (ถอน) ไม่ระบุ = กระเป๋าหลัก
        const acc = pickAccount(uid, b.account_id);
        if (acc.error) return send(res, 400, { error: acc.error });
        const saved = repo.goalSaved(uid, goal.id);
        if (amount < 0 && saved + amount < -0.001) return send(res, 400, { error: `ถอนได้ไม่เกินยอดที่เก็บไว้ (${saved.toLocaleString('en-US')} บาท)` });
        const entry = repo.addGoalEntry(uid, goal.id, { amount, date: b.date, note, source: 'web', account_id: acc.id });
        return send(res, 201, { entry, goal: goalById(uid, goal.id) });
      }
    } else if (method === 'DELETE') {
      const e = repo.getGoalEntry(uid, Number(m[3]));
      if (!e || e.goal_id !== goal.id) return send(res, 404, { error: 'ไม่พบรายการนี้' });
      // ลบรายการเก็บเงินที่ทำให้ยอดติดลบไม่ได้ (เช่น ลบรายการเก็บ แต่ถอนไปแล้ว)
      if (repo.goalSaved(uid, goal.id) - e.amount < -0.001) return send(res, 400, { error: 'ลบไม่ได้ เพราะจะทำให้ยอดเก็บติดลบ (ลบรายการถอนก่อน)' });
      repo.deleteGoalEntry(uid, e.id);
      return send(res, 200, { ok: true, goal: goalById(uid, goal.id) });
    }
  }

  // --- รายการประจำอัตโนมัติ ---
  if (p === '/api/recurring' && method === 'GET') return send(res, 200, recurringList(uid));

  if (p === '/api/recurring' && method === 'POST') {
    if (repo.listRecurring(uid).length >= MAX_RECURRING) return send(res, 400, { error: `มีรายการประจำได้ไม่เกิน ${MAX_RECURRING} รายการ` });
    const r = parseRecurring(uid, await readJson(req), { create: true });
    if (r.error) return send(res, 400, { error: r.error });
    const rec = repo.addRecurring(uid, r.changes);
    const created = runRecurringFor(uid); // ถึงวันแล้ว (หรือเริ่มย้อนหลัง) จดให้ทันที
    return send(res, 201, { ...recurringList(uid).find((x) => x.id === rec.id), created });
  }

  m = p.match(/^\/api\/recurring\/(\d+)$/);
  if (m) {
    const old = repo.listRecurring(uid).find((x) => x.id === Number(m[1]));
    if (!old) return send(res, 404, { error: 'ไม่พบรายการประจำ' });
    if (method === 'PATCH') {
      const b = await readJson(req);
      const r = parseRecurring(uid, b, { old });
      if (r.error) return send(res, 400, { error: r.error });
      const c = r.changes;
      if (c.active === true && !old.active) {
        const times = c.times !== undefined ? c.times : old.times;
        if (times && old.runs >= times) return send(res, 400, { error: `ครบ ${times} งวดแล้ว เพิ่มจำนวนงวดก่อนถ้าจะใช้ต่อ` });
        // เปิดใช้อีกครั้ง: ไม่จดย้อนหลังช่วงที่หยุดไว้
        if (c.start_date === undefined) c.start_date = now().date;
      }
      // เพิ่มจำนวนงวดของรายการที่ครบแล้ว → ใช้ต่อ (ระบบปิดให้เองตอนครบ)
      if (c.times !== undefined && old.times && old.runs >= old.times && (c.times === null || c.times > old.runs) && c.active === undefined) {
        c.active = true;
        if (c.start_date === undefined) c.start_date = now().date;
      }
      repo.updateRecurring(uid, old.id, c);
      const created = runRecurringFor(uid);
      return send(res, 200, { ...recurringList(uid).find((x) => x.id === old.id), created });
    }
    if (method === 'DELETE') {
      repo.deleteRecurring(uid, old.id);
      return send(res, 200, { ok: true });
    }
  }

  // --- bills ---
  if (p === '/api/bills' && method === 'GET') {
    const n = now();
    return send(res, 200, repo.listBills(uid).map((b) => repo.billStatus(b, n)));
  }

  if (p === '/api/bills' && method === 'POST') {
    const r = parseBill(await readJson(req));
    if (r.error) return send(res, 400, { error: r.error });
    return send(res, 201, repo.billStatus(repo.addBill(uid, r.bill)));
  }

  m = p.match(/^\/api\/bills\/(\d+)(?:\/(pay|unpay|history))?$/);
  if (m) {
    const bill = repo.getBill(uid, Number(m[1]));
    if (!bill) return send(res, 404, { error: 'ไม่พบบิล' });
    const action = m[2];
    if (action === 'pay' && method === 'POST') {
      const st = repo.billStatus(bill);
      if (st.done) return send(res, 400, { error: `บิลนี้จ่ายครบ ${st.times} งวดแล้ว (เพิ่มจำนวนงวดได้ที่แก้ไขบิล)` });
      const b = await readJson(req);
      const amount = b.amount ? Number(b.amount) : undefined;
      if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0 || amount >= 1e9)) return send(res, 400, { error: 'จำนวนเงินไม่ถูกต้อง' });
      if (b.account_id !== undefined && b.account_id !== null && !repo.getAccount(uid, Number(b.account_id))) {
        return send(res, 400, { error: 'ไม่พบกระเป๋านี้' });
      }
      const tx = repo.payBill(uid, bill, amount, { account_id: b.account_id ? Number(b.account_id) : null });
      return send(res, 201, { ...tx, bill: repo.billStatus(repo.getBill(uid, bill.id)), budget_alerts: budgetAlerts(uid, [tx]) });
    }
    if (action === 'unpay' && method === 'POST') {
      const r = repo.unpayBill(uid, bill);
      if (!r) return send(res, 400, { error: 'บิลนี้ยังไม่ได้จ่ายรอบนี้' });
      return send(res, 200, { deleted_tx: r.tx, bill: repo.billStatus(r.bill) });
    }
    if (action === 'history' && method === 'GET') {
      const rows = repo.billHistory(uid, bill.id, 12);
      const total = rows.reduce((s, t) => s + t.amount, 0);
      return send(res, 200, {
        bill: repo.billStatus(bill),
        payments: rows,
        average: rows.length ? Math.round((total / rows.length) * 100) / 100 : null,
      });
    }
    if (!action && (method === 'PATCH' || method === 'PUT')) {
      const r = parseBill(await readJson(req), { partial: true });
      if (r.error) return send(res, 400, { error: r.error });
      return send(res, 200, repo.billStatus(repo.updateBill(uid, bill.id, r.bill)));
    }
    if (!action && method === 'DELETE') {
      repo.deleteBill(uid, bill.id);
      return send(res, 200, { ok: true });
    }
  }

  return send(res, 404, NOT_FOUND);
}

const server = http.createServer((req, res) => {
  setSecurityHeaders(req, res);
  route(req, res).catch((err) => {
    if (err instanceof BodyTooLarge) {
      if (!res.headersSent) send(res, 413, { error: 'ข้อมูลที่ส่งมาใหญ่เกินไป' }, { Connection: 'close' });
      return;
    }
    // รายละเอียด error อยู่ใน log เท่านั้น ไม่ส่ง stack ให้ผู้ใช้
    log.error(`[http] ${req.method} ${String(req.url).split('?')[0]}`, err);
    if (!res.headersSent) send(res, 500, { error: 'เกิดข้อผิดพลาดในระบบ ลองใหม่อีกครั้งครับ' });
  });
});

server.listen(PORT, HOST, () => {
  log.info(`💰 money-bot พร้อมแล้วที่พอร์ต ${PORT} (ผู้ใช้ ${repo.listUsers().length} คน)`);
  startRecurring();
  startReminders();
  lineBotId(); // ถามไอดีบอทจาก LINE ไว้ก่อน (ใช้ทำปุ่มเชื่อม LINE ในหน้าเว็บ)
});

// error ที่ไม่มีใครจับ: เขียนลง log ก่อนปิด (run-app.bat จะเปิดใหม่ให้เอง)
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, (err) => {
    log.error(`ระบบหยุดทำงานเพราะ error (${ev}):`, err);
    process.exit(1);
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close();
    repo.db.close();
    process.exit(0);
  });
}
