// เทสต์ตัวแปลงข้อความ "ข้าว 60" → รายการ (src/parser.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEntry, guessCategory, ALL_CATEGORIES, INCOME_CATEGORY, DEFAULT_CATEGORY } from '../src/parser.js';

const expense = (amount, note, category, dateOffset = 0) => ({ type: 'expense', amount, note, category, dateOffset });
const income = (amount, note, category = INCOME_CATEGORY, dateOffset = 0) => ({ type: 'income', amount, note, category, dateOffset });

test('รูปแบบพื้นฐาน: ชื่อ แล้วตามด้วยจำนวน', () => {
  assert.deepEqual(parseEntry('ข้าว 60'), expense(60, 'ข้าว', 'อาหาร'));
});

test('ตัวเลขไว้หน้าก็ได้', () => {
  assert.deepEqual(parseEntry('60 ข้าวมันไก่'), expense(60, 'ข้าวมันไก่', 'อาหาร'));
});

test('มีคำว่า บาท / ฿ ต่อท้ายได้ ทั้งแบบเว้นวรรคและติดกัน', () => {
  for (const s of ['กาแฟ 65 บาท', 'กาแฟ 65บาท', 'กาแฟ 65 ฿', 'กาแฟ 65฿', 'กาแฟ 65บ.']) {
    assert.deepEqual(parseEntry(s), expense(65, 'กาแฟ', 'อาหาร'), s);
  }
});

test('เขียนติดกันไม่เว้นวรรค', () => {
  assert.deepEqual(parseEntry('ข้าว60'), expense(60, 'ข้าว', 'อาหาร'));
});

test('ตัวเลขมีจุลภาคและทศนิยม', () => {
  assert.deepEqual(parseEntry('ข้าว 1,250.50'), expense(1250.5, 'ข้าว', 'อาหาร'));
  assert.deepEqual(parseEntry('ข้าว 1.5'), expense(1.5, 'ข้าว', 'อาหาร'));
});

test('ปัดทศนิยมเหลือ 2 ตำแหน่ง', () => {
  assert.equal(parseEntry('ข้าว 10.456').amount, 10.46);
});

test('กำหนดหมวดเองด้วย #', () => {
  assert.deepEqual(parseEntry('ของขวัญ 500 #ครอบครัว'), expense(500, 'ของขวัญ', 'ครอบครัว'));
  assert.deepEqual(parseEntry('#อาหาร 50'), expense(50, '', 'อาหาร'));
});

test('รายรับ: ขึ้นต้นด้วย + หรือมีคำที่บอกว่าเป็นรายรับ', () => {
  assert.deepEqual(parseEntry('+เงินเดือน 30000'), income(30000, 'เงินเดือน'));
  assert.deepEqual(parseEntry('เงินเดือน 30000'), income(30000, 'เงินเดือน'));
  assert.deepEqual(parseEntry('+ขายของ 500 #ฟรีแลนซ์'), income(500, 'ขายของ', 'ฟรีแลนซ์'));
});

test('รายรับ: มี + ที่อื่นในข้อความ (เจอจริงใน LINE)', () => {
  assert.deepEqual(parseEntry('เข้าธนาคารกรุงไทย + 500'), income(500, 'เข้าธนาคารกรุงไทย'));
  assert.deepEqual(parseEntry('เข้าธนาคารกรุงไทย 500 +'), income(500, 'เข้าธนาคารกรุงไทย'));
  assert.deepEqual(parseEntry('ขายเสื้อ +500'), income(500, 'ขายเสื้อ'));
  assert.deepEqual(parseEntry('ขายเสื้อ 500+'), income(500, 'ขายเสื้อ'));
  assert.deepEqual(parseEntry('+500 ขายเสื้อ'), income(500, 'ขายเสื้อ'));
  assert.deepEqual(parseEntry('ขายเสื้อ +1,500 บาท'), income(1500, 'ขายเสื้อ'));
  assert.deepEqual(parseEntry('เมื่อวาน ขายเสื้อ + 500 #ฟรีแลนซ์'), income(500, 'ขายเสื้อ', 'ฟรีแลนซ์', -1));
  // + ที่เป็นส่วนของคำ ไม่ใช่รายรับ
  assert.deepEqual(parseEntry('โปร 1+1 120'), expense(120, 'โปร 1+1', DEFAULT_CATEGORY));
  assert.equal(parseEntry('ข้าว +'), null); // ไม่มีจำนวนเงิน
  assert.equal(parseEntry('+ 500'), null);  // ตัวเลขอย่างเดียว
});

test('รายรับ: ขึ้นต้นด้วย เงินเข้า / เข้า', () => {
  assert.deepEqual(parseEntry('เงินเข้า 500'), income(500, 'เงินเข้า'));
  assert.deepEqual(parseEntry('เงินเข้ากสิกร 500'), income(500, 'เงินเข้ากสิกร'));
  assert.deepEqual(parseEntry('เข้า 500'), income(500, 'เข้า'));
  assert.deepEqual(parseEntry('เข้าบัญชี 500'), income(500, 'เข้าบัญชี'));
  assert.deepEqual(parseEntry('เข้าธนาคาร 500'), income(500, 'เข้าธนาคาร'));
  // ไม่ใช่เงินเข้า
  assert.equal(parseEntry('เข้าห้องน้ำ 5').type, 'expense');
  assert.equal(parseEntry('เข้าฟิตเนส 100').type, 'expense');
  assert.equal(parseEntry('ค่าเข้าชม 100').type, 'expense');
  assert.equal(parseEntry('โอนเงินเข้าบัญชีแม่ 2000').type, 'expense');
  assert.equal(parseEntry('-เงินเข้า 500').type, 'expense');
});

test('ขึ้นต้นด้วย - บังคับเป็นรายจ่าย แม้มีคำว่าเงินเดือน', () => {
  assert.deepEqual(parseEntry('-เงินเดือน 30000'), expense(30000, 'เงินเดือน', DEFAULT_CATEGORY));
});

test('เมื่อวาน / เมื่อวานซืน เปลี่ยนวันที่', () => {
  assert.deepEqual(parseEntry('เมื่อวาน ข้าว 60'), expense(60, 'ข้าว', 'อาหาร', -1));
  assert.deepEqual(parseEntry('เมื่อวานซืน ข้าว 60'), expense(60, 'ข้าว', 'อาหาร', -2));
  assert.deepEqual(parseEntry('เมื่อวาน +เงินเดือน 30000'), income(30000, 'เงินเดือน', INCOME_CATEGORY, -1));
});

test('เว้นวรรคเกินและช่องว่างหัวท้ายไม่มีผล', () => {
  assert.deepEqual(parseEntry('  ข้าว    60  '), expense(60, 'ข้าว', 'อาหาร'));
});

test('ข้อความที่ไม่ใช่รายการ → null', () => {
  for (const s of [
    '', '   ', null, undefined,
    'สวัสดี',          // ไม่มีตัวเลข
    '60',              // ตัวเลขอย่างเดียว (กันพิมพ์ผิด)
    '+500',
    'ข้าว 0',          // จำนวนต้องมากกว่า 0
    'ข้าว 1000000000', // ใหญ่เกิน
  ]) {
    assert.equal(parseEntry(s), null, JSON.stringify(s));
  }
});

test('เดาหมวด: เลือกคำที่ยาวที่สุดที่เจอ', () => {
  assert.equal(guessCategory('น้ำ'), 'อาหาร');
  assert.equal(guessCategory('น้ำมัน'), 'เดินทาง');       // "น้ำมัน" ชนะ "น้ำ"
  assert.equal(guessCategory('ค่าน้ำ'), 'บิลและที่พัก');   // "ค่าน้ำ" ชนะ "น้ำ"
  assert.equal(guessCategory('grab food'), 'อาหาร');      // "grab food" ชนะ "grab"
  assert.equal(guessCategory('grab'), 'เดินทาง');
});

test('เดาหมวด: ไม่สนตัวพิมพ์เล็กใหญ่ และไม่รู้จัก → อื่นๆ', () => {
  assert.equal(guessCategory('GRAB'), 'เดินทาง');
  assert.equal(guessCategory('Netflix'), 'บันเทิง');
  assert.equal(guessCategory('อะไรสักอย่าง'), DEFAULT_CATEGORY);
});

test('รายชื่อหมวดทั้งหมดมีอื่นๆ และรายรับ', () => {
  assert.ok(ALL_CATEGORIES.includes(DEFAULT_CATEGORY));
  assert.ok(ALL_CATEGORIES.includes(INCOME_CATEGORY));
  assert.equal(new Set(ALL_CATEGORIES).size, ALL_CATEGORIES.length);
});
