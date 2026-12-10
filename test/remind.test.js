// เทสต์ตั้งค่ารายคน: คำสั่งใน LINE, เวลาแจ้งเตือนของแต่ละคน และเนื้อหาข้อความแจ้งเตือน
// ไม่ส่ง LINE จริง (ไม่มี access token) และไม่แตะฐานข้อมูลจริง
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, removeDir } from './helpers.js';

let dir, repo, bot;
before(async () => {
  dir = tempDir();
  process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
  process.env.BACKUP_DIR = `${dir}/backups`;
  process.env.REMIND_HOUR = '9'; // ค่าเริ่มต้นของระบบ = 09:00
  delete process.env.WEB_PASSWORD;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  delete process.env.LINE_OWNER_ID;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
});
after(() => {
  repo?.db.close();
  removeDir(dir);
});

let seq = 0;
function newUser(extra = {}) {
  seq += 1;
  const u = repo.createUser({ name: `ทดสอบ${seq}`, username: `remind${seq}`, password: 'test-pass-123' });
  repo.linkLine(u.id, `U${String(seq).padStart(32, '0')}`);
  repo.updateRemindSettings(u.id, extra);
  return repo.getUser(u.id);
}
const fresh = (u) => repo.getUser(u.id);
const say = (u, text) => {
  const r = bot.handleText(fresh(u), text);
  return typeof r === 'string' ? r : r.text;
};

/** วันเวลาจำลอง (ใช้แทน now()) */
function at(date, hour = 10) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return { date, month: date.slice(0, 7), day: Number(date.slice(8, 10)), hour, weekday, time: `${hour}:00:00`, stamp: `${date} ${hour}:00:00` };
}

describe('คำสั่งตั้งค่าใน LINE', () => {
  test('"แจ้งเตือน" แสดงค่าปัจจุบันพร้อมวิธีเปลี่ยน', () => {
    const u = newUser();
    const r = bot.handleText(u, 'แจ้งเตือน');
    assert.match(r.text, /แจ้งเตือน: เปิด/);
    assert.match(r.text, /09:00 น\. \(ค่าเริ่มต้น\)/);
    assert.match(r.text, /ก่อนครบกำหนด 3 วัน/);
    assert.ok(r.quick.some((q) => q.text === 'ปิดแจ้งเตือน'));
  });

  test('ปิด/เปิดแจ้งเตือน', () => {
    const u = newUser();
    assert.match(say(u, 'ปิดแจ้งเตือน'), /ปิดแจ้งเตือนแล้ว/);
    assert.equal(fresh(u).remind_enabled, 0);
    assert.match(say(u, 'เปิดการแจ้งเตือน'), /เปิดแจ้งเตือนแล้ว/);
    assert.equal(fresh(u).remind_enabled, 1);
  });

  test('ตั้งเวลา: รับได้หลายแบบ และเปิดแจ้งเตือนให้ด้วย', () => {
    const u = newUser({ remind_enabled: false });
    for (const [text, hour] of [['แจ้งเตือน 8', 8], ['แจ้งเตือน 20:00', 20], ['เตือนตอน 7 โมง', 7], ['แจ้งเตือน 0', 0]]) {
      assert.match(say(u, text), /จะแจ้งเตือนตอน/, text);
      assert.equal(fresh(u).remind_hour, hour, text);
      assert.equal(fresh(u).remind_enabled, 1);
    }
  });

  test('ตั้งเวลาผิด → บอกวิธีที่ถูก ไม่เปลี่ยนค่า และไม่จดเป็นรายจ่าย', () => {
    const u = newUser({ remind_hour: 8 });
    for (const text of ['แจ้งเตือน 25', 'แจ้งเตือน 8:30']) {
      assert.match(say(u, text), /0–23|ทีละชั่วโมง/, text);
    }
    assert.equal(fresh(u).remind_hour, 8);
    assert.equal(repo.listAllTx(u.id).length, 0);
  });

  test('เตือนบิลล่วงหน้า 0–7 วัน', () => {
    const u = newUser();
    assert.match(say(u, 'เตือนบิล 5'), /ก่อนครบกำหนด 5 วัน/);
    assert.equal(fresh(u).bill_days_before, 5);
    assert.match(say(u, 'เตือนบิลล่วงหน้า 0 วัน'), /วันครบกำหนด/);
    assert.equal(fresh(u).bill_days_before, 0);
    assert.match(say(u, 'เตือนบิล 9'), /0–7/);
    assert.equal(fresh(u).bill_days_before, 0);
  });

  test('เปิด/ปิดสรุปรายสัปดาห์และรายเดือน', () => {
    const u = newUser();
    say(u, 'เปิดสรุปรายสัปดาห์');
    say(u, 'ปิดสรุปรายเดือน');
    assert.equal(fresh(u).weekly_summary, 1);
    assert.equal(fresh(u).monthly_summary, 0);
    say(u, 'ปิดสรุปรายอาทิตย์');
    assert.equal(fresh(u).weekly_summary, 0);
  });

  test('เปลี่ยนชื่อ', () => {
    const u = newUser();
    assert.match(say(u, 'เปลี่ยนชื่อ  สมใจ   ใจดี '), /"สมใจ ใจดี"/);
    assert.equal(fresh(u).name, 'สมใจ ใจดี');
    assert.match(say(u, 'เปลี่ยนชื่อ'), /ตามด้วยชื่อใหม่/);
    assert.match(say(u, `เปลี่ยนชื่อ ${'ก'.repeat(51)}`), /ไม่เกิน 50/);
    assert.equal(fresh(u).name, 'สมใจ ใจดี');
  });

  test('ตั้งค่าของคนหนึ่งไม่กระทบอีกคน', () => {
    const a = newUser();
    const b = newUser();
    say(a, 'แจ้งเตือน 6');
    say(a, 'ปิดสรุปรายเดือน');
    assert.equal(fresh(b).remind_hour, null);
    assert.equal(fresh(b).monthly_summary, 1);
  });

  test('เพิ่มบิลบอกจำนวนวันตามค่าที่ตั้ง', () => {
    const u = newUser({ bill_days_before: 5 });
    assert.match(say(u, 'เพิ่มบิล ค่าเน็ต 599 วันที่ 5 รายเดือน ไม่มีกำหนด'), /ล่วงหน้า 5 วัน/);
    repo.updateRemindSettings(u.id, { remind_enabled: false });
    assert.match(say(u, 'เพิ่มบิล ค่าน้ำ 200 วันที่ 10 รายเดือน ไม่มีกำหนด'), /ปิดอยู่/);
  });
});

describe('เวลาแจ้งเตือนรายคน (remindDue)', () => {
  test('ไม่ได้ตั้งเวลา → ใช้ REMIND_HOUR ของระบบ', () => {
    const u = newUser();
    assert.equal(bot.remindDue(u, at('2026-12-02', 8)), false);
    assert.equal(bot.remindDue(u, at('2026-12-02', 9)), true);
  });

  test('ตั้งเวลาเอง → ใช้ของตัวเอง', () => {
    const early = newUser({ remind_hour: 6 });
    const late = newUser({ remind_hour: 20 });
    const n = at('2026-12-02', 10);
    assert.equal(bot.remindDue(early, n), true);
    assert.equal(bot.remindDue(late, n), false);
    assert.equal(bot.remindDue(late, at('2026-12-02', 20)), true);
  });

  test('ปิดแจ้งเตือน / ยังไม่เชื่อม LINE / วันนี้ส่งไปแล้ว → ไม่ส่ง', () => {
    const n = at('2026-12-02', 12);
    assert.equal(bot.remindDue(newUser({ remind_enabled: false }), n), false);
    const noLine = newUser();
    repo.unlinkLine(noLine.id);
    assert.equal(bot.remindDue(fresh(noLine), n), false);
    const sent = newUser();
    repo.setLastRemind(sent.id, n.date);
    assert.equal(bot.remindDue(fresh(sent), n), false);
    assert.equal(bot.remindDue(fresh(sent), at('2026-12-03', 12)), true);
  });
});

describe('เนื้อหาแจ้งเตือน (buildDailyReminder)', () => {
  test('เตือนบิลตามจำนวนวันที่ตั้ง', () => {
    const u = newUser();
    repo.addBill(u.id, { name: 'ค่าเน็ต', amount: 599, due_day: 7 });
    const n = at('2026-12-02'); // อีก 5 วันครบกำหนด
    assert.equal(bot.buildDailyReminder(fresh(u), n), null); // ค่าเริ่มต้น 3 วัน
    repo.updateRemindSettings(u.id, { bill_days_before: 5 });
    assert.match(bot.buildDailyReminder(fresh(u), n).text, /ค่าเน็ต/);
  });

  test('บิลเลยกำหนดยังเตือนเสมอ แม้ตั้งไว้ 0 วัน', () => {
    const u = newUser({ bill_days_before: 0 });
    repo.addBill(u.id, { name: 'ค่าไฟ', amount: 800, due_day: 1 });
    assert.match(bot.buildDailyReminder(fresh(u), at('2026-12-02')).text, /ค่าไฟ.*เลยกำหนด 1 วัน/);
  });

  test('สรุปรายเดือนวันที่ 1 ส่งเฉพาะคนที่เปิดไว้', () => {
    const on = newUser();
    const off = newUser({ monthly_summary: false });
    for (const u of [on, off]) repo.addTx(u.id, { type: 'expense', amount: 120, category: 'อาหาร', note: 'ข้าว', date: '2026-11-15' });
    const n = at('2026-12-01');
    assert.match(bot.buildDailyReminder(fresh(on), n).text, /สรุป พฤศจิกายน/);
    assert.equal(bot.buildDailyReminder(fresh(off), n), null);
  });

  test('สรุปรายสัปดาห์: วันจันทร์ ของสัปดาห์ก่อน (จันทร์–อาทิตย์) เฉพาะคนที่เปิดไว้', () => {
    const u = newUser({ weekly_summary: true });
    const add = (date, amount, category = 'อาหาร', type = 'expense') =>
      repo.addTx(u.id, { type, amount, category, note: '', date });
    add('2026-11-23', 100);              // จันทร์ต้นสัปดาห์ → นับ
    add('2026-11-29', 250, 'เดินทาง');   // อาทิตย์ท้ายสัปดาห์ → นับ
    add('2026-11-22', 9999);             // ก่อนช่วง → ไม่นับ
    add('2026-11-30', 7777);             // วันจันทร์ที่ส่ง → ไม่นับ
    add('2026-11-25', 5000, 'รายรับ', 'income');

    const monday = at('2026-11-30');
    assert.equal(monday.weekday, 1);
    const text = bot.buildDailyReminder(fresh(u), monday).text;
    assert.match(text, /สรุปสัปดาห์ที่แล้ว/);
    assert.match(text, /รายจ่าย  350 /);
    assert.match(text, /รายรับ   5,000/);
    assert.match(text, /เดินทาง 250/);
    assert.doesNotMatch(text, /9,999|7,777/);

    // วันอังคาร (ซึ่งตรงกับวันที่ 1): มีสรุปรายเดือน แต่ไม่มีสรุปรายสัปดาห์
    const tuesday = bot.buildDailyReminder(fresh(u), at('2026-12-01')).text;
    assert.match(tuesday, /สรุป พฤศจิกายน/);
    assert.doesNotMatch(tuesday, /สรุปสัปดาห์/);
  });

  test('สรุปรายสัปดาห์: ปิดไว้ หรือสัปดาห์ก่อนไม่มีรายการ → ไม่ส่ง', () => {
    const off = newUser();
    repo.addTx(off.id, { type: 'expense', amount: 50, category: 'อาหาร', note: '', date: '2026-11-24' });
    assert.equal(bot.buildDailyReminder(fresh(off), at('2026-11-30')), null);
    const empty = newUser({ weekly_summary: true });
    assert.equal(bot.buildDailyReminder(fresh(empty), at('2026-11-30')), null);
  });

  test('บิล + สรุปรวมเป็นข้อความเดียว (push ครั้งเดียว)', () => {
    const u = newUser({ weekly_summary: true });
    repo.addBill(u.id, { name: 'ค่าเช่า', amount: 5000, due_day: 1 });
    repo.addTx(u.id, { type: 'expense', amount: 80, category: 'อาหาร', note: '', date: '2026-11-25' });
    const msg = bot.buildDailyReminder(fresh(u), at('2026-11-30'));
    assert.match(msg.text, /ค่าเช่า[\s\S]*────────[\s\S]*สรุปสัปดาห์ที่แล้ว/);
  });
});
