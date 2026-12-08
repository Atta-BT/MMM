// ปุ่ม "เลิกทำ" หลังลบรายการ: POST /api/transactions/:id/restore
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, api, ADMIN } from './helpers.js';

const dan = { username: 'dan', password: 'dan-pass-12345' };
const eve = { username: 'eve', password: 'eve-pass-12345' };

let srv;
const call = (method, p, opts) => api(srv.base, method, p, opts);

before(async () => {
  srv = await startServer();
  for (const u of [dan, eve]) {
    const r = await call('POST', '/api/users', { auth: ADMIN, body: { ...u, name: u.username } });
    assert.equal(r.status, 201);
  }
});
after(async () => { await srv?.stop(); });

const addTx = async (auth, text = 'ข้าว 60', date = '2026-11-20') => {
  const r = await call('POST', '/api/quick', { auth, body: { text, date } });
  assert.equal(r.status, 201);
  return r.body;
};

describe('เลิกทำการลบรายการ', () => {
  test('ลบแล้วกู้คืน: ได้ id และทุกช่องเหมือนเดิม', async () => {
    const tx = await addTx(dan, 'กาแฟ 65');
    const edited = await call('PATCH', `/api/transactions/${tx.id}`, { auth: dan, body: { note: 'กาแฟเย็น' } });
    assert.equal(edited.status, 200);

    const del = await call('DELETE', `/api/transactions/${tx.id}`, { auth: dan });
    assert.equal(del.status, 200);
    assert.equal(del.body.ok, true);
    assert.ok(del.body.undo_seconds >= 5);
    const gone = await call('GET', '/api/transactions?month=2026-11', { auth: dan });
    assert.ok(!gone.body.some((t) => t.id === tx.id));

    const r = await call('POST', `/api/transactions/${tx.id}/restore`, { auth: dan });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body, edited.body); // id, created_at, source, updated_at ครบ
    const back = await call('GET', '/api/transactions?month=2026-11', { auth: dan });
    assert.deepEqual(back.body.find((t) => t.id === tx.id), edited.body);
  });

  test('กู้ซ้ำไม่ได้ (รายการกลับมาแล้ว)', async () => {
    const tx = await addTx(dan);
    await call('DELETE', `/api/transactions/${tx.id}`, { auth: dan });
    assert.equal((await call('POST', `/api/transactions/${tx.id}/restore`, { auth: dan })).status, 201);
    const again = await call('POST', `/api/transactions/${tx.id}/restore`, { auth: dan });
    assert.equal(again.status, 404);
    assert.match(again.body.error, /เลิกทำไม่ได้/);
  });

  test('รายการที่ไม่ได้ลบ หรือไม่มีอยู่ → 404', async () => {
    const tx = await addTx(dan);
    assert.equal((await call('POST', `/api/transactions/${tx.id}/restore`, { auth: dan })).status, 404);
    assert.equal((await call('POST', '/api/transactions/999999/restore', { auth: dan })).status, 404);
  });

  test('คนอื่นกู้รายการที่เราลบไม่ได้ และไม่เห็นข้อมูล', async () => {
    const tx = await addTx(dan, 'ยา 250');
    await call('DELETE', `/api/transactions/${tx.id}`, { auth: dan });
    for (const who of [eve, ADMIN]) {
      const r = await call('POST', `/api/transactions/${tx.id}/restore`, { auth: who });
      assert.equal(r.status, 404);
      assert.doesNotMatch(JSON.stringify(r.body), /ยา|250/);
    }
    const eveList = await call('GET', '/api/transactions?all=1', { auth: eve });
    assert.ok(!eveList.body.some((t) => t.id === tx.id));
    // เจ้าของยังกู้ได้
    const r = await call('POST', `/api/transactions/${tx.id}/restore`, { auth: dan });
    assert.equal(r.status, 201);
    assert.equal(r.body.note, 'ยา');
  });

  test('ลบรายการที่ไม่ใช่ของเรา → 404 และรายการเจ้าของยังอยู่', async () => {
    const tx = await addTx(dan, 'ขนม 30');
    assert.equal((await call('DELETE', `/api/transactions/${tx.id}`, { auth: eve })).status, 404);
    assert.equal((await call('POST', `/api/transactions/${tx.id}/restore`, { auth: eve })).status, 404);
    const list = await call('GET', '/api/transactions?month=2026-11', { auth: dan });
    assert.ok(list.body.some((t) => t.id === tx.id));
  });

  test('กู้คืนแล้วลิงก์กับสลิปยังอยู่ (id เดิม)', async () => {
    const tx = await addTx(dan, 'โอน 500');
    const db = new DatabaseSync(path.join(srv.dataDir, 'money.db'));
    const danId = db.prepare('SELECT id FROM users WHERE username = ?').get('dan').id;
    db.prepare(`INSERT INTO slips (user_id, amount, status, tx_id, created_at) VALUES (?, 500, 'saved', ?, '2026-11-20 10:00:00')`)
      .run(danId, tx.id);
    await call('DELETE', `/api/transactions/${tx.id}`, { auth: dan });
    await call('POST', `/api/transactions/${tx.id}/restore`, { auth: dan });
    const linked = db.prepare(
      'SELECT t.id FROM slips s JOIN transactions t ON t.id = s.tx_id AND t.user_id = s.user_id WHERE s.tx_id = ?'
    ).get(tx.id);
    db.close();
    assert.equal(linked?.id, tx.id);
  });

  test('ต้องล็อกอิน และต้องเป็น JSON (กัน CSRF)', async () => {
    const tx = await addTx(dan);
    await call('DELETE', `/api/transactions/${tx.id}`, { auth: dan });
    const anon = await fetch(`${srv.base}/api/transactions/${tx.id}/restore`, { method: 'POST' });
    assert.equal(anon.status, 401);
    const form = await call('POST', `/api/transactions/${tx.id}/restore`, {
      auth: dan, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    assert.equal(form.status, 403);
  });
});
