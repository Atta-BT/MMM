// เทสต์ตาราง processed_events (กัน LINE ส่ง event ซ้ำ) ที่ระดับฐานข้อมูล
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, removeDir } from './helpers.js';

let dir, repo;
before(async () => {
  dir = tempDir();
  process.env.DATA_DIR = dir; // ต้องตั้งก่อน import db.js
  delete process.env.WEB_PASSWORD;
  repo = await import('../src/db.js');
});
after(() => {
  repo?.db.close();
  removeDir(dir);
});

test('event ใหม่ → true, event เดิม → false', () => {
  assert.equal(repo.claimEvent('E1'), true);
  assert.equal(repo.claimEvent('E1'), false);
  assert.equal(repo.claimEvent('E2'), true);
});

test('event ที่ไม่มี id ถือว่าใหม่เสมอ และไม่ถูกเก็บ', () => {
  const before = repo.db.prepare('SELECT COUNT(*) AS c FROM processed_events').get().c;
  assert.equal(repo.claimEvent(undefined), true);
  assert.equal(repo.claimEvent(''), true);
  assert.equal(repo.db.prepare('SELECT COUNT(*) AS c FROM processed_events').get().c, before);
});

test('ลบ event ที่เก่ากว่า 7 วัน แต่เก็บของใหม่ไว้', () => {
  const ins = repo.db.prepare('INSERT INTO processed_events (event_id, received_at) VALUES (?, ?)');
  ins.run('OLD', '2000-01-01 00:00:00');
  ins.run('RECENT', '2999-01-01 00:00:00');
  assert.equal(repo.pruneEvents(), 1);
  const ids = repo.db.prepare('SELECT event_id FROM processed_events').all().map((r) => r.event_id);
  assert.ok(!ids.includes('OLD'));
  assert.ok(ids.includes('RECENT'));
  // id ที่ถูกลบไปแล้ว ถ้ามาอีกจะนับเป็นของใหม่
  assert.equal(repo.claimEvent('OLD'), true);
});
