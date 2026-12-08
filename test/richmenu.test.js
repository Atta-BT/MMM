// เมนูการ์ดด้านล่างแชต LINE (PLAN 3.2): ช่องครบไม่ซ้อนกัน และทุกปุ่มเป็นคำสั่งที่บอทตอบได้
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir, removeDir, ROOT } from './helpers.js';
import { RICH_MENU, RICH_MENU_TEXTS, richMenuAreas } from '../src/richmenu.js';

const URL_ = 'https://money.example.com/';

describe('ช่องของเมนู', () => {
  const areas = richMenuAreas(URL_);

  test('6 ช่อง ปูเต็มรูป 2500x1686 พอดี ไม่ซ้อน ไม่มีช่องว่าง', () => {
    assert.equal(areas.length, 6);
    const { width: W, height: H } = RICH_MENU;
    let total = 0;
    for (const { bounds: b } of areas) {
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= W && b.y + b.height <= H, JSON.stringify(b));
      total += b.width * b.height;
    }
    assert.equal(total, W * H);
    for (let i = 0; i < areas.length; i++) {
      for (let j = i + 1; j < areas.length; j++) {
        const a = areas[i].bounds, b = areas[j].bounds;
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        assert.ok(!overlap, `ช่อง ${i} ซ้อนกับ ${j}`);
      }
    }
  });

  test('รูปเมนูมีอยู่จริง ขนาดตรงกับที่ประกาศ และไม่เกิน 1 MB (ข้อจำกัด LINE)', () => {
    const buf = fs.readFileSync(path.join(ROOT, 'assets', 'richmenu.png'));
    assert.equal(buf.readUInt32BE(16), RICH_MENU.width);
    assert.equal(buf.readUInt32BE(20), RICH_MENU.height);
    assert.ok(buf.length <= 1024 * 1024);
  });

  test('ป้ายปุ่มไม่เกิน 20 ตัว ชื่อแถบเมนูไม่เกิน 14 ตัว (ข้อจำกัด LINE)', () => {
    for (const { action } of areas) assert.ok(Array.from(action.label).length <= 20);
    assert.ok(Array.from(RICH_MENU.chatBarText).length <= 14);
  });

  test('ปุ่มหน้าเว็บ: มี PUBLIC_URL → เปิดในเบราว์เซอร์ของเครื่อง / ไม่มี → ส่งคำว่า "เว็บ"', () => {
    assert.deepEqual(areas[4].action, { type: 'uri', label: 'หน้าเว็บ', uri: 'https://money.example.com/?openExternalBrowser=1' });
    assert.deepEqual(richMenuAreas('').at(4).action, { type: 'message', label: 'หน้าเว็บ', text: 'เว็บ' });
  });

  test('ทุกข้อความที่ปุ่มส่ง อยู่ในรายการคำเมนู (RICH_MENU_TEXTS)', () => {
    const texts = richMenuAreas('').map((a) => a.action.text);
    assert.deepEqual([...texts].sort(), [...RICH_MENU_TEXTS].sort());
  });
});

describe('กดปุ่มเมนูในแชต', () => {
  let dir, repo, bot, user;
  before(async () => {
    dir = tempDir();
    process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
    process.env.PUBLIC_URL = URL_;
    delete process.env.WEB_PASSWORD;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
    repo = await import('../src/db.js');
    bot = await import('../src/bot.js');
    user = repo.createUser({ name: 'Carol', username: 'carol', password: 'pass-carol' });
  });
  after(() => {
    repo?.db.close();
    removeDir(dir);
  });

  const textOf = (r) => (typeof r === 'string' ? r : r.text);
  const count = () => repo.recentTx(user.id, 1000).length;

  test('ยังไม่มีรายการ: ทุกปุ่มตอบได้ ไม่จดเป็นรายการ ไม่บอกว่าอ่านไม่ออก', () => {
    for (const t of RICH_MENU_TEXTS) {
      const r = bot.handleText(user, t);
      assert.ok(textOf(r), t);
      assert.doesNotMatch(textOf(r), /อ่านไม่ออก|ไม่เข้าใจ/, t);
    }
    assert.equal(count(), 0);
  });

  test('แต่ละปุ่มได้คำตอบที่ถูกเรื่อง', () => {
    bot.handleText(user, 'ข้าว 60');
    const n = count();
    assert.match(textOf(bot.handleText(user, 'วันนี้')), /ข้าว/);
    assert.match(textOf(bot.handleText(user, 'สรุป')), /สรุป|เดือน/);
    assert.match(textOf(bot.handleText(user, 'บิล')), /บิล/);
    const edit = bot.handleText(user, 'แก้');
    assert.match(edit.text, /จะแก้รายการไหน/);
    assert.ok(edit.quick.some((q) => q.label.startsWith('ข้าว')));
    assert.match(textOf(bot.handleText(user, 'เว็บ')), /money\.example\.com/);
    assert.match(textOf(bot.handleText(user, 'ช่วย')), /ข้าว 60/);
    assert.equal(count(), n);
  });

  for (const field of ['amount', 'note']) {
    test(`กำลังแก้${field === 'amount' ? 'จำนวนเงิน' : 'ชื่อรายการ'}อยู่ แล้วกดปุ่มเมนู → เลิกแก้ ทำตามเมนู ไม่เอาคำเมนูไปเป็นค่าใหม่`, () => {
      const tx = repo.lastTx(user.id);
      for (const t of RICH_MENU_TEXTS) {
        bot.handlePostback(user, `ask:${tx.id}:${field}`);
        bot.handleText(user, t);
        assert.deepEqual(repo.getTx(user.id, tx.id), tx, `กด "${t}" ระหว่างแก้แล้วรายการเปลี่ยน`);
      }
    });
  }
});
