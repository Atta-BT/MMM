// เทสต์ย้ายข้อมูลจากฐานข้อมูลรุ่นแรก (ผู้ใช้คนเดียว ไม่มีตาราง users / คอลัมน์ user_id)
// เปิดด้วยโค้ดปัจจุบันแล้วข้อมูลเดิมต้องเป็นของผู้ใช้ id 1 ครบทุกรายการ
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LATEST_VERSION } from '../src/migrations.js';
import { startServer, api, tempDir, removeDir, ADMIN } from './helpers.js';

// schema รุ่นแรก (ตามไฟล์ src-backup/db.js)
const V0_SCHEMA = `
CREATE TABLE transactions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  type        TEXT NOT NULL CHECK (type IN ('expense', 'income')),
  amount      REAL NOT NULL CHECK (amount > 0),
  category    TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  date        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'web'
);
CREATE INDEX idx_tx_date ON transactions(date);
CREATE TABLE bills (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  amount           REAL NOT NULL CHECK (amount > 0),
  due_day          INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  category         TEXT NOT NULL DEFAULT 'บิลและที่พัก',
  last_paid_month  TEXT
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
`;

const OLD_TX = [
  ['expense', 60, 'อาหาร', 'ข้าว', '2025-11-03', 'line'],
  ['expense', 1250.5, 'เดินทาง', 'น้ำมัน', '2025-11-10', 'web'],
  ['income', 30000, 'รายรับ', 'เงินเดือน', '2025-11-25', 'line'],
  ['expense', 599, 'บิลและที่พัก', 'ค่าเน็ต', '2025-12-01', 'bill'],
];
const OLD_BILLS = [
  ['ค่าเน็ต', 599, 1, 'บิลและที่พัก', '2025-12'],
  ['ค่าห้อง', 4500, 28, 'บิลและที่พัก', null],
];
const OWNER_LINE_ID = 'Uowner0000000000000000000000000000';

let dataDir;
before(() => {
  dataDir = tempDir();
  const db = new DatabaseSync(path.join(dataDir, 'money.db'));
  db.exec(V0_SCHEMA);
  const insTx = db.prepare(
    'INSERT INTO transactions (type, amount, category, note, date, created_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  for (const [type, amount, category, note, date, source] of OLD_TX) {
    insTx.run(type, amount, category, note, date, `${date} 12:00:00`, source);
  }
  const insBill = db.prepare('INSERT INTO bills (name, amount, due_day, category, last_paid_month) VALUES (?, ?, ?, ?, ?)');
  for (const b of OLD_BILLS) insBill.run(...b);
  // รุ่นแรกเก็บเจ้าของ LINE ไว้ใน settings
  db.prepare("INSERT INTO settings (key, value) VALUES ('line_owner', ?)").run(OWNER_LINE_ID);
  db.close();
});

after(() => removeDir(dataDir));

async function openAndRead() {
  const srv = await startServer({ DATA_DIR: dataDir });
  try {
    const get = async (p) => {
      const r = await api(srv.base, 'GET', p, { auth: ADMIN });
      assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
      return r.body;
    };
    return {
      me: await get('/api/me'),
      users: await get('/api/users'),
      csv: await get('/api/export.csv'),
      bills: await get('/api/bills'),
      nov: await get('/api/summary?month=2025-11'),
    };
  } finally {
    await srv.stop();
  }
}

function checkMigrated(r) {
  // ผู้ดูแลคนแรกถูกสร้างจาก .env เป็น id 1 และรับ LINE เจ้าของเดิมไป
  assert.equal(r.me.id, 1);
  assert.equal(r.me.is_admin, true);
  assert.equal(r.me.line_linked, true);
  assert.equal(r.users.length, 1);

  // รายการเดิมครบทุกตัว (CSV ทั้งหมดของผู้ใช้ 1) และอยู่ในกระเป๋า "เงินสด" (migration 9)
  const rows = String(r.csv).replace(/^﻿/, '').trim().split('\n').slice(1);
  assert.equal(rows.length, OLD_TX.length);
  for (const [type, amount, category, note, date, source] of OLD_TX) {
    assert.ok(rows.includes([date, type, amount, category, note, source, 'เงินสด'].join(',')), `ไม่พบรายการ ${note}`);
  }
  assert.equal(r.nov.income, 30000);
  assert.equal(r.nov.expense, 1310.5);

  // บิลเดิมครบ
  assert.deepEqual(
    r.bills.map((b) => [b.name, b.amount, b.due_day, b.category, b.last_paid_month]),
    OLD_BILLS.slice().sort((a, b) => a[2] - b[2])
  );
}

test('DB รุ่นแรกเปิดด้วยโค้ดปัจจุบัน → ข้อมูลทั้งหมดเป็นของผู้ใช้ id 1', async () => {
  checkMigrated(await openAndRead());

  // ตรวจในไฟล์ตรงๆ ว่าไม่มีแถวที่ไม่มีเจ้าของ
  const db = new DatabaseSync(path.join(dataDir, 'money.db'), { readOnly: true });
  try {
    for (const table of ['transactions', 'bills']) {
      const { c } = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE user_id IS NOT 1`).get();
      assert.equal(c, 0, table);
    }
    // ผู้ใช้ 1 มีกระเป๋า "เงินสด" ใบเดียวเป็นกระเป๋าหลัก และทุกรายการผูกกับกระเป๋านั้น
    const accounts = db.prepare('SELECT id, user_id, name, type FROM accounts').all().map((a) => ({ ...a }));
    assert.deepEqual(accounts.map(({ user_id, name, type }) => ({ user_id, name, type })), [{ user_id: 1, name: 'เงินสด', type: 'cash' }]);
    assert.equal(db.prepare('SELECT default_account_id AS d FROM users WHERE id = 1').get().d, accounts[0].id);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM transactions WHERE account_id IS NOT ?').get(accounts[0].id).c, 0);
    // จดเลขเวอร์ชันครบ และสำรองไฟล์ก่อนอัปเดต (ครั้งเดียว)
    assert.equal(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v, LATEST_VERSION);
    assert.equal(fs.readdirSync(path.join(dataDir, 'backups')).filter((f) => f.startsWith('pre-migrate-')).length, 1);
  } finally {
    db.close();
  }
});

test('เปิดซ้ำอีกรอบ → ข้อมูลเหมือนเดิม ไม่สร้างผู้ใช้หรือรายการซ้ำ', async () => {
  checkMigrated(await openAndRead());
  // ไม่มี migration ใหม่ → ไม่สำรองเพิ่ม
  assert.equal(fs.readdirSync(path.join(dataDir, 'backups')).length, 1);
});
