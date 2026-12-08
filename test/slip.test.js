// เทสต์อ่านสลิป: แยกข้อมูลจากข้อความ OCR (ไม่ต้องมี tesseract) และขั้นตอนยืนยันใน LINE
// ข้อความตัวอย่างทำขึ้นเองตามรูปแบบสลิปของแต่ละธนาคาร ชื่อและเลขทั้งหมดเป็นของปลอม
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, removeDir } from './helpers.js';

const TODAY = '2026-12-02';

const KBANK = `โอนเงินสำเร็จ
2 ธ.ค. 69 14:05 น.
@ นาย สมชาย ใจดี
ธ.กสิกรไทย
xxx-x-x1234-x
นางสาว สมหญิง รักเรียน
ธ.ไทยพาณิชย์
xxx-x-x5678-x
เลขที่รายการ:
015336141907BTF02838
จำนวน:
1,500.00 บาท
ค่าธรรมเนียม:
0.00 บาท`;

const SCB = `โอนเงินสำเร็จ
02 ธ.ค. 2569 - 09:41
รหัสอ้างอิง: 202612020941A1B2C3D4E5
จาก นาย สมชาย ใจดี
xxx-xxx123-4
ไปยัง ร้านกาแฟดอยช้าง
xxx-xxx567-8
จำนวนเงิน 85.00`;

const KTB = `โอนเงินสำเร็จ
วันที่ทำรายการ 01 ธ.ค. 2569 - 18:20
รหัสอ้างอิง 2026120118201234567
ผู้รับเงิน นาย ทดสอบ ระบบ
จํานวนเงิน 12,345.50 บาท
ค่าธรรมเนียม 0.00 บาท`;

const ENGLISH = `Transfer successful
30 Nov 2026 10:15
Ref No. 1234567890AB
From MR. JOHN DOE
To MS. JANE ROE
Amount 250.00 THB
Fee 0.00 THB`;

// K PLUS จริงตามที่ Tesseract อ่าน (เปลี่ยนชื่อ/เลขเป็นของปลอม): psm 6 อ่านยอดตัวใหญ่ไม่ได้
// เลขบัญชีที่ปิดไว้อ่านเป็น %, "นาย" อ่านเป็น "น่าย", เลขอ้างอิงอยู่ใต้หัวข้อ 2 บรรทัด
const KPLUS_PSM6 = `โอนเงินสําเร็จ
๑                                     K+
11 พ.ย. 69 14:46 น.
  นาย ทดลอง ใจดี
ธ.กสิกรไทย
ง   2%%%-%-%1234-%
=๓ น่ายสมมติ ตัวอย่าง
รหัสพร้อมเพย์
%%%-%%%-5678
จํานวน:
ค่าธรรมเนียม:                                 4
0.00 บาท =        =
เลขที่รายการ:                          El
สแกน
016315144602APP01234 ตรวจสอบสลิป`;

// psm 4 อ่านยอดได้ แต่อ่านวันที่และเลขอ้างอิงเพี้ยน
const KPLUS_PSM4 = `โอนเงินสําเร็จ
Tl พ.ย. 69 14:46 น.
  นาย ทดลอง ใจดี
=๓ น่ายสมมติ ตัวอย่าง
จํานวน:
60.00 บาท
ค่าธรรมเนียม:
0.00 บาท
เลขที่รายการ:
สแกน
01631514460282501234 ตรวจสอบสลิป`;

let parseSlip, mergeSlips, checkDateWithRef, refDate;
let dir, repo, bot;
before(async () => {
  dir = tempDir();
  process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
  delete process.env.WEB_PASSWORD;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  ({ parseSlip, mergeSlips, checkDateWithRef, refDate } = await import('../src/slip.js'));
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
});
after(() => {
  repo?.db.close();
  removeDir(dir);
});

describe('parseSlip', () => {
  test('K PLUS: ไม่มีหัวข้อชื่อ ใช้ชื่อแรกเป็นผู้โอน ชื่อที่สองเป็นผู้รับ', () => {
    assert.deepEqual(parseSlip(KBANK, TODAY), {
      amount: 1500,
      date: '2026-12-02',
      ref: '015336141907BTF02838',
      sender: 'นาย สมชาย ใจดี',
      receiver: 'นางสาว สมหญิง รักเรียน',
    });
  });

  test('SCB: ปี พ.ศ. 4 หลัก และหัวข้อ จาก/ไปยัง', () => {
    assert.deepEqual(parseSlip(SCB, TODAY), {
      amount: 85,
      date: '2026-12-02',
      ref: '202612020941A1B2C3D4E5',
      sender: 'นาย สมชาย ใจดี',
      receiver: 'ร้านกาแฟดอยช้าง',
    });
  });

  test('กรุงไทย: "จํานวน" ที่ OCR แยกสระ และไม่เอาค่าธรรมเนียมเป็นยอด', () => {
    const s = parseSlip(KTB, TODAY);
    assert.equal(s.amount, 12345.5);
    assert.equal(s.date, '2026-12-01');
    assert.equal(s.ref, '2026120118201234567');
    assert.equal(s.receiver, 'นาย ทดสอบ ระบบ');
  });

  test('สลิปภาษาอังกฤษ', () => {
    assert.deepEqual(parseSlip(ENGLISH, TODAY), {
      amount: 250,
      date: '2026-11-30',
      ref: '1234567890AB',
      sender: 'MR. JOHN DOE',
      receiver: 'MS. JANE ROE',
    });
  });

  test('เลขไทย และวันที่แบบตัวเลข', () => {
    const s = parseSlip('โอนเงินสำเร็จ\n๒ ธ.ค. ๖๙\nจำนวนเงิน ๓๐๐.๐๐ บาท', TODAY);
    assert.equal(s.amount, 300);
    assert.equal(s.date, '2026-12-02');
    assert.equal(parseSlip('วันที่ 28/11/2569\nยอดโอน 99.50', TODAY).date, '2026-11-28');
    assert.equal(parseSlip('28/11/26 จำนวนเงิน 99.50', TODAY).date, '2026-11-28');
  });

  test('ไม่มีหัวข้อยอดเงิน: ใช้ตัวเลขที่ตามด้วย "บาท" หรือมีทศนิยม 2 ตำแหน่ง', () => {
    assert.equal(parseSlip('ชำระเงินสำเร็จ\n7-Eleven\n45.00 บาท', TODAY).amount, 45);
    assert.equal(parseSlip('ค่าธรรมเนียม 10.00 บาท\n2,000.00', TODAY).amount, 2000);
  });

  test('ไม่เอาเวลา/เลขบัญชีเป็นยอดเงิน', () => {
    assert.equal(parseSlip('จำนวนเงิน 14:05 xxx-x-x1234-x 520.00 บาท', TODAY).amount, 520);
  });

  test('วันที่ในอนาคตหรือวันที่ไม่มีจริง → null', () => {
    assert.equal(parseSlip('5 ธ.ค. 69\nจำนวนเงิน 100.00', TODAY).date, null);
    assert.equal(parseSlip('31 ก.พ. 69\nจำนวนเงิน 100.00', TODAY).date, null);
  });

  test('K PLUS จริง (psm 6): อ่านเลขอ้างอิงใต้หัวข้อ 2 บรรทัด ชื่อที่ OCR อ่านเพี้ยน แต่ไม่มียอด', () => {
    assert.deepEqual(parseSlip(KPLUS_PSM6, TODAY), {
      amount: null,
      date: '2026-11-11',
      ref: '016315144602APP01234',
      sender: 'นาย ทดลอง ใจดี',
      receiver: 'นายสมมติ ตัวอย่าง',
    });
  });

  test('K PLUS: รวมผล psm 6 กับ psm 4 → ได้ยอดจาก psm 4 แต่คงวันที่/เลขอ้างอิงของ psm 6', () => {
    const merged = mergeSlips(parseSlip(KPLUS_PSM6, TODAY), parseSlip(KPLUS_PSM4, TODAY));
    assert.deepEqual(merged, {
      amount: 60,
      date: '2026-11-11',
      ref: '016315144602APP01234',
      sender: 'นาย ทดลอง ใจดี',
      receiver: 'นายสมมติ ตัวอย่าง',
    });
  });

  test('ไม่ใช่สลิป → ทุกช่องเป็น null', () => {
    assert.deepEqual(parseSlip('สวัสดีครับ วันนี้อากาศดี', TODAY), {
      amount: null, date: null, ref: null, receiver: null, sender: null,
    });
    assert.equal(parseSlip('', TODAY).amount, null);
  });
});

describe('ขั้นตอนสลิปใน LINE', () => {
  let alice, bob;
  before(() => {
    alice = repo.createUser({ name: 'Alice', username: 'alice', password: 'pass-alice' });
    bob = repo.createUser({ name: 'Bob', username: 'bob', password: 'pass-bob' });
  });

  const slipIdOf = (msg) => Number(msg.quick[0].data.split(':')[1]);
  // หาปุ่มจากข้อมูลของปุ่ม (ลำดับปุ่มหมวดเปลี่ยนตามหมวดที่เดาได้)
  const catBtn = (msg, cat) => msg.quick.find((q) => q.data.endsWith(`:expense:${cat}`));
  const incomeBtn = (msg) => msg.quick.find((q) => q.data.endsWith(':income'));
  const cancelBtn = (msg) => msg.quick.find((q) => q.data.startsWith('slipno:'));
  let EXPENSE_CATS;
  before(async () => ({ EXPENSE_CATEGORIES: EXPENSE_CATS } = await import('../src/categories.js')));

  test('อ่านได้ → ยังไม่บันทึกจนกว่าจะกดยืนยัน; เดาหมวดได้ → หมวดนั้นขึ้นเป็นปุ่มแรก', () => {
    const before = repo.recentTx(alice.id, 100).length;
    const msg = bot.slipFromText(alice, SCB, 'hash-scb');
    assert.match(msg.text, /85/);
    assert.match(msg.text, /ร้านกาแฟดอยช้าง/);
    assert.match(msg.text, /น่าจะเป็นหมวด 🍜 อาหาร/);
    assert.equal(msg.quick[0].label, '✅ อาหาร');
    assert.equal(msg.quick.length, EXPENSE_CATS.length + 2); // หมวดรายจ่ายทั้งหมด + รายรับ + ยกเลิก
    assert.ok(msg.quick.every((q) => Array.from(q.label).length <= 20));
    assert.equal(repo.recentTx(alice.id, 100).length, before);

    const res = bot.handlePostback(alice, msg.quick[0].data);
    assert.match(res.text, /บันทึกรายจ่ายจากสลิป/);
    const tx = repo.lastTx(alice.id);
    assert.equal(tx.amount, 85);
    assert.equal(tx.type, 'expense');
    assert.equal(tx.category, 'อาหาร');
    assert.equal(tx.source, 'slip');
    assert.equal(tx.date, repo.getSlip(alice.id, slipIdOf(msg)).slip_date ?? tx.date);
    assert.equal(tx.note, 'โอนให้ ร้านกาแฟดอยช้าง');
    assert.equal(repo.getSlip(alice.id, slipIdOf(msg)).status, 'saved');
  });

  test('เดาหมวดไม่ได้ → ให้เลือกหมวดเอง แล้วบันทึกตามหมวดที่กด', () => {
    const msg = bot.slipFromText(alice, KBANK, 'hash-kbank-pick');
    assert.match(msg.text, /เลือกหมวด/);
    assert.deepEqual(
      msg.quick.filter((q) => q.data.includes(':expense:')).map((q) => q.data.split(':')[3]),
      EXPENSE_CATS
    );
    assert.ok(!msg.quick.some((q) => q.label.startsWith('✅')));

    bot.handlePostback(alice, catBtn(msg, 'ครอบครัว').data);
    const tx = repo.lastTx(alice.id);
    assert.equal(tx.category, 'ครอบครัว');
    assert.equal(tx.type, 'expense');
    assert.equal(tx.amount, 1500);
    // ใช้สลิปนี้ทดสอบซ้ำในข้ออื่น → ลบรายการทิ้ง
    repo.deleteTx(alice.id, tx.id);
  });

  test('หมวดในปุ่มที่ไม่มีจริง หรือปุ่มรุ่นเก่าที่ไม่มีหมวด → เดาหมวดจากชื่อผู้รับ', () => {
    const msg = bot.slipFromText(alice, KTB.replace('2026120118201234567', '2026120118207777777'), 'hash-old');
    const id = slipIdOf(msg);
    bot.handlePostback(alice, `slip:${id}:expense:หมวดปลอม`);
    assert.equal(repo.lastTx(alice.id).category, 'อื่นๆ');
    repo.deleteTx(alice.id, repo.lastTx(alice.id).id);

    const msg2 = bot.slipFromText(alice, SCB.replace('202612020941A1B2C3D4E5', '202612020941ZZZZZZZZZZ'), 'hash-old2');
    bot.handlePostback(alice, `slip:${slipIdOf(msg2)}:expense`);
    assert.equal(repo.lastTx(alice.id).category, 'อาหาร');
    repo.deleteTx(alice.id, repo.lastTx(alice.id).id);
  });

  test('ส่งสลิปเดิมซ้ำ (เลขอ้างอิงเดิม หรือรูปเดิม) → บอกว่าบันทึกแล้ว', () => {
    assert.match(bot.slipFromText(alice, SCB, 'another-hash').text, /บันทึกไปแล้ว/);
    assert.ok(repo.findSlipTx(alice.id, { image_hash: 'hash-scb' }));
  });

  test('กดยืนยันซ้ำ → ไม่บันทึกซ้ำ', () => {
    const msg = bot.slipFromText(alice, KTB, 'hash-ktb');
    bot.handlePostback(alice, msg.quick[0].data);
    const count = repo.recentTx(alice.id, 100).length;
    assert.match(bot.handlePostback(alice, msg.quick[0].data).text, /บันทึกไปแล้ว/);
    assert.equal(repo.recentTx(alice.id, 100).length, count);
  });

  test('เป็นรายรับ → หมวดรายรับ ใช้ชื่อผู้โอน', () => {
    const msg = bot.slipFromText(alice, ENGLISH, 'hash-en');
    bot.handlePostback(alice, incomeBtn(msg).data);
    const tx = repo.lastTx(alice.id);
    assert.equal(tx.type, 'income');
    assert.equal(tx.category, 'รายรับ');
    assert.equal(tx.note, 'รับโอนจาก MR. JOHN DOE');
    assert.equal(tx.date, repo.getSlip(alice.id, slipIdOf(msg)).slip_date ?? tx.date);
  });

  test('ยกเลิก → ไม่บันทึก', () => {
    const msg = bot.slipFromText(alice, KBANK, 'hash-kbank');
    const count = repo.recentTx(alice.id, 100).length;
    assert.match(bot.handlePostback(alice, cancelBtn(msg).data), /ไม่บันทึก/);
    assert.equal(repo.getSlip(alice.id, slipIdOf(msg)).status, 'cancelled');
    assert.equal(repo.recentTx(alice.id, 100).length, count);
  });

  test('ลบรายการที่มาจากสลิปแล้ว ส่งสลิปเดิมใหม่ได้', () => {
    const tx = repo.findSlipTx(alice.id, { trans_ref: '202612020941A1B2C3D4E5' });
    repo.deleteTx(alice.id, tx.id);
    assert.ok(bot.slipFromText(alice, SCB, 'hash-scb').quick);
  });

  test('อ่านยอดไม่ได้ → ข้อความแนะนำ ไม่สร้างสลิป', () => {
    const count = repo.db.prepare('SELECT COUNT(*) AS c FROM slips').get().c;
    assert.match(bot.slipFromText(alice, 'รูปแมว', 'hash-cat'), /อ่านยอดเงิน/);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM slips').get().c, count);
  });

  test('ผู้ใช้อื่นกดปุ่มสลิปของคนอื่นไม่ได้ และสลิปเดียวกันไม่นับข้ามผู้ใช้', () => {
    const msg = bot.slipFromText(alice, KTB.replace('2026120118201234567', '2026120118209999999'), 'hash-x');
    const id = slipIdOf(msg);
    assert.equal(bot.handlePostback(bob, `slip:${id}:expense`), 'ไม่พบสลิปนี้ครับ');
    assert.equal(bot.handlePostback(bob, `slipno:${id}`), 'ไม่พบสลิปนี้ครับ');
    assert.equal(repo.getSlip(alice.id, id).status, 'pending');
    assert.equal(repo.getSlip(bob.id, id), undefined);
    // bob ส่งสลิปเลขเดียวกับที่ alice บันทึกแล้ว → ของ bob ยังบันทึกได้
    assert.ok(bot.slipFromText(bob, KTB, 'hash-ktb').quick);
  });

  describe('จำหมวดของผู้รับ', () => {
    let seq = 0;
    // สลิปโอนให้ receiver ด้วยเลขอ้างอิงใหม่ทุกครั้ง (ไม่ชนกับสลิปที่บันทึกแล้ว)
    const send = (user, receiver) =>
      bot.slipFromText(
        user,
        `โอนเงินสำเร็จ\n02 ธ.ค. 2569 - 09:41\nรหัสอ้างอิง: MEMO${String(++seq).padStart(8, '0')}\nไปยัง ${receiver}\nจำนวนเงิน 100.00`,
        `hash-memo-${seq}`
      );
    const save = (user, msg, cat) => {
      bot.handlePostback(user, catBtn(msg, cat).data);
      return repo.lastTx(user.id);
    };

    test('เคยเลือกหมวดให้ผู้รับนี้ → ครั้งต่อไปแนะนำหมวดเดิม (ไม่สนช่องว่างที่ OCR อ่านต่างกัน)', () => {
      const first = send(alice, 'นาย จำ หมวด');
      assert.match(first.text, /เลือกหมวด/);
      save(alice, first, 'ครอบครัว');

      const again = send(alice, 'นาย จำหมวด');
      assert.equal(again.quick[0].label, '✅ ครอบครัว');
      assert.match(again.text, /ครั้งก่อนโอนให้ผู้รับนี้ลงหมวด 👨‍👩‍👧 ครอบครัว/);
      bot.handlePostback(alice, cancelBtn(again).data);
    });

    test('หมวดที่เคยเลือกมาก่อนคำเดาจากชื่อ และแก้หมวดทีหลังก็จำหมวดที่แก้', () => {
      const tx = save(alice, send(alice, 'ร้านกาแฟป้าแดง'), 'บันเทิง');
      assert.equal(send(alice, 'ร้านกาแฟป้าแดง').quick[0].label, '✅ บันเทิง');

      repo.updateTx(alice.id, tx.id, { ...tx, category: 'สุขภาพ' });
      assert.equal(send(alice, 'ร้านกาแฟป้าแดง').quick[0].label, '✅ สุขภาพ');
    });

    test('ลบรายการแล้ว หรือบันทึกเป็นรายรับ → ไม่นับเป็นหมวดที่จำไว้', () => {
      const tx = save(alice, send(alice, 'นาย ลบ แล้ว'), 'สุขภาพ');
      repo.deleteTx(alice.id, tx.id);
      assert.match(send(alice, 'นาย ลบ แล้ว').text, /เลือกหมวด/);

      bot.handlePostback(alice, incomeBtn(send(alice, 'นาย รับ เงิน')).data);
      assert.match(send(alice, 'นาย รับ เงิน').text, /เลือกหมวด/);
    });

    test('ปุ่มรุ่นเก่าที่ไม่มีหมวด → ใช้หมวดที่จำไว้', () => {
      const msg = send(alice, 'นาย จำ หมวด');
      bot.handlePostback(alice, `slip:${slipIdOf(msg)}:expense`);
      assert.equal(repo.lastTx(alice.id).category, 'ครอบครัว');
    });

    test('หมวดที่จำไว้แยกรายผู้ใช้', () => {
      assert.match(send(bob, 'นาย จำ หมวด').text, /เลือกหมวด/);
    });
  });

  test('ลบผู้ใช้ → ลบสลิปของเขาด้วย', () => {
    repo.deleteUser(bob.id);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM slips WHERE user_id = ?').get(bob.id).c, 0);
  });
});

// ---------------- วันที่/เลขอ้างอิงที่ OCR อ่านพลาด (เจอในสลิปจริง 2026-12) ----------------
// รูปแบบสลิปที่เลขอ้างอิงขึ้นต้นด้วยวันที่ทำรายการ (ข้อความทำขึ้นเอง ชื่อและเลขเป็นของปลอม)
const dated = ({ date = '5 ธ.ค. 69', ref = '20261205ABCD1234EFGH5678X', amount = '250.00' } = {}) => `โอนเงินสำเร็จ
${date} 13:45 น.
จาก นาย ทดสอบ หนึ่ง
ไปยัง ร้านตัวอย่าง สอง
จำนวนเงิน ${amount} บาท
เลขที่รายการ: ${ref}`;

describe('วันที่ผิดเดือน / เลขอ้างอิงถูกตัด', () => {
  test('เลขอ้างอิงขึ้นต้นด้วยวันที่ → อ่านวันที่ได้', () => {
    assert.equal(refDate('20261205ABCD1234EFGH5678X', '2026-12-08'), '2026-12-05');
    assert.equal(refDate('015336141907BTF02838', '2026-12-08'), null); // K PLUS ไม่ใช่วันที่
    assert.equal(refDate('20261399XXXXXXXXXXXX', '2026-12-08'), null); // วันที่ไม่มีจริง
    assert.equal(refDate('20261209XXXXXXXXXXXX', '2026-12-08'), null); // อนาคต
  });

  test('OCR อ่าน "ธ.ค." เป็น "ส.ค." + เลขอ้างอิงบอกวันที่ → ใช้วันที่ตามเลขอ้างอิง', () => {
    assert.equal(parseSlip(dated({ date: '5 ส.ค. 69' }), '2026-12-05').date, '2026-12-05');
  });

  test('OCR อ่าน "ธ.ค." เป็น "ส.ค." ไม่มีเลขอ้างอิงช่วย → เลือกเดือนที่เพิ่งผ่านมา', () => {
    assert.equal(parseSlip(dated({ date: '5 ส.ค. 69', ref: '015336141907BTF02838' }), '2026-12-08').date, '2026-12-05');
    // กลับกัน: เดือนสิงหาคม อ่าน "ส.ค." เป็น "ธ.ค." (ธ.ค. ปีนี้ยังไม่ถึง ธ.ค. ปีก่อนเก่าเกิน) → ส.ค.
    assert.equal(parseSlip(dated({ date: '5 ธ.ค. 69', ref: '015336141907BTF02838' }), '2026-08-10').date, '2026-08-05');
  });

  test('สลิป ส.ค. ของจริง ไม่ถูกเปลี่ยนเป็น ธ.ค.', () => {
    // วันที่ 20 ธ.ค. ยังไม่ถึง → เป็น ส.ค. แน่นอน
    assert.equal(parseSlip(dated({ date: '20 ส.ค. 69', ref: '015336141907BTF02838' }), '2026-12-08').date, '2026-08-20');
    // เลขอ้างอิงยืนยันว่าเป็น ส.ค.
    assert.equal(parseSlip(dated({ date: '5 ส.ค. 69', ref: '20260805ABCD1234EFGH5678X' }), '2026-12-08').date, '2026-08-05');
    // ชื่อเดือนภาษาอังกฤษไม่สับสน
    assert.equal(parseSlip(ENGLISH.replace('30 Nov 2026', '5 Aug 2026'), '2026-12-08').date, '2026-08-05');
  });

  test('อ่านวันที่ไม่ได้เลย → ใช้วันที่จากเลขอ้างอิง', () => {
    assert.equal(parseSlip(dated({ date: 'วันที่ไม่ชัด' }), '2026-12-08').date, '2026-12-05');
  });

  test('วันในเลขอ้างอิงคลาดไป 1 วัน (โอนตอนเที่ยงคืน) → ใช้วันที่ที่อ่านได้', () => {
    assert.equal(parseSlip(dated({ date: '4 ธ.ค. 69' }), '2026-12-08').date, '2026-12-04');
  });

  test('เลขอ้างอิงที่ขึ้นต้นด้วยวันที่แต่ถูกตัดสั้น → ไม่ใช้ (ไม่อย่างนั้นสลิปวันเดียวกันจะดูซ้ำกัน)', () => {
    const s = parseSlip(dated({ ref: '202612051' }), '2026-12-08');
    assert.equal(s.ref, null);
    assert.equal(s.date, '2026-12-05'); // วันที่ยังอ่านได้จากข้อความ
    assert.equal(parseSlip(dated(), '2026-12-08').ref, '20261205ABCD1234EFGH5678X');
    assert.equal(parseSlip(SCB, TODAY).ref, '202612020941A1B2C3D4E5'); // แบบเต็มของธนาคารอื่นยังใช้ได้
  });

  test('รวมผล 2 รอบ: วันที่จากรอบแรกผิด เลขอ้างอิงได้จากรอบสอง → แก้วันที่ตามเลขอ้างอิง', () => {
    const merged = mergeSlips({ amount: 250, date: '2026-08-05', ref: null }, { amount: 250, date: null, ref: '20261205ABCD1234EFGH5678X' });
    assert.equal(checkDateWithRef(merged, '2026-12-08').date, '2026-12-05');
  });
});

describe('สลิปจริงที่ส่งคนละครั้ง', () => {
  let carol;
  before(() => {
    carol = repo.createUser({ name: 'Carol', username: 'carol-slip', password: 'pass-carol' });
  });

  test('สลิปคนละใบในวันเดียวกันที่เลขอ้างอิงถูกตัด ไม่ถูกมองว่าบันทึกไปแล้ว', () => {
    const first = bot.slipFromText(carol, dated({ ref: '202612051', amount: '100.00' }), 'hash-a'); // วันที่ในข้อความไม่สำคัญในข้อนี้
    bot.handlePostback(carol, first.quick[0].data);
    const second = bot.slipFromText(carol, dated({ ref: '202612051', amount: '300.00' }), 'hash-b');
    assert.doesNotMatch(second.text, /บันทึกไปแล้ว/);
    assert.match(second.text, /300 บาท/);
  });

  test('วันที่ในสลิปเก่ากว่า 1 เดือน → เตือนให้ตรวจก่อนบันทึก', async () => {
    const { now, thaiDate } = await import('../src/time.js');
    // วันที่แบบในสลิป เช่น "5 ธ.ค. 69" นับย้อนจากวันนี้จริง (slipFromText ใช้วันนี้)
    const slipDay = (daysAgo) => thaiDate(now(-daysAgo).date, { day: 'numeric', month: 'short', year: '2-digit' });
    const recent = bot.slipFromText(carol, dated({ date: slipDay(3), ref: '015336141907BTF08888', amount: '50.00' }), 'hash-c');
    assert.match(recent.text, /จะลงวันที่นี้ตามสลิป/);
    assert.doesNotMatch(recent.text, /เก่ากว่า 1 เดือน/);
    const old = bot.slipFromText(carol, dated({ date: slipDay(60), ref: '015336141907BTF09999', amount: '70.00' }), 'hash-d');
    assert.match(old.text, /เก่ากว่า 1 เดือน/);
  });
});
