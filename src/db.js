import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { now, daysInMonth } from './time.js';
import { log } from './log.js';
import { migrate } from './migrations.js';
import { DEFAULT_ACCOUNT, ACCOUNT_TYPES } from './accounts.js';

// กันเทสต์เปิดฐานข้อมูลจริง (เช่น import ไฟล์ที่แตะ db.js แบบ static ก่อนตั้ง DATA_DIR)
if (process.env.NODE_TEST_CONTEXT && !process.env.DATA_DIR) {
  throw new Error('เทสต์ต้องตั้ง DATA_DIR ก่อน import db.js (กันเขียนลงข้อมูลจริง) ให้ import ใน before() หลังตั้ง DATA_DIR');
}
const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'money.db'));

db.exec('PRAGMA journal_mode = WAL;');

// สร้าง/อัปเดตโครงสร้างตาราง (ดู src/migrations.js) สำรองไว้ก่อนถ้ามีข้อมูลอยู่แล้ว
migrate(db, { backupDir: process.env.BACKUP_DIR || path.resolve('backups') });

// ---------- settings ----------
export function getSetting(key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}
export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

// ---------- event จาก LINE ----------
const EVENT_KEEP_DAYS = 7;
let lastEventPrune = 0;

/** ลบ event ที่รับก่อนเวลา before (ค่าเริ่มต้น 7 วันก่อน) คืนจำนวนที่ลบ */
export function pruneEvents(before = now(-EVENT_KEEP_DAYS).stamp) {
  return db.prepare('DELETE FROM processed_events WHERE received_at < ?').run(before).changes;
}

/**
 * จองว่ากำลังจะทำ event นี้: คืน true ถ้ายังไม่เคยเห็น, false ถ้าเคยทำไปแล้ว (ส่งซ้ำ)
 * event ที่ไม่มี id (ระบบเก่าของ LINE) ถือว่าใหม่เสมอ
 */
export function claimEvent(eventId) {
  if (!eventId) return true;
  if (Date.now() - lastEventPrune > 60 * 60 * 1000) {
    lastEventPrune = Date.now();
    pruneEvents();
  }
  return (
    db.prepare('INSERT OR IGNORE INTO processed_events (event_id, received_at) VALUES (?, ?)')
      .run(String(eventId), now().stamp).changes > 0
  );
}

// ---------- รหัสผ่าน ----------
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

const DUMMY_HASH = hashPassword('dummy-password-for-timing');

export function verifyPassword(password, stored) {
  const [alg, salt, hash] = String(stored || DUMMY_HASH).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(password), Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(got, expected);
}

// ---------- users ----------
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ไม่มี 0/O/1/I กันสับสน
function genLinkCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!db.prepare('SELECT 1 FROM users WHERE link_code = ?').get(code)) return code;
  }
}

export const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;
export const NAME_MAX = 50;
export const MAX_BILL_DAYS = 7;

/** ชื่อที่แสดง: ตัดช่องว่าง/อักขระควบคุม คืน null ถ้าว่างหรือยาวเกิน NAME_MAX */
export function cleanDisplayName(value) {
  // eslint-disable-next-line no-control-regex
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return name && [...name].length <= NAME_MAX ? name : null;
}

export const listUsers = () => db.prepare('SELECT * FROM users ORDER BY id').all();
export const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
export const getUserByUsername = (u) => db.prepare('SELECT * FROM users WHERE username = ?').get(String(u));
export const getUserByLine = (lineId) => db.prepare('SELECT * FROM users WHERE line_user_id = ?').get(lineId);
export const getUserByLinkCode = (code) =>
  db.prepare('SELECT * FROM users WHERE link_code = ?').get(String(code).toUpperCase());
export const countAdmins = () => db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 1').get().c;
/** ชื่อผู้ใช้ซ้ำแบบไม่สนตัวพิมพ์เล็ก/ใหญ่ (กันมี Mom กับ mom พร้อมกัน) */
export const getUserByUsernameCI = (u) =>
  db.prepare('SELECT * FROM users WHERE lower(username) = lower(?)').get(String(u));

// เปิดให้สมัครใช้งานเองจากหน้าเว็บ: ค่าเริ่มต้นเปิด ผู้ดูแลปิดได้ในหน้าจัดการผู้ใช้
export const registrationOpen = () => getSetting('register_open') !== '0';
export const setRegistrationOpen = (open) => setSetting('register_open', open ? '1' : '0');

export function createUser({ name, username, password, is_admin = false, id }) {
  const info = db
    .prepare(
      `INSERT INTO users (id, name, username, password_hash, is_admin, link_code, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id ?? null, name, username, hashPassword(password), is_admin ? 1 : 0, genLinkCode(), now().stamp);
  const uid = Number(info.lastInsertRowid);
  defaultAccountId(uid); // สร้างกระเป๋า "เงินสด" ให้
  return getUser(uid);
}

/**
 * ตั้งรหัสผ่านใหม่ แล้วให้ทุกเครื่องที่ล็อกอินอยู่หลุด
 * keepSession = id_hash ของ session ที่ไม่ต้องหลุด (ผู้ใช้เปลี่ยนรหัสเองจากเครื่องนี้)
 */
export function setPassword(id, password, { keepSession = null } = {}) {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), id);
  deleteUserSessions(id, { except: keepSession });
}

export function renameUser(id, name) {
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
}

export function newLinkCode(id) {
  db.prepare('UPDATE users SET link_code = ? WHERE id = ?').run(genLinkCode(), id);
  return getUser(id).link_code;
}

export function linkLine(id, lineUserId) {
  db.prepare('UPDATE users SET line_user_id = ?, link_code = NULL WHERE id = ?').run(lineUserId, id);
}

export function unlinkLine(id) {
  db.prepare('UPDATE users SET line_user_id = NULL, link_code = ? WHERE id = ?').run(genLinkCode(), id);
}

// ---------- ตั้งค่าแจ้งเตือนรายคน (ตรวจค่าก่อนเรียก: server.js / bot.js) ----------
export const REMIND_FIELDS = ['remind_enabled', 'remind_hour', 'bill_days_before', 'monthly_summary', 'weekly_summary'];

/** ค่าตั้งแจ้งเตือนของผู้ใช้ในรูปที่อ่านง่าย (remind_hour = null คือใช้ค่าของระบบ) */
export function remindSettings(u) {
  return {
    remind_enabled: !!u.remind_enabled,
    remind_hour: u.remind_hour ?? null,
    bill_days_before: u.bill_days_before,
    monthly_summary: !!u.monthly_summary,
    weekly_summary: !!u.weekly_summary,
  };
}

/** แก้เฉพาะช่องที่ส่งมา ช่องที่ไม่รู้จักถูกข้าม */
export function updateRemindSettings(id, changes) {
  const keys = REMIND_FIELDS.filter((k) => changes[k] !== undefined);
  if (!keys.length) return;
  const toDb = (v) => (typeof v === 'boolean' ? Number(v) : v);
  db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...keys.map((k) => toDb(changes[k])), id);
}

export function setLastRemind(id, date) {
  db.prepare('UPDATE users SET last_remind_date = ? WHERE id = ?').run(date, id);
}

/** ลบผู้ใช้พร้อมข้อมูลทั้งหมดของเขา */
export function deleteUser(id) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM transactions WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM bills WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM slips WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM budgets WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM transfers WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM accounts WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM recurring_runs WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM recurring WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM goal_entries WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM goals WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** ข้อมูลผู้ใช้ที่ส่งออกไปหน้าเว็บได้ (ไม่มีรหัสผ่าน) */
export function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    is_admin: !!u.is_admin,
    line_linked: !!u.line_user_id,
    link_code: u.line_user_id ? null : u.link_code,
    created_at: u.created_at,
    settings: remindSettings(u),
  };
}

/** ตอนเปิดระบบ: สร้างผู้ดูแลคนแรกจาก .env และย้ายเจ้าของ LINE เดิมมา */
function bootstrap() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (count === 0) {
    const password = process.env.WEB_PASSWORD;
    const username = process.env.WEB_USER || 'admin';
    if (!password) {
      log.warn('⚠️  ยังไม่มีผู้ใช้ในระบบ: ตั้ง WEB_PASSWORD ใน .env แล้วรีสตาร์ต เพื่อสร้างผู้ดูแลคนแรก');
      return;
    }
    createUser({ id: 1, name: username, username, password, is_admin: true });
    log.info(`[users] สร้างผู้ดูแลระบบ "${username}" แล้ว`);
  }

  // ระบบเวอร์ชันก่อนเก็บเจ้าของ LINE ไว้ใน settings → ผูกให้ผู้ดูแลคนแรก
  const owner = process.env.LINE_OWNER_ID || getSetting('line_owner');
  if (owner && !getUserByLine(owner)) {
    const admin = db.prepare('SELECT * FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1').get();
    if (admin && !admin.line_user_id) {
      linkLine(admin.id, owner);
      log.info(`[users] เชื่อม LINE เดิมเข้ากับ "${admin.username}" แล้ว`);
    }
  }
}

// ---------- session ล็อกอินหน้าเว็บ ----------
// ตัวรหัส session อยู่ใน cookie ของผู้ใช้เท่านั้น ฐานข้อมูลเก็บแค่ sha256 (ถ้าไฟล์ DB หลุดก็เอาไปล็อกอินไม่ได้)
export const SESSION_DAYS = 30;        // ติ๊ก "จำฉันไว้"
export const SESSION_IDLE_HOURS = 12;  // ไม่ติ๊ก: หมดเมื่อปิดเบราว์เซอร์ หรือไม่ได้ใช้ 12 ชั่วโมง
const TOUCH_EVERY_MIN = 5;

export const tokenHash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const sessionDays = (persistent) => (persistent ? SESSION_DAYS : SESSION_IDLE_HOURS / 24);

/** สร้าง session ใหม่ คืนรหัสสำหรับใส่ cookie (ไม่ได้เก็บตัวนี้ไว้ที่ไหนอีก) */
export function createSession(userId, { persistent = false, userAgent = '' } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const n = now();
  db.prepare(
    `INSERT INTO sessions (id_hash, user_id, persistent, created_at, last_seen_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(tokenHash(token), userId, persistent ? 1 : 0, n.stamp, n.stamp, now(sessionDays(persistent)).stamp, String(userAgent || '').slice(0, 200));
  return token;
}

/** หา session จากรหัสใน cookie คืน { user, session } หรือ null (หมดอายุแล้วจะลบทิ้ง) */
export function getSession(token) {
  if (typeof token !== 'string' || !token || token.length > 100) return null;
  const session = db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(tokenHash(token));
  if (!session) return null;
  if (session.expires_at <= now().stamp) {
    deleteSession(session.id_hash);
    return null;
  }
  const user = getUser(session.user_id);
  return user ? { user, session } : null;
}

/** ต่ออายุเมื่อมีการใช้งาน (ไม่บ่อยกว่าทุก 5 นาที) คืน true ถ้าต่อแล้ว */
export function touchSession(session) {
  if (session.last_seen_at > now(-TOUCH_EVERY_MIN / 1440).stamp) return false;
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?')
    .run(now().stamp, now(sessionDays(session.persistent)).stamp, session.id_hash);
  return true;
}

export function deleteSession(idHash) {
  db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
}

/** ให้ทุกเครื่องของผู้ใช้หลุด (ยกเว้น except) คืนจำนวนที่ลบ */
export function deleteUserSessions(userId, { except = null } = {}) {
  return Number(
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash IS NOT ?').run(userId, except).changes
  );
}

export const countSessions = (userId) =>
  db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND expires_at > ?').get(userId, now().stamp).c;

export function pruneSessions() {
  return Number(db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now().stamp).changes);
}

// ---------- กันเดารหัสผ่าน (เก็บในฐานข้อมูล ไม่หายตอนรีสตาร์ต) ----------
export const LOGIN_MAX_FAILS = 10;
export const LOGIN_WINDOW_MIN = 15;
const windowStart = () => now(-LOGIN_WINDOW_MIN / 1440).stamp;

/** key: ip:<ที่อยู่> หรือ user:<ชื่อผู้ใช้ตัวเล็ก> — ล็อกถ้า key ใดผิดครบจำนวนในช่วงเวลา */
export function loginLocked(keys) {
  const q = db.prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE key = ? AND at > ?');
  const since = windowStart();
  return keys.some((k) => q.get(k, since).c >= LOGIN_MAX_FAILS);
}

export function recordLoginFail(keys) {
  const n = now().stamp;
  const ins = db.prepare('INSERT INTO login_attempts (key, at) VALUES (?, ?)');
  for (const k of keys) ins.run(k, n);
  db.prepare('DELETE FROM login_attempts WHERE at < ?').run(now(-1).stamp); // เก็บแค่ 1 วัน
}

export function clearLoginFails(key) {
  db.prepare('DELETE FROM login_attempts WHERE key = ?').run(key);
}

/** จำนวนครั้งที่บันทึกไว้ของ key ในช่วง minutes นาทีล่าสุด (ใช้จำกัดการสมัครใช้งาน) */
export function attemptsSince(key, minutes) {
  return db.prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE key = ? AND at > ?')
    .get(key, now(-minutes / 1440).stamp).c;
}

pruneSessions();

// ---------- transactions (ทุกฟังก์ชันจำกัดเฉพาะข้อมูลของผู้ใช้คนนั้น) ----------
export function addTx(userId, { type, amount, category, note = '', date, source = 'web', account_id = null }) {
  const n = now();
  const info = db
    .prepare(
      `INSERT INTO transactions (user_id, type, amount, category, note, date, created_at, source, account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(userId, type, amount, category, note, date || n.date, n.stamp, source, ownAccountId(userId, account_id));
  return getTx(userId, Number(info.lastInsertRowid));
}

export const getTx = (userId, id) =>
  db.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').get(id, userId);

/**
 * เงื่อนไขค้นหารายการ (server.js ตรวจค่ามาแล้ว) เริ่มด้วย user_id เสมอ
 * filter: { from, to (YYYY-MM-DD รวมวันนั้น), q (คำค้น หลายคำ = ต้องเจอทุกคำ), category, type, account_id }
 */
function txWhere(userId, { from, to, q, category, type, account_id } = {}) {
  const where = ['user_id = ?'];
  const params = [userId];
  if (from) { where.push('date >= ?'); params.push(from); }
  if (to) { where.push('date <= ?'); params.push(to); }
  if (type) { where.push('type = ?'); params.push(type); }
  if (category) { where.push('category = ?'); params.push(category); }
  if (account_id) { where.push('account_id = ?'); params.push(account_id); }
  for (const word of String(q || '').split(/\s+/).filter(Boolean)) {
    const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`; // ให้ % _ ที่ผู้ใช้พิมพ์เป็นตัวอักษรธรรมดา
    where.push("(note LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  return { sql: where.join(' AND '), params };
}

/** ค้นหารายการ ใหม่สุดก่อน (หรือ oldest: true = เก่าสุดก่อน สำหรับ CSV) limit ไม่ใส่ = ทั้งหมด */
export function searchTx(userId, filter, { limit = -1, offset = 0, oldest = false } = {}) {
  const { sql, params } = txWhere(userId, filter);
  const order = oldest ? 'date, id' : 'date DESC, id DESC';
  return db
    .prepare(`SELECT * FROM transactions WHERE ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
}

/** ยอดรวมของผลค้นหาทั้งหมด (ไม่ใช่แค่หน้าที่โหลด) */
export function searchTotals(userId, filter) {
  const { sql, params } = txWhere(userId, filter);
  const r = db
    .prepare(
      `SELECT COUNT(*) AS count,
              COALESCE(SUM(CASE WHEN type = 'income' THEN amount END), 0) AS income,
              COALESCE(SUM(CASE WHEN type = 'expense' THEN amount END), 0) AS expense
       FROM transactions WHERE ${sql}`
    )
    .get(...params);
  return { count: r.count, income: r.income, expense: r.expense };
}

export function listAllTx(userId) {
  return db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY date, id').all(userId);
}

export function listTxByDate(userId, date) {
  return db.prepare('SELECT * FROM transactions WHERE user_id = ? AND date = ? ORDER BY id').all(userId, date);
}

/** แก้รายการ: ส่งค่าครบทุกช่อง (ผู้เรียกรวมค่าเดิมกับค่าใหม่เอง) และจดเวลาแก้ไขล่าสุด */
export function updateTx(userId, id, { type, amount, category, note, date, account_id }) {
  const changed = db
    .prepare(
      `UPDATE transactions SET type = ?, amount = ?, category = ?, note = ?, date = ?, account_id = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    )
    .run(type, amount, category, note ?? '', date, ownAccountId(userId, account_id), now().stamp, id, userId).changes;
  return changed ? getTx(userId, id) : null;
}

export function deleteTx(userId, id) {
  const row = db.prepare('SELECT bill_id FROM transactions WHERE id = ? AND user_id = ?').get(id, userId);
  const ok = db.prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  if (ok && row.bill_id) syncBillPaid(userId, row.bill_id); // ลบรายการจ่ายบิล → บิลรอบนั้นกลับเป็นยังไม่จ่าย
  return ok;
}

// ---------- นำเข้า CSV ----------
/** รายการเดิมในช่วงวันที่ (ใช้หารายการซ้ำก่อนนำเข้า) */
export const txKeysBetween = (userId, from, to) =>
  db.prepare('SELECT date, amount, note FROM transactions WHERE user_id = ? AND date BETWEEN ? AND ?').all(userId, from, to);

/** เพิ่มหลายรายการในครั้งเดียว (ผู้เรียกตรวจค่ามาแล้ว) ทั้งหมดหรือไม่มีเลย คืน id ที่สร้าง */
export function importTxs(userId, items) {
  db.exec('BEGIN');
  try {
    const ids = items.map((t) => addTx(userId, { ...t, source: 'import' }).id);
    db.exec('COMMIT');
    return ids;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** ยกเลิกการนำเข้า: ลบเฉพาะรายการที่มาจากการนำเข้าของผู้ใช้คนนี้ */
export function deleteImported(userId, ids) {
  const del = db.prepare("DELETE FROM transactions WHERE id = ? AND user_id = ? AND source = 'import'");
  db.exec('BEGIN');
  try {
    let n = 0;
    for (const id of ids) n += Number(del.run(id, userId).changes);
    db.exec('COMMIT');
    return n;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * ใส่รายการที่เพิ่งลบกลับคืน (ปุ่ม "เลิกทำ") ด้วย id และทุกช่องเดิม ลิงก์กับสลิปจึงกลับมาครบ
 * row ต้องเป็นของ userId เอง และ id ต้องยังว่างอยู่ คืนรายการ หรือ null ถ้ากู้ไม่ได้
 */
export function restoreTx(userId, row) {
  if (!row || row.user_id !== userId) return null;
  row = { ...row, account_id: ownAccountId(userId, row.account_id) }; // กระเป๋าเดิมถูกลบไปแล้ว → กระเป๋าหลัก
  const cols = Object.keys(row); // ชื่อคอลัมน์จากแถวในฐานข้อมูลเอง (ไม่ได้มาจากผู้ใช้)
  const sql = `INSERT OR IGNORE INTO transactions (${cols.map((c) => `"${c}"`).join(', ')})
     VALUES (${cols.map(() => '?').join(', ')})`;
  const changed = db.prepare(sql).run(...cols.map((c) => row[c])).changes;
  if (changed && row.bill_id) syncBillPaid(userId, row.bill_id); // กู้รายการจ่ายบิล → กลับเป็นจ่ายแล้ว
  return changed ? getTx(userId, row.id) : null;
}

/**
 * รายการที่จดบ่อย (ปุ่มลัดในหน้าจดรายการ): กลุ่มตาม ประเภท + รายละเอียด + หมวด
 * นับเฉพาะ days วันล่าสุด ต้องจดอย่างน้อย minCount ครั้ง ไม่นับบิล (มีปุ่มจ่ายของตัวเอง) และรายการประจำ (ระบบจดให้)
 * amount = ยอดของครั้งล่าสุด
 */
export function frequentTx(userId, { limit = 5, days = 90, minCount = 2 } = {}) {
  return db
    .prepare(
      `SELECT g.type, g.note, g.category, g.n AS count, t.amount
       FROM (
         SELECT type, note, category, COUNT(*) AS n, MAX(id) AS last_id
         FROM transactions
         WHERE user_id = ? AND date >= ? AND note != '' AND source NOT IN ('bill', 'recurring')
         GROUP BY type, note, category
         HAVING COUNT(*) >= ?
       ) g
       JOIN transactions t ON t.id = g.last_id AND t.user_id = ?
       ORDER BY g.n DESC, g.last_id DESC
       LIMIT ?`
    )
    .all(userId, now(-days).date, minCount, userId, limit);
}

/** รายการล่าสุดตามลำดับที่จด (ใหม่สุดก่อน) */
export function recentTx(userId, limit = 10) {
  return db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit);
}

export function lastTx(userId) {
  return db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);
}

export function summary(userId, month) {
  const totals = db
    .prepare(
      `SELECT type, COALESCE(SUM(amount), 0) AS total FROM transactions
       WHERE user_id = ? AND substr(date, 1, 7) = ? GROUP BY type`
    )
    .all(userId, month);
  const income = totals.find((t) => t.type === 'income')?.total ?? 0;
  const expense = totals.find((t) => t.type === 'expense')?.total ?? 0;

  const byCategory = db
    .prepare(
      `SELECT category, SUM(amount) AS total, COUNT(*) AS count FROM transactions
       WHERE user_id = ? AND substr(date, 1, 7) = ? AND type = 'expense'
       GROUP BY category ORDER BY total DESC`
    )
    .all(userId, month);

  const daily = db
    .prepare(
      `SELECT date, SUM(amount) AS total FROM transactions
       WHERE user_id = ? AND substr(date, 1, 7) = ? AND type = 'expense'
       GROUP BY date ORDER BY date`
    )
    .all(userId, month);

  return { month, income, expense, balance: income - expense, byCategory, daily };
}

/** รายรับ-รายจ่ายรายเดือน ตั้งแต่ fromMonth ถึง toMonth (เฉพาะเดือนที่มีรายการ) */
export function monthlyTotals(userId, fromMonth, toMonth) {
  return db
    .prepare(
      `SELECT substr(date, 1, 7) AS month,
         COALESCE(SUM(CASE WHEN type = 'income' THEN amount END), 0) AS income,
         COALESCE(SUM(CASE WHEN type = 'expense' THEN amount END), 0) AS expense
       FROM transactions
       WHERE user_id = ? AND date >= ? AND date <= ?
       GROUP BY substr(date, 1, 7) ORDER BY month`
    )
    .all(userId, `${fromMonth}-01`, `${toMonth}-31`);
}

/** รายจ่ายประจำของเดือน (จ่ายบิล, รายการประจำอัตโนมัติ หรือหมวดบิลและที่พัก) ใช้แยกออกจากค่าใช้จ่ายรายวันในรายงาน */
export function fixedExpense(userId, month, billCategory) {
  return db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
       WHERE user_id = ? AND substr(date, 1, 7) = ? AND type = 'expense' AND (source IN ('bill', 'recurring') OR category = ?)`
    )
    .get(userId, month, billCategory).total;
}

/** รายจ่ายที่ยอดสูงสุดของเดือน */
export function topExpenses(userId, month, limit = 10) {
  return db
    .prepare(
      `SELECT * FROM transactions
       WHERE user_id = ? AND substr(date, 1, 7) = ? AND type = 'expense'
       ORDER BY amount DESC, id DESC LIMIT ?`
    )
    .all(userId, month, limit);
}

/** สรุปช่วงวันที่ from–to (รวมทั้งสองวัน) ใช้กับสรุปรายสัปดาห์ */
// ---------- งบประมาณรายเดือน (ใช้ทุกเดือนจนกว่าจะแก้) ----------
/** category ของงบรวมทุกหมวด */
export const TOTAL_BUDGET = '';

export function listBudgets(userId) {
  return db.prepare('SELECT category, amount FROM budgets WHERE user_id = ? ORDER BY category').all(userId);
}

/** ตั้งงบ (amount ไม่มี/0 = ลบงบนั้น) */
export function setBudget(userId, category, amount) {
  if (!amount) {
    db.prepare('DELETE FROM budgets WHERE user_id = ? AND category = ?').run(userId, category);
    return;
  }
  db.prepare(
    `INSERT INTO budgets (user_id, category, amount, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, category) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at`
  ).run(userId, category, Math.round(amount * 100) / 100, now().stamp);
}

/**
 * งบของเดือน month เทียบกับรายจ่ายจริง
 * คืน { total: {amount, spent, left, pct} | null, items: [{category, amount, spent, left, pct}] } (ใช้มาก % ก่อน)
 */
export function budgetStatus(userId, month) {
  const budgets = listBudgets(userId);
  if (!budgets.length) return { total: null, items: [] };
  const s = summary(userId, month);
  const spentOf = new Map(s.byCategory.map((c) => [c.category, c.total]));
  const status = (amount, spent) => ({
    amount, spent, left: Math.round((amount - spent) * 100) / 100, pct: Math.round((spent / amount) * 100),
  });
  const total = budgets.find((b) => b.category === TOTAL_BUDGET);
  return {
    total: total ? status(total.amount, s.expense) : null,
    items: budgets
      .filter((b) => b.category !== TOTAL_BUDGET)
      .map((b) => ({ category: b.category, ...status(b.amount, spentOf.get(b.category) || 0) }))
      .sort((a, b) => b.spent / b.amount - a.spent / a.amount),
  };
}

// ---------- กระเป๋าเงิน (ทุกฟังก์ชันจำกัดเฉพาะข้อมูลของผู้ใช้คนนั้น) ----------
const round2 = (v) => Math.round(v * 100) / 100;

export const getAccount = (userId, id) =>
  db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(id, userId);

/** กระเป๋าหลักของผู้ใช้ (รายการที่ไม่ได้ระบุกระเป๋าเข้าที่นี่) ไม่มีเลย = สร้าง "เงินสด" ให้ */
export function defaultAccountId(userId) {
  const cur = db.prepare('SELECT default_account_id AS id FROM users WHERE id = ?').get(userId)?.id;
  if (cur && getAccount(userId, cur)?.archived === 0) return cur;
  let id = db.prepare('SELECT id FROM accounts WHERE user_id = ? AND archived = 0 ORDER BY id LIMIT 1').get(userId)?.id;
  if (!id) id = addAccount(userId, DEFAULT_ACCOUNT).id;
  db.prepare('UPDATE users SET default_account_id = ? WHERE id = ?').run(id, userId);
  return id;
}

/** id กระเป๋าที่เป็นของผู้ใช้จริง (ไม่ระบุ / ไม่ใช่ของเขา = กระเป๋าหลัก) */
function ownAccountId(userId, id) {
  return id && getAccount(userId, Number(id)) ? Number(id) : defaultAccountId(userId);
}

/**
 * กระเป๋าทั้งหมดพร้อมยอดคงเหลือ (ยอดตั้งต้น + รายรับ - รายจ่าย + โอนเข้า - โอนออก)
 * เรียง: ที่ใช้อยู่ก่อน แล้วตามลำดับที่สร้าง
 */
export function listAccounts(userId) {
  const def = defaultAccountId(userId);
  return db
    .prepare(
      `SELECT a.*,
         a.opening_balance
         + COALESCE((SELECT SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE -t.amount END)
                     FROM transactions t WHERE t.user_id = a.user_id AND t.account_id = a.id), 0)
         + COALESCE((SELECT SUM(x.amount) FROM transfers x WHERE x.user_id = a.user_id AND x.to_account = a.id), 0)
         - COALESCE((SELECT SUM(x.amount) FROM transfers x WHERE x.user_id = a.user_id AND x.from_account = a.id), 0)
         AS balance,
         (SELECT COUNT(*) FROM transactions t WHERE t.user_id = a.user_id AND t.account_id = a.id)
         + (SELECT COUNT(*) FROM transfers x WHERE x.user_id = a.user_id AND (x.from_account = a.id OR x.to_account = a.id))
         AS used
       FROM accounts a WHERE a.user_id = ? ORDER BY a.archived, a.id`
    )
    .all(userId)
    .map((a) => ({
      ...a,
      icon: a.icon || ACCOUNT_TYPES[a.type]?.icon || '👛',
      balance: round2(a.balance),
      archived: !!a.archived,
      is_default: a.id === def,
    }));
}

/** ยอดรวมทุกกระเป๋าที่ยังใช้อยู่ (บัตรเครดิตติดลบ = หนี้ ลดยอดรวม) */
export const accountsTotal = (accounts) => round2(accounts.filter((a) => !a.archived).reduce((s, a) => s + a.balance, 0));

export const accountNameTaken = (userId, name, exceptId = 0) =>
  !!db.prepare('SELECT 1 FROM accounts WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?').get(userId, name, exceptId);

export const countAccounts = (userId) =>
  db.prepare('SELECT COUNT(*) AS c FROM accounts WHERE user_id = ?').get(userId).c;

/** สร้างกระเป๋า (ผู้เรียกตรวจชื่อ/ชนิด/ชื่อซ้ำมาแล้ว) */
export function addAccount(userId, { name, type = 'cash', opening_balance = 0 }) {
  const info = db
    .prepare('INSERT INTO accounts (user_id, name, type, opening_balance, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, name, type, round2(Number(opening_balance) || 0), now().stamp);
  return getAccount(userId, Number(info.lastInsertRowid));
}

/** แก้เฉพาะช่องที่ส่งมา: name, type, opening_balance, archived */
export function updateAccount(userId, id, changes) {
  const keys = ['name', 'type', 'opening_balance', 'archived'].filter((k) => changes[k] !== undefined);
  if (keys.length) {
    const val = (k) => (k === 'archived' ? (changes[k] ? 1 : 0) : k === 'opening_balance' ? round2(Number(changes[k]) || 0) : changes[k]);
    db.prepare(`UPDATE accounts SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND user_id = ?`)
      .run(...keys.map(val), id, userId);
  }
  return getAccount(userId, id);
}

export function setDefaultAccount(userId, id) {
  db.prepare('UPDATE users SET default_account_id = ? WHERE id = ?').run(id, userId);
}

/** ลบได้เฉพาะกระเป๋าที่ยังไม่มีรายการหรือการโอน (มีแล้วให้ปิดใช้แทน ประวัติจะได้ไม่หาย) */
export function deleteAccount(userId, id) {
  const used =
    db.prepare('SELECT 1 FROM transactions WHERE user_id = ? AND account_id = ? LIMIT 1').get(userId, id) ||
    db.prepare('SELECT 1 FROM transfers WHERE user_id = ? AND (from_account = ? OR to_account = ?) LIMIT 1').get(userId, id, id);
  if (used) return false;
  db.prepare('UPDATE goals SET account_id = NULL WHERE user_id = ? AND account_id = ?').run(userId, id); // เป้าที่ผูกไว้กลับเป็นไม่ผูก
  return db.prepare('DELETE FROM accounts WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

// ---------- โอนระหว่างกระเป๋า (ไม่นับเป็นรายรับ/รายจ่าย) ----------
const TRANSFER_SELECT = `SELECT x.*, f.name AS from_name, f.type AS from_type, t.name AS to_name, t.type AS to_type
  FROM transfers x
  JOIN accounts f ON f.id = x.from_account AND f.user_id = x.user_id
  JOIN accounts t ON t.id = x.to_account AND t.user_id = x.user_id`;

export const getTransfer = (userId, id) =>
  db.prepare(`${TRANSFER_SELECT} WHERE x.id = ? AND x.user_id = ?`).get(id, userId);

export function listTransfers(userId, limit = 20) {
  return db.prepare(`${TRANSFER_SELECT} WHERE x.user_id = ? ORDER BY x.date DESC, x.id DESC LIMIT ?`).all(userId, limit);
}

/** โอน (ผู้เรียกตรวจว่าทั้งสองกระเป๋าเป็นของผู้ใช้และไม่ใช่กระเป๋าเดียวกันมาแล้ว) */
export function addTransfer(userId, { from, to, amount, note = '', date }) {
  if (!getAccount(userId, from) || !getAccount(userId, to) || from === to) return null;
  const n = now();
  const info = db
    .prepare('INSERT INTO transfers (user_id, from_account, to_account, amount, note, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, from, to, round2(amount), note, date || n.date, n.stamp);
  return getTransfer(userId, Number(info.lastInsertRowid));
}

export function deleteTransfer(userId, id) {
  return db.prepare('DELETE FROM transfers WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

// ---------- รายการประจำอัตโนมัติ (ทุกฟังก์ชันจำกัดเฉพาะข้อมูลของผู้ใช้คนนั้น) ----------
export const RECURRING_FIELDS = ['type', 'amount', 'category', 'note', 'account_id', 'day', 'times', 'start_date', 'active'];

export const getRecurring = (userId, id) =>
  db.prepare('SELECT * FROM recurring WHERE id = ? AND user_id = ?').get(id, userId);

/** รายการประจำทั้งหมดของผู้ใช้ + จำนวนครั้งที่สร้างแล้ว และเดือน/วันที่ล่าสุด */
export function listRecurring(userId) {
  return db
    .prepare(
      `SELECT r.*,
         (SELECT COUNT(*) FROM recurring_runs x WHERE x.recurring_id = r.id AND x.user_id = r.user_id) AS runs,
         (SELECT MAX(month) FROM recurring_runs x WHERE x.recurring_id = r.id AND x.user_id = r.user_id) AS last_month,
         (SELECT MAX(date) FROM recurring_runs x WHERE x.recurring_id = r.id AND x.user_id = r.user_id) AS last_date
       FROM recurring r WHERE r.user_id = ? ORDER BY r.active DESC, r.day, r.id`
    )
    .all(userId);
}

/** ผู้เรียกตรวจค่ามาแล้ว (server.js / bot.js) */
export function addRecurring(userId, r) {
  const n = now();
  const info = db
    .prepare(
      `INSERT INTO recurring (user_id, type, amount, category, note, account_id, day, times, start_date, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(userId, r.type, round2(r.amount), r.category, r.note ?? '', r.account_id ?? null, r.day, r.times ?? null, r.start_date || n.date, n.stamp);
  return getRecurring(userId, Number(info.lastInsertRowid));
}

/** แก้เฉพาะช่องที่ส่งมา (ผู้เรียกตรวจค่ามาแล้ว) */
export function updateRecurring(userId, id, changes) {
  const keys = RECURRING_FIELDS.filter((k) => changes[k] !== undefined);
  if (keys.length) {
    const val = (k) => (k === 'active' ? (changes[k] ? 1 : 0) : k === 'amount' ? round2(changes[k]) : changes[k]);
    db.prepare(`UPDATE recurring SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND user_id = ?`)
      .run(...keys.map(val), now().stamp, id, userId);
  }
  return getRecurring(userId, id);
}

/** ลบรายการประจำ (รายการรับจ่ายที่สร้างไปแล้วยังอยู่) */
export function deleteRecurring(userId, id) {
  db.prepare('DELETE FROM recurring_runs WHERE recurring_id = ? AND user_id = ?').run(id, userId);
  return db.prepare('DELETE FROM recurring WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

/**
 * สร้างรายการของเดือน month (วันที่ date) ให้รายการประจำ id ครั้งเดียว
 * คืนรายการที่สร้าง · false = เดือนนี้สร้างไปแล้ว · null = หยุด/ครบงวด/ไม่พบ (ไม่ต้องลองเดือนถัดไป)
 */
export function runRecurringOnce(userId, id, month, date) {
  db.exec('BEGIN');
  try {
    const r = getRecurring(userId, id);
    const runs = r && db.prepare('SELECT COUNT(*) AS c FROM recurring_runs WHERE recurring_id = ? AND user_id = ?').get(id, userId).c;
    if (!r || !r.active || (r.times && runs >= r.times)) {
      db.exec('ROLLBACK');
      return null;
    }
    const claimed = db
      .prepare('INSERT OR IGNORE INTO recurring_runs (recurring_id, user_id, month, date, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, userId, month, date, now().stamp).changes;
    if (!claimed) {
      db.exec('ROLLBACK');
      return false;
    }
    // กระเป๋าที่ปิดใช้/ลบไปแล้ว → กระเป๋าหลัก
    const acc = r.account_id && getAccount(userId, r.account_id);
    const tx = addTx(userId, {
      type: r.type, amount: r.amount, category: r.category, note: r.note, date,
      source: 'recurring', account_id: acc && !acc.archived ? acc.id : null,
    });
    db.prepare('UPDATE recurring_runs SET tx_id = ? WHERE recurring_id = ? AND month = ?').run(tx.id, id, month);
    if (r.times && runs + 1 >= r.times) db.prepare('UPDATE recurring SET active = 0 WHERE id = ? AND user_id = ?').run(id, userId); // ครบงวด
    db.exec('COMMIT');
    return tx;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---------- เป้าหมายการออม (เงินเข้าเป้าไม่นับเป็นรายจ่าย) ----------
// เป้าที่ผูกกับกระเป๋า (account_id): เก็บ =โอนจากกระเป๋าอื่นเข้ากระเป๋าของเป้า, ถอน = โอนออก (จดใน transfers แล้วเก็บ transfer_id ไว้)
// เป้าที่ไม่ผูก: แค่จดว่ากันเงินไว้ ไม่ย้ายเงินระหว่างกระเป๋า
export const GOAL_FIELDS = ['name', 'target', 'deadline', 'archived', 'account_id'];

export const getGoal = (userId, id) => db.prepare('SELECT * FROM goals WHERE id = ? AND user_id = ?').get(id, userId);

/** กระเป๋าของเป้า (ยังใช้อยู่) หรือ null ถ้าไม่ผูก / กระเป๋าถูกปิดใช้หรือลบไปแล้ว (ถือว่าไม่ผูก) */
export function goalAccount(userId, goal) {
  const a = goal?.account_id ? getAccount(userId, goal.account_id) : null;
  return a && !a.archived ? a : null;
}

/** เป้าทั้งหมดของผู้ใช้ + ยอดเก็บแล้ว (saved) ยอดเก็บเดือนนี้ (this_month) และจำนวนครั้ง (entries) เรียงเป้าที่ยังเปิดก่อน */
export function listGoals(userId, month = now().month) {
  return db
    .prepare(
      `SELECT g.*,
         COALESCE((SELECT SUM(e.amount) FROM goal_entries e WHERE e.goal_id = g.id AND e.user_id = g.user_id), 0) AS saved,
         COALESCE((SELECT SUM(e.amount) FROM goal_entries e WHERE e.goal_id = g.id AND e.user_id = g.user_id AND substr(e.date, 1, 7) = ?), 0) AS this_month,
         (SELECT COUNT(*) FROM goal_entries e WHERE e.goal_id = g.id AND e.user_id = g.user_id) AS entries
       FROM goals g WHERE g.user_id = ? ORDER BY g.archived, g.id`
    )
    .all(month, userId);
}

export const goalNameTaken = (userId, name, exceptId = 0) =>
  !!db.prepare('SELECT 1 FROM goals WHERE user_id = ? AND lower(name) = lower(?) AND id != ?').get(userId, name, exceptId);

/** ผู้เรียกตรวจค่ามาแล้ว · saved = ยอดที่เก็บไว้แล้วก่อนเริ่มจด (บันทึกเป็นรายการแรก ไม่โอนเงิน เพราะเงินอยู่ที่เดิมแล้ว) */
export function addGoal(userId, { name, target, deadline = null, account_id = null, saved = 0 }) {
  const n = now();
  db.exec('BEGIN');
  try {
    const id = Number(db.prepare('INSERT INTO goals (user_id, name, target, deadline, account_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, name, round2(target), deadline, account_id || null, n.stamp).lastInsertRowid);
    if (saved > 0) addGoalEntry(userId, id, { amount: saved, date: n.date, note: 'ยอดที่เก็บไว้แล้ว', move: false });
    db.exec('COMMIT');
    return getGoal(userId, id);
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** แก้เฉพาะช่องที่ส่งมา · เปลี่ยนกระเป๋าของเป้า: เงินที่เก็บไว้ก่อนหน้าไม่ย้ายตาม */
export function updateGoal(userId, id, changes) {
  const keys = GOAL_FIELDS.filter((k) => changes[k] !== undefined);
  if (keys.length) {
    const val = (k) => (k === 'archived' ? (changes[k] ? 1 : 0) : k === 'target' ? round2(changes[k]) : k === 'account_id' ? changes[k] || null : changes[k]);
    db.prepare(`UPDATE goals SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND user_id = ?`)
      .run(...keys.map(val), now().stamp, id, userId);
  }
  return getGoal(userId, id);
}

/** ลบเป้าและประวัติ · การโอนที่เกิดจากเป้านี้ไม่ลบ (เงินย้ายไปจริงแล้ว ยังอยู่ในกระเป๋านั้น) */
export function deleteGoal(userId, id) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM goal_entries WHERE goal_id = ? AND user_id = ?').run(id, userId);
    const ok = db.prepare('DELETE FROM goals WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
    db.exec('COMMIT');
    return ok;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const goalSaved = (userId, goalId) =>
  round2(db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM goal_entries WHERE goal_id = ? AND user_id = ?').get(goalId, userId).s);

/** ทำใน SAVEPOINT: ใช้ได้ทั้งตอนอยู่ใน BEGIN ของผู้เรียก (addGoal) และตอนเรียกเดี่ยวๆ */
function inSavepoint(fn) {
  db.exec('SAVEPOINT goal_sp');
  try {
    const r = fn();
    db.exec('RELEASE goal_sp');
    return r;
  } catch (e) {
    db.exec('ROLLBACK TO goal_sp');
    db.exec('RELEASE goal_sp');
    throw e;
  }
}

/**
 * บันทึกเงินเข้า (+) / ถอนออก (−) คืนรายการ หรือ null ถ้าไม่ใช่เป้าของผู้ใช้คนนี้ (ผู้เรียกตรวจยอดถอนแล้ว)
 * เป้าที่ผูกกระเป๋า: โอนระหว่างกระเป๋าของเป้ากับ account_id (กระเป๋าต้นทางตอนเก็บ / ปลายทางตอนถอน ไม่ระบุ = กระเป๋าหลัก)
 * ถ้าเป็นกระเป๋าใบเดียวกัน (เงินอยู่ในกระเป๋าของเป้าอยู่แล้ว) ไม่ต้องโอน · move = false ไม่โอนเลย
 */
export function addGoalEntry(userId, goalId, { amount, date, note = '', source = 'web', account_id = null, move = true }) {
  const g = getGoal(userId, goalId);
  if (!g) return null;
  const n = now();
  const d = date || n.date;
  return inSavepoint(() => {
    let transferId = null;
    const home = move ? goalAccount(userId, g) : null;
    if (home) {
      const other = ownAccountId(userId, account_id);
      if (other !== home.id) {
        const x = addTransfer(userId, {
          from: amount > 0 ? other : home.id, to: amount > 0 ? home.id : other, amount: Math.abs(amount),
          note: `${amount > 0 ? 'เก็บเข้าเป้า' : 'ถอนจากเป้า'} ${g.name}`.slice(0, 100), date: d,
        });
        transferId = x?.id ?? null;
      }
    }
    const id = Number(db.prepare('INSERT INTO goal_entries (goal_id, user_id, amount, date, note, source, transfer_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(goalId, userId, round2(amount), d, note, source, transferId, n.stamp).lastInsertRowid);
    return getGoalEntry(userId, id);
  });
}

// รายการ + ชื่อกระเป๋าต้นทาง/ปลายทางของการโอนที่เกิดพร้อมกัน (ไม่มีการโอน = null)
const GOAL_ENTRY_SELECT = `SELECT e.*, f.name AS from_name, f.type AS from_type, t.name AS to_name, t.type AS to_type
  FROM goal_entries e
  LEFT JOIN transfers x ON x.id = e.transfer_id AND x.user_id = e.user_id
  LEFT JOIN accounts f ON f.id = x.from_account AND f.user_id = e.user_id
  LEFT JOIN accounts t ON t.id = x.to_account AND t.user_id = e.user_id`;

export const getGoalEntry = (userId, id) => db.prepare(`${GOAL_ENTRY_SELECT} WHERE e.id = ? AND e.user_id = ?`).get(id, userId);

export const listGoalEntries = (userId, goalId, limit = 50) =>
  db.prepare(`${GOAL_ENTRY_SELECT} WHERE e.goal_id = ? AND e.user_id = ? ORDER BY e.date DESC, e.id DESC LIMIT ?`).all(goalId, userId, limit);

/** รายการเป้าที่สร้างการโอนนี้ (ใช้กันลบการโอนตรงๆ จากหน้ากระเป๋า) */
export const goalEntryByTransfer = (userId, transferId) =>
  db.prepare(`SELECT e.*, g.name AS goal_name FROM goal_entries e JOIN goals g ON g.id = e.goal_id AND g.user_id = e.user_id
    WHERE e.transfer_id = ? AND e.user_id = ?`).get(transferId, userId);

/** ลบรายการ และการโอนที่เกิดพร้อมกัน (ยอดกระเป๋ากลับเป็นเหมือนเดิม) */
export function deleteGoalEntry(userId, id) {
  const e = getGoalEntry(userId, id);
  if (!e) return false;
  return inSavepoint(() => {
    if (e.transfer_id) deleteTransfer(userId, e.transfer_id);
    return db.prepare('DELETE FROM goal_entries WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  });
}

export function rangeSummary(userId, from, to) {
  const totals = db
    .prepare(
      `SELECT type, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count FROM transactions
       WHERE user_id = ? AND date BETWEEN ? AND ? GROUP BY type`
    )
    .all(userId, from, to);
  const pick = (type) => totals.find((t) => t.type === type) ?? { total: 0, count: 0 };
  const byCategory = db
    .prepare(
      `SELECT category, SUM(amount) AS total, COUNT(*) AS count FROM transactions
       WHERE user_id = ? AND date BETWEEN ? AND ? AND type = 'expense'
       GROUP BY category ORDER BY total DESC`
    )
    .all(userId, from, to);
  const income = pick('income').total;
  const expense = pick('expense').total;
  return { from, to, income, expense, balance: income - expense, count: pick('income').count + pick('expense').count, byCategory };
}

export function categoriesUsed(userId) {
  return db
    .prepare('SELECT DISTINCT category FROM transactions WHERE user_id = ? ORDER BY category')
    .all(userId)
    .map((r) => r.category);
}

// ---------- bills ----------
// ทุกบิลมีความถี่ freq_months (1 = ทุกเดือน, 12 = ทุกปี) นับรอบจาก start_month
// "รอบ" ของบิล = เดือนที่ครบกำหนดครั้งถัดไป (นับเดือนนี้ด้วย) จ่ายแล้ว = last_paid_month ถึงรอบนั้นแล้ว
// รายจ่ายที่เกิดจากการจ่ายบิลผูกด้วย transactions.bill_id + bill_month (ลบรายการ = บิลรอบนั้นกลับเป็นยังไม่จ่าย)
// times = จ่ายกี่งวด (กี่เดือน/กี่ปี) NULL = ไม่มีกำหนด, paid_count = งวดที่จ่ายแล้ว (นับจากรายจ่ายที่ผูกกับบิล)
// ผู้ใช้เลือกได้แค่ รายเดือน (1) กับ รายปี (12) ส่วนค่าอื่นยังคำนวณได้ (ไม่มีในข้อมูลจริง)
export const BILL_FIELDS = ['name', 'amount', 'due_day', 'category', 'freq_months', 'start_month', 'variable', 'times'];
export const BILL_FREQS = [1, 12];
export const MAX_BILL_TIMES = 120;

const BILL_SELECT = `SELECT b.*, (SELECT COUNT(DISTINCT t.bill_month) FROM transactions t WHERE t.user_id = b.user_id AND t.bill_id = b.id) AS paid_count
  FROM bills b`;
export const listBills = (userId) =>
  db.prepare(`${BILL_SELECT} WHERE b.user_id = ? ORDER BY b.due_day, b.name`).all(userId);
export const getBill = (userId, id) =>
  db.prepare(`${BILL_SELECT} WHERE b.id = ? AND b.user_id = ?`).get(id, userId);

export function addBill(userId, { name, amount, due_day, category = 'บิลและที่พัก', freq_months = 1, start_month = null, variable = false, times = null }) {
  const freq = freq_months > 1 ? freq_months : 1;
  const info = db
    .prepare('INSERT INTO bills (user_id, name, amount, due_day, category, freq_months, start_month, variable, times) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, name, amount, due_day, category, freq, freq > 1 ? start_month || now().month : null, variable ? 1 : 0, times > 0 ? times : null);
  return getBill(userId, Number(info.lastInsertRowid));
}

/** แก้บิล เฉพาะช่องใน BILL_FIELDS ที่ส่งมา (ผู้เรียกตรวจค่ามาแล้ว) คืนบิลหลังแก้ */
export function updateBill(userId, id, changes) {
  const cur = getBill(userId, id);
  if (!cur) return null;
  const next = { ...cur };
  for (const k of BILL_FIELDS) if (changes[k] !== undefined) next[k] = changes[k];
  next.freq_months = next.freq_months > 1 ? next.freq_months : 1;
  next.start_month = next.freq_months > 1 ? next.start_month || now().month : null;
  next.variable = next.variable ? 1 : 0;
  next.times = next.times > 0 ? next.times : null;
  db.prepare(
    `UPDATE bills SET name = ?, amount = ?, due_day = ?, category = ?, freq_months = ?, start_month = ?, variable = ?, times = ?
     WHERE id = ? AND user_id = ?`
  ).run(next.name, next.amount, next.due_day, next.category, next.freq_months, next.start_month, next.variable, next.times, id, userId);
  return getBill(userId, id);
}

export function deleteBill(userId, id) {
  return db.prepare('DELETE FROM bills WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

export function findBillByName(userId, name) {
  const q = name.trim().toLowerCase();
  const bills = listBills(userId);
  return (
    bills.find((b) => b.name.toLowerCase() === q) ||
    bills.find((b) => b.name.toLowerCase().includes(q) || q.includes(b.name.toLowerCase())) ||
    null
  );
}

const monthIndex = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const monthOf = (i) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
const dayNumber = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86400000;

/** เดือนที่บิลครบกำหนดรอบถัดไป นับจาก month (ถ้าเดือนนี้ครบกำหนดก็คือเดือนนี้) */
export function billDueMonth(bill, month) {
  const freq = bill.freq_months > 1 ? bill.freq_months : 1;
  if (freq === 1 || !bill.start_month) return month;
  const diff = monthIndex(month) - monthIndex(bill.start_month);
  const k = diff <= 0 ? 0 : Math.ceil(diff / freq);
  return monthOf(monthIndex(bill.start_month) + k * freq);
}

/**
 * สถานะบิล ณ วันที่ n
 * due_month/due_date = รอบที่ต้องจ่าย, this_month = รอบนั้นอยู่ในเดือนนี้ (นับในยอดค้างจ่ายเดือนนี้)
 * daysLeft = จำนวนวันถึงวันครบกำหนด (ติดลบ = เลยกำหนด) paid = จ่ายรอบนี้แล้ว (จ่ายล่วงหน้าก็นับ)
 * done = จ่ายครบทุกงวดแล้ว (ไม่ต้องจ่าย/ไม่เตือนอีก) remaining = งวดที่เหลือ (null = ไม่มีกำหนด)
 */
export function billStatus(bill, n = now()) {
  const due_month = billDueMonth(bill, n.month);
  const dueDay = Math.min(bill.due_day, daysInMonth(due_month));
  const due_date = `${due_month}-${String(dueDay).padStart(2, '0')}`;
  const paid_count = bill.paid_count ?? 0;
  const times = bill.times > 0 ? bill.times : null;
  return {
    ...bill,
    times,
    paid_count,
    remaining: times ? Math.max(0, times - paid_count) : null,
    done: !!times && paid_count >= times,
    freq_months: bill.freq_months > 1 ? bill.freq_months : 1,
    variable: !!bill.variable,
    paid: !!bill.last_paid_month && bill.last_paid_month >= due_month,
    dueDay,
    due_month,
    due_date,
    this_month: due_month === n.month,
    daysLeft: dayNumber(due_date) - dayNumber(n.date),
  };
}

/** จ่ายบิล: บันทึกเป็นรายจ่าย (ผูกกับบิลและรอบ) และทำเครื่องหมายว่าจ่ายรอบนี้แล้ว */
export function payBill(userId, bill, amount, { account_id = null } = {}) {
  const n = now();
  const period = billStatus(bill, n).due_month;
  db.exec('BEGIN');
  try {
    const tx = addTx(userId, {
      type: 'expense',
      amount: amount || bill.amount,
      category: bill.category,
      note: bill.name,
      date: n.date,
      source: 'bill',
      account_id,
    });
    db.prepare('UPDATE transactions SET bill_id = ?, bill_month = ? WHERE id = ? AND user_id = ?').run(bill.id, period, tx.id, userId);
    db.prepare('UPDATE bills SET last_paid_month = ? WHERE id = ? AND user_id = ?').run(period, bill.id, userId);
    db.exec('COMMIT');
    return getTx(userId, tx.id);
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** last_paid_month = รอบล่าสุดที่ยังมีรายการจ่ายอยู่ (เรียกหลังลบ/กู้คืนรายการที่ผูกกับบิล) */
function syncBillPaid(userId, billId) {
  db.prepare(
    `UPDATE bills SET last_paid_month = (SELECT MAX(bill_month) FROM transactions WHERE user_id = ? AND bill_id = ?)
     WHERE id = ? AND user_id = ?`
  ).run(userId, billId, billId, userId);
}

/**
 * ยกเลิก "จ่ายแล้ว" ของรอบล่าสุด: ลบรายจ่ายที่สร้างตอนจ่าย แล้วบิลรอบนั้นกลับเป็นยังไม่จ่าย
 * คืน { tx: รายการที่ลบ (null = ไม่มีรายการผูกไว้ เช่น จ่ายก่อนมีระบบนี้), bill } หรือ null ถ้าบิลยังไม่ได้จ่าย
 */
export function unpayBill(userId, bill) {
  if (!billStatus(bill).paid) return null;
  const tx = db
    .prepare('SELECT * FROM transactions WHERE user_id = ? AND bill_id = ? ORDER BY bill_month DESC, id DESC LIMIT 1')
    .get(userId, bill.id);
  if (tx && tx.bill_month >= bill.last_paid_month) {
    deleteTx(userId, tx.id); // ลบแล้วคำนวณ last_paid_month ใหม่ให้เอง
    return { tx, bill: getBill(userId, bill.id) };
  }
  // จ่ายก่อนมีการผูกรายการ: ไม่มีรายการให้ลบ แค่ถอยกลับไปรอบล่าสุดที่มีรายการผูกไว้ (ไม่มีเลย = ยังไม่เคยจ่าย)
  db.prepare('UPDATE bills SET last_paid_month = ? WHERE id = ? AND user_id = ?').run(tx?.bill_month ?? null, bill.id, userId);
  return { tx: null, bill: getBill(userId, bill.id) };
}

/** ประวัติการจ่ายของบิล (รอบล่าสุดก่อน) */
export const billHistory = (userId, billId, limit = 12) =>
  db
    .prepare(
      `SELECT id, date, amount, bill_month, account_id FROM transactions
       WHERE user_id = ? AND bill_id = ? ORDER BY bill_month DESC, date DESC, id DESC LIMIT ?`
    )
    .all(userId, billId, limit);

// ---------- สลิปโอนเงิน (ทุกฟังก์ชันจำกัดเฉพาะข้อมูลของผู้ใช้คนนั้น) ----------
export function addSlip(userId, { image_hash = null, trans_ref = null, amount, slip_date = null, receiver = null, sender = null }) {
  const info = db
    .prepare(
      `INSERT INTO slips (user_id, image_hash, trans_ref, amount, slip_date, receiver, sender, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(userId, image_hash, trans_ref, amount, slip_date, receiver, sender, now().stamp);
  return getSlip(userId, Number(info.lastInsertRowid));
}

export const getSlip = (userId, id) =>
  db.prepare('SELECT * FROM slips WHERE id = ? AND user_id = ?').get(id, userId);

/**
 * หารายการที่เคยบันทึกจากสลิปเดียวกัน (เลขอ้างอิงตรงกัน หรือรูปเดียวกัน)
 * คืนรายการ (transaction) หรือ undefined; ถ้ารายการนั้นถูกลบไปแล้วถือว่ายังไม่เคยบันทึก
 */
export function findSlipTx(userId, { image_hash = null, trans_ref = null }) {
  if (!image_hash && !trans_ref) return undefined;
  return db
    .prepare(
      `SELECT t.* FROM slips s
       JOIN transactions t ON t.id = s.tx_id AND t.user_id = s.user_id
       WHERE s.user_id = ? AND s.status = 'saved'
         AND ((s.trans_ref IS NOT NULL AND s.trans_ref = ?) OR (s.image_hash IS NOT NULL AND s.image_hash = ?))
       ORDER BY s.id DESC LIMIT 1`
    )
    .get(userId, trans_ref, image_hash);
}

/** บันทึกสลิปเป็นรายการจริง คืนรายการที่สร้าง หรือ null ถ้าไม่พบสลิป/บันทึกไปแล้ว */
export function confirmSlip(userId, id, { type, category, note, date }) {
  db.exec('BEGIN');
  try {
    const slip = getSlip(userId, id);
    if (!slip || slip.status === 'saved') {
      db.exec('ROLLBACK');
      return null;
    }
    const tx = addTx(userId, { type, amount: slip.amount, category, note, date, source: 'slip' });
    db.prepare("UPDATE slips SET status = 'saved', tx_id = ? WHERE id = ? AND user_id = ?").run(tx.id, id, userId);
    db.exec('COMMIT');
    return tx;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function cancelSlip(userId, id) {
  return (
    db.prepare("UPDATE slips SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'")
      .run(id, userId).changes > 0
  );
}

/**
 * หมวดของรายการล่าสุดที่บันทึกจากสลิปซึ่งโอนให้ผู้รับคนนี้ (เฉพาะรายจ่ายที่ยังไม่ถูกลบ)
 * ใช้หมวดปัจจุบันของรายการ ถ้าผู้ใช้แก้หมวดทีหลังจะจำหมวดที่แก้แล้ว
 * เทียบชื่อแบบไม่สนช่องว่างและตัวพิมพ์เล็กใหญ่ (OCR เว้นวรรคไม่เท่ากันทุกครั้ง)
 */
export function lastSlipCategory(userId, receiver) {
  const key = String(receiver || '').toLowerCase().replace(/\s+/g, '');
  if (!key) return null;
  return (
    db
      .prepare(
        `SELECT t.category FROM slips s
         JOIN transactions t ON t.id = s.tx_id AND t.user_id = s.user_id
         WHERE s.user_id = ? AND s.status = 'saved' AND t.type = 'expense'
           AND lower(replace(s.receiver, ' ', '')) = ?
         ORDER BY s.id DESC LIMIT 1`
      )
      .get(userId, key)?.category ?? null
  );
}

// สร้างผู้ดูแลคนแรก (เรียกท้ายไฟล์: ใช้ฟังก์ชันกระเป๋าที่ประกาศไว้ด้านบน)
bootstrap();
