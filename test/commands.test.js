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

test('วิธีใช้มีคำสั่งใหม่ (หัวข้อดูข้อมูล และ ช่วย ทั้งหมด)', () => {
  const u = newUser();
  for (const cmd of ['ช่วย ดู', 'ช่วย ทั้งหมด']) {
    const help = textOf(bot.handleText(u, cmd));
    for (const s of ['เดือน 11', 'สัปดาห์นี้', 'ค้นหา กาแฟ']) assert.ok(help.includes(s), `${cmd}: ${s}`);
  }
});

describe('วิธีใช้แยกหัวข้อ', () => {
  test('"ช่วย" สั้น มีปุ่มทุกหัวข้อ และทุกปุ่มเปิดหัวข้อได้จริง', () => {
    const u = newUser();
    const home = bot.handleText(u, 'ช่วย');
    assert.ok(home.text.split('\n').length <= 12, 'หน้าแรกต้องสั้น');
    assert.ok(home.quick.length >= 9 && home.quick.length <= 13);
    for (const q of home.quick) {
      const r = bot.handleText(u, q.text);
      assert.doesNotMatch(textOf(r), /ไม่มีหัวข้อ|ไม่เข้าใจ/, q.text);
      // ข้อจำกัดของ LINE: ปุ่มไม่เกิน 13 ป้ายไม่เกิน 20 ตัวอักษร
      const items = bot.toMessage(r).quickReply.items;
      assert.ok(items.length <= 13, q.text);
      for (const { action } of [...items, ...bot.toMessage(home).quickReply.items]) {
        assert.ok(Array.from(action.label).length <= 20, `ป้ายยาวเกิน 20: ${action.label}`);
      }
    }
  });

  test('หัวข้อมีปุ่มลองใช้ และปุ่มกลับไปหัวข้ออื่น', () => {
    const r = bot.handleText(newUser(), 'ช่วย งบ');
    assert.match(r.text, /ตั้งงบ อาหาร 5000/);
    const texts = r.quick.map((q) => q.text);
    assert.ok(texts.includes('งบ'));
    assert.ok(texts.includes('ช่วย'));
  });

  test('หัวข้อที่ไม่มี → บอกและให้เลือกใหม่ ไม่จดเป็นรายการ', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'ช่วย หุ้น')), /ไม่มีหัวข้อ "หุ้น"/);
    assert.match(textOf(bot.handleText(u, 'ช่วย 500')), /ไม่มีหัวข้อ/);
    assert.equal(repo.recentTx(u.id, 5).length, 0);
  });

  test('กำลังแก้รายการอยู่ แล้วพิมพ์ "ช่วย งบ" → เลิกแก้ ไม่เอาไปเป็นชื่อรายการ', () => {
    const u = newUser();
    bot.handleText(u, 'ข้าว 60');
    const tx = repo.lastTx(u.id);
    bot.handlePostback(u, `ask:${tx.id}:note`);
    assert.match(bot.handleText(u, 'ช่วย งบ').text, /งบประมาณ/);
    assert.equal(repo.getTx(u.id, tx.id).note, 'ข้าว');
  });
});

describe('คำตอบหลังจด / อ่านไม่ออก / ปุ่มไปต่อ', () => {
  test('รายจ่ายบอกยอดวันนี้และเดือนนี้ รายรับบอกรับเดือนนี้ (ไม่ใช่ "วันนี้ใช้ไป")', () => {
    const u = newUser();
    add(u, time.now().month + '-01', 1000, 'ของเก่า');
    assert.match(bot.handleText(u, 'ข้าว 60').text, /วันนี้ใช้ไป [\d,]+ บาท · เดือนนี้ [\d,]+ บาท/);
    const inc = bot.handleText(u, 'เงินเดือน 30000').text;
    assert.match(inc, /เดือนนี้รับแล้ว 30,000 บาท/);
    assert.doesNotMatch(inc, /วันนี้ใช้ไป/);
  });

  test('เดาหมวดไม่ได้ → บอกวิธีแก้หมวด, ใส่ # เอง → ไม่บอก', () => {
    const u = newUser();
    assert.match(bot.handleText(u, 'ของขวัญแม่ 500').text, /หมวดไม่ตรง/);
    assert.doesNotMatch(bot.handleText(u, 'ข้าว 60').text, /หมวดไม่ตรง/);
    assert.doesNotMatch(bot.handleText(u, 'ของขวัญแม่ 500 #อื่นๆ').text, /หมวดไม่ตรง/);
  });

  test('ลืมใส่จำนวน → ถามว่าลืมไหม, คำอื่น → บอกวิธีจด ทั้งคู่มีปุ่มไปต่อ', () => {
    const u = newUser();
    const forgot = bot.handleText(u, 'กาแฟ');
    assert.match(forgot.text, /^ไม่เข้าใจ.*ลืมใส่จำนวนเงิน/);
    assert.match(forgot.text, /"กาแฟ 60"/);
    const other = bot.handleText(u, 'สวัสดี');
    assert.match(other.text, /^ไม่เข้าใจ/);
    assert.doesNotMatch(other.text, /ลืมใส่/);
    for (const r of [forgot, other]) assert.ok(r.quick.some((q) => q.text === 'ช่วย จด'));
  });

  test('สรุปเดือนมีปุ่มเดือนก่อนหน้าที่กดแล้วดูได้จริง เดือนว่างไม่มีปุ่มย้อนต่อ', () => {
    const u = newUser();
    bot.handleText(u, 'ข้าว 60');
    const r = bot.handleText(u, 'สรุป');
    const back = r.quick.find((q) => q.label.startsWith('◀️'));
    const prev = time.prevMonth(time.now().month);
    const res = bot.handleText(u, back.text);
    assert.match(textOf(res), new RegExp(time.monthLabel(prev)));
    assert.ok(!res.quick.some((q) => q.label.startsWith('◀️')));
    assert.ok(res.quick.some((q) => q.text === 'สรุป'), 'มีปุ่มกลับเดือนนี้');
  });

  test('วันนี้มีปุ่มไปเมื่อวาน/สัปดาห์/สรุป แต่ไม่มีปุ่มวันนี้ซ้ำ', () => {
    const u = newUser();
    bot.handleText(u, 'ข้าว 60');
    const texts = bot.handleText(u, 'วันนี้').quick.map((q) => q.text);
    assert.ok(texts.includes('เมื่อวาน') && texts.includes('สัปดาห์นี้') && texts.includes('สรุป'));
    assert.ok(!texts.includes('วันนี้'));
  });

  test('หน้าว่าง (บิล งบ เป้า ประจำ) มีปุ่มวิธีใช้ของเรื่องนั้น', () => {
    const u = newUser();
    for (const [cmd, topic] of [['บิล', 'ช่วย บิล'], ['งบ', 'ช่วย งบ'], ['เป้า', 'ช่วย เป้า'], ['ประจำ', 'ช่วย ประจำ'], ['กระเป๋า', 'ช่วย กระเป๋า']]) {
      const r = bot.handleText(u, cmd);
      assert.ok(r.quick?.some((q) => q.text === topic), cmd);
    }
  });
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
    for (const cmd of ['เมนู', 'ช่วยเหลือ']) assert.match(textOf(bot.handleText(u, cmd)), /วิธีใช้/, cmd);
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
