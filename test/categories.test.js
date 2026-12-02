// เทสต์ข้อมูลหมวดหมู่ (src/categories.js) ที่ทั้งระบบใช้ร่วมกัน
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATEGORIES, ALL_CATEGORIES, EXPENSE_CATEGORIES, CATEGORY_KEYWORDS, INCOME_KEYWORDS,
  INCOME_CATEGORY, DEFAULT_CATEGORY, DEFAULT_ICON, icon, publicCategories,
} from '../src/categories.js';
import * as parser from '../src/parser.js';

test('ชื่อหมวดไม่ซ้ำ ทุกหมวดมีไอคอนและชนิดถูกต้อง', () => {
  assert.equal(new Set(ALL_CATEGORIES).size, ALL_CATEGORIES.length);
  for (const c of CATEGORIES) {
    assert.ok(c.icon, c.name);
    assert.ok(['expense', 'income'].includes(c.type), c.name);
  }
});

test('มีหมวดอื่นๆ เป็นรายจ่าย และหมวดรายรับเป็นหมวดรายรับเพียงหมวดเดียว', () => {
  assert.equal(CATEGORIES.find((c) => c.name === DEFAULT_CATEGORY).type, 'expense');
  assert.deepEqual(CATEGORIES.filter((c) => c.type === 'income').map((c) => c.name), [INCOME_CATEGORY]);
  assert.ok(EXPENSE_CATEGORIES.includes(DEFAULT_CATEGORY));
  assert.ok(!EXPENSE_CATEGORIES.includes(INCOME_CATEGORY));
});

test('ปุ่มเลือกหมวดใน LINE ใส่หมวดรายจ่ายทั้งหมด + รายรับ + ยกเลิก ได้ในขีดจำกัด 13 ปุ่ม', () => {
  assert.ok(EXPENSE_CATEGORIES.length + 2 <= 13);
  // ป้ายปุ่ม "<ไอคอน> <ชื่อ>" ต้องไม่เกิน 20 ตัวอักษร
  for (const c of CATEGORIES) assert.ok(Array.from(`${c.icon} ${c.name}`).length <= 20, c.name);
});

test('คำที่ใช้เดาหมวด: มีเฉพาะหมวดรายจ่ายที่มีคำ และคำรายรับแยกไว้', () => {
  assert.ok(!(DEFAULT_CATEGORY in CATEGORY_KEYWORDS));
  assert.ok(!(INCOME_CATEGORY in CATEGORY_KEYWORDS));
  assert.ok(INCOME_KEYWORDS.includes('เงินเดือน'));
});

test('icon(): หมวดที่รู้จักได้ไอคอนของหมวด ที่ไม่รู้จักได้ 📌', () => {
  assert.equal(icon('อาหาร'), '🍜');
  assert.equal(icon('รายรับ'), '💰');
  assert.equal(icon('หมวดที่ไม่มี'), DEFAULT_ICON);
  assert.equal(icon(undefined), DEFAULT_ICON);
});

test('publicCategories(): ส่งแค่ชื่อ ไอคอน ชนิด ตามลำดับเดิม', () => {
  const pub = publicCategories();
  assert.deepEqual(pub.map((c) => c.name), ALL_CATEGORIES);
  assert.ok(pub.every((c) => Object.keys(c).sort().join() === 'icon,name,type'));
});

test('parser.js ส่งต่อค่าชุดเดียวกัน (โค้ดเดิมที่ import จาก parser ยังใช้ได้)', () => {
  assert.equal(parser.ALL_CATEGORIES, ALL_CATEGORIES);
  assert.equal(parser.CATEGORY_KEYWORDS, CATEGORY_KEYWORDS);
  assert.equal(parser.INCOME_CATEGORY, INCOME_CATEGORY);
  assert.equal(parser.DEFAULT_CATEGORY, DEFAULT_CATEGORY);
});
