import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { now, daysInMonth } from './time.js';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'money.db'));

db.exec(`
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS transactions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  type        TEXT NOT NULL CHECK (type IN ('expense', 'income')),
  amount      REAL NOT NULL CHECK (amount > 0),
  category    TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  date        TEXT NOT NULL,              -- YYYY-MM-DD (เวลาท้องถิ่น)
  created_at  TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'web' -- web | line | bill
);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);

CREATE TABLE IF NOT EXISTS bills (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  amount           REAL NOT NULL CHECK (amount > 0),
  due_day          INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  category         TEXT NOT NULL DEFAULT 'บิลและที่พัก',
  last_paid_month  TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`);

// ---------- settings ----------
export function getSetting(key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}
export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

// ---------- transactions ----------
export function addTx({ type, amount, category, note = '', date, source = 'web' }) {
  const n = now();
  const info = db
    .prepare(
      `INSERT INTO transactions (type, amount, category, note, date, created_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(type, amount, category, note, date || n.date, n.stamp, source);
  return getTx(Number(info.lastInsertRowid));
}

export const getTx = (id) => db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);

export function listTx(month) {
  return db
    .prepare('SELECT * FROM transactions WHERE substr(date, 1, 7) = ? ORDER BY date DESC, id DESC')
    .all(month);
}

export function listTxByDate(date) {
  return db.prepare('SELECT * FROM transactions WHERE date = ? ORDER BY id').all(date);
}

export function deleteTx(id) {
  return db.prepare('DELETE FROM transactions WHERE id = ?').run(id).changes > 0;
}

export function lastTx() {
  return db.prepare('SELECT * FROM transactions ORDER BY id DESC LIMIT 1').get();
}

export function summary(month) {
  const totals = db
    .prepare(
      `SELECT type, COALESCE(SUM(amount), 0) AS total FROM transactions
       WHERE substr(date, 1, 7) = ? GROUP BY type`
    )
    .all(month);
  const income = totals.find((t) => t.type === 'income')?.total ?? 0;
  const expense = totals.find((t) => t.type === 'expense')?.total ?? 0;

  const byCategory = db
    .prepare(
      `SELECT category, SUM(amount) AS total, COUNT(*) AS count FROM transactions
       WHERE substr(date, 1, 7) = ? AND type = 'expense'
       GROUP BY category ORDER BY total DESC`
    )
    .all(month);

  const daily = db
    .prepare(
      `SELECT date, SUM(amount) AS total FROM transactions
       WHERE substr(date, 1, 7) = ? AND type = 'expense'
       GROUP BY date ORDER BY date`
    )
    .all(month);

  return { month, income, expense, balance: income - expense, byCategory, daily };
}

export function categoriesUsed() {
  return db.prepare('SELECT DISTINCT category FROM transactions ORDER BY category').all().map((r) => r.category);
}

// ---------- bills ----------
export const listBills = () => db.prepare('SELECT * FROM bills ORDER BY due_day, name').all();
export const getBill = (id) => db.prepare('SELECT * FROM bills WHERE id = ?').get(id);

export function addBill({ name, amount, due_day, category = 'บิลและที่พัก' }) {
  const info = db
    .prepare('INSERT INTO bills (name, amount, due_day, category) VALUES (?, ?, ?, ?)')
    .run(name, amount, due_day, category);
  return getBill(Number(info.lastInsertRowid));
}

export function deleteBill(id) {
  return db.prepare('DELETE FROM bills WHERE id = ?').run(id).changes > 0;
}

export function findBillByName(name) {
  const q = name.trim().toLowerCase();
  const bills = listBills();
  return (
    bills.find((b) => b.name.toLowerCase() === q) ||
    bills.find((b) => b.name.toLowerCase().includes(q) || q.includes(b.name.toLowerCase())) ||
    null
  );
}

/** จ่ายบิล: บันทึกเป็นรายจ่ายและทำเครื่องหมายว่าจ่ายแล้วในเดือนนี้ */
export function payBill(bill, amount) {
  const n = now();
  const tx = addTx({
    type: 'expense',
    amount: amount || bill.amount,
    category: bill.category,
    note: bill.name,
    date: n.date,
    source: 'bill',
  });
  db.prepare('UPDATE bills SET last_paid_month = ? WHERE id = ?').run(n.month, bill.id);
  return tx;
}

/** สถานะบิลของเดือนปัจจุบัน */
export function billStatus(bill, n = now()) {
  const paid = bill.last_paid_month === n.month;
  const dueDay = Math.min(bill.due_day, daysInMonth(n.month));
  const daysLeft = dueDay - n.day;
  return { ...bill, paid, dueDay, daysLeft };
}
