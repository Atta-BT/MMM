// หน้าจดรายการ: ตัวอย่างผลการอ่าน (POST /api/parse) และปุ่มลัดใช้บ่อย (GET /api/frequent)
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, api, ADMIN } from './helpers.js';

const fay = { username: 'fay', password: 'fay-pass-12345' };
const gus = { username: 'gus', password: 'gus-pass-12345' };

let srv;
const call = (method, p, opts) => api(srv.base, method, p, opts);
const bangkokDate = (offsetDays = 0) =>
  new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });

before(async () => {
  srv = await startServer();
  for (const u of [fay, gus]) {
    const r = await call('POST', '/api/users', { auth: ADMIN, body: { ...u, name: u.username } });
    assert.equal(r.status, 201);
  }
});
after(async () => { await srv?.stop(); });

const count = async (auth) => (await call('GET', '/api/transactions?all=1', { auth })).body.length;

describe('ตัวอย่างผลการอ่าน /api/parse', () => {
  test('อ่านได้: คืนประเภท จำนวน หมวด ไอคอน วันที่ และไม่บันทึก', async () => {
    const before = await count(fay);
    const r = await call('POST', '/api/parse', { auth: fay, body: { text: 'ข้าวมันไก่ 60' } });
    assert.equal(r.status, 200);
    const { account, ...rest } = r.body;
    assert.deepEqual(rest, {
      ok: true, type: 'expense', amount: 60, note: 'ข้าวมันไก่', category: 'อาหาร', icon: '🍜', date: bangkokDate(),
    });
    // กระเป๋าที่จะบันทึกเข้า (ไม่ระบุ @ = กระเป๋าหลัก "เงินสด")
    assert.equal(account.name, 'เงินสด');
    assert.equal(account.icon, '💵');
    assert.equal(await count(fay), before);
  });

  test('ผลตรงกับที่ /api/quick บันทึกจริง', async () => {
    for (const [text, date] of [
      ['เมื่อวาน กาแฟ 65', undefined],
      ['+เงินเดือน 30000', undefined],
      ['ของขวัญ 500 #ครอบครัว', '2026-11-03'],
      ['น้ำมัน 1,200 บาท', undefined],
    ]) {
      const p = await call('POST', '/api/parse', { auth: fay, body: { text, date } });
      const q = await call('POST', '/api/quick', { auth: fay, body: { text, date } });
      assert.equal(q.status, 201, text);
      for (const k of ['type', 'amount', 'note', 'category', 'date']) assert.equal(p.body[k], q.body[k], `${text}: ${k}`);
    }
  });

  test('เมื่อวาน → วันที่เมื่อวาน (เวลาไทย)', async () => {
    const r = await call('POST', '/api/parse', { auth: fay, body: { text: 'เมื่อวาน ข้าว 50' } });
    assert.equal(r.body.date, bangkokDate(-1));
  });

  test('อ่านไม่ออก → ok: false (ไม่ใช่ error)', async () => {
    for (const text of ['', 'สวัสดี', '60', 'ข้าว 0', null, 12345]) {
      const r = await call('POST', '/api/parse', { auth: fay, body: { text } });
      assert.equal(r.status, 200, String(text));
      assert.equal(r.body.ok, false, String(text));
    }
  });

  test('ข้อความยาวมาก ไม่ทำให้พัง', async () => {
    const r = await call('POST', '/api/parse', { auth: fay, body: { text: 'ก'.repeat(5000) + ' 60' } });
    assert.equal(r.status, 200);
  });

  test('ต้องล็อกอิน และต้องส่งเป็น JSON', async () => {
    const anon = await fetch(srv.base + '/api/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"ข้าว 60"}',
    });
    assert.equal(anon.status, 401);
    const form = await call('POST', '/api/parse', {
      auth: fay, body: { text: 'ข้าว 60' }, headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(form.status, 403);
  });
});

describe('ใช้บ่อย /api/frequent', () => {
  const add = (auth, b) => call('POST', '/api/transactions', { auth, body: { date: bangkokDate(), ...b } });

  before(async () => {
    // gus: กาแฟ 3 ครั้ง (ครั้งล่าสุด 70), ข้าว 2 ครั้ง, ขนม 1 ครั้ง, เงินเดือน 2 ครั้ง
    await add(gus, { type: 'expense', amount: 60, category: 'อาหาร', note: 'กาแฟ' });
    await add(gus, { type: 'expense', amount: 65, category: 'อาหาร', note: 'กาแฟ' });
    await add(gus, { type: 'expense', amount: 50, category: 'อาหาร', note: 'ข้าว' });
    await add(gus, { type: 'expense', amount: 70, category: 'อาหาร', note: 'กาแฟ' });
    await add(gus, { type: 'expense', amount: 55, category: 'อาหาร', note: 'ข้าว' });
    await add(gus, { type: 'expense', amount: 20, category: 'อาหาร', note: 'ขนม' });
    await add(gus, { type: 'income', amount: 30000, category: 'รายรับ', note: 'เงินเดือน' });
    await add(gus, { type: 'income', amount: 31000, category: 'รายรับ', note: 'เงินเดือน' });
    // เก่าเกิน 90 วัน ไม่นับ
    for (let i = 0; i < 5; i++) await add(gus, { type: 'expense', amount: 99, category: 'บันเทิง', note: 'หนัง', date: '2020-01-01' });
    // ไม่มีรายละเอียด ไม่นับ
    for (let i = 0; i < 3; i++) await add(gus, { type: 'expense', amount: 10, category: 'อื่นๆ', note: '' });
    // จากบิล ไม่นับ (ใส่ตรงในฐานข้อมูลทดสอบ เพราะบิลจ่ายได้เดือนละครั้ง)
    const db = new DatabaseSync(path.join(srv.dataDir, 'money.db'));
    const gusId = db.prepare('SELECT id FROM users WHERE username = ?').get('gus').id;
    for (let i = 0; i < 4; i++) {
      db.prepare(`INSERT INTO transactions (user_id, type, amount, category, note, date, created_at, source)
        VALUES (?, 'expense', 599, 'บิลและที่พัก', 'ค่าเน็ต', ?, '2026-12-01 09:00:00', 'bill')`).run(gusId, bangkokDate());
    }
    db.close();
    // fay จดกาแฟของตัวเอง ห้ามไปปนกับของ gus
    for (let i = 0; i < 6; i++) await add(fay, { type: 'expense', amount: 45, category: 'อาหาร', note: 'ชาไทย' });
  });

  test('เรียงตามจำนวนครั้ง ใช้ยอดครั้งล่าสุด ต้องจดอย่างน้อย 2 ครั้ง', async () => {
    const r = await call('GET', '/api/frequent', { auth: gus });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, [
      { type: 'expense', note: 'กาแฟ', category: 'อาหาร', count: 3, amount: 70, icon: '🍜' },
      { type: 'income', note: 'เงินเดือน', category: 'รายรับ', count: 2, amount: 31000, icon: '💰' },
      { type: 'expense', note: 'ข้าว', category: 'อาหาร', count: 2, amount: 55, icon: '🍜' },
    ]);
  });

  test('เห็นเฉพาะของตัวเอง', async () => {
    const r = await call('GET', '/api/frequent', { auth: fay });
    assert.ok(r.body.every((f) => f.note !== 'กาแฟ' && f.note !== 'เงินเดือน'));
    assert.ok(r.body.some((f) => f.note === 'ชาไทย'));
    const admin = await call('GET', '/api/frequent', { auth: ADMIN });
    assert.ok(admin.body.every((f) => !['กาแฟ', 'ชาไทย'].includes(f.note)));
  });

  test('ไม่เกิน 5 อันดับ', async () => {
    for (let n = 0; n < 7; n++) {
      for (let i = 0; i < 2; i++) await add(fay, { type: 'expense', amount: 10 + n, category: 'อื่นๆ', note: `ของ${n}` });
    }
    const r = await call('GET', '/api/frequent', { auth: fay });
    assert.equal(r.body.length, 5);
    assert.equal(r.body[0].note, 'ชาไทย');
  });

  test('ต้องล็อกอิน', async () => {
    assert.equal((await fetch(srv.base + '/api/frequent')).status, 401);
  });
});
