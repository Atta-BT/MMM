// รายการประจำอัตโนมัติ (PLAN 4.3): วันครบกำหนด, จดย้อนหลังไม่ซ้ำ, ครบงวด, หยุด/ใช้ต่อ, API, คาดการณ์ และคำสั่ง LINE
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api } from './helpers.js';
// ห้าม import ไฟล์ใน src ที่แตะ db.js แบบ static: จะเปิดฐานข้อมูลจริงก่อนตั้ง DATA_DIR (นำเข้าใน before แทน)
let dueDate, dayLabel, nextDue, isEnded;

let srv, repo, bot, time, rec;
before(async () => {
  srv = await startServer(); // ตั้ง DATA_DIR ชั่วคราวให้แล้ว
  process.env.DATA_DIR = srv.dataDir;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
  time = await import('../src/time.js');
  rec = await import('../src/recurring.js');
  ({ dueDate, dayLabel, nextDue, isEnded } = rec);
});
after(async () => {
  repo?.db.close();
  await srv?.stop();
});

let seq = 0;
const PASS = 'pass-12345';
const newUser = () => repo.createUser({ name: 'R', username: `rec${++seq}`, password: PASS });
const call = (u, method, p, body) => api(srv.base, method, p, { auth: { username: u.username, password: PASS }, body });
const textOf = (r) => (typeof r === 'string' ? r : r.text);
/** "วันนี้" ปลอม สำหรับทดสอบการจดตามวัน */
const N = (date) => ({ date, month: date.slice(0, 7), day: Number(date.slice(8)), stamp: `${date} 09:00:00` });
const item = (u, extra = {}) =>
  repo.addRecurring(u.id, { type: 'expense', amount: 8500, category: 'บิล/ค่าใช้จ่ายประจำ', note: 'ค่าผ่อนรถ', day: 1, start_date: '2026-09-01', ...extra });
const generated = (u) => repo.db.prepare("SELECT * FROM transactions WHERE user_id = ? AND source = 'recurring' ORDER BY date").all(u.id);
const view = (u, id) => repo.listRecurring(u.id).find((r) => r.id === id);

describe('วันครบกำหนด (recurring.js)', () => {
  test('วันที่ 31 / วันที่เกินจำนวนวันของเดือน = วันสุดท้ายของเดือน', () => {
    assert.equal(dueDate('2026-12', 5), '2026-12-05');
    assert.equal(dueDate('2026-02', 31), '2026-02-28');
    assert.equal(dueDate('2028-02', 30), '2028-02-29');
    assert.equal(dueDate('2026-04', 31), '2026-04-30');
    assert.equal(dayLabel(25), 'ทุกวันที่ 25');
    assert.equal(dayLabel(31), 'ทุกสิ้นเดือน');
  });

  test('ครั้งถัดไป: เดือนนี้ถ้ายังไม่ถึงวัน, เดือนหน้าถ้าเลยแล้ว, หลังเดือนที่จดล่าสุด', () => {
    const r = { active: 1, times: null, runs: 0, last_month: null, start_date: '2026-12-09', day: 25 };
    assert.equal(nextDue(r, N('2026-12-09')), '2026-12-25');
    assert.equal(nextDue({ ...r, day: 5 }, N('2026-12-09')), '2027-01-05');
    assert.equal(nextDue({ ...r, day: 9 }, N('2026-12-09')), '2026-12-09');
    assert.equal(nextDue({ ...r, runs: 1, last_month: '2026-12' }, N('2026-12-26')), '2027-01-25');
    assert.equal(nextDue({ ...r, start_date: '2026-09-01' }, N('2026-12-09')), '2026-09-25', 'ค้างจดย้อนหลัง');
    assert.equal(nextDue({ ...r, active: 0 }, N('2026-12-09')), null);
    assert.equal(nextDue({ ...r, times: 3, runs: 3 }, N('2026-12-09')), null);
    assert.ok(isEnded({ times: 3, runs: 3 }) && !isEnded({ times: null, runs: 9 }));
  });

  test('ย้อนหลังไม่เกิน 24 เดือน', () => {
    const r = { active: 1, times: null, runs: 0, last_month: null, start_date: '2020-01-01', day: 1 };
    assert.equal(nextDue(r, N('2026-12-09')), '2024-12-01');
  });
});

describe('จดให้อัตโนมัติ', () => {
  test('ระบบปิดไปหลายเดือน → จดย้อนหลังให้ครบ และรันซ้ำไม่สร้างซ้ำ', () => {
    const u = newUser();
    const r = item(u, { day: 25 });
    const made = rec.runRecurringFor(u.id, N('2026-12-09'));
    assert.deepEqual(made.map((t) => t.date), ['2026-09-25', '2026-10-25', '2026-11-25']);
    assert.ok(made.every((t) => t.source === 'recurring' && t.amount === 8500 && t.note === 'ค่าผ่อนรถ'));
    assert.deepEqual(rec.runRecurringFor(u.id, N('2026-12-09')), []);
    assert.equal(generated(u).length, 3);
    assert.equal(view(u, r.id).runs, 3);
    assert.equal(view(u, r.id).last_month, '2026-11');
  });

  test('ลบรายการที่ระบบจดให้ → ไม่สร้างคืน, ถึงวันของเดือนใหม่ค่อยจดต่อ', () => {
    const u = newUser();
    item(u, { day: 25 });
    const [, oct] = rec.runRecurringFor(u.id, N('2026-12-09'));
    repo.deleteTx(u.id, oct.id);
    assert.deepEqual(rec.runRecurringFor(u.id, N('2026-12-24')), []);
    assert.deepEqual(rec.runRecurringFor(u.id, N('2026-12-25')).map((t) => t.date), ['2026-12-25']);
    assert.deepEqual(generated(u).map((t) => t.date), ['2026-09-25', '2026-11-25', '2026-12-25']);
  });

  test('สิ้นเดือน: ก.พ. ใช้วันที่ 28', () => {
    const u = newUser();
    item(u, { day: 31, start_date: '2026-01-01' });
    assert.deepEqual(rec.runRecurringFor(u.id, N('2026-03-31')).map((t) => t.date), ['2026-01-31', '2026-02-28', '2026-03-31']);
  });

  test('ไม่จดก่อนวันเริ่ม', () => {
    const u = newUser();
    item(u, { day: 1, start_date: '2026-11-15' });
    assert.deepEqual(rec.runRecurringFor(u.id, N('2026-12-09')).map((t) => t.date), ['2026-12-01']);
  });

  test('ครบจำนวนงวด → หยุดเอง', () => {
    const u = newUser();
    const r = item(u, { times: 2 });
    assert.equal(rec.runRecurringFor(u.id, N('2026-12-09')).length, 2);
    const v = view(u, r.id);
    assert.equal(v.active, 0);
    assert.ok(isEnded(v));
    assert.equal(nextDue(v, N('2026-12-09')), null);
    assert.deepEqual(rec.runRecurringFor(u.id, N('2027-06-09')), []);
  });

  test('หยุดไว้ → ไม่จด', () => {
    const u = newUser();
    const r = item(u);
    repo.updateRecurring(u.id, r.id, { active: false });
    assert.deepEqual(rec.runRecurringFor(u.id, N('2026-12-09')), []);
  });

  test('ใช้กระเป๋าที่เลือก (ปิดใช้แล้ว → กระเป๋าหลัก) และรายรับ', () => {
    const u = newUser();
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' });
    item(u, { type: 'income', category: 'รายรับ', note: 'เงินเดือน', amount: 30000, day: 25, start_date: '2026-11-01', account_id: bank.id });
    const [nov] = rec.runRecurringFor(u.id, N('2026-11-30'));
    assert.equal(nov.account_id, bank.id);
    assert.equal(nov.type, 'income');
    repo.updateAccount(u.id, bank.id, { archived: true });
    const [dec] = rec.runRecurringFor(u.id, N('2026-12-25'));
    assert.equal(dec.account_id, repo.defaultAccountId(u.id));
  });

  test('ข้อมูลแยกรายผู้ใช้: รันของคนหนึ่งไม่แตะของอีกคน', () => {
    const a = newUser();
    const b = newUser();
    item(a);
    assert.deepEqual(rec.runRecurringFor(b.id, N('2026-12-09')), []);
    assert.equal(generated(b).length, 0);
    assert.equal(repo.listRecurring(b.id).length, 0);
    assert.equal(repo.getRecurring(b.id, repo.listRecurring(a.id)[0].id), undefined);
  });

  test('ใช้บ่อยไม่นับรายการประจำ แต่รายงานนับเป็นรายจ่ายประจำ', () => {
    const u = newUser();
    item(u, { start_date: time.addDays(time.now().date, -70), day: 1 });
    rec.runRecurringFor(u.id);
    assert.ok(generated(u).length >= 2);
    assert.ok(!repo.frequentTx(u.id).some((f) => f.note === 'ค่าผ่อนรถ'));
    const month = generated(u).at(-1).date.slice(0, 7);
    assert.equal(repo.fixedExpense(u.id, month, '__ไม่มี__'), 8500);
  });

  test('ยอดที่ยังไม่ถึงวันของเดือนนี้ (ใช้คาดการณ์) นับเฉพาะรายจ่าย', () => {
    const u = newUser();
    item(u, { amount: 1000, day: 20, start_date: '2026-12-01' });
    item(u, { type: 'income', category: 'รายรับ', amount: 30000, day: 25, start_date: '2026-12-01' });
    item(u, { amount: 500, day: 5, start_date: '2026-12-01' }); // ผ่านมาแล้ว (ยังไม่ได้จด) → ไม่นับซ้ำในคาดการณ์? นับ เพราะยังไม่อยู่ในยอดจ่าย
    assert.equal(rec.pendingRecurringExpense(u.id, N('2026-12-09')), 1500);
    rec.runRecurringFor(u.id, N('2026-12-09'));
    assert.equal(rec.pendingRecurringExpense(u.id, N('2026-12-09')), 1000);
    rec.runRecurringFor(u.id, N('2026-12-20'));
    assert.equal(rec.pendingRecurringExpense(u.id, N('2026-12-20')), 0);
  });
});

describe('API /api/recurring', () => {
  const today = () => time.now().date;

  test('สร้าง → ถึงวันแล้วจดให้ทันที, คืนวันถัดไป', async () => {
    const u = newUser();
    const day = Number(today().slice(8));
    const r = await call(u, 'POST', '/api/recurring', { type: 'income', amount: 30000, category: 'รายรับ', note: 'เงินเดือน', day, start_date: today() });
    assert.equal(r.status, 201);
    assert.equal(r.body.created.length, 1);
    assert.equal(r.body.created[0].date, today());
    assert.equal(r.body.active, true);
    assert.equal(r.body.runs, 1);
    assert.equal(r.body.next_date.slice(0, 7), time.addMonths(today().slice(0, 7), 1));
    const list = await call(u, 'GET', '/api/recurring');
    assert.equal(list.body.length, 1);
    assert.ok(list.body[0].icon);
  });

  test('ตรวจข้อมูล', async () => {
    const u = newUser();
    const other = newUser();
    const otherAcc = repo.defaultAccountId(other.id);
    const base = { type: 'expense', amount: 100, category: 'อาหาร', day: 1 };
    const bad = [
      { ...base, type: 'x' }, { ...base, amount: 0 }, { ...base, amount: 'abc' }, { ...base, category: '' },
      { ...base, day: 0 }, { ...base, day: 32 }, { ...base, day: 1.5 }, { ...base, times: 0 }, { ...base, times: 601 },
      { ...base, start_date: '2026-02-30' }, { ...base, start_date: time.addDays(today(), 400) },
      { ...base, active: 'yes' }, { ...base, account_id: otherAcc }, { type: 'expense', amount: 100, category: 'อาหาร' },
    ];
    for (const body of bad) assert.equal((await call(u, 'POST', '/api/recurring', body)).status, 400, JSON.stringify(body));
    assert.equal(repo.listRecurring(u.id).length, 0);
  });

  test('คนอื่นแก้/ลบ/เห็นไม่ได้', async () => {
    const a = newUser();
    const b = newUser();
    const r = item(a, { start_date: today(), day: 31 });
    assert.equal((await call(b, 'PATCH', `/api/recurring/${r.id}`, { amount: 1 })).status, 404);
    assert.equal((await call(b, 'DELETE', `/api/recurring/${r.id}`)).status, 404);
    assert.deepEqual((await call(b, 'GET', '/api/recurring')).body, []);
    assert.equal(getAmount(a, r.id), 8500);
  });

  const getAmount = (u, id) => repo.getRecurring(u.id, id).amount;

  test('หยุด → ใช้ต่อ: ไม่จดย้อนหลังช่วงที่หยุด', async () => {
    const u = newUser();
    const r = item(u, { day: 1, start_date: time.addDays(today(), -100) });
    repo.updateRecurring(u.id, r.id, { active: false });
    const res = await call(u, 'PATCH', `/api/recurring/${r.id}`, { active: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.start_date, today());
    assert.ok(res.body.created.every((t) => t.date >= today()));
    assert.ok(generated(u).every((t) => t.date >= today()));
  });

  test('ครบงวดแล้วใช้ต่อไม่ได้จนกว่าจะเพิ่มงวด', async () => {
    const u = newUser();
    const r = item(u, { times: 1, day: 1, start_date: time.addDays(today(), -40) });
    rec.runRecurringFor(u.id);
    assert.equal(view(u, r.id).active, 0);
    assert.equal((await call(u, 'PATCH', `/api/recurring/${r.id}`, { active: true })).status, 400);
    const more = await call(u, 'PATCH', `/api/recurring/${r.id}`, { times: 3 });
    assert.equal(more.status, 200);
    assert.equal(more.body.active, true);
    assert.equal(more.body.ended, false);
  });

  test('ลบรายการประจำ → รายการที่จดไปแล้วยังอยู่', async () => {
    const u = newUser();
    const r = item(u);
    rec.runRecurringFor(u.id);
    const before = generated(u).length;
    assert.ok(before > 0);
    assert.equal((await call(u, 'DELETE', `/api/recurring/${r.id}`)).status, 200);
    assert.equal(repo.listRecurring(u.id).length, 0);
    assert.equal(generated(u).length, before);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM recurring_runs WHERE recurring_id = ?').get(r.id).c, 0);
  });

  test('รายงานเดือนนี้: คาดการณ์รวมรายจ่ายประจำที่ยังไม่ถึงวัน', async () => {
    const u = newUser();
    const n = time.now();
    item(u, { amount: 1234, day: 31, start_date: n.date });
    const pending = rec.pendingRecurringExpense(u.id);
    const r = await call(u, 'GET', `/api/report?month=${n.month}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.pace.recurringDue, pending);
    const last = time.daysInMonth(n.month) === n.day;
    assert.equal(pending, last ? 0 : 1234);
  });
});

describe('คำสั่ง LINE', () => {
  test('เพิ่มประจำ: รายรับ วันที่ และจำนวนงวด', () => {
    const u = newUser();
    const t = textOf(bot.handleText(u, 'เพิ่มประจำ +เงินเดือน 30000 วันที่ 25'));
    assert.match(t, /เพิ่มรายการประจำแล้ว[\s\S]*เงินเดือน \+30,000[\s\S]*ทุกวันที่ 25/);
    textOf(bot.handleText(u, 'เพิ่มรายการประจำ ค่าผ่อนรถ 8,500 สิ้นเดือน 10 งวด'));
    const [a, b] = repo.listRecurring(u.id).sort((x, y) => x.id - y.id);
    assert.deepEqual([a.type, a.amount, a.day, a.times, a.note], ['income', 30000, 25, null, 'เงินเดือน']);
    assert.deepEqual([b.type, b.amount, b.day, b.times, b.note], ['expense', 8500, 31, 10, 'ค่าผ่อนรถ']);
    assert.equal(a.start_date, time.now().date);
  });

  test('เพิ่มประจำ: รูปแบบผิด / วันที่ผิด / กระเป๋าไม่มี', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'เพิ่มประจำ ข้าว 60')), /รูปแบบ: เพิ่มประจำ/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มประจำ')), /รูปแบบ: เพิ่มประจำ/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มประจำ ค่าเน็ต 599 วันที่ 40')), /1–31/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มประจำ ค่าเน็ต 599 วันที่ 5 0 งวด')), /จำนวนงวด/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มประจำ ค่าเน็ต 599 วันที่ 5 @ไม่มีกระเป๋านี้')), /ไม่มีกระเป๋า|ไม่เจอกระเป๋า/);
    assert.equal(repo.listRecurring(u.id).length, 0);
  });

  test('เพิ่มประจำวันที่ของวันนี้ → จดให้เลย', () => {
    const u = newUser();
    const n = time.now();
    const t = textOf(bot.handleText(u, `เพิ่มประจำ ค่าเน็ต 599 วันที่ ${n.day}`));
    assert.match(t, /วันนี้ถึงกำหนดแล้ว จดให้แล้ว/);
    assert.equal(generated(u).length, 1);
    assert.equal(generated(u)[0].date, n.date);
  });

  test('ดูรายการประจำ แล้วลบแบบยืนยันก่อน', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'ประจำ')), /ยังไม่มีบิลหรือรายการประจำ/);
    bot.handleText(u, 'เพิ่มประจำ ค่าผ่อนรถ 8500 วันที่ 1 10 งวด');
    assert.match(textOf(bot.handleText(u, 'รายการประจำ')), /ค่าผ่อนรถ 8,500[\s\S]*ทุกวันที่ 1 · ถัดไป[\s\S]*งวด 0\/10/);
    const ask = bot.handleText(u, 'ลบประจำ ผ่อน');
    assert.match(ask.text, /ลบรายการประจำนี้ใช่ไหม/);
    assert.equal(repo.listRecurring(u.id).length, 1, 'ยังไม่ลบจนกว่าจะกดยืนยัน');
    const btn = ask.quick.find((q) => q.data?.startsWith('rdel:'));
    assert.match(textOf(bot.handlePostback(u, btn.data)), /ลบรายการประจำ "ค่าผ่อนรถ" แล้ว/);
    assert.equal(repo.listRecurring(u.id).length, 0);
    assert.match(textOf(bot.handlePostback(u, btn.data)), /ถูกลบไปแล้ว/);
  });

  test('ลบประจำ ชื่อที่ไม่เจอ → ให้เลือกจากปุ่ม, ไม่จดเป็นรายจ่าย', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มประจำ ค่าเน็ต 599 วันที่ 5');
    const r = bot.handleText(u, 'ลบประจำ xyz');
    assert.match(r.text, /ไม่เจอรายการประจำชื่อ "xyz"/);
    assert.ok(r.quick.some((q) => q.data?.startsWith('rdelask:')));
    assert.equal(repo.db.prepare("SELECT COUNT(*) AS c FROM transactions WHERE user_id = ? AND source = 'line'").get(u.id).c, 0);
  });

  test('"บิล" กับ "ประจำ" ได้รายการเดียวกัน: 🔔 รอกดจ่าย + 🤖 จดให้เอง (ข้อความและการ์ด)', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 รายเดือน ไม่มีกำหนด');
    bot.handleText(u, 'เพิ่มประจำ +เงินเดือน 30000 วันที่ 25');
    const a = bot.handleText(u, 'บิล');
    const b = bot.handleText(u, 'ประจำ');
    assert.equal(a.text, b.text);
    assert.match(a.text, /^🧾 บิล & รายการประจำ/);
    assert.match(a.text, /🔔[\s\S]*ค่าเน็ต 599[\s\S]*🤖 จดให้เอง[\s\S]*เงินเดือน \+30,000/);
    const card = JSON.stringify(a.flex);
    for (const s of ['🔔 เตือนแล้วรอกดจ่าย', '🤖 จดให้เอง', 'ค่าเน็ต', 'เงินเดือน', '+30,000 บาท', 'จดให้ ']) assert.ok(card.includes(s), s);
    assert.ok(a.quick.some((q) => q.text === 'ช่วย บิล'), 'มีปุ่มวิธีใช้');
  });

  test('มีแต่รายการประจำ: การ์ดไม่มีส่วนบิล/ยอดค้างจ่าย หยุดไว้มีป้ายบอก', () => {
    const u = newUser();
    const r = item(u, { start_date: time.now().date });
    repo.updateRecurring(u.id, r.id, { active: false });
    const m = bot.handleText(u, 'ประจำ');
    const card = JSON.stringify(m.flex);
    assert.ok(!card.includes('ยังไม่จ่ายรวม'));
    assert.ok(card.includes('⏸️ หยุดไว้'));
    assert.doesNotMatch(m.text, /🔔/);
  });

  test('ช่วย ประจำ = หัวข้อเดียวกับ ช่วย บิล อธิบายความต่าง 2 แบบ', () => {
    const u = newUser();
    const a = textOf(bot.handleText(u, 'ช่วย ประจำ'));
    assert.equal(a, textOf(bot.handleText(u, 'ช่วย บิล')));
    assert.match(a, /🔔 บิล: เตือน[\s\S]*🤖 ประจำ: ถึงวันแล้วจดให้เอง/);
  });

  test('ผู้ใช้อื่นกดปุ่มลบของคนอื่นไม่ได้', () => {
    const a = newUser();
    const b = newUser();
    bot.handleText(a, 'เพิ่มประจำ ค่าเน็ต 599 วันที่ 5');
    const id = repo.listRecurring(a.id)[0].id;
    assert.match(textOf(bot.handlePostback(b, `rdel:${id}`)), /ถูกลบไปแล้ว/);
    assert.equal(repo.listRecurring(a.id).length, 1);
  });
});
