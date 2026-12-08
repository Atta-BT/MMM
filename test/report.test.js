// หน้ารายงาน: GET /api/report?month=
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, ADMIN } from './helpers.js';

const hal = { username: 'hal', password: 'hal-pass-12345' };
const ivy = { username: 'ivy', password: 'ivy-pass-12345' };

let srv;
const call = (method, p, opts) => api(srv.base, method, p, opts);
const bangkok = (offsetDays = 0) =>
  new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
const shift = (mo, n) => {
  const [y, m] = mo.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const add = (auth, type, amount, category, note, date) =>
  call('POST', '/api/transactions', { auth, body: { type, amount, category, note, date } });

const TODAY = bangkok();
const CUR = TODAY.slice(0, 7);
const PREV = shift(CUR, -1);
const OLD = '2025-03';

before(async () => {
  srv = await startServer();
  for (const u of [hal, ivy]) {
    assert.equal((await call('POST', '/api/users', { auth: ADMIN, body: { ...u, name: u.username } })).status, 201);
  }
  // hal เดือนก่อน
  await add(hal, 'income', 30000, 'รายรับ', 'เงินเดือน', `${PREV}-25`);
  await add(hal, 'expense', 1000, 'อาหาร', 'ข้าว', `${PREV}-05`);
  await add(hal, 'expense', 500, 'เดินทาง', 'น้ำมัน', `${PREV}-06`);
  await add(hal, 'expense', 300, 'บันเทิง', 'หนัง', `${PREV}-07`);
  // hal เดือนนี้ (วันที่ 1 เสมอ จะได้ไม่เป็นวันในอนาคต)
  await add(hal, 'expense', 1200, 'อาหาร', 'ข้าว', `${CUR}-01`);
  await add(hal, 'expense', 500, 'เดินทาง', 'น้ำมัน', `${CUR}-01`);
  await add(hal, 'expense', 200, 'สุขภาพ', 'ยา', `${CUR}-01`);
  for (let i = 1; i <= 11; i++) await add(hal, 'expense', i * 10, 'อื่นๆ', `ของ${i}`, `${CUR}-01`);
  // เก่ามาก
  await add(hal, 'expense', 999, 'อาหาร', 'เก่า', `${OLD}-10`);
  // ivy คนละคน
  await add(ivy, 'expense', 77777, 'อาหาร', 'ของ ivy', `${CUR}-01`);
});
after(async () => { await srv?.stop(); });

describe('GET /api/report', () => {
  test('12 เดือน จบที่เดือนปัจจุบัน เติม 0 ให้เดือนที่ไม่มีรายการ', async () => {
    const r = await call('GET', `/api/report?month=${CUR}`, { auth: hal });
    assert.equal(r.status, 200);
    const m = r.body.monthly;
    assert.equal(m.length, 12);
    assert.equal(m[11].month, CUR);
    assert.equal(m[0].month, shift(CUR, -11));
    assert.deepEqual(m[10], { month: PREV, income: 30000, expense: 1800 });
    assert.equal(m[11].expense, 1200 + 500 + 200 + 660);
    assert.ok(m.slice(0, 10).every((x) => x.income === 0 && x.expense === 0));
  });

  test('ดูเดือนก่อน กราฟยังจบที่เดือนปัจจุบัน; ดูเดือนที่เก่ากว่า 12 เดือน กราฟจบที่เดือนนั้น', async () => {
    const prev = await call('GET', `/api/report?month=${PREV}`, { auth: hal });
    assert.equal(prev.body.monthly[11].month, CUR);
    const old = await call('GET', `/api/report?month=${OLD}`, { auth: hal });
    assert.equal(old.body.monthly[11].month, OLD);
    assert.equal(old.body.monthly[11].expense, 999);
  });

  test('หมวดเทียบเดือนก่อน: เรียงตามยอดเดือนนี้ หมวดที่หายไปต่อท้ายด้วยยอด 0', async () => {
    const r = await call('GET', `/api/report?month=${CUR}`, { auth: hal });
    const c = Object.fromEntries(r.body.categories.map((x) => [x.category, x]));
    assert.deepEqual(c['อาหาร'], { category: 'อาหาร', total: 1200, prev: 1000 });
    assert.deepEqual(c['เดินทาง'], { category: 'เดินทาง', total: 500, prev: 500 });
    assert.deepEqual(c['สุขภาพ'], { category: 'สุขภาพ', total: 200, prev: 0 });
    assert.deepEqual(c['บันเทิง'], { category: 'บันเทิง', total: 0, prev: 300 });
    assert.equal(r.body.categories[0].category, 'อาหาร');
    assert.equal(r.body.categories.at(-1).category, 'บันเทิง');
  });

  test('10 รายจ่ายสูงสุดของเดือน เรียงจากมากไปน้อย', async () => {
    const r = await call('GET', `/api/report?month=${CUR}`, { auth: hal });
    assert.equal(r.body.top.length, 10);
    assert.deepEqual(r.body.top.slice(0, 4).map((t) => t.amount), [1200, 500, 200, 110]);
    assert.ok(r.body.top.every((t) => t.type === 'expense' && t.date.startsWith(CUR)));
  });

  test('เฉลี่ยต่อวันและคาดการณ์ (เดือนปัจจุบัน)', async () => {
    const r = await call('GET', `/api/report?month=${CUR}`, { auth: hal });
    const p = r.body.pace;
    const day = Number(TODAY.slice(8));
    const days = new Date(Date.UTC(+CUR.slice(0, 4), +CUR.slice(5), 0)).getUTCDate();
    assert.equal(p.daysPassed, day);
    assert.equal(p.days, days);
    assert.equal(p.expense, 2560);
    assert.equal(p.fixed, 0);
    assert.equal(p.unpaidBills, 0);
    assert.equal(p.avgPerDay, Math.round((2560 / day) * 100) / 100);
    assert.equal(p.forecast, Math.round((2560 + (2560 / day) * (days - day)) * 100) / 100);
    assert.equal(p.prevExpense, 1800);
  });

  test('คาดการณ์ไม่เฉลี่ยค่าเช่า/บิลเป็นรายวัน แต่บวกบิลที่ยังไม่จ่ายเข้าไป', async () => {
    const jon = { username: 'jon', password: 'jon-pass-12345' };
    assert.equal((await call('POST', '/api/users', { auth: ADMIN, body: { ...jon, name: 'jon' } })).status, 201);
    await add(jon, 'expense', 6000, 'บิลและที่พัก', 'ค่าเช่า', `${CUR}-01`);
    await add(jon, 'expense', 300, 'อาหาร', 'ข้าว', `${CUR}-01`);
    const net = await call('POST', '/api/bills', { auth: jon, body: { name: 'ค่าเน็ต', amount: 599, due_day: 28 } });
    const fire = await call('POST', '/api/bills', { auth: jon, body: { name: 'ค่าไฟ', amount: 900, due_day: 28 } });
    assert.equal(net.status, 201);
    assert.equal((await call('POST', `/api/bills/${fire.body.id}/pay`, { auth: jon, body: { amount: 1000 } })).status, 201);

    const p = (await call('GET', `/api/report?month=${CUR}`, { auth: jon })).body.pace;
    const day = Number(TODAY.slice(8));
    assert.equal(p.expense, 7300);
    assert.equal(p.fixed, 7000); // ค่าเช่า (หมวดบิลและที่พัก) + ค่าไฟ (จ่ายบิล)
    assert.equal(p.unpaidBills, 599);
    assert.equal(p.avgPerDay, Math.round((300 / day) * 100) / 100);
    assert.equal(p.forecast, Math.round((7300 + (300 / day) * (p.days - day) + 599) * 100) / 100);
    // ผู้ใช้อื่นไม่เห็นบิลของ jon ในคาดการณ์
    assert.equal((await call('GET', `/api/report?month=${CUR}`, { auth: hal })).body.pace.unpaidBills, 0);
  });

  test('เดือนที่ผ่านมาแล้ว: ไม่มีคาดการณ์ เฉลี่ยทั้งเดือน; เดือนในอนาคต: ยังไม่ผ่านวันไหน', async () => {
    const prev = (await call('GET', `/api/report?month=${PREV}`, { auth: hal })).body.pace;
    assert.equal(prev.forecast, null);
    assert.equal(prev.daysPassed, prev.days);
    assert.equal(prev.avgPerDay, Math.round((1800 / prev.days) * 100) / 100);
    const next = (await call('GET', `/api/report?month=${shift(CUR, 1)}`, { auth: hal })).body.pace;
    assert.equal(next.daysPassed, 0);
    assert.equal(next.avgPerDay, null);
    assert.equal(next.forecast, null);
  });

  test('เห็นเฉพาะข้อมูลของตัวเอง', async () => {
    const r = await call('GET', `/api/report?month=${CUR}`, { auth: hal });
    assert.doesNotMatch(JSON.stringify(r.body), /77777|ของ ivy/);
    const admin = await call('GET', `/api/report?month=${CUR}`, { auth: ADMIN });
    assert.doesNotMatch(JSON.stringify(admin.body), /77777|ของ ivy|1200/);
    assert.ok(admin.body.monthly.every((x) => x.expense === 0));
  });

  test('เดือนผิดรูปแบบ → 400, ไม่ล็อกอิน → 401', async () => {
    for (const m of ['2026-13', '2026-00', '2026-1', 'abc']) {
      assert.equal((await call('GET', `/api/report?month=${m}`, { auth: hal })).status, 400, m);
    }
    assert.equal((await fetch(`${srv.base}/api/report`)).status, 401);
  });
});
