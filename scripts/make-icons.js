// สร้างไอคอนแอป (PNG) จาก assets/app-icon.svg ด้วย Chrome หรือ Edge แบบ headless
// ใช้ตอนแก้หน้าตาไอคอนเท่านั้น ระบบที่รันจริงไม่ได้เรียกไฟล์นี้
//   node scripts/make-icons.js            (หา Chrome/Edge เอง หรือกำหนด CHROME_PATH)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SVG = fs.readFileSync(path.join(ROOT, 'assets', 'app-icon.svg'), 'utf8');
const OUT = path.join(ROOT, 'public');

// แบบมีมุมโค้ง (พื้นหลังโปร่งใส) / แบบเต็มกรอบ (maskable: Android ตัดเป็นวงกลมหรือรูปอื่น, iPhone ตัดมุมเอง)
const ICONS = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
  { file: 'icon-maskable-512.png', size: 512, fullBleed: true, scale: 0.8 },
  { file: 'apple-touch-icon.png', size: 180, fullBleed: true, scale: 0.88 },
];

function variant({ fullBleed, scale = 1 }) {
  let s = SVG;
  if (fullBleed) s = s.replace('<rect id="plate" width="512" height="512" rx="112"', '<rect id="plate" width="512" height="512" rx="0"');
  if (scale !== 1) s = s.replace('<g id="art">', `<g id="art" transform="translate(256 256) scale(${scale}) translate(-256 -256)">`);
  return s;
}

function findChrome() {
  const list = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  const found = list.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('ไม่พบ Chrome หรือ Edge: ตั้ง CHROME_PATH ให้ชี้ไปที่ไฟล์โปรแกรม');
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9400 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'money-icons-'));
const chrome = spawn(findChrome(), ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });

try {
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch {}
    if (!page) await sleep(200);
  }
  if (!page) throw new Error('เปิด Chrome ไม่สำเร็จ');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const cdp = (method, params = {}) => new Promise((resolve) => { const i = ++id; pending.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })); });

  await cdp('Page.enable');
  await cdp('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  for (const icon of ICONS) {
    const svg = Buffer.from(variant(icon)).toString('base64');
    const html = `<!DOCTYPE html><html><body style="margin:0;background:transparent">` +
      `<img src="data:image/svg+xml;base64,${svg}" width="${icon.size}" height="${icon.size}" style="display:block"></body></html>`;
    await cdp('Emulation.setDeviceMetricsOverride', { width: icon.size, height: icon.size, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(html).toString('base64') });
    await sleep(400);
    const r = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: icon.size, height: icon.size, scale: 1 } });
    fs.writeFileSync(path.join(OUT, icon.file), Buffer.from(r.result.data, 'base64'));
    console.log(`public/${icon.file} (${icon.size}x${icon.size})`);
  }
  ws.close();
} finally {
  chrome.kill();
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
