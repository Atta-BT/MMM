// เทสต์ REST API และ LINE webhook ผ่าน server จริง (พอร์ตสุ่ม + ฐานข้อมูลชั่วคราว)
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, sessionCookie, webhook, textEvent, sign, waitFor, settle, ADMIN } from './helpers.js';

let srv;
const alice = { username: 'alice', password: 'alice-pass-123' };
const bob = { username: 'bob', password: 'bob-pass-1234' };
const MONTH = '2026-01';

const call = (method, p, opts) => api(srv.base, method, p, opts);

before(async () => {
  srv = await startServer();
  for (const u of [alice, bob]) {
    const r = await call('POST', '/api/users', { auth: ADMIN, body: { ...u, name: u.username } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    u.id = r.body.id;
  }
});

after(async () => {
  await srv?.stop();
});

describe('ล็อกอิน', () => {
  test('ไม่ล็อกอิน → API ได้ 401 (ไม่มีหน้าต่าง Basic Auth) หน้าเว็บพาไปหน้าเข้าสู่ระบบ', async () => {
    const res = await fetch(srv.base + '/api/me');
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('www-authenticate'), null);
    const page = await fetch(srv.base + '/', { redirect: 'manual' });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login');
  });

  test('รหัสผ่านผิด → 401', async () => {
    const r = await call('GET', '/api/me', { auth: { username: 'alice', password: 'wrong-password' } });
    assert.equal(r.status, 401);
  });

  test('รหัสผ่านถูก → ได้ข้อมูลตัวเอง ไม่มีรหัสผ่านหลุดออกมา', async () => {
    const r = await call('GET', '/api/me', { auth: alice });
    assert.equal(r.status, 200);
    assert.equal(r.body.username, 'alice');
    assert.equal(r.body.is_admin, false);
    assert.equal(r.body.password_hash, undefined);
  });

  test('/health ไม่ต้องล็อกอิน', async () => {
    const r = await call('GET', '/health');
    assert.equal(r.status, 200);
  });
});

describe('ข้อมูลแยกรายผู้ใช้: รายการรับจ่าย', () => {
  let tx;
  before(async () => {
    const r = await call('POST', '/api/transactions', {
      auth: alice,
      body: { type: 'expense', amount: 123, category: 'อาหาร', note: 'ของอลิซ', date: `${MONTH}-15` },
    });
    assert.equal(r.status, 201);
    tx = r.body;
    assert.equal(tx.user_id, alice.id);
  });

  test('เจ้าของเห็นรายการของตัวเอง', async () => {
    const r = await call('GET', `/api/transactions?month=${MONTH}`, { auth: alice });
    assert.deepEqual(r.body.map((t) => t.id), [tx.id]);
  });

  test('คนอื่นไม่เห็นในรายการ สรุป และ CSV', async () => {
    const list = await call('GET', `/api/transactions?month=${MONTH}`, { auth: bob });
    assert.deepEqual(list.body, []);

    const sum = await call('GET', `/api/summary?month=${MONTH}`, { auth: bob });
    assert.equal(sum.body.expense, 0);
    assert.deepEqual(sum.body.byCategory, []);

    for (const q of [`?month=${MONTH}`, '']) {
      const csv = await call('GET', `/api/export.csv${q}`, { auth: bob });
      assert.equal(csv.status, 200);
      assert.ok(!String(csv.body).includes('ของอลิซ'), `CSV${q} มีข้อมูลของคนอื่น`);
    }
  });

  test('ผู้ดูแลก็ไม่เห็นรายการของคนอื่น', async () => {
    const r = await call('GET', `/api/transactions?month=${MONTH}`, { auth: ADMIN });
    assert.deepEqual(r.body, []);
  });

  test('คนอื่นแก้ไม่ได้ (404) และข้อมูลไม่เปลี่ยน', async () => {
    for (const method of ['PUT', 'PATCH']) {
      const r = await call(method, `/api/transactions/${tx.id}`, { auth: bob, body: { amount: 1 } });
      assert.equal(r.status, 404, method);
    }
    const mine = await call('GET', `/api/transactions?month=${MONTH}`, { auth: alice });
    assert.equal(mine.body[0].amount, 123);
    assert.equal(mine.body[0].updated_at, null); // ยังไม่เคยแก้
  });

  test('PATCH แก้เฉพาะช่องที่ส่งมาได้ทุกช่อง และจดเวลาแก้ไขล่าสุด', async () => {
    const r = await call('PATCH', `/api/transactions/${tx.id}`, {
      auth: alice,
      body: { type: 'income', category: 'รายรับ', date: `${MONTH}-20` },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.type, 'income');
    assert.equal(r.body.category, 'รายรับ');
    assert.equal(r.body.date, `${MONTH}-20`);
    assert.equal(r.body.amount, 123); // ช่องที่ไม่ได้ส่งคงค่าเดิม
    assert.equal(r.body.note, 'ของอลิซ');
    assert.match(r.body.updated_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.ok(r.body.updated_at >= r.body.created_at);

    // ค่าผิด → 400 และไม่เปลี่ยน
    const bad = await call('PATCH', `/api/transactions/${tx.id}`, { auth: alice, body: { amount: -1 } });
    assert.equal(bad.status, 400);

    // คืนค่าเดิมให้เทสต์ข้อถัดไป
    const back = await call('PATCH', `/api/transactions/${tx.id}`, {
      auth: alice,
      body: { type: 'expense', category: 'อาหาร', date: `${MONTH}-15` },
    });
    assert.equal(back.body.amount, 123);
  });

  test('คนอื่นลบไม่ได้ (404) และรายการยังอยู่', async () => {
    const r = await call('DELETE', `/api/transactions/${tx.id}`, { auth: bob });
    assert.equal(r.status, 404);
    const mine = await call('GET', `/api/transactions?month=${MONTH}`, { auth: alice });
    assert.equal(mine.body.length, 1);
  });

  test('เจ้าของแก้และลบได้', async () => {
    const put = await call('PUT', `/api/transactions/${tx.id}`, { auth: alice, body: { amount: 99, note: 'แก้แล้ว' } });
    assert.equal(put.status, 200);
    assert.equal(put.body.amount, 99);
    assert.equal(put.body.note, 'แก้แล้ว');
    assert.equal(put.body.category, 'อาหาร'); // ช่องที่ไม่ได้ส่งต้องคงค่าเดิม

    const del = await call('DELETE', `/api/transactions/${tx.id}`, { auth: alice });
    assert.equal(del.status, 200);
    const mine = await call('GET', `/api/transactions?month=${MONTH}`, { auth: alice });
    assert.deepEqual(mine.body, []);
  });

  test('ตรวจค่าที่ส่งมาฝั่งเซิร์ฟเวอร์', async () => {
    for (const body of [
      { type: 'gift', amount: 10, category: 'อาหาร' },
      { type: 'expense', amount: -5, category: 'อาหาร' },
      { type: 'expense', amount: 'abc', category: 'อาหาร' },
      { type: 'expense', amount: 10, category: '' },
      { type: 'expense', amount: 10, category: 'อาหาร', date: '2026/01/01' },
    ]) {
      const r = await call('POST', '/api/transactions', { auth: alice, body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });
});

describe('หมวดหมู่ (/api/categories)', () => {
  test('ไม่ล็อกอิน → 401', async () => {
    assert.equal((await call('GET', '/api/categories')).status, 401);
  });

  test('คืน [{name, icon, type}] ของระบบครบ ไม่มีคำที่ใช้เดาหมวดหลุดออกมา', async () => {
    const r = await call('GET', '/api/categories', { auth: bob });
    assert.equal(r.status, 200);
    const food = r.body.find((c) => c.name === 'อาหาร');
    assert.deepEqual(food, { name: 'อาหาร', icon: '🍜', type: 'expense' });
    assert.deepEqual(r.body.find((c) => c.name === 'รายรับ'), { name: 'รายรับ', icon: '💰', type: 'income' });
    assert.ok(r.body.every((c) => Object.keys(c).sort().join() === 'icon,name,type'));
  });

  test('หมวดที่ผู้ใช้พิมพ์เองต่อท้ายด้วยไอคอน 📌 และไม่โผล่ให้ผู้ใช้อื่น', async () => {
    const tx = await call('POST', '/api/transactions', {
      auth: bob,
      body: { type: 'expense', amount: 50, category: 'สัตว์เลี้ยง', note: 'อาหารแมว', date: `${MONTH}-10` },
    });
    assert.equal(tx.status, 201);
    const mine = (await call('GET', '/api/categories', { auth: bob })).body;
    assert.deepEqual(mine.at(-1), { name: 'สัตว์เลี้ยง', icon: '📌', type: 'expense' });
    assert.equal(mine.filter((c) => c.name === 'อาหาร').length, 1); // หมวดของระบบที่เคยใช้ไม่ซ้ำ
    const others = (await call('GET', '/api/categories', { auth: alice })).body;
    assert.ok(!others.some((c) => c.name === 'สัตว์เลี้ยง'));
    await call('DELETE', `/api/transactions/${tx.body.id}`, { auth: bob });
  });
});

describe('ข้อมูลแยกรายผู้ใช้: บิล', () => {
  let bill;
  before(async () => {
    const r = await call('POST', '/api/bills', { auth: alice, body: { name: 'ค่าเน็ตอลิซ', amount: 599, due_day: 5 } });
    assert.equal(r.status, 201);
    bill = r.body;
  });

  test('คนอื่นไม่เห็นบิล', async () => {
    const r = await call('GET', '/api/bills', { auth: bob });
    assert.deepEqual(r.body, []);
  });

  test('คนอื่นจ่ายบิลไม่ได้ และไม่มีรายการเกิดขึ้น', async () => {
    const r = await call('POST', `/api/bills/${bill.id}/pay`, { auth: bob, body: {} });
    assert.equal(r.status, 404);
    const mine = await call('GET', '/api/bills', { auth: alice });
    assert.equal(mine.body[0].paid, false);
    const bobTx = await call('GET', '/api/transactions', { auth: bob });
    assert.deepEqual(bobTx.body, []);
  });

  test('คนอื่นลบบิลไม่ได้', async () => {
    const r = await call('DELETE', `/api/bills/${bill.id}`, { auth: bob });
    assert.equal(r.status, 404);
    const mine = await call('GET', '/api/bills', { auth: alice });
    assert.equal(mine.body.length, 1);
  });

  test('เจ้าของจ่ายบิลได้ → บิลขึ้นว่าจ่ายแล้ว และมีรายจ่าย', async () => {
    const pay = await call('POST', `/api/bills/${bill.id}/pay`, { auth: alice, body: {} });
    assert.equal(pay.status, 201);
    assert.equal(pay.body.amount, 599);
    assert.equal(pay.body.source, 'bill');
    const mine = await call('GET', '/api/bills', { auth: alice });
    assert.equal(mine.body[0].paid, true);
  });
});

describe('จัดการผู้ใช้ (เฉพาะผู้ดูแล)', () => {
  test('ผู้ใช้ทั่วไปเรียก /api/users ไม่ได้ (403)', async () => {
    const cases = [
      ['GET', '/api/users'],
      ['POST', '/api/users', { username: 'hacker', password: 'hacker-pass', is_admin: true }],
      ['DELETE', `/api/users/${alice.id}`],
      ['POST', `/api/users/${alice.id}/password`, { password: 'new-password-1' }],
      ['POST', `/api/users/${alice.id}/link-code`],
      ['DELETE', `/api/users/${alice.id}/line`],
    ];
    for (const [method, p, body] of cases) {
      const r = await call(method, p, { auth: bob, body });
      assert.equal(r.status, 403, `${method} ${p}`);
    }
    // ไม่มีผู้ใช้ใหม่เกิดขึ้น และอลิซยังล็อกอินด้วยรหัสเดิมได้
    const users = await call('GET', '/api/users', { auth: ADMIN });
    assert.deepEqual(users.body.map((u) => u.username).sort(), ['admin', 'alice', 'bob']);
    assert.equal((await call('GET', '/api/me', { auth: alice })).status, 200);
  });

  test('ผู้ดูแลเห็นรายชื่อผู้ใช้ แต่ไม่มีรหัสผ่าน', async () => {
    const r = await call('GET', '/api/users', { auth: ADMIN });
    assert.equal(r.status, 200);
    for (const u of r.body) assert.equal(u.password_hash, undefined);
  });

  test('ผู้ดูแลลบบัญชีตัวเองไม่ได้', async () => {
    const me = await call('GET', '/api/me', { auth: ADMIN });
    const r = await call('DELETE', `/api/users/${me.body.id}`, { auth: ADMIN });
    assert.equal(r.status, 400);
  });
});

describe('ค้นหาและกรองรายการ', () => {
  const carol = { username: 'carol', password: 'carol-pass-123' };
  const TXS = [
    { type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าวมันไก่', date: '2025-12-30' },
    { type: 'expense', amount: 45, category: 'อาหาร', note: 'กาแฟเย็น', date: '2026-01-05' },
    { type: 'expense', amount: 80, category: 'อาหาร', note: 'ข้าวผัดกุ้ง', date: '2026-01-10' },
    { type: 'expense', amount: 599, category: 'บิลและที่พัก', note: 'ค่าเน็ต', date: '2026-02-05' },
    { type: 'income', amount: 30000, category: 'รายรับ', note: 'เงินเดือน', date: '2026-02-25' },
    { type: 'expense', amount: 10, category: 'อื่นๆ', note: 'ลด 50% พิเศษ', date: '2026-03-01' },
    { type: 'expense', amount: 20, category: 'อื่นๆ', note: 'ลด 50 บาท', date: '2026-03-02' },
    { type: 'expense', amount: 30, category: 'อื่นๆ', note: 'a_b', date: '2026-03-03' },
    { type: 'expense', amount: 40, category: 'อื่นๆ', note: 'axb', date: '2026-03-04' },
  ];
  const list = async (qs) => {
    const r = await call('GET', `/api/transactions?${qs}`, { auth: carol });
    assert.equal(r.status, 200, `${qs} → ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const notes = (items) => items.map((t) => t.note);

  before(async () => {
    const u = await call('POST', '/api/users', { auth: ADMIN, body: { ...carol, name: 'carol' } });
    assert.equal(u.status, 201);
    for (const body of TXS) assert.equal((await call('POST', '/api/transactions', { auth: carol, body })).status, 201);
  });

  test('ไม่ใส่ limit → array แบบเดิม (เดือนตาม month)', async () => {
    const r = await list('month=2026-01');
    assert.ok(Array.isArray(r));
    assert.deepEqual(notes(r), ['ข้าวผัดกุ้ง', 'กาแฟเย็น']); // ใหม่สุดก่อน
  });

  test('ค้นคำในโน้ต ข้ามเดือนได้ด้วย all=1 พร้อมยอดรวม', async () => {
    const r = await list('all=1&q=ข้าว&limit=50');
    assert.deepEqual(notes(r.items), ['ข้าวผัดกุ้ง', 'ข้าวมันไก่']);
    assert.equal(r.count, 2);
    assert.equal(r.expense, 140);
    assert.equal(r.income, 0);
    assert.equal(r.has_more, false);
  });

  test('หลายคำ = ต้องเจอทุกคำ, ค้นชื่อหมวดได้ด้วย', async () => {
    assert.deepEqual(notes((await list('all=1&q=ข้าว กุ้ง&limit=50')).items), ['ข้าวผัดกุ้ง']);
    assert.equal((await list('all=1&q=บิลและ&limit=50')).count, 1);
  });

  test('% และ _ ในคำค้นเป็นตัวอักษรธรรมดา', async () => {
    assert.deepEqual(notes((await list('all=1&q=50%25&limit=50')).items), ['ลด 50% พิเศษ']);
    assert.deepEqual(notes((await list('all=1&q=a_b&limit=50')).items), ['a_b']);
  });

  test('กรองประเภท หมวด และช่วงวันที่', async () => {
    const inc = await list('all=1&type=income&limit=50');
    assert.deepEqual(notes(inc.items), ['เงินเดือน']);
    assert.equal(inc.income, 30000);
    assert.equal((await list('all=1&category=อาหาร&limit=50')).count, 3);
    const range = await list('from=2026-01-01&to=2026-02-28&limit=50');
    assert.deepEqual(notes(range.items), ['เงินเดือน', 'ค่าเน็ต', 'ข้าวผัดกุ้ง', 'กาแฟเย็น']);
    assert.equal((await list('from=2026-03-02&limit=50')).count, 3); // ใส่แค่วันเริ่ม
    assert.equal((await list('to=2025-12-31&limit=50')).count, 1);   // ใส่แค่วันสิ้นสุด
  });

  test('แบ่งหน้า: limit/offset ไม่ซ้ำไม่ขาด และยอดรวมคิดจากทั้งหมด', async () => {
    const p1 = await list('all=1&limit=4&offset=0');
    const p2 = await list('all=1&limit=4&offset=4');
    const p3 = await list('all=1&limit=4&offset=8');
    assert.equal(p1.count, TXS.length);
    assert.equal(p1.expense, p3.expense);
    assert.deepEqual([p1.has_more, p2.has_more, p3.has_more], [true, true, false]);
    const ids = [...p1.items, ...p2.items, ...p3.items].map((t) => t.id);
    assert.equal(ids.length, TXS.length);
    assert.equal(new Set(ids).size, TXS.length);
  });

  test('ไม่เห็นรายการของคนอื่นในผลค้นหา', async () => {
    const r = await call('GET', '/api/transactions?all=1&q=ข้าว&limit=50', { auth: alice });
    assert.ok(r.body.items.every((t) => t.user_id === alice.id));
    assert.ok(!notes(r.body.items).includes('ข้าวผัดกุ้ง'));
  });

  test('ค่าผิด → 400', async () => {
    for (const qs of [
      'from=2026-13-01', 'from=2026-02-30', 'to=abc', 'from=2026-03-01&to=2026-01-01',
      'type=other', 'limit=0', 'limit=201', 'limit=abc', 'offset=-1', 'offset=1.5',
      `q=${'ก'.repeat(101)}`, `category=${'ก'.repeat(51)}`, 'month=2026-1',
    ]) {
      const r = await call('GET', `/api/transactions?${encodeURI(qs)}`, { auth: carol });
      assert.equal(r.status, 400, qs);
    }
  });

  test('CSV ใช้ตัวกรองเดียวกัน เรียงเก่าไปใหม่ ชื่อไฟล์บอกช่วง', async () => {
    const res = await fetch(`${srv.base}/api/export.csv?all=1&category=${encodeURIComponent('อาหาร')}`, {
      headers: { Cookie: await sessionCookie(srv.base, carol) },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /money-all-filtered\.csv/);
    const lines = (await res.text()).replace(/^﻿/, '').trim().split('\n');
    assert.equal(lines.length, 4); // หัว + 3 รายการ
    assert.deepEqual(lines.slice(1).map((l) => l.split(',')[0]), ['2025-12-30', '2026-01-05', '2026-01-10']);

    const ranged = await fetch(`${srv.base}/api/export.csv?from=2026-03-01&to=2026-03-31`, {
      headers: { Cookie: await sessionCookie(srv.base, carol) },
    });
    assert.match(ranged.headers.get('content-disposition'), /money-2026-03-01_2026-03-31\.csv/);
  });
});

describe('โปรไฟล์และการตั้งค่าแจ้งเตือน', () => {
  test('ผู้ใช้ใหม่ได้ค่าเริ่มต้นแบบเดิม และเห็นเวลาเริ่มต้นของระบบ', async () => {
    const r = await call('GET', '/api/me', { auth: bob });
    assert.deepEqual(r.body.settings, {
      remind_enabled: true, remind_hour: null, bill_days_before: 3, monthly_summary: true, weekly_summary: false,
    });
    assert.equal(r.body.remind_default_hour, null); // เทสต์ตั้ง REMIND_HOUR=99 = ระบบปิดแจ้งเตือน
  });

  test('PATCH /api/me แก้ชื่อและค่าตั้งเฉพาะช่องที่ส่งมา', async () => {
    let r = await call('PATCH', '/api/me', { auth: bob, body: { name: '  บ๊อบ   ทดสอบ ', remind_hour: 20, weekly_summary: true } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.name, 'บ๊อบ ทดสอบ');
    assert.equal(r.body.settings.remind_hour, 20);
    assert.equal(r.body.settings.weekly_summary, true);
    assert.equal(r.body.settings.bill_days_before, 3); // ไม่ได้ส่ง → คงเดิม

    r = await call('PATCH', '/api/me', { auth: bob, body: { remind_hour: null, remind_enabled: false, bill_days_before: 0 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.name, 'บ๊อบ ทดสอบ');
    assert.deepEqual(r.body.settings, {
      remind_enabled: false, remind_hour: null, bill_days_before: 0, monthly_summary: true, weekly_summary: true,
    });
  });

  test('ค่าผิด → 400 และไม่มีอะไรเปลี่ยน', async () => {
    const before = (await call('GET', '/api/me', { auth: bob })).body;
    for (const body of [
      { name: '' }, { name: '   ' }, { name: 'ก'.repeat(51) },
      { remind_hour: 24 }, { remind_hour: -1 }, { remind_hour: 7.5 }, { remind_hour: '8' },
      { bill_days_before: 8 }, { bill_days_before: -1 }, { bill_days_before: '3' },
      { remind_enabled: 'yes' }, { weekly_summary: 1 },
      { name: 'ชื่อดี', remind_hour: 99 }, // ช่องหนึ่งผิด → ไม่แก้ช่องอื่นด้วย
    ]) {
      const r = await call('PATCH', '/api/me', { auth: bob, body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.deepEqual((await call('GET', '/api/me', { auth: bob })).body, before);
  });

  test('ผู้ดูแลเปลี่ยนชื่อผู้ใช้อื่นได้ แต่แก้ค่าแจ้งเตือนของเขาไม่ได้', async () => {
    const r = await call('PATCH', `/api/users/${bob.id}`, { auth: ADMIN, body: { name: 'bob', weekly_summary: false } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.name, 'bob');
    assert.equal(r.body.settings.weekly_summary, true); // ไม่ถูกแก้
    const bad = await call('PATCH', `/api/users/${bob.id}`, { auth: ADMIN, body: { name: '' } });
    assert.equal(bad.status, 400);
    const missing = await call('PATCH', '/api/users/99999', { auth: ADMIN, body: { name: 'x' } });
    assert.equal(missing.status, 404);
  });

  test('ผู้ใช้ทั่วไปเปลี่ยนชื่อคนอื่นไม่ได้ (403)', async () => {
    const r = await call('PATCH', `/api/users/${bob.id}`, { auth: alice, body: { name: 'โดนแก้' } });
    assert.equal(r.status, 403);
    assert.equal((await call('GET', '/api/me', { auth: bob })).body.name, 'bob');
  });
});

describe('LINE webhook', () => {
  test('ไม่มีลายเซ็น → 401', async () => {
    const r = await webhook(srv.base, [], { signature: false });
    assert.equal(r.status, 401);
  });

  test('ลายเซ็นผิด → 401', async () => {
    for (const signature of ['abc', sign('{"other":"body"}'), sign('x', 'another-secret-another-secret-00')]) {
      const r = await webhook(srv.base, [textEvent('Uattacker', 'ข้าว 60')], { signature });
      assert.equal(r.status, 401);
    }
  });

  test('ลายเซ็นถูก → 200', async () => {
    const r = await webhook(srv.base, []);
    assert.equal(r.status, 200);
  });

  test('เชื่อมด้วยรหัสผิด → ไม่เชื่อม', async () => {
    const code = (await call('GET', '/api/me', { auth: bob })).body.link_code;
    const wrong = code === 'ZZZZZZ' ? 'YYYYYY' : 'ZZZZZZ';
    await webhook(srv.base, [textEvent('Uwrong-code', `เชื่อม ${wrong}`)]);
    await settle();
    const me = await call('GET', '/api/me', { auth: bob });
    assert.equal(me.body.line_linked, false);
    assert.equal(me.body.link_code, code); // รหัสเดิมยังใช้ได้
  });

  test('คนที่ยังไม่เชื่อม พิมพ์รายการ → ไม่บันทึก', async () => {
    await webhook(srv.base, [textEvent('Ustranger', 'ข้าว 60')]);
    await settle();
    for (const u of [alice, bob, ADMIN]) {
      const r = await call('GET', '/api/transactions', { auth: u });
      assert.ok(!r.body.some((t) => t.source === 'line'), u.username);
    }
  });

  test('เชื่อมด้วยรหัสถูก → เชื่อมแล้ว และรายการจาก LINE เข้าบัญชีนั้นเท่านั้น', async () => {
    const code = (await call('GET', '/api/me', { auth: bob })).body.link_code;
    assert.match(code, /^[A-Z0-9]{6}$/);
    await webhook(srv.base, [textEvent('Ubob', `เชื่อม ${code.toLowerCase()}`)]); // พิมพ์ตัวเล็กก็ได้

    const linked = await waitFor(async () => (await call('GET', '/api/me', { auth: bob })).body.line_linked);
    assert.equal(linked, true);
    const me = await call('GET', '/api/me', { auth: bob });
    assert.equal(me.body.link_code, null);

    await webhook(srv.base, [textEvent('Ubob', 'กาแฟ 65')]);
    const got = await waitFor(async () => (await call('GET', '/api/transactions', { auth: bob })).body.length === 1);
    assert.ok(got, 'รายการจาก LINE ไม่เข้าบัญชี bob');
    const [t] = (await call('GET', '/api/transactions', { auth: bob })).body;
    assert.equal(t.amount, 65);
    assert.equal(t.source, 'line');
    assert.equal(t.user_id, bob.id);

    const aliceTx = await call('GET', '/api/transactions', { auth: alice });
    assert.ok(!aliceTx.body.some((x) => x.source === 'line'));
  });

  test('รหัสที่ใช้ไปแล้ว เอาไปเชื่อม LINE อื่นไม่ได้', async () => {
    const aliceCode = (await call('GET', '/api/me', { auth: alice })).body.link_code;
    await webhook(srv.base, [textEvent('Ualice', `เชื่อม ${aliceCode}`)]);
    await waitFor(async () => (await call('GET', '/api/me', { auth: alice })).body.line_linked);

    await webhook(srv.base, [textEvent('Uintruder', `เชื่อม ${aliceCode}`)]);
    await webhook(srv.base, [textEvent('Uintruder', 'ข้าว 999')]);
    await settle();
    const r = await call('GET', '/api/transactions', { auth: alice });
    assert.ok(!r.body.some((t) => t.amount === 999));
  });

  test('LINE ส่ง event เดิมซ้ำ → บันทึกครั้งเดียว', async () => {
    const count = async () => (await call('GET', '/api/transactions', { auth: bob })).body.length;
    const start = await count();
    const ev = textEvent('Ubob', 'ส้มตำ 45');

    await webhook(srv.base, [ev]);
    assert.ok(await waitFor(async () => (await count()) === start + 1));

    // ส่งซ้ำแบบที่ LINE ทำ (isRedelivery) และซ้ำในคำขอเดียวกัน
    await webhook(srv.base, [{ ...ev, deliveryContext: { isRedelivery: true } }]);
    await webhook(srv.base, [ev, ev]);
    await settle();
    assert.equal(await count(), start + 1);
    assert.match(srv.output(), /ข้าม event ซ้ำ .*\(redelivery\)/);
  });

  test('พิมพ์ข้อความเดิมสองครั้ง (คนละ event) → บันทึกสองรายการ', async () => {
    const count = async () => (await call('GET', '/api/transactions', { auth: bob })).body.length;
    const start = await count();
    await webhook(srv.base, [textEvent('Ubob', 'ชานม 40')]);
    await webhook(srv.base, [textEvent('Ubob', 'ชานม 40')]);
    assert.ok(await waitFor(async () => (await count()) === start + 2));
  });

  test('event ที่ไม่มี webhookEventId ยังทำงานได้', async () => {
    const count = async () => (await call('GET', '/api/transactions', { auth: bob })).body.length;
    const start = await count();
    const { webhookEventId, ...ev } = textEvent('Ubob', 'ขนม 20');
    await webhook(srv.base, [ev]);
    assert.ok(await waitFor(async () => (await count()) === start + 1));
  });

  test('event จากกลุ่ม (ไม่ใช่แชตส่วนตัว) → ไม่บันทึก', async () => {
    const before = (await call('GET', '/api/transactions', { auth: bob })).body.length;
    await webhook(srv.base, [textEvent('Ubob', 'ข้าว 50', { source: { type: 'group', groupId: 'Cgroup', userId: 'Ubob' } })]);
    await settle();
    const after = (await call('GET', '/api/transactions', { auth: bob })).body.length;
    assert.equal(after, before);
  });
});
