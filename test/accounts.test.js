// กระเป๋าเงิน (PLAN 4.2): กระเป๋าหลัก, ยอดคงเหลือ, โอนระหว่างกระเป๋า, API, @กระเป๋า และคำสั่ง LINE
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api } from './helpers.js';
import { parseTransfer, findAccount, findAccountByName, parseEntryAccount, guessAccountType, cleanAccountName } from '../src/accounts.js';
import { parseEntry } from '../src/parser.js';

let srv, repo, bot, time;
before(async () => {
  srv = await startServer(); // ตั้ง DATA_DIR ชั่วคราวให้แล้ว
  process.env.DATA_DIR = srv.dataDir;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  repo = await import('../src/db.js');
  bot = await import('../src/bot.js');
  time = await import('../src/time.js');
});
after(async () => {
  repo?.db.close();
  await srv?.stop();
});

let seq = 0;
const PASS = 'pass-12345';
const newUser = () => repo.createUser({ name: 'W', username: `wal${++seq}`, password: PASS });
const auth = (u) => ({ username: u.username, password: PASS });
const call = (u, method, p, body) => api(srv.base, method, p, { auth: auth(u), body });
const today = () => time.now().date;
const textOf = (r) => (typeof r === 'string' ? r : r.text);
const balances = (u) => Object.fromEntries(repo.listAccounts(u.id).map((a) => [a.name, a.balance]));
const add = (u, amount, { type = 'expense', account_id, note = 'x', date = today() } = {}) =>
  repo.addTx(u.id, { type, amount, category: type === 'income' ? 'รายรับ' : 'อาหาร', note, date, account_id });

describe('ตัวช่วย (accounts.js / parser.js)', () => {
  test('@กระเป๋า ในข้อความจด: มีช่อง account เฉพาะเมื่อระบุ และไม่จับอีเมล', () => {
    assert.equal(parseEntry('ข้าว 60 @บัตร').account, 'บัตร');
    assert.equal(parseEntry('@กสิกร +เงินเดือน 30000').type, 'income');
    assert.equal(parseEntry('@กสิกร +เงินเดือน 30000').account, 'กสิกร');
    assert.ok(!('account' in parseEntry('ข้าว 60')));
    assert.equal(parseEntry('ส่งเมล a@b.com 50').note, 'ส่งเมล a@b.com');
    assert.ok(!('account' in parseEntry('ส่งเมล a@b.com 50')));
  });

  test('อ่านคำสั่งโอน: จำนวนก่อน/หลัง, > → ไป, จาก; ไม่ใช่คำสั่งโอนคืน null', () => {
    assert.deepEqual(parseTransfer('โอน 5000 ธนาคาร > เงินสด'), { amount: 5000, from: 'ธนาคาร', to: 'เงินสด' });
    assert.deepEqual(parseTransfer('โอน 5,000 บาท จาก กสิกร ไป เงินสด'), { amount: 5000, from: 'กสิกร', to: 'เงินสด' });
    assert.deepEqual(parseTransfer('โอน กสิกร > บัตร 1200'), { amount: 1200, from: 'กสิกร', to: 'บัตร' });
    assert.deepEqual(parseTransfer('โอน 300 @กสิกร→@เงินสด'), { amount: 300, from: 'กสิกร', to: 'เงินสด' });
    for (const t of ['โอนค่าห้อง 4500', 'โอน 500 ไปให้แม่', 'โอน 0 ก > ข', 'ข้าว 60']) assert.equal(parseTransfer(t), null, t);
  });

  test('หากระเป๋าจากคำที่พิมพ์ และเดาชนิดจากชื่อ', () => {
    const list = [
      { id: 1, name: 'เงินสด', type: 'cash' }, { id: 2, name: 'กสิกร', type: 'bank' },
      { id: 3, name: 'บัตร KTC', type: 'credit' }, { id: 4, name: 'ทรูมันนี่', type: 'ewallet' },
      { id: 5, name: 'กรุงไทยเก่า', type: 'bank', archived: true },
    ];
    const pick = (w) => findAccount(list, w)?.id ?? null;
    assert.deepEqual(['เงินสด', 'สด', 'กสิ', 'KTC', 'บัตร', 'ธนาคาร', 'wallet', '@ทรู'].map(pick), [1, 1, 2, 3, 3, 2, 4, 4]);
    assert.equal(pick('กรุงไทยเก่า'), null, 'กระเป๋าที่ปิดใช้แล้วเลือกไม่ได้');
    assert.equal(pick('xyz'), null);
    assert.equal(findAccount([...list, { id: 6, name: 'กสิกรออม', type: 'bank' }], 'กสิ'), null, 'กำกวม = ไม่เลือก');
    assert.deepEqual(['บัตร KTC', 'SCB', 'TrueMoney', 'กระปุก'].map(guessAccountType), ['credit', 'bank', 'ewallet', 'cash']);
    assert.ok(cleanAccountName('').error);
    assert.ok(cleanAccountName('a@b').error);
    assert.ok(cleanAccountName('1234').error);
    assert.ok(cleanAccountName('x'.repeat(31)).error);
    assert.equal(cleanAccountName('  บัตร   KTC ').name, 'บัตร KTC');
  });
});

describe('หากระเป๋าแบบที่คนพิมพ์จริง (ทดสอบ LINE 8 ธ.ค.)', () => {
  const list = [
    { id: 1, name: 'เงินสด', type: 'cash' }, { id: 4, name: 'SCB', type: 'bank' },
    { id: 5, name: 'Kasikorn', type: 'bank' }, { id: 6, name: 'Dime', type: 'bank' },
  ];
  const wallet = (text) => {
    const p = parseEntryAccount(text, list);
    return p && { note: p.entry.note, amount: p.entry.amount, account: p.account?.name ?? null, unknown: p.unknown };
  };

  test('ชื่อไทย/อังกฤษของธนาคารเดียวกัน: @กสิกร = Kasikorn, @ไทยพาณิชย์ = SCB', () => {
    for (const w of ['กสิกร', 'kbank', 'K-Bank', 'กสิกรไทย']) assert.equal(findAccount(list, w)?.id, 5, w);
    for (const w of ['ไทยพาณิชย์', 'scb', 'S.C.B']) assert.equal(findAccount(list, w)?.id, 4, w);
    assert.equal(findAccountByName(list, 'cash')?.id, 1);
    assert.equal(findAccountByName(list, 'กรุงไทย'), null, 'ไม่มีกระเป๋าธนาคารนั้น');
    assert.equal(findAccountByName(list, 'kasi'), null, 'ไม่เดาจากบางส่วน');
    const two = [...list, { id: 7, name: 'กสิกร ออม', type: 'bank' }];
    assert.equal(findAccountByName(two, 'kbank'), null, 'มีสองใบ = กำกวม ไม่เลือก');
    assert.equal(findAccountByName(two, 'กสิกร ออม')?.id, 7, 'ชื่อตรงทั้งคำยังเลือกได้');
  });

  test('@ ติดตัวเลข หรือเว้นวรรคหลัง @', () => {
    assert.deepEqual(wallet('ข้าว 50@scb'), { note: 'ข้าว', amount: 50, account: 'SCB', unknown: undefined });
    assert.deepEqual(wallet('ข้าว 50 @ scb'), { note: 'ข้าว', amount: 50, account: 'SCB', unknown: undefined });
    assert.equal(parseEntry('ส่งอีเมล a@b.com 50').account, undefined, 'อีเมลไม่ใช่กระเป๋า');
    assert.equal(wallet('ข้าว 60 @xyz').unknown, 'xyz');
  });

  test('ชื่อกระเป๋าติดกับจำนวนเงิน ไม่ต้องมี @', () => {
    assert.deepEqual(wallet('หมูกระทะ 419 kasikorn'), { note: 'หมูกระทะ', amount: 419, account: 'Kasikorn', unknown: undefined });
    assert.equal(wallet('หมูกระทะ 419 กสิกร').account, 'Kasikorn');
    assert.equal(wallet('ข้าว 60 บาท scb').account, 'SCB');
    assert.deepEqual(wallet('ก๋วยเตี๋ยว scb 60'), { note: 'ก๋วยเตี๋ยว', amount: 60, account: 'SCB', unknown: undefined });
    assert.equal(wallet('+เงินเดือน 30000 kasikorn').account, 'Kasikorn');
    assert.equal(wallet('เมื่อวาน ข้าว 60 dime').account, 'Dime');
  });

  test('คำอื่นที่ไม่ใช่ชื่อกระเป๋า = รายละเอียดตามเดิม', () => {
    assert.deepEqual(wallet('ข้าว 60 ไข่'), { note: 'ข้าว ไข่', amount: 60, account: null, unknown: undefined });
    assert.deepEqual(wallet('ข้าว ไข่ 60'), { note: 'ข้าว ไข่', amount: 60, account: null, unknown: undefined });
    assert.equal(wallet('scb 60').note, 'scb', 'ไม่เหลือชื่อรายการ = ไม่ถือเป็นกระเป๋า');
    assert.equal(wallet('scb 60').account, null);
    assert.equal(wallet('ข้าว 60 บัตร').account, null, 'คำชนิดกระเป๋าไม่นับ (ต้องตรงชื่อ)');
  });
});

describe('กระเป๋าและยอดคงเหลือ (db.js)', () => {
  test('ผู้ใช้ใหม่มีกระเป๋า "เงินสด" เป็นกระเป๋าหลัก รายการที่ไม่ระบุกระเป๋าเข้าที่นี่', () => {
    const u = newUser();
    const [cash] = repo.listAccounts(u.id);
    assert.equal(cash.name, 'เงินสด');
    assert.equal(cash.type, 'cash');
    assert.equal(cash.is_default, true);
    assert.equal(add(u, 60).account_id, cash.id);
  });

  test('ยอด = ตั้งต้น + รายรับ - รายจ่าย ± โอน และยอดรวมไม่นับกระเป๋าที่ปิดใช้', () => {
    const u = newUser();
    const cash = repo.defaultAccountId(u.id);
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank', opening_balance: 10000 }).id;
    const card = repo.addAccount(u.id, { name: 'บัตร', type: 'credit', opening_balance: -500 }).id;
    add(u, 30000, { type: 'income', account_id: bank });
    add(u, 120, { account_id: card });
    add(u, 60);
    repo.addTransfer(u.id, { from: bank, to: cash, amount: 2000 });
    repo.addTransfer(u.id, { from: bank, to: card, amount: 620 }); // จ่ายบัตร
    assert.deepEqual(balances(u), { 'เงินสด': 1940, 'กสิกร': 37380, 'บัตร': 0 });
    assert.equal(repo.accountsTotal(repo.listAccounts(u.id)), 39320);
    repo.updateAccount(u.id, card, { archived: true });
    assert.equal(repo.accountsTotal(repo.listAccounts(u.id)), 39320, 'บัตรยอด 0 ปิดแล้วยอดรวมเท่าเดิม');
    repo.updateAccount(u.id, cash, { opening_balance: 100 });
    assert.equal(balances(u)['เงินสด'], 2040);
  });

  test('การโอนไม่นับเป็นรายรับ/รายจ่าย ในสรุปและงบ', () => {
    const u = newUser();
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' }).id;
    repo.setBudget(u.id, repo.TOTAL_BUDGET, 100);
    repo.addTransfer(u.id, { from: bank, to: repo.defaultAccountId(u.id), amount: 5000 });
    const s = repo.summary(u.id, time.now().month);
    assert.equal(s.income, 0);
    assert.equal(s.expense, 0);
    assert.equal(repo.budgetStatus(u.id, time.now().month).total.spent, 0);
  });

  test('ข้อมูลแยกรายคน: ใช้กระเป๋า/โอนของคนอื่นไม่ได้', () => {
    const a = newUser();
    const b = newUser();
    const aBank = repo.addAccount(a.id, { name: 'กสิกร', type: 'bank' }).id;
    const tx = add(b, 50, { account_id: aBank }); // กระเป๋าคนอื่น → เข้ากระเป๋าหลักของ b
    assert.equal(tx.account_id, repo.defaultAccountId(b.id));
    assert.equal(repo.addTransfer(b.id, { from: aBank, to: repo.defaultAccountId(b.id), amount: 10 }), null);
    assert.equal(repo.getAccount(b.id, aBank), undefined);
    const x = repo.addTransfer(a.id, { from: aBank, to: repo.defaultAccountId(a.id), amount: 10 });
    assert.equal(repo.deleteTransfer(b.id, x.id), false);
    assert.deepEqual(repo.listTransfers(b.id), []);
    assert.equal(balances(a)['กสิกร'], -10);
  });

  test('ลบกระเป๋าได้เฉพาะที่ยังไม่มีรายการ และลบผู้ใช้แล้วกระเป๋า/การโอนหายด้วย', () => {
    const u = newUser();
    const empty = repo.addAccount(u.id, { name: 'ว่าง' }).id;
    const used = repo.addAccount(u.id, { name: 'ใช้แล้ว' }).id;
    add(u, 10, { account_id: used });
    repo.addTransfer(u.id, { from: used, to: repo.defaultAccountId(u.id), amount: 5 });
    assert.equal(repo.deleteAccount(u.id, used), false);
    assert.equal(repo.deleteAccount(u.id, empty), true);
    repo.deleteUser(u.id);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM accounts WHERE user_id = ?').get(u.id).c, 0);
    assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM transfers WHERE user_id = ?').get(u.id).c, 0);
  });

  test('กระเป๋าหลักถูกปิดใช้ → ใบถัดไปที่ใช้อยู่เป็นกระเป๋าหลักแทน', () => {
    const u = newUser();
    const cash = repo.defaultAccountId(u.id);
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' }).id;
    repo.updateAccount(u.id, cash, { archived: true });
    assert.equal(repo.defaultAccountId(u.id), bank);
  });
});

describe('API กระเป๋าและการโอน', () => {
  test('ต้องล็อกอิน', async () => {
    for (const [m, p] of [['GET', '/api/accounts'], ['POST', '/api/accounts'], ['GET', '/api/transfers'], ['POST', '/api/transfers']]) {
      assert.equal((await api(srv.base, m, p)).status, 401, p);
    }
  });

  test('เพิ่มกระเป๋า: เดาชนิดจากชื่อ ตรวจชื่อซ้ำ/ผิด และคืนยอด', async () => {
    const u = newUser();
    const r = await call(u, 'POST', '/api/accounts', { name: 'บัตร KTC', opening_balance: -2500 });
    assert.equal(r.status, 201);
    assert.equal(r.body.type, 'credit');
    assert.equal(r.body.icon, '💳');
    assert.equal(r.body.balance, -2500);
    for (const body of [{ name: 'บัตร ktc' }, { name: '' }, { name: 'ก@ข' }, { name: 'ok', type: 'gold' }, { name: 'ok2', opening_balance: 'abc' }, [1]]) {
      assert.equal((await call(u, 'POST', '/api/accounts', body)).status, 400, JSON.stringify(body));
    }
    const g = await call(u, 'GET', '/api/accounts');
    assert.deepEqual(g.body.accounts.map((a) => a.name), ['เงินสด', 'บัตร KTC']);
    assert.equal(g.body.total, -2500);
    assert.equal(g.body.types.length, 4);
  });

  test('จำกัดจำนวนกระเป๋าต่อคน', async () => {
    const u = newUser();
    for (let i = 1; i < 20; i++) repo.addAccount(u.id, { name: `ก${i}` });
    assert.equal((await call(u, 'POST', '/api/accounts', { name: 'ใบที่21' })).status, 400);
  });

  test('จดรายการเข้ากระเป๋า: account_id ของตัวเองเท่านั้น และกระเป๋าที่ปิดใช้จดใหม่ไม่ได้', async () => {
    const u = newUser();
    const other = newUser();
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' }).id;
    const otherBank = repo.addAccount(other.id, { name: 'กสิกร', type: 'bank' }).id;
    const body = (account_id) => ({ type: 'expense', amount: 50, category: 'อาหาร', note: 'ข้าว', date: today(), account_id });
    const ok = await call(u, 'POST', '/api/transactions', body(bank));
    assert.equal(ok.status, 201);
    assert.equal(ok.body.account_id, bank);
    assert.equal((await call(u, 'POST', '/api/transactions', body(undefined))).body.account_id, repo.defaultAccountId(u.id));
    assert.equal((await call(u, 'POST', '/api/transactions', body(otherBank))).status, 400);
    assert.equal((await call(u, 'POST', '/api/transactions', body('x'))).status, 400);

    // แก้รายการ: ย้ายกระเป๋า / กระเป๋าเดิมปิดใช้แล้วแก้ช่องอื่นได้ / ย้ายเข้ากระเป๋าที่ปิดใช้ไม่ได้
    const cash = repo.defaultAccountId(u.id);
    const moved = await call(u, 'PATCH', `/api/transactions/${ok.body.id}`, { account_id: cash });
    assert.equal(moved.body.account_id, cash);
    await call(u, 'PATCH', `/api/transactions/${ok.body.id}`, { account_id: bank });
    repo.updateAccount(u.id, bank, { archived: true });
    const keep = await call(u, 'PATCH', `/api/transactions/${ok.body.id}`, { amount: 70, account_id: bank });
    assert.equal(keep.status, 200);
    assert.equal(keep.body.account_id, bank);
    const tx2 = (await call(u, 'POST', '/api/transactions', body(undefined))).body;
    assert.equal((await call(u, 'PATCH', `/api/transactions/${tx2.id}`, { account_id: bank })).status, 400);
    assert.equal((await call(u, 'POST', '/api/transactions', body(bank))).status, 400);
    assert.equal((await call(u, 'PATCH', `/api/transactions/${tx2.id}`, { account_id: otherBank })).status, 400);
  });

  test('พิมพ์ด่วน @กระเป๋า: บันทึกเข้ากระเป๋านั้น / ไม่รู้จัก = 400 ไม่บันทึก / ดูตัวอย่างบอกกระเป๋า', async () => {
    const u = newUser();
    const card = repo.addAccount(u.id, { name: 'บัตร KTC', type: 'credit' }).id;
    const r = await call(u, 'POST', '/api/quick', { text: 'ข้าว 60 @บัตร' });
    assert.equal(r.status, 201);
    assert.equal(r.body.account_id, card);
    assert.equal(r.body.note, 'ข้าว');
    const bad = await call(u, 'POST', '/api/quick', { text: 'ข้าว 60 @ไม่มี' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /ไม่รู้จักกระเป๋า "ไม่มี".*เงินสด, บัตร KTC/);
    assert.equal(repo.searchTx(u.id, {}).length, 1);
    const p = await call(u, 'POST', '/api/parse', { text: 'กาแฟ 45 @ktc' });
    assert.deepEqual(p.body.account, { id: card, name: 'บัตร KTC', icon: '💳' });
    const pd = await call(u, 'POST', '/api/parse', { text: 'กาแฟ 45' });
    assert.equal(pd.body.account.name, 'เงินสด');
    const pb = await call(u, 'POST', '/api/parse', { text: 'กาแฟ 45 @xyz' });
    assert.equal(pb.body.ok, false);
    assert.match(pb.body.error, /ไม่รู้จักกระเป๋า/);
  });

  test('กรองรายการตามกระเป๋า และ CSV มีคอลัมน์กระเป๋า', async () => {
    const u = newUser();
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' }).id;
    add(u, 10, { note: 'เงินสดจ่าย' });
    add(u, 20, { note: 'โอนจ่าย', account_id: bank });
    const f = await call(u, 'GET', `/api/transactions?all=1&account=${bank}&limit=50`);
    assert.deepEqual(f.body.items.map((t) => t.note), ['โอนจ่าย']);
    assert.equal(f.body.expense, 20);
    assert.equal((await call(u, 'GET', '/api/transactions?account=abc')).status, 400);
    const csv = String((await call(u, 'GET', '/api/export.csv')).body).replace(/^﻿/, '').trim().split('\n');
    assert.equal(csv[0], 'date,type,amount,category,note,source,account');
    assert.ok(csv.some((l) => l.endsWith(',โอนจ่าย,web,กสิกร')), csv.join('\n'));
  });

  test('แก้กระเป๋า: เปลี่ยนชื่อ/ชนิด/ยอดตั้งต้น, ตั้งเป็นกระเป๋าหลัก, ปิดใช้ และลบ', async () => {
    const u = newUser();
    const cash = repo.defaultAccountId(u.id);
    const bank = (await call(u, 'POST', '/api/accounts', { name: 'กสิกร' })).body;
    assert.equal(bank.type, 'bank');
    const r = await call(u, 'PATCH', `/api/accounts/${bank.id}`, { name: 'กสิกรออมทรัพย์', opening_balance: 1500, is_default: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.default_id, bank.id);
    assert.equal(r.body.accounts.find((a) => a.id === bank.id).balance, 1500);
    assert.equal(add(u, 5).account_id, bank.id, 'รายการใหม่เข้ากระเป๋าหลักใหม่');

    assert.equal((await call(u, 'PATCH', `/api/accounts/${bank.id}`, { archived: true })).status, 400, 'ปิดกระเป๋าหลักไม่ได้');
    assert.equal((await call(u, 'DELETE', `/api/accounts/${bank.id}`)).status, 400, 'ลบกระเป๋าหลักไม่ได้');
    assert.equal((await call(u, 'PATCH', `/api/accounts/${cash}`, { name: 'กสิกรออมทรัพย์' })).status, 400, 'ชื่อซ้ำ');
    assert.equal((await call(u, 'PATCH', `/api/accounts/${cash}`, { is_default: false })).status, 400);

    add(u, 10, { account_id: cash });
    assert.equal((await call(u, 'DELETE', `/api/accounts/${cash}`)).status, 409, 'มีรายการแล้วลบไม่ได้');
    const arch = await call(u, 'PATCH', `/api/accounts/${cash}`, { archived: true });
    assert.equal(arch.body.accounts.find((a) => a.id === cash).archived, true);
    assert.equal((await call(u, 'PATCH', `/api/accounts/${cash}`, { is_default: true })).status, 400, 'กระเป๋าที่ปิดใช้เป็นกระเป๋าหลักไม่ได้');
    assert.equal((await call(u, 'PATCH', `/api/accounts/${cash}`, { archived: false })).status, 200);

    const spare = (await call(u, 'POST', '/api/accounts', { name: 'สำรอง' })).body;
    assert.equal((await call(u, 'DELETE', `/api/accounts/${spare.id}`)).status, 200);
    assert.equal(repo.getAccount(u.id, spare.id), undefined);
  });

  test('กระเป๋าของคนอื่น: แก้/ลบไม่ได้ (404)', async () => {
    const a = newUser();
    const b = newUser();
    const aBank = repo.addAccount(a.id, { name: 'กสิกร', type: 'bank' }).id;
    assert.equal((await call(b, 'PATCH', `/api/accounts/${aBank}`, { name: 'ของฉัน' })).status, 404);
    assert.equal((await call(b, 'DELETE', `/api/accounts/${aBank}`)).status, 404);
    assert.ok(!(await call(b, 'GET', '/api/accounts')).body.accounts.some((x) => x.id === aBank));
    assert.equal(repo.getAccount(a.id, aBank).name, 'กสิกร');
  });

  test('โอน: ย้ายยอด ไม่นับเป็นรายรับรายจ่าย ตรวจค่า และลบได้เฉพาะของตัวเอง', async () => {
    const u = newUser();
    const other = newUser();
    const cash = repo.defaultAccountId(u.id);
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank', opening_balance: 10000 }).id;
    const r = await call(u, 'POST', '/api/transfers', { from_id: bank, to_id: cash, amount: 2500, note: 'ถอนเงิน' });
    assert.equal(r.status, 201);
    assert.equal(r.body.from_name, 'กสิกร');
    assert.equal(r.body.to_name, 'เงินสด');
    assert.equal(r.body.date, today());
    assert.deepEqual(balances(u), { 'เงินสด': 2500, 'กสิกร': 7500 });
    const s = (await call(u, 'GET', '/api/summary')).body;
    assert.equal(s.income + s.expense, 0);

    const otherCash = repo.defaultAccountId(other.id);
    for (const body of [
      { from_id: bank, to_id: bank, amount: 1 }, { from_id: bank, to_id: cash, amount: 0 }, { from_id: bank, to_id: cash, amount: 'x' },
      { from_id: bank, to_id: otherCash, amount: 1 }, { from_id: bank, amount: 1 }, { from_id: bank, to_id: cash, amount: 1, date: '2026-02-30' },
      { from_id: bank, to_id: cash, amount: 1, note: 'ก'.repeat(101) },
    ]) {
      assert.equal((await call(u, 'POST', '/api/transfers', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await call(u, 'GET', '/api/transfers')).body.length, 1);
    assert.equal((await call(other, 'DELETE', `/api/transfers/${r.body.id}`)).status, 404);
    assert.deepEqual((await call(other, 'GET', '/api/transfers')).body, []);
    assert.equal((await call(u, 'DELETE', `/api/transfers/${r.body.id}`)).status, 200);
    assert.deepEqual(balances(u), { 'เงินสด': 0, 'กสิกร': 10000 });
  });

  test('ลบรายการแล้วเลิกทำ → กลับเข้ากระเป๋าเดิม', async () => {
    const u = newUser();
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' }).id;
    const tx = (await call(u, 'POST', '/api/quick', { text: 'ข้าว 80 @กสิกร' })).body;
    await call(u, 'DELETE', `/api/transactions/${tx.id}`);
    const back = await call(u, 'POST', `/api/transactions/${tx.id}/restore`);
    assert.equal(back.status, 201);
    assert.equal(back.body.account_id, bank);
  });
});

describe('คำสั่ง LINE', () => {
  test('"กระเป๋า" บอกยอดแต่ละใบและยอดรวม / มีใบเดียวบอกวิธีเพิ่ม', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'กระเป๋า')), /💵 เงินสด \(หลัก\)\s+0[\s\S]*รวม 0 บาท[\s\S]*เพิ่มกระเป๋า กสิกร 5000/);
    repo.addAccount(u.id, { name: 'บัตร KTC', type: 'credit', opening_balance: -1200 });
    const t = textOf(bot.handleText(u, 'กระเป๋า'));
    assert.match(t, /💳 บัตร KTC\s+-1,200/);
    assert.match(t, /รวม -1,200 บาท/);
    assert.match(t, /ข้าว 60 @บัตร/);
  });

  test('"เพิ่มกระเป๋า กสิกร 5000": เดาชนิด ใส่ยอดตั้งต้น และกันชื่อซ้ำ', () => {
    const u = newUser();
    assert.match(textOf(bot.handleText(u, 'เพิ่มกระเป๋า กสิกร 5,000')), /เพิ่มกระเป๋า "กสิกร" แล้ว[\s\S]*🏦 ธนาคาร[\s\S]*5,000 บาท[\s\S]*ข้าว 60 @กสิกร/);
    assert.equal(balances(u)['กสิกร'], 5000);
    assert.match(textOf(bot.handleText(u, 'เพิ่มกระเป๋า กสิกร')), /มีกระเป๋าชื่อ "กสิกร" อยู่แล้ว/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มกระเป๋า')), /พิมพ์ชื่อกระเป๋า/);
    assert.match(textOf(bot.handleText(u, 'เพิ่มกระเป๋าบัตรเครดิต')), /เพิ่มกระเป๋า "บัตรเครดิต"[\s\S]*💳/);
  });

  test('"ข้าว 60 @บัตร" จดเข้ากระเป๋านั้นและบอกในคำตอบ / ไม่รู้จัก = ไม่จด', () => {
    const u = newUser();
    const card = repo.addAccount(u.id, { name: 'บัตร KTC', type: 'credit' }).id;
    const r = bot.handleText(u, 'ข้าว 60 @บัตร');
    assert.match(textOf(r), /บันทึกรายจ่าย 60 บาท[\s\S]*👛 บัตร KTC/);
    assert.equal(repo.lastTx(u.id).account_id, card);
    assert.match(textOf(bot.handleText(u, 'กาแฟ 45')), /👛 เงินสด/, 'มีหลายใบ: บอกกระเป๋าทุกครั้ง (รวมกระเป๋าหลัก)');
    assert.doesNotMatch(textOf(bot.handleText(newUser(), 'กาแฟ 45')), /👛/, 'มีใบเดียว: ไม่ต้องบอก');
    const before = repo.searchTx(u.id, {}).length;
    assert.match(textOf(bot.handleText(u, 'ข้าว 60 @ไม่มี')), /ไม่รู้จักกระเป๋า "ไม่มี"[\s\S]*เงินสด, บัตร KTC/);
    assert.match(textOf(bot.handleText(u, 'ส้มตำ 80 ktc')), /👛 เงินสด/, 'ไม่ใช่ชื่อเต็ม ไม่มี @ = ไม่เดา');
    assert.match(textOf(bot.handleText(u, 'ส้มตำ 80 @ktc')), /👛 บัตร KTC/);
    assert.match(textOf(bot.handleText(u, 'น้ำ 10\nขนม 20 @ บัตร')), /บันทึก 2 รายการ/);
    assert.equal(repo.lastTx(u.id).account_id, card, 'จดหลายบรรทัดก็ใช้ @ แบบเว้นวรรคได้');
    assert.equal(repo.searchTx(u.id, {}).length, before + 4);
  });

  test('จดหลายบรรทัด: @กระเป๋า รายบรรทัด และบรรทัดที่ไม่รู้จักกระเป๋าไม่บันทึก', () => {
    const u = newUser();
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' }).id;
    const t = textOf(bot.handleText(u, 'ข้าว 60\nกาแฟ 45 @กสิกร\nขนม 20 @xyz'));
    assert.match(t, /บันทึก 2 รายการ[\s\S]*ไม่ได้บันทึก:\n• ขนม 20 @xyz \(ไม่รู้จักกระเป๋า @xyz\)/);
    const txs = repo.searchTx(u.id, {}, { oldest: true });
    assert.deepEqual(txs.map((x) => [x.note, x.account_id]), [['ข้าว', repo.defaultAccountId(u.id)], ['กาแฟ', bank]]);
  });

  test('"โอน 1000 กสิกร > เงินสด": ย้ายยอด บอกยอดเหลือ และกดยกเลิกการโอนได้', () => {
    const u = newUser();
    repo.addAccount(u.id, { name: 'กสิกร', type: 'bank', opening_balance: 5000 });
    const r = bot.handleText(u, 'โอน 1,000 กสิกร > เงินสด');
    assert.match(r.text, /โอน 1,000 บาท\n🏦 กสิกร → 💵 เงินสด[\s\S]*ไม่นับเป็นรายรับ-รายจ่าย[\s\S]*กสิกร เหลือ 4,000[\s\S]*เงินสด เหลือ 1,000/);
    assert.equal(repo.summary(u.id, time.now().month).expense, 0);
    const undo = r.quick.find((q) => q.data?.startsWith('xdel:'));
    assert.ok(undo, 'มีปุ่มยกเลิกการโอน');
    assert.match(textOf(bot.handlePostback(u, undo.data)), /ยกเลิกการโอน 1,000 บาท \(กสิกร → เงินสด\)/);
    assert.deepEqual(balances(u), { 'เงินสด': 0, 'กสิกร': 5000 });
    assert.match(textOf(bot.handlePostback(u, undo.data)), /ถูกยกเลิกไปแล้ว/);
  });

  test('คำว่า "โอน" แบบอื่นยังจดเป็นรายจ่ายตามเดิม', () => {
    const u = newUser();
    repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' });
    for (const [text, note] of [['โอนค่าห้อง 4500', 'โอนค่าห้อง'], ['โอน 500 ไปให้แม่', 'โอน ไปให้แม่'], ['โอน 300 แม่ ไป ร้าน', 'โอน แม่ ไป ร้าน']]) {
      assert.match(textOf(bot.handleText(u, text)), /บันทึกรายจ่าย/, text);
      assert.equal(repo.lastTx(u.id).note, note);
    }
    assert.deepEqual(repo.listTransfers(u.id), []);
  });

  test('โอนผิด: ไม่รู้จักกระเป๋า / ใบเดียวกัน / มีกระเป๋าใบเดียว → ไม่บันทึกอะไร', () => {
    const solo = newUser();
    assert.match(textOf(bot.handleText(solo, 'โอน 100 กสิกร > เงินสด')), /มีกระเป๋าใบเดียว[\s\S]*เพิ่มกระเป๋า/);
    const u = newUser();
    repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' });
    assert.match(textOf(bot.handleText(u, 'โอน 100 กสิกร > ทอง')), /ไม่รู้จักกระเป๋า "ทอง"/);
    assert.match(textOf(bot.handleText(u, 'โอน 100 กสิกร > กสิ')), /ใบเดียวกัน/);
    assert.deepEqual(repo.listTransfers(u.id), []);
    assert.deepEqual(repo.searchTx(u.id, {}), []);
  });

  test('แก้กระเป๋าของรายการ: พิมพ์ "แก้ข้าว @กสิกร" และปุ่ม 👛 กระเป๋า', () => {
    const u = newUser();
    const cash = repo.defaultAccountId(u.id);
    const bank = repo.addAccount(u.id, { name: 'กสิกร', type: 'bank' }).id;
    bot.handleText(u, 'ข้าว 60');
    assert.match(textOf(bot.handleText(u, 'แก้ข้าว @กสิกร')), /แก้แล้ว[\s\S]*👛 เงินสด → กสิกร/);
    assert.equal(repo.lastTx(u.id).account_id, bank);
    assert.match(textOf(bot.handleText(u, 'แก้ข้าว @ไม่มี')), /ไม่รู้จักกระเป๋า/);

    const tx = repo.lastTx(u.id);
    const menu = bot.handlePostback(u, `edit:${tx.id}`);
    assert.ok(menu.quick.some((q) => q.data === `acc:${tx.id}`), 'เมนูแก้ไขมีปุ่มกระเป๋า');
    const pick = bot.handlePostback(u, `acc:${tx.id}`);
    assert.deepEqual(pick.quick.filter((q) => q.data?.startsWith('setacc:')).map((q) => q.data), [`setacc:${tx.id}:${cash}`]);
    assert.match(textOf(bot.handlePostback(u, `setacc:${tx.id}:${cash}`)), /👛 กสิกร → เงินสด/);
    assert.equal(repo.lastTx(u.id).account_id, cash);

    // กระเป๋าของคนอื่น / ปิดใช้แล้ว กดไม่ได้
    const other = newUser();
    const otherBank = repo.addAccount(other.id, { name: 'ของคนอื่น', type: 'bank' }).id;
    assert.match(textOf(bot.handlePostback(u, `setacc:${tx.id}:${otherBank}`)), /ใช้ไม่ได้/);
    assert.equal(repo.lastTx(u.id).account_id, cash);

    // คนที่มีกระเป๋าใบเดียว ไม่มีปุ่มกระเป๋าในเมนูแก้ไข
    const solo = newUser();
    bot.handleText(solo, 'ข้าว 60');
    assert.ok(!bot.handlePostback(solo, `edit:${repo.lastTx(solo.id).id}`).quick.some((q) => q.data?.startsWith('acc:')));
  });

  test('ระหว่างรอค่าที่จะแก้ พิมพ์ "กระเป๋า" = เลิกแก้แล้วดูกระเป๋า', () => {
    const u = newUser();
    bot.handleText(u, 'ข้าว 60');
    const tx = repo.lastTx(u.id);
    bot.handlePostback(u, `ask:${tx.id}:note`);
    assert.match(textOf(bot.handleText(u, 'กระเป๋า')), /👛 กระเป๋าเงิน/);
    assert.equal(repo.getTx(u.id, tx.id).note, 'ข้าว');
  });

  test('"บัญชี" บอกทางไปดูกระเป๋า', () => {
    const r = bot.handleText(newUser(), 'บัญชี');
    assert.match(textOf(r), /ชื่อผู้ใช้เว็บ[\s\S]*พิมพ์ "กระเป๋า"/);
    assert.ok(r.quick.some((q) => q.text === 'กระเป๋า'));
  });
});
