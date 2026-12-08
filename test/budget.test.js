// งบประมาณรายหมวด (PLAN 4.1): ตั้งงบ, สถานะ, เตือนเมื่อถึง 80% / เกินงบ, API, คำสั่ง LINE
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, ADMIN } from './helpers.js';

let srv, repo, bot, budget, time;
before(async () => {
  srv = await startServer(); // ตั้ง DATA_DIR ชั่วคราวให้แล้ว
  process.env.DATA_DIR = srv.dataDir;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
  budget = await import('../src/budget.js');
  time = await import('../src/time.js');
});
after(async () => {
  repo?.db.close();
  await srv?.stop();
});

let seq = 0;
const newUser = () => repo.createUser({ name: 'U', username: `bud${++seq}`, password: 'pass-12345' });
const today = () => time.now().date;
const spend = (u, amount, category = 'อาหาร', date = today()) =>
  repo.addTx(u.id, { type: 'expense', amount, category, note: 'x', date });
const textOf = (r) => (typeof r === 'string' ? r : r.text);

describe('ตั้งงบและสถานะ (db.js)', () => {
  test('ตั้ง/แก้/ลบงบ และสถานะเทียบรายจ่ายจริงของเดือน', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 5000);
    repo.setBudget(u.id, 'เดินทาง', 1000);
    repo.setBudget(u.id, repo.TOTAL_BUDGET, 20000);
    repo.setBudget(u.id, 'อาหาร', 4000); // แก้ = แทนค่าเดิม
    spend(u, 1000, 'อาหาร');
    spend(u, 900, 'เดินทาง');
    spend(u, 300, 'ช้อปปิ้ง'); // ไม่มีงบหมวดนี้ แต่นับในงบรวม
    const s = repo.budgetStatus(u.id, time.now().month);
    assert.deepEqual(s.total, { amount: 20000, spent: 2200, left: 17800, pct: 11 });
    assert.deepEqual(s.items.map((i) => [i.category, i.amount, i.spent, i.pct]), [['เดินทาง', 1000, 900, 90], ['อาหาร', 4000, 1000, 25]]);
    repo.setBudget(u.id, 'เดินทาง', 0);
    assert.deepEqual(repo.listBudgets(u.id).map((b) => b.category).sort(), ['', 'อาหาร']);
  });

  test('งบใช้ซ้ำทุกเดือน: เดือนก่อนคิดจากรายจ่ายของเดือนก่อน', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 1000);
    const last = time.prevMonth(time.now().month);
    spend(u, 700, 'อาหาร', `${last}-15`);
    assert.equal(repo.budgetStatus(u.id, last).items[0].spent, 700);
    assert.equal(repo.budgetStatus(u.id, time.now().month).items[0].spent, 0);
  });

  test('ไม่ปนกันระหว่างผู้ใช้ และลบผู้ใช้แล้วงบหายด้วย', () => {
    const a = newUser();
    const b = newUser();
    repo.setBudget(a.id, 'อาหาร', 100);
    spend(b, 999, 'อาหาร');
    assert.deepEqual(repo.listBudgets(b.id), []);
    assert.equal(repo.budgetStatus(a.id, time.now().month).items[0].spent, 0);
    repo.deleteUser(a.id);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM budgets WHERE user_id = ?').get(a.id).c, 0);
  });
});

describe('เตือนเมื่อใช้ถึง 80% / เกินงบ', () => {
  test('ข้าม 80% → เตือนครั้งเดียว (85% → 90% ไม่เตือนซ้ำ)', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 1000);
    assert.deepEqual(budget.budgetAlerts(u.id, [spend(u, 700)]), []);
    assert.deepEqual(budget.budgetAlerts(u.id, [spend(u, 150)]), ['⚠️ อาหารเดือนนี้ใช้ไป 85% ของงบ (เหลือ 150 บาท)']);
    assert.deepEqual(budget.budgetAlerts(u.id, [spend(u, 50)]), []);
  });

  test('ใช้ครบพอดี / เกินงบ → บอกทุกครั้งที่จดเพิ่มในหมวดนั้น', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 1000);
    spend(u, 900);
    assert.deepEqual(budget.budgetAlerts(u.id, [spend(u, 100)]), ['🔴 อาหารเดือนนี้ใช้ครบงบ 1,000 บาทแล้ว']);
    assert.deepEqual(budget.budgetAlerts(u.id, [spend(u, 60)]), ['🔴 อาหารเดือนนี้เกินงบแล้ว 60 บาท (ใช้ 1,060 จากงบ 1,000)']);
    assert.match(budget.budgetAlerts(u.id, [spend(u, 40)])[0], /เกินงบแล้ว 100 บาท/);
  });

  test('จากต่ำกว่า 80% ทีเดียวเกินงบ → บอกเกินงบอย่างเดียว', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 1000);
    const a = budget.budgetAlerts(u.id, [spend(u, 1500)]);
    assert.equal(a.length, 1);
    assert.match(a[0], /เกินงบแล้ว 500 บาท/);
  });

  test('งบรวม: นับทุกหมวด / หมวดที่ไม่มีงบไม่เตือน / รายรับไม่นับ', () => {
    const u = newUser();
    repo.setBudget(u.id, repo.TOTAL_BUDGET, 1000);
    spend(u, 500, 'เดินทาง');
    assert.deepEqual(budget.budgetAlerts(u.id, [spend(u, 300, 'ช้อปปิ้ง')]), ['⚠️ รายจ่ายรวมเดือนนี้ใช้ไป 80% ของงบ (เหลือ 200 บาท)']);
    const income = repo.addTx(u.id, { type: 'income', amount: 99999, category: 'รายรับ', note: '', date: today() });
    assert.deepEqual(budget.budgetAlerts(u.id, [income]), []);
  });

  test('ไม่ได้ตั้งงบ → ไม่มีอะไรเตือน', () => {
    const u = newUser();
    assert.deepEqual(budget.budgetAlerts(u.id, [spend(u, 99999)]), []);
  });

  test('จดย้อนหลังเดือนก่อน → บอกชื่อเดือนนั้น ไม่ใช่ "เดือนนี้"', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 100);
    const last = time.prevMonth(time.now().month);
    const [a] = budget.budgetAlerts(u.id, [spend(u, 150, 'อาหาร', `${last}-10`)]);
    assert.match(a, new RegExp(`อาหารเดือน ${time.thaiDate(last, { month: 'short' }).replace(/\./g, '\\.')}เกินงบ`));
  });
});

describe('API /api/budgets', () => {
  test('ต้องล็อกอิน', async () => {
    assert.equal((await api(srv.base, 'GET', '/api/budgets')).status, 401);
  });

  test('ตั้งหลายหมวดพร้อมกัน แล้วอ่านสถานะ', async () => {
    const r = await api(srv.base, 'PUT', '/api/budgets', { auth: ADMIN, body: { budgets: { '': 20000, 'อาหาร': 5000, 'เดินทาง': '' } } });
    assert.equal(r.status, 200);
    assert.equal(r.body.total.amount, 20000);
    assert.deepEqual(r.body.items.map((i) => i.category), ['อาหาร']);
    const g = await api(srv.base, 'GET', `/api/budgets?month=${time.now().month}`, { auth: ADMIN });
    assert.equal(g.body.items[0].amount, 5000);
    // null = ลบ
    await api(srv.base, 'PUT', '/api/budgets', { auth: ADMIN, body: { budgets: { 'อาหาร': null } } });
    assert.deepEqual((await api(srv.base, 'GET', '/api/budgets', { auth: ADMIN })).body.items, []);
  });

  test('ค่าที่ไม่ถูกต้อง → 400 และไม่บันทึกอะไรเลย', async () => {
    for (const budgets of [{ 'รายรับ': 100 }, { 'หมวดปลอม': 100 }, { 'อาหาร': -5 }, { 'อาหาร': 'abc' }, { 'อาหาร': 1e9 }, {}, { 'อาหาร': 100, 'x': 1 }]) {
      const r = await api(srv.base, 'PUT', '/api/budgets', { auth: ADMIN, body: { budgets } });
      assert.equal(r.status, 400, JSON.stringify(budgets));
    }
    assert.ok(!(await api(srv.base, 'GET', '/api/budgets', { auth: ADMIN })).body.items.some((i) => i.category === 'อาหาร'));
    assert.equal((await api(srv.base, 'GET', '/api/budgets?month=2026-13x', { auth: ADMIN })).status, 400);
  });

  test('บันทึกรายการจากเว็บ → ผลมีข้อความเตือนงบ', async () => {
    await api(srv.base, 'PUT', '/api/budgets', { auth: ADMIN, body: { budgets: { 'เดินทาง': 100 } } });
    const quick = await api(srv.base, 'POST', '/api/quick', { auth: ADMIN, body: { text: 'แท็กซี่ 90' } });
    assert.equal(quick.status, 201);
    assert.deepEqual(quick.body.budget_alerts, ['⚠️ เดินทางเดือนนี้ใช้ไป 90% ของงบ (เหลือ 10 บาท)']);
    const full = await api(srv.base, 'POST', '/api/transactions', {
      auth: ADMIN, body: { type: 'expense', amount: 20, category: 'เดินทาง', note: 'รถเมล์', date: today() },
    });
    assert.match(full.body.budget_alerts[0], /เกินงบแล้ว 10 บาท/);
    const ok = await api(srv.base, 'POST', '/api/quick', { auth: ADMIN, body: { text: 'ข้าว 10' } });
    assert.deepEqual(ok.body.budget_alerts, []);
  });
});

describe('คำสั่ง LINE', () => {
  test('งบ (ยังไม่ตั้ง) → บอกวิธีตั้ง', () => {
    assert.match(textOf(bot.handleText(newUser(), 'งบ')), /ยังไม่ได้ตั้งงบ[\s\S]*ตั้งงบ อาหาร 5000/);
  });

  test('ตั้งงบ หมวด / ตั้งงบ รวม / ชื่อหมวดย่อ / ดูงบ', () => {
    const u = newUser();
    spend(u, 2500, 'อาหาร');
    assert.match(textOf(bot.handleText(u, 'ตั้งงบ อาหาร 5,000')), /ตั้งงบอาหาร 5,000 บาท\/เดือนแล้ว[\s\S]*50%[\s\S]*เหลือ 2,500/);
    assert.match(textOf(bot.handleText(u, 'ตั้งงบ 20000')), /ตั้งงบรวม 20,000/);
    assert.match(textOf(bot.handleText(u, 'ตั้งงบ ช้อป 3000 บาท')), /ตั้งงบช้อปปิ้ง 3,000/);
    const r = bot.handleText(u, 'งบ');
    assert.match(r.text, /รายจ่ายรวม[\s\S]*อาหาร[\s\S]*▓▓▓▓▓░░░░░ 50%/);
    assert.equal(repo.listBudgets(u.id).length, 3);
    assert.equal(repo.recentTx(u.id, 100).length, 1); // ไม่มีคำสั่งไหนถูกจดเป็นรายการ
  });

  test('หมวดที่ไม่มี / รายรับ / รูปแบบผิด → บอกวิธีใช้', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'ตั้งงบ หมวดปลอม 500')), /ไม่รู้จักหมวด/);
    assert.match(textOf(bot.handleText(u, 'ตั้งงบ รายรับ 500')), /ไม่รู้จักหมวด/);
    assert.match(textOf(bot.handleText(u, 'ตั้งงบ อาหาร')), /รูปแบบ/);
    assert.deepEqual(repo.listBudgets(u.id), []);
  });

  test('ลบงบ อาหาร → ลบงบ ไม่ใช่ลบรายการ', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 100);
    repo.setBudget(u.id, repo.TOTAL_BUDGET, 100);
    spend(u, 50, 'อาหาร');
    assert.match(textOf(bot.handleText(u, 'ลบงบ อาหาร')), /ลบงบอาหารแล้ว/);
    assert.match(textOf(bot.handleText(u, 'ลบงบรวม')), /ลบงบรวมแล้ว/);
    assert.deepEqual(repo.listBudgets(u.id), []);
    assert.equal(repo.recentTx(u.id, 10).length, 1);
    assert.match(textOf(bot.handleText(u, 'ลบงบ อาหาร')), /ยังไม่ได้ตั้งงบนี้/);
  });

  test('จดรายจ่ายใน LINE → เตือนในข้อความตอบกลับ (จดทีละรายการ / หลายบรรทัด / จ่ายบิล)', () => {
    const u = newUser();
    repo.setBudget(u.id, 'อาหาร', 100);
    assert.doesNotMatch(bot.handleText(u, 'ข้าว 50').text, /งบ/);
    assert.match(bot.handleText(u, 'ข้าว 35').text, /⚠️ อาหารเดือนนี้ใช้ไป 85% ของงบ/);
    assert.match(bot.handleText(u, 'กาแฟ 30\nน้ำ 10').text, /🔴 อาหารเดือนนี้เกินงบแล้ว 25 บาท/);
    repo.setBudget(u.id, 'บิลและที่พัก', 500);
    repo.addBill(u.id, { name: 'ค่าเน็ต', amount: 599, due_day: 5 });
    assert.match(textOf(bot.handleText(u, 'จ่าย ค่าเน็ต')), /บิลและที่พักเดือนนี้เกินงบแล้ว 99 บาท/);
  });

  test('จดเมื่อวาน → ตอบวันที่แบบไทย ไม่ใช่ YYYY-MM-DD', () => {
    const r = bot.handleText(newUser(), 'เมื่อวาน ข้าว 60');
    assert.ok(r.text.includes(`(${time.shortDate(time.now(-1).date)})`), r.text);
    assert.doesNotMatch(r.text, /\d{4}-\d{2}-\d{2}/);
  });
});
