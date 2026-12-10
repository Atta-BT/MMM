// ไฟล์ประกอบหน้าเว็บ (app.js, styles.css, login.js, login.css): Content-Type, cache, กัน path traversal
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startServer, sessionCookie, ROOT, ADMIN } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

/** ส่ง path ตามตัวอักษรเป๊ะ (fetch จะแปลง ../ ให้ก่อน จึงทดสอบ path traversal ไม่ได้) */
function raw(p, { method = 'GET', headers = {} } = {}) {
  const { hostname, port } = new URL(srv.base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('ส่งไฟล์ประกอบหน้าเว็บ', () => {
  for (const [file, type] of [
    ['app.js', 'text/javascript; charset=utf-8'],
    ['styles.css', 'text/css; charset=utf-8'],
    ['login.js', 'text/javascript; charset=utf-8'],
    ['login.css', 'text/css; charset=utf-8'],
    ['theme.js', 'text/javascript; charset=utf-8'],
  ]) {
    test(`${file}: ไม่ต้องล็อกอิน, Content-Type ถูก, เนื้อหาตรงไฟล์`, async () => {
      const r = await raw('/' + file);
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-type'], type);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['cache-control'], 'no-cache');
      assert.ok(r.headers.etag);
      assert.equal(r.body, fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'));
    });
  }

  test('ไฟล์ไม่เปลี่ยน → ตอบ 304 ไม่ส่งเนื้อหาซ้ำ', async () => {
    const first = await raw('/app.js');
    const again = await raw('/app.js', { headers: { 'If-None-Match': first.headers.etag } });
    assert.equal(again.status, 304);
    assert.equal(again.body, '');
    const stale = await raw('/app.js', { headers: { 'If-None-Match': '"old"' } });
    assert.equal(stale.status, 200);
  });

  test('ฟอนต์ใน /fonts/: ไม่ต้องล็อกอิน, font/woff2, เก็บ cache ได้นาน, ไฟล์ OFL.txt ไม่ส่ง', async () => {
    for (const f of ['anuphan.woff2', 'anuphan-latin.woff2']) {
      const r = await raw('/fonts/' + f);
      assert.equal(r.status, 200, f);
      assert.equal(r.headers['content-type'], 'font/woff2');
      assert.match(r.headers['cache-control'], /max-age=31536000/);
      assert.equal(Number(r.headers['content-length']), fs.statSync(path.join(ROOT, 'public', 'fonts', f)).size);
    }
    assert.notEqual((await raw('/fonts/OFL.txt')).status, 200); // ไม่ใช่ไฟล์ static → ต้องล็อกอิน (401)
    assert.equal((await raw('/fonts/nothing.woff2')).status, 404);
  });

  test('HEAD ได้ header แต่ไม่มีเนื้อหา', async () => {
    const r = await raw('/styles.css', { method: 'HEAD' });
    assert.equal(r.status, 200);
    assert.equal(r.body, '');
    assert.ok(Number(r.headers['content-length']) > 0);
  });

  test('หน้าเว็บเรียกไฟล์ที่แยกออกมา ไม่มี script/style ฝังในหน้า', () => {
    for (const [page, css, js] of [['index.html', 'styles.css', 'app.js'], ['login.html', 'login.css', 'login.js'], ['register.html', 'login.css', 'register.js']]) {
      const html = fs.readFileSync(path.join(ROOT, 'public', page), 'utf8');
      assert.match(html, new RegExp(`<link rel="stylesheet" href="/${css}">`));
      assert.match(html, new RegExp(`<script src="/${js}"></script>`));
      assert.match(html, /<script src="\/theme\.js"><\/script>\s*<link rel="stylesheet"/); // ธีมต้องมาก่อน CSS (ไม่กระพริบ)
      assert.doesNotMatch(html, /<script>|<style>/);
    }
  });

  test('หน้าเว็บไม่ใช้ alert/confirm/prompt ของเบราว์เซอร์แล้ว', () => {
    const js = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    assert.doesNotMatch(js, /(^|[^.\w])(alert|confirm|prompt)\(/m);
  });

  test('หน้า HTML มี nosniff ด้วย', async () => {
    const r = await raw('/login');
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
  });
});

describe('ไม่ส่งไฟล์ที่ไม่ควรส่ง', () => {
  const blocked = [
    '/../.env',
    '/..%2f.env',
    '/%2e%2e/.env',
    '/%2e%2e%2f.env',
    '/..%5c.env',
    '/..\\.env',
    '/public/../src/db.js',
    '/../src/server.js',
    '/%2e%2e%2fsrc%2fserver.js',
    '/.env',
    '/.git/config',
    '/../data/money.db',
    '/../package.json',
    '/app.js%00.css',
    '/missing.js',
    '/index.html',
    '/login.html',
    '/register.html',
    '/app.JS.bak',
  ];
  for (const p of blocked) {
    test(`${p} → ไม่ได้เนื้อหาไฟล์`, async () => {
      const r = await raw(p);
      assert.ok([302, 400, 401, 404].includes(r.status), `${p} ได้ ${r.status}`);
      assert.doesNotMatch(r.body, /WEB_PASSWORD|LINE_CHANNEL|import |"name"|SQLite|\[core\]/);
    });
  }

  test('/index.html ต้องล็อกอินเหมือนหน้าแรก', async () => {
    const r = await raw('/index.html');
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, '/login');
    const c = await sessionCookie(srv.base, ADMIN);
    const ok = await raw('/index.html', { headers: { Cookie: c } });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /text\/html/);
  });

  test('server ยังทำงานปกติหลังโดนลองเจาะ', async () => {
    assert.equal((await raw('/health')).status, 200);
  });
});
