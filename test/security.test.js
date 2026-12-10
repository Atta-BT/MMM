// PLAN 5.4: security headers ทุกคำตอบ, CSP ไม่อนุญาต inline script, error เป็น JSON ภาษาไทย ไม่มี stack trace
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startServer, sessionCookie, ROOT, ADMIN } from './helpers.js';

let srv, cookie;
before(async () => {
  srv = await startServer();
  cookie = await sessionCookie(srv.base, ADMIN);
});
after(async () => { await srv?.stop(); });

function req(p, { method = 'GET', headers = {}, body } = {}) {
  const { hostname, port } = new URL(srv.base);
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname, port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

const BASIC = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
};

describe('security headers', () => {
  const cases = [
    ['หน้าเข้าสู่ระบบ', '/login', {}],
    ['หน้าหลัก', '/', () => ({ cookie })],
    ['ไฟล์ static', '/app.js', {}],
    ['API ที่ล็อกอินแล้ว', '/api/me', () => ({ cookie })],
    ['API ที่ยังไม่ล็อกอิน (401)', '/api/me', {}],
    ['ไม่พบ (404)', '/api/nothing-here', () => ({ cookie })],
    ['health', '/health', {}],
  ];
  for (const [name, p, h] of cases) {
    test(`${name}: มีครบ`, async () => {
      const r = await req(p, { headers: typeof h === 'function' ? h() : h });
      for (const [k, v] of Object.entries(BASIC)) assert.equal(r.headers[k], v, `${name} ${k}`);
      assert.match(r.headers['content-security-policy'], /script-src 'self'(;|$)/);
      assert.match(r.headers['permissions-policy'], /camera=\(\)/);
    });
  }

  test('CSP: สคริปต์จากไฟล์ของเราเท่านั้น ห้าม inline/eval ห้ามซ้อนใน iframe', async () => {
    const csp = (await req('/login')).headers['content-security-policy'];
    const dir = (name) => csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + ' '));
    assert.equal(dir('script-src'), "script-src 'self'");
    assert.equal(dir('frame-ancestors'), "frame-ancestors 'none'");
    assert.equal(dir('object-src'), "object-src 'none'");
    assert.equal(dir('default-src'), "default-src 'self'");
    assert.doesNotMatch(csp, /unsafe-eval|\*/);
  });

  test('HSTS เฉพาะที่มาทาง HTTPS (ผ่าน Caddy) และไม่ครอบโดเมนย่อย', async () => {
    assert.equal((await req('/login')).headers['strict-transport-security'], undefined);
    const r = await req('/login', { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(r.headers['strict-transport-security'], 'max-age=31536000');
  });
});

describe('หน้าเว็บใช้ได้กับ CSP', () => {
  const pages = ['index.html', 'login.html', 'register.html'].map((f) => [f, fs.readFileSync(path.join(ROOT, 'public', f), 'utf8')]);

  test('ไม่มี inline script หรือ event handler ใน HTML', () => {
    for (const [f, html] of pages) {
      for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        assert.match(m[1], /\bsrc="\/[^"]+"/, `${f}: <script> ต้องมี src`);
        assert.equal(m[2].trim(), '', `${f}: <script> ต้องไม่มีโค้ดข้างใน`);
      }
      assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${f}: ห้ามมี onclick= ฯลฯ`);
      assert.doesNotMatch(html, /<style\b/i, `${f}: ห้ามมี <style>`);
      assert.doesNotMatch(html, /javascript:/i, f);
    }
  });

  test('ไม่โหลดอะไรจากโดเมนอื่น (CSP บล็อก)', () => {
    for (const [f, html] of pages) {
      assert.doesNotMatch(html, /\b(?:src|href)="(?:https?:)?\/\//i, f);
    }
    for (const f of ['app.js', 'login.js', 'register.js', 'theme.js', 'sw.js', 'styles.css', 'login.css']) {
      const code = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8');
      assert.doesNotMatch(code, /fetch\(\s*['"`]https?:|url\(\s*['"]?https?:|@import/i, f);
      assert.doesNotMatch(code, /\beval\(|new Function\(/, f);
    }
  });
});

describe('error เป็น JSON ภาษาไทย ไม่มี stack trace', () => {
  const thaiJson = (r) => {
    assert.match(r.headers['content-type'], /^application\/json/);
    const { error } = JSON.parse(r.body);
    assert.match(error, /[ก-๙]/, `ต้องเป็นภาษาไทย: ${error}`);
    assert.doesNotMatch(r.body, /\bat \S+ \(|node:internal|[A-Z]:\\|\/src\//, 'ห้ามมี stack trace หรือ path');
    return error;
  };

  test('404: API, หน้าที่ไม่มี, ไฟล์ static ที่ไม่มี', async () => {
    for (const [p, h] of [['/api/nothing-here', { cookie }], ['/no-such-page', { cookie }], ['/no-such-file.js', {}]]) {
      const r = await req(p, { headers: h });
      assert.equal(r.status, 404, p);
      thaiJson(r);
    }
  });

  test('401 ยังไม่ล็อกอิน', async () => {
    const r = await req('/api/me');
    assert.equal(r.status, 401);
    thaiJson(r);
  });

  test('LINE webhook ลายเซ็นผิด → 401 JSON ภาษาไทย', async () => {
    const r = await req('/webhook', { method: 'POST', headers: { 'x-line-signature': 'bad', 'content-type': 'application/json' }, body: '{"events":[]}' });
    assert.equal(r.status, 401);
    thaiJson(r);
  });

  test('ส่งข้อมูลใหญ่เกิน → 413 (ไม่ใช่ 500) และระบบยังทำงานต่อ', async () => {
    const big = JSON.stringify({ name: 'x'.repeat(1_100_000) });
    const r = await req('/api/me', {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json', origin: srv.base, 'content-length': Buffer.byteLength(big) },
      body: big,
    }).catch((e) => ({ error: e }));
    // บางครั้ง socket ปิดก่อนอ่านคำตอบครบ ถือว่าไม่ล่ม ถ้าได้คำตอบต้องเป็น 413
    if (!r.error) {
      assert.equal(r.status, 413);
      thaiJson(r);
    }
    assert.equal((await req('/health')).status, 200);
  });

  test('ข้อผิดพลาดของ validation เป็นภาษาไทย', async () => {
    const r = await req('/api/summary?month=abc', { headers: { cookie } });
    assert.equal(r.status, 400);
    thaiJson(r);
  });
});
