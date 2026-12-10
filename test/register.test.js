// สมัครใช้งานเองจากหน้าเว็บ: สมัครแล้วเข้าสู่ระบบเลย, ตรวจข้อมูล, กันบอท/สมัครรัว, ผู้ดูแลเปิด/ปิด, เชื่อม LINE ทีหลัง
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, login, api, webhook, textEvent, waitFor, ADMIN } from './helpers.js';

let srv, repo, bot;
let ipSeq = 0;
const freshIp = () => ({ 'X-Forwarded-For': `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` });

before(async () => {
  srv = await startServer();
  process.env.DATA_DIR = srv.dataDir;
  process.env.PUBLIC_URL = 'https://money.example.com/';
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
});
after(async () => {
  repo?.db.close();
  await srv?.stop();
});

async function req(method, p, { body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(srv.base + p, {
    method, headers: h, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, body: data, headers: res.headers };
}

let seq = 0;
const signup = (extra = {}, headers = freshIp()) =>
  req('POST', '/api/register', { body: { username: `new${++seq}`, password: 'secret-pass-1', ...extra }, headers });
const cookieOf = (r) => r.headers.get('set-cookie')?.split(';')[0];
const setOpen = (open) => api(srv.base, 'PUT', '/api/users/register', { auth: ADMIN, body: { open } });

describe('หน้าสมัครใช้งาน', () => {
  test('/register เปิดได้โดยไม่ต้องล็อกอิน ล็อกอินอยู่แล้วพาไปหน้าหลัก', async () => {
    const page = await req('GET', '/register');
    assert.equal(page.status, 200);
    assert.match(page.body, /id="regForm"/);
    const r = await signup();
    const again = await req('GET', '/register', { cookie: cookieOf(r) });
    assert.equal(again.status, 302);
    assert.equal(again.headers.get('location'), '/');
  });

  test('ค่าเริ่มต้นเปิดรับสมัคร', async () => {
    assert.deepEqual((await req('GET', '/api/register')).body, { open: true });
  });
});

describe('สมัครใช้งาน', () => {
  test('สมัครแล้วเข้าสู่ระบบให้เลย ยังไม่เชื่อม LINE และมีรหัสเชื่อม', async () => {
    const r = await signup({ username: 'Somchai', name: '  สมชาย  ' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.username, 'somchai'); // เป็นตัวเล็กเสมอ
    assert.equal(r.body.name, 'สมชาย');
    assert.match(r.body.link_code, /^[A-Z2-9]{6}$/);
    assert.equal(r.body.line, null); // ไม่รู้ไอดีบอท (ไม่มี token) → หน้าเว็บบอกให้พิมพ์รหัสเอง

    const me = await req('GET', '/api/me', { cookie: cookieOf(r) });
    assert.equal(me.status, 200);
    assert.equal(me.body.username, 'somchai');
    assert.equal(me.body.is_admin, false);
    assert.equal(me.body.line_linked, false);
    assert.equal(me.body.register_open, undefined); // ค่านี้ส่งให้ผู้ดูแลเท่านั้น

    // ล็อกอินใหม่ด้วยชื่อที่สมัครได้ และมีกระเป๋าเงินสดพร้อมใช้ ใช้หน้าเว็บอย่างเดียวได้เลย
    assert.equal((await login(srv.base, { username: 'somchai', password: 'secret-pass-1' }, { headers: freshIp() })).status, 200);
    const accounts = await req('GET', '/api/accounts', { cookie: cookieOf(r) });
    assert.equal(accounts.status, 200);
    const add = await req('POST', '/api/transactions', { cookie: cookieOf(r), body: { type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าว' } });
    assert.equal(add.status, 201, JSON.stringify(add.body));
  });

  test('ไม่ใส่ชื่อที่แสดง → ใช้ชื่อผู้ใช้', async () => {
    const r = await signup({ username: 'noname1' });
    assert.equal(r.body.name, 'noname1');
  });

  test('ข้อมูลไม่ถูกต้อง → 400 พร้อมเหตุผลภาษาไทย', async () => {
    const cases = [
      [{ username: 'ab' }, /ชื่อผู้ใช้/],
      [{ username: 'มีไทย' }, /ชื่อผู้ใช้/],
      [{ username: 'has space' }, /ชื่อผู้ใช้/],
      [{ password: 'short' }, /8 ตัว/],
      [{ password: 12345678 }, /8 ตัว/],
      [{ name: 'ก'.repeat(51) }, /ยาวเกิน/],
    ];
    for (const [body, err] of cases) {
      const r = await signup(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.body.error, err);
    }
  });

  test('ชื่อผู้ใช้ซ้ำ (ไม่สนตัวพิมพ์เล็ก/ใหญ่) → 400 รวมถึงชื่อของผู้ดูแล', async () => {
    assert.equal((await signup({ username: 'dupname' })).status, 201);
    for (const username of ['dupname', 'DupName', ADMIN.username.toUpperCase()]) {
      const r = await signup({ username });
      assert.equal(r.status, 400, username);
      assert.match(r.body.error, /มีแล้ว/);
    }
  });

  test('ช่องดักบอทมีค่า → ไม่สร้างผู้ใช้', async () => {
    const r = await signup({ username: 'botbot', website: 'http://spam' });
    assert.equal(r.status, 400);
    assert.equal(repo.getUserByUsername('botbot'), undefined);
  });

  test('ต้องส่งเป็น JSON และมาจากหน้าเว็บนี้ (กัน CSRF)', async () => {
    const form = await fetch(srv.base + '/api/register', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...freshIp() },
      body: 'username=csrf1&password=secret-pass-1',
    });
    assert.equal(form.status, 403);
    const other = await signup({ username: 'csrf2' }, { ...freshIp(), Origin: 'https://evil.example' });
    assert.equal(other.status, 403);
    assert.equal(repo.getUserByUsername('csrf2'), undefined);
  });

  test('สมัครจาก IP เดียวกันเกิน 5 ครั้งต่อชั่วโมง → 429', async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) assert.equal((await signup({}, ip)).status, 201);
    const r = await signup({ username: 'toomany' }, ip);
    assert.equal(r.status, 429);
    assert.equal(repo.getUserByUsername('toomany'), undefined);
    assert.equal((await signup({}, freshIp())).status, 201); // IP อื่นยังสมัครได้
  });

  test('ผู้ใช้ที่สมัครเองเห็นเฉพาะข้อมูลตัวเอง และจัดการผู้ใช้ไม่ได้', async () => {
    const r = await signup();
    const c = cookieOf(r);
    assert.deepEqual((await req('GET', '/api/transactions', { cookie: c })).body, []);
    assert.equal((await req('GET', '/api/users', { cookie: c })).status, 403);
    assert.equal((await req('PUT', '/api/users/register', { cookie: c, body: { open: false } })).status, 403);
  });
});

describe('ผู้ดูแลเปิด/ปิดรับสมัคร', () => {
  test('ปิด → สมัครไม่ได้ หน้าเข้าสู่ระบบไม่แสดงลิงก์ เปิดอีกครั้ง → สมัครได้', async () => {
    const off = await setOpen(false);
    assert.equal(off.status, 200);
    assert.deepEqual(off.body, { open: false });
    assert.deepEqual((await req('GET', '/api/register')).body, { open: false });
    assert.equal((await api(srv.base, 'GET', '/api/me', { auth: ADMIN })).body.register_open, false);
    const r = await signup({ username: 'closed1' });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /ปิดรับสมัคร/);

    // ผู้ดูแลยังเพิ่มผู้ใช้เองได้
    const add = await api(srv.base, 'POST', '/api/users', { auth: ADMIN, body: { username: 'byadmin', password: 'secret-pass-1' } });
    assert.equal(add.status, 201);

    assert.deepEqual((await setOpen(true)).body, { open: true });
    assert.equal((await signup({ username: 'open1' })).status, 201);
  });

  test('ค่า open ต้องเป็น true/false', async () => {
    const r = await api(srv.base, 'PUT', '/api/users/register', { auth: ADMIN, body: { open: 'yes' } });
    assert.equal(r.status, 400);
  });

  test('ผู้ดูแลเพิ่มผู้ใช้ชื่อซ้ำแบบตัวพิมพ์ต่างกันไม่ได้แล้ว', async () => {
    const r = await api(srv.base, 'POST', '/api/users', { auth: ADMIN, body: { username: 'BYADMIN', password: 'secret-pass-1' } });
    assert.equal(r.status, 400);
  });
});

describe('LINE กับผู้ใช้ที่สมัครเอง', () => {
  test('สมัครแล้วเชื่อม LINE ด้วยรหัสเชื่อมได้ทันที', async () => {
    const r = await signup({ username: 'liner' });
    await webhook(srv.base, [textEvent('Uliner', `เชื่อม ${r.body.link_code}`)]);
    const me = await waitFor(async () => {
      const m = await req('GET', '/api/me', { cookie: cookieOf(r) });
      return m.body.line_linked ? m : null;
    });
    assert.ok(me, 'ต้องเชื่อม LINE แล้ว');
    assert.equal(me.body.line, null); // เชื่อมแล้วไม่ต้องมีปุ่มเชื่อม
  });

  test('คนที่ยังไม่มีบัญชีทักบอท: เปิดรับสมัคร → ได้ลิงก์สมัคร, ปิด → บอกให้ใช้รหัสเชื่อม', async () => {
    repo.setRegistrationOpen(true);
    const open = bot.notRegistered();
    assert.match(open, /https:\/\/money\.example\.com\/register/); // ไม่มี // ซ้อน
    assert.match(open, /เชื่อม ABC123/);
    repo.setRegistrationOpen(false);
    const closed = bot.notRegistered();
    assert.doesNotMatch(closed, /register/);
    assert.match(closed, /เชื่อม ABC123/);
    repo.setRegistrationOpen(true);
  });

  test('ไม่รู้ไอดีบอท → ไม่มีปุ่ม (หน้าเว็บให้พิมพ์รหัสเอง)', () => {
    assert.equal(bot.lineLinks('ABC123'), null);
  });
});
