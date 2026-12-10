// การ์ด Flex Message ใน LINE (PLAN 3.3): วันนี้ / สรุป / บิล / แจ้งเตือนสรุปวันที่ 1
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, removeDir } from './helpers.js';

let dir, repo, bot, flex, time;
before(async () => {
  dir = tempDir();
  process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
  process.env.PUBLIC_URL = 'https://money.example.com';
  delete process.env.WEB_PASSWORD;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
  flex = await import('../src/flex.js');
  time = await import('../src/time.js');
});
after(() => {
  repo?.db.close();
  removeDir(dir);
});

let seq = 0;
const newUser = (o = {}) => {
  const u = repo.createUser({ name: 'U', username: `flex${++seq}`, password: 'pass-12345' });
  if (Object.keys(o).length) repo.updateRemindSettings(u.id, o);
  return repo.getUser(u.id);
};
const icon = () => '📌';

/** เดินทุกโหนดในการ์ด */
function* walk(node) {
  if (!node || typeof node !== 'object') return;
  yield node;
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) for (const x of v) yield* walk(x);
    else if (typeof v === 'object') yield* walk(v);
  }
}
/** ข้อจำกัดของ LINE ที่ถ้าผิด LINE จะไม่ส่งข้อความทั้งข้อความ */
function assertValidBubble(b) {
  assert.equal(b.type, 'bubble');
  assert.ok(JSON.stringify(b).length < 30_000, 'การ์ดใหญ่เกิน 30 KB');
  for (const n of walk(b)) {
    if (n.type === 'text') assert.ok(typeof n.text === 'string' && n.text.trim(), 'ข้อความว่างในการ์ด (LINE ไม่รับ)');
    if (n.type === 'button') {
      // ป้ายปุ่มในการ์ดได้ไม่เกิน 40 ตัว (ตรวจกับ LINE validate API แล้ว; ปุ่ม Quick Reply ได้แค่ 20)
      assert.ok(n.action.label && Array.from(n.action.label).length <= 40, `ป้ายปุ่มยาวเกิน: ${n.action.label}`);
      if (n.action.type === 'uri') assert.match(n.action.uri, /^https:\/\//);
    }
    if (n.type === 'box') assert.ok(Array.isArray(n.contents));
  }
}
const allText = (b) => [...walk(b)].filter((n) => n.type === 'text').map((n) => n.text).join('\n');

describe('การ์ด (src/flex.js)', () => {
  test('วันนี้: แสดงรายการ ยอดรวม ไม่เกิน 20 แถว (บอกจำนวนที่ซ่อน)', () => {
    const txs = Array.from({ length: 25 }, (_, i) => ({ type: 'expense', amount: i + 1, category: 'อาหาร', note: `รายการ${i + 1}` }));
    const b = flex.todayBubble({ dateLabel: '8 ธ.ค.', txs, icon, totalExpense: 325, totalIncome: 0 });
    assertValidBubble(b);
    const t = allText(b);
    assert.match(t, /25 รายการ/);
    assert.match(t, /ก่อนหน้าอีก 5 รายการ/);
    assert.match(t, /รายการ25/); // แสดงรายการล่าสุด
    assert.doesNotMatch(t, /รายการ5\b/);
    assert.match(t, /รวมจ่าย[\s\S]*325 บาท/);
  });

  test('วันนี้: รายการไม่มีชื่อ ใช้ชื่อหมวดแทน (ไม่มีข้อความว่าง)', () => {
    const b = flex.todayBubble({ dateLabel: '8 ธ.ค.', txs: [{ type: 'income', amount: 500, category: 'รายรับ', note: '' }], icon, totalExpense: 0, totalIncome: 500 });
    assertValidBubble(b);
    assert.match(allText(b), /\+500 บาท/);
  });

  test('สรุป: คงเหลือติดลบแสดงเครื่องหมายลบ หมวดไม่เกิน 8 ปุ่มเว็บเปิดนอก LINE', () => {
    const byCategory = Array.from({ length: 12 }, (_, i) => ({ category: `หมวด${i}`, total: 100 - i }));
    const s = { income: 100, expense: 1000, balance: -900, byCategory };
    const b = flex.summaryBubble({ title: 'ธันวาคม 2569', s, icon, webUrl: 'https://money.example.com/', isCurrent: true });
    assertValidBubble(b);
    const t = allText(b);
    assert.match(t, /-900 บาท/);
    assert.match(t, /หมวด7/);
    assert.doesNotMatch(t, /หมวด8/);
    const uri = [...walk(b)].find((n) => n.action?.type === 'uri').action.uri;
    assert.equal(uri, 'https://money.example.com/?openExternalBrowser=1');
  });

  test('สรุป: ไม่มีรายจ่าย (มีแต่รายรับ) ไม่หารด้วยศูนย์', () => {
    const b = flex.summaryBubble({ title: 'x', s: { income: 5000, expense: 0, balance: 5000, byCategory: [] }, icon, isCurrent: false });
    assertValidBubble(b);
    assert.doesNotMatch(JSON.stringify(b), /NaN|Infinity/);
  });

  test('บิล: สถานะแต่ละแบบ และยอดที่ยังไม่จ่าย', () => {
    const bills = [
      { name: 'ค่าเน็ต', amount: 599, paid: true, daysLeft: 3, dueDay: 5 },
      { name: 'ค่าไฟ', amount: 800, paid: false, daysLeft: -2, dueDay: 1 },
      { name: 'ค่าน้ำ', amount: 150, paid: false, daysLeft: 0, dueDay: 3 },
      { name: 'ค่าโทรศัพท์', amount: 399, paid: false, daysLeft: 2, dueDay: 5 },
      { name: 'ค่าห้อง', amount: 4500, paid: false, daysLeft: 20, dueDay: 28 },
    ];
    const b = flex.billsBubble({ bills, unpaidTotal: 5849 });
    assertValidBubble(b);
    const t = allText(b);
    for (const s of ['จ่ายแล้ว', 'เลยกำหนด 2 วัน', 'ครบกำหนดวันนี้', 'อีก 2 วัน', 'วันที่ 28', '5,849 บาท']) assert.match(t, new RegExp(s));
  });

  test('บิล + รายการประจำ (จดให้เอง) ในการ์ดเดียว · มีแต่รายการประจำก็ยังเป็นการ์ดที่ถูกต้อง', () => {
    const auto = [
      { name: 'เงินเดือน', amount: 30000, type: 'income', active: true, status: 'จดให้ 25 ธ.ค.' },
      { name: 'ค่าผ่อนรถ', amount: 8500, type: 'expense', active: false, status: '⏸️ หยุดไว้' },
    ];
    const both = flex.billsBubble({ bills: [{ name: 'ค่าเน็ต', amount: 599, paid: false, daysLeft: 2, dueDay: 5 }], unpaidTotal: 599, auto });
    assertValidBubble(both);
    assert.match(allText(both), /🔔 เตือนแล้วรอกดจ่าย[\s\S]*ค่าเน็ต[\s\S]*ยังไม่จ่ายรวม[\s\S]*🤖 จดให้เอง[\s\S]*\+30,000 บาท[\s\S]*⏸️ หยุดไว้/);
    const onlyAuto = flex.billsBubble({ bills: [], unpaidTotal: 0, auto });
    assertValidBubble(onlyAuto);
    assert.doesNotMatch(allText(onlyAuto), /ยังไม่จ่ายรวม|🔔/);
    assertValidBubble(flex.billsBubble({ bills: [], unpaidTotal: 0 }));
  });
});

describe('ตอบในแชต', () => {
  let u;
  before(() => {
    u = newUser();
    bot.handleText(u, 'ข้าว 60');
    bot.handleText(u, '+โบนัส 1000');
    repo.addBill(u.id, { name: 'ค่าเน็ต', amount: 599, due_day: 5 });
  });

  for (const [cmd, title] of [['วันนี้', '📅 วันนี้'], ['สรุป', '📊 สรุป'], ['บิล', '🧾 บิล & รายการประจำ']]) {
    test(`"${cmd}" → การ์ด + ข้อความแจ้งเตือน (altText) + ปุ่มเมนู`, () => {
      const r = bot.handleText(u, cmd);
      assertValidBubble(r.flex);
      assert.equal(allText(r.flex).split('\n')[0], title);
      const [msg] = bot.toMessages(r);
      assert.equal(msg.type, 'flex');
      assert.ok(msg.altText.length > 0 && msg.altText.length <= 400);
      assert.ok(msg.altText.startsWith(title.split(' ')[0]));
      assert.ok(msg.quickReply.items.length >= 1);
    });
  }

  test('ยังไม่มีข้อมูล → ข้อความธรรมดา ไม่ส่งการ์ดว่าง', () => {
    const empty = newUser();
    for (const cmd of ['วันนี้', 'สรุป', 'บิล']) {
      const r = bot.handleText(empty, cmd);
      assert.equal(typeof r === 'string' ? undefined : r.flex, undefined, cmd);
    }
  });
});

describe('ส่งหลายข้อความในคำขอเดียว (toMessages)', () => {
  test('ข้อความเดียว → array 1 ชิ้นเหมือนเดิม', () => {
    assert.deepEqual(bot.toMessages('สวัสดี'), [{ type: 'text', text: 'สวัสดี' }]);
  });

  test('หลายข้อความ → ปุ่ม Quick Reply อยู่ที่ข้อความสุดท้ายเท่านั้น ไม่เกิน 5 ชิ้น', () => {
    const q = [{ type: 'message', label: 'a', text: 'a' }];
    const out = bot.toMessages([{ text: '1', quick: q }, { text: '2', quick: q }, { text: '3', quick: q }]);
    assert.deepEqual(out.map((m) => !!m.quickReply), [false, false, true]);
    assert.equal(bot.toMessages(Array.from({ length: 8 }, (_, i) => String(i))).length, 5);
  });
});

describe('แจ้งเตือนวันที่ 1: สรุปเดือนที่แล้วเป็นการ์ด', () => {
  const at = (date) => ({ ...time.now(), date, month: date.slice(0, 7), day: Number(date.slice(8)), weekday: new Date(date + 'T00:00:00Z').getUTCDay(), hour: 23 });

  test('มีแต่สรุป → การ์ดเดียว มีข้อความแจ้งเตือนและปุ่ม', () => {
    const u = newUser();
    repo.addTx(u.id, { type: 'expense', amount: 120, category: 'อาหาร', note: 'ข้าว', date: '2026-11-15' });
    const msg = bot.buildDailyReminder(u, at('2026-12-01'));
    assert.ok(!Array.isArray(msg));
    assertValidBubble(msg.flex);
    assert.match(msg.text, /สรุป พฤศจิกายน 2569/);
    assert.match(allText(msg.flex), /พฤศจิกายน 2569/);
    assert.match(allText(msg.flex), /120/);
    // ปุ่มในการ์ดพาไปดูเดือนนี้ (ไม่ใช่ "ดูเดือนที่แล้ว" เพราะการ์ดเป็นเดือนที่แล้วอยู่แล้ว)
    assert.ok([...walk(msg.flex)].some((n) => n.action?.text === 'สรุป'));
    const out = bot.toMessages(msg);
    assert.equal(out.length, 1);
    assert.equal(out[0].type, 'flex');
    assert.ok(out[0].quickReply);
  });

  test('มีบิลต้องจ่าย + สรุป → ข้อความบิลก่อน แล้วการ์ด ใน push เดียว ปุ่มจ่ายอยู่ท้ายสุด', () => {
    const u = newUser();
    repo.addTx(u.id, { type: 'expense', amount: 300, category: 'อาหาร', note: '', date: '2026-11-20' });
    repo.addBill(u.id, { name: 'ค่าไฟ', amount: 800, due_day: 2 });
    const msg = bot.buildDailyReminder(u, at('2026-12-01'));
    assert.ok(Array.isArray(msg) && msg.length === 2);
    assert.match(msg[0].text, /ค่าไฟ/);
    assert.doesNotMatch(msg[0].text, /สรุป พฤศจิกายน/); // ไม่ซ้ำกับการ์ด
    assertValidBubble(msg[1].flex);
    const out = bot.toMessages(msg);
    assert.deepEqual(out.map((m) => m.type), ['text', 'flex']);
    assert.equal(out[0].quickReply, undefined);
    assert.ok(out[1].quickReply.items.some((i) => i.action.text === 'จ่าย ค่าไฟ'));
  });

  test('เดือนที่แล้วไม่มีรายการ → ไม่ส่งการ์ดสรุป', () => {
    const u = newUser();
    assert.equal(bot.buildDailyReminder(u, at('2026-12-01')), null);
  });
});
