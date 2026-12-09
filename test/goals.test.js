// เป้าหมายการออม (PLAN 4.5): วันกำหนดจากข้อความ, ต้องเก็บเดือนละเท่าไร, API, ข้อมูลแยกรายผู้ใช้ และคำสั่ง LINE
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api } from './helpers.js';
// goals.js ไม่แตะ db.js จึง import แบบ static ได้
import { parseDeadline, goalView, findGoal, cleanGoalName, addMonthsToDate } from '../src/goals.js';

let srv, repo, bot, time;
before(async () => {
  srv = await startServer();
  process.env.DATA_DIR = srv.dataDir;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
  time = await import('../src/time.js');
});
after(async () => {
  repo?.db.close();
  await srv?.stop();
});

let seq = 0;
const PASS = 'pass-12345';
const newUser = () => repo.createUser({ name: 'G', username: `goal${++seq}`, password: PASS });
const call = (u, method, p, body) => api(srv.base, method, p, { auth: { username: u.username, password: PASS }, body });
const textOf = (r) => (typeof r === 'string' ? r : r.text);
const T = '2026-12-09';

describe('คำนวณ (goals.js)', () => {
  test('วันที่ต้องการจากข้อความ', () => {
    const cases = {
      'ภายใน 6 เดือน': '2027-06-09', '1 ปี': '2027-12-09', 'อีก 3 สัปดาห์': '2026-12-30', '45 วัน': '2027-01-23', 'สิ้นปี': '2026-12-31',
      '30/6/2570': '2027-06-30', 'ภายใน 30 มิ.ย. 70': '2027-06-30', 'มิ.ย. 70': '2027-06-30', 'ก่อน มิถุนายน 2570': '2027-06-30',
      '6/2570': '2027-06-30', '2/2028': '2028-02-29', '2027-06-30': '2027-06-30',
    };
    for (const [s, want] of Object.entries(cases)) assert.deepEqual(parseDeadline(s, T), { date: want }, s);
    assert.equal(parseDeadline('', T), null);
    for (const s of ['1/1/2569', 'วันนี้', 'xyz', '0 เดือน', '100 ปี', '9/12/2569']) assert.ok(parseDeadline(s, T).error, s);
    assert.equal(addMonthsToDate('2027-01-31', 1), '2027-02-28');
  });

  test('ต้องเก็บเดือนละเท่าไร / ความคืบหน้า / ช้ากว่าแผน', () => {
    const v = goalView({ target: 50000, saved: 15000, deadline: '2027-06-30', created_at: '2026-12-09 10:00:00', this_month: 2000 }, T);
    assert.deepEqual([v.percent, v.remaining, v.done, v.days_left, v.months_left, v.per_month, v.behind, v.this_month], [30, 35000, false, 203, 7, 5000, 0, 2000]);
    const late = goalView({ target: 12000, saved: 0, deadline: '2027-12-09', created_at: '2026-06-09' }, T);
    assert.ok(late.behind > 0, 'ตั้งมาครึ่งปีแล้วยังไม่เก็บ = ช้ากว่าแผน');
    const soon = goalView({ target: 1000, saved: 0, deadline: '2026-12-20', created_at: T }, T);
    assert.deepEqual([soon.months_left, soon.per_month], [1, 1000]);
    const done = goalView({ target: 1000, saved: 1200, deadline: '2026-12-20', created_at: T }, T);
    assert.deepEqual([done.done, done.percent, done.remaining, done.per_month], [true, 100, 0, null]);
    const almost = goalView({ target: 1000, saved: 999.99, created_at: T }, T);
    assert.equal(almost.percent, 99, 'ยังไม่ครบไม่แสดง 100%');
    const over = goalView({ target: 1000, saved: 100, deadline: '2026-12-01', created_at: '2026-01-01' }, T);
    assert.deepEqual([over.overdue, over.per_month], [true, null]);
    const free = goalView({ target: 1000, saved: 100, deadline: null, created_at: T }, T);
    assert.deepEqual([free.per_month, free.months_left, free.overdue], [null, null, false]);
  });

  test('ชื่อเป้าและการหาเป้าจากคำที่พิมพ์', () => {
    assert.deepEqual(cleanGoalName('  เที่ยว   ญี่ปุ่น '), { name: 'เที่ยว ญี่ปุ่น' });
    assert.ok(cleanGoalName('').error);
    assert.ok(cleanGoalName('12,000').error);
    assert.ok(cleanGoalName('x'.repeat(51)).error);
    const list = [{ id: 1, name: 'เที่ยวญี่ปุ่น' }, { id: 2, name: 'เที่ยวเกาหลี' }, { id: 3, name: 'iPhone 17' }, { id: 4, name: 'รถ', archived: true }];
    const pick = (w) => findGoal(list, w)?.id ?? null;
    assert.deepEqual(['เที่ยวญี่ปุ่น', 'ญี่ปุ่น', 'เกา', 'iphone', 'เที่ยว', 'รถ', ''].map(pick), [1, 1, 2, 3, null, null, null]);
  });
});

describe('API /api/goals', () => {
  test('ตั้งเป้า พร้อมยอดที่เก็บไว้แล้ว แล้วเก็บ/ถอน/ลบรายการ', async () => {
    const u = newUser();
    const deadline = time.addDays(time.now().date, 200);
    const r = await call(u, 'POST', '/api/goals', { name: 'เที่ยวญี่ปุ่น', target: 50000, deadline, saved: 5000 });
    assert.equal(r.status, 201);
    assert.deepEqual([r.body.saved, r.body.percent, r.body.remaining, r.body.archived], [5000, 10, 45000, false]);
    assert.ok(r.body.per_month > 0);
    const id = r.body.id;
    const add = await call(u, 'POST', `/api/goals/${id}/entries`, { amount: 2000, note: 'โบนัส' });
    assert.equal(add.status, 201);
    assert.equal(add.body.goal.saved, 7000);
    assert.equal(add.body.goal.this_month, 7000);
    const take = await call(u, 'POST', `/api/goals/${id}/entries`, { amount: -1000 });
    assert.equal(take.body.goal.saved, 6000);
    assert.equal((await call(u, 'POST', `/api/goals/${id}/entries`, { amount: -6001 })).status, 400, 'ถอนเกินยอดไม่ได้');
    const hist = await call(u, 'GET', `/api/goals/${id}/entries`);
    assert.deepEqual(hist.body.map((e) => e.amount).sort((a, b) => a - b), [-1000, 2000, 5000]);
    // ลบรายการเก็บ 5000 ไม่ได้เพราะยอดจะติดลบ (ถอนไปแล้ว 1000 เหลือ 6000 - 5000 = 1000 ยังได้) → ลบ 2000 ก่อนแล้วลองลบ 5000
    assert.equal((await call(u, 'DELETE', `/api/goals/${id}/entries/${add.body.entry.id}`)).status, 200);
    const first = hist.body.find((e) => e.amount === 5000);
    const del = await call(u, 'DELETE', `/api/goals/${id}/entries/${first.id}`);
    assert.equal(del.status, 400, 'เหลือ 4000 ลบรายการ 5000 แล้วจะติดลบ');
    const list = await call(u, 'GET', '/api/goals');
    assert.equal(list.body.goals[0].saved, 4000);
    assert.equal(list.body.total_saved, 4000);
  });

  test('ครบเป้า → done, ปิดเป้า/เปิดอีกครั้ง, แก้ชื่อ/ยอด/ล้างวันที่', async () => {
    const u = newUser();
    const g = (await call(u, 'POST', '/api/goals', { name: 'มือถือ', target: 1000 })).body;
    const done = await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: 1000 });
    assert.deepEqual([done.body.goal.done, done.body.goal.percent], [true, 100]);
    const arch = await call(u, 'PATCH', `/api/goals/${g.id}`, { archived: true });
    assert.equal(arch.body.archived, true);
    assert.equal((await call(u, 'GET', '/api/goals')).body.total_saved, 0, 'เป้าที่ปิดไม่นับในยอดรวม');
    const ed = await call(u, 'PATCH', `/api/goals/${g.id}`, { archived: false, name: 'มือถือใหม่', target: 2000, deadline: time.addDays(time.now().date, 40) });
    assert.deepEqual([ed.body.name, ed.body.target, ed.body.done, ed.body.percent], ['มือถือใหม่', 2000, false, 50]);
    const clr = await call(u, 'PATCH', `/api/goals/${g.id}`, { deadline: null });
    assert.equal(clr.body.deadline, null);
  });

  test('เป้าที่เลยกำหนดแล้ว: แก้ชื่อได้ ส่งวันเดิมกลับมาได้', async () => {
    const u = newUser();
    const g = repo.addGoal(u.id, { name: 'เก่า', target: 100, deadline: '2026-01-01' });
    const r = await call(u, 'PATCH', `/api/goals/${g.id}`, { name: 'เก่ามาก', deadline: '2026-01-01' });
    assert.equal(r.status, 200);
    assert.equal(r.body.overdue, true);
    assert.equal((await call(u, 'PATCH', `/api/goals/${g.id}`, { deadline: '2026-02-01' })).status, 400);
  });

  test('ตรวจข้อมูล', async () => {
    const u = newUser();
    await call(u, 'POST', '/api/goals', { name: 'ซ้ำ', target: 100 });
    const today = time.now().date;
    const bad = [
      {}, { name: '', target: 100 }, { name: '123', target: 100 }, { name: 'ซ้ำ', target: 100 }, { name: 'ซ้ำ ', target: 1 },
      { name: 'x', target: 0 }, { name: 'x', target: 'abc' }, { name: 'x', target: 1e9 },
      { name: 'x', target: 100, deadline: today }, { name: 'x', target: 100, deadline: '2026-02-30' }, { name: 'x', target: 100, deadline: '2099-01-01' },
      { name: 'x', target: 100, saved: -1 }, { name: 'x', target: 100, archived: 'yes' },
    ];
    for (const body of bad) assert.equal((await call(u, 'POST', '/api/goals', body)).status, 400, JSON.stringify(body));
    const g = repo.listGoals(u.id)[0];
    for (const body of [{ amount: 0 }, { amount: 'x' }, { amount: 1e9 }, { amount: 1, date: '2099-01-01' }, { amount: 1, note: 'x'.repeat(101) }]) {
      assert.equal((await call(u, 'POST', `/api/goals/${g.id}/entries`, body)).status, 400, JSON.stringify(body));
    }
    assert.equal(repo.listGoals(u.id).length, 1);
  });

  test('ข้อมูลแยกรายผู้ใช้: คนอื่นเห็น/เก็บ/แก้/ลบไม่ได้', async () => {
    const a = newUser();
    const b = newUser();
    const g = (await call(a, 'POST', '/api/goals', { name: 'ของ a', target: 100 })).body;
    const e = (await call(a, 'POST', `/api/goals/${g.id}/entries`, { amount: 10 })).body.entry;
    assert.deepEqual((await call(b, 'GET', '/api/goals')).body.goals, []);
    for (const [m, p, body] of [
      ['PATCH', `/api/goals/${g.id}`, { name: 'แฮก' }], ['DELETE', `/api/goals/${g.id}`], ['GET', `/api/goals/${g.id}/entries`],
      ['POST', `/api/goals/${g.id}/entries`, { amount: 5 }], ['DELETE', `/api/goals/${g.id}/entries/${e.id}`],
    ]) assert.equal((await call(b, m, p, body)).status, 404, `${m} ${p}`);
    // รายการของเป้า a ส่งผ่านเป้าของ b ไม่ได้
    const gb = (await call(b, 'POST', '/api/goals', { name: 'ของ b', target: 100 })).body;
    assert.equal((await call(b, 'DELETE', `/api/goals/${gb.id}/entries/${e.id}`)).status, 404);
    assert.equal(repo.goalSaved(a.id, g.id), 10);
    assert.equal(repo.getGoal(a.id, g.id).name, 'ของ a');
  });

  test('ลบเป้า → ลบประวัติด้วย ไม่กระทบรายรับรายจ่าย', async () => {
    const u = newUser();
    repo.addTx(u.id, { type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าว', date: time.now().date });
    const g = (await call(u, 'POST', '/api/goals', { name: 'ลบได้', target: 100, saved: 50 })).body;
    const before = (await call(u, 'GET', '/api/summary')).body;
    assert.equal(before.expense, 60, 'เงินเข้าเป้าไม่นับเป็นรายจ่าย');
    assert.equal((await call(u, 'DELETE', `/api/goals/${g.id}`)).status, 200);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM goal_entries WHERE goal_id = ?').get(g.id).c, 0);
    assert.equal((await call(u, 'GET', '/api/summary')).body.expense, 60);
  });
});

describe('คำสั่ง LINE', () => {
  test('ตั้งเป้า: ชื่อมีตัวเลขได้, วันที่หลายแบบ, ไม่ระบุวัน', () => {
    const u = newUser();
    const t = textOf(bot.handleText(u, 'ตั้งเป้า เที่ยวญี่ปุ่น 50,000 ภายใน 6 เดือน'));
    assert.match(t, /ตั้งเป้า "เที่ยวญี่ปุ่น" 50,000 บาทแล้ว[\s\S]*อีก 6 เดือน[\s\S]*ต้องเก็บเดือนละ [\d,]+ บาท/);
    bot.handleText(u, 'ตั้งเป้า iPhone 17 45000 บาท');
    bot.handleText(u, 'ตั้งเป้าหมาย เงินสำรอง 100000 มิ.ย. 70');
    const gs = repo.listGoals(u.id);
    assert.deepEqual(gs.map((g) => [g.name, g.target, !!g.deadline]), [['เที่ยวญี่ปุ่น', 50000, true], ['iPhone 17', 45000, false], ['เงินสำรอง', 100000, true]]);
    assert.equal(gs[2].deadline, '2027-06-30');
  });

  test('ตั้งเป้า: รูปแบบผิด / ชื่อซ้ำ / วันที่ผ่านมาแล้ว', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'ตั้งเป้า')), /รูปแบบ: ตั้งเป้า/);
    assert.match(textOf(bot.handleText(u, 'ตั้งเป้า เที่ยว')), /รูปแบบ: ตั้งเป้า/);
    assert.match(textOf(bot.handleText(u, 'ตั้งเป้า เที่ยว 5000 ภายใน 1/1/2569')), /ต้องอยู่หลังวันนี้/);
    bot.handleText(u, 'ตั้งเป้า เที่ยว 5000');
    assert.match(textOf(bot.handleText(u, 'ตั้งเป้า เที่ยว 9000')), /มีเป้าชื่อ "เที่ยว" อยู่แล้ว/);
    assert.equal(repo.listGoals(u.id).length, 1);
  });

  test('เก็บ/ถอน: ชื่อก่อนหรือหลังจำนวน, เป้าเดียวไม่ต้องพิมพ์ชื่อ, ยกเลิกได้, ไม่จดเป็นรายจ่าย', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'เก็บ 2000')), /ยังไม่มีเป้าหมายการออม/);
    bot.handleText(u, 'ตั้งเป้า เที่ยวญี่ปุ่น 10000');
    const r = bot.handleText(u, 'เก็บ 2000');
    assert.match(r.text, /เก็บเข้า "เที่ยวญี่ปุ่น" 2,000 บาทแล้ว[\s\S]*▓▓░+ 20%[\s\S]*2,000 \/ 10,000 บาท · เหลือ 8,000/);
    bot.handleText(u, 'ออม เที่ยวญี่ปุ่น 1,000 บาท');
    bot.handleText(u, 'เก็บเงิน 500 เข้าเป้า ญี่ปุ่น');
    assert.equal(repo.goalSaved(u.id, repo.listGoals(u.id)[0].id), 3500);
    assert.match(textOf(bot.handleText(u, 'ถอนเป้า 500 ญี่ปุ่น')), /ถอนจาก "เที่ยวญี่ปุ่น" 500 บาท/);
    assert.match(textOf(bot.handleText(u, 'ถอนเป้า 99999 ญี่ปุ่น')), /ถอนได้ไม่เกินยอดที่เก็บไว้ \(3,000 บาท\)/);
    const undo = r.quick.find((q) => q.data?.startsWith('gundo:'));
    assert.match(textOf(bot.handlePostback(u, undo.data)), /ยกเลิกแล้ว[\s\S]*1,000 \/ 10,000/);
    assert.match(textOf(bot.handlePostback(u, undo.data)), /ถูกยกเลิกไปแล้ว/);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM transactions WHERE user_id = ?').get(u.id).c, 0, 'ไม่จดเป็นรายการรับจ่าย');
  });

  test('หลายเป้าไม่ระบุชื่อ → ให้เลือกจากปุ่ม · ครบเป้าแสดงยินดี', () => {
    const u = newUser();
    bot.handleText(u, 'ตั้งเป้า เที่ยว 1000');
    bot.handleText(u, 'ตั้งเป้า รถ 900000');
    const r = bot.handleText(u, 'เก็บ 1000');
    assert.match(r.text, /เก็บเข้าเป้าไหนครับ\? \(1,000 บาท\)/);
    const btn = r.quick.find((q) => q.label.includes('เที่ยว'));
    assert.match(btn.data, /^gsave:\d+:1000$/);
    assert.match(textOf(bot.handlePostback(u, btn.data)), /ครบเป้าแล้ว! เก่งมากครับ/);
    // เหลือเป้าที่ยังไม่ครบเป้าเดียว → เก็บเข้าเป้านั้นเลย
    assert.match(textOf(bot.handleText(u, 'เก็บ 100')), /เก็บเข้า "รถ"/);
    assert.match(textOf(bot.handleText(u, 'เก็บ 100 ไม่มีเป้านี้')), /ไม่เจอเป้าชื่อ "ไม่มีเป้านี้"/);
  });

  test('ดูเป้า และลบแบบยืนยันก่อน', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'เป้า')), /ยังไม่มีเป้าหมายการออม/);
    bot.handleText(u, 'ตั้งเป้า เที่ยวญี่ปุ่น 50000 ภายใน 6 เดือน');
    bot.handleText(u, 'เก็บ 5000');
    const list = textOf(bot.handleText(u, 'เป้าหมาย'));
    assert.match(list, /🐷 เที่ยวญี่ปุ่น\n▓░+ 10%\n5,000 \/ 50,000 บาท · เหลือ 45,000\n📅 ภายใน [^\n]+ · อีก 6 เดือน\n💡 ต้องเก็บเดือนละ 7,500 บาท \(เดือนนี้เก็บแล้ว 5,000\)/);
    const ask = bot.handleText(u, 'ลบเป้า ญี่ปุ่น');
    assert.match(ask.text, /ลบเป้า "เที่ยวญี่ปุ่น" ใช่ไหม[\s\S]*เก็บไว้แล้ว 5,000/);
    assert.equal(repo.listGoals(u.id).length, 1, 'ยังไม่ลบจนกว่าจะกดยืนยัน');
    const btn = ask.quick.find((q) => q.data?.startsWith('gdel:'));
    assert.match(textOf(bot.handlePostback(u, btn.data)), /ลบเป้า "เที่ยวญี่ปุ่น" แล้ว/);
    assert.equal(repo.listGoals(u.id).length, 0);
  });

  test('คนอื่นกดปุ่มของเป้าคนอื่นไม่ได้', () => {
    const a = newUser();
    const b = newUser();
    bot.handleText(a, 'ตั้งเป้า ของa 1000');
    const id = repo.listGoals(a.id)[0].id;
    assert.match(textOf(bot.handlePostback(b, `gsave:${id}:500`)), /ถูกลบหรือปิดไปแล้ว/);
    assert.match(textOf(bot.handlePostback(b, `gdel:${id}`)), /ถูกลบไปแล้ว/);
    assert.equal(repo.goalSaved(a.id, id), 0);
    assert.equal(repo.listGoals(a.id).length, 1);
  });

  test('"เก็บ" ที่ไม่มีตัวเลขไม่ใช่คำสั่งเป้า, คำสั่งเป้าออกจากโหมดรอแก้ไขได้', () => {
    const u = newUser();
    bot.handleText(u, 'ตั้งเป้า เที่ยว 1000');
    assert.doesNotMatch(textOf(bot.handleText(u, 'เก็บของ')), /เป้า/);
    // กด "แก้จำนวนเงิน" แล้วระบบรอตัวเลขอยู่ → พิมพ์ "เก็บ 500" ต้องเป็นคำสั่งเก็บเงิน ไม่ใช่ยอดใหม่ของรายการ
    const tx = repo.addTx(u.id, { type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าว', date: time.now().date });
    bot.handlePostback(u, `ask:${tx.id}:amount`);
    assert.match(textOf(bot.handleText(u, 'เก็บ 500')), /เก็บเข้า "เที่ยว" 500 บาท/);
    assert.equal(repo.getTx(u.id, tx.id).amount, 60);
  });
});

describe('ผูกเป้ากับกระเป๋า', () => {
  // กระเป๋า: เงินสด (หลัก) · ออมทรัพย์ · กสิกร
  const setup = () => {
    const u = newUser();
    const cash = repo.getAccount(u.id, repo.defaultAccountId(u.id));
    const save = repo.addAccount(u.id, { name: 'ออมทรัพย์', type: 'bank' });
    const kbank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank', opening_balance: 10000 });
    return { u, cash, save, kbank };
  };
  const bal = (u, a) => repo.listAccounts(u.id).find((x) => x.id === a.id).balance;
  const transfers = (u) => repo.db.prepare('SELECT COUNT(*) AS c FROM transfers WHERE user_id = ?').get(u.id).c;

  test('API: เก็บ = โอนจากกระเป๋าหลักเข้ากระเป๋าของเป้า, ถอน = โอนออก, ลบรายการ = ยกเลิกการโอนด้วย', async () => {
    const { u, cash, save, kbank } = setup();
    const g = (await call(u, 'POST', '/api/goals', { name: 'เที่ยว', target: 10000, account_id: save.id, saved: 3000 })).body;
    assert.equal(g.account_id, save.id);
    assert.equal(transfers(u), 0, 'ยอดที่เก็บไว้แล้วไม่โอน (เงินอยู่ที่เดิมแล้ว)');

    const add = (await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: 2000 })).body;
    assert.ok(add.entry.transfer_id);
    assert.deepEqual([add.entry.from_name, add.entry.to_name], ['เงินสด', 'ออมทรัพย์']);
    assert.deepEqual([bal(u, cash), bal(u, save), add.goal.saved], [-2000, 2000, 5000]);

    const fromK = (await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: 1000, account_id: kbank.id })).body;
    assert.deepEqual([bal(u, kbank), bal(u, save)], [9000, 3000]);

    const same = (await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: 500, account_id: save.id })).body;
    assert.equal(same.entry.transfer_id, null, 'เงินอยู่ในกระเป๋าของเป้าอยู่แล้ว ไม่ต้องโอน');
    assert.equal(bal(u, save), 3000);

    const take = (await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: -700, account_id: kbank.id })).body;
    assert.deepEqual([take.entry.from_name, take.entry.to_name], ['ออมทรัพย์', 'กสิกร']);
    assert.deepEqual([bal(u, save), bal(u, kbank), take.goal.saved], [2300, 9700, 5800]);

    // ลบการโอนตรงๆ จากหน้ากระเป๋าไม่ได้ ต้องลบที่เป้า
    const del = await call(u, 'DELETE', `/api/transfers/${fromK.entry.transfer_id}`);
    assert.equal(del.status, 400);
    assert.match(del.body.error, /มาจากเป้า "เที่ยว"/);
    assert.equal((await call(u, 'DELETE', `/api/goals/${g.id}/entries/${fromK.entry.id}`)).status, 200);
    assert.deepEqual([bal(u, kbank), bal(u, save)], [10700, 1300]);
    assert.equal(repo.getTransfer(u.id, fromK.entry.transfer_id), undefined);

    const hist = (await call(u, 'GET', `/api/goals/${g.id}/entries`)).body;
    assert.deepEqual(hist.map((e) => e.to_name), ['กสิกร', null, 'ออมทรัพย์', null]);
    assert.equal((await call(u, 'GET', '/api/summary')).body.expense, 0, 'ไม่นับเป็นรายจ่าย');

    // ลบเป้า: การโอนที่เกิดแล้วยังอยู่ (เงินย้ายไปจริง)
    const before = transfers(u);
    assert.equal((await call(u, 'DELETE', `/api/goals/${g.id}`)).status, 200);
    assert.equal(transfers(u), before);
  });

  test('API: เปลี่ยน/เลิกผูก, กระเป๋าที่ใช้ไม่ได้', async () => {
    const { u, cash, save } = setup();
    const other = setup();
    const g = (await call(u, 'POST', '/api/goals', { name: 'รถ', target: 5000 })).body;
    assert.equal(g.account_id, null);
    const e = (await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: 100 })).body.entry;
    assert.equal(e.transfer_id, null, 'ไม่ผูก = ไม่โอน');

    assert.equal((await call(u, 'PATCH', `/api/goals/${g.id}`, { account_id: save.id })).body.account_id, save.id);
    assert.equal(bal(u, save), 0, 'ผูกทีหลัง: เงินที่เก็บไว้แล้วไม่ย้ายตาม');
    for (const bad of [other.save.id, 999999, 'x', -1]) {
      assert.equal((await call(u, 'PATCH', `/api/goals/${g.id}`, { account_id: bad })).status, 400, `account_id ${bad}`);
      assert.equal((await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: 1, account_id: bad })).status, 400, `entry account_id ${bad}`);
    }
    assert.equal((await call(u, 'POST', '/api/goals', { name: 'แฮก', target: 1, account_id: other.save.id })).status, 400);

    // กระเป๋าที่ปิดใช้: ผูกใหม่ไม่ได้ แต่เป้าที่ผูกไว้แล้วแก้อย่างอื่นได้ และเก็บเงินแบบไม่โอน
    repo.updateAccount(u.id, save.id, { archived: true });
    assert.equal((await call(u, 'PATCH', `/api/goals/${g.id}`, { name: 'รถใหม่', account_id: save.id })).status, 200);
    const e2 = (await call(u, 'POST', `/api/goals/${g.id}/entries`, { amount: 100 })).body.entry;
    assert.equal(e2.transfer_id, null);
    const g2 = (await call(u, 'POST', '/api/goals', { name: 'ใหม่', target: 1, account_id: save.id }));
    assert.equal(g2.status, 400);

    assert.equal((await call(u, 'PATCH', `/api/goals/${g.id}`, { account_id: null })).body.account_id, null);
    assert.equal(bal(u, cash), 0);
  });

  test('ลบกระเป๋าที่ยังไม่มีรายการ → เป้าที่ผูกไว้กลับเป็นไม่ผูก', () => {
    const { u, save } = setup();
    const g = repo.addGoal(u.id, { name: 'ก', target: 100, account_id: save.id });
    assert.equal(repo.deleteAccount(u.id, save.id), true);
    assert.equal(repo.getGoal(u.id, g.id).account_id, null);
  });

  test('LINE: ตั้งเป้า @กระเป๋า, เก็บ/ถอนโอนให้, ยกเลิกได้, ผูก/เลิกผูก', () => {
    const { u, cash, save, kbank } = setup();
    assert.match(textOf(bot.handleText(u, 'ตั้งเป้า เที่ยว 10000 @ไม่มีกระเป๋านี้')), /ไม่รู้จักกระเป๋า "ไม่มีกระเป๋านี้"/);
    const t = textOf(bot.handleText(u, 'ตั้งเป้า เที่ยว 10000 ภายใน 6 เดือน @ออมทรัพย์'));
    assert.match(t, /ตั้งเป้า "เที่ยว" 10,000 บาทแล้ว[\s\S]*🏦 เก็บไว้ใน 🏦 ออมทรัพย์/);
    const g = repo.listGoals(u.id)[0];
    assert.deepEqual([g.deadline !== null, g.account_id], [true, save.id]);

    const r = bot.handleText(u, 'เก็บ 2000');
    assert.match(r.text, /เก็บเข้า "เที่ยว" 2,000 บาทแล้วครับ\n🔁 โอน เงินสด → ออมทรัพย์ แล้ว/);
    assert.deepEqual([bal(u, cash), bal(u, save)], [-2000, 2000]);
    assert.match(textOf(bot.handleText(u, 'เก็บ 1000 เที่ยว @กสิกร')), /โอน กสิกร → ออมทรัพย์/);
    assert.equal(bal(u, kbank), 9000);
    assert.match(textOf(bot.handleText(u, 'ถอนเป้า 500 @กสิกร')), /ถอนจาก "เที่ยว" 500 บาท[\s\S]*โอน ออมทรัพย์ → กสิกร/);
    assert.deepEqual([bal(u, save), bal(u, kbank)], [2500, 9500]);
    assert.match(textOf(bot.handleText(u, 'เก็บ 10 @ไม่มี')), /ไม่รู้จักกระเป๋า/);

    // ปุ่มยกเลิกการโอนจากหน้ากระเป๋าใช้ไม่ได้ ต้องยกเลิกที่เป้า
    const e = repo.listGoalEntries(u.id, g.id).find((x) => x.amount === 2000);
    assert.match(textOf(bot.handlePostback(u, `xdel:${e.transfer_id}`)), /มาจากเป้า "เที่ยว"/);
    const undo = r.quick.find((q) => q.data?.startsWith('gundo:'));
    assert.match(textOf(bot.handlePostback(u, undo.data)), /ยกเลิกแล้วครับ \(ยกเลิกการโอน เงินสด → ออมทรัพย์ ด้วย\)/);
    assert.deepEqual([bal(u, cash), bal(u, save)], [0, 500]);

    assert.match(textOf(bot.handleText(u, 'ผูกเป้า เที่ยว @กสิกร')), /ผูกเป้า "เที่ยว" กับ 🏦 กสิกร แล้ว[\s\S]*ไม่ได้ย้ายให้/);
    assert.equal(repo.getGoal(u.id, g.id).account_id, kbank.id);
    assert.match(textOf(bot.handleText(u, 'ผูกเป้า เที่ยว')), /รูปแบบ: ผูกเป้า/);
    assert.match(textOf(bot.handleText(u, 'เลิกผูกเป้า')), /เลิกผูกเป้า "เที่ยว" กับ กสิกร แล้ว/);
    assert.equal(repo.getGoal(u.id, g.id).account_id, null);
    assert.match(textOf(bot.handleText(u, 'เก็บ 100 @กสิกร')), /ไม่ได้ผูกกระเป๋า จึงไม่ได้โอนเงิน/);
    assert.equal(bal(u, kbank), 9500);
    assert.match(textOf(bot.handleText(u, 'เลิกผูกเป้า เที่ยว')), /ไม่ได้ผูกกระเป๋าอยู่แล้ว/);
  });

  test('LINE: หลายเป้า + @กระเป๋า → ปุ่มเลือกเป้าจำกระเป๋าไว้', () => {
    const { u, save, kbank } = setup();
    bot.handleText(u, 'ตั้งเป้า ก 1000 @ออมทรัพย์');
    bot.handleText(u, 'ตั้งเป้า ข 1000 @ออมทรัพย์');
    const r = bot.handleText(u, 'เก็บ 300 @กสิกร');
    const btn = r.quick.find((q) => q.label.includes('ก'));
    assert.equal(btn.data, `gsave:${repo.listGoals(u.id)[0].id}:300:${kbank.id}`);
    assert.match(textOf(bot.handlePostback(u, btn.data)), /โอน กสิกร → ออมทรัพย์/);
    assert.deepEqual([bal(u, kbank), bal(u, save)], [9700, 300]);
    // กระเป๋าถูกปิดใช้หลังส่งปุ่ม
    repo.updateAccount(u.id, kbank.id, { archived: true });
    assert.match(textOf(bot.handlePostback(u, btn.data)), /ถูกลบหรือปิดใช้ไปแล้ว/);
  });

  test('ข้อมูลแยกรายผู้ใช้: ปุ่มเก็บเงินใส่กระเป๋าของคนอื่นไม่ได้', () => {
    const a = setup();
    const b = setup();
    bot.handleText(a.u, 'ตั้งเป้า ก 1000 @ออมทรัพย์');
    const id = repo.listGoals(a.u.id)[0].id;
    assert.match(textOf(bot.handlePostback(a.u, `gsave:${id}:100:${b.kbank.id}`)), /ถูกลบหรือปิดใช้ไปแล้ว/);
    assert.equal(bal(b.u, b.kbank), 10000);
    assert.equal(repo.goalSaved(a.u.id, id), 0);
  });
});
