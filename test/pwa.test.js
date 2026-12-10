// ติดตั้งเป็นแอป (PWA): manifest, ไอคอน, service worker
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer, ROOT } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

/** ขนาดรูป PNG จาก IHDR */
function pngSize(buf) {
  assert.equal(buf.subarray(1, 4).toString('latin1'), 'PNG', 'ไม่ใช่ไฟล์ PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** ความทึบของพิกเซลมุมซ้ายบน (255 = ทึบ, 0 = โปร่งใส) */
function cornerAlpha(buf) {
  const colorType = buf[25];
  const idat = [];
  for (let i = 8; i < buf.length;) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString('latin1');
    if (type === 'IDAT') idat.push(buf.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  // แถวแรก พิกเซลแรก: ทุก filter ให้ค่าเดิม (ไม่มีพิกเซลก่อนหน้า) ไบต์ 0 = ชนิด filter
  if (colorType === 6) return raw[4]; // RGBA
  if (colorType === 2) return 255; // RGB ไม่มีช่องโปร่งใส
  throw new Error('PNG color type ' + colorType);
}

describe('manifest', () => {
  let manifest;
  test('ส่งได้โดยไม่ต้องล็อกอิน ชนิดไฟล์ถูก อ่านเป็น JSON ได้', async () => {
    const res = await fetch(srv.base + '/manifest.webmanifest');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
    manifest = await res.json();
  });

  test('มีช่องที่จำเป็นสำหรับติดตั้ง', () => {
    assert.equal(manifest.name, 'เงินของฉัน');
    assert.ok(manifest.short_name && manifest.short_name.length <= 12);
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.display, 'standalone');
    assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
    assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
    const sizes = manifest.icons.map((i) => `${i.sizes}:${i.purpose}`);
    assert.ok(sizes.includes('192x192:any'));
    assert.ok(sizes.includes('512x512:any'));
    assert.ok(sizes.includes('512x512:maskable'));
  });

  test('ไอคอนทุกอันมีอยู่จริง เป็น PNG ขนาดตรงที่ประกาศ', async () => {
    const all = [...manifest.icons, ...manifest.shortcuts.flatMap((s) => s.icons)];
    for (const icon of all) {
      const res = await fetch(srv.base + icon.src);
      assert.equal(res.status, 200, icon.src);
      assert.equal(res.headers.get('content-type'), 'image/png');
      const { width, height } = pngSize(Buffer.from(await res.arrayBuffer()));
      assert.equal(`${width}x${height}`, icon.sizes, icon.src);
    }
  });

  test('ทางลัดชี้ไปหน้าที่มีจริง', () => {
    const views = ['add', 'tx', 'summary'];
    for (const s of manifest.shortcuts) assert.ok(views.includes(s.url.replace('/#', '')), s.url);
  });
});

describe('ไอคอน iPhone และ favicon', () => {
  test('apple-touch-icon 180x180 ไม่มีพื้นโปร่งใสตรงมุม (iPhone จะเติมสีดำ)', async () => {
    const res = await fetch(srv.base + '/apple-touch-icon.png');
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(pngSize(buf), { width: 180, height: 180 });
    assert.equal(cornerAlpha(buf), 255);
  });

  test('ไอคอนแบบมุมโค้ง มุมโปร่งใส / แบบ maskable เต็มกรอบ', () => {
    const read = (f) => fs.readFileSync(path.join(ROOT, 'public', f));
    assert.equal(cornerAlpha(read('icon-512.png')), 0);
    assert.equal(cornerAlpha(read('icon-maskable-512.png')), 255);
  });

  test('ทุกหน้าใส่ manifest, ไอคอน และ apple-touch-icon', () => {
    for (const page of ['index.html', 'login.html', 'register.html']) {
      const html = fs.readFileSync(path.join(ROOT, 'public', page), 'utf8');
      assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/, page);
      assert.match(html, /<link rel="icon" type="image\/png" sizes="192x192" href="\/icon-192\.png">/, page);
      assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/, page);
      assert.match(html, /<meta name="theme-color"/, page);
    }
  });
});

describe('service worker', () => {
  test('/sw.js ส่งเป็น JavaScript ไม่ต้องล็อกอิน', async () => {
    const res = await fetch(srv.base + '/sw.js');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-cache'); // อัปเดตระบบแล้วเบราว์เซอร์ได้ sw ใหม่
  });

  test('ไม่ยุ่งกับ /api, /webhook, /health และคำขอที่ไม่ใช่ GET', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
    assert.match(sw, /request\.method !== 'GET'/);
    assert.match(sw, /startsWith\('\/api\/'\)/);
    assert.match(sw, /'\/webhook'/);
    assert.match(sw, /!res\.redirected/); // ไม่เก็บหน้า redirect ไป /login
  });

  test('ไฟล์ที่ sw เก็บตอนติดตั้ง มีอยู่จริงทุกไฟล์ (ไม่อย่างนั้นติดตั้ง sw ไม่สำเร็จ)', async () => {
    const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
    const shell = JSON.parse(sw.match(/const SHELL = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
    assert.ok(shell.length >= 5);
    for (const p of shell) assert.equal((await fetch(srv.base + p)).status, 200, p);
  });

  test('หน้าเว็บทั้งสองหน้าลงทะเบียน sw', () => {
    for (const file of ['app.js', 'login.js', 'register.js']) {
      const js = fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
      assert.match(js, /serviceWorker\.register\('\/sw\.js'\)/, file);
    }
  });
});
