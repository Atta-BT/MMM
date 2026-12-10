// การเปลี่ยนแปลงโครงสร้างฐานข้อมูล เรียงตามเลขเวอร์ชัน
//
// กฎ:
// - เพิ่มของใหม่ต่อท้ายเท่านั้น ห้ามแก้หรือลบ migration ที่ใช้กับระบบจริงไปแล้ว
// - ห้าม DROP / สร้างตารางทับ ใช้ CREATE ... IF NOT EXISTS หรือ ensureColumn
// - ทุกตัวต้องรันซ้ำได้โดยไม่เสียหาย: ฐานข้อมูลที่สร้างก่อนมีระบบนี้มีตารางอยู่แล้วแต่ยังไม่มีเลขเวอร์ชัน
//   ตอนเปิดครั้งแรกทุกตัวจะถูกรันอีกรอบ (ไม่เปลี่ยนอะไร) แล้วจดเลขเวอร์ชันไว้
// - ไม่ต้องเขียน BEGIN/COMMIT เอง migrate() ครอบ transaction ให้ทีละตัว
import fs from 'node:fs';
import path from 'node:path';
import { now } from './time.js';
import { log } from './log.js';

/** เพิ่มคอลัมน์ถ้ายังไม่มี */
function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    log.info(`[db] เพิ่มคอลัมน์ ${table}.${column}`);
  }
}

export const MIGRATIONS = [
  {
    version: 1,
    name: 'ตารางเริ่มต้น: users, transactions, bills, settings',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          name              TEXT NOT NULL,
          username          TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash     TEXT NOT NULL,
          is_admin          INTEGER NOT NULL DEFAULT 0,
          line_user_id      TEXT UNIQUE,
          link_code         TEXT UNIQUE,
          last_remind_date  TEXT,
          created_at        TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS transactions (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL DEFAULT 1,
          type        TEXT NOT NULL CHECK (type IN ('expense', 'income')),
          amount      REAL NOT NULL CHECK (amount > 0),
          category    TEXT NOT NULL,
          note        TEXT NOT NULL DEFAULT '',
          date        TEXT NOT NULL,              -- YYYY-MM-DD (เวลาท้องถิ่น)
          created_at  TEXT NOT NULL,
          source      TEXT NOT NULL DEFAULT 'web' -- web | line | bill | slip
        );

        CREATE TABLE IF NOT EXISTS bills (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id          INTEGER NOT NULL DEFAULT 1,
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
    },
  },
  {
    version: 2,
    name: 'แยกข้อมูลรายผู้ใช้ (ข้อมูลจากรุ่นผู้ใช้คนเดียวเป็นของผู้ใช้ id 1)',
    up(db) {
      ensureColumn(db, 'transactions', 'user_id', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'bills', 'user_id', 'INTEGER NOT NULL DEFAULT 1');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_tx_user_date ON transactions(user_id, date);
        CREATE INDEX IF NOT EXISTS idx_bills_user ON bills(user_id);
      `);
    },
  },
  {
    version: 3,
    name: 'event จาก LINE ที่ทำไปแล้ว (กันบันทึกซ้ำ)',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS processed_events (
          event_id     TEXT PRIMARY KEY,
          received_at  TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 4,
    name: 'สลิปโอนเงิน (ไม่เก็บตัวรูป เก็บแค่ hash ไว้กันส่งรูปเดิมซ้ำ)',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS slips (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL,
          image_hash  TEXT,                       -- sha256 ของไฟล์รูป
          trans_ref   TEXT,                       -- เลขอ้างอิงในสลิป
          amount      REAL NOT NULL CHECK (amount > 0),
          slip_date   TEXT,                       -- YYYY-MM-DD ตามสลิป (null = อ่านไม่ได้)
          receiver    TEXT,
          sender      TEXT,
          status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'cancelled')),
          tx_id       INTEGER,                    -- รายการที่บันทึกจากสลิปนี้
          created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_slips_user_ref ON slips(user_id, trans_ref);
        CREATE INDEX IF NOT EXISTS idx_slips_user_hash ON slips(user_id, image_hash);
      `);
    },
  },
  {
    version: 5,
    name: 'เวลาแก้ไขล่าสุดของรายการ (transactions.updated_at)',
    up(db) {
      ensureColumn(db, 'transactions', 'updated_at', 'TEXT'); // null = ยังไม่เคยแก้
    },
  },
  {
    version: 6,
    name: 'ตั้งค่าแจ้งเตือนรายคน (users.remind_*)',
    up(db) {
      // ค่าเริ่มต้น = แบบที่ระบบทำอยู่ก่อนมีการตั้งค่า ผู้ใช้เดิมจึงได้แจ้งเตือนเหมือนเดิม
      ensureColumn(db, 'users', 'remind_enabled', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'users', 'remind_hour', 'INTEGER'); // null = ใช้ REMIND_HOUR ของระบบ
      ensureColumn(db, 'users', 'bill_days_before', 'INTEGER NOT NULL DEFAULT 3');
      ensureColumn(db, 'users', 'monthly_summary', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'users', 'weekly_summary', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 7,
    name: 'ล็อกอินด้วย session (sessions) และจำการล็อกอินผิด (login_attempts)',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          id_hash       TEXT PRIMARY KEY,          -- sha256 ของรหัส session (ตัวจริงอยู่ใน cookie เท่านั้น)
          user_id       INTEGER NOT NULL,
          persistent    INTEGER NOT NULL DEFAULT 0, -- 1 = จำฉันไว้ (30 วัน), 0 = จนปิดเบราว์เซอร์
          created_at    TEXT NOT NULL,
          last_seen_at  TEXT NOT NULL,
          expires_at    TEXT NOT NULL,
          user_agent    TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

        CREATE TABLE IF NOT EXISTS login_attempts (
          id   INTEGER PRIMARY KEY AUTOINCREMENT,
          key  TEXT NOT NULL,                       -- ip:<ที่อยู่> หรือ user:<ชื่อผู้ใช้>
          at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_login_attempts_key ON login_attempts(key, at);
      `);
    },
  },
  {
    version: 8,
    name: 'งบประมาณรายเดือนต่อหมวด (budgets)',
    up(db) {
      // งบใช้ซ้ำทุกเดือนจนกว่าจะแก้ category = '' คืองบรวมทุกหมวด
      db.exec(`
        CREATE TABLE IF NOT EXISTS budgets (
          user_id     INTEGER NOT NULL,
          category    TEXT NOT NULL,
          amount      REAL NOT NULL CHECK (amount > 0),
          updated_at  TEXT NOT NULL,
          PRIMARY KEY (user_id, category)
        );
      `);
    },
  },
  {
    version: 9,
    name: 'กระเป๋าเงิน (accounts, transfers) และผูกรายการเดิมทั้งหมดกับกระเป๋า "เงินสด"',
    up(db) {
      // การโอนระหว่างกระเป๋าเก็บแยกตาราง (ไม่ใช่รายรับ/รายจ่าย จึงไม่ปนในสรุปและงบ)
      db.exec(`
        CREATE TABLE IF NOT EXISTS accounts (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id          INTEGER NOT NULL,
          name             TEXT NOT NULL,
          type             TEXT NOT NULL DEFAULT 'cash' CHECK (type IN ('cash', 'bank', 'credit', 'ewallet')),
          icon             TEXT NOT NULL DEFAULT '',
          opening_balance  REAL NOT NULL DEFAULT 0,
          archived         INTEGER NOT NULL DEFAULT 0,
          created_at       TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_user_name ON accounts(user_id, name COLLATE NOCASE);

        CREATE TABLE IF NOT EXISTS transfers (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id       INTEGER NOT NULL,
          from_account  INTEGER NOT NULL,
          to_account    INTEGER NOT NULL,
          amount        REAL NOT NULL CHECK (amount > 0),
          note          TEXT NOT NULL DEFAULT '',
          date          TEXT NOT NULL,
          created_at    TEXT NOT NULL,
          CHECK (from_account <> to_account)
        );
        CREATE INDEX IF NOT EXISTS idx_transfers_user_date ON transfers(user_id, date);
      `);
      ensureColumn(db, 'transactions', 'account_id', 'INTEGER');
      ensureColumn(db, 'users', 'default_account_id', 'INTEGER');
      db.exec('CREATE INDEX IF NOT EXISTS idx_tx_user_account ON transactions(user_id, account_id);');

      // ทุกคน (รวมเจ้าของรายการที่ยังไม่มีแถวใน users เช่น DB รุ่นแรก) ได้กระเป๋า "เงินสด" ถ้ายังไม่มีกระเป๋าเลย
      const owners = db.prepare('SELECT id AS uid FROM users UNION SELECT DISTINCT user_id FROM transactions').all();
      const add = db.prepare(
        "INSERT INTO accounts (user_id, name, type, created_at) SELECT ?, 'เงินสด', 'cash', ? WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = ?)"
      );
      const stamp = now().stamp;
      for (const { uid } of owners) add.run(uid, stamp, uid);
      db.exec(`
        UPDATE transactions SET account_id = (SELECT MIN(a.id) FROM accounts a WHERE a.user_id = transactions.user_id)
         WHERE account_id IS NULL;
        UPDATE users SET default_account_id = (SELECT MIN(a.id) FROM accounts a WHERE a.user_id = users.id)
         WHERE default_account_id IS NULL;
      `);
    },
  },
  {
    version: 10,
    name: 'รายการประจำอัตโนมัติ (recurring, recurring_runs)',
    up(db) {
      // recurring_runs: เดือนละครั้งต่อรายการ (PRIMARY KEY กันสร้างซ้ำ แม้ระบบปิดแล้วเปิดใหม่หรือทำงานซ้อนกัน)
      // ผู้ใช้ลบรายการที่สร้างให้ไปแล้ว แถวใน runs ยังอยู่ → ไม่สร้างคืน
      db.exec(`
        CREATE TABLE IF NOT EXISTS recurring (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL,
          type        TEXT NOT NULL CHECK (type IN ('expense', 'income')),
          amount      REAL NOT NULL CHECK (amount > 0),
          category    TEXT NOT NULL,
          note        TEXT NOT NULL DEFAULT '',
          account_id  INTEGER,                      -- NULL = กระเป๋าหลัก ณ วันที่สร้างรายการ
          day         INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31), -- 31 = วันสุดท้ายของเดือน
          times       INTEGER CHECK (times IS NULL OR times > 0),    -- จำนวนงวด (NULL = ไม่มีกำหนด)
          start_date  TEXT NOT NULL,                -- ไม่สร้างรายการก่อนวันนี้
          active      INTEGER NOT NULL DEFAULT 1,
          created_at  TEXT NOT NULL,
          updated_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_recurring_user ON recurring(user_id);

        CREATE TABLE IF NOT EXISTS recurring_runs (
          recurring_id  INTEGER NOT NULL,
          user_id       INTEGER NOT NULL,
          month         TEXT NOT NULL,              -- YYYY-MM
          date          TEXT NOT NULL,
          tx_id         INTEGER,
          created_at    TEXT NOT NULL,
          PRIMARY KEY (recurring_id, month)
        );
      `);
    },
  },
  {
    version: 11,
    name: 'เป้าหมายการออม (goals, goal_entries)',
    up(db) {
      // เงินเข้าเป้าเป็นบัญชีแยก (กันเงินไว้) ไม่นับเป็นรายจ่ายและไม่ย้ายเงินระหว่างกระเป๋า
      // goal_entries.amount: บวก = เก็บเข้า, ลบ = ถอนออก ยอดเก็บแล้ว = SUM(amount)
      db.exec(`
        CREATE TABLE IF NOT EXISTS goals (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL,
          name        TEXT NOT NULL,
          target      REAL NOT NULL CHECK (target > 0),
          deadline    TEXT,                         -- YYYY-MM-DD (NULL = ไม่กำหนดวัน)
          archived    INTEGER NOT NULL DEFAULT 0,   -- ปิดเป้าแล้ว (ซ่อนจากรายการหลัก ประวัติยังอยู่)
          created_at  TEXT NOT NULL,
          updated_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(user_id);

        CREATE TABLE IF NOT EXISTS goal_entries (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          goal_id     INTEGER NOT NULL,
          user_id     INTEGER NOT NULL,
          amount      REAL NOT NULL CHECK (amount <> 0),
          date        TEXT NOT NULL,
          note        TEXT NOT NULL DEFAULT '',
          source      TEXT NOT NULL DEFAULT 'web',  -- web | line
          created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_goal_entries_goal ON goal_entries(user_id, goal_id, date);
      `);
    },
  },
  {
    version: 12,
    name: 'ผูกเป้าหมายการออมกับกระเป๋า (goals.account_id, goal_entries.transfer_id)',
    up(db) {
      // goals.account_id: กระเป๋าที่เก็บเงินของเป้านี้ (NULL = ไม่ผูก แค่จดว่ากันเงินไว้ เหมือนเดิม)
      // goal_entries.transfer_id: การโอนที่เกิดพร้อมรายการนี้ (เก็บ = โอนเข้ากระเป๋าของเป้า, ถอน = โอนออก) ยกเลิกรายการแล้วลบการโอนด้วย
      ensureColumn(db, 'goals', 'account_id', 'INTEGER');
      ensureColumn(db, 'goal_entries', 'transfer_id', 'INTEGER');
      db.exec('CREATE INDEX IF NOT EXISTS idx_goal_entries_transfer ON goal_entries(user_id, transfer_id)');
    },
  },
  {
    version: 13,
    name: 'บิลครบวงจร: ความถี่ (bills.freq_months, start_month), ยอดไม่คงที่ (bills.variable), ผูกรายการกับบิล (transactions.bill_id, bill_month)',
    up(db) {
      // freq_months: 1 = ทุกเดือน (ค่าเดิม), 12 = ทุกปี, N = ทุก N เดือน
      // start_month: เดือน (YYYY-MM) ที่ครบกำหนดรอบหนึ่ง ใช้นับรอบเมื่อ freq_months > 1 (NULL = ทุกเดือน)
      // variable: 1 = ยอดไม่คงที่ (ค่าไฟ) amount เป็นแค่ยอดประมาณ จ่ายใน LINE โดยไม่ใส่ยอดจะถามกลับ
      ensureColumn(db, 'bills', 'freq_months', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'bills', 'start_month', 'TEXT');
      ensureColumn(db, 'bills', 'variable', 'INTEGER NOT NULL DEFAULT 0');
      // bill_id: รายจ่ายที่เกิดจากการกดจ่ายบิลนั้น (ยกเลิกจ่าย = ลบรายการนี้) bill_month: รอบ (YYYY-MM) ที่จ่าย
      ensureColumn(db, 'transactions', 'bill_id', 'INTEGER');
      ensureColumn(db, 'transactions', 'bill_month', 'TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_tx_bill ON transactions(user_id, bill_id)');
      // รายการจ่ายบิลเดิม (source = bill, note = ชื่อบิล) ผูกกับบิลที่ชื่อตรงกันพอดีหนึ่งใบของผู้ใช้คนเดียวกัน
      db.exec(`
        UPDATE transactions
           SET bill_id = (SELECT b.id FROM bills b WHERE b.user_id = transactions.user_id AND b.name = transactions.note),
               bill_month = substr(date, 1, 7)
         WHERE source = 'bill' AND bill_id IS NULL
           AND (SELECT COUNT(*) FROM bills b WHERE b.user_id = transactions.user_id AND b.name = transactions.note) = 1
      `);
    },
  },
  {
    version: 14,
    name: 'จำนวนงวดของบิล (bills.times): จ่ายกี่เดือน/กี่ปี NULL = ไม่มีกำหนด',
    up(db) {
      // นับงวดที่จ่ายแล้วจากรายจ่ายที่ผูกกับบิล (นับรอบ bill_month ไม่ซ้ำ) ไม่ต้องเก็บตัวนับแยก
      ensureColumn(db, 'bills', 'times', 'INTEGER');
    },
  },
];

export const LATEST_VERSION = MIGRATIONS.at(-1).version;

export const appliedVersions = (db) =>
  db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);

const hasTable = (db, name) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

/**
 * รัน migration ที่ยังไม่เคยรัน ทีละตัวใน transaction ของตัวเอง
 * ถ้าฐานข้อมูลมีข้อมูลอยู่แล้ว จะสำรองไว้ที่ backupDir ก่อน (ฐานข้อมูลใหม่ที่ว่างอยู่ไม่ต้องสำรอง)
 * ถ้าตัวไหนพัง: ย้อนเฉพาะตัวนั้น แล้ว throw ต่อ (ไม่เปิดระบบกับ schema ที่ไม่ครบ)
 * คืนรายการเลขเวอร์ชันที่รันในครั้งนี้
 */
export function migrate(db, { backupDir, migrations = MIGRATIONS } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version     INTEGER PRIMARY KEY,
      applied_at  TEXT NOT NULL
    );
  `);
  const done = new Set(appliedVersions(db));
  const pending = migrations.filter((m) => !done.has(m.version));
  if (!pending.length) return [];

  const target = pending.at(-1).version;
  if (backupDir && hasTable(db, 'transactions')) {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = now().stamp.replace(' ', '_').replace(/:/g, ''); // 2026-12-02_151000
    const file = path.join(backupDir, `pre-migrate-${target}-${stamp}.db`);
    fs.rmSync(file, { force: true });
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    log.info(`[db] สำรองก่อนอัปเดตฐานข้อมูล: ${file}`);
  }

  const record = db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)');
  for (const m of pending) {
    db.exec('BEGIN');
    try {
      m.up(db);
      record.run(m.version, now().stamp);
      db.exec('COMMIT');
      log.info(`[db] migration ${m.version}: ${m.name}`);
    } catch (err) {
      db.exec('ROLLBACK');
      log.error(`[db] migration ${m.version} ไม่สำเร็จ (ย้อนกลับแล้ว): ${err.message}`);
      throw err;
    }
  }
  return pending.map((m) => m.version);
}
