import crypto from 'node:crypto';
import * as repo from './db.js';
import { parseEntry, guessCategory, AT_ACCOUNT } from './parser.js';
import { ALL_CATEGORIES, EXPENSE_CATEGORIES, INCOME_CATEGORY, DEFAULT_CATEGORY, icon } from './categories.js';
import { now, prevMonth, addMonths, monthLabel, shortDate, thaiDate, fmt, addDays, weekday } from './time.js';
import { todayBubble, summaryBubble, billsBubble } from './flex.js';
import { readSlip, parseSlip } from './slip.js';
import { log } from './log.js';
import { parseRemindHour } from './config.js';
import { RICH_MENU_TEXTS } from './richmenu.js';
import { budgetAlerts } from './budget.js';
import { goalView, parseDeadline, cleanGoalName, findGoal, MAX_GOALS } from './goals.js';
import { runRecurringFor, nextDue, dayLabel, isEnded, MAX_RECURRING, MAX_TIMES } from './recurring.js';
import { findAccount, parseEntryAccount, parseTransfer, cleanAccountName, guessAccountType, ACCOUNT_TYPES, MAX_ACCOUNTS } from './accounts.js';

const SECRET = process.env.LINE_CHANNEL_SECRET || '';
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN || '';
const PUBLIC_URL = process.env.PUBLIC_URL || '';
const REMIND_HOUR = parseRemindHour(process.env.REMIND_HOUR); // ค่าเริ่มต้นของทุกคน (ตั้งเองรายคนได้)
const REMIND_OFF = REMIND_HOUR >= 24; // 24 ขึ้นไป = ปิดแจ้งเตือนทั้งระบบ

// ---------------- LINE API ----------------
export function verifySignature(rawBody, signature) {
  if (!SECRET || !signature) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(rawBody).digest();
  const got = Buffer.from(String(signature), 'base64');
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

async function lineApi(endpoint, body) {
  if (!TOKEN) {
    log.warn('[line] ยังไม่ได้ตั้ง LINE_CHANNEL_ACCESS_TOKEN');
    return;
  }
  try {
    const res = await fetch(`https://api.line.me/v2/bot/message/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) log.error(`[line] ${endpoint} ไม่สำเร็จ`, res.status, await res.text());
  } catch (err) {
    log.error('[line] ส่งข้อความไม่สำเร็จ:', err.message);
  }
}

// ---------------- ปุ่มกดใต้ข้อความ (Quick Reply) ----------------
// ข้อความตอบกลับเป็นได้ทั้ง string หรือ { text, quick: [action, ...], flex? }
// ถ้ามี flex จะส่งเป็นการ์ด และใช้ text เป็นข้อความที่แสดงในแจ้งเตือน/รายการแชต (altText)
// LINE จำกัดป้ายปุ่ม 20 ตัวอักษร และไม่เกิน 13 ปุ่ม; ปุ่มแสดงเฉพาะในแอปมือถือ
const cut = (s, n) => Array.from(String(s)).slice(0, n).join('');
const qText = (label, text = label) => ({ type: 'message', label: cut(label, 20), text: cut(text, 300) });
const qPost = (label, data, displayText) => ({
  type: 'postback', label: cut(label, 20), data: cut(data, 300), displayText: cut(displayText || label, 300),
});

const MENU = [qText('📅 วันนี้', 'วันนี้'), qText('📊 สรุป', 'สรุป'), qText('🧾 บิล', 'บิล'), qText('❓ วิธีใช้', 'ช่วย')];

/** เติมปุ่มเมนูหลักให้ข้อความที่ยังไม่มีปุ่ม */
const withMenu = (m) => (typeof m === 'string' ? { text: m, quick: MENU } : m);

export function toMessage(m) {
  const { text, quick, flex } = typeof m === 'string' ? { text: m } : m;
  const msg = flex
    ? { type: 'flex', altText: cut(text, 400), contents: flex }
    : { type: 'text', text: cut(text, 4900) };
  if (quick?.length) msg.quickReply = { items: quick.slice(0, 13).map((action) => ({ type: 'action', action })) };
  return msg;
}
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** ดึงไฟล์รูปที่ผู้ใช้ส่งมาจาก LINE (ไม่นับโควตา) */
async function fetchLineContent(messageId) {
  if (!TOKEN) throw new Error('ยังไม่ได้ตั้ง LINE_CHANNEL_ACCESS_TOKEN');
  const res = await fetch(`https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}/content`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`LINE content API ${res.status}`);
  if (Number(res.headers.get('content-length') || 0) > MAX_IMAGE_BYTES) throw new Error('รูปใหญ่เกินไป');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('รูปใหญ่เกินไป');
  return buf;
}

/**
 * ข้อความเดียว หรือหลายข้อความ (array ไม่เกิน 5) ในคำขอเดียว
 * push หลายข้อความในคำขอเดียวนับโควตาเท่ากับ 1 ข้อความต่อคน (ตามเอกสาร LINE: จำนวน message object ไม่มีผล)
 * ปุ่ม Quick Reply แสดงได้เฉพาะข้อความสุดท้าย จึงเก็บไว้ที่ข้อความสุดท้ายอย่างเดียว
 */
export function toMessages(m) {
  const list = (Array.isArray(m) ? m : [m]).slice(0, 5);
  return list.map((x, i) => {
    const msg = toMessage(x);
    if (i < list.length - 1) delete msg.quickReply;
    return msg;
  });
}
export const reply = (replyToken, m) => lineApi('reply', { replyToken, messages: toMessages(m) });
const replyLine = reply;
export const push = (to, m) => lineApi('push', { to, messages: toMessages(m) });

export async function handleWebhook(body) {
  for (const ev of body?.events || []) {
    // LINE อาจส่ง event เดิมซ้ำ (redelivery) ทำแค่ครั้งแรก
    if (!repo.claimEvent(ev?.webhookEventId)) {
      log.info(`[line] ข้าม event ซ้ำ ${ev.webhookEventId}${ev.deliveryContext?.isRedelivery ? ' (redelivery)' : ''}`);
      continue;
    }
    try {
      await handleEvent(ev);
    } catch (err) {
      log.error('[line] event error:', err);
    }
  }
}

// กันการเดารหัสเชื่อม: ผิดเกิน 5 ครั้งต่อชั่วโมง → ไม่รับ
const linkFails = new Map();
function linkBlocked(lineId) {
  const f = linkFails.get(lineId);
  if (!f) return false;
  if (Date.now() - f.first > 60 * 60 * 1000) { linkFails.delete(lineId); return false; }
  return f.count >= 5;
}
function linkFailed(lineId) {
  const f = linkFails.get(lineId);
  if (!f || Date.now() - f.first > 60 * 60 * 1000) linkFails.set(lineId, { count: 1, first: Date.now() });
  else f.count++;
}

/** ข้อความถึงคนที่ LINE ยังไม่ได้เชื่อมกับบัญชี: เปิดรับสมัครอยู่ → ส่งลิงก์สมัคร */
export function notRegistered() {
  const site = PUBLIC_URL.replace(/\/+$/, '');
  if (site && repo.registrationOpen()) {
    return `สวัสดีครับ 👋 LINE นี้ยังไม่ได้เชื่อมกับบัญชีในระบบ

🆕 ยังไม่มีบัญชี: สมัครได้เองที่
${site}/register
สมัครเสร็จกดปุ่ม "เชื่อม LINE" ในหน้าเว็บได้เลย

👤 มีบัญชีแล้ว: ดูรหัสเชื่อมในหน้าเว็บ เมนู "บัญชี" แล้วพิมพ์
เชื่อม ABC123`;
  }
  return `สวัสดีครับ 👋 LINE นี้ยังไม่ได้เชื่อมกับบัญชีในระบบ

ดูรหัสเชื่อม 6 ตัวในหน้าเว็บ เมนู "บัญชี" (หรือขอจากผู้ดูแล) แล้วพิมพ์:
เชื่อม ABC123`;
}

// ---------------- ข้อมูลบอท: ไอดี @ ไว้ทำปุ่มเพิ่มเพื่อน/ส่งรหัสเชื่อมในหน้าเว็บ ----------------
let botBasicId = null;
let botInfoTried = 0;

/** ไอดีบอท เช่น "@123abcd" (null = ยังไม่รู้) ถามจาก LINE ครั้งแรกแล้วจำไว้ ไม่นับโควตา */
export function lineBotId() {
  if (!botBasicId && TOKEN && Date.now() - botInfoTried > 10 * 60 * 1000) {
    botInfoTried = Date.now();
    fetch('https://api.line.me/v2/bot/info', {
      headers: { Authorization: `Bearer ${TOKEN}` },
      signal: AbortSignal.timeout(10_000),
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => { if (/^@?[\w.-]{1,40}$/.test(String(j?.basicId))) botBasicId = j.basicId; })
      .catch((err) => log.warn('[line] ดึงข้อมูลบอทไม่สำเร็จ:', err.message));
  }
  return botBasicId;
}

/**
 * ลิงก์ที่หน้าเว็บใช้เชื่อม LINE แบบกดปุ่มเดียว (null ถ้ายังไม่รู้ไอดีบอท)
 * add_url = เพิ่มเพื่อนบอท, link_url = เปิดแชตบอทพร้อมพิมพ์ "เชื่อม CODE" ไว้ให้ ผู้ใช้กดส่งเอง
 * (ผู้ใช้ส่งรหัสจาก LINE ของตัวเอง จึงปลอดภัยเท่าการพิมพ์เอง)
 */
export function lineLinks(code) {
  const id = lineBotId();
  if (!id) return null;
  const oa = encodeURIComponent(id).replace(/^%40/, '@'); // แบบในเอกสาร LINE: line.me/R/ti/p/@xxxx
  return {
    bot_id: id,
    add_url: `https://line.me/R/ti/p/${oa}`,
    link_url: code ? `https://line.me/R/oaMessage/${oa}/?${encodeURIComponent(`เชื่อม ${code}`)}` : null,
  };
}

/** ผู้ใช้ที่ยังไม่ได้เชื่อม LINE พิมพ์ "เชื่อม XXXXXX" */
function tryLink(lineId, text) {
  const m = text.trim().match(/^(?:เชื่อม|link)\s*([A-Za-z0-9]{6})$/i);
  if (!m) return notRegistered();
  if (linkBlocked(lineId)) return 'ลองผิดหลายครั้งเกินไป รอ 1 ชั่วโมงแล้วลองใหม่ครับ';
  const user = repo.getUserByLinkCode(m[1]);
  if (!user || user.line_user_id) {
    linkFailed(lineId);
    return 'รหัสเชื่อมไม่ถูกต้องครับ ดูรหัสล่าสุดในหน้าเว็บ เมนู "บัญชี" แล้วลองใหม่';
  }
  repo.linkLine(user.id, lineId);
  log.info(`[line] เชื่อม LINE กับผู้ใช้ "${user.username}" แล้ว`);
  return `✅ เชื่อมกับบัญชี "${user.name}" เรียบร้อย!\n\n${WELCOME}`;
}

// ---------------- log การใช้งาน LINE (ไว้ตามหาว่าคำสั่งไหนใช้ไม่ได้) ----------------
// ไม่เก็บยอดเงิน (ตัวเลขเป็น #) ไม่เก็บข้อความในสลิป และไม่เก็บข้อความของคนที่ยังไม่เชื่อม (อาจเป็นรหัสเชื่อม)
const mask = (s, n) => cut(String(s ?? '').split('\n')[0].replace(/\d[\d,.]*/g, '#'), n);
const replyText = (m) => {
  const last = Array.isArray(m) ? m[m.length - 1] : m;
  return typeof last === 'string' ? last : last?.text || '';
};
const NOT_UNDERSTOOD = /^(ไม่เข้าใจ|ไม่รู้จัก|ไม่เจอ|รูปแบบ:|พิมพ์ ")/;

/** บรรทัด log หนึ่งบรรทัดต่อ event: ใคร ทำอะไร ได้ผลอะไร ใช้เวลาเท่าไร */
export function lineLogLine(user, what, m, input, ms) {
  const out = replyText(m);
  const who = user ? user.username : 'ยังไม่เชื่อม';
  // ข้อความที่ระบบไม่เข้าใจ: เก็บคำที่พิมพ์ (ตัวเลขเป็น #) เพื่อเพิ่มคำสั่งที่คนใช้จริง
  const said = user && input != null && NOT_UNDERSTOOD.test(out) ? ` "${mask(input, 30)}"` : '';
  return `[line] ${who} ${what}${said} → ${mask(out, 40)} (${ms} ms)`;
}

async function handleEvent(ev) {
  const lineId = ev.source?.userId;
  if (!lineId || ev.source?.type !== 'user') return; // รับเฉพาะแชตส่วนตัว

  const user = repo.getUserByLine(lineId);
  const started = Date.now();
  const what = ev.type === 'message' ? `ข้อความ(${ev.message?.type})`
    : ev.type === 'postback' ? `ปุ่ม(${String(ev.postback?.data || '').split(':')[0].slice(0, 12)})` : ev.type;
  const input = ev.type === 'message' && ev.message?.type === 'text' ? ev.message.text : null;
  const reply = async (token, m) => {
    await replyLine(token, m);
    log.info(lineLogLine(user, what, m, input, Date.now() - started));
  };

  if (ev.type === 'follow') {
    return reply(ev.replyToken, user ? withMenu(`ยินดีต้อนรับกลับครับ ${user.name} 👋\n\n${WELCOME}`) : notRegistered());
  }

  // กดปุ่มใต้ข้อความ (ลบ / เปลี่ยนหมวด / แก้ไข)
  if (ev.type === 'postback') {
    if (!user) return reply(ev.replyToken, notRegistered());
    return reply(ev.replyToken, withMenu(handlePostback(user, String(ev.postback?.data || ''))));
  }

  if (ev.type !== 'message') return;

  if (ev.message.type === 'image') {
    if (!user) return reply(ev.replyToken, notRegistered());
    return reply(ev.replyToken, withMenu(await handleSlipImage(user, ev.message.id)));
  }

  if (ev.message.type !== 'text') {
    return reply(
      ev.replyToken,
      user ? withMenu('ตอนนี้รับข้อความกับรูปสลิปโอนเงินนะครับ ลองพิมพ์ เช่น "ข้าว 60"') : notRegistered()
    );
  }

  if (!user) {
    const text = tryLink(lineId, ev.message.text);
    return reply(ev.replyToken, repo.getUserByLine(lineId) ? withMenu(text) : text);
  }
  await reply(ev.replyToken, withMenu(handleText(user, ev.message.text)));
}

// ---------------- คำสั่งในแชต ----------------
const WELCOME = `พิมพ์แบบนี้ได้เลย:
• ข้าว 60
• +เงินเดือน 30000

หรือกดเมนูการ์ดด้านล่างแชต
พิมพ์ "ช่วย" เพื่อดูคำสั่งทั้งหมด`;

// วิธีใช้แยกหัวข้อ: "ช่วย" = หน้าแรกสั้นๆ + ปุ่มหัวข้อ, "ช่วย งบ" = หัวข้อนั้น + ปุ่มลองใช้, "ช่วย ทั้งหมด" = ทุกหัวข้อ
const HELP_TOPICS = [
  {
    key: 'จด', words: ['จด', 'บันทึก', 'วิธีจด'], label: '📝 วิธีจด',
    body: `📝 วิธีจด
• ข้าว 60 → รายจ่าย (เดาหมวดให้)
• กาแฟ 65 #อาหาร → กำหนดหมวดเอง
• +เงินเดือน 30000 → รายรับ (มี + หรือขึ้นต้นด้วย "เงินเข้า")
• เมื่อวาน ข้าว 60 → ลงวันที่เมื่อวาน
• ข้าว 60 @บัตร → จดเข้ากระเป๋า "บัตร"
  (พิมพ์ชื่อกระเป๋าเต็มๆ ไม่ต้องมี @ ก็ได้ เช่น ข้าว 60 scb)
• จดหลายรายการ: พิมพ์บรรทัดละรายการในข้อความเดียว
• ส่งรูปสลิปโอนเงิน → อ่านยอดให้ แล้วกดยืนยันก่อนบันทึก`,
    try: [['📅 วันนี้', 'วันนี้']],
  },
  {
    key: 'แก้', words: ['แก้', 'แก้ไข', 'ลบ'], label: '✏️ แก้/ลบ',
    body: `✏️ แก้ / ลบ
• กดปุ่ม ✏️ แก้ไข ใต้รายการที่จด แล้วเลือกว่าจะแก้อะไร
• แก้ → เลือกรายการที่จะแก้
• แก้ข้าว 80 → แก้จำนวนเงินของ "ข้าว"
• แก้ข้าว #อาหาร → แก้หมวดของ "ข้าว"
• ลบ → ลบรายการล่าสุด
• ลบข้าว → ลบ "ข้าว" (ถามก่อนลบ)`,
    try: [['✏️ แก้รายการ', 'แก้']],
  },
  {
    key: 'ดู', words: ['ดู', 'ดูข้อมูล', 'สรุป', 'ค้นหา'], label: '📊 ดูข้อมูล',
    body: `📊 ดูข้อมูล
• วันนี้ / เมื่อวาน → รายการของวันนั้น
• สรุป → สรุปเดือนนี้
• สรุปเดือนที่แล้ว
• สรุป 11 หรือ เดือน 11 → สรุปเดือนที่ระบุ (11/2568, พ.ย. ก็ได้)
• สัปดาห์นี้ / สัปดาห์ที่แล้ว → แยกรายวัน
• ค้นหา กาแฟ → หารายการที่มีคำนี้`,
    try: [['📅 วันนี้', 'วันนี้'], ['📆 สัปดาห์นี้', 'สัปดาห์นี้'], ['📊 สรุปเดือนนี้', 'สรุป'], ['📊 เดือนที่แล้ว', 'สรุปเดือนที่แล้ว']],
  },
  {
    key: 'กระเป๋า', words: ['กระเป๋า', 'กระเป๋าเงิน', 'โอน'], label: '👛 กระเป๋า',
    body: `👛 กระเป๋าเงิน (เงินสด ธนาคาร บัตร)
• กระเป๋า → ยอดเงินแต่ละกระเป๋า
• เพิ่มกระเป๋า กสิกร 5000 → เพิ่มกระเป๋า (ยอดตั้งต้น)
• ข้าว 60 @กสิกร → จดเข้ากระเป๋านั้น
• โอน 5000 กสิกร > เงินสด → ย้ายเงิน (ไม่นับเป็นรายจ่าย)`,
    try: [['👛 ดูกระเป๋า', 'กระเป๋า']],
  },
  {
    key: 'งบ', words: ['งบ', 'งบประมาณ'], label: '🎯 งบ',
    body: `🎯 งบประมาณ (ใช้ทุกเดือน)
• งบ → ดูงบเดือนนี้ใช้ไปเท่าไร
• ตั้งงบ อาหาร 5000 → งบรายเดือนของหมวด
• ตั้งงบ 20000 → งบรวมทุกหมวด
• ลบงบ อาหาร / ลบงบรวม
ใช้ถึง 80% หรือเกินงบ ระบบจะเตือนตอนจด`,
    try: [['🎯 ดูงบ', 'งบ']],
  },
  {
    key: 'เป้า', words: ['เป้า', 'เป้าหมาย', 'ออม', 'เก็บเงิน'], label: '🐷 เป้าออม',
    body: `🐷 เป้าหมายการออม
• เป้า → ดูความคืบหน้า
• ตั้งเป้า เที่ยวญี่ปุ่น 50000 ภายใน มิ.ย. 70
• เก็บ 2000 เที่ยวญี่ปุ่น → เก็บเงินเข้าเป้า
• ถอนเป้า 1000 เที่ยวญี่ปุ่น
• ผูกเป้า เที่ยวญี่ปุ่น @ออมทรัพย์ → เก็บเงินแล้วโอนเข้ากระเป๋านั้นให้
• ลบเป้า เที่ยวญี่ปุ่น`,
    try: [['🐷 ดูเป้า', 'เป้า']],
  },
  {
    key: 'บิล', words: ['บิล', 'ประจำ', 'รายการประจำ'], label: '🧾 บิล/ประจำ',
    body: `🧾 บิล & รายการประจำ (เงินที่ออก/เข้าซ้ำๆ)
มี 2 แบบ เลือกตามว่าอยากกดเองไหม
🔔 บิล: เตือนก่อนครบกำหนด แล้วรอกดจ่าย (ยอดเปลี่ยนได้ รายปีได้)
🤖 ประจำ: ถึงวันแล้วจดให้เอง ไม่เตือน (ยอดเท่าเดิม รายรับได้)

• บิล หรือ ประจำ → ดูทั้งสองแบบ
• เพิ่มบิล ค่าเน็ต 599 วันที่ 5 → ถามต่อว่ารายเดือน/รายปี กี่งวด
• เพิ่มบิล ประกันรถ 18000 วันที่ 1 มิ.ย. รายปี 3 ปี
• เพิ่มประจำ +เงินเดือน 30000 วันที่ 25
• เพิ่มประจำ ค่าผ่อนรถ 8500 วันที่ 1 10 งวด
• จ่าย ค่าเน็ต / จ่าย ค่าไฟ 1250 (ยอดจริง)
• ยกเลิกจ่าย ค่าเน็ต → กดจ่ายผิด (ลบรายจ่ายให้ด้วย)
• บิล ค่าไฟ → ประวัติการจ่าย
• แก้บิล ค่าเน็ต 650 / แก้บิล ค่าเน็ต วันที่ 10 / แก้บิล ค่าเน็ต 12 งวด
• ลบบิล ค่าเน็ต / ลบประจำ ค่าผ่อนรถ
หยุดชั่วคราว แก้รายการประจำ หรือตั้งบิลยอดไม่คงที่ ทำในหน้าเว็บ`,
    try: [['🧾 ดูบิล/ประจำ', 'บิล']],
  },
  {
    key: 'อื่นๆ', words: ['อื่นๆ', 'อื่น', 'ตั้งค่า', 'แจ้งเตือน'], label: '⚙️ อื่นๆ',
    body: `👤 อื่นๆ
• บัญชี → ดูชื่อบัญชีที่เชื่อมอยู่
• เปลี่ยนชื่อ สมชาย → เปลี่ยนชื่อที่แสดง
• แจ้งเตือน → ดู/ตั้งเวลาแจ้งเตือน
• เว็บ → ลิงก์หน้าเว็บ`,
    try: [['🔔 แจ้งเตือน', 'แจ้งเตือน'], ['🌐 หน้าเว็บ', 'เว็บ']],
  },
];

const HELP_BACK = qText('❓ หัวข้ออื่น', 'ช่วย');
/** ปุ่มหัวข้อวิธีใช้ทั้งหมด */
const helpButtons = () => HELP_TOPICS.map((h) => qText(h.label, `ช่วย ${h.key}`));
/** ปุ่ม "❓ วิธีใช้..." ของหัวข้อเดียว (ใส่ใต้หน้าที่เกี่ยวข้อง) */
const helpButton = (key, label) => qText(label, `ช่วย ${key}`);

const HELP_ALL = HELP_TOPICS.map((h) => h.body).join('\n\n');
const HELP_CMD = /^(?:ช่วย|วิธีใช้|help)\s+(.+)$/i;

const HELP_HOME = `❓ วิธีใช้

จดเงิน = พิมพ์ชื่อ + จำนวน
• ข้าว 60 → รายจ่าย
• +เงินเดือน 30000 → รายรับ
• ส่งรูปสลิป → อ่านยอดให้

จดแล้วกด ✏️ แก้ไข ใต้ข้อความได้เสมอ
เรื่องอื่นๆ เลือกหัวข้อด้านล่างครับ 👇`;

function helpMessage(arg = '') {
  const a = arg.trim().toLowerCase();
  if (!a) return { text: HELP_HOME, quick: [...helpButtons(), qText('📜 ทั้งหมด', 'ช่วย ทั้งหมด')] };
  if (a === 'ทั้งหมด' || a === 'all') return { text: HELP_ALL, quick: helpButtons() };
  const h = HELP_TOPICS.find((x) => x.words.includes(a));
  if (!h) return { text: `ไม่มีหัวข้อ "${cut(arg, 20)}" ครับ เลือกจากปุ่มด้านล่างได้เลย`, quick: helpButtons() };
  return { text: h.body, quick: [...h.try.map(([l, t]) => qText(l, t)), HELP_BACK, ...MENU.slice(0, 2)] };
}

const DAY_WORDS = { 'วันนี้': 0, 'เมื่อวาน': -1, 'เมื่อวานซืน': -2 };
const DAY_CMD = /^(?:รายการ)?(วันนี้|เมื่อวาน|เมื่อวานซืน)$/;

/** รายการของวัน offset = 0 วันนี้, -1 เมื่อวาน, -2 เมื่อวานซืน */
function todayMessage(uid, offset = 0) {
  const n = now(offset);
  const name = Object.keys(DAY_WORDS).find((k) => DAY_WORDS[k] === offset);
  const txs = repo.listTxByDate(uid, n.date);
  if (!txs.length) {
    return offset
      ? { text: `${name} (${shortDate(n.date)}) ไม่มีรายการครับ\nจดย้อนหลังได้ เช่น "${name} ข้าว 60"`, quick: dayNav(offset) }
      : { text: 'วันนี้ยังไม่มีรายการครับ\nพิมพ์จดได้เลย เช่น "ข้าว 60"', quick: [helpButton('จด', '📝 วิธีจด'), ...dayNav(offset)] };
  }
  const total = (type) => txs.filter((t) => t.type === type).reduce((s, t) => s + t.amount, 0);
  const exp = total('expense');
  const lines = txs.map(
    (t) => `${icon(t.category)} ${t.note || t.category}  ${t.type === 'income' ? '+' : ''}${fmt(t.amount)}`
  );
  return {
    text: `📅 ${name}${offset ? ` (${shortDate(n.date)})` : ''}\n${lines.join('\n')}\n\nรวมจ่าย ${fmt(exp)} บาท`,
    flex: todayBubble({ dateLabel: shortDate(n.date), txs, icon, totalExpense: exp, totalIncome: total('income'), title: `📅 ${name}` }),
    quick: [qText('✏️ แก้รายการ', 'แก้'), ...dayNav(offset)],
  };
}

/** ปุ่มไปดูวันอื่น/ช่วงอื่น (ไม่มีปุ่มของหน้าที่ดูอยู่) */
function dayNav(offset) {
  const all = [
    [0, qText('📅 วันนี้', 'วันนี้')],
    [-1, qText('📅 เมื่อวาน', 'เมื่อวาน')],
    ['w', qText('📆 สัปดาห์นี้', 'สัปดาห์นี้')],
    ['m', qText('📊 สรุปเดือนนี้', 'สรุป')],
  ];
  return [...all.filter(([k]) => k !== offset).map(([, q]) => q), qText('❓ วิธีใช้', 'ช่วย')];
}

/** "2026-11" → "พ.ย. 69" (parseMonthArg อ่านกลับได้) */
const shortMonth = (month) => thaiDate(`${month}-01`, { month: 'short', year: '2-digit' });

/** ปุ่มใต้สรุปเดือน: เดือนก่อนหน้า (ถ้าเดือนนี้มีรายการ) / เดือนนี้ / สัปดาห์นี้ / งบ */
function monthNav(month, empty = false) {
  const n = now();
  const prev = prevMonth(month);
  return [
    ...(empty ? [] : [qText(`◀️ ${shortMonth(prev)}`, `สรุป ${shortMonth(prev)}`)]),
    ...(month !== n.month ? [qText('📊 เดือนนี้', 'สรุป')] : []),
    qText('📆 สัปดาห์นี้', 'สัปดาห์นี้'),
    qText('🎯 งบ', 'งบ'),
    qText('📅 วันนี้', 'วันนี้'),
    qText('❓ วิธีใช้', 'ช่วย'),
  ];
}

/** สรุปแบบการ์ดสำหรับตอบในแชต (summaryText เป็นข้อความในแจ้งเตือน/รายการแชต และใช้กับ LINE รุ่นที่แสดงการ์ดไม่ได้) */
function summaryMessage(uid, month) {
  const s = repo.summary(uid, month);
  const text = summaryText(uid, month);
  if (!s.income && !s.expense) return { text, quick: monthNav(month, true) };
  return {
    text,
    flex: summaryBubble({ title: monthLabel(month), s, icon, webUrl: PUBLIC_URL, isCurrent: month === now().month }),
    quick: monthNav(month),
  };
}

export function summaryText(uid, month) {
  const s = repo.summary(uid, month);
  if (!s.income && !s.expense) return `${monthLabel(month)}: ยังไม่มีรายการครับ`;
  const top = s.byCategory
    .slice(0, 6)
    .map((c) => {
      const pct = s.expense ? Math.round((c.total / s.expense) * 100) : 0;
      return `${icon(c.category)} ${c.category} ${fmt(c.total)} (${pct}%)`;
    })
    .join('\n');
  return [
    `📊 สรุป ${monthLabel(month)}`,
    `รายรับ   ${fmt(s.income)}`,
    `รายจ่าย  ${fmt(s.expense)}`,
    `คงเหลือ  ${s.balance >= 0 ? '' : '-'}${fmt(Math.abs(s.balance))}`,
    top ? `\nแยกตามหมวด\n${top}` : '',
    PUBLIC_URL ? `\nดูละเอียด: ${PUBLIC_URL}` : '',
  ].filter(Boolean).join('\n');
}

// ---------------- บิล ----------------
// ดู "บิล" / ประวัติ "บิล ค่าไฟ" / "เพิ่มบิล ..." (ผู้ใช้เลือกเองว่า รายเดือน/รายปี และจ่ายกี่งวด ไม่ครบ → ถามกลับพร้อมปุ่ม)
// "แก้บิล ค่าเน็ต 650" / "จ่าย ค่าเน็ต" (บิลยอดไม่คงที่ไม่ใส่ยอด → ถามกลับ) / "ยกเลิกจ่าย ค่าเน็ต" (ลบรายจ่ายที่สร้างตอนจ่ายด้วย) / "ลบบิล ค่าเน็ต"
const BILL_CMD = /^(?:บิล(?:\s|$)|เพิ่มบิล|แก้(?:ไข)?บิล|ยกเลิกจ่าย|ลบบิล)/;

/** "รายเดือน" / "รายปี" */
export const freqLabel = (f) => (f > 1 ? (f === 12 ? 'รายปี' : `ทุก ${f} เดือน`) : 'รายเดือน');
const unitOf = (f) => (f === 12 ? 'ปี' : 'เดือน');
const billAmount = (b) => `${b.variable ? '~' : ''}${fmt(b.amount)}`;
const billDue = (b) => shortDate(b.due_date);
const billTimes = (b) => (b.times ? `งวด ${Math.min(b.paid_count, b.times)}/${b.times}` : '');
const billStatuses = (uid, n = now()) => repo.listBills(uid).map((b) => repo.billStatus(b, n));

function billLine(b) {
  if (b.done) return `🏁 ${b.name} จ่ายครบ ${b.times} งวดแล้ว`;
  const extra = [b.freq_months > 1 ? freqLabel(b.freq_months) : '', billTimes(b)].filter(Boolean).join(' · ');
  const tail = extra ? ` (${extra})` : '';
  if (!b.this_month) {
    return b.paid
      ? `✅ ${b.name} ${billAmount(b)} จ่ายแล้ว (รอบ ${billDue(b)})${tail}`
      : `⚪ ${b.name} ${billAmount(b)} · ครบ ${billDue(b)}${tail}`;
  }
  if (b.paid) return `✅ ${b.name} ${billAmount(b)} (จ่ายแล้ว)${b.times ? ` ${billTimes(b)}` : ''}`;
  if (b.daysLeft < 0) return `🔴 ${b.name} ${billAmount(b)} เลยกำหนด ${-b.daysLeft} วัน${tail}`;
  if (b.daysLeft === 0) return `🟠 ${b.name} ${billAmount(b)} ครบกำหนดวันนี้${tail}`;
  if (b.daysLeft <= 3) return `🟡 ${b.name} ${billAmount(b)} อีก ${b.daysLeft} วัน${tail}`;
  return `⚪ ${b.name} ${billAmount(b)} วันที่ ${b.dueDay}${tail}`;
}

/** บิลที่ต้องจ่ายในเดือนนี้ก่อน (ตามวันครบกำหนด) แล้วตามด้วยรอบถัดไป */
const sortBills = (bills) => [...bills].sort((a, b) => (b.this_month - a.this_month) || a.due_date.localeCompare(b.due_date));
const unpaidThisMonth = (bills) => bills.filter((b) => b.this_month && !b.paid && !b.done);

const PLANS_HELP = () => helpButton('บิล', '❓ วิธีใช้บิล/ประจำ');
const PLANS_EMPTY = `ยังไม่มีบิลหรือรายการประจำครับ

เงินที่จ่าย/ได้รับซ้ำทุกเดือน มี 2 แบบ เลือกตามว่าอยากกดเองไหม
🔔 เตือนแล้วรอกดจ่าย (ยอดเปลี่ยนได้ รายปีได้)
   เพิ่มบิล ค่าเน็ต 599 วันที่ 5
🤖 จดให้เองเมื่อถึงวัน (ยอดเท่าเดิม รายรับได้)
   เพิ่มประจำ +เงินเดือน 30000 วันที่ 25`;

/**
 * "บิล" / "ประจำ" ได้รายการเดียวกัน: 🔔 บิล (เตือนแล้วรอกดจ่าย) + 🤖 รายการประจำ (จดให้เอง)
 * ข้อมูลยังแยกตาราง bills / recurring ตามเดิม
 */
function billsText(uid) {
  const all = sortBills(billStatuses(uid));
  const recur = repo.listRecurring(uid);
  if (!all.length && !recur.length) return { text: PLANS_EMPTY, quick: [PLANS_HELP(), ...MENU.slice(0, 2)] };
  const n = now();
  const bills = all.filter((b) => !b.done);
  const done = all.filter((b) => b.done);
  const now_ = bills.filter((b) => b.this_month);
  const later = bills.filter((b) => !b.this_month);
  const total = unpaidThisMonth(bills).reduce((s, b) => s + b.amount, 0);
  const accounts = recur.length ? repo.listAccounts(uid) : [];
  const recurName = (r) => r.note || r.category;
  const text = [
    '🧾 บิล & รายการประจำ',
    all.length ? (now_.length ? `🔔 บิลเดือนนี้ (กดจ่ายเอง)\n${now_.map(billLine).join('\n')}\n\nยังไม่จ่ายรวม ${fmt(total)} บาท` : '🔔 เดือนนี้ไม่มีบิลที่ต้องจ่าย') : '',
    later.length ? `📅 บิลรอบถัดไป\n${later.slice(0, 10).map(billLine).join('\n')}` : '',
    done.length ? `${done.map(billLine).join('\n')}\nไม่ใช้แล้วพิมพ์: ลบบิล ${done[0].name}` : '',
    recur.length ? `🤖 จดให้เอง (ไม่ต้องกด)\n${recur.map((r) => recurLine(r, accounts, n)).join('\n')}` : '',
    [all.length ? `ประวัติ: บิล ${all[0].name}` : '', recur.length ? `ลบ: ลบประจำ ${recurName(recur[0])} · หยุด/แก้ในหน้าเว็บ` : ''].filter(Boolean).join('\n'),
  ].filter(Boolean).join('\n\n');
  const auto = recur.map((r) => {
    const next = r.active ? nextDue(r, n) : null;
    return {
      name: recurName(r), amount: r.amount, type: r.type, active: r.active,
      status: !r.active ? (isEnded(r) ? '✅ ครบแล้ว' : '⏸️ หยุดไว้') : next ? `จดให้ ${shortDate(next)}` : '',
    };
  });
  return {
    text,
    flex: billsBubble({ bills: bills.map((b) => ({ ...b, due_label: billDue(b) })), unpaidTotal: total, auto }),
    quick: [...payButtons(bills), PLANS_HELP(), ...MENU.slice(0, 2)].slice(0, 13),
  };
}

/** ปุ่ม "จ่าย ..." บิลที่ยังไม่จ่าย ของเดือนนี้ หรือครบกำหนดใน 7 วัน (ใกล้ครบก่อน) */
function payButtons(bills) {
  return bills
    .filter((b) => !b.paid && !b.done && (b.this_month || b.daysLeft <= 7))
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .slice(0, 9)
    .map((b) => qText(`💸 จ่าย ${b.name}`, `จ่าย ${b.name}`));
}

const VIEW_BILLS = qText('🧾 ดูบิล', 'บิล');

/** ประวัติบิล 12 รอบล่าสุด */
function billHistoryText(uid, bill) {
  const b = repo.billStatus(bill);
  const rows = repo.billHistory(uid, bill.id, 12);
  const plan = b.times ? `จ่าย ${b.times} ${unitOf(b.freq_months)} · ${billTimes(b)}` : 'ไม่มีกำหนด';
  const head = `🧾 ${b.name} ${billAmount(b)} บาท\n${freqLabel(b.freq_months)} วันที่ ${b.due_day}${b.freq_months === 12 ? ` (${thaiDate(b.due_date, { month: 'long' })})` : ''} · ${plan}${b.variable ? ' · ยอดไม่คงที่' : ''}`;
  const status = b.done ? '🏁 จ่ายครบทุกงวดแล้ว' : b.paid ? `✅ จ่ายแล้ว (รอบ ${billDue(b)})` : `รอบนี้: ${billLine(b).replace(/^\S+ /, '')}`;
  const hist = rows.length
    ? `จ่ายย้อนหลัง\n${rows.map((t) => `• ${thaiDate(`${t.bill_month}-01`, { month: 'short', year: '2-digit' })}  ${fmt(t.amount)} (จ่าย ${shortDate(t.date)})`).join('\n')}` +
      (rows.length > 1 ? `\n\nเฉลี่ย ${fmt(Math.round(rows.reduce((s, t) => s + t.amount, 0) / rows.length))} บาท/ครั้ง` : '')
    : 'ยังไม่มีประวัติการจ่ายในระบบ';
  return {
    text: `${head}\n${status}\n\n${hist}`,
    quick: [
      b.paid ? qPost('↩️ ยกเลิกจ่าย', `billundo:${b.id}`, `ยกเลิกจ่าย ${b.name}`)
        : b.done ? null : qText(`💸 จ่าย ${b.name}`.slice(0, 20), `จ่าย ${b.name}`),
      VIEW_BILLS,
      ...MENU.slice(0, 2),
    ].filter(Boolean),
  };
}

// บิลยอดไม่คงที่ที่กำลังรอยอดจากผู้ใช้: userId → { billId, exp }
const pendingBill = new Map();

/** จ่ายบิล แล้วบอกว่าเหลือบิลอะไรอีก พร้อมปุ่มยกเลิก */
function payBillReply(uid, bill, amount) {
  const tx = repo.payBill(uid, bill, amount);
  const paid = repo.billStatus(repo.getBill(uid, bill.id));
  const bills = billStatuses(uid);
  const left = unpaidThisMonth(bills);
  const round = paid.this_month ? '' : `\nรอบ ${billDue(paid)} (จ่ายล่วงหน้า)`;
  const times = paid.done ? `\n🏁 ครบ ${paid.times} งวดแล้ว ไม่ต้องจ่ายอีก` : paid.times ? `\n${billTimes(paid)} (เหลืออีก ${paid.remaining} งวด)` : '';
  const rest = left.length
    ? `บิลเดือนนี้ยังไม่จ่ายอีก ${left.length} ใบ (${fmt(left.reduce((s, b) => s + b.amount, 0))} บาท)`
    : '🎉 บิลเดือนนี้จ่ายครบแล้ว';
  return {
    text: `✅ จ่าย ${bill.name} ${fmt(tx.amount)} บาท บันทึกแล้ว${round}${times}\n${rest}${alertText(uid, [tx])}`,
    quick: [qPost('↩️ ยกเลิกจ่าย', `billundo:${bill.id}`, `ยกเลิกจ่าย ${bill.name}`), ...payButtons(bills).slice(0, 3), VIEW_BILLS],
  };
}

/** บิลยอดไม่คงที่: ถามยอดจริง ปุ่มลัดเป็นยอดล่าสุด/ประมาณ */
function askBillAmount(uid, bill) {
  pendingBill.set(uid, { billId: bill.id, exp: Date.now() + EDIT_TTL });
  const rows = repo.billHistory(uid, bill.id, 3);
  const last = rows[0]?.amount;
  const guess = [...new Set([last, bill.amount].filter(Boolean))];
  return {
    text: `💸 ${bill.name} รอบนี้เท่าไรครับ?\nพิมพ์ยอดที่จ่ายจริง เช่น ${fmt(last || bill.amount)}${last ? `\n(ครั้งก่อน ${fmt(last)} บาท)` : ''}`,
    quick: [...guess.map((a) => qText(`${fmt(a)} บาท`, `จ่าย ${bill.name} ${a}`)), CANCEL],
  };
}

function unpayReply(uid, bill) {
  const r = repo.unpayBill(uid, bill);
  if (!r) return { text: `"${bill.name}" ยังไม่ได้จ่ายรอบนี้ครับ`, quick: [VIEW_BILLS, ...MENU.slice(0, 2)] };
  const what = r.tx
    ? `ลบรายจ่าย ${fmt(r.tx.amount)} บาท (${shortDate(r.tx.date)}) ออกด้วยแล้ว`
    : 'ไม่พบรายจ่ายที่ผูกกับบิลนี้ (จ่ายก่อนมีระบบนี้) ถ้ามีรายการซ้ำ ลบเองได้ครับ';
  return {
    text: `↩️ ยกเลิกจ่าย "${bill.name}" แล้ว\n${what}`,
    quick: [qText(`💸 จ่าย ${bill.name}`.slice(0, 20), `จ่าย ${bill.name}`), VIEW_BILLS, ...MENU.slice(0, 2)],
  };
}

/** "มี.ค." / "มีนาคม" / "3" → 1–12 (0 = อ่านไม่ออก) */
function monthNumber(word) {
  const w = String(word).replace(/\./g, '').trim();
  if (/^\d{1,2}$/.test(w)) return Number(w) >= 1 && Number(w) <= 12 ? Number(w) : 0;
  return MONTH_NAMES.findIndex((names) => names.includes(w)) + 1;
}

// ---------- เพิ่มบิล: ผู้ใช้เลือกเองว่า รายเดือน/รายปี และจ่ายกี่งวด ----------
// พิมพ์ครบในข้อความเดียวได้: เพิ่มบิล ผ่อนโทรศัพท์ 1200 วันที่ 5 รายเดือน 10 เดือน
// พิมพ์ไม่ครบ → ถามทีละข้อพร้อมปุ่ม (ความถี่ → เดือน (รายปี) → จำนวนงวด) ร่างเก็บในหน่วยความจำ 10 นาที
const ADD_BILL = /^เพิ่มบิล\s+(.+?)\s+([\d,]+(?:\.\d+)?)\s*(?:บาท)?\s+(?:ทุก)?(?:วันที่)?\s*(\d{1,2})(?:\s*\/\s*(\d{1,2}))?(.*)$/;
const ADD_BILL_HELP = 'รูปแบบ:\n• เพิ่มบิล ค่าเน็ต 599 วันที่ 5\n• เพิ่มบิล ผ่อนโทรศัพท์ 1200 วันที่ 5 รายเดือน 10 เดือน\n• เพิ่มบิล ประกันรถ 18000 วันที่ 1 มิ.ย. รายปี 3 ปี\n(ไม่บอกว่ารายเดือน/รายปี หรือจ่ายกี่งวด ระบบจะถามให้เลือก)';
const FREQ_WORD = /(รายเดือน|ทุกเดือน|เดือนละครั้ง|รายปี|ทุกปี|ปีละ(?:ครั้ง)?)/;
const NO_LIMIT_WORD = /(ไม่มีกำหนด|ไม่กำหนด|ตลอดไป|ตลอด)/;
const TIMES_WORD = /(\d{1,3})\s*(งวด|ครั้ง|เดือน|ปี)/;
const NEW_BILL_TTL = 10 * 60 * 1000;
const pendingNewBill = new Map(); // userId → { draft, step, exp }

const freqOf = (word) => (/ปี/.test(word) ? 12 : 1);

/** แปลงจำนวนงวดที่พิมพ์ ("10 เดือน", "3 ปี", "10 งวด") ตามความถี่ที่เลือก คืน { times } หรือ { error } */
function resolveTimes(raw, freq) {
  if (!raw) return { times: undefined };
  if (raw.none) return { times: null };
  let n = raw.n;
  if (raw.unit === 'ปี' && freq === 1) n *= 12; // รายเดือน 2 ปี = 24 งวด
  if (raw.unit === 'เดือน' && freq === 12) {
    if (n % 12) return { error: 'บิลรายปีนับจำนวนเป็นปีครับ เช่น 3 ปี' };
    n /= 12;
  }
  if (n < 1 || n > repo.MAX_BILL_TIMES) return { error: `จำนวนงวดต้องเป็น 1–${repo.MAX_BILL_TIMES} ครับ` };
  return { times: n };
}

function parseTimesWord(text) {
  if (NO_LIMIT_WORD.test(text)) return { none: true };
  const m = text.match(TIMES_WORD);
  return m ? { n: Number(m[1]), unit: m[2] } : null;
}

const NB_CANCEL = qPost('ยกเลิก', 'nbcancel', 'ยกเลิกเพิ่มบิล');
const draftHead = (d) => `🧾 "${d.name}" ${fmt(d.amount)} บาท วันที่ ${d.day}`;

/** ถามข้อที่ยังขาด หรือสร้างบิลถ้าครบแล้ว */
function continueNewBill(user, draft) {
  const uid = user.id;
  const ask = (step, text, quick) => {
    pendingNewBill.set(uid, { draft, step, exp: Date.now() + NEW_BILL_TTL });
    return { text, quick: [...quick, NB_CANCEL] };
  };
  if (!draft.freq) {
    return ask('freq', `${draftHead(draft)}\nจ่ายแบบไหนครับ?`, [
      qPost('📅 รายเดือน', 'nbfreq:1', 'รายเดือน'),
      qPost('📆 รายปี', 'nbfreq:12', 'รายปี'),
    ]);
  }
  if (draft.freq === 12 && !draft.month) {
    return ask('month', `${draftHead(draft)} · รายปี\nครบกำหนดเดือนไหนครับ?`,
      MONTH_NAMES.map((names, i) => qPost(thaiDate(`2026-${String(i + 1).padStart(2, '0')}-01`, { month: 'short' }), `nbmonth:${i + 1}`, names[1])));
  }
  if (draft.times === undefined) {
    const yearly = draft.freq === 12;
    const opts = yearly ? [1, 2, 3, 5, 10] : [3, 6, 10, 12, 24, 36];
    return ask('times', `${draftHead(draft)} · ${freqLabel(draft.freq)}\nต้องจ่ายกี่${unitOf(draft.freq)}ครับ?\nจ่ายไปเรื่อยๆ กด ♾️ ไม่มีกำหนด หรือพิมพ์จำนวน เช่น ${yearly ? '4' : '18'}`, [
      qPost('♾️ ไม่มีกำหนด', 'nbtimes:0', 'ไม่มีกำหนด'),
      ...opts.map((n) => qPost(`${n} ${unitOf(draft.freq)}`, `nbtimes:${n}`, `${n} ${unitOf(draft.freq)}`)),
    ]);
  }
  pendingNewBill.delete(uid);
  return createBillFromDraft(user, draft);
}

function createBillFromDraft(user, d) {
  const n = now();
  let start = null;
  if (d.freq === 12) {
    const y = Number(n.month.slice(0, 4));
    const mm = String(d.month).padStart(2, '0');
    start = `${y}-${mm}` < n.month ? `${y + 1}-${mm}` : `${y}-${mm}`;
  }
  const bill = repo.billStatus(repo.addBill(user.id, {
    name: d.name, amount: d.amount, due_day: d.day, freq_months: d.freq, start_month: start, times: d.times,
  }));
  const plan = bill.times ? `จ่าย ${bill.times} ${unitOf(bill.freq_months)}` : 'ไม่มีกำหนด';
  const when = bill.freq_months === 12 ? `รายปี (ครั้งถัดไป ${billDue(bill)})` : `รายเดือน ทุกวันที่ ${bill.due_day}`;
  return {
    text: `🧾 เพิ่มบิล "${bill.name}" ${fmt(bill.amount)} บาท\n${when} · ${plan}\n${billRemindNote(user)}\n\nยอดไม่เท่ากันทุกครั้ง (เช่น ค่าไฟ) ตั้ง "ยอดไม่คงที่" ได้ในหน้าเว็บ แล้วตอนจ่ายระบบจะถามยอดจริง`,
    quick: [VIEW_BILLS, ...MENU.slice(0, 2)],
  };
}

function addBillCommand(user, t) {
  const m = t.match(ADD_BILL);
  if (!m) return ADD_BILL_HELP;
  const day = Number(m[3]);
  if (day < 1 || day > 31) return 'วันที่ต้องอยู่ระหว่าง 1–31 ครับ';
  const amount = Number(m[2].replace(/,/g, ''));
  if (!(amount > 0) || amount >= 1e9) return 'จำนวนเงินไม่ถูกต้องครับ';
  let rest = m[5].trim();
  let freq = 0;
  const f = rest.match(FREQ_WORD);
  if (f) {
    freq = freqOf(f[1]);
    rest = rest.replace(f[0], ' ').trim();
  }
  const rawTimes = parseTimesWord(rest);
  if (rawTimes) rest = rest.replace(NO_LIMIT_WORD, ' ').replace(TIMES_WORD, ' ').trim();
  let month = m[4] ? monthNumber(m[4]) : 0;
  if (rest) month = monthNumber(rest.replace(/^เดือน\s*/, ''));
  if ((rest || m[4]) && !month) return `อ่าน "${rest || m[4]}" ไม่ออกครับ\n\n${ADD_BILL_HELP}`;

  const draft = { name: m[1].slice(0, 50), amount, day, freq, month, rawTimes, times: undefined };
  if (freq) {
    const r = resolveTimes(rawTimes, freq);
    if (r.error) return r.error;
    draft.times = r.times;
  }
  return continueNewBill(user, draft);
}

/** ปุ่มตอนเพิ่มบิล: nbfreq:<1|12> · nbmonth:<1-12> · nbtimes:<n, 0 = ไม่มีกำหนด> · nbcancel */
function newBillPostback(user, action, arg) {
  const p = pendingNewBill.get(user.id);
  if (action === 'nbcancel') {
    pendingNewBill.delete(user.id);
    return 'โอเค ไม่เพิ่มบิลครับ';
  }
  if (!p || p.exp < Date.now()) {
    pendingNewBill.delete(user.id);
    return 'หมดเวลาแล้วครับ พิมพ์ เพิ่มบิล ... ใหม่อีกครั้ง';
  }
  const d = p.draft;
  const v = Number(arg);
  if (action === 'nbfreq' && repo.BILL_FREQS.includes(v)) {
    d.freq = v;
    const r = resolveTimes(d.rawTimes, v);
    if (r.error) return r.error;
    d.times = r.times;
  } else if (action === 'nbmonth' && v >= 1 && v <= 12) {
    d.month = v;
  } else if (action === 'nbtimes' && Number.isInteger(v) && v >= 0 && v <= repo.MAX_BILL_TIMES) {
    d.times = v || null;
  } else {
    return 'ปุ่มนี้ใช้ไม่ได้แล้วครับ';
  }
  return continueNewBill(user, d);
}

/** พิมพ์ตอบคำถามระหว่างเพิ่มบิล คืน null = ไม่ใช่คำตอบ (เลิกเพิ่มบิล แล้วทำตามที่พิมพ์) */
function newBillText(user, t) {
  const p = pendingNewBill.get(user.id);
  if (!p) return null;
  if (p.exp < Date.now()) {
    pendingNewBill.delete(user.id);
    return null;
  }
  if (/^(ยกเลิก|cancel)$/i.test(t)) return newBillPostback(user, 'nbcancel');
  const d = p.draft;
  let m;
  if (p.step === 'freq' && (m = t.match(/^(?:จ่าย)?(รายเดือน|ทุกเดือน|รายปี|ทุกปี)$/))) {
    return newBillPostback(user, 'nbfreq', String(freqOf(m[1])));
  }
  if (p.step === 'month') {
    const mo = monthNumber(t.replace(/^เดือน\s*/, ''));
    if (mo) return newBillPostback(user, 'nbmonth', String(mo));
  }
  if (p.step === 'times') {
    const raw = /^(ไม่มีกำหนด|ไม่กำหนด|ตลอดไป|ตลอด)$/.test(t) ? { none: true }
      : (m = t.match(/^(\d{1,3})\s*(งวด|ครั้ง|เดือน|ปี)?$/)) ? { n: Number(m[1]), unit: m[2] || 'งวด' } : null;
    if (raw) {
      const r = resolveTimes(raw, d.freq);
      if (r.error) return { text: r.error, quick: [NB_CANCEL] };
      d.times = r.times;
      return continueNewBill(user, d);
    }
  }
  pendingNewBill.delete(user.id);
  return null;
}

/** แก้บิล ค่าเน็ต 650 / แก้บิล ค่าเน็ต วันที่ 10 / แก้บิล ค่าเน็ต 12 งวด / แก้บิล ค่าเน็ต ไม่มีกำหนด */
function editBillCommand(uid, rest) {
  const help = 'แก้บิลใน LINE:\n• แก้บิล ค่าเน็ต 650 → ยอดใหม่\n• แก้บิล ค่าเน็ต วันที่ 10 → วันครบกำหนดใหม่\n• แก้บิล ผ่อนโทรศัพท์ 12 งวด → จำนวนงวด\n• แก้บิล ผ่อนโทรศัพท์ ไม่มีกำหนด\nรายเดือน/รายปี หมวด และยอดไม่คงที่ แก้ได้ในหน้าเว็บครับ';
  const d = rest.match(/^(.+?)\s+(?:ทุก)?วันที่\s*(\d{1,2})$/);
  const tm = rest.match(/^(.+?)\s+(\d{1,3})\s*(?:งวด|ครั้ง)$/);
  const nl = rest.match(/^(.+?)\s+(?:ไม่มีกำหนด|ไม่กำหนด|ตลอดไป)$/);
  const a = !d && !tm && !nl && rest.match(/^(.+?)\s+([\d,]+(?:\.\d+)?)\s*(?:บาท)?$/);
  const name = (d || tm || nl || a)?.[1];
  if (!name) return help;
  const bill = repo.findBillByName(uid, name);
  if (!bill) return `ไม่เจอบิล "${name}" ครับ`;
  let changes;
  if (d) {
    const day = Number(d[2]);
    if (day < 1 || day > 31) return 'วันที่ต้องอยู่ระหว่าง 1–31 ครับ';
    changes = { due_day: day };
  } else if (tm) {
    const times = Number(tm[2]);
    if (times < 1 || times > repo.MAX_BILL_TIMES) return `จำนวนงวดต้องเป็น 1–${repo.MAX_BILL_TIMES} ครับ`;
    changes = { times };
  } else if (nl) {
    changes = { times: null };
  } else {
    const amount = Number(a[2].replace(/,/g, ''));
    if (!(amount > 0) || amount >= 1e9) return 'จำนวนเงินไม่ถูกต้องครับ';
    changes = { amount };
  }
  const old = repo.billStatus(bill);
  const b = repo.billStatus(repo.updateBill(uid, bill.id, changes));
  const diff = d ? `📅 วันที่ ${old.due_day} → ${b.due_day}`
    : tm || nl ? `🔢 ${old.times ? `${old.times} งวด` : 'ไม่มีกำหนด'} → ${b.times ? `${b.times} งวด (จ่ายแล้ว ${b.paid_count})` : 'ไม่มีกำหนด'}`
    : `💰 ${fmt(old.amount)} → ${fmt(b.amount)} บาท`;
  return { text: `✏️ แก้บิล "${b.name}" แล้ว\n${diff}`, quick: [VIEW_BILLS, ...MENU.slice(0, 2)] };
}

/** คำสั่งเกี่ยวกับบิลทั้งหมด คืน null ถ้าไม่ใช่ (เช่น "จ่ายค่าข้าว 50" ที่ไม่ใช่ชื่อบิล → จดเป็นรายจ่ายปกติ) */
function billCommand(user, t) {
  const uid = user.id;
  if (t === 'บิล') return billsText(uid);
  if (/^เพิ่มบิล/.test(t)) return addBillCommand(user, t);

  let m = t.match(/^แก้(?:ไข)?บิล\s*(.*)$/);
  if (m) return editBillCommand(uid, m[1].trim());

  m = t.match(/^ยกเลิกจ่าย(?:บิล)?\s*(.*)$/);
  if (m) {
    if (!m[1]) return 'พิมพ์ "ยกเลิกจ่าย" ตามด้วยชื่อบิล เช่น ยกเลิกจ่าย ค่าเน็ต';
    const bill = repo.findBillByName(uid, m[1]);
    return bill ? unpayReply(uid, bill) : `ไม่เจอบิล "${m[1]}" ครับ`;
  }

  m = t.match(/^ลบบิล\s*(.*)$/);
  if (m) {
    if (!m[1]) return 'พิมพ์ "ลบบิล" ตามด้วยชื่อบิล เช่น ลบบิล ค่าเน็ต';
    const bill = repo.findBillByName(uid, m[1]);
    if (!bill) return `ไม่เจอบิล "${m[1]}" ครับ`;
    repo.deleteBill(uid, bill.id);
    return { text: `🗑️ ลบบิล "${bill.name}" แล้ว\n(รายจ่ายที่จ่ายไปแล้วยังอยู่)`, quick: [VIEW_BILLS, ...MENU.slice(0, 2)] };
  }

  m = t.match(/^บิล\s+(.+)$/);
  if (m) {
    const bill = repo.findBillByName(uid, m[1]);
    if (bill) return billHistoryText(uid, bill);
    return null; // "บิล 500" ฯลฯ → จดเป็นรายการตามปกติ
  }

  m = t.match(/^จ่าย(?:บิล)?\s*(.+?)(?:\s+([\d,]+(?:\.\d+)?)\s*(?:บาท)?)?$/);
  if (m) {
    const bill = repo.findBillByName(uid, m[1]);
    if (!bill) return null;
    const st = repo.billStatus(bill);
    if (st.done) {
      return {
        text: `🏁 "${bill.name}" จ่ายครบ ${st.times} งวดแล้วครับ\nยังต้องจ่ายต่อ: แก้บิล ${bill.name} ${st.times + 1} งวด\nไม่ใช้แล้ว: ลบบิล ${bill.name}`,
        quick: [VIEW_BILLS, ...MENU.slice(0, 2)],
      };
    }
    if (st.paid && !m[2]) {
      return {
        text: `"${bill.name}" จ่ายแล้วรอบนี้ครับ (รอบ ${billDue(st)})\nกดจ่ายผิด กด ↩️ ยกเลิกจ่าย ได้เลย`,
        quick: [qPost('↩️ ยกเลิกจ่าย', `billundo:${bill.id}`, `ยกเลิกจ่าย ${bill.name}`), VIEW_BILLS],
      };
    }
    const amount = m[2] ? Number(m[2].replace(/,/g, '')) : undefined;
    if (amount !== undefined && !(amount > 0 && amount < 1e9)) return 'จำนวนเงินไม่ถูกต้องครับ';
    if (amount === undefined && st.variable) return askBillAmount(uid, bill);
    return payBillReply(uid, bill, amount);
  }
  return null;
}

// ---------------- ดูข้อมูล: เดือนที่ระบุ / สัปดาห์ / ค้นหา ----------------
// "เดือน 11" "สรุปเดือน 11" "สรุป 11" "สรุป พ.ย." (สรุป + เดือน ต้องอ่านเป็นเดือนได้ ไม่งั้น "สรุป 11" จะกลายเป็นรายจ่าย 11 บาท)
const MONTH_CMD = /^(?:สรุป\s*(?:เดือน)?|เดือน)\s*(.+)$/;
const WEEK_CMD = /^(?:สรุป\s*)?(?:สัปดาห์|อาทิตย์|อาทิตย)\s*(?:นี้|ที่แล้ว|ก่อน)?$/;
const SEARCH_CMD = /^ค้นหา\s*(.*)$/;
const isViewCommand = (t) => (MONTH_CMD.test(t) && !!parseMonthArg(t.match(MONTH_CMD)[1])) || WEEK_CMD.test(t) || SEARCH_CMD.test(t) || DAY_CMD.test(t) ||
  BUDGET_CMD.test(t) || WALLET_CMD.test(t) || ADD_WALLET_CMD.test(t) || (/[>→]/.test(t) && !!parseTransfer(t)) ||
  RECUR_LIST.test(t) || RECUR_ADD.test(t) || RECUR_DEL.test(t) ||
  GOAL_LIST.test(t) || GOAL_ADD.test(t) || GOAL_DEL.test(t) || GOAL_TAKE.test(t) || (GOAL_SAVE.test(t) && /\d/.test(t)) ||
  GOAL_LINK.test(t) || GOAL_UNLINK.test(t);

const MONTH_NAMES = [
  ['มค', 'มกราคม', 'มกรา'], ['กพ', 'กุมภาพันธ์', 'กุมภา'], ['มีค', 'มีนาคม', 'มีนา'], ['เมย', 'เมษายน', 'เมษา'],
  ['พค', 'พฤษภาคม', 'พฤษภา'], ['มิย', 'มิถุนายน', 'มิถุนา'], ['กค', 'กรกฎาคม', 'กรกฎา'], ['สค', 'สิงหาคม', 'สิงหา'],
  ['กย', 'กันยายน', 'กันยา'], ['ตค', 'ตุลาคม', 'ตุลา'], ['พย', 'พฤศจิกายน', 'พฤศจิกา'], ['ธค', 'ธันวาคม', 'ธันวา'],
];

/**
 * "11" / "11/2568" / "11/68" / "11/2025" / "พ.ย." / "พฤศจิกายน 2568" → "YYYY-MM"
 * ไม่ระบุปี = ครั้งล่าสุดที่ผ่านมา (เดือนที่ยังไม่ถึงในปีนี้ = ปีก่อน) คืน null ถ้าอ่านไม่ออกหรือเป็นอนาคต
 */
export function parseMonthArg(arg, n = now()) {
  const a = String(arg).trim();
  if (a === 'นี้') return n.month;
  if (a === 'ที่แล้ว' || a === 'ก่อน') return prevMonth(n.month);
  const m = String(arg).trim().match(/^([^\s/\-]+?)\s*(?:[\s/\-]\s*(\d{2}|\d{4}))?$/);
  if (!m) return null;
  let mo = /^\d{1,2}$/.test(m[1]) ? Number(m[1]) : 0;
  if (!mo) {
    const w = m[1].replace(/\./g, '');
    mo = MONTH_NAMES.findIndex((names) => names.includes(w)) + 1;
  }
  if (mo < 1 || mo > 12) return null;
  const thisYear = Number(n.month.slice(0, 4));
  let y;
  if (!m[2]) y = mo <= Number(n.month.slice(5)) ? thisYear : thisYear - 1;
  else if (m[2].length === 2) y = 2500 + Number(m[2]) - 543; // ปี 2 หลัก = พ.ศ. ("68" = 2568)
  else y = Number(m[2]) > 2400 ? Number(m[2]) - 543 : Number(m[2]);
  const month = `${y}-${String(mo).padStart(2, '0')}`;
  if (y < 2000 || month > n.month) return null;
  return month;
}

/** สัปดาห์ (จันทร์–อาทิตย์): offset 0 = สัปดาห์นี้ (ถึงวันนี้), -1 = สัปดาห์ที่แล้ว */
function weekMessage(uid, offset, n = now()) {
  const monday = addDays(n.date, -((weekday(n.date) + 6) % 7) + offset * 7);
  const to = offset ? addDays(monday, 6) : n.date;
  const title = offset ? 'สัปดาห์ที่แล้ว' : 'สัปดาห์นี้';
  const s = repo.rangeSummary(uid, monday, to);
  if (!s.count) return `📅 ${title} (${shortDate(monday)} – ${shortDate(to)}) ยังไม่มีรายการครับ`;

  const byDay = new Map();
  for (const t of repo.searchTx(uid, { from: monday, to, type: 'expense' })) byDay.set(t.date, (byDay.get(t.date) || 0) + t.amount);
  const days = [];
  for (let d = monday; d <= to; d = addDays(d, 1)) {
    const label = thaiDate(d, { weekday: 'short', day: 'numeric' });
    days.push(`${d === n.date ? '▸ ' : '• '}${label}  ${byDay.has(d) ? fmt(byDay.get(d)) : '-'}`);
  }
  const top = s.byCategory.slice(0, 3).map((c) => `${icon(c.category)} ${c.category} ${fmt(c.total)}`).join('\n');
  return {
    text: [
      `📅 ${title} (${shortDate(monday)} – ${shortDate(to)})`,
      s.income ? `รายรับ   ${fmt(s.income)}` : '',
      `รายจ่าย  ${fmt(s.expense)} (เฉลี่ยวันละ ${fmt(Math.round(s.expense / days.length))})`,
      `\nรายจ่ายรายวัน\n${days.join('\n')}`,
      top ? `\nใช้มากที่สุด\n${top}` : '',
    ].filter(Boolean).join('\n'),
    quick: [offset ? qText('📅 สัปดาห์นี้', 'สัปดาห์นี้') : qText('📅 สัปดาห์ที่แล้ว', 'สัปดาห์ที่แล้ว'), ...MENU],
  };
}

const SEARCH_SHOW = 10;

/** "ค้นหา กาแฟ" → 10 รายการล่าสุดที่มีคำนี้ (ในชื่อหรือหมวด) + จำนวนและยอดรวมทั้งหมด */
function searchMessage(uid, query) {
  const q = query.trim().slice(0, 50);
  if (!q) return 'พิมพ์ "ค้นหา" ตามด้วยคำที่จะหา เช่น ค้นหา กาแฟ';
  const total = repo.searchTotals(uid, { q });
  if (!total.count) return `🔍 ไม่เจอรายการที่มี "${q}" ครับ`;
  const rows = repo.searchTx(uid, { q }, { limit: SEARCH_SHOW });
  const sums = [total.expense ? `จ่ายรวม ${fmt(total.expense)} บาท` : '', total.income ? `รับรวม ${fmt(total.income)} บาท` : '']
    .filter(Boolean).join(' · ');
  const list = rows.map((t) => `• ${shortDate(t.date)} ${icon(t.category)} ${txName(t)} ${t.type === 'income' ? '+' : ''}${fmt(t.amount)}`);
  const more = total.count > SEARCH_SHOW ? `\n\n(แสดง ${SEARCH_SHOW} รายการล่าสุด ดูทั้งหมดในหน้าเว็บ หน้ารายการ)` : '';
  return {
    text: `🔍 "${q}" เจอ ${fmt(total.count)} รายการ\n${sums}\n\n${list.join('\n')}${more}`,
    // แตะเพื่อแก้รายการที่เจอ (เหมือนคำสั่ง "แก้")
    quick: [
      ...rows.slice(0, 5).map((t) => qPost(`✏️ ${txName(t)} ${fmt(t.amount)}`, `edit:${t.id}`, `แก้ ${txName(t)} ${fmt(t.amount)}`)),
      ...MENU.slice(0, 2),
    ],
  };
}

// ---------------- งบประมาณ ----------------
const BUDGET_CMD = /^(?:งบ(?:ประมาณ)?|(?:ตั้ง|ลบ)งบ.*)$/;

/** ข้อความเตือนงบต่อท้ายคำตอบ (ว่าง = ไม่ต้องเตือน) */
const alertText = (uid, txs) => {
  const a = budgetAlerts(uid, txs);
  return a.length ? `\n\n${a.join('\n')}` : '';
};

/** "อาหาร", "🍜 อาหาร", "ช้อป" → ชื่อหมวดรายจ่าย (ต้องตรงหรือขึ้นต้นตรงกันหมวดเดียว) */
function findExpenseCategory(word) {
  const w = word.replace(/^[^\u0E01-\u0E7FA-Za-z]+/, '').trim();
  if (!w) return null;
  if (EXPENSE_CATEGORIES.includes(w)) return w;
  const hits = EXPENSE_CATEGORIES.filter((c) => c.startsWith(w));
  return hits.length === 1 ? hits[0] : null;
}

const bar = (pct) => {
  const n = Math.max(0, Math.min(10, Math.round(pct / 10)));
  return '▓'.repeat(n) + '░'.repeat(10 - n);
};
const budgetLine = (name, b) => {
  const mark = b.spent > b.amount ? '🔴' : b.pct >= 80 ? '⚠️' : '✅';
  const left = b.left >= 0 ? `เหลือ ${fmt(b.left)}` : `เกิน ${fmt(-b.left)}`;
  return `${mark} ${name}\n${bar(b.pct)} ${b.pct}%\n${fmt(b.spent)} / ${fmt(b.amount)} บาท · ${left}`;
};

function budgetText(uid) {
  const n = now();
  const s = repo.budgetStatus(uid, n.month);
  if (!s.total && !s.items.length) {
    return {
      text: 'ยังไม่ได้ตั้งงบครับ\nตั้งงบรายเดือนได้เลย เช่น\n• ตั้งงบ อาหาร 5000\n• ตั้งงบ 20000 (งบรวมทุกหมวด)\nหรือตั้งในหน้าเว็บ หน้างบประมาณ',
      quick: [helpButton('งบ', '❓ วิธีใช้งบ'), ...MENU.slice(0, 2)],
    };
  }
  const parts = [`🎯 งบ${monthLabel(n.month)}`];
  if (s.total) parts.push(budgetLine('รายจ่ายรวม', s.total));
  for (const b of s.items) parts.push(budgetLine(`${icon(b.category)} ${b.category}`, b));
  return { text: parts.join('\n\n'), quick: [qText('📊 สรุปเดือนนี้', 'สรุป'), helpButton('งบ', '❓ วิธีใช้งบ'), MENU[0]] };
}

/** งบ / ตั้งงบ อาหาร 5000 / ตั้งงบ 20000 / ตั้งงบรวม 20000 / ลบงบ อาหาร / ลบงบรวม */
function budgetCommand(uid, t) {
  if (/^งบ(?:ประมาณ)?$/.test(t)) return budgetText(uid);
  const del = t.match(/^ลบงบ\s*(.*)$/);
  if (del) {
    const arg = del[1].trim();
    if (!arg) return 'พิมพ์ "ลบงบ" ตามด้วยชื่อหมวด เช่น ลบงบ อาหาร หรือ ลบงบรวม';
    const category = /^รวม/.test(arg) ? repo.TOTAL_BUDGET : findExpenseCategory(arg);
    if (category === null) return `ไม่รู้จักหมวด "${arg}" ครับ`;
    if (!repo.listBudgets(uid).some((b) => b.category === category)) return 'ยังไม่ได้ตั้งงบนี้ครับ';
    repo.setBudget(uid, category, 0);
    return `🗑️ ลบงบ${category || 'รวม'}แล้วครับ`;
  }
  const set = t.match(/^ตั้งงบ\s*(.*?)\s*([\d,]+(?:\.\d+)?)\s*(?:บาท)?$/);
  if (!set) return 'รูปแบบ: ตั้งงบ อาหาร 5000 หรือ ตั้งงบ 20000 (งบรวม)';
  const amount = Number(set[2].replace(/,/g, ''));
  if (!(amount > 0) || amount >= 1e9) return 'จำนวนเงินไม่ถูกต้องครับ';
  const arg = set[1].trim();
  const category = !arg || /^รวม/.test(arg) ? repo.TOTAL_BUDGET : findExpenseCategory(arg);
  if (category === null) return `ไม่รู้จักหมวด "${arg}" ครับ ตั้งงบได้เฉพาะหมวดรายจ่าย: ${EXPENSE_CATEGORIES.join(', ')}`;
  repo.setBudget(uid, category, amount);
  const b = repo.budgetStatus(uid, now().month);
  const st = category === repo.TOTAL_BUDGET ? b.total : b.items.find((i) => i.category === category);
  const name = category ? `${icon(category)} ${category}` : 'รายจ่ายรวม';
  return {
    text: `🎯 ตั้งงบ${category || 'รวม'} ${fmt(amount)} บาท/เดือนแล้วครับ\n\n${budgetLine(name, st)}`,
    quick: [qText('🎯 ดูงบทั้งหมด', 'งบ'), ...MENU],
  };
}

// ---------------- กระเป๋าเงิน ----------------
const WALLET_CMD = /^(?:กระเป๋า(?:เงิน)?|ยอด(?:เงิน|กระเป๋า|คงเหลือ)?|(?:เงิน)?คงเหลือ|เงินเหลือ)$/;
const ADD_WALLET_CMD = /^เพิ่มกระเป๋า(?:เงิน)?(?:\s*(.*?))?(?:\s+(-?[\d,]+(?:\.\d+)?)\s*(?:บาท)?)?$/;

const activeAccounts = (uid) => repo.listAccounts(uid).filter((a) => !a.archived);
const accName = (a) => `${a.icon} ${a.name}`;
const money = (v) => `${v < 0 ? '-' : ''}${fmt(Math.abs(v))}`;

/** "\n👛 บัตร KTC" ต่อท้ายคำตอบ เฉพาะคนที่มีกระเป๋ามากกว่า 1 ใบ (ใบเดียวไม่ต้องบอก) */
function accountNote(uid, tx) {
  const list = repo.listAccounts(uid);
  if (list.filter((a) => !a.archived).length < 2) return '';
  const a = list.find((x) => x.id === tx.account_id);
  return a ? `\n👛 ${a.name}` : '';
}

/** ไม่รู้จักกระเป๋าที่พิมพ์ → บอกว่ามีอะไรบ้าง */
function unknownAccount(uid, word) {
  const names = activeAccounts(uid).map((a) => a.name);
  return `ไม่รู้จักกระเป๋า "${word}" ครับ\nกระเป๋าที่มี: ${names.join(', ')}\nเพิ่มใหม่ได้ เช่น เพิ่มกระเป๋า ${word.slice(0, 20)}`;
}

function walletText(uid) {
  const list = repo.listAccounts(uid);
  const active = list.filter((a) => !a.archived);
  const lines = active.map((a) => `${accName(a)}${a.is_default ? ' (หลัก)' : ''}  ${money(a.balance)}`);
  const tips = active.length < 2
    ? 'เพิ่มกระเป๋า เช่น\n• เพิ่มกระเป๋า กสิกร 5000\n• เพิ่มกระเป๋า บัตรเครดิต'
    : `จดเข้ากระเป๋า: ข้าว 60 @${active[1].name.split(' ')[0]}\nย้ายเงิน: โอน 1000 ${active[1].name.split(' ')[0]} > ${active[0].name.split(' ')[0]}`;
  return {
    text: `👛 กระเป๋าเงิน\n${lines.join('\n')}\n\nรวม ${money(repo.accountsTotal(list))} บาท\n\n${tips}`,
    quick: [helpButton('กระเป๋า', '❓ วิธีใช้กระเป๋า'), ...MENU.slice(0, 2)],
  };
}

/** เพิ่มกระเป๋า <ชื่อ> [ยอดตั้งต้น] ชนิดเดาจากชื่อ (แก้ได้ในหน้าเว็บ) */
function addWalletCommand(uid, m) {
  if (!m[1]) return 'พิมพ์ชื่อกระเป๋าด้วยครับ เช่น เพิ่มกระเป๋า กสิกร 5000 (ตัวเลข = ยอดเงินตอนนี้)';
  const c = cleanAccountName(m[1]);
  if (c.error) return `${c.error}ครับ`;
  if (repo.accountNameTaken(uid, c.name)) return `มีกระเป๋าชื่อ "${c.name}" อยู่แล้วครับ`;
  if (repo.countAccounts(uid) >= MAX_ACCOUNTS) return `มีกระเป๋าได้ไม่เกิน ${MAX_ACCOUNTS} ใบครับ`;
  const opening = m[2] ? Number(m[2].replace(/,/g, '')) : 0;
  if (!Number.isFinite(opening) || Math.abs(opening) >= 1e9) return 'ยอดเงินไม่ถูกต้องครับ';
  const type = guessAccountType(c.name);
  const a = repo.addAccount(uid, { name: c.name, type, opening_balance: opening });
  const word = a.name.split(' ')[0];
  return {
    text: [
      `👛 เพิ่มกระเป๋า "${a.name}" แล้วครับ`,
      `ชนิด: ${ACCOUNT_TYPES[type].icon} ${ACCOUNT_TYPES[type].label}`,
      `ยอดตอนนี้: ${money(opening)} บาท`,
      '',
      `จดเข้ากระเป๋านี้: ข้าว 60 @${word}`,
      'แก้ชนิด ยอดตั้งต้น หรือเลือกเป็นกระเป๋าหลักได้ในหน้าเว็บ',
    ].join('\n'),
    quick: [qText('👛 ดูกระเป๋า', 'กระเป๋า'), ...MENU],
  };
}

/**
 * โอน 5000 กสิกร > เงินสด → บันทึกการโอน (ไม่ใช่รายรับ/รายจ่าย)
 * คืน null ถ้าไม่ใช่คำสั่งโอน: ใช้ "ไป" แล้วหากระเป๋าไม่เจอ = จดเป็นรายการตามปกติ (เช่น "โอน 500 แม่ ไป ร้าน")
 */
function transferCommand(uid, t) {
  const tr = parseTransfer(t);
  if (!tr) return null;
  const explicit = /[>→]/.test(t);
  const list = repo.listAccounts(uid);
  const from = findAccount(list, tr.from);
  const to = findAccount(list, tr.to);
  if (!from || !to) {
    if (!explicit) return null;
    if (list.filter((a) => !a.archived).length < 2) {
      return 'ตอนนี้มีกระเป๋าใบเดียวครับ เพิ่มก่อน เช่น\nเพิ่มกระเป๋า กสิกร 5000\nแล้วค่อยโอน: โอน 1000 กสิกร > เงินสด';
    }
    return unknownAccount(uid, !from ? tr.from : tr.to);
  }
  if (from.id === to.id) return 'กระเป๋าต้นทางกับปลายทางเป็นใบเดียวกันครับ';
  const x = repo.addTransfer(uid, { from: from.id, to: to.id, amount: tr.amount, date: now().date });
  const after = repo.listAccounts(uid);
  const bal = (a) => after.find((b) => b.id === a.id).balance;
  return {
    text: [
      `🔁 โอน ${fmt(x.amount)} บาท`,
      `${accName(from)} → ${accName(to)}`,
      '(ไม่นับเป็นรายรับ-รายจ่าย)',
      '',
      `${accName(from)} เหลือ ${money(bal(from))}`,
      `${accName(to)} เหลือ ${money(bal(to))}`,
    ].join('\n'),
    quick: [qPost('↩️ ยกเลิกการโอน', `xdel:${x.id}`, 'ยกเลิกการโอนนี้'), qText('👛 ดูกระเป๋า', 'กระเป๋า'), ...MENU.slice(0, 2)],
  };
}

// ---------------- รายการประจำอัตโนมัติ ----------------
const RECUR_LIST = /^(?:รายการ)?ประจำ$/;
const RECUR_ADD = /^เพิ่ม(?:รายการ)?ประจำ\s*(.*)$/;
const RECUR_DEL = /^ลบ(?:รายการ)?ประจำ\s*(.*)$/;
const RECUR_USAGE = `รูปแบบ: เพิ่มประจำ +เงินเดือน 30000 วันที่ 25
หรือ เพิ่มประจำ ค่าผ่อนรถ 8500 วันที่ 1 10 งวด
(วันที่ 31 หรือ "สิ้นเดือน" = วันสุดท้ายของเดือน · ใส่ @กระเป๋า ได้)`;

/** บรรทัดของรายการประจำ: ชื่อ ยอด / ทุกวันที่ · ครั้งถัดไป · งวด · กระเป๋า */
function recurLine(r, accounts, n = now()) {
  const next = nextDue(r, n);
  const status = !r.active ? (isEnded(r) ? '✅ ครบแล้ว' : '⏸️ หยุดไว้') : next ? `ถัดไป ${shortDate(next)}` : '';
  const times = r.times ? ` · งวด ${Math.min(r.runs, r.times)}/${r.times}` : '';
  const multi = accounts.filter((a) => !a.archived).length > 1;
  const acc = multi && r.account_id ? accounts.find((a) => a.id === r.account_id) : null;
  return `${icon(r.category)} ${r.note || r.category} ${r.type === 'income' ? '+' : ''}${fmt(r.amount)}\n   ${dayLabel(r.day)} · ${status}${times}${acc ? ` · ${acc.name}` : ''}`;
}

/** เพิ่มประจำ <ข้อความแบบจดรายการ> วันที่ <1-31> [<n> งวด] */
function addRecurringCommand(uid, rest) {
  let s = ` ${rest} `;
  let day = null;
  const dm = s.match(/\s(?:ทุก\s*)?วันที่\s*(\d{1,2})(?=\s)/);
  if (dm) {
    day = Number(dm[1]);
    s = s.replace(dm[0], ' ');
  } else {
    const end = s.match(/\s(?:ทุก\s*)?สิ้นเดือน(?=\s)/);
    if (end) { day = 31; s = s.replace(end[0], ' '); }
  }
  if (day === null) return RECUR_USAGE;
  if (day < 1 || day > 31) return 'วันที่ต้องเป็น 1–31 ครับ (31 = สิ้นเดือน)';
  let times = null;
  const tm = s.match(/\s(\d{1,3})\s*งวด(?=\s)/);
  if (tm) {
    times = Number(tm[1]);
    s = s.replace(tm[0], ' ');
    if (times < 1 || times > MAX_TIMES) return `จำนวนงวดต้องเป็น 1–${MAX_TIMES} ครับ`;
  }
  const e = parseEntry(s.trim());
  if (!e) return RECUR_USAGE;
  const accounts = repo.listAccounts(uid);
  const acc = e.account ? findAccount(accounts, e.account) : null;
  if (e.account && !acc) return unknownAccount(uid, e.account);
  if (repo.listRecurring(uid).length >= MAX_RECURRING) return `มีรายการประจำได้ไม่เกิน ${MAX_RECURRING} รายการครับ`;

  const rec = repo.addRecurring(uid, {
    type: e.type, amount: e.amount, category: e.category, note: e.note, account_id: acc?.id ?? null,
    day, times, start_date: now().date,
  });
  runRecurringFor(uid); // วันนี้ถึงกำหนดพอดี → จดให้เลย
  const cur = repo.listRecurring(uid).find((r) => r.id === rec.id);
  const next = nextDue(cur);
  return {
    text: [
      '🤖 เพิ่มรายการประจำแล้วครับ',
      `${icon(rec.category)} ${rec.note || rec.category} ${rec.type === 'income' ? '+' : ''}${fmt(rec.amount)} · ${rec.category}`,
      `📅 ${dayLabel(day)}${times ? ` · ${times} งวด` : ''}`,
      cur.last_date === now().date ? '✅ วันนี้ถึงกำหนดแล้ว จดให้แล้ว' : null,
      next ? `ครั้งถัดไป ${shortDate(next)}` : null,
      acc && accounts.filter((a) => !a.archived).length > 1 ? `👛 ${acc.name}` : null,
      '',
      'ระบบจะจดให้เองเมื่อถึงวัน ไม่ต้องกดจ่ายครับ',
    ].filter((x) => x !== null).join('\n'),
    quick: [qText('🤖 ดูรายการประจำ', 'ประจำ'), ...MENU],
  };
}

/** ลบประจำ <ชื่อ> → ถามยืนยันก่อน */
function deleteRecurringCommand(uid, name) {
  const list = repo.listRecurring(uid);
  if (!list.length) return 'ยังไม่มีรายการประจำครับ';
  const q = name.trim().toLowerCase();
  const nameOf = (r) => (r.note || r.category).toLowerCase();
  const r = q && (list.find((x) => nameOf(x) === q) || list.find((x) => nameOf(x).includes(q)));
  const accounts = repo.listAccounts(uid);
  if (!r) {
    return {
      text: `${q ? `ไม่เจอรายการประจำชื่อ "${name.trim()}" ครับ\n` : ''}จะลบรายการไหนครับ?`,
      quick: [...list.slice(0, 12).map((x) => qPost(`🗑️ ${x.note || x.category}`, `rdelask:${x.id}`, `ลบประจำ ${x.note || x.category}`)), CANCEL],
    };
  }
  return confirmDeleteRecurring(r, accounts);
}

const confirmDeleteRecurring = (r, accounts) => ({
  text: `ลบรายการประจำนี้ใช่ไหมครับ?\n${recurLine(r, accounts)}\n\n(รายการที่จดให้ไปแล้วยังอยู่ครบ)`,
  quick: [qPost('🗑️ ลบเลย', `rdel:${r.id}`, 'ลบรายการประจำ'), CANCEL],
});

// ---------------- เป้าหมายการออม ----------------
// เงินเข้าเป้าเป็นการกันเงินไว้ ไม่นับเป็นรายจ่าย และไม่ย้ายเงินระหว่างกระเป๋า
const GOAL_LIST = /^(?:เป้า(?:หมาย)?(?:การ)?(?:ออม)?|ออม(?:เงิน)?)$/;
const GOAL_ADD = /^ตั้งเป้า(?:หมาย)?\s*(.*)$/;
const GOAL_SAVE = /^(?:ออม|เก็บ(?:เงิน)?|หยอด(?:กระปุก)?)\s*(.*)$/;
const GOAL_TAKE = /^ถอน(?:เงิน)?(?:จาก)?เป้า(?:หมาย)?\s*(.*)$/;
const GOAL_DEL = /^ลบเป้า(?:หมาย)?\s*(.*)$/;
const GOAL_LINK = /^ผูกเป้า(?:หมาย)?\s*(.*)$/;
const GOAL_UNLINK = /^(?:ยกเลิก|เลิก)ผูกเป้า(?:หมาย)?\s*(.*)$/;
const GOAL_USAGE = 'รูปแบบ: ตั้งเป้า เที่ยวญี่ปุ่น 50000 ภายใน มิ.ย. 70\nหรือ ตั้งเป้า เงินสำรอง 100000 (ไม่กำหนดวัน)\nวันที่ต้องการพิมพ์ได้หลายแบบ เช่น 30/6/2570, ภายใน 6 เดือน, 1 ปี, สิ้นปี\nใส่ @กระเป๋า ท้ายคำสั่ง เพื่อเก็บเงินไว้ในกระเป๋านั้น';
const NUM_WORD = /^[\d,]+(?:\.\d+)?$/;
/** เป้าทั้งหมด + account = กระเป๋าของเป้า (ยังใช้อยู่) หรือ null ถ้าไม่ผูก */
const goals = (uid) => {
  const today = now().date;
  const accounts = repo.listAccounts(uid);
  return repo.listGoals(uid).map((g) => ({ ...goalView(g, today), account: accounts.find((a) => a.id === g.account_id && !a.archived) ?? null }));
};

/** แยก @กระเป๋า ออกจากข้อความ → { rest, word } (word = null ถ้าไม่ได้พิมพ์ @) */
function splitAccountWord(text) {
  const at = String(text ?? '').match(AT_ACCOUNT);
  if (!at) return { rest: String(text ?? '').trim(), word: null };
  return { rest: text.replace(at[0], ' ').trim().replace(/\s+/g, ' '), word: at[1] };
}
const goalViewOf = (uid, id) => goals(uid).find((g) => g.id === id);

function goalLines(v) {
  const lines = [
    `${v.done ? '🎉' : '🐷'} ${v.name}`,
    `${bar(v.percent)} ${v.percent}%`,
    `${fmt(v.saved)} / ${fmt(v.target)} บาท${v.done ? '' : ` · เหลือ ${fmt(v.remaining)}`}`,
  ];
  if (v.account) lines.push(`🏦 เก็บไว้ใน ${accName(v.account)}`);
  if (v.done) lines.push('ครบเป้าแล้ว เก่งมากครับ 👏');
  else if (v.overdue) lines.push(`⏰ เลยวันที่ต้องการ (${shortDate(v.deadline)}) แล้ว ยังขาด ${fmt(v.remaining)} บาท`);
  else if (v.deadline) {
    const left = v.days_left === 0 ? 'วันนี้' : v.days_left <= 31 ? `อีก ${v.days_left} วัน` : `อีก ${v.months_left} เดือน`;
    lines.push(`📅 ภายใน ${shortDate(v.deadline)} · ${left}`);
    lines.push(`💡 ต้องเก็บ${v.months_left === 1 ? 'อีก' : 'เดือนละ'} ${fmt(v.per_month)} บาท${v.this_month > 0 ? ` (เดือนนี้เก็บแล้ว ${fmt(v.this_month)})` : ''}`);
    if (v.behind) lines.push(`⚠️ ช้ากว่าแผน ${fmt(v.behind)} บาท`);
  } else if (v.this_month > 0) lines.push(`เดือนนี้เก็บแล้ว ${fmt(v.this_month)} บาท`);
  return lines.join('\n');
}

function goalsText(uid) {
  const list = goals(uid).filter((g) => !g.archived);
  if (!list.length) {
    return {
      text: `ยังไม่มีเป้าหมายการออมครับ\nตั้งเป้าแล้วจดเงินที่เก็บได้ ระบบจะบอกว่าต้องเก็บเดือนละเท่าไร เช่น\n• ตั้งเป้า เที่ยวญี่ปุ่น 50000 ภายใน มิ.ย. 70\n• ตั้งเป้า เงินสำรอง 100000`,
      quick: [helpButton('เป้า', '❓ วิธีใช้เป้าออม'), ...MENU.slice(0, 2)],
    };
  }
  const total = list.reduce((sum, g) => sum + g.saved, 0);
  return {
    text: [`🐷 เป้าหมายการออม${list.length > 1 ? ` · เก็บรวม ${fmt(total)} บาท` : ''}`, ...list.map(goalLines), `เก็บเงิน: เก็บ 2000 ${list.find((g) => !g.done)?.name ?? list[0].name}`].join('\n\n'),
    quick: MENU,
  };
}

/** ตั้งเป้า <ชื่อ> <ยอด> [ภายใน <วันที่ / 6 เดือน / มิ.ย. 70>] */
function addGoalCommand(uid, text) {
  const { rest, word } = splitAccountWord(text);
  const account = word ? findAccount(repo.listAccounts(uid), word) : null;
  if (word && !account) return unknownAccount(uid, word);
  const words = rest.trim().split(/\s+/).filter(Boolean);
  let pick = null;
  let lastError = null;
  for (let i = 1; i < words.length && !pick; i++) {
    if (!NUM_WORD.test(words[i])) continue;
    const after = words.slice(i + 1);
    if (after[0] === 'บาท') after.shift();
    const d = parseDeadline(after.join(' '), now().date);
    if (d?.error) { lastError = d.error; continue; }
    pick = { name: words.slice(0, i).join(' '), target: Number(words[i].replace(/,/g, '')), deadline: d?.date ?? null };
  }
  if (!pick) return lastError ? `${lastError} ครับ` : GOAL_USAGE;
  const nm = cleanGoalName(pick.name);
  if (nm.error) return nm.error;
  if (!(pick.target > 0) || pick.target >= 1e9) return 'ยอดเป้าหมายไม่ถูกต้องครับ';
  if (repo.goalNameTaken(uid, nm.name)) return `มีเป้าชื่อ "${nm.name}" อยู่แล้วครับ`;
  if (repo.listGoals(uid).length >= MAX_GOALS) return `มีเป้าหมายได้ไม่เกิน ${MAX_GOALS} เป้าครับ`;
  const g = repo.addGoal(uid, { name: nm.name, target: pick.target, deadline: pick.deadline, account_id: account?.id ?? null });
  const v = goalViewOf(uid, g.id);
  return {
    text: [
      `🐷 ตั้งเป้า "${v.name}" ${fmt(v.target)} บาทแล้วครับ`,
      v.deadline ? `📅 ภายใน ${shortDate(v.deadline)} (${v.days_left <= 31 ? `อีก ${v.days_left} วัน` : `อีก ${v.months_left} เดือน`})` : null,
      v.per_month ? `💡 ต้องเก็บ${v.months_left === 1 ? '' : 'เดือนละ'} ${fmt(v.per_month)} บาท` : null,
      v.account ? `🏦 เก็บไว้ใน ${accName(v.account)} (เก็บเงินแล้วโอนจากกระเป๋าหลักเข้าให้)` : null,
      '',
      `เก็บเงินเข้าเป้า: เก็บ 2000 ${v.name}`,
    ].filter((x) => x !== null).join('\n'),
    quick: [qText('🐷 ดูเป้าทั้งหมด', 'เป้า'), ...MENU],
  };
}

/** "2000 เที่ยวญี่ปุ่น" / "เที่ยวญี่ปุ่น 2000" / "2000" → { amount, name } */
function amountAndName(rest) {
  const words = rest.trim().replace(/\s*บาท(?=\s|$)/, '').split(/\s+/).filter(Boolean);
  const strip = (w) => w.join(' ').replace(/^(?:เข้า(?:เป้า)?|จาก(?:เป้า)?|ใน)\s*/, '').trim();
  if (words.length && NUM_WORD.test(words[0])) return { amount: Number(words[0].replace(/,/g, '')), name: strip(words.slice(1)) };
  if (words.length > 1 && NUM_WORD.test(words.at(-1))) return { amount: Number(words.at(-1).replace(/,/g, '')), name: strip(words.slice(0, -1)) };
  return null;
}

/** เก็บ / ถอน (sign = 1 / -1) */
function goalMoneyCommand(uid, text, sign) {
  const verb = sign > 0 ? 'เก็บ' : 'ถอนเป้า';
  const { rest, word } = splitAccountWord(text);
  const acc = word ? findAccount(repo.listAccounts(uid), word) : null;
  if (word && !acc) return unknownAccount(uid, word);
  const r = amountAndName(rest);
  if (!r) return `รูปแบบ: ${verb} 2000 เที่ยวญี่ปุ่น`;
  if (!(r.amount > 0) || r.amount >= 1e9) return 'จำนวนเงินไม่ถูกต้องครับ';
  const list = goals(uid).filter((g) => !g.archived);
  if (!list.length) return 'ยังไม่มีเป้าหมายการออมครับ ตั้งก่อน เช่น\nตั้งเป้า เที่ยวญี่ปุ่น 50000 ภายใน มิ.ย. 70';
  let goal = r.name ? findGoal(list, r.name) : null;
  if (!r.name) {
    const open = list.filter((g) => !g.done);
    if (list.length === 1) goal = list[0];
    else if (open.length === 1 && sign > 0) goal = open[0];
  }
  if (!goal) {
    return {
      text: `${r.name ? `ไม่เจอเป้าชื่อ "${r.name}" ครับ\n` : ''}${sign > 0 ? 'เก็บเข้า' : 'ถอนจาก'}เป้าไหนครับ? (${fmt(r.amount)} บาท)`,
      quick: [...list.slice(0, 12).map((g) => qPost(`🐷 ${g.name}`, `gsave:${g.id}:${sign * r.amount}${acc ? `:${acc.id}` : ''}`, `${verb} ${r.amount} ${g.name}`)), CANCEL],
    };
  }
  return goalMoney(uid, goal.id, sign * r.amount, 'line', acc);
}

/**
 * บันทึกเงินเข้า/ออกเป้า แล้วตอบความคืบหน้า
 * acc = กระเป๋าที่พิมพ์ @ มา (ต้นทางตอนเก็บ / ปลายทางตอนถอน) ใช้เฉพาะเป้าที่ผูกกระเป๋า ไม่ระบุ = กระเป๋าหลัก
 */
function goalMoney(uid, goalId, amount, source, acc = null) {
  const before = goalViewOf(uid, goalId);
  if (!before || before.archived) return 'เป้านี้ถูกลบหรือปิดไปแล้วครับ';
  if (amount < 0 && before.saved + amount < -0.001) return `ถอนได้ไม่เกินยอดที่เก็บไว้ (${fmt(before.saved)} บาท) ครับ`;
  const e = repo.addGoalEntry(uid, goalId, { amount, date: now().date, source, account_id: acc?.id ?? null });
  const v = goalViewOf(uid, goalId);
  const head = amount > 0 ? `🐷 เก็บเข้า "${v.name}" ${fmt(amount)} บาทแล้วครับ` : `↩️ ถอนจาก "${v.name}" ${fmt(-amount)} บาทแล้วครับ`;
  const moved = e.transfer_id ? `\n🔁 โอน ${e.from_name} → ${e.to_name} แล้ว (ไม่นับเป็นรายจ่าย)`
    : acc && !before.account ? '\n(เป้านี้ไม่ได้ผูกกระเป๋า จึงไม่ได้โอนเงิน)' : '';
  const cheer = amount > 0 && v.done && !before.done ? '\n\n🎉 ครบเป้าแล้ว! เก่งมากครับ' : '';
  return {
    text: `${head}${moved}\n\n${goalLines(v)}${cheer}`,
    quick: [qPost('↩️ ยกเลิก', `gundo:${e.id}`, 'ยกเลิกรายการนี้'), qText('🐷 ดูเป้าทั้งหมด', 'เป้า'), ...MENU],
  };
}

function deleteGoalCommand(uid, name) {
  const list = goals(uid);
  if (!list.length) return 'ยังไม่มีเป้าหมายการออมครับ';
  const q = name.trim().toLowerCase();
  const g = q && (list.find((x) => x.name.toLowerCase() === q) || findGoal(list, q));
  if (!g) {
    return {
      text: `${q ? `ไม่เจอเป้าชื่อ "${name.trim()}" ครับ\n` : ''}จะลบเป้าไหนครับ?`,
      quick: [...list.slice(0, 12).map((x) => qPost(`🗑️ ${x.name}`, `gdelask:${x.id}`, `ลบเป้า ${x.name}`)), CANCEL],
    };
  }
  return confirmDeleteGoal(g);
}

/** ผูกเป้า <ชื่อ> @กระเป๋า / เลิกผูกเป้า <ชื่อ> (เป้าเดียวไม่ต้องพิมพ์ชื่อ) */
function linkGoalCommand(uid, text, link) {
  const { rest, word } = splitAccountWord(text);
  const usage = link ? 'รูปแบบ: ผูกเป้า เที่ยวญี่ปุ่น @ออมทรัพย์' : 'รูปแบบ: เลิกผูกเป้า เที่ยวญี่ปุ่น';
  const list = goals(uid).filter((g) => !g.archived);
  if (!list.length) return 'ยังไม่มีเป้าหมายการออมครับ';
  if (link && !word) return `${usage}\n(เก็บเงินเข้าเป้าแล้ว ระบบจะโอนจากกระเป๋าหลักเข้ากระเป๋านั้นให้)`;
  const acc = word ? findAccount(repo.listAccounts(uid), word) : null;
  if (word && !acc) return unknownAccount(uid, word);
  const g = rest ? findGoal(list, rest) : list.length === 1 ? list[0] : null;
  if (!g) return `${rest ? `ไม่เจอเป้าชื่อ "${rest}" ครับ\n` : ''}${usage}\nเป้าที่มี: ${list.map((x) => x.name).join(', ')}`;
  if (!link && !g.account) return `เป้า "${g.name}" ไม่ได้ผูกกระเป๋าอยู่แล้วครับ`;
  repo.updateGoal(uid, g.id, { account_id: link ? acc.id : null });
  const note = g.saved > 0 ? `\nเงินที่เก็บไว้แล้ว ${fmt(g.saved)} บาท ไม่ได้ย้ายให้ (ย้ายเองได้ด้วยคำสั่ง โอน)` : '';
  return {
    text: link
      ? `🏦 ผูกเป้า "${g.name}" กับ ${accName(acc)} แล้วครับ\nต่อไปเก็บเงินเข้าเป้า ระบบจะโอนจากกระเป๋าหลักเข้า ${acc.name} ให้ (เก็บ 2000 @กระเป๋า เพื่อเลือกต้นทาง)${note}`
      : `เลิกผูกเป้า "${g.name}" กับ ${g.account.name} แล้วครับ\nต่อไปเก็บเงินเข้าเป้าจะไม่ย้ายเงินระหว่างกระเป๋า`,
    quick: [qText('🐷 ดูเป้าทั้งหมด', 'เป้า'), ...MENU],
  };
}

const confirmDeleteGoal = (g) => ({
  text: `ลบเป้า "${g.name}" ใช่ไหมครับ?\nเก็บไว้แล้ว ${fmt(g.saved)} บาท ประวัติการเก็บเงินของเป้านี้จะหายทั้งหมด\n(ไม่กระทบรายรับรายจ่าย${g.account ? ` และเงินใน ${g.account.name} ยังอยู่เหมือนเดิม` : ''})`,
  quick: [qPost('🗑️ ลบเลย', `gdel:${g.id}`, 'ลบเป้า'), CANCEL],
});

// ---------------- บันทึก / แก้ / ลบ รายการ ----------------
const round2 = (n) => Math.round(n * 100) / 100;

const txLabel = (tx) =>
  `${icon(tx.category)} ${tx.note || tx.category} ${tx.type === 'income' ? '+' : ''}${fmt(tx.amount)} · ${tx.category}`;

const txName = (tx) => tx.note || tx.category;

/** ปุ่มแก้ไข / ลบ ของรายการเดียว */
const txButtons = (tx) => [
  qPost('✏️ แก้ไข', `edit:${tx.id}`, 'แก้ไขรายการนี้'),
  qPost('🗑️ ลบ', `del:${tx.id}`, 'ลบรายการนี้'),
];
const CANCEL = qPost('ยกเลิก', 'cancel', 'ยกเลิก');

function spentToday(uid, date) {
  return repo
    .listTxByDate(uid, date)
    .filter((x) => x.type === 'expense')
    .reduce((s, x) => s + x.amount, 0);
}

// ข้อความที่ขึ้นต้นด้วย "แก้" / "ลบ" เป็นคำสั่งเสมอ ห้ามจดเป็นรายการใหม่
// (ยกเว้นคำอย่าง แก้ว / แก้ม ที่เป็นชื่อของ)
const EDIT_CMD = /^แก้(?:ไข)?(?![วม])\s*(.*)$/;
const DELETE_CMD = /^ลบ\s*(.*)$/;

// ขั้นตอนแก้ไขที่รอผู้ใช้พิมพ์ค่าใหม่: userId -> { txId, field: 'amount' | 'note', exp }
const pendingEdit = new Map();
const EDIT_TTL = 10 * 60 * 1000;
// คำจากปุ่มเมนู: กดระหว่างรอค่าที่จะแก้ = เลิกแก้ แล้วทำตามเมนูนั้น
const MENU_WORDS = new Set([...RICH_MENU_TEXTS, ...MENU.map((q) => q.text)]);

function parseAmount(s) {
  const m = String(s).trim().match(/^([\d,]*\.?\d+)\s*(?:บาท|฿)?$/);
  if (!m) return null;
  const a = Number(m[1].replace(/,/g, ''));
  return a > 0 && a < 1e9 ? round2(a) : null;
}

/**
 * อ่านข้อความแก้ไข คืนเฉพาะช่องที่ผู้ใช้ระบุมาจริงๆ
 *   "80" → { amount } · "#หนี้" → { category } · "ค่าหนี้" → { note }
 *   "ค่าหนี้ 5000 #หนี้" → { note, amount, category }
 *   "+โบนัส 500" → มี type: income · "เมื่อวาน ข้าว 60" → มี date · "@บัตร" → มี account (ชื่อที่พิมพ์)
 */
export function parseEdit(input) {
  let s = String(input || '').trim().replace(/\s+/g, ' ');
  const out = {};
  const day = s.match(/^(เมื่อวานซืน|เมื่อวาน)\s+(?=\S)/);
  if (day) {
    out.date = now(day[1] === 'เมื่อวานซืน' ? -2 : -1).date;
    s = s.slice(day[0].length);
  }
  const tag = s.match(/#(\S+)/);
  if (tag) {
    out.category = tag[1].slice(0, 50);
    s = s.replace(tag[0], '').trim();
  }
  const at = s.match(AT_ACCOUNT);
  if (at) {
    out.account = at[1];
    s = s.replace(at[0], ' ').trim();
  }
  if (s.startsWith('+')) {
    out.type = 'income';
    s = s.slice(1).trim();
  }
  if (!s) return Object.keys(out).length ? out : null;

  const amount = parseAmount(s);
  if (amount) return { ...out, amount };

  const e = parseEntry(s); // "ข้าวมันไก่ 50"
  if (e) return { ...out, amount: e.amount, ...(e.note && { note: e.note }) };
  if (/\d/.test(s)) return null; // มีตัวเลขแต่อ่านไม่ออก
  return { ...out, note: s.slice(0, 200) }; // ชื่ออย่างเดียว
}

/** หารายการจากชื่อ: ตรงทั้งคำก่อน แล้วค่อยชื่อที่มีคำนั้นอยู่ (ใหม่สุดก่อน) */
function findTxByName(uid, name) {
  const q = name.trim().toLowerCase();
  if (!q) return null;
  const recent = repo.recentTx(uid, 100);
  const note = (t) => (t.note || '').toLowerCase();
  return (
    recent.find((t) => note(t) === q) ||
    recent.find((t) => note(t).includes(q)) ||
    recent.find((t) => note(t) && q.includes(note(t))) ||
    null
  );
}

/** ให้เลือกรายการจากรายการล่าสุด (action = edit หรือ del) */
function pickTx(uid, action, title) {
  const recent = repo.recentTx(uid, 10);
  if (!recent.length) return 'ยังไม่มีรายการครับ';
  const verb = action === 'edit' ? 'แก้' : 'ลบ';
  const list = recent.map((t) => `• ${txName(t)} ${fmt(t.amount)} (${shortDate(t.date)})`).join('\n');
  return {
    text: `${title}\n\n${list}\n\nหรือพิมพ์ เช่น "${verb}${txName(recent[0])}"`,
    quick: [
      ...recent.map((t) => qPost(`${txName(t)} ${fmt(t.amount)}`, `${action}:${t.id}`, `${verb} ${txName(t)} ${fmt(t.amount)}`)),
      CANCEL,
    ],
  };
}

/** เมนูแก้ไข: เลือกว่าจะแก้ส่วนไหน ทีละอย่าง */
function editMenu(tx) {
  const many = activeAccounts(tx.user_id).length > 1;
  return {
    text: `✏️ แก้ไขรายการ\n${txLabel(tx)}\n📅 ${shortDate(tx.date)}${accountNote(tx.user_id, tx)}\n\nจะแก้อะไรครับ?`,
    quick: [
      qPost('💰 จำนวนเงิน', `ask:${tx.id}:amount`, 'แก้จำนวนเงิน'),
      qPost('🏷️ หมวด', `cat:${tx.id}`, 'แก้หมวด'),
      qPost('📝 ชื่อรายการ', `ask:${tx.id}:note`, 'แก้ชื่อรายการ'),
      qPost('📅 วันที่', `day:${tx.id}`, 'แก้วันที่'),
      tx.type === 'income'
        ? qPost('↔️ เป็นรายจ่าย', `settype:${tx.id}:expense`, 'เปลี่ยนเป็นรายจ่าย')
        : qPost('↔️ เป็นรายรับ', `settype:${tx.id}:income`, 'เปลี่ยนเป็นรายรับ'),
      ...(many ? [qPost('👛 กระเป๋า', `acc:${tx.id}`, 'แก้กระเป๋า')] : []),
      CANCEL,
    ],
  };
}

function askValue(uid, tx, field) {
  pendingEdit.set(uid, { txId: tx.id, field, exp: Date.now() + EDIT_TTL });
  const text =
    field === 'amount'
      ? `พิมพ์จำนวนเงินใหม่ของ "${txName(tx)}"\n(ตอนนี้ ${fmt(tx.amount)} บาท)`
      : `พิมพ์ชื่อใหม่ของรายการนี้\n(ตอนนี้ "${txName(tx)}")`;
  return { text, quick: [CANCEL] };
}

/** บันทึกการแก้ แล้วตอบเฉพาะสิ่งที่เปลี่ยน */
function applyEdit(uid, tx, changes) {
  const accounts = repo.listAccounts(uid);
  if (changes.account !== undefined) {
    const a = findAccount(accounts, changes.account);
    if (!a) return unknownAccount(uid, changes.account);
    changes = { ...changes, account_id: a.id };
    delete changes.account;
  }
  const next = { ...tx, ...changes };
  // เปลี่ยนชื่อแต่ไม่ได้ระบุหมวด → เดาหมวดใหม่ ถ้าเดาไม่ได้ให้คงหมวดเดิม
  if (changes.note && !changes.category && !changes.type && tx.type === 'expense') {
    const guess = guessCategory(changes.note);
    if (guess !== DEFAULT_CATEGORY) next.category = guess;
  }
  // ย้ายไป/ออกจากหมวดรายรับ ให้ชนิดรายการเปลี่ยนตาม
  if (changes.category && !changes.type) {
    if (changes.category === INCOME_CATEGORY) next.type = 'income';
    else if (tx.type === 'income' && EXPENSE_CATEGORIES.includes(changes.category)) next.type = 'expense';
  }
  if (changes.type === 'income' && !changes.category && tx.type !== 'income') next.category = INCOME_CATEGORY;
  // รายรับ → รายจ่าย: ออกจากหมวดรายรับ เดาหมวดจากชื่อรายการ
  if (changes.type === 'expense' && !changes.category && next.category === INCOME_CATEGORY) next.category = guessCategory(next.note || '');

  const diff = [];
  if (next.amount !== tx.amount) diff.push(`💰 ${fmt(tx.amount)} → ${fmt(next.amount)} บาท`);
  if ((next.note || '') !== (tx.note || '')) diff.push(`📝 ${txName(tx)} → ${next.note}`);
  if (next.category !== tx.category) diff.push(`🏷️ ${tx.category} → ${next.category}`);
  if (next.type !== tx.type) diff.push(next.type === 'income' ? '↔️ รายจ่าย → รายรับ' : '↔️ รายรับ → รายจ่าย');
  if (next.date !== tx.date) diff.push(`📅 ${shortDate(tx.date)} → ${shortDate(next.date)}`);
  if (next.account_id !== tx.account_id) {
    const name = (id) => accounts.find((a) => a.id === id)?.name ?? '-';
    diff.push(`👛 ${name(tx.account_id)} → ${name(next.account_id)}`);
  }
  if (!diff.length) return { text: `ไม่มีอะไรเปลี่ยนครับ\n${txLabel(tx)}`, quick: txButtons(tx) };

  const updated = repo.updateTx(uid, tx.id, next);
  if (!updated) return 'ไม่พบรายการนี้แล้วครับ (อาจถูกลบไปแล้ว)';
  return {
    text: `✏️ แก้แล้ว: ${txName(updated)}\n${diff.join('\n')}\n\nวันนี้ใช้ไป ${fmt(spentToday(uid, now().date))} บาท`,
    quick: [qPost('✏️ แก้ต่อ', `edit:${updated.id}`, 'แก้ไขรายการนี้'), ...MENU.slice(0, 2)],
  };
}

/** "แก้", "แก้ข้าว", "แก้ข้าว 80", "แก้ข้าว #อาหาร", "แก้ 80" (รายการล่าสุด) */
function editCommand(uid, rest) {
  if (!rest) return pickTx(uid, 'edit', 'จะแก้รายการไหนครับ?');
  const changes = parseEdit(rest);
  if (!changes) return pickTx(uid, 'edit', `อ่านไม่ออกครับ ลองพิมพ์ เช่น "แก้ข้าว 80" หรือเลือกรายการที่จะแก้:`);

  let tx;
  if (changes.note) {
    tx = findTxByName(uid, changes.note);
    if (!tx) return pickTx(uid, 'edit', `ไม่เจอรายการชื่อ "${changes.note}" ครับ เลือกรายการที่จะแก้:`);
    delete changes.note; // ชื่อใช้หารายการ ไม่ได้เปลี่ยนชื่อ
  } else {
    tx = repo.lastTx(uid);
    if (!tx) return 'ยังไม่มีรายการให้แก้ครับ';
  }
  if (!Object.keys(changes).length) return editMenu(tx); // "แก้ข้าว" เฉยๆ
  return applyEdit(uid, tx, changes);
}

/** "ลบ" = ลบล่าสุดทันที · "ลบข้าว" = ถามยืนยันก่อน */
function deleteCommand(uid, rest) {
  if (!rest || rest === 'ล่าสุด') {
    const last = repo.lastTx(uid);
    if (!last) return 'ไม่มีรายการให้ลบครับ';
    repo.deleteTx(uid, last.id);
    return `🗑️ ลบแล้ว: ${txLabel(last)}\n\nวันนี้ใช้ไป ${fmt(spentToday(uid, now().date))} บาท`;
  }
  const tx = findTxByName(uid, rest);
  if (!tx) return pickTx(uid, 'del', `ไม่เจอรายการชื่อ "${rest}" ครับ เลือกรายการที่จะลบ:`);
  return {
    text: `ลบรายการนี้ใช่ไหมครับ?\n${txLabel(tx)}\n📅 ${shortDate(tx.date)}`,
    quick: [qPost('🗑️ ลบเลย', `del:${tx.id}`, 'ลบเลย'), CANCEL],
  };
}

/** จดหลายรายการจากข้อความหลายบรรทัด (บรรทัด "เมื่อวาน" / "วันนี้" ใช้กำหนดวันของบรรทัดถัดไป) */
function recordMany(uid, lines) {
  const accounts = repo.listAccounts(uid);
  const saved = [];
  const failed = [];
  let offset = 0;
  for (const line of lines.slice(0, 30)) {
    const day = line.match(/^(วันนี้|เมื่อวาน|เมื่อวานซืน)$/);
    if (day) {
      offset = { 'วันนี้': 0, 'เมื่อวาน': -1, 'เมื่อวานซืน': -2 }[day[1]];
      continue;
    }
    if (EDIT_CMD.test(line) || DELETE_CMD.test(line)) {
      failed.push(`${line} (คำสั่งแก้/ลบ ส่งทีละข้อความนะครับ)`);
      continue;
    }
    const p = parseEntryAccount(line, accounts);
    if (!p) { failed.push(line); continue; }
    if (p.unknown) { failed.push(`${line} (ไม่รู้จักกระเป๋า @${p.unknown})`); continue; }
    const { entry: e, account: acc } = p;
    const date = now(e.dateOffset || offset).date;
    saved.push(repo.addTx(uid, { ...e, date, source: 'line', account_id: acc?.id }));
  }
  if (lines.length > 30) failed.push(`(อีก ${lines.length - 30} บรรทัด: ส่งได้ครั้งละไม่เกิน 30 รายการ)`);

  if (!saved.length) {
    const why = failed.length ? `\n\nไม่ได้บันทึก:\n${failed.map((f) => `• ${f}`).join('\n')}` : '';
    return `ไม่ได้บันทึกอะไรครับ 😅 จดหลายรายการให้พิมพ์บรรทัดละรายการ เช่น\nข้าว 60\nกาแฟ 45${why}`;
  }

  const n = now();
  const exp = saved.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const inc = saved.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const rows = saved.map((t) => `${txLabel(t)}${t.date !== n.date ? ` (${shortDate(t.date)})` : ''}`);
  const text = [
    `✅ บันทึก ${saved.length} รายการ`,
    rows.join('\n'),
    '',
    exp ? `รวมจ่าย ${fmt(exp)} บาท` : '',
    inc ? `รวมรับ ${fmt(inc)} บาท` : '',
    `วันนี้ใช้ไป ${fmt(spentToday(uid, n.date))} บาท${alertText(uid, saved)}`,
    failed.length ? `\n⚠️ ไม่ได้บันทึก:\n${failed.map((f) => `• ${f}`).join('\n')}` : '',
  ].filter((x) => x !== '').join('\n');

  return {
    text,
    quick: [
      qPost(`🗑️ ลบทั้ง ${saved.length} รายการ`, `del:${saved.map((t) => t.id).join(',')}`, `ลบ ${saved.length} รายการนี้`),
      ...MENU.slice(0, 2),
    ],
  };
}

// ---------------- สลิปโอนเงิน ----------------
const SLIP_UNREADABLE = `อ่านยอดเงินจากรูปนี้ไม่ได้ครับ 😅
ถ้าเป็นสลิปโอนเงิน ลองส่งรูปสลิปเต็มใบ (ไม่ครอป ไม่ถ่ายจากจอ)
หรือพิมพ์จดเองได้เลย เช่น "โอนค่าห้อง 4500"`;

const slipSaved = (tx) => ({
  text: `สลิปนี้บันทึกไปแล้วครับ\n${txLabel(tx)}\n📅 ${shortDate(tx.date)}`,
  quick: txButtons(tx),
});

/** รับรูปจาก LINE → OCR → ตอบพร้อมปุ่มยืนยัน */
async function handleSlipImage(user, messageId) {
  let buf;
  try {
    buf = await fetchLineContent(messageId);
  } catch (err) {
    log.error('[slip] ดึงรูปจาก LINE ไม่สำเร็จ:', err.message);
    return 'โหลดรูปไม่สำเร็จครับ ลองส่งใหม่อีกครั้งนะครับ';
  }
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const saved = repo.findSlipTx(user.id, { image_hash: hash });
  if (saved) return slipSaved(saved);

  let parsed;
  const started = Date.now();
  try {
    parsed = await readSlip(buf);
  } catch (err) {
    if (err.code === 'ENOENT') {
      log.error('[slip] ไม่พบโปรแกรม tesseract (ติดตั้งด้วย windows\\install-tesseract.ps1 หรือตั้ง TESSERACT_PATH)');
      return 'ตอนนี้ระบบอ่านสลิปยังไม่พร้อมครับ 🙏\nพิมพ์จดเองไปก่อนได้เลย เช่น "โอนค่าห้อง 4500"';
    }
    log.error('[slip] OCR ไม่สำเร็จ:', err.message);
    return 'อ่านรูปไม่สำเร็จครับ ลองส่งใหม่อีกครั้งนะครับ';
  }
  const msg = slipFromParsed(user, parsed, hash);
  // ไม่ log ข้อความในสลิป (มีชื่อและเลขบัญชี)
  log.info(`[slip] ${user.username} อ่านสลิปใน ${Date.now() - started} ms ${typeof msg === 'string' ? '(อ่านยอดไม่ได้/ซ้ำ)' : ''}`);
  return msg;
}

/** จากข้อความ OCR → เก็บสลิปไว้รอยืนยัน แล้วคืนข้อความพร้อมปุ่ม */
export const slipFromText = (user, ocrText, imageHash = null) => slipFromParsed(user, parseSlip(ocrText), imageHash);

/** จากข้อมูลที่แยกแล้ว ({ amount, date, ref, receiver, sender }) → เก็บสลิปไว้รอยืนยัน */
function slipFromParsed(user, s, imageHash) {
  const uid = user.id;
  if (!s.amount) return SLIP_UNREADABLE;
  const saved = s.ref && repo.findSlipTx(uid, { trans_ref: s.ref });
  if (saved) return slipSaved(saved);

  const slip = repo.addSlip(uid, {
    image_hash: imageHash, trans_ref: s.ref, amount: s.amount,
    slip_date: s.date, receiver: s.receiver, sender: s.sender,
  });
  const today = now().date;
  const old = slip.slip_date && (Date.parse(today) - Date.parse(slip.slip_date)) / 86400000 > 30;
  const when = !slip.slip_date
    ? `อ่านวันที่ไม่ได้ (จะลงวันนี้ ${shortDate(today)})`
    : slip.slip_date === today
      ? `${shortDate(slip.slip_date)} (วันนี้)`
      : old
        // สลิปเก่าเกิน 1 เดือน: ส่วนใหญ่เป็นเพราะอ่านเดือนผิด ให้ผู้ใช้ดูก่อนกด
        ? `${shortDate(slip.slip_date)} ⚠️ เก่ากว่า 1 เดือน ตรวจวันที่ก่อนบันทึกนะครับ`
        : `${shortDate(slip.slip_date)} (จะลงวันที่นี้ตามสลิป)`;
  const info = [
    `💰 ${fmt(slip.amount)} บาท`,
    `📅 ${when}`,
    slip.receiver && `👤 ผู้รับ: ${slip.receiver}`,
    slip.sender && `👤 ผู้โอน: ${slip.sender}`,
    slip.trans_ref && `🔖 เลขอ้างอิง: ${slip.trans_ref}`,
  ].filter(Boolean);

  // ปุ่มหมวดรายจ่าย: กดหมวดไหน = บันทึกเป็นรายจ่ายหมวดนั้นเลย (หมวดที่แนะนำขึ้นก่อน มี ✅)
  const { category: suggested, remembered } = suggestSlipCategory(uid, slip.receiver);
  const cats = suggested ? [suggested, ...EXPENSE_CATEGORIES.filter((c) => c !== suggested)] : EXPENSE_CATEGORIES;
  const pick = !suggested
    ? 'เลือกหมวดเพื่อบันทึกเป็นรายจ่ายครับ'
    : remembered
      ? `ครั้งก่อนโอนให้ผู้รับนี้ลงหมวด ${icon(suggested)} ${suggested} หรือเลือกหมวดอื่นได้ครับ`
      : `น่าจะเป็นหมวด ${icon(suggested)} ${suggested} หรือเลือกหมวดอื่นได้ครับ`;
  return {
    text: `🧾 อ่านสลิปได้แบบนี้ครับ\n${info.join('\n')}\n\n${pick}\nถ้าเป็นเงินเข้า กด 💰 เป็นรายรับ\n(ตัวเลขผิด บันทึกแล้วกดแก้ไขได้)`,
    quick: [
      ...cats.map((c) =>
        qPost(`${c === suggested ? '✅' : icon(c)} ${c}`, `slip:${slip.id}:expense:${c}`, `บันทึกรายจ่าย หมวด${c}`)
      ),
      qPost('💰 เป็นรายรับ', `slip:${slip.id}:income`, 'บันทึกเป็นรายรับ'),
      qPost('ยกเลิก', `slipno:${slip.id}`, 'ไม่บันทึกสลิปนี้'),
    ].slice(0, 13),
  };
}

/**
 * หมวดที่แนะนำสำหรับสลิปที่โอนให้ผู้รับนี้: หมวดที่ผู้ใช้เคยใช้กับผู้รับเดิมก่อน แล้วค่อยเดาจากคำในชื่อ
 * คืน { category: null } ถ้าไม่มีคำแนะนำ (ให้ผู้ใช้เลือกเอง)
 */
function suggestSlipCategory(uid, receiver) {
  if (!receiver) return { category: null, remembered: false };
  const last = repo.lastSlipCategory(uid, receiver);
  if (EXPENSE_CATEGORIES.includes(last)) return { category: last, remembered: true };
  const guess = guessCategory(receiver);
  return { category: guess === DEFAULT_CATEGORY ? null : guess, remembered: false };
}

/** บอกว่าดูรายการเดือนก่อนๆ ได้ที่ไหน (ในแชตมีแค่ "สรุป" กับ "สรุปเดือนที่แล้ว") */
function monthHint(month, thisMonth) {
  if (month === thisMonth) return '';
  if (month === prevMonth(thisMonth)) return '\nดูได้ด้วยคำสั่ง "สรุปเดือนที่แล้ว"';
  return `\nดู${monthLabel(month)}ได้ในหน้าเว็บ`;
}

/** กดปุ่มใต้สลิป: slip:<id>:expense:<หมวด> · slip:<id>:income · slipno:<id> */
function slipPostback(uid, action, id, arg) {
  const [kind, chosen] = String(arg).split(':');
  const slip = repo.getSlip(uid, id);
  if (!slip) return 'ไม่พบสลิปนี้ครับ';
  if (slip.status === 'saved') {
    const tx = repo.getTx(uid, slip.tx_id);
    return tx ? slipSaved(tx) : 'สลิปนี้เคยบันทึกแล้ว แต่รายการถูกลบไปแล้วครับ ส่งรูปสลิปใหม่อีกครั้งได้';
  }
  if (action === 'slipno') {
    repo.cancelSlip(uid, id);
    return 'โอเค ไม่บันทึกสลิปนี้ครับ';
  }
  // สลิปเดียวกันอาจถูกส่งมา 2 ครั้งแล้วกดยืนยันทั้งคู่
  const dup = repo.findSlipTx(uid, slip);
  if (dup) return slipSaved(dup);

  const income = kind === 'income';
  const name = income ? slip.sender : slip.receiver;
  const note = name ? `${income ? 'รับโอนจาก' : 'โอนให้'} ${name}` : income ? 'รับโอน' : 'โอนเงิน';
  // หมวดที่ผู้ใช้กดเลือก (ตรวจว่าเป็นหมวดรายจ่ายจริง) ถ้าไม่มี (ปุ่มรุ่นเก่า) ใช้หมวดที่แนะนำ
  const category = income
    ? INCOME_CATEGORY
    : EXPENSE_CATEGORIES.includes(chosen)
      ? chosen
      : suggestSlipCategory(uid, slip.receiver).category || DEFAULT_CATEGORY;
  const today = now().date;
  const tx = repo.confirmSlip(uid, id, {
    type: income ? 'income' : 'expense',
    category,
    note,
    date: slip.slip_date || today,
  });
  if (!tx) return 'ไม่พบสลิปนี้ครับ';
  const head = income ? '💰 บันทึกรายรับจากสลิป' : '✅ บันทึกรายจ่ายจากสลิป';
  // สลิปย้อนหลังลงวันที่ตามสลิป จึงไม่รวมใน "วันนี้ใช้ไป" บอกให้ชัดกันสับสน
  const footer =
    tx.date === today
      ? `วันนี้ใช้ไป ${fmt(spentToday(uid, today))} บาท`
      : `ลงวันที่ ${shortDate(tx.date)} ตามสลิป (ไม่รวมในยอดวันนี้)${monthHint(tx.date.slice(0, 7), today.slice(0, 7))}`;
  return {
    text: `${head} ${fmt(tx.amount)} บาท\n${txLabel(tx)}\n📅 ${shortDate(tx.date)}\n\n${footer}${alertText(uid, [tx])}`,
    quick: txButtons(tx),
  };
}

/**
 * ปุ่มที่ผู้ใช้กด
 *   del:<id,id,...> · edit:<id> · ask:<id>:amount|note · cat:<id> · setcat:<id>:<หมวด> · settype:<id>:income|expense
 *   day:<id> · setday:<id>:<0|-1|-2> · acc:<id> · setacc:<id>:<กระเป๋า> · xdel:<การโอน>
 *   billundo:<บิล> (ยกเลิกจ่าย) · nbfreq/nbmonth/nbtimes/nbcancel (ตอนเพิ่มบิล) · rdelask:<รายการประจำ> · rdel:<รายการประจำ> · gsave:<เป้า>:<±ยอด> · gundo:<รายการเก็บ> · gdelask/gdel:<เป้า> · slip:<id>:expense|income · slipno:<id> · cancel
 */
export function handlePostback(user, data) {
  const uid = user.id;
  const [action, idPart = '', ...rest] = data.split(':');
  const arg = rest.join(':');

  if (action === 'cancel') {
    pendingEdit.delete(uid);
    pendingBill.delete(uid);
    pendingNewBill.delete(uid);
    return 'โอเค ไม่แก้ครับ';
  }

  if (action === 'del') {
    pendingEdit.delete(uid);
    const ids = idPart.split(',').map(Number).filter(Number.isInteger).slice(0, 30);
    const txs = ids.map((id) => repo.getTx(uid, id)).filter(Boolean);
    if (!txs.length) return 'รายการนี้ถูกลบไปแล้วครับ';
    for (const tx of txs) repo.deleteTx(uid, tx.id);
    const today = `\n\nวันนี้ใช้ไป ${fmt(spentToday(uid, now().date))} บาท`;
    if (txs.length === 1) return `🗑️ ลบแล้ว: ${txLabel(txs[0])}${today}`;
    return `🗑️ ลบแล้ว ${txs.length} รายการ (รวม ${fmt(txs.reduce((s, t) => s + t.amount, 0))} บาท)${today}`;
  }

  if (action.startsWith('nb')) return newBillPostback(user, action, idPart);

  if (action === 'billundo') {
    pendingEdit.delete(uid);
    const bill = repo.getBill(uid, Number(idPart));
    if (!bill) return 'บิลนี้ถูกลบไปแล้วครับ';
    return unpayReply(uid, bill);
  }

  if (action === 'slip' || action === 'slipno') {
    pendingEdit.delete(uid);
    return slipPostback(uid, action, Number(idPart), arg);
  }

  if (action === 'gsave') {
    const [amt, accId] = arg.split(':');
    const amount = Number(amt);
    if (!Number.isFinite(amount) || !amount || Math.abs(amount) >= 1e9) return 'ปุ่มนี้ใช้ไม่ได้แล้วครับ';
    const acc = accId ? activeAccounts(uid).find((a) => a.id === Number(accId)) : null;
    if (accId && !acc) return 'กระเป๋านี้ถูกลบหรือปิดใช้ไปแล้วครับ';
    return goalMoney(uid, Number(idPart), amount, 'line', acc);
  }
  if (action === 'gundo') {
    const e = repo.getGoalEntry(uid, Number(idPart));
    if (!e) return 'รายการนี้ถูกยกเลิกไปแล้วครับ';
    if (repo.goalSaved(uid, e.goal_id) - e.amount < -0.001) return 'ยกเลิกไม่ได้ เพราะยอดเก็บจะติดลบ (มีการถอนไปแล้ว)';
    repo.deleteGoalEntry(uid, e.id);
    const v = goalViewOf(uid, e.goal_id);
    const moved = e.transfer_id ? ` (ยกเลิกการโอน ${e.from_name} → ${e.to_name} ด้วย)` : '';
    return { text: `↩️ ยกเลิกแล้วครับ${moved}${v ? `\n\n${goalLines(v)}` : ''}`, quick: [qText('🐷 ดูเป้าทั้งหมด', 'เป้า'), ...MENU] };
  }
  if (action === 'gdelask' || action === 'gdel') {
    const g = goalViewOf(uid, Number(idPart));
    if (!g) return 'เป้านี้ถูกลบไปแล้วครับ';
    if (action === 'gdelask') return confirmDeleteGoal(g);
    repo.deleteGoal(uid, g.id);
    return { text: `🗑️ ลบเป้า "${g.name}" แล้วครับ`, quick: [qText('🐷 ดูเป้าทั้งหมด', 'เป้า'), ...MENU] };
  }

  if (action === 'rdelask' || action === 'rdel') {
    const r = repo.listRecurring(uid).find((x) => x.id === Number(idPart));
    if (!r) return 'รายการประจำนี้ถูกลบไปแล้วครับ';
    if (action === 'rdelask') return confirmDeleteRecurring(r, repo.listAccounts(uid));
    repo.deleteRecurring(uid, r.id);
    return { text: `🗑️ ลบรายการประจำ "${r.note || r.category}" แล้วครับ\n(รายการที่จดให้ไปแล้วยังอยู่)`, quick: [qText('🤖 ดูรายการประจำ', 'ประจำ'), ...MENU] };
  }

  if (action === 'xdel') {
    const x = repo.getTransfer(uid, Number(idPart));
    const ge = x && repo.goalEntryByTransfer(uid, x.id);
    if (ge) return `การโอนนี้มาจากเป้า "${ge.goal_name}" ครับ ยกเลิกได้ที่ประวัติของเป้าในหน้าเว็บ`;
    if (!x || !repo.deleteTransfer(uid, x.id)) return 'การโอนนี้ถูกยกเลิกไปแล้วครับ';
    return { text: `↩️ ยกเลิกการโอน ${fmt(x.amount)} บาท (${x.from_name} → ${x.to_name}) แล้วครับ`, quick: [qText('👛 ดูกระเป๋า', 'กระเป๋า'), ...MENU] };
  }

  if (!['edit', 'ask', 'cat', 'setcat', 'settype', 'day', 'setday', 'acc', 'setacc'].includes(action)) return 'ปุ่มนี้ใช้ไม่ได้แล้วครับ';
  const tx = repo.getTx(uid, Number(idPart));
  if (!tx) return 'ไม่พบรายการนี้แล้วครับ (อาจถูกลบไปแล้ว)';
  pendingEdit.delete(uid);

  switch (action) {
    case 'edit':
      return editMenu(tx);
    case 'ask':
      return askValue(uid, tx, arg === 'note' ? 'note' : 'amount');
    case 'cat':
      return {
        text: `เลือกหมวดใหม่ของ "${txName(tx)}"\n(ตอนนี้ ${tx.category})`,
        quick: [
          ...ALL_CATEGORIES.filter((c) => c !== tx.category).map((c) =>
            qPost(`${icon(c)} ${c}`, `setcat:${tx.id}:${c}`, `หมวด ${c}`)
          ),
          CANCEL,
        ],
      };
    case 'setcat':
      if (!ALL_CATEGORIES.includes(arg)) return 'หมวดนี้ใช้ไม่ได้ครับ';
      return applyEdit(uid, tx, { category: arg });
    case 'settype':
      if (arg !== 'income' && arg !== 'expense') return 'ปุ่มนี้ใช้ไม่ได้แล้วครับ';
      return applyEdit(uid, tx, { type: arg });
    case 'day': {
      const days = [0, -1, -2].map((o) => ({ o, date: now(o).date })).filter((d) => d.date !== tx.date);
      const name = { 0: 'วันนี้', '-1': 'เมื่อวาน', '-2': 'เมื่อวานซืน' };
      return {
        text: `เลือกวันที่ใหม่ของ "${txName(tx)}"\n(ตอนนี้ ${shortDate(tx.date)})\n\nวันอื่นๆ แก้ได้ในหน้าเว็บ`,
        quick: [
          ...days.map((d) => qPost(`${name[d.o]} ${shortDate(d.date)}`, `setday:${tx.id}:${d.o}`, `ย้ายไป${name[d.o]}`)),
          CANCEL,
        ],
      };
    }
    case 'setday': {
      const o = Number(arg);
      if (![0, -1, -2].includes(o)) return 'วันที่นี้ใช้ไม่ได้ครับ';
      return applyEdit(uid, tx, { date: now(o).date });
    }
    case 'acc': {
      const others = activeAccounts(uid).filter((a) => a.id !== tx.account_id);
      if (!others.length) return 'มีกระเป๋าใบเดียวครับ เพิ่มได้ด้วย: เพิ่มกระเป๋า กสิกร';
      const cur = repo.getAccount(uid, tx.account_id);
      return {
        text: `ย้าย "${txName(tx)}" ไปกระเป๋าไหนครับ?${cur ? `\n(ตอนนี้ ${cur.name})` : ''}`,
        quick: [...others.slice(0, 12).map((a) => qPost(accName(a), `setacc:${tx.id}:${a.id}`, `ย้ายไป ${a.name}`)), CANCEL],
      };
    }
    case 'setacc': {
      const a = repo.getAccount(uid, Number(arg));
      if (!a || a.archived) return 'กระเป๋านี้ใช้ไม่ได้แล้วครับ';
      return applyEdit(uid, tx, { account_id: a.id });
    }
  }
}

/** ประมวลผลข้อความของผู้ใช้ แล้วคืนข้อความตอบกลับ */
export function handleText(user, input) {
  const uid = user.id;
  const t = String(input || '').trim();
  const lower = t.toLowerCase();
  const n = now();
  const lines = t.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

  // กำลังรอค่าใหม่หลังกดปุ่มในเมนูแก้ไข
  const pending = pendingEdit.get(uid);
  if (pending) {
    pendingEdit.delete(uid);
    const escape = MENU_WORDS.has(t) || HELP_CMD.test(t) || BILL_CMD.test(t) || /^จ่าย/.test(t) || EDIT_CMD.test(t) || DELETE_CMD.test(t) || lines.length !== 1 || isViewCommand(t);
    if (/^(ยกเลิก|ไม่แก้|cancel)$/i.test(t)) return 'โอเค ไม่แก้ครับ';
    if (pending.exp > Date.now() && !escape) {
      const tx = repo.getTx(uid, pending.txId);
      if (!tx) return 'รายการที่จะแก้ถูกลบไปแล้วครับ';
      if (pending.field === 'amount') {
        const amount = parseAmount(t);
        if (amount) return applyEdit(uid, tx, { amount });
        pendingEdit.set(uid, pending); // ยังรอตัวเลขอยู่
        return { text: `พิมพ์เป็นตัวเลขอย่างเดียวนะครับ เช่น 80\n(จำนวนเงินของ "${txName(tx)}")`, quick: [CANCEL] };
      }
      const changes = parseEdit(t) || { note: t.slice(0, 200) };
      return applyEdit(uid, tx, changes);
    }
  }

  // กำลังเพิ่มบิล: ตอบความถี่ / เดือน / จำนวนงวด
  const nb = newBillText(user, t);
  if (nb) return nb;

  // บิลยอดไม่คงที่: กำลังรอยอดจริง (พิมพ์อย่างอื่น = เลิกรอ แล้วทำตามที่พิมพ์)
  const pb = pendingBill.get(uid);
  if (pb) {
    pendingBill.delete(uid);
    if (/^(ยกเลิก|ไม่จ่าย|cancel)$/i.test(t)) return 'โอเค ยังไม่บันทึกครับ';
    const amount = pb.exp > Date.now() && lines.length === 1 ? parseAmount(t) : null;
    const bill = amount && repo.getBill(uid, pb.billId);
    if (bill) return payBillReply(uid, bill, amount);
  }

  // หลายบรรทัด = จดหลายรายการ
  if (lines.length > 1) return recordMany(uid, lines);

  const bill = billCommand(user, t);
  if (bill) return bill;

  let m = t.match(EDIT_CMD);
  if (m) return editCommand(uid, m[1].trim());

  if (/^(ยกเลิก|cancel)$/i.test(t)) return 'ไม่มีอะไรให้ยกเลิกครับ\nถ้าจะลบรายการล่าสุด พิมพ์ "ลบ"';

  if (['ช่วย', 'ช่วยด้วย', 'ช่วยเหลือ', 'help', 'วิธีใช้', 'คำสั่ง', 'เมนู', 'menu', '?'].includes(lower)) return helpMessage();
  m = t.match(HELP_CMD);
  if (m) return helpMessage(m[1]);
  if (['เว็บ', 'web', 'ลิงก์'].includes(lower)) {
    return PUBLIC_URL ? `${PUBLIC_URL}\nชื่อผู้ใช้: ${user.username}` : 'ยังไม่ได้ตั้ง PUBLIC_URL ครับ';
  }
  if (['บัญชี', 'ฉัน', 'me'].includes(lower)) {
    return {
      text: `👤 ${user.name}\nชื่อผู้ใช้เว็บ: ${user.username}${user.is_admin ? '\n(ผู้ดูแลระบบ)' : ''}\n\nดูยอดเงินแต่ละกระเป๋า (เงินสด ธนาคาร บัตร) พิมพ์ "กระเป๋า"`,
      quick: [qText('👛 กระเป๋า', 'กระเป๋า'), ...MENU],
    };
  }
  const setting = settingsCommand(user, t);
  if (setting) return setting;

  if (/^(เชื่อม|link)\s*[A-Za-z0-9]{6}$/i.test(t)) return 'บัญชี LINE นี้เชื่อมอยู่แล้วครับ';
  m = t.match(DAY_CMD);
  if (m) return todayMessage(uid, DAY_WORDS[m[1]]);
  if (/^สรุป\s*(เดือน)?ที่แล้ว$/.test(t)) return summaryMessage(uid, prevMonth(n.month));
  if (/^สรุป(\s*เดือนนี้)?$/.test(t)) return summaryMessage(uid, n.month);

  // ต้องมาก่อนการจดรายการ ("เดือน 11" ไม่ใช่รายจ่าย 11 บาท)
  m = t.match(MONTH_CMD);
  if (m) {
    const month = parseMonthArg(m[1], n);
    if (month) return summaryMessage(uid, month);
    // ดูเหมือนเลขเดือนแต่ใช้ไม่ได้ (เช่น เดือน 13 หรือเดือนที่ยังไม่ถึง) ส่วนแบบอื่น เช่น "เดือนละ 500" จดเป็นรายการตามปกติ
    if (/^\d{1,2}(?:\s*[\s/-]\s*\d{2,4})?$/.test(m[1].trim())) {
      return 'ดูได้เฉพาะเดือนที่ผ่านมาแล้วครับ พิมพ์ เช่น "สรุป 11" หรือ "เดือน 11/2568"';
    }
    // "สรุป 500" ไม่ใช่เดือน และไม่น่าใช่รายจ่ายชื่อ "สรุป"
    if (/^สรุป/.test(t) && /^[\d,.]+$/.test(m[1].trim())) {
      return 'ดูสรุปเดือนไหนครับ? พิมพ์ เช่น "สรุป" (เดือนนี้) "สรุป 11" หรือ "สรุป พ.ย. 68"';
    }
  }
  if (WEEK_CMD.test(t)) return weekMessage(uid, /ที่แล้ว|ก่อน/.test(t) ? -1 : 0, n);
  m = t.match(SEARCH_CMD);
  if (m) return searchMessage(uid, m[1]);


  if (BUDGET_CMD.test(t)) return budgetCommand(uid, t);
  if (WALLET_CMD.test(t)) return walletText(uid);
  m = t.match(ADD_WALLET_CMD);
  if (m) return addWalletCommand(uid, m);
  const transfer = transferCommand(uid, t);
  if (transfer) return transfer;
  if (GOAL_LIST.test(t)) return goalsText(uid);
  m = t.match(GOAL_ADD);
  if (m) return addGoalCommand(uid, m[1]);
  m = t.match(GOAL_TAKE);
  if (m) return goalMoneyCommand(uid, m[1], -1);
  m = t.match(GOAL_SAVE);
  if (m && /\d/.test(m[1])) return goalMoneyCommand(uid, m[1], 1);
  if (m && !m[1]) return goalsText(uid); // "เก็บ" / "เก็บเงิน" เฉยๆ
  m = t.match(GOAL_DEL);
  if (m) return deleteGoalCommand(uid, m[1]);
  m = t.match(GOAL_UNLINK);
  if (m) return linkGoalCommand(uid, m[1], false);
  m = t.match(GOAL_LINK);
  if (m) return linkGoalCommand(uid, m[1], true);
  if (RECUR_LIST.test(t)) return billsText(uid); // หน้าเดียวกับ "บิล"
  m = t.match(RECUR_ADD);
  if (m) return addRecurringCommand(uid, m[1]);
  m = t.match(RECUR_DEL);
  if (m) return deleteRecurringCommand(uid, m[1]);

  // "ลบ" / "ลบข้าว" — ไม่จดเป็นรายการใหม่เด็ดขาด
  m = t.match(DELETE_CMD);
  if (m) return deleteCommand(uid, m[1].trim());

  const p = parseEntryAccount(t, repo.listAccounts(uid));
  if (!p) return notUnderstood(t);
  if (p.unknown) return unknownAccount(uid, p.unknown); // ไม่จดเข้ากระเป๋าผิดใบ
  const { entry: e, account: acc } = p;

  const date = now(e.dateOffset).date;
  const tx = repo.addTx(uid, { ...e, date, source: 'line', account_id: acc?.id });

  const head = tx.type === 'income' ? '💰 บันทึกรายรับ' : '✅ บันทึกรายจ่าย';
  const when = e.dateOffset ? ` (${shortDate(date)})` : '';
  const tip = tx.type === 'expense' && tx.category === DEFAULT_CATEGORY && !t.includes('#')
    ? '\n\n💡 หมวดไม่ตรง? กด ✏️ แก้ไข → 🏷️ หมวด'
    : '';
  return {
    text: `${head} ${fmt(tx.amount)} บาท${when}\n${icon(tx.category)} ${tx.note || '-'} · ${tx.category}${accountNote(uid, tx)}\n${totalsLine(uid, tx.type, n)}${alertText(uid, [tx])}${tip}`,
    quick: txButtons(tx), // เจ้าของขอให้มีแค่ 2 ปุ่ม (ปุ่มเยอะแล้วสับสน) วันนี้/สรุป อยู่ในเมนูการ์ดแล้ว
  };
}

/** ยอดสะสมใต้รายการที่เพิ่งจด: รายจ่าย = วันนี้ + เดือนนี้, รายรับ = รับเดือนนี้ */
function totalsLine(uid, type, n = now()) {
  const s = repo.summary(uid, n.month);
  if (type === 'income') return `เดือนนี้รับแล้ว ${fmt(s.income)} บาท`;
  return `วันนี้ใช้ไป ${fmt(spentToday(uid, n.date))} บาท · เดือนนี้ ${fmt(s.expense)} บาท`;
}

/**
 * อ่านไม่ออก: ถ้าเป็นชื่อของที่เดาหมวดได้แต่ไม่มีตัวเลข = น่าจะลืมใส่จำนวน
 * ขึ้นต้นด้วย "ไม่เข้าใจ" เสมอ (log เก็บคำที่พิมพ์ไว้ไล่ดูทีหลัง)
 */
function notUnderstood(t) {
  const one = t.split('\n')[0].slice(0, 30);
  const forgotAmount = !/\d/.test(t) && guessCategory(one) !== DEFAULT_CATEGORY;
  const text = forgotAmount
    ? `ไม่เข้าใจครับ 😅 ลืมใส่จำนวนเงินไหมครับ?\nพิมพ์ชื่อตามด้วยจำนวน เช่น "${one} 60"`
    : `ไม่เข้าใจครับ 😅\nจดเงิน: พิมพ์ชื่อ + จำนวน เช่น "ข้าว 60"\nหรือดูวิธีใช้แต่ละเรื่องด้านล่างครับ 👇`;
  return { text, quick: [...MENU.slice(0, 2), ...helpButtons()] };
}

// ---------------- ตั้งค่าส่วนตัว (ชื่อ / แจ้งเตือน) ----------------
/** ชั่วโมงที่ผู้ใช้คนนี้จะได้แจ้งเตือน */
export const remindHourOf = (user) => user.remind_hour ?? REMIND_HOUR;

const hourText = (h) => `${String(h).padStart(2, '0')}:00 น.`;
const onOff = (v) => (v ? 'เปิด' : 'ปิด');

function billRemindNote(user) {
  if (REMIND_OFF || !user.remind_enabled) return 'การแจ้งเตือนปิดอยู่ ดูบิลได้โดยพิมพ์ "บิล" ครับ';
  const d = user.bill_days_before;
  return d === 0 ? 'จะเตือนในวันครบกำหนดครับ' : `จะเตือนล่วงหน้า ${d} วันครับ`;
}

/** บรรทัดสรุปค่าตั้งปัจจุบัน */
function settingsLines(user) {
  const st = repo.remindSettings(user);
  const lines = [];
  if (REMIND_OFF) lines.push('(ตอนนี้ระบบปิดแจ้งเตือนทั้งหมดไว้ ค่าด้านล่างจะใช้เมื่อเปิดอีกครั้ง)');
  lines.push(
    `• แจ้งเตือน: ${onOff(st.remind_enabled)}`,
    `• เวลา: ${hourText(remindHourOf(user))}${st.remind_hour === null ? ' (ค่าเริ่มต้น)' : ''}`,
    `• เตือนบิล: ${st.bill_days_before === 0 ? 'วันครบกำหนด' : `ก่อนครบกำหนด ${st.bill_days_before} วัน`}`,
    `• สรุปรายเดือน (วันที่ 1): ${onOff(st.monthly_summary)}`,
    `• สรุปรายสัปดาห์ (วันจันทร์): ${onOff(st.weekly_summary)}`,
  );
  return lines;
}

export function settingsText(user) {
  const st = repo.remindSettings(user);
  return {
    text: [
      `🔔 การแจ้งเตือนของ ${user.name}`,
      ...settingsLines(user),
      '',
      'เปลี่ยนได้โดยพิมพ์ เช่น',
      '• แจ้งเตือน 8 → เตือนตอน 8 โมง',
      '• เตือนบิล 5 → เตือนบิลก่อน 5 วัน',
      '• เปิดสรุปรายสัปดาห์ / ปิดสรุปรายเดือน',
      '• ปิดแจ้งเตือน / เปิดแจ้งเตือน',
      PUBLIC_URL ? `\nหรือตั้งค่าในหน้าเว็บ เมนู "บัญชี"` : '',
    ].join('\n').trimEnd(),
    quick: [
      st.remind_enabled ? qText('🔕 ปิดแจ้งเตือน', 'ปิดแจ้งเตือน') : qText('🔔 เปิดแจ้งเตือน', 'เปิดแจ้งเตือน'),
      qText(st.weekly_summary ? 'ปิดสรุปรายสัปดาห์' : 'เปิดสรุปรายสัปดาห์'),
      ...MENU,
    ],
  };
}

/** คำสั่งตั้งค่าใน LINE: คืน null ถ้าไม่ใช่คำสั่งตั้งค่า */
function settingsCommand(user, t) {
  const uid = user.id;
  const save = (changes, done) => {
    repo.updateRemindSettings(uid, changes);
    return `${done}\n\n${settingsLines(repo.getUser(uid)).join('\n')}`;
  };

  if (/^(แจ้งเตือน|ตั้งค่า|ตั้งค่าแจ้งเตือน|การแจ้งเตือน)$/.test(t)) return settingsText(user);
  if (/^ปิด\s*(การ)?แจ้งเตือน$/.test(t)) return save({ remind_enabled: false }, '🔕 ปิดแจ้งเตือนแล้วครับ');
  if (/^เปิด\s*(การ)?แจ้งเตือน$/.test(t)) return save({ remind_enabled: true }, '🔔 เปิดแจ้งเตือนแล้วครับ');

  let m = t.match(/^(?:แจ้งเตือน|เตือน)\s*(?:ตอน|เวลา)?\s*(\d{1,2})(?:[:.]00)?\s*(?:โมง|นาฬิกา|น\.?)?$/);
  if (m) {
    const hour = Number(m[1]);
    if (hour > 23) return 'เวลาต้องเป็น 0–23 ครับ เช่น แจ้งเตือน 8 หรือ แจ้งเตือน 20';
    return save({ remind_hour: hour, remind_enabled: true }, `⏰ จะแจ้งเตือนตอน ${hourText(hour)} ครับ`);
  }
  if (/^(?:แจ้งเตือน|เตือน)\s*(?:ตอน|เวลา)?\s*\d/.test(t)) return 'ตั้งเวลาได้ทีละชั่วโมงครับ เช่น แจ้งเตือน 8 หรือ แจ้งเตือน 20';

  m = t.match(/^เตือนบิล\s*(?:ล่วงหน้า|ก่อน)?\s*(\d{1,2})\s*(?:วัน)?$/);
  if (m) {
    const days = Number(m[1]);
    if (days > repo.MAX_BILL_DAYS) return `เตือนล่วงหน้าได้ 0–${repo.MAX_BILL_DAYS} วันครับ (0 = เตือนวันครบกำหนด)`;
    return save({ bill_days_before: days }, days ? `🧾 จะเตือนบิลก่อนครบกำหนด ${days} วันครับ` : '🧾 จะเตือนบิลในวันครบกำหนดครับ');
  }

  m = t.match(/^(เปิด|ปิด)\s*(?:การ)?สรุป\s*ราย\s*(สัปดาห์|อาทิตย์|เดือน)$/);
  if (m) {
    const on = m[1] === 'เปิด';
    const monthly = m[2] === 'เดือน';
    const what = monthly ? 'สรุปรายเดือน (ทุกวันที่ 1)' : 'สรุปรายสัปดาห์ (ทุกวันจันทร์)';
    return save({ [monthly ? 'monthly_summary' : 'weekly_summary']: on }, `${on ? '✅ เปิด' : '🚫 ปิด'}${what}แล้วครับ`);
  }

  m = t.match(/^เปลี่ยนชื่อ(?:เป็น)?(?:\s+(.*))?$/);
  if (m) {
    const name = repo.cleanDisplayName(m[1]);
    if (!name) return `พิมพ์ "เปลี่ยนชื่อ" ตามด้วยชื่อใหม่ (ไม่เกิน ${repo.NAME_MAX} ตัวอักษร) เช่น เปลี่ยนชื่อ สมชาย`;
    repo.renameUser(uid, name);
    return `👤 เปลี่ยนชื่อเป็น "${name}" แล้วครับ`;
  }
  return null;
}

// ---------------- แจ้งเตือนอัตโนมัติ (แยกรายคน) ----------------
/** สรุปสัปดาห์ที่แล้ว (จันทร์–อาทิตย์) ส่งวันจันทร์ คืน null ถ้าสัปดาห์นั้นไม่มีรายการ */
export function weeklyText(uid, n = now()) {
  const from = addDays(n.date, -7);
  const to = addDays(n.date, -1);
  const s = repo.rangeSummary(uid, from, to);
  if (!s.count) return null;
  const top = s.byCategory.slice(0, 3).map((c) => `${icon(c.category)} ${c.category} ${fmt(c.total)}`).join('\n');
  return [
    `📅 สรุปสัปดาห์ที่แล้ว (${shortDate(from)} – ${shortDate(to)})`,
    s.income ? `รายรับ   ${fmt(s.income)}` : '',
    `รายจ่าย  ${fmt(s.expense)} (เฉลี่ยวันละ ${fmt(Math.round(s.expense / 7))})`,
    top ? `\nใช้มากที่สุด\n${top}` : '',
  ].filter(Boolean).join('\n');
}

/** ข้อความแจ้งเตือนประจำวันของผู้ใช้ (รวมเป็นข้อความเดียว = push ครั้งเดียว) คืน null ถ้าไม่มีอะไรต้องบอก */
export function buildDailyReminder(user, n = now()) {
  const uid = user.id;
  const parts = [];

  const due = repo
    .listBills(uid)
    .map((b) => repo.billStatus(b, n))
    .filter((b) => !b.paid && !b.done && b.daysLeft <= user.bill_days_before);
  if (due.length) {
    parts.push(`⏰ บิลที่ต้องจ่าย\n${due.map(billLine).join('\n')}\n\nจ่ายแล้วพิมพ์: จ่าย ${due[0].name}`);
  }

  if (user.weekly_summary && n.weekday === 1) {
    const week = weeklyText(uid, n);
    if (week) parts.push(week);
  }

  // วันที่ 1: สรุปเดือนที่แล้วเป็นการ์ด ส่งต่อท้ายข้อความเตือนบิลใน push ครั้งเดียวกัน (ไม่เพิ่มโควตา)
  let card = null;
  if (user.monthly_summary && n.day === 1) {
    const month = prevMonth(n.month);
    const s = repo.summary(uid, month);
    if (s.income || s.expense) {
      card = {
        text: summaryText(uid, month),
        flex: summaryBubble({ title: monthLabel(month), s, icon, webUrl: PUBLIC_URL, isCurrent: false }),
      };
    }
  }

  if (!parts.length && !card) return null;
  const quick = [...payButtons(due), ...MENU].slice(0, 13);
  if (!card) return { text: parts.join('\n\n────────\n\n'), quick };
  if (!parts.length) return { ...card, quick };
  return [{ text: parts.join('\n\n────────\n\n') }, { ...card, quick }];
}

/** ถึงเวลาส่งแจ้งเตือนของผู้ใช้คนนี้วันนี้หรือยัง */
export function remindDue(user, n = now()) {
  return !REMIND_OFF && !!user.line_user_id && !!user.remind_enabled &&
    user.last_remind_date !== n.date && n.hour >= remindHourOf(user);
}

async function checkReminders() {
  if (REMIND_OFF) return;
  const n = now();
  for (const user of repo.listUsers()) {
    if (!remindDue(user, n)) continue;
    repo.setLastRemind(user.id, n.date);
    const msg = buildDailyReminder(user, n);
    if (msg) {
      await push(user.line_user_id, msg);
      log.info(`[remind] ส่งแจ้งเตือนให้ ${user.username}`);
    }
  }
}

export function startReminders() {
  checkReminders().catch((e) => log.error('[remind]', e));
  setInterval(() => checkReminders().catch((e) => log.error('[remind]', e)), 5 * 60 * 1000);
}
