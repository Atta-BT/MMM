// ตัวช่วยสำหรับเทสต์: เปิด server ตัวทดสอบบนพอร์ตว่าง + ฐานข้อมูลชั่วคราว
// ไม่แตะ data\money.db ของจริง ไม่ส่งข้อความ LINE จริง (ไม่ใส่ access token) และปิดแจ้งเตือน
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LINE_SECRET = 'test-secret-0123456789abcdef0123'; // ยาว 32 ตัวเหมือนของจริง
export const ADMIN = { username: 'admin', password: 'admin-test-pass' };

export function tempDir(prefix = 'money-bot-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

/** env ที่ปลอดภัยสำหรับเทสต์: ตัดค่าของระบบจริงทิ้ง แล้วใส่ค่าทดสอบ */
export function testEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(LINE_\w+|WEB_\w+|PUBLIC_URL|DOMAIN|PORT|HOST|DATA_DIR|BACKUP_DIR|REMIND_HOUR|LOG_FILE|APP_TZ)$/i.test(k)) delete env[k];
  }
  return {
    ...env,
    WEB_USER: ADMIN.username,
    WEB_PASSWORD: ADMIN.password,
    LINE_CHANNEL_SECRET: LINE_SECRET,
    REMIND_HOUR: '99', // ไม่ส่งแจ้งเตือน
    ...extra,
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/**
 * เปิด server ทดสอบ คืน { base, dataDir, output(), stop() }
 * stop() ปิด server และลบโฟลเดอร์ข้อมูลชั่วคราว
 */
export async function startServer(extraEnv = {}) {
  const port = await freePort();
  const dataDir = extraEnv.DATA_DIR || tempDir();
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: ROOT,
    // ไฟล์สำรองก่อน migration ไปอยู่ในโฟลเดอร์ทดสอบ ไม่ปนกับ backups ของจริง
    env: testEnv({ PORT: String(port), DATA_DIR: dataDir, BACKUP_DIR: path.join(dataDir, 'backups'), ...extraEnv }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let out = '';
  child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
  child.stderr.setEncoding('utf8').on('data', (d) => (out += d));
  const exited = new Promise((resolve) => child.on('exit', resolve));

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server ไม่ขึ้นภายใน 10 วินาที:\n${out}`)), 10_000);
    const check = () => {
      if (out.includes('พร้อมแล้ว')) { clearTimeout(timer); resolve(); }
    };
    child.stdout.on('data', check);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server ปิดตัว (code ${code}):\n${out}`)); });
    check();
  });

  return {
    base: `http://127.0.0.1:${port}`,
    dataDir,
    output: () => out,
    async stop() {
      if (child.exitCode === null) child.kill();
      await exited;
      if (!extraEnv.DATA_DIR) removeDir(dataDir);
    },
  };
}

/**
 * เข้าสู่ระบบ คืน { status, body, setCookie, cookie } (cookie = "sid=..." สำหรับใส่ header Cookie)
 * headers ใช้จำลอง IP (X-Forwarded-For) หรือ HTTPS (X-Forwarded-Proto) ได้
 */
export async function login(base, auth, { remember = true, headers = {} } = {}) {
  const res = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ username: auth.username, password: auth.password, remember }),
  });
  const setCookie = res.headers.get('set-cookie');
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, setCookie, cookie: res.ok && setCookie ? setCookie.split(';')[0] : null };
}

// cookie ของแต่ละผู้ใช้ต่อ server (ล็อกอินครั้งเดียวแล้วใช้ซ้ำ)
const cookies = new Map();
const cookieKey = (base, auth) => `${base}|${auth.username}|${auth.password}`;

export async function sessionCookie(base, auth) {
  const key = cookieKey(base, auth);
  if (!cookies.has(key)) {
    const r = await login(base, auth);
    if (!r.cookie) return null; // รหัสผิด → ส่งคำขอแบบไม่ล็อกอิน
    cookies.set(key, r.cookie);
  }
  return cookies.get(key);
}

/** ส่งคำขอพร้อมล็อกอิน (auth = { username, password }) คืน { status, body } (body เป็น JSON ถ้าอ่านได้) */
export async function api(base, method, p, { auth, body, headers = {} } = {}) {
  const send = async () => {
    const h = { ...headers };
    if (auth) {
      const c = await sessionCookie(base, auth);
      if (c) h.Cookie = c;
    }
    // หน้าเว็บส่ง JSON เสมอ (server ใช้กัน CSRF)
    if ((body !== undefined || !['GET', 'HEAD'].includes(method)) && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch {}
    return { status: res.status, body: data };
  };
  let r = await send();
  // session ถูกลบ (เช่น เปลี่ยนรหัส) → ล็อกอินใหม่แล้วลองอีกครั้ง
  if (r.status === 401 && auth && cookies.has(cookieKey(base, auth))) {
    cookies.delete(cookieKey(base, auth));
    r = await send();
  }
  return r;
}

export function sign(raw, secret = LINE_SECRET) {
  return crypto.createHmac('sha256', secret).update(raw).digest('base64');
}

let eventSeq = 0;
/** event ข้อความแบบที่ LINE ส่งมา */
export function textEvent(lineUserId, text, extra = {}) {
  eventSeq++;
  return {
    type: 'message',
    mode: 'active',
    timestamp: Date.now(),
    webhookEventId: `01TEST${String(eventSeq).padStart(20, '0')}`,
    deliveryContext: { isRedelivery: false },
    replyToken: `reply-token-${eventSeq}`,
    source: { type: 'user', userId: lineUserId },
    message: { id: String(1000 + eventSeq), type: 'text', text },
    ...extra,
  };
}

/** ส่ง webhook พร้อมลายเซ็น (signature: false = ไม่ใส่, string = ใช้ค่านั้น) */
export async function webhook(base, events, { signature } = {}) {
  const raw = JSON.stringify({ destination: 'Utest', events });
  const headers = { 'Content-Type': 'application/json' };
  if (signature !== false) headers['X-Line-Signature'] = signature ?? sign(raw);
  const res = await fetch(base + '/webhook', { method: 'POST', headers, body: raw });
  return { status: res.status, body: await res.text() };
}

/** รอจนเงื่อนไขเป็นจริง (webhook ประมวลผลหลังตอบ LINE แล้ว) */
export async function waitFor(fn, { timeout = 3000, interval = 25 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, interval));
  }
}

/** รอให้ webhook ที่ส่งไปประมวลผลเสร็จ (server ตอบ 200 ก่อนแล้วค่อยทำงาน) */
export const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
