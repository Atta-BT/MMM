// เทสต์ระบบเข้าสู่ระบบ: session cookie, ออกจากระบบ, เปลี่ยนรหัสแล้วเครื่องอื่นหลุด, กัน CSRF, กันเดารหัส
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, login, tempDir, removeDir, ADMIN } from './helpers.js';

let srv;
let ipSeq = 0;
/** IP จำลองไม่ซ้ำกัน (ตัวนับล็อกอินผิดต่อ IP จะได้ไม่ปนกันระหว่างเทสต์) */
const freshIp = () => ({ 'X-Forwarded-For': `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` });

async function req(method, p, { cookie, body, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
  const res = await fetch(srv.base + p, {
    method, headers: h, redirect: 'manual',
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, body: data, headers: res.headers };
}

let userSeq = 0;
async function newUser() {
  userSeq += 1;
  const u = { username: `user${userSeq}`, password: `pass-word-${userSeq}` };
  const admin = (await login(srv.base, ADMIN, { headers: freshIp() })).cookie;
  const r = await req('POST', '/api/users', { cookie: admin, body: { ...u, name: u.username } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { ...u, id: r.body.id };
}
const signIn = async (u, opts = {}) => {
  const r = await login(srv.base, u, { headers: freshIp(), ...opts });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.cookie;
};
const me = (cookie) => req('GET', '/api/me', { cookie });
const openDb = () => new DatabaseSync(path.join(srv.dataDir, 'money.db'));

before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

describe('หน้าเข้าสู่ระบบ', () => {
  test('ยังไม่ล็อกอิน: หน้าหลักพาไป /login, /login แสดงฟอร์ม และห้ามซ้อนใน iframe', async () => {
    const home = await req('GET', '/');
    assert.equal(home.status, 302);
    assert.equal(home.headers.get('location'), '/login');
    const page = await req('GET', '/login');
    assert.equal(page.status, 200);
    assert.match(page.body, /id="loginForm"/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
  });

  test('ล็อกอินอยู่แล้ว: /login พาไปหน้าหลัก และเปิดหน้าหลักได้', async () => {
    const c = await signIn(await newUser());
    const r = await req('GET', '/login', { cookie: c });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/');
    const home = await req('GET', '/', { cookie: c });
    assert.equal(home.status, 200);
    assert.match(home.body, /เงินของฉัน/);
  });

  test('Basic Auth แบบเดิมใช้ไม่ได้แล้ว', async () => {
    const basic = 'Basic ' + Buffer.from(`${ADMIN.username}:${ADMIN.password}`).toString('base64');
    const r = await req('GET', '/api/me', { headers: { Authorization: basic } });
    assert.equal(r.status, 401);
  });
});

describe('ล็อกอินและ cookie', () => {
  test('รหัสผิด / ไม่มีผู้ใช้นี้ → 401 ข้อความเดียวกัน และไม่ได้ cookie', async () => {
    const u = await newUser();
    const wrong = await login(srv.base, { ...u, password: 'wrong-password' }, { headers: freshIp() });
    const nobody = await login(srv.base, { username: 'no-such-user', password: 'whatever-123' }, { headers: freshIp() });
    for (const r of [wrong, nobody]) {
      assert.equal(r.status, 401);
      assert.equal(r.setCookie, null);
    }
    assert.equal(wrong.body.error, nobody.body.error);
  });

  test('ชื่อผู้ใช้ตัวใหญ่ตัวเล็กไม่ต่างกัน', async () => {
    const u = await newUser();
    await signIn({ ...u, username: u.username.toUpperCase() });
  });

  test('จำฉันไว้: HttpOnly, SameSite=Lax, Path=/, อายุ 30 วัน', async () => {
    const r = await login(srv.base, await newUser(), { headers: freshIp() });
    const c = r.setCookie;
    assert.match(c, /^sid=[A-Za-z0-9_-]{43};/);
    for (const part of ['HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${30 * 86400}`]) assert.ok(c.includes(part), part);
    assert.ok(!c.includes('Secure')); // เทสต์เป็น http
  });

  test('ไม่ติ๊กจำฉันไว้: cookie หายเมื่อปิดเบราว์เซอร์ (ไม่มี Max-Age)', async () => {
    const r = await login(srv.base, await newUser(), { remember: false, headers: freshIp() });
    assert.equal(r.status, 200);
    assert.ok(!/Max-Age/i.test(r.setCookie));
    assert.ok(!/Expires/i.test(r.setCookie));
  });

  test('มาทาง HTTPS (ผ่าน Caddy) → cookie มี Secure', async () => {
    const r = await login(srv.base, await newUser(), { headers: { ...freshIp(), 'X-Forwarded-Proto': 'https' } });
    assert.match(r.setCookie, /; Secure/);
  });

  test('ฐานข้อมูลเก็บแค่ hash ของรหัส session', async () => {
    const u = await newUser();
    const token = (await signIn(u)).slice('sid='.length);
    const db = openDb();
    try {
      const rows = db.prepare('SELECT id_hash FROM sessions WHERE user_id = ?').all(u.id).map((r) => r.id_hash);
      assert.ok(!rows.includes(token));
      assert.ok(rows.includes(crypto.createHash('sha256').update(token).digest('hex')));
    } finally { db.close(); }
  });

  test('cookie ปลอม → 401 และสั่งลบ cookie', async () => {
    const r = await req('GET', '/api/me', { cookie: 'sid=not-a-real-session' });
    assert.equal(r.status, 401);
    assert.match(r.headers.get('set-cookie') || '', /^sid=;.*Max-Age=0/);
  });

  test('session หมดอายุ → 401 และถูกลบออกจากฐานข้อมูล', async () => {
    const u = await newUser();
    const c = await signIn(u);
    const db = openDb();
    try {
      db.prepare("UPDATE sessions SET expires_at = '2000-01-01 00:00:00' WHERE user_id = ?").run(u.id);
      assert.equal((await me(c)).status, 401);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(u.id).c, 0);
    } finally { db.close(); }
  });

  test('ใช้งานอยู่เรื่อยๆ → ต่ออายุ และส่ง cookie อายุ 30 วันใหม่', async () => {
    const u = await newUser();
    const c = await signIn(u);
    const db = openDb();
    try {
      db.prepare("UPDATE sessions SET last_seen_at = '2000-01-01 00:00:00', expires_at = '2999-01-01 00:00:00' WHERE user_id = ?").run(u.id);
      const r = await me(c);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('set-cookie') || '', new RegExp(`^${c};.*Max-Age=${30 * 86400}`));
      const s = db.prepare('SELECT last_seen_at, expires_at FROM sessions WHERE user_id = ?').get(u.id);
      assert.notEqual(s.last_seen_at, '2000-01-01 00:00:00');
      assert.ok(s.expires_at < '2999-01-01'); // คิดใหม่จากตอนนี้ + 30 วัน
      // ใช้ซ้ำทันที → ไม่ต้องเขียนฐานข้อมูล/ส่ง cookie ทุกครั้ง
      assert.equal((await me(c)).headers.get('set-cookie'), null);
    } finally { db.close(); }
  });
});

describe('ออกจากระบบ', () => {
  test('ออกจากระบบ → cookie ถูกลบ และใช้ session เดิมไม่ได้อีก', async () => {
    const c = await signIn(await newUser());
    const r = await req('POST', '/api/logout', { cookie: c, body: {} });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie'), /^sid=;.*Max-Age=0/);
    assert.equal((await me(c)).status, 401);
  });

  test('ออกจากระบบทุกเครื่อง → ทุก session ของคนนั้นหลุด แต่คนอื่นไม่หลุด', async () => {
    const u = await newUser();
    const other = await signIn(await newUser());
    const phone = await signIn(u);
    const laptop = await signIn(u);
    assert.equal((await me(phone)).body.sessions, 2);
    const r = await req('POST', '/api/logout-all', { cookie: laptop, body: {} });
    assert.equal(r.body.count, 2);
    assert.equal((await me(phone)).status, 401);
    assert.equal((await me(laptop)).status, 401);
    assert.equal((await me(other)).status, 200);
  });
});

describe('เปลี่ยนรหัสผ่าน → เครื่องอื่นหลุด', () => {
  test('เปลี่ยนรหัสเอง: เครื่องอื่นหลุด เครื่องนี้ใช้ต่อได้ รหัสใหม่ใช้ได้', async () => {
    const u = await newUser();
    const here = await signIn(u);
    const elsewhere = await signIn(u);
    const r = await req('POST', '/api/me/password', { cookie: here, body: { current: u.password, password: 'brand-new-pass' } });
    assert.equal(r.status, 200);
    assert.equal((await me(elsewhere)).status, 401);
    assert.equal((await me(here)).status, 200);
    await signIn({ ...u, password: 'brand-new-pass' });
    assert.equal((await login(srv.base, u, { headers: freshIp() })).status, 401); // รหัสเก่าใช้ไม่ได้
  });

  test('ผู้ดูแลตั้งรหัสใหม่ให้ → ทุกเครื่องของคนนั้นหลุด', async () => {
    const u = await newUser();
    const a = await signIn(u);
    const b = await signIn(u);
    const admin = await signIn(ADMIN);
    const r = await req('POST', `/api/users/${u.id}/password`, { cookie: admin, body: { password: 'reset-by-admin' } });
    assert.equal(r.status, 200);
    assert.equal((await me(a)).status, 401);
    assert.equal((await me(b)).status, 401);
    assert.equal((await me(admin)).status, 200);
  });

  test('ลบผู้ใช้ → session ของเขาใช้ไม่ได้', async () => {
    const u = await newUser();
    const c = await signIn(u);
    const admin = await signIn(ADMIN);
    assert.equal((await req('DELETE', `/api/users/${u.id}`, { cookie: admin, body: {} })).status, 200);
    assert.equal((await me(c)).status, 401);
  });
});

describe('กัน CSRF', () => {
  const tx = { type: 'expense', amount: 10, category: 'อื่นๆ', note: 'csrf', date: '2026-01-01' };

  test('Origin จากเว็บอื่น → 403 (ทั้งตอนล็อกอินและตอนเปลี่ยนข้อมูล)', async () => {
    const u = await newUser();
    const c = await signIn(u);
    const evil = { Origin: 'https://evil.example' };
    assert.equal((await req('POST', '/api/transactions', { cookie: c, body: tx, headers: evil })).status, 403);
    assert.equal((await req('POST', '/api/logout', { cookie: c, body: {}, headers: { Origin: 'null' } })).status, 403);
    const r = await login(srv.base, u, { headers: { ...freshIp(), ...evil } });
    assert.equal(r.status, 403);
    assert.equal(r.setCookie, null);
    assert.equal((await me(c)).status, 200); // ยังไม่ถูกออกจากระบบ
  });

  test('ไม่ได้ส่งเป็น JSON (แบบฟอร์ม HTML) → 403', async () => {
    const c = await signIn(await newUser());
    const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
    assert.equal((await req('POST', '/api/transactions', { cookie: c, body: 'amount=10', headers: form })).status, 403);
    assert.equal((await req('DELETE', '/api/transactions/1', { cookie: c })).status, 403); // ไม่มี Content-Type
  });

  test('Origin ของเว็บนี้เอง → ผ่าน, GET ไม่ต้องมี JSON', async () => {
    const c = await signIn(await newUser());
    const own = { Origin: srv.base };
    assert.equal((await req('POST', '/api/transactions', { cookie: c, body: tx, headers: own })).status, 201);
    assert.equal((await req('GET', '/api/transactions?all=1', { cookie: c })).status, 200);
  });
});

describe('กันเดารหัสผ่าน', () => {
  const fail = (u, headers) => login(srv.base, { ...u, password: 'wrong-guess' }, { headers });

  test('ผิด 10 ครั้งต่อชื่อผู้ใช้ (ต่าง IP) → ล็อก แม้รหัสถูก และไม่กระทบคนอื่น', async () => {
    const u = await newUser();
    const other = await newUser();
    for (let i = 0; i < 10; i++) assert.equal((await fail(u, freshIp())).status, 401);
    const locked = await login(srv.base, u, { headers: freshIp() });
    assert.equal(locked.status, 429);
    assert.match(locked.body.error, /15 นาที/);
    await signIn(other);
  });

  test('ผิด 10 ครั้งจาก IP เดียว (หลายชื่อ) → IP นั้นล็อก IP อื่นยังเข้าได้', async () => {
    const ip = freshIp();
    for (let i = 0; i < 10; i++) await fail({ username: `guess${i}` }, ip);
    const u = await newUser();
    assert.equal((await login(srv.base, u, { headers: ip })).status, 429);
    assert.equal((await login(srv.base, u, { headers: freshIp() })).status, 200);
  });

  test('ล็อกอินสำเร็จ → ล้างตัวนับของชื่อผู้ใช้นั้น', async () => {
    const u = await newUser();
    for (let i = 0; i < 9; i++) await fail(u, freshIp());
    await signIn(u);
    for (let i = 0; i < 9; i++) await fail(u, freshIp());
    await signIn(u);
  });

  test('log ไม่มีรหัสผ่าน และไม่ลงชื่อที่ไม่มีในระบบ (เผื่อพิมพ์รหัสลงช่องชื่อ)', async () => {
    await login(srv.base, { username: 'my-secret-typed-here', password: 'another-secret-pw' }, { headers: freshIp() });
    const out = srv.output();
    assert.ok(!out.includes('my-secret-typed-here'));
    assert.ok(!out.includes('another-secret-pw'));
    assert.ok(!out.includes('wrong-guess'));
    assert.match(out, /ล็อกอินไม่สำเร็จ: \(ไม่มีชื่อผู้ใช้นี้\)/);
  });
});

describe('ตัวนับล็อกอินผิดไม่หายตอนรีสตาร์ต', () => {
  test('ล็อกแล้วรีสตาร์ต → ยังล็อกอยู่', async () => {
    const dir = tempDir();
    try {
      let s = await startServer({ DATA_DIR: dir });
      const bad = { username: ADMIN.username, password: 'wrong-guess' };
      for (let i = 0; i < 10; i++) await login(s.base, bad, { headers: freshIp() });
      assert.equal((await login(s.base, ADMIN, { headers: freshIp() })).status, 429);
      await s.stop();

      s = await startServer({ DATA_DIR: dir });
      try {
        assert.equal((await login(s.base, ADMIN, { headers: freshIp() })).status, 429);
      } finally { await s.stop(); }
    } finally { removeDir(dir); }
  });
});
