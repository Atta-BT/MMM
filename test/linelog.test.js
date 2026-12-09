// log การใช้งาน LINE: บอกได้ว่าคำสั่งไหนใช้ไม่ได้ โดยไม่เก็บยอดเงินหรือข้อความของคนที่ยังไม่เชื่อม
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, removeDir } from './helpers.js';

let dir, repo, bot;
before(async () => {
  dir = tempDir();
  process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
  delete process.env.WEB_PASSWORD;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
});
after(() => {
  repo?.db.close();
  removeDir(dir);
});

const user = { id: 1, username: 'somchai' };

test('จดสำเร็จ: บอกผล แต่ไม่เก็บยอดเงินและไม่เก็บข้อความที่พิมพ์', () => {
  const line = bot.lineLogLine(user, 'ข้อความ(text)', { text: '✅ บันทึกรายจ่าย 1,234.50 บาท\n🍜 ข้าวมันไก่ · อาหาร' }, 'ข้าวมันไก่ 1234.50', 12);
  assert.equal(line, '[line] somchai ข้อความ(text) → ✅ บันทึกรายจ่าย # บาท (12 ms)');
});

test('ไม่เข้าใจ: เก็บคำที่พิมพ์ไว้ (ตัวเลขเป็น #) เพื่อดูว่าคนพิมพ์อะไร', () => {
  const line = bot.lineLogLine(user, 'ข้อความ(text)', 'ไม่เข้าใจครับ 😅 ลองพิมพ์ เช่น "ข้าว 60"', 'ข้าว 50@scb', 3);
  assert.match(line, /"ข้าว #@scb" → ไม่เข้าใจครับ/);
  assert.doesNotMatch(line, /50|60/);
});

test('คนที่ยังไม่เชื่อม: ไม่เก็บข้อความ (อาจเป็นรหัสเชื่อม)', () => {
  const line = bot.lineLogLine(null, 'ข้อความ(text)', 'รหัสเชื่อมไม่ถูกต้องครับ', 'เชื่อม ABC123', 1);
  assert.doesNotMatch(line, /ABC123/);
  assert.match(line, /ยังไม่เชื่อม/);
});

test('ข้อความยาวถูกตัด และหลายข้อความใช้ข้อความสุดท้าย', () => {
  const line = bot.lineLogLine(user, 'ปุ่ม(edit)', [{ text: 'ก' }, { text: 'ข'.repeat(100) }], null, 5);
  assert.match(line, /→ ข{40} \(5 ms\)$/);
});
