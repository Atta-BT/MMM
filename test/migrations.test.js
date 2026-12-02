// เทสต์ระบบ migration (src/migrations.js) กับฐานข้อมูลแยกในโฟลเดอร์ชั่วคราว
// เป้าหมาย: DB ใหม่ และ DB รุ่นเก่าทุกรุ่น เปิดแล้วได้ schema เดียวกัน ข้อมูลเดิมไม่หาย
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tempDir, removeDir } from './helpers.js';
import { migrate, MIGRATIONS, LATEST_VERSION, appliedVersions } from '../src/migrations.js';

// รุ่นแรก (ผู้ใช้คนเดียว): ไม่มี users / user_id / processed_events / slips
const V0_SCHEMA = `
CREATE TABLE transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('expense', 'income')),
  amount REAL NOT NULL CHECK (amount > 0),
  category TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'web'
);
CREATE INDEX idx_tx_date ON transactions(date);
CREATE TABLE bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  category TEXT NOT NULL DEFAULT 'บิลและที่พัก',
  last_paid_month TEXT
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
`;

/** เปิด DB ในโฟลเดอร์ชั่วคราว แล้วเรียก fn(db, dir) ปิดและลบให้เสมอ */
function withDb(fn) {
  const dir = tempDir();
  const db = new DatabaseSync(path.join(dir, 'money.db'));
  try {
    return fn(db, dir);
  } finally {
    db.close();
    removeDir(dir);
  }
}

/** โครงสร้างที่เทียบกันได้: คอลัมน์ของทุกตาราง (เรียงตามชื่อ) + ชื่อ index */
function schemaOf(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
  const out = { tables: {}, indexes: new Set() };
  for (const t of tables) {
    out.tables[t] = db
      .prepare(`PRAGMA table_info(${t})`)
      .all()
      .map(({ name, type, notnull, dflt_value, pk }) => ({ name, type, notnull, dflt_value, pk }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  for (const r of db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all()) {
    out.indexes.add(r.name);
  }
  return out;
}

const freshSchema = () => withDb((db) => (migrate(db), schemaOf(db)));

/** schema ตรงกับ DB ใหม่: คอลัมน์ทุกตารางเหมือนกัน และมี index ครบ (index เก่าที่เกินมายอมได้) */
function assertSameSchema(db) {
  const want = freshSchema();
  const got = schemaOf(db);
  assert.deepEqual(got.tables, want.tables);
  for (const ix of want.indexes) assert.ok(got.indexes.has(ix), `ไม่มี index ${ix}`);
}

const backupsIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

test('เลขเวอร์ชันเรียงขึ้นและไม่ซ้ำ', () => {
  const versions = MIGRATIONS.map((m) => m.version);
  assert.deepEqual(versions, versions.map((_, i) => i + 1));
  assert.equal(LATEST_VERSION, versions.at(-1));
});

test('DB ใหม่: รันครบทุกเวอร์ชัน ไม่สำรอง (ยังไม่มีข้อมูล) และรันซ้ำไม่ทำอะไร', () => {
  withDb((db, dir) => {
    const backupDir = path.join(dir, 'backups');
    assert.deepEqual(migrate(db, { backupDir }), MIGRATIONS.map((m) => m.version));
    assert.deepEqual(appliedVersions(db), MIGRATIONS.map((m) => m.version));
    assert.deepEqual(backupsIn(backupDir), []);
    assert.deepEqual(migrate(db, { backupDir }), []);
  });
});

test('DB รุ่นแรก (ผู้ใช้คนเดียว): สำรองก่อน แล้วได้ schema เดียวกับ DB ใหม่ ข้อมูลเดิมเป็นของผู้ใช้ 1', () => {
  withDb((db, dir) => {
    db.exec(V0_SCHEMA);
    db.prepare(
      "INSERT INTO transactions (type, amount, category, note, date, created_at) VALUES ('expense', 60, 'อาหาร', 'ข้าว', '2025-11-03', '2025-11-03 12:00:00')"
    ).run();
    db.prepare("INSERT INTO bills (name, amount, due_day) VALUES ('ค่าเน็ต', 599, 5)").run();

    const backupDir = path.join(dir, 'backups');
    migrate(db, { backupDir });
    assertSameSchema(db);

    const files = backupsIn(backupDir);
    assert.equal(files.length, 1);
    assert.match(files[0], new RegExp(`^pre-migrate-${LATEST_VERSION}-\\d{4}-\\d{2}-\\d{2}_\\d{6}\\.db$`));
    // ไฟล์สำรองเป็นสภาพก่อน migrate (ยังไม่มีคอลัมน์ user_id)
    const bak = new DatabaseSync(path.join(backupDir, files[0]), { readOnly: true });
    try {
      assert.ok(!bak.prepare('PRAGMA table_info(transactions)').all().some((c) => c.name === 'user_id'));
      assert.equal(bak.prepare('SELECT COUNT(*) AS c FROM transactions').get().c, 1);
    } finally {
      bak.close();
    }

    assert.deepEqual(db.prepare('SELECT user_id, note, amount FROM transactions').all().map((r) => ({ ...r })), [
      { user_id: 1, note: 'ข้าว', amount: 60 },
    ]);
    assert.equal(db.prepare('SELECT user_id FROM bills').get().user_id, 1);
  });
});

test('DB ก่อนมีระบบ migration (มีทุกตารางแต่ไม่มีเลขเวอร์ชัน แบบระบบจริงตอนนี้): จดเวอร์ชัน ข้อมูลไม่หาย', () => {
  withDb((db, dir) => {
    for (const m of MIGRATIONS) m.up(db); // สภาพเดียวกับ db.js รุ่นก่อน
    db.prepare(
      "INSERT INTO users (name, username, password_hash, created_at) VALUES ('A', 'a', 'x', '2026-01-01 00:00:00')"
    ).run();
    db.prepare(
      "INSERT INTO slips (user_id, amount, status, created_at) VALUES (1, 85, 'saved', '2026-12-02 09:00:00')"
    ).run();

    const backupDir = path.join(dir, 'backups');
    migrate(db, { backupDir });
    assert.deepEqual(appliedVersions(db), MIGRATIONS.map((m) => m.version));
    assertSameSchema(db);
    assert.equal(backupsIn(backupDir).length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
    assert.equal(db.prepare('SELECT amount FROM slips').get().amount, 85);
  });
});

test('DB ที่รันไปบางเวอร์ชัน → รันเฉพาะที่เหลือ', () => {
  withDb((db) => {
    migrate(db, { migrations: MIGRATIONS.slice(0, 2) });
    assert.deepEqual(appliedVersions(db), [1, 2]);
    assert.deepEqual(migrate(db), MIGRATIONS.slice(2).map((m) => m.version));
    assertSameSchema(db);
  });
});

test('migration ที่พัง → ย้อนเฉพาะตัวนั้น ไม่จดเวอร์ชัน และ throw ต่อ', () => {
  withDb((db) => {
    const broken = [
      ...MIGRATIONS,
      {
        version: LATEST_VERSION + 1,
        name: 'ทดสอบพัง',
        up(d) {
          d.exec('CREATE TABLE half_done (x INTEGER)');
          throw new Error('พังกลางทาง');
        },
      },
    ];
    assert.throws(() => migrate(db, { migrations: broken }), /พังกลางทาง/);
    assert.deepEqual(appliedVersions(db), MIGRATIONS.map((m) => m.version)); // ตัวก่อนหน้า commit ไปแล้ว
    assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'half_done'").get());
  });
});
