// คำสั่งดูข้อมูลใน LINE (PLAN 3.5): เดือน 11 / สัปดาห์นี้ / ค้นหา กาแฟ
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, removeDir } from './helpers.js';

let dir, repo, bot, time;
before(async () => {
  dir = tempDir();
  process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
  delete process.env.WEB_PASSWORD;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
  time = await import('../src/time.js');
});
after(() => {
  repo?.db.close();
  removeDir(dir);
});

let seq = 0;
const newUser = () => repo.createUser({ name: 'U', username: `cmd${++seq}`, password: 'pass-12345' });
const textOf = (r) => (typeof r === 'string' ? r : r.text);
const add = (u, date, amount, note, category = 'อาหาร', type = 'expense') => repo.addTx(u.id, { type, amount, category, note, date });

describe('parseMonthArg', () => {
  const n = { month: '2026-12', date: '2026-12-08' };
  const cases = {
    '11': '2026-11', '12': '2026-12', '1': '2026-01', '01': '2026-01',
    '11/2568': '2025-11', '11/68': '2025-11', '11-2025': '2025-11', '3 2569': '2026-03',
    'พ.ย.': '2026-11', 'พย': '2026-11', 'พฤศจิกายน': '2026-11', 'พฤศจิกา 68': '2025-11', 'ธ.ค. 2568': '2025-12',
    'นี้': '2026-12', 'ที่แล้ว': '2026-11',
  };
  for (const [arg, want] of Object.entries(cases)) {
    test(`"${arg}" → ${want}`, () => assert.equal(bot.parseMonthArg(arg, n), want));
  }

  test('เดือนที่ยังไม่ถึงในปีนี้ = ปีก่อน', () => {
    assert.equal(bot.parseMonthArg('11', { month: '2026-03' }), '2025-11');
    assert.equal(bot.parseMonthArg('3', { month: '2026-03' }), '2026-03');
  });

  test('อ่านไม่ออก / อนาคต / ไม่มีจริง → null', () => {
    for (const arg of ['13', '0', 'ละ 500', 'abc', '1/2570', '12/2027', '5/1999', '']) {
      assert.equal(bot.parseMonthArg(arg, n), null, arg);
    }
  });
});

describe('เดือน 11', () => {
  let u;
  before(() => {
    u = newUser();
    const last = time.prevMonth(time.now().month);
    add(u, `${last}-10`, 120, 'ข้าว');
    add(u, `${last}-11`, 30000, 'เงินเดือน', 'รายรับ', 'income');
  });

  test('ได้การ์ดสรุปเดือนนั้น ไม่จดเป็นรายจ่าย', () => {
    const last = time.prevMonth(time.now().month);
    const count = repo.recentTx(u.id, 100).length;
    const r = bot.handleText(u, `เดือน ${Number(last.slice(5))}`);
    assert.ok(r.flex, 'ควรเป็นการ์ด');
    assert.match(r.text, new RegExp(time.monthLabel(last)));
    assert.match(r.text, /รายจ่าย\s+120/);
    assert.equal(repo.recentTx(u.id, 100).length, count);
  });

  test('"สรุปเดือน 11" และ "เดือนที่แล้ว" ใช้ได้เหมือนกัน', () => {
    const last = time.prevMonth(time.now().month);
    for (const cmd of [`สรุปเดือน ${Number(last.slice(5))}`, 'เดือนที่แล้ว', `เดือน${Number(last.slice(5))}`]) {
      assert.match(textOf(bot.handleText(u, cmd)), new RegExp(time.monthLabel(last)), cmd);
    }
  });

  test('เดือนที่ไม่มีรายการ → บอกว่ายังไม่มี', () => {
    assert.match(textOf(bot.handleText(u, 'เดือน 1/2560')), /มกราคม 2560: ยังไม่มีรายการ/);
  });

  test('เดือนที่ใช้ไม่ได้ → บอกวิธีพิมพ์ ไม่จดเป็นรายการ', () => {
    const count = repo.recentTx(u.id, 100).length;
    assert.match(textOf(bot.handleText(u, 'เดือน 13')), /เดือนที่ผ่านมาแล้ว/);
    assert.equal(repo.recentTx(u.id, 100).length, count);
  });

  test('ข้อความที่ขึ้นต้นว่า "เดือน" แต่ไม่ใช่คำสั่ง → จดรายการตามปกติ', () => {
    const r = bot.handleText(u, 'เดือนละ 500');
    assert.match(r.text, /บันทึกรายจ่าย 500/);
  });
});

describe('สัปดาห์นี้ / สัปดาห์ที่แล้ว', () => {
  let u, today, monday;
  before(() => {
    u = newUser();
    today = time.now().date;
    monday = time.addDays(today, -((time.weekday(today) + 6) % 7));
    add(u, monday, 100, 'ข้าววันจันทร์');
    add(u, today, 50, 'กาแฟวันนี้', 'อาหาร');
    add(u, today, 1000, 'โบนัส', 'รายรับ', 'income');
    add(u, time.addDays(monday, -1), 777, 'อาทิตย์ก่อน', 'เดินทาง'); // วันอาทิตย์ของสัปดาห์ที่แล้ว
    add(u, time.addDays(monday, -7), 222, 'จันทร์ก่อน');
    add(u, time.addDays(monday, -8), 9999, 'เก่ากว่า'); // ก่อนสัปดาห์ที่แล้ว
  });

  test('สัปดาห์นี้: จันทร์ถึงวันนี้ แยกรายวัน ไม่รวมสัปดาห์ก่อน', () => {
    const r = bot.handleText(u, 'สัปดาห์นี้');
    assert.match(r.text, /รายจ่าย  150 /); // จันทร์ 100 + วันนี้ 50 (ถ้าวันนี้เป็นวันจันทร์ก็เป็นวันเดียวกัน)
    assert.match(r.text, /รายรับ   1,000/);
    assert.doesNotMatch(r.text, /777|9,999|222/);
    const dayLines = r.text.split('\n').filter((l) => /^[•▸] /.test(l));
    assert.equal(dayLines.length, (time.weekday(today) + 6) % 7 + 1); // จันทร์..วันนี้
    assert.ok(dayLines.at(-1).startsWith('▸ '), 'วันนี้มีเครื่องหมาย ▸');
    assert.ok(r.quick.some((q) => q.text === 'สัปดาห์ที่แล้ว'));
  });

  test('สัปดาห์ที่แล้ว: จันทร์–อาทิตย์ครบ 7 วัน', () => {
    for (const cmd of ['สัปดาห์ที่แล้ว', 'อาทิตย์ที่แล้ว', 'สรุปสัปดาห์ก่อน']) {
      const r = bot.handleText(u, cmd);
      assert.match(r.text, /สัปดาห์ที่แล้ว/, cmd);
      assert.match(r.text, /รายจ่าย  999 /, cmd); // 777 + 222
      assert.doesNotMatch(r.text, /9,999|กาแฟ/, cmd);
      assert.equal(r.text.split('\n').filter((l) => /^• /.test(l)).length, 7, cmd);
    }
  });

  test('"อาทิตย์นี้" ใช้ได้เหมือน "สัปดาห์นี้" และไม่มีรายการ → บอกว่ายังไม่มี', () => {
    assert.match(bot.handleText(u, 'อาทิตย์นี้').text, /สัปดาห์นี้/);
    assert.match(textOf(bot.handleText(newUser(), 'สัปดาห์นี้')), /ยังไม่มีรายการ/);
  });
});

describe('ค้นหา', () => {
  let u, other;
  before(() => {
    u = newUser();
    other = newUser();
    const today = time.now().date;
    for (let i = 0; i < 12; i++) add(u, time.addDays(today, -i), 50 + i, `กาแฟ ${i}`);
    add(u, today, 300, 'ข้าวมันไก่');
    add(u, today, 5000, 'ขายของ', 'รายรับ', 'income');
    add(other, today, 999, 'กาแฟของคนอื่น');
  });

  test('เจอหลายรายการ: บอกจำนวนและยอดรวมทั้งหมด แสดง 10 รายการล่าสุด', () => {
    const r = bot.handleText(u, 'ค้นหา กาแฟ');
    assert.match(r.text, /"กาแฟ" เจอ 12 รายการ/);
    assert.match(r.text, /จ่ายรวม 666 บาท/); // 50+51+...+61
    assert.equal(r.text.split('\n').filter((l) => l.startsWith('• ')).length, 10);
    assert.match(r.text, /กาแฟ 0 50/); // ใหม่สุดก่อน
    assert.doesNotMatch(r.text, /กาแฟ 11 61/);
    assert.match(r.text, /แสดง 10 รายการล่าสุด/);
    assert.doesNotMatch(r.text, /คนอื่น|999/); // ไม่เห็นข้อมูลของคนอื่น
  });

  test('ปุ่มใต้ผลค้นหา = แก้รายการที่เจอ', () => {
    const r = bot.handleText(u, 'ค้นหา ข้าวมันไก่');
    const tx = repo.searchTx(u.id, { q: 'ข้าวมันไก่' })[0];
    assert.equal(r.quick[0].data, `edit:${tx.id}`);
    assert.match(bot.handlePostback(u, r.quick[0].data).text, /แก้ไขรายการ/);
  });

  test('ค้นหาตามหมวด และรายรับแสดงยอดรับ', () => {
    assert.match(bot.handleText(u, 'ค้นหา รายรับ').text, /รับรวม 5,000 บาท/);
  });

  test('ไม่เจอ / ไม่ใส่คำ / ไม่จดเป็นรายการ', () => {
    const count = repo.recentTx(u.id, 100).length;
    assert.match(textOf(bot.handleText(u, 'ค้นหา ไม่มีคำนี้แน่นอน')), /ไม่เจอรายการที่มี/);
    assert.match(textOf(bot.handleText(u, 'ค้นหา')), /ตามด้วยคำที่จะหา/);
    assert.match(textOf(bot.handleText(u, 'ค้นหา 100')), /ไม่เจอ/); // ไม่ใช่การจด "ค้นหา" 100 บาท
    assert.match(textOf(bot.handleText(u, 'ค้นหา 50%_')), /ไม่เจอ/); // % _ เป็นตัวอักษรธรรมดา
    assert.equal(repo.recentTx(u.id, 100).length, count);
  });
});

test('กำลังแก้ชื่อรายการอยู่ แล้วพิมพ์คำสั่งดูข้อมูล → เลิกแก้ ทำตามคำสั่ง', () => {
  const u = newUser();
  bot.handleText(u, 'ข้าว 60');
  const tx = repo.lastTx(u.id);
  for (const cmd of ['สัปดาห์นี้', 'ค้นหา ข้าว', 'เดือน 1']) {
    bot.handlePostback(u, `ask:${tx.id}:note`);
    bot.handleText(u, cmd);
    assert.equal(repo.getTx(u.id, tx.id).note, 'ข้าว', cmd);
  }
});

test('วิธีใช้มีคำสั่งใหม่', () => {
  const help = textOf(bot.handleText(newUser(), 'ช่วย'));
  for (const s of ['เดือน 11', 'สัปดาห์นี้', 'ค้นหา กาแฟ']) assert.ok(help.includes(s), s);
});

describe('คำที่คนพิมพ์จริงตอนทดสอบ LINE', () => {
  let u;
  before(() => {
    u = newUser();
    const last = time.prevMonth(time.now().month);
    add(u, `${last}-10`, 120, 'ข้าว');
    add(u, time.now(-1).date, 45, 'กาแฟเมื่อวาน');
  });

  test('"สรุป 11" / "สรุป พ.ย." = สรุปเดือนนั้น ไม่จดเป็นรายจ่าย', () => {
    const last = time.prevMonth(time.now().month);
    const mo = Number(last.slice(5));
    const short = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'][mo - 1];
    const count = repo.recentTx(u.id, 100).length;
    for (const cmd of [`สรุป ${mo}`, `สรุป${mo}`, `สรุป ${short}`, `สรุป ${mo}/${Number(last.slice(0, 4)) + 543}`]) {
      assert.match(textOf(bot.handleText(u, cmd)), new RegExp(time.monthLabel(last)), cmd);
    }
    assert.match(textOf(bot.handleText(u, 'สรุป 13')), /เดือนที่ผ่านมาแล้ว/);
    assert.match(textOf(bot.handleText(u, 'สรุป 500')), /ดูสรุปเดือนไหน/);
    assert.equal(repo.recentTx(u.id, 100).length, count);
  });

  test('"สรุปสัปดาห์" ยังเป็นสรุปสัปดาห์ และ "สัปดาห์" เฉยๆ = สัปดาห์นี้', () => {
    assert.match(bot.handleText(u, 'สรุปสัปดาห์นี้').text, /สัปดาห์นี้/);
    assert.match(bot.handleText(u, 'สัปดาห์').text, /สัปดาห์นี้/);
  });

  test('"เมื่อวาน" เฉยๆ = รายการเมื่อวาน (ไม่ใช่ไม่เข้าใจ)', () => {
    const r = bot.handleText(u, 'เมื่อวาน');
    assert.match(r.text, /^📅 เมื่อวาน \(/);
    assert.match(r.text, /กาแฟเมื่อวาน/);
    assert.equal(r.flex.header.contents[0].text, '📅 เมื่อวาน');
    assert.match(textOf(bot.handleText(u, 'เมื่อวานซืน')), /เมื่อวานซืน .*ไม่มีรายการ/);
    assert.match(textOf(bot.handleText(u, 'รายการวันนี้')), /วันนี้/);
  });

  test('"เมื่อวาน ข้าว 60" ยังจดย้อนหลังได้', () => {
    assert.match(bot.handleText(u, 'เมื่อวาน ข้าว 60').text, /บันทึกรายจ่าย 60 บาท \(/);
  });

  test('คำอื่นที่คนพิมพ์บ่อย', () => {
    for (const cmd of ['เมนู', 'ช่วยเหลือ']) assert.match(textOf(bot.handleText(u, cmd)), /วิธีจด/, cmd);
    for (const cmd of ['ยอด', 'คงเหลือ', 'ยอดคงเหลือ', 'เงินเหลือ']) assert.match(textOf(bot.handleText(u, cmd)), /กระเป๋าเงิน/, cmd);
    for (const cmd of ['เก็บ', 'เก็บเงิน']) assert.match(textOf(bot.handleText(u, cmd)), /เป้าหมายการออม/, cmd);
  });

  test('กำลังแก้ชื่อรายการ แล้วพิมพ์ "เมื่อวาน" → เลิกแก้ ดูรายการเมื่อวาน', () => {
    bot.handleText(u, 'ข้าว 70');
    const tx = repo.lastTx(u.id);
    bot.handlePostback(u, `ask:${tx.id}:note`);
    assert.match(bot.handleText(u, 'เมื่อวาน').text, /📅 เมื่อวาน/);
    assert.equal(repo.getTx(u.id, tx.id).note, 'ข้าว');
  });
});

describe('จดเงินเข้าแล้วกลายเป็นรายจ่าย (เจอจริงใน LINE 2026-12-09)', () => {
  test('"เข้าธนาคารกรุงไทย + 500" จดเป็นรายรับ', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'เข้าธนาคารกรุงไทย + 500')), /บันทึกรายรับ 500 บาท/);
    const tx = repo.lastTx(u.id);
    assert.equal(tx.type, 'income');
    assert.equal(tx.category, 'รายรับ');
  });

  test('ปุ่ม ↔️ ในเมนูแก้ไข สลับรายจ่าย ⇄ รายรับ', () => {
    const u = newUser();
    bot.handleText(u, 'ค่าจ้างข้าวกล่อง 300'); // มีคำว่า "ค่าจ้าง" เลยเป็นรายรับ
    const tx = repo.lastTx(u.id);
    assert.equal(tx.type, 'income');

    const toExpense = bot.handlePostback(u, `edit:${tx.id}`).quick.find((q) => q.data?.startsWith('settype:'));
    assert.equal(toExpense.data, `settype:${tx.id}:expense`);
    assert.match(textOf(bot.handlePostback(u, toExpense.data)), /รายรับ → รายจ่าย/);
    let now = repo.getTx(u.id, tx.id);
    assert.equal(now.type, 'expense');
    assert.equal(now.category, 'อาหาร'); // ออกจากหมวดรายรับ เดาจากชื่อ

    const toIncome = bot.handlePostback(u, `edit:${tx.id}`).quick.find((q) => q.data?.startsWith('settype:'));
    assert.equal(toIncome.data, `settype:${tx.id}:income`);
    bot.handlePostback(u, toIncome.data);
    now = repo.getTx(u.id, tx.id);
    assert.equal(now.type, 'income');
    assert.equal(now.category, 'รายรับ');
  });

  test('ปุ่มของคนอื่น / ค่าแปลก ใช้ไม่ได้', () => {
    const a = newUser();
    const b = newUser();
    bot.handleText(a, 'ข้าว 60');
    const tx = repo.lastTx(a.id);
    assert.match(textOf(bot.handlePostback(b, `settype:${tx.id}:income`)), /ไม่พบรายการ/);
    assert.match(textOf(bot.handlePostback(a, `settype:${tx.id}:x`)), /ใช้ไม่ได้/);
    assert.equal(repo.getTx(a.id, tx.id).type, 'expense');
  });
});
