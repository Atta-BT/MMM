// ตั้งเมนูการ์ดด้านล่างแชต LINE (Rich menu) ให้ผู้ใช้ทุกคนของบอท
// รัน (จากโฟลเดอร์ money-bot):
//   node --env-file=.env scripts/setup-richmenu.js          ตั้ง / อัปเดตเมนู
//   node --env-file=.env scripts/setup-richmenu.js --remove ถอดเมนูออก
// รูปเมนู: assets/richmenu.png (ต้นฉบับ assets/richmenu.html)
import fs from 'node:fs';
import path from 'node:path';
import { RICH_MENU, richMenuAreas } from '../src/richmenu.js';

const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const NAME = RICH_MENU.name;
const IMAGE = path.resolve('assets', 'richmenu.png');

if (!TOKEN) {
  console.error('ไม่พบ LINE_CHANNEL_ACCESS_TOKEN: รันด้วย node --env-file=.env scripts/setup-richmenu.js');
  process.exit(1);
}

async function line(method, url, body, contentType = 'application/json') {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'Content-Type': contentType } : {}) },
    body: body && contentType === 'application/json' ? JSON.stringify(body) : body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}
const API = 'https://api.line.me/v2/bot';

const AREAS = richMenuAreas(PUBLIC_URL);
const { width: W, height: H } = RICH_MENU;

async function oldMenus() {
  const { richmenus = [] } = await line('GET', `${API}/richmenu/list`);
  return richmenus.filter((m) => m.name === NAME);
}

if (process.argv.includes('--remove')) {
  await line('DELETE', `${API}/user/all/richmenu`).catch(() => {});
  for (const m of await oldMenus()) await line('DELETE', `${API}/richmenu/${m.richMenuId}`);
  console.log('✅ ถอดเมนูออกแล้ว');
  process.exit(0);
}

if (!fs.existsSync(IMAGE)) {
  console.error('ไม่พบรูปเมนู:', IMAGE);
  process.exit(1);
}

const before = await oldMenus();

const { richMenuId } = await line('POST', `${API}/richmenu`, {
  size: { width: W, height: H },
  selected: true, // เปิดเมนูไว้ตั้งแต่เข้าแชต (แตะ "เมนู" ที่แถบล่างเพื่อสลับกับคีย์บอร์ด)
  name: NAME,
  chatBarText: RICH_MENU.chatBarText,
  areas: AREAS,
});
await line('POST', `https://api-data.line.me/v2/bot/richmenu/${richMenuId}/content`, fs.readFileSync(IMAGE), 'image/png');
await line('POST', `${API}/user/all/richmenu/${richMenuId}`);

// ลบเมนูเก่าของระบบนี้ หลังตั้งเมนูใหม่แล้ว (ผู้ใช้จะไม่เห็นช่วงที่ไม่มีเมนู)
for (const m of before) await line('DELETE', `${API}/richmenu/${m.richMenuId}`);

console.log(`✅ ตั้งเมนูแล้ว (${richMenuId})`);
console.log('   ถ้ายังไม่เห็นในแชต ให้ปิดแล้วเปิดห้องแชตบอทใหม่');
