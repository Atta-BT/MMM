// ปุ่มใต้ข้อความใน LINE (PLAN 3.1): จดแล้วได้ปุ่ม แก้ไข/ลบ, เมนูแก้ไข, เปลี่ยนหมวด/วันที่/จำนวน, ลบ
// ปุ่มเป็น postback: ข้อมูลในปุ่มผู้ใช้ปลอมได้ ต้องแตะได้เฉพาะรายการของตัวเอง
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, removeDir } from './helpers.js';

let dir, repo, bot, time, cats;
let alice, bob;
before(async () => {
  dir = tempDir();
  process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
  delete process.env.WEB_PASSWORD;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
  time = await import('../src/time.js');
  cats = await import('../src/categories.js');
  alice = repo.createUser({ name: 'Alice', username: 'alice', password: 'pass-alice' });
  bob = repo.createUser({ name: 'Bob', username: 'bob', password: 'pass-bob' });
});
after(() => {
  repo?.db.close();
  removeDir(dir);
});

const btn = (msg, label) => msg.quick.find((q) => q.label.includes(label));
const press = (user, msg, label) => {
  const b = btn(msg, label);
  assert.ok(b, `ไม่มีปุ่ม "${label}" ใน: ${msg.quick.map((q) => q.label).join(', ')}`);
  assert.equal(b.type, 'postback', `ปุ่ม "${label}" ต้องเป็น postback`);
  return bot.handlePostback(user, b.data);
};
/** ข้อความที่จะส่งเข้า LINE จริง ต้องผ่านข้อจำกัดของ LINE */
function assertLineLimits(msg) {
  const out = bot.toMessage(msg);
  const items = out.quickReply?.items || [];
  assert.ok(items.length <= 13, 'ปุ่มเกิน 13');
  for (const { action } of items) {
    assert.ok(Array.from(action.label).length <= 20, `ป้ายยาวเกิน 20: ${action.label}`);
    if (action.type === 'postback') assert.ok(action.data.length <= 300);
  }
}

describe('จดแล้วได้ปุ่ม แก้ไข / ลบ', () => {
  let saved, tx;
  beforeEach(() => {
    saved = bot.handleText(alice, 'ข้าวมันไก่ 60');
    tx = repo.lastTx(alice.id);
  });

  test('ปุ่มแก้ไข/ลบ ชี้ไปที่รายการที่เพิ่งจด ตามด้วยปุ่มดูวันนี้/สรุป', () => {
    assert.match(saved.text, /60/);
    assert.deepEqual(saved.quick.map((q) => q.label), ['✏️ แก้ไข', '🗑️ ลบ', '📅 วันนี้', '📊 สรุป']);
    assert.ok(saved.quick.slice(0, 2).every((q) => q.data.endsWith(`:${tx.id}`)));
    assertLineLimits(saved);
  });

  test('✏️ แก้ไข → เลือกได้ จำนวนเงิน / หมวด / ชื่อ / วันที่ / เป็นรายรับ / ยกเลิก', () => {
    const menu = press(alice, saved, 'แก้ไข');
    assert.match(menu.text, /ข้าวมันไก่/);
    assert.deepEqual(menu.quick.map((q) => q.label), ['💰 จำนวนเงิน', '🏷️ หมวด', '📝 ชื่อรายการ', '📅 วันที่', '↔️ เป็นรายรับ', 'ยกเลิก']);
    assertLineLimits(menu);
  });

  test('เปลี่ยนหมวด: ปุ่มหมวดไม่มีหมวดเดิม กดแล้วเปลี่ยนจริง', () => {
    const list = press(alice, press(alice, saved, 'แก้ไข'), 'หมวด');
    assert.ok(!list.quick.some((q) => q.data === `setcat:${tx.id}:${tx.category}`), 'ไม่ควรมีหมวดเดิม');
    assert.equal(list.quick.length, cats.ALL_CATEGORIES.length); // หมวดอื่นทั้งหมด + ยกเลิก
    assertLineLimits(list);
    const res = press(alice, list, 'เดินทาง');
    assert.match(res.text, /🏷️ อาหาร → เดินทาง/);
    assert.equal(repo.getTx(alice.id, tx.id).category, 'เดินทาง');
  });

  test('เปลี่ยนเป็นหมวดรายรับ → ชนิดเปลี่ยนเป็นรายรับด้วย', () => {
    bot.handlePostback(alice, `setcat:${tx.id}:${cats.INCOME_CATEGORY}`);
    const t = repo.getTx(alice.id, tx.id);
    assert.equal(t.category, cats.INCOME_CATEGORY);
    assert.equal(t.type, 'income');
  });

  test('หมวดที่ไม่มีในระบบ (ปุ่มปลอม) → ไม่เปลี่ยน', () => {
    assert.match(bot.handlePostback(alice, `setcat:${tx.id}:หมวดปลอม`), /ใช้ไม่ได้/);
    assert.equal(repo.getTx(alice.id, tx.id).category, tx.category);
  });

  test('จำนวนเงิน: กดแล้วพิมพ์ตัวเลข → เปลี่ยนจำนวน; พิมพ์ไม่ใช่ตัวเลข → ถามใหม่', () => {
    const ask = press(alice, press(alice, saved, 'แก้ไข'), 'จำนวนเงิน');
    assert.match(ask.text, /พิมพ์จำนวนเงินใหม่/);
    const again = bot.handleText(alice, 'แพงไป');
    assert.match(again.text, /ตัวเลข/);
    assert.equal(repo.getTx(alice.id, tx.id).amount, 60);
    const res = bot.handleText(alice, '75');
    assert.match(res.text, /60 → 75/);
    assert.equal(repo.getTx(alice.id, tx.id).amount, 75);
    // หลังแก้เสร็จ พิมพ์ตัวเลขอีกครั้งไม่ใช่การแก้แล้ว
    const count = repo.recentTx(alice.id, 1000).length;
    bot.handleText(alice, 'กาแฟ 45');
    assert.equal(repo.recentTx(alice.id, 1000).length, count + 1);
    assert.equal(repo.getTx(alice.id, tx.id).amount, 75);
  });

  test('ชื่อรายการ: พิมพ์ชื่อใหม่ → เปลี่ยนชื่อและเดาหมวดใหม่', () => {
    press(alice, press(alice, saved, 'แก้ไข'), 'ชื่อรายการ');
    const res = bot.handleText(alice, 'ค่าแท็กซี่');
    assert.match(res.text, /ข้าวมันไก่ → ค่าแท็กซี่/);
    const t = repo.getTx(alice.id, tx.id);
    assert.equal(t.note, 'ค่าแท็กซี่');
    assert.equal(t.category, 'เดินทาง');
  });

  test('ยกเลิกระหว่างรอค่า → ไม่แก้ และข้อความถัดไปจดตามปกติ', () => {
    const ask = press(alice, press(alice, saved, 'แก้ไข'), 'จำนวนเงิน');
    assert.match(press(alice, ask, 'ยกเลิก'), /ไม่แก้/);
    const res = bot.handleText(alice, '99');
    assert.equal(repo.getTx(alice.id, tx.id).amount, 60);
    assert.doesNotMatch(typeof res === 'string' ? res : res.text, /→/);
  });

  test('วันที่: ย้ายไปเมื่อวาน', () => {
    const days = press(alice, press(alice, saved, 'แก้ไข'), 'วันที่');
    assert.ok(!btn(days, 'วันนี้'), 'รายการเป็นของวันนี้อยู่แล้ว ไม่ต้องมีปุ่มวันนี้');
    assertLineLimits(days);
    press(alice, days, 'เมื่อวาน ');
    assert.equal(repo.getTx(alice.id, tx.id).date, time.now(-1).date);
  });

  test('วันที่ที่ไม่มีในปุ่ม (ปุ่มปลอม เช่น ย้อนไป 30 วัน) → ไม่เปลี่ยน', () => {
    assert.match(bot.handlePostback(alice, `setday:${tx.id}:-30`), /ใช้ไม่ได้/);
    assert.equal(repo.getTx(alice.id, tx.id).date, tx.date);
  });

  test('🗑️ ลบ → ลบจริง กดซ้ำบอกว่าลบไปแล้ว', () => {
    const res = press(alice, saved, 'ลบ');
    assert.match(res, /ลบแล้ว: .*ข้าวมันไก่/);
    assert.equal(repo.getTx(alice.id, tx.id), undefined);
    assert.match(press(alice, saved, 'ลบ'), /ถูกลบไปแล้ว/);
    assert.match(press(alice, saved, 'แก้ไข'), /ไม่พบรายการนี้/);
  });
});

describe('จดหลายบรรทัด', () => {
  test('ได้ปุ่มลบทั้งชุด กดแล้วลบครบทุกรายการ', () => {
    const msg = bot.handleText(alice, 'ข้าว 50\nกาแฟ 45\nน้ำ 10');
    assert.match(msg.text, /บันทึก 3 รายการ/);
    const ids = btn(msg, 'ลบทั้ง 3').data.split(':')[1].split(',').map(Number);
    assert.equal(ids.length, 3);
    assertLineLimits(msg);
    const res = press(alice, msg, 'ลบทั้ง 3');
    assert.match(res, /ลบแล้ว 3 รายการ \(รวม 105 บาท\)/);
    for (const id of ids) assert.equal(repo.getTx(alice.id, id), undefined);
  });
});

describe('ปุ่มของคนอื่น / ปุ่มปลอม', () => {
  let tx;
  before(() => {
    bot.handleText(alice, 'ข้าวของอลิซ 80');
    tx = repo.lastTx(alice.id);
  });

  for (const data of ['edit:%', 'cat:%', 'setcat:%:เดินทาง', 'day:%', 'setday:%:-1', 'ask:%:amount']) {
    test(`Bob กด ${data.replace('%', 'id ของ Alice')} → ไม่พบ และรายการของ Alice ไม่เปลี่ยน`, () => {
      const res = bot.handlePostback(bob, data.replace('%', tx.id));
      assert.match(typeof res === 'string' ? res : res.text, /ไม่พบรายการ/);
      assert.deepEqual(repo.getTx(alice.id, tx.id), tx);
    });
  }

  test('Bob กดลบ id ของ Alice (รวมกับ id ปลอม) → ไม่ลบอะไรเลย', () => {
    assert.match(bot.handlePostback(bob, `del:${tx.id},999999,abc`), /ถูกลบไปแล้ว/);
    assert.deepEqual(repo.getTx(alice.id, tx.id), tx);
  });

  test('Bob กดแก้จำนวนของ Alice แล้วพิมพ์ตัวเลข → ไม่ไปแก้ของ Alice', () => {
    bot.handlePostback(bob, `ask:${tx.id}:amount`);
    bot.handleText(bob, '1');
    assert.equal(repo.getTx(alice.id, tx.id).amount, 80);
  });

  test('ข้อมูลปุ่มแปลกๆ ไม่ทำให้ระบบพัง', () => {
    for (const data of ['', ':', 'edit', 'edit:', 'edit:abc', 'setcat::', 'drop:1', 'del:', 'x'.repeat(500)]) {
      const res = bot.handlePostback(alice, data);
      assert.ok(typeof res === 'string' || typeof res?.text === 'string', data);
    }
    assert.deepEqual(repo.getTx(alice.id, tx.id), tx);
  });
});
