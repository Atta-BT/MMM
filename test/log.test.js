// เทสต์ src/log.js: รูปแบบบรรทัด และการหมุนไฟล์ log
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createLogger } from '../src/log.js';
import { tempDir, removeDir, testEnv, ROOT } from './helpers.js';

const LINE_RE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] (INFO|WARN|ERROR) /;

let dir;
before(() => { dir = tempDir(); });
after(() => removeDir(dir));

const read = (f) => fs.readFileSync(f, 'utf8');
const lines = (f) => read(f).trimEnd().split('\n');

test('ทุกบรรทัดมีเวลาและระดับนำหน้า', () => {
  const file = path.join(dir, 'fmt', 'app.log'); // โฟลเดอร์ยังไม่มี ต้องสร้างให้เอง
  const log = createLogger({ file });
  log.info('เริ่มระบบ', 3, 'คน');
  log.warn('เตือน', { a: 1 });
  log.error('พัง', new Error('boom'));

  const text = read(file);
  const [l1, l2, l3] = text.split('\n');
  assert.match(l1, LINE_RE);
  assert.ok(l1.endsWith('INFO เริ่มระบบ 3 คน'));
  assert.match(l2, /WARN เตือน \{ a: 1 \}$/);
  assert.match(l3, /ERROR พัง Error: boom$/);
  assert.match(text, /at .*log\.test\.js/); // error มี stack trace
});

test('เวลาเป็นเวลาไทย (Asia/Bangkok)', () => {
  const file = path.join(dir, 'tz.log');
  createLogger({ file }).info('x');
  const stamp = read(file).slice(1, 20);
  const th = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const diff = Math.abs(new Date(stamp.replace(' ', 'T')) - new Date(th.replace(' ', 'T')));
  assert.ok(diff < 5000, `${stamp} vs ${th}`);
});

test('หมุนไฟล์เมื่อเกินขนาด และเก็บไว้ไม่เกินจำนวนที่กำหนด', () => {
  const sub = path.join(dir, 'rotate');
  const file = path.join(sub, 'app.log');
  const log = createLogger({ file, maxBytes: 200, keep: 3 });
  for (let i = 1; i <= 60; i++) log.info(`บรรทัดที่ ${i}`);

  const files = fs.readdirSync(sub).sort();
  assert.deepEqual(files, ['app.1.log', 'app.2.log', 'app.log']);
  for (const f of files) {
    // ไฟล์เกิน maxBytes ได้ไม่เกิน 1 บรรทัด (หมุนก่อนเขียนบรรทัดถัดไป)
    assert.ok(fs.statSync(path.join(sub, f)).size < 200 + 100, f);
    for (const l of lines(path.join(sub, f))) assert.match(l, LINE_RE);
  }
  // บรรทัดล่าสุดอยู่ใน app.log, ไฟล์เลขมากกว่าเก่ากว่า
  assert.ok(read(file).includes('บรรทัดที่ 60'));
  const num = (f) => Number(lines(path.join(sub, f)).at(-1).match(/บรรทัดที่ (\d+)/)[1]);
  assert.ok(num('app.2.log') < num('app.1.log') && num('app.1.log') < num('app.log'));
});

test('ต่อท้ายไฟล์เดิมที่มีอยู่แล้ว และนับขนาดเดิมด้วย', () => {
  const sub = path.join(dir, 'existing');
  fs.mkdirSync(sub);
  const file = path.join(sub, 'app.log');
  fs.writeFileSync(file, 'x'.repeat(500) + '\n'); // ใหญ่เกิน maxBytes อยู่แล้ว
  createLogger({ file, maxBytes: 200, keep: 2 }).info('ใหม่');
  assert.equal(read(path.join(sub, 'app.1.log')), 'x'.repeat(500) + '\n');
  assert.match(read(file), /INFO ใหม่\n$/);
});

test('ไม่ตั้ง LOG_FILE → เขียนออกหน้าจอ (INFO → stdout, WARN/ERROR → stderr)', () => {
  const code = `import { log } from './src/log.js'; log.info('ok-info'); log.warn('ok-warn'); log.error('ok-error');`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: testEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\[[^\]]+\] INFO ok-info\n$/);
  assert.match(r.stderr, /WARN ok-warn\n.*ERROR ok-error\n$/s);
});

test('ตั้ง LOG_FILE → เขียนลงไฟล์ ไม่ออกหน้าจอ', () => {
  const file = path.join(dir, 'env', 'app.log');
  const code = `process.env.LOG_FILE = ${JSON.stringify(file)}; const { log } = await import('./src/log.js'); log.info('in-file');`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: testEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.match(read(file), /INFO in-file\n$/);
});
