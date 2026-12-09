// นำเข้า CSV (PLAN 4.4): อ่านไฟล์, เดาคอลัมน์, แปลงค่า, ตรวจซ้ำ, API ดูตัวอย่าง/นำเข้า/ยกเลิก และข้อมูลแยกรายผู้ใช้
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, sessionCookie } from './helpers.js';
// importcsv.js ไม่แตะ db.js จึง import แบบ static ได้ (ถ้าแตะ db.js จะโยน error เพราะยังไม่ได้ตั้ง DATA_DIR)
import { parseCsv, parseDateCell, parseAmountCell, parseTypeCell, guessHeader, guessMapping, buildItems, markDuplicates } from '../src/importcsv.js';

let srv, repo, time;
before(async () => {
  srv = await startServer();
  process.env.DATA_DIR = srv.dataDir;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  time = await import('../src/time.js');
});
after(async () => {
  repo?.db.close();
  await srv?.stop();
});

let seq = 0;
const PASS = 'pass-12345';
const newUser = () => repo.createUser({ name: 'I', username: `imp${++seq}`, password: PASS });
const call = (u, method, p, body) => api(srv.base, method, p, { auth: { username: u.username, password: PASS }, body });
const txs = (u) => repo.db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY date, id').all(u.id);
const EXPORT_HEADER = 'date,type,amount,category,note,source,account';

describe('อ่านไฟล์และแปลงค่า (importcsv.js)', () => {
  test('CSV: BOM, CRLF, เครื่องหมายคำพูด, จุลภาค/ขึ้นบรรทัดในช่อง, บรรทัดว่าง, ตัวคั่น ; และ tab', () => {
    const r = parseCsv('﻿a,b,c\r\n1,"x, ""y""",3\r\n\r\n2,"two\nlines",\n');
    assert.equal(r.delimiter, ',');
    assert.deepEqual(r.rows, [['a', 'b', 'c'], ['1', 'x, "y"', '3'], ['2', 'two\nlines', '']]);
    assert.equal(parseCsv('วันที่;จำนวน\n1/12/2569;60').delimiter, ';');
    assert.deepEqual(parseCsv('a\tb\n1\t2').rows, [['a', 'b'], ['1', '2']]);
    assert.deepEqual(parseCsv('  a , b ').rows, [['a', 'b']]);
  });

  test('วันที่หลายแบบ: ค.ศ./พ.ศ., ปีสองหลัก, ชื่อเดือนไทย/อังกฤษ, มีเวลา, แบบอเมริกัน', () => {
    const cases = {
      '2026-12-09': '2026-12-09', '2026/12/9': '2026-12-09', '9/12/2569': '2026-12-09', '09-12-26': '2026-12-09',
      '9/12/69': '2026-12-09', '9.12.2026': '2026-12-09', '12/25/2026': '2026-12-25', '9 ธ.ค. 69': '2026-12-09',
      '9 ธันวาคม 2569': '2026-12-09', '9 Dec 2026': '2026-12-09', '2026-12-09 10:30:00': '2026-12-09',
      '2026-12-09T10:30:00Z': '2026-12-09', '09/12/2026 14:05': '2026-12-09', '29/2/2567': '2024-02-29',
    };
    for (const [s, want] of Object.entries(cases)) assert.equal(parseDateCell(s), want, s);
    for (const s of ['31/02/2026', '2026-13-01', 'abc', '', '9 ไม่ใช่เดือน 69', '123']) assert.equal(parseDateCell(s), null, s);
  });

  test('จำนวนเงิน: หลักพัน, ติดลบ, วงเล็บ, ฿/บาท, ทศนิยมแบบยุโรป', () => {
    const cases = { '1,234.50': 1234.5, '-60': -60, '(60)': -60, '60-': -60, '฿60': 60, '60 บาท': 60, '+5': 5, '.5': 0.5, '1.234,50': 1234.5, '60,5': 60.5, '1,000': 1000, '0': 0 };
    for (const [s, want] of Object.entries(cases)) assert.equal(parseAmountCell(s), want, s);
    for (const s of ['abc', '', '1.2.3', '60 กว่า']) assert.equal(parseAmountCell(s), null, s);
  });

  test('ประเภท', () => {
    assert.deepEqual(['expense', 'รายจ่าย', 'จ่าย', 'income', 'รายรับ', 'Credit', ''].map(parseTypeCell), ['expense', 'expense', 'expense', 'income', 'income', 'income', '']);
    assert.equal(parseTypeCell('โอน'), null);
  });

  test('เดาคอลัมน์: ไฟล์ที่ส่งออกจากระบบ, หัวภาษาไทย, ไม่มีหัว', () => {
    const exp = parseCsv(`${EXPORT_HEADER}\n2026-12-01,expense,60,อาหาร,ข้าว,web,เงินสด`).rows;
    assert.ok(guessHeader(exp));
    assert.deepEqual(guessMapping(exp[0], exp.slice(1)), { date: 0, type: 1, amount: 2, category: 3, note: 4, account: 6 });
    const th = parseCsv('วันที่,รายการ,จำนวนเงิน (บาท),หมวดหมู่\n1/12/2569,ข้าว,60,อาหาร').rows;
    assert.deepEqual(guessMapping(th[0], th.slice(1)), { date: 0, type: -1, amount: 2, category: 3, note: 1, account: -1 });
    const raw = parseCsv('1/12/2569,ข้าวมันไก่,-50\n2/12/2569,เงินเดือน,30000').rows;
    assert.equal(guessHeader(raw), false);
    assert.deepEqual(guessMapping(null, raw), { date: 0, type: -1, amount: 2, category: -1, note: 1, account: -1 });
  });

  test('แปลงแถว: ประเภทจากเครื่องหมาย, เดาหมวด, หมวดตัวพิมพ์ต่าง, กระเป๋า, แถวผิด', () => {
    const accounts = [{ id: 1, name: 'เงินสด', type: 'cash' }, { id: 2, name: 'กสิกร', type: 'bank' }, { id: 3, name: 'บัตรเก่า', type: 'credit', archived: true }];
    const rows = [
      ['1/12/2569', 'ข้าวมันไก่', '-50', '', 'กสิ'],
      ['2/12/2569', 'เงินเดือน', '30000', '', ''],
      ['3/12/2569', 'ของ', '-100', 'ของใช้บ้าน', 'บัตรเก่า'],
      ['4/12/2569', 'x', '-10', '', 'ทองคำ'],
      ['ไม่ใช่วันที่', 'x', '10', '', ''],
      ['5/12/2569', 'x', 'abc', '', ''],
      ['6/12/2569', 'x', '0', '', ''],
      ['1/1/2540', 'เก่ามาก', '10', '', ''],
    ];
    const mapping = { date: 0, note: 1, amount: 2, category: 3, account: 4, type: -1 };
    const items = buildItems(rows, { mapping, defaultType: 'sign', firstLine: 2, today: '2026-12-09', accounts });
    const [a, b, c, d, ...bad] = items;
    assert.deepEqual([a.type, a.amount, a.category, a.account_id, a.line], ['expense', 50, 'อาหาร', 2, 2]);
    assert.deepEqual([b.type, b.category, b.account_id], ['income', 'รายรับ', null]);
    assert.deepEqual([c.category, c.account_id], ['ของใช้บ้าน', 3], 'หมวดใหม่เก็บตามไฟล์ กระเป๋าที่ปิดใช้ชื่อตรงกันใช้ได้');
    assert.equal(d.account_id, null);
    assert.match(d.warning, /ไม่พบกระเป๋า "ทองคำ"/);
    assert.ok(bad.every((t) => t.status === 'error'));
    assert.deepEqual(bad.map((t) => t.line), [6, 7, 8, 9]);
    assert.match(bad[0].error, /อ่านวันที่ไม่ได้/);
    assert.match(bad[1].error, /อ่านจำนวนเงินไม่ได้/);
    assert.match(bad[2].error, /เป็น 0/);
    assert.match(bad[3].error, /นอกช่วง/);
    const typed = buildItems([['2026-12-01', 'โอน', '5']], { mapping: { date: 0, type: 1, amount: 2, note: -1, category: -1, account: -1 }, today: '2026-12-09' });
    assert.match(typed[0].error, /ประเภทต้องเป็น/);
  });

  test('ตรวจซ้ำแบบนับคู่: ในระบบมี 1 ในไฟล์มี 2 → ซ้ำ 1 ใหม่ 1 (ไม่สนตัวพิมพ์/ช่องว่าง)', () => {
    const items = [
      { status: 'ok', date: '2026-12-01', amount: 60, note: 'ข้าว' },
      { status: 'ok', date: '2026-12-01', amount: 60, note: 'ข้าว' },
      { status: 'ok', date: '2026-12-01', amount: 65, note: 'Coffee  Shop' },
      { status: 'ok', date: '2026-12-02', amount: 60, note: 'ข้าว' },
      { status: 'error', date: '2026-12-01', amount: 60, note: 'ข้าว' },
    ];
    markDuplicates(items, [{ date: '2026-12-01', amount: 60, note: 'ข้าว' }, { date: '2026-12-01', amount: 65.0, note: 'coffee shop' }]);
    assert.deepEqual(items.map((t) => t.status), ['dup', 'ok', 'dup', 'ok', 'error']);
  });
});

describe('API /api/import', () => {
  const csv = (lines) => [EXPORT_HEADER, ...lines].join('\n');

  test('ส่งออกแล้วนำเข้าให้อีกคน: ได้รายการเหมือนเดิม, กระเป๋าจับคู่ตามชื่อ, source = import', async () => {
    const a = newUser();
    const b = newUser();
    const aBank = repo.addAccount(a.id, { name: 'กสิกร', type: 'bank' });
    const bBank = repo.addAccount(b.id, { name: 'กสิกร', type: 'bank' });
    repo.addTx(a.id, { type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าว, ไข่ "ดาว"', date: '2026-11-01' });
    repo.addTx(a.id, { type: 'income', amount: 30000, category: 'รายรับ', note: 'เงินเดือน', date: '2026-11-25', account_id: aBank.id });
    repo.addTx(a.id, { type: 'expense', amount: 12.5, category: 'เดินทาง', note: '', date: '2026-11-03' });
    const cookie = await sessionCookie(srv.base, { username: a.username, password: PASS });
    const text = await (await fetch(srv.base + '/api/export.csv?all=1', { headers: { cookie } })).text();

    const pv = await call(b, 'POST', '/api/import/preview', { text });
    assert.equal(pv.status, 200);
    assert.equal(pv.body.header, true);
    assert.deepEqual(pv.body.counts, { ok: 3, dup: 0, error: 0 });
    assert.equal(pv.body.headers[0], 'date');
    assert.equal(pv.body.preview.length, 3);
    const im = await call(b, 'POST', '/api/import', { text });
    assert.equal(im.status, 201);
    assert.equal(im.body.imported, 3);
    assert.deepEqual([im.body.from, im.body.to], ['2026-11-01', '2026-11-25']);
    const got = txs(b).map((t) => [t.date, t.type, t.amount, t.category, t.note, t.source, t.account_id]);
    assert.deepEqual(got, [
      ['2026-11-01', 'expense', 60, 'อาหาร', 'ข้าว, ไข่ "ดาว"', 'import', repo.defaultAccountId(b.id)],
      ['2026-11-03', 'expense', 12.5, 'เดินทาง', '', 'import', repo.defaultAccountId(b.id)],
      ['2026-11-25', 'income', 30000, 'รายรับ', 'เงินเดือน', 'import', bBank.id],
    ]);
  });

  test('นำเข้าไฟล์เดิมซ้ำ: ซ้ำทั้งหมด ข้ามได้ หรือเลือกนำเข้าซ้ำ', async () => {
    const u = newUser();
    const text = csv(['2026-12-01,expense,60,อาหาร,ข้าว,web,', '2026-12-02,expense,45,อาหาร,กาแฟ,web,']);
    assert.equal((await call(u, 'POST', '/api/import', { text })).body.imported, 2);
    const pv = await call(u, 'POST', '/api/import/preview', { text });
    assert.deepEqual(pv.body.counts, { ok: 0, dup: 2, error: 0 });
    assert.equal(pv.body.dups[0].line, 2);
    const skip = await call(u, 'POST', '/api/import', { text });
    assert.equal(skip.status, 400);
    assert.match(skip.body.error, /ไม่มีรายการให้นำเข้า/);
    const again = await call(u, 'POST', '/api/import', { text, skip_duplicates: false });
    assert.equal(again.body.imported, 2);
    assert.equal(txs(u).length, 4);
  });

  test('ตรวจซ้ำเฉพาะข้อมูลของตัวเอง', async () => {
    const a = newUser();
    const b = newUser();
    repo.addTx(a.id, { type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าว', date: '2026-12-01' });
    const pv = await call(b, 'POST', '/api/import/preview', { text: csv(['2026-12-01,expense,60,อาหาร,ข้าว,web,']) });
    assert.deepEqual(pv.body.counts, { ok: 1, dup: 0, error: 0 });
  });

  test('ไฟล์จาก Excel: หัวไทย ไม่มีประเภท ใช้เครื่องหมาย, แถวผิดข้ามไป, จับคู่คอลัมน์เอง', async () => {
    const u = newUser();
    const text = 'วันที่;รายการ;จำนวนเงิน\n1/12/2569;ข้าวมันไก่;-50\n2/12/2569;เงินเดือน;30.000,00\nผิด;x;1\n';
    const pv = await call(u, 'POST', '/api/import/preview', { text, default_type: 'sign' });
    assert.deepEqual(pv.body.mapping, { date: 0, type: -1, amount: 2, category: -1, note: 1, account: -1 });
    assert.deepEqual(pv.body.counts, { ok: 2, dup: 0, error: 1 });
    assert.equal(pv.body.errors[0].line, 4);
    assert.deepEqual(pv.body.sample[0], ['1/12/2569', 'ข้าวมันไก่', '-50']);
    const im = await call(u, 'POST', '/api/import', { text, default_type: 'sign' });
    assert.deepEqual([im.body.imported, im.body.skipped_error], [2, 1]);
    assert.deepEqual(txs(u).map((t) => [t.type, t.amount, t.category]), [['expense', 50, 'อาหาร'], ['income', 30000, 'รายรับ']]);

    // สลับคอลัมน์เอง: ใช้ "รายการ" เป็นหมวด
    const own = await call(u, 'POST', '/api/import/preview', { text, mapping: { date: 0, amount: 2, category: 1 } });
    assert.equal(own.body.preview[0].category, 'ข้าวมันไก่');
    assert.equal(own.body.preview[0].note, '');
  });

  test('ยังไม่ได้เลือกคอลัมน์วันที่/จำนวนเงิน: ดูตัวอย่างได้แต่นำเข้าไม่ได้', async () => {
    const u = newUser();
    const text = 'a,b\nx,y';
    const pv = await call(u, 'POST', '/api/import/preview', { text });
    assert.equal(pv.status, 200);
    assert.match(pv.body.problem, /วันที่.*จำนวนเงิน/);
    assert.equal((await call(u, 'POST', '/api/import', { text })).status, 400);
  });

  test('ตรวจข้อมูลที่ส่งมา', async () => {
    const u = newUser();
    const text = csv(['2026-12-01,expense,60,อาหาร,ข้าว,web,']);
    const bad = [
      {}, { text: '' }, { text: '   ' }, { text: 123 },
      { text, mapping: { date: 0, amount: 0 } }, { text, mapping: { date: 0, amount: 99 } }, { text, mapping: { date: 'x' } }, { text, mapping: [] },
      { text, default_type: 'x' },
      { text: [EXPORT_HEADER, ...Array.from({ length: 5001 }, () => '2026-12-01,expense,1,อาหาร,x,web,')].join('\n') },
    ];
    for (const body of bad) {
      const r = await call(u, 'POST', '/api/import/preview', body);
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
    }
    assert.equal(txs(u).length, 0);
  });

  test('ยกเลิกการนำเข้า: ลบเฉพาะรายการที่นำเข้าของตัวเอง', async () => {
    const a = newUser();
    const b = newUser();
    const own = repo.addTx(a.id, { type: 'expense', amount: 1, category: 'อาหาร', note: 'จดเอง', date: '2026-12-01' });
    const other = repo.addTx(b.id, { type: 'expense', amount: 1, category: 'อาหาร', note: 'ของคนอื่น', date: '2026-12-01', source: 'import' });
    const im = await call(a, 'POST', '/api/import', { text: csv(['2026-12-02,expense,60,อาหาร,ข้าว,web,', '2026-12-03,expense,45,อาหาร,กาแฟ,web,']) });
    const r = await call(a, 'POST', '/api/import/undo', { ids: [...im.body.ids, own.id, other.id] });
    assert.equal(r.status, 200);
    assert.equal(r.body.deleted, 2);
    assert.deepEqual(txs(a).map((t) => t.note), ['จดเอง']);
    assert.ok(repo.getTx(b.id, other.id), 'ของคนอื่นยังอยู่');
    for (const body of [{}, { ids: [] }, { ids: ['1'] }, { ids: [1.5] }, { ids: 'x' }]) {
      assert.equal((await call(a, 'POST', '/api/import/undo', body)).status, 400, JSON.stringify(body));
    }
  });

  test('ต้องเข้าสู่ระบบ', async () => {
    const r = await api(srv.base, 'POST', '/api/import/preview', { body: { text: 'a' } });
    assert.equal(r.status, 401);
  });

  test('วันที่ล่วงหน้าเกิน 1 ปีไม่รับ', async () => {
    const u = newUser();
    const far = time.addDays(time.now().date, 400);
    const pv = await call(u, 'POST', '/api/import/preview', { text: csv([`${far},expense,60,อาหาร,ข้าว,web,`]) });
    assert.equal(pv.body.counts.error, 1);
  });
});
