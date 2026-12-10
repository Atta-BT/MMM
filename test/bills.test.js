// บิลครบวงจร (PLAN 1.6): ความถี่ รายเดือน/รายปี/ทุก N เดือน, แก้บิล, ยกเลิกจ่าย (ลบรายจ่ายด้วย),
// ประวัติการจ่าย, บิลยอดไม่คงที่ (LINE ถามยอด), ข้อมูลแยกรายผู้ใช้
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api } from './helpers.js';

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
const newUser = () => repo.createUser({ name: 'B', username: `bill${++seq}`, password: PASS });
const call = (u, method, p, body) => api(srv.base, method, p, { auth: { username: u.username, password: PASS }, body });
const textOf = (r) => (typeof r === 'string' ? r : r.text);
/** วันที่สมมติ แบบเดียวกับ now() */
const at = (date, extra = {}) => ({ date, month: date.slice(0, 7), day: Number(date.slice(8)), weekday: 3, hour: 9, ...extra });
const bill = (o) => ({ id: 1, name: 'x', amount: 100, due_day: 15, freq_months: 1, start_month: null, variable: 0, last_paid_month: null, ...o });

describe('รอบของบิล (billStatus)', () => {
  test('รายเดือน: รอบ = เดือนนี้ จ่ายแล้วเมื่อ last_paid_month = เดือนนี้', () => {
    const s = repo.billStatus(bill({ last_paid_month: '2026-11' }), at('2026-12-10'));
    assert.equal(s.due_month, '2026-12');
    assert.equal(s.this_month, true);
    assert.equal(s.paid, false);
    assert.equal(s.daysLeft, 5);
    assert.equal(repo.billStatus(bill({ last_paid_month: '2026-12' }), at('2026-12-10')).paid, true);
  });

  test('รายปี: รอบถัดไปข้ามปี ไม่นับเป็นบิลเดือนนี้ daysLeft นับข้ามเดือน', () => {
    const s = repo.billStatus(bill({ freq_months: 12, start_month: '2025-03' }), at('2026-12-10'));
    assert.equal(s.due_month, '2027-03');
    assert.equal(s.due_date, '2027-03-15');
    assert.equal(s.this_month, false);
    assert.equal(s.daysLeft, 95);
  });

  test('ทุก 2 เดือน: เดือนที่ไม่ใช่รอบ → รอบถัดไป, เดือนที่เป็นรอบ → เดือนนี้', () => {
    const b = bill({ freq_months: 2, start_month: '2026-11' });
    assert.equal(repo.billStatus(b, at('2026-12-10')).due_month, '2027-01');
    assert.equal(repo.billStatus(b, at('2027-01-03')).due_month, '2027-01');
    assert.equal(repo.billStatus(b, at('2026-11-30')).due_month, '2026-11');
  });

  test('start_month ในอนาคต = รอบแรกคือเดือนนั้น', () => {
    assert.equal(repo.billStatus(bill({ freq_months: 6, start_month: '2027-05' }), at('2026-12-10')).due_month, '2027-05');
  });

  test('วันที่ 31 ในเดือนสั้น = สิ้นเดือน', () => {
    const s = repo.billStatus(bill({ due_day: 31, freq_months: 12, start_month: '2027-02' }), at('2027-02-01'));
    assert.equal(s.due_date, '2027-02-28');
    assert.equal(s.dueDay, 28);
  });

  test('จ่ายล่วงหน้า (last_paid_month = รอบถัดไป) นับว่าจ่ายแล้ว', () => {
    const s = repo.billStatus(bill({ freq_months: 12, start_month: '2027-03', last_paid_month: '2027-03' }), at('2026-12-10'));
    assert.equal(s.paid, true);
  });
});

describe('จ่าย / ยกเลิกจ่าย / ประวัติ (db.js)', () => {
  test('จ่ายแล้วรายจ่ายผูกกับบิลและรอบ ยกเลิกจ่าย = ลบรายจ่ายนั้น บิลกลับเป็นยังไม่จ่าย', () => {
    const u = newUser();
    const b = repo.addBill(u.id, { name: 'ค่าเน็ต', amount: 599, due_day: 5 });
    const tx = repo.payBill(u.id, b, 650);
    assert.equal(tx.bill_id, b.id);
    assert.equal(tx.bill_month, time.now().month);
    assert.equal(tx.amount, 650);
    assert.equal(repo.billStatus(repo.getBill(u.id, b.id)).paid, true);

    const r = repo.unpayBill(u.id, repo.getBill(u.id, b.id));
    assert.equal(r.tx.id, tx.id);
    assert.equal(repo.getTx(u.id, tx.id), undefined);
    assert.equal(repo.billStatus(r.bill).paid, false);
    assert.equal(repo.unpayBill(u.id, r.bill), null, 'ยังไม่จ่าย ยกเลิกซ้ำไม่ได้');
  });

  test('ลบรายจ่ายของบิลจากที่อื่น → บิลกลับเป็นยังไม่จ่าย, กู้คืน (เลิกทำ) → จ่ายแล้วอีกครั้ง', () => {
    const u = newUser();
    const b = repo.addBill(u.id, { name: 'ค่าไฟ', amount: 1200, due_day: 20 });
    const tx = repo.payBill(u.id, b);
    const row = repo.getTx(u.id, tx.id);
    repo.deleteTx(u.id, tx.id);
    assert.equal(repo.billStatus(repo.getBill(u.id, b.id)).paid, false);
    repo.restoreTx(u.id, row);
    assert.equal(repo.billStatus(repo.getBill(u.id, b.id)).paid, true);
  });

  test('บิลที่จ่ายก่อนมีระบบผูกรายการ: ยกเลิกจ่ายได้ (ไม่มีรายการให้ลบ)', () => {
    const u = newUser();
    const b = repo.addBill(u.id, { name: 'ค่าน้ำ', amount: 300, due_day: 10 });
    repo.db.prepare('UPDATE bills SET last_paid_month = ? WHERE id = ?').run(time.now().month, b.id);
    const r = repo.unpayBill(u.id, repo.getBill(u.id, b.id));
    assert.equal(r.tx, null);
    assert.equal(repo.billStatus(r.bill).paid, false);
  });

  test('ประวัติ: รอบล่าสุดก่อน เฉพาะบิลนั้นของผู้ใช้คนนั้น ไม่เกินที่ขอ', () => {
    const u = newUser();
    const other = newUser();
    const b = repo.addBill(u.id, { name: 'ค่าไฟ', amount: 1000, due_day: 20 });
    const ins = repo.db.prepare(
      `INSERT INTO transactions (user_id, type, amount, category, note, date, created_at, source, bill_id, bill_month)
       VALUES (?, 'expense', ?, 'บิลและที่พัก', 'ค่าไฟ', ?, '2026-01-01 00:00:00', 'bill', ?, ?)`
    );
    for (let i = 1; i <= 14; i++) {
      const m = `2025-${String(((i - 1) % 12) + 1).padStart(2, '0')}`;
      ins.run(u.id, 1000 + i, `${i > 12 ? '2026' : '2025'}${m.slice(4)}-20`, b.id, i > 12 ? `2026${m.slice(4)}` : m);
    }
    ins.run(other.id, 9999, '2026-02-20', b.id, '2026-02'); // ของคนอื่น (บิล id ตรงกัน) ต้องไม่ติดมา
    const h = repo.billHistory(u.id, b.id, 12);
    assert.equal(h.length, 12);
    assert.equal(h[0].bill_month, '2026-02');
    assert.ok(h.every((t) => t.amount !== 9999));
  });

  test('แก้บิลเฉพาะช่องที่ส่งมา และความถี่ 1 = ไม่มี start_month', () => {
    const u = newUser();
    const b = repo.addBill(u.id, { name: 'ประกัน', amount: 18000, due_day: 1, freq_months: 12, start_month: '2027-06' });
    assert.equal(repo.updateBill(u.id, b.id, { amount: 19000 }).start_month, '2027-06');
    const m = repo.updateBill(u.id, b.id, { freq_months: 1 });
    assert.equal(m.freq_months, 1);
    assert.equal(m.start_month, null);
    assert.equal(m.amount, 19000);
    assert.equal(repo.updateBill(newUser().id, b.id, { amount: 1 }), null, 'แก้บิลของคนอื่นไม่ได้');
  });
});

describe('API', () => {
  test('เพิ่มบิลรายปี ได้สถานะรอบถัดไป, ค่าผิด → 400 ภาษาไทย', async () => {
    const u = newUser();
    const r = await call(u, 'POST', '/api/bills', { name: 'ภาษีรถ', amount: 1500, due_day: 15, freq_months: 12, start_month: '2030-03', variable: false });
    assert.equal(r.status, 201);
    assert.equal(r.body.freq_months, 12);
    assert.equal(r.body.due_month, '2030-03');
    assert.equal(r.body.this_month, false);
    for (const bad of [
      { freq_months: 0 }, { freq_months: 2 }, { freq_months: 6 }, { freq_months: 25 }, { freq_months: 1.5 }, { times: 0 }, { times: 121 }, { times: '3' }, { start_month: '2027-13' }, { start_month: 'มีนา' }, { variable: 'yes' },
      { amount: -5 }, { due_day: 32 }, { name: '' }, { name: 'ก'.repeat(51) },
    ]) {
      const res = await call(u, 'POST', '/api/bills', { name: 'ค่าเน็ต', amount: 599, due_day: 5, ...bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.match(res.body.error, /[ก-๙]/);
    }
  });

  test('จำนวนงวด: จ่ายครบแล้วจ่ายต่อไม่ได้ (400) และนับงวดที่จ่ายแล้ว', async () => {
    const u = newUser();
    const b = (await call(u, 'POST', '/api/bills', { name: 'ผ่อนโทรศัพท์', amount: 1200, due_day: 5, freq_months: 1, times: 1 })).body;
    assert.equal(b.times, 1);
    assert.equal(b.paid_count, 0);
    const pay = await call(u, 'POST', `/api/bills/${b.id}/pay`, {});
    assert.equal(pay.body.bill.done, true);
    assert.equal(pay.body.bill.paid_count, 1);
    const prev = time.prevMonth(time.now().month);
    repo.db.prepare('UPDATE transactions SET bill_month = ? WHERE bill_id = ?').run(prev, b.id);
    repo.db.prepare('UPDATE bills SET last_paid_month = ? WHERE id = ?').run(prev, b.id);
    const again = await call(u, 'POST', `/api/bills/${b.id}/pay`, {});
    assert.equal(again.status, 400);
    assert.match(again.body.error, /จ่ายครบ 1 งวดแล้ว/);
    const more = await call(u, 'PATCH', `/api/bills/${b.id}`, { times: null });
    assert.equal(more.body.times, null);
    assert.equal(more.body.done, false);
  });

  test('แก้บิล (PATCH) เฉพาะช่องที่ส่ง ของคนอื่น → 404', async () => {
    const u = newUser();
    const other = newUser();
    const b = (await call(u, 'POST', '/api/bills', { name: 'ค่าไฟ', amount: 1000, due_day: 20 })).body;
    const r = await call(u, 'PATCH', `/api/bills/${b.id}`, { amount: 1300, variable: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.amount, 1300);
    assert.equal(r.body.variable, true);
    assert.equal(r.body.name, 'ค่าไฟ');
    assert.equal((await call(other, 'PATCH', `/api/bills/${b.id}`, { amount: 1 })).status, 404);
    assert.equal(repo.getBill(u.id, b.id).amount, 1300);
  });

  test('ยกเลิกจ่าย: ลบรายจ่าย / ยังไม่จ่าย → 400 / ของคนอื่น → 404', async () => {
    const u = newUser();
    const other = newUser();
    const b = (await call(u, 'POST', '/api/bills', { name: 'ค่าเน็ต', amount: 599, due_day: 5 })).body;
    assert.equal((await call(u, 'POST', `/api/bills/${b.id}/unpay`, {})).status, 400);
    const pay = await call(u, 'POST', `/api/bills/${b.id}/pay`, { amount: 599 });
    assert.equal(pay.status, 201);
    assert.equal(pay.body.bill.paid, true);
    assert.equal((await call(other, 'POST', `/api/bills/${b.id}/unpay`, {})).status, 404);
    const r = await call(u, 'POST', `/api/bills/${b.id}/unpay`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.deleted_tx.id, pay.body.id);
    assert.equal(r.body.bill.paid, false);
    assert.equal(repo.getTx(u.id, pay.body.id), undefined);
  });

  test('ประวัติ: มีค่าเฉลี่ย ของคนอื่น → 404', async () => {
    const u = newUser();
    const b = (await call(u, 'POST', '/api/bills', { name: 'ค่าน้ำ', amount: 300, due_day: 10 })).body;
    await call(u, 'POST', `/api/bills/${b.id}/pay`, { amount: 280 });
    const h = await call(u, 'GET', `/api/bills/${b.id}/history`);
    assert.equal(h.status, 200);
    assert.equal(h.body.payments.length, 1);
    assert.equal(h.body.average, 280);
    assert.equal((await call(newUser(), 'GET', `/api/bills/${b.id}/history`)).status, 404);
  });

  test('จ่ายเข้ากระเป๋าของคนอื่นไม่ได้', async () => {
    const u = newUser();
    const other = newUser();
    const acc = repo.listAccounts(other.id)[0];
    const b = (await call(u, 'POST', '/api/bills', { name: 'ค่าเน็ต', amount: 599, due_day: 5 })).body;
    const r = await call(u, 'POST', `/api/bills/${b.id}/pay`, { account_id: acc.id });
    assert.equal(r.status, 400);
    assert.equal(repo.billStatus(repo.getBill(u.id, b.id)).paid, false);
  });
});

describe('LINE', () => {
  const quickData = (r) => (r.quick || []).map((q) => q.data || q.text);

  test('เพิ่มบิลไม่บอกความถี่ → ถามรายเดือน/รายปี (ไม่เดาให้) → ถามจำนวนงวด → สร้าง', () => {
    const u = newUser();
    const q1 = bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5');
    assert.match(q1.text, /จ่ายแบบไหนครับ/);
    assert.deepEqual(quickData(q1), ['nbfreq:1', 'nbfreq:12', 'nbcancel']);
    assert.equal(repo.listBills(u.id).length, 0, 'ยังไม่สร้างจนกว่าจะเลือก');
    const q2 = bot.handlePostback(u, 'nbfreq:1');
    assert.match(q2.text, /ต้องจ่ายกี่เดือนครับ/);
    assert.equal(quickData(q2)[0], 'nbtimes:0', 'ไม่มีกำหนดเป็นปุ่มแรก');
    const done = bot.handlePostback(u, 'nbtimes:0');
    assert.match(done.text, /เพิ่มบิล "ค่าเน็ต" 599 บาท\nรายเดือน ทุกวันที่ 5 · ไม่มีกำหนด/);
    const b = repo.listBills(u.id)[0];
    assert.equal(b.freq_months, 1);
    assert.equal(b.times, null);
    assert.match(textOf(bot.handlePostback(u, 'nbtimes:0')), /หมดเวลา/, 'กดซ้ำไม่สร้างบิลซ้ำ');
    assert.equal(repo.listBills(u.id).length, 1);
  });

  test('รายปี: ถามเดือน (12 ปุ่ม + ยกเลิก) แล้วพิมพ์จำนวนปีเองได้', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ประกันรถ 18000 วันที่ 1');
    const q = bot.handlePostback(u, 'nbfreq:12');
    assert.match(q.text, /ครบกำหนดเดือนไหนครับ/);
    assert.equal(q.quick.length, 13);
    assert.match(bot.handleText(u, 'มิ.ย.').text, /ต้องจ่ายกี่ปีครับ/);
    assert.match(textOf(bot.handleText(u, '3')), /รายปี \(ครั้งถัดไป 1 มิ\.ย\..*\) · จ่าย 3 ปี/);
    const b = repo.listBills(u.id)[0];
    assert.equal(b.freq_months, 12);
    assert.equal(b.times, 3);
    assert.equal(b.start_month.slice(5), '06');
    assert.ok(b.start_month >= time.now().month);
  });

  test('พิมพ์ครบในข้อความเดียว ไม่ต้องถาม: รายเดือน 10 เดือน / รายปี มีเดือน 3 ปี / รายเดือน 2 ปี = 24 งวด', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'เพิ่มบิล ผ่อนโทรศัพท์ 1,200 วันที่ 5 รายเดือน 10 เดือน')), /เพิ่มบิล "ผ่อนโทรศัพท์"[\s\S]*จ่าย 10 เดือน/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มบิล ประกันรถ 18000 วันที่ 1 มิ.ย. รายปี 3 ปี')), /จ่าย 3 ปี/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มบิล ผ่อนรถ 8500 วันที่ 1 รายเดือน 2 ปี')), /จ่าย 24 เดือน/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มบิล ภาษีรถ 1500 วันที่ 15/3 รายปี ไม่มีกำหนด')), /ไม่มีกำหนด/);
    const byName = Object.fromEntries(repo.listBills(u.id).map((b) => [b.name, b]));
    assert.equal(byName['ผ่อนโทรศัพท์'].times, 10);
    assert.equal(byName['ประกันรถ'].times, 3);
    assert.equal(byName['ประกันรถ'].start_month.slice(5), '06');
    assert.equal(byName['ผ่อนรถ'].times, 24);
    assert.equal(byName['ภาษีรถ'].start_month.slice(5), '03');
    assert.equal(byName['ภาษีรถ'].times, null);
  });

  test('ระบุเดือนแต่ไม่บอกความถี่ → ยังถาม ไม่เดาว่าเป็นรายปี / บอกจำนวนปีก่อนเลือกความถี่ได้', () => {
    const u = newUser();
    assert.match(bot.handleText(u, 'เพิ่มบิล ประกัน 9000 วันที่ 1 มิ.ย. 3 ปี').text, /จ่ายแบบไหนครับ/);
    const r = bot.handlePostback(u, 'nbfreq:12'); // มีเดือนและจำนวนแล้ว → สร้างเลย
    assert.match(textOf(r), /จ่าย 3 ปี/);
    assert.equal(repo.listBills(u.id)[0].times, 3);
  });

  test('ระหว่างถาม: ยกเลิก / พิมพ์อย่างอื่น → เลิกเพิ่มบิล ทำตามที่พิมพ์ / รายปีนับเป็นเดือนไม่ลงตัว → บอก', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5');
    assert.match(textOf(bot.handleText(u, 'ยกเลิก')), /ไม่เพิ่มบิล/);
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5');
    assert.match(bot.handleText(u, 'ข้าว 60').text, /บันทึกรายจ่าย 60 บาท/);
    assert.match(textOf(bot.handlePostback(u, 'nbfreq:1')), /หมดเวลา/);
    assert.equal(repo.listBills(u.id).length, 0);
    assert.match(textOf(bot.handleText(u, 'เพิ่มบิล ประกัน 9000 วันที่ 1 มิ.ย. รายปี 18 เดือน')), /นับจำนวนเป็นปี/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 ฟหกด')), /อ่าน "ฟหกด" ไม่ออก/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มบิล ค่าเน็ต')), /รูปแบบ/);
    assert.equal(repo.listBills(u.id).length, 0);
  });

  test('จ่ายครบทุกงวด → ไม่ให้จ่ายต่อ ไม่อยู่ในยอดค้าง ไม่เตือน / เพิ่มงวดแล้วจ่ายต่อได้', () => {
    const u = { ...newUser(), bill_days_before: 7 };
    bot.handleText(u, 'เพิ่มบิล ผ่อนโทรศัพท์ 1200 วันที่ 5 รายเดือน 1 งวด');
    const r = bot.handleText(u, 'จ่าย ผ่อนโทรศัพท์');
    assert.match(r.text, /ครบ 1 งวดแล้ว ไม่ต้องจ่ายอีก/);
    const st = repo.billStatus(repo.listBills(u.id)[0]);
    assert.equal(st.done, true);
    assert.equal(st.remaining, 0);
    // เดือนหน้า: ไม่เตือน ไม่มีปุ่มจ่าย
    const next = time.addMonths(time.now().month, 1);
    assert.equal(bot.buildDailyReminder(u, at(`${next}-04`)), null);
    // จำลองว่าเป็นเดือนใหม่: งวดที่จ่ายไปย้ายไปเป็นของเดือนก่อน
    const prev = time.prevMonth(time.now().month);
    repo.db.prepare('UPDATE transactions SET bill_month = ? WHERE user_id = ? AND bill_id IS NOT NULL').run(prev, u.id);
    repo.db.prepare('UPDATE bills SET last_paid_month = ? WHERE user_id = ?').run(prev, u.id);
    assert.match(bot.handleText(u, 'จ่าย ผ่อนโทรศัพท์').text, /จ่ายครบ 1 งวดแล้วครับ/);
    assert.match(bot.handleText(u, 'บิล').text, /🏁 ผ่อนโทรศัพท์ จ่ายครบ 1 งวดแล้ว/);
    assert.match(textOf(bot.handleText(u, 'แก้บิล ผ่อนโทรศัพท์ 2 งวด')), /1 งวด → 2 งวด \(จ่ายแล้ว 1\)/);
    assert.match(bot.handleText(u, 'จ่าย ผ่อนโทรศัพท์').text, /ครบ 2 งวดแล้ว/);
  });

  test('แก้บิลจำนวนงวด / ไม่มีกำหนด', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ผ่อนรถ 8500 วันที่ 1 รายเดือน 48 เดือน');
    assert.match(textOf(bot.handleText(u, 'แก้บิล ผ่อนรถ 60 งวด')), /48 งวด → 60 งวด/);
    assert.match(textOf(bot.handleText(u, 'แก้บิล ผ่อนรถ ไม่มีกำหนด')), /60 งวด → ไม่มีกำหนด/);
    assert.equal(repo.listBills(u.id)[0].times, null);
  });

  test('จ่าย → ปุ่มยกเลิกจ่าย กดแล้วลบรายจ่าย จ่ายซ้ำโดยไม่ใส่ยอด → บอกว่าจ่ายแล้ว', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 รายเดือน ไม่มีกำหนด');
    const b = repo.listBills(u.id)[0];
    const r = bot.handleText(u, 'จ่าย ค่าเน็ต');
    assert.match(r.text, /จ่าย ค่าเน็ต 599 บาท บันทึกแล้ว/);
    assert.match(r.text, /บิลเดือนนี้จ่ายครบแล้ว/);
    assert.ok(quickData(r).includes(`billundo:${b.id}`));
    const tx = repo.lastTx(u.id);
    assert.equal(tx.bill_id, b.id);

    const again = bot.handleText(u, 'จ่าย ค่าเน็ต');
    assert.match(again.text, /จ่ายแล้วรอบนี้/);
    assert.equal(repo.lastTx(u.id).id, tx.id, 'ไม่จดซ้ำ');

    const undo = bot.handlePostback(u, `billundo:${b.id}`);
    assert.match(undo.text, /ยกเลิกจ่าย "ค่าเน็ต" แล้ว\nลบรายจ่าย 599 บาท/);
    assert.equal(repo.getTx(u.id, tx.id), undefined);
    assert.match(textOf(bot.handlePostback(u, `billundo:${b.id}`)), /ยังไม่ได้จ่ายรอบนี้/);
  });

  test('พิมพ์ "ยกเลิกจ่าย ค่าเน็ต" ได้ / ปุ่มยกเลิกจ่ายของบิลคนอื่นใช้ไม่ได้', () => {
    const u = newUser();
    const other = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 รายเดือน ไม่มีกำหนด');
    bot.handleText(u, 'จ่าย ค่าเน็ต');
    const b = repo.listBills(u.id)[0];
    assert.match(textOf(bot.handlePostback(other, `billundo:${b.id}`)), /ถูกลบไปแล้ว/);
    assert.equal(repo.billStatus(repo.getBill(u.id, b.id)).paid, true);
    assert.match(textOf(bot.handleText(u, 'ยกเลิกจ่าย ค่าเน็ต')), /ยกเลิกจ่าย "ค่าเน็ต" แล้ว/);
    assert.equal(repo.billStatus(repo.getBill(u.id, b.id)).paid, false);
  });

  test('ลบรายจ่ายของบิลด้วยคำสั่ง "ลบ" → บิลกลับเป็นยังไม่จ่าย', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 รายเดือน ไม่มีกำหนด');
    bot.handleText(u, 'จ่าย ค่าเน็ต');
    bot.handleText(u, 'ลบ');
    assert.equal(repo.billStatus(repo.listBills(u.id)[0]).paid, false);
  });

  test('บิลยอดไม่คงที่: จ่ายไม่ใส่ยอด → ถาม, พิมพ์ยอด → จ่ายด้วยยอดนั้น', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าไฟ 1000 วันที่ 20 รายเดือน ไม่มีกำหนด');
    const b = repo.listBills(u.id)[0];
    repo.updateBill(u.id, b.id, { variable: true });
    const ask = bot.handleText(u, 'จ่าย ค่าไฟ');
    assert.match(ask.text, /ค่าไฟ รอบนี้เท่าไรครับ/);
    assert.equal(repo.recentTx(u.id, 5).length, 0);
    assert.ok(quickData(ask).includes('จ่าย ค่าไฟ 1000'), 'ปุ่มลัดยอดประมาณ');
    const r = bot.handleText(u, '1,250');
    assert.match(r.text, /จ่าย ค่าไฟ 1,250 บาท บันทึกแล้ว/);
    assert.equal(repo.lastTx(u.id).amount, 1250);
    assert.equal(repo.lastTx(u.id).bill_id, b.id);
  });

  test('บิลยอดไม่คงที่: ระหว่างรอยอด พิมพ์คำสั่งอื่น → เลิกรอ ไม่จ่าย / ใส่ยอดมาเลย → ไม่ถาม', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าไฟ 1000 วันที่ 20 รายเดือน ไม่มีกำหนด');
    const b = repo.listBills(u.id)[0];
    repo.updateBill(u.id, b.id, { variable: true });
    bot.handleText(u, 'จ่าย ค่าไฟ');
    assert.match(textOf(bot.handleText(u, 'วันนี้')), /วันนี้/);
    assert.equal(repo.billStatus(repo.getBill(u.id, b.id)).paid, false);
    bot.handleText(u, 'จ่าย ค่าไฟ');
    assert.match(textOf(bot.handleText(u, 'ยกเลิก')), /ยังไม่บันทึก/);
    assert.match(bot.handleText(u, 'จ่าย ค่าไฟ 1180').text, /1,180 บาท บันทึกแล้ว/);
  });

  test('"บิล ค่าไฟ" = ประวัติ, "บิล 500" (ไม่มีบิลชื่อนี้) ยังจดเป็นรายการได้', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าไฟ 1000 วันที่ 20 รายเดือน ไม่มีกำหนด');
    bot.handleText(u, 'จ่าย ค่าไฟ 1180');
    const h = bot.handleText(u, 'บิล ค่าไฟ');
    assert.match(h.text, /🧾 ค่าไฟ 1,000 บาท\nรายเดือน วันที่ 20 · ไม่มีกำหนด/);
    assert.match(h.text, /จ่ายย้อนหลัง\n• .+ 1,180/);
    assert.ok(quickData(h).some((d) => d.startsWith('billundo:')));
    assert.match(bot.handleText(u, 'บิล 500').text, /บันทึกรายจ่าย 500 บาท/);
  });

  test('แก้บิล: ยอด / วันที่ / ไม่ไปแก้รายการรับจ่าย', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 รายเดือน ไม่มีกำหนด');
    bot.handleText(u, 'ข้าว 60');
    assert.match(textOf(bot.handleText(u, 'แก้บิล ค่าเน็ต 650')), /599 → 650 บาท/);
    assert.match(textOf(bot.handleText(u, 'แก้บิล ค่าเน็ต วันที่ 10')), /วันที่ 5 → 10/);
    assert.match(textOf(bot.handleText(u, 'แก้บิล')), /แก้บิลใน LINE/);
    assert.match(textOf(bot.handleText(u, 'แก้บิล ไม่มีบิลนี้ 100')), /ไม่เจอบิล/);
    const b = repo.listBills(u.id)[0];
    assert.equal(b.amount, 650);
    assert.equal(b.due_day, 10);
    assert.equal(repo.lastTx(u.id).amount, 60, 'รายการข้าวไม่ถูกแก้');
  });

  test('"บิล": รายปีที่ยังไม่ถึงอยู่ในรอบถัดไป ไม่นับในยอดค้างจ่ายเดือนนี้', () => {
    const u = newUser();
    bot.handleText(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 รายเดือน ไม่มีกำหนด');
    const next = time.addMonths(time.now().month, 2);
    repo.addBill(u.id, { name: 'ภาษีรถ', amount: 1500, due_day: 15, freq_months: 12, start_month: next });
    const r = bot.handleText(u, 'บิล');
    assert.match(r.text, /ยังไม่จ่ายรวม 599 บาท/);
    assert.match(r.text, /📅 บิลรอบถัดไป\n⚪ ภาษีรถ 1,500 · ครบ .+ \(รายปี\)/);
  });

  test('แจ้งเตือน: บิลรายปีเตือนก่อนครบกำหนดข้ามเดือนได้ บิลที่ยังไม่ถึงรอบไม่เตือน', () => {
    const u = { ...newUser(), bill_days_before: 3 };
    repo.addBill(u.id, { name: 'ภาษีรถ', amount: 1500, due_day: 2, freq_months: 12, start_month: '2027-01' });
    repo.addBill(u.id, { name: 'ประกัน', amount: 9000, due_day: 2, freq_months: 12, start_month: '2027-06' });
    const r = bot.buildDailyReminder(u, at('2026-12-30'));
    assert.match(textOf(r), /ภาษีรถ/);
    assert.doesNotMatch(textOf(r), /ประกัน/);
    assert.equal(bot.buildDailyReminder(u, at('2026-12-20')), null);
  });
});
