// เทสต์ตรวจค่า config ตอนเปิดระบบ (src/config.js + src/preflight.js)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkConfig, parseRemindHour, DEFAULT_REMIND_HOUR } from '../src/config.js';
import { startServer, tempDir, removeDir } from './helpers.js';

const SECRET = '0123456789abcdef0123456789abcdef';
const TOKEN = 'A'.repeat(172);
const TESS = 'C:\\Program Files\\Tesseract-OCR\\tesseract.exe';
const GOOD = {
  LINE_CHANNEL_SECRET: SECRET,
  LINE_CHANNEL_ACCESS_TOKEN: TOKEN,
  PUBLIC_URL: 'https://example.sslip.io',
  REMIND_HOUR: '9',
  TESSERACT_PATH: TESS,
};
const allFiles = { exists: () => true };
const check = (env, opts = allFiles) => checkConfig(env, opts);
const keys = (issues, level) => issues.filter((i) => !level || i.level === level).map((i) => i.key);

describe('checkConfig', () => {
  test('ค่าถูกครบ → ไม่มีปัญหา', () => {
    assert.deepEqual(check(GOOD), []);
  });

  test('ไม่ได้ตั้งค่า LINE / PUBLIC_URL → เตือน แต่ไม่หยุดระบบ', () => {
    const issues = check({ TESSERACT_PATH: TESS });
    assert.deepEqual(keys(issues, 'fatal'), []);
    assert.deepEqual(keys(issues).sort(), ['LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PUBLIC_URL']);
  });

  test('LINE secret / token รูปแบบผิด → เตือน และไม่มีค่าจริงหลุดลงข้อความ', () => {
    const badSecret = 'not-a-real-secret-value';
    const badToken = 'short token';
    const issues = check({ ...GOOD, LINE_CHANNEL_SECRET: badSecret, LINE_CHANNEL_ACCESS_TOKEN: badToken });
    assert.deepEqual(keys(issues).sort(), ['LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET']);
    for (const i of issues) {
      assert.ok(!i.message.includes(badSecret));
      assert.ok(!i.message.includes(badToken));
    }
  });

  test('LINE secret: ข้อความบอกตรงจุดว่าผิดที่ความยาวหรือตัวอักษร', () => {
    const msg = (v) => check({ ...GOOD, LINE_CHANNEL_SECRET: v })[0].message;
    assert.match(msg('abc123'), /ยาว 6 ตัว/);
    const wrongChars = 'test-secret-0123456789abcdef0123'; // 32 ตัวพอดี
    assert.equal(wrongChars.length, 32);
    assert.match(msg(wrongChars), /ไม่ใช่ 0-9 a-f/);
    assert.doesNotMatch(msg(wrongChars), /ยาว 32 ตัว แต่ที่ตั้งไว้/);
  });

  test('ช่องว่างหัวท้ายค่า → เตือน', () => {
    assert.deepEqual(keys(check({ ...GOOD, LINE_CHANNEL_SECRET: ` ${SECRET} ` })), ['LINE_CHANNEL_SECRET']);
  });

  test('PUBLIC_URL ต้องเป็น https และเป็นลิงก์เต็ม', () => {
    assert.deepEqual(keys(check({ ...GOOD, PUBLIC_URL: 'http://example.com' })), ['PUBLIC_URL']);
    assert.deepEqual(keys(check({ ...GOOD, PUBLIC_URL: 'example.com' })), ['PUBLIC_URL']);
    assert.deepEqual(check({ ...GOOD, PUBLIC_URL: 'https://168-222-28-132.sslip.io/' }), []);
  });

  test('REMIND_HOUR: 0–23 ผ่าน, 24 ขึ้นไป = ปิดแจ้งเตือน (เตือนให้รู้), ไม่ใช่ตัวเลข = เตือน', () => {
    for (const h of ['0', '9', '23']) assert.deepEqual(check({ ...GOOD, REMIND_HOUR: h }), [], h);
    const off = check({ ...GOOD, REMIND_HOUR: '99' });
    assert.equal(off.length, 1);
    assert.match(off[0].message, /ปิดแจ้งเตือน/);
    for (const h of ['abc', '9.5', '-1']) {
      assert.deepEqual(keys(check({ ...GOOD, REMIND_HOUR: h }), 'warn'), ['REMIND_HOUR'], h);
    }
  });

  test('PORT และ APP_TZ ผิด → หยุดระบบ (fatal)', () => {
    assert.deepEqual(keys(check({ ...GOOD, PORT: 'abc' }), 'fatal'), ['PORT']);
    assert.deepEqual(keys(check({ ...GOOD, PORT: '70000' }), 'fatal'), ['PORT']);
    assert.deepEqual(keys(check({ ...GOOD, APP_TZ: 'Mars/Olympus' }), 'fatal'), ['APP_TZ']);
    assert.deepEqual(check({ ...GOOD, PORT: '3001', APP_TZ: 'Asia/Bangkok' }), []);
  });

  test('HOST ต้องเป็น IP (หรือ localhost)', () => {
    assert.deepEqual(keys(check({ ...GOOD, HOST: 'my server' }), 'fatal'), ['HOST']);
    for (const HOST of ['127.0.0.1', '0.0.0.0', '::', 'localhost']) assert.deepEqual(check({ ...GOOD, HOST }), [], HOST);
  });

  test('LINE_OWNER_ID ต้องเป็น User ID (U + 32 ตัว) ไม่ใช่ LINE ID', () => {
    assert.deepEqual(keys(check({ ...GOOD, LINE_OWNER_ID: '@mylineid' })), ['LINE_OWNER_ID']);
    assert.deepEqual(check({ ...GOOD, LINE_OWNER_ID: `U${SECRET}` }), []);
  });

  test('Tesseract: ไม่มีโปรแกรม หรือไม่มีภาษาไทย → เตือน; ชื่อคำสั่งเฉยๆ (Linux) ไม่ตรวจไฟล์', () => {
    assert.match(check(GOOD, { exists: () => false })[0].message, /ไม่พบ Tesseract/);
    assert.match(check(GOOD, { exists: (f) => !f.endsWith('tha.traineddata') })[0].message, /ภาษาไทย/);
    assert.deepEqual(check({ ...GOOD, TESSERACT_PATH: 'tesseract' }, { exists: () => false }), []);
  });
});

test('parseRemindHour: ว่าง/อ่านไม่ออก → ค่าเริ่มต้น, 24 ขึ้นไปคงไว้ (ปิดแจ้งเตือน)', () => {
  assert.equal(parseRemindHour(undefined), DEFAULT_REMIND_HOUR);
  assert.equal(parseRemindHour(''), DEFAULT_REMIND_HOUR); // เดิม Number('') = 0 → เตือนตอนเที่ยงคืน
  assert.equal(parseRemindHour('abc'), DEFAULT_REMIND_HOUR);
  assert.equal(parseRemindHour(' 7 '), 7);
  assert.equal(parseRemindHour('0'), 0);
  assert.equal(parseRemindHour('99'), 99);
});

describe('ตอนเปิดระบบจริง', () => {
  test('APP_TZ ผิด → หยุดก่อนเปิดฐานข้อมูล พร้อมบอกวิธีแก้', async () => {
    const dir = tempDir();
    try {
      await assert.rejects(startServer({ DATA_DIR: dir, APP_TZ: 'Mars/Olympus' }), (err) => {
        assert.match(err.message, /code 1/);
        assert.match(err.message, /APP_TZ="Mars\/Olympus"/);
        assert.match(err.message, /หยุดระบบ/);
        return true;
      });
      assert.ok(!fs.existsSync(path.join(dir, 'money.db')), 'ไม่ควรสร้างฐานข้อมูล');
    } finally {
      removeDir(dir);
    }
  });

  test('ค่าที่ไม่ร้ายแรงผิด → เตือนใน log แต่ระบบเปิดได้', async () => {
    const srv = await startServer({ PUBLIC_URL: 'http://example.com', REMIND_HOUR: 'abc' });
    try {
      const out = srv.output();
      assert.match(out, /WARN \[config\] PUBLIC_URL="http:\/\/example\.com"/);
      assert.match(out, /WARN \[config\] REMIND_HOUR="abc"/);
      assert.match(out, /พร้อมแล้ว/);
    } finally {
      await srv.stop();
    }
  });
});
