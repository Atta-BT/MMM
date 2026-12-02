import crypto from 'node:crypto';
import * as repo from './db.js';
import { parseEntry } from './parser.js';
import { now, prevMonth, monthLabel, fmt } from './time.js';

const SECRET = process.env.LINE_CHANNEL_SECRET || '';
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN || '';
const PUBLIC_URL = process.env.PUBLIC_URL || '';
const REMIND_HOUR = Number(process.env.REMIND_HOUR ?? 9);

// ---------------- LINE API ----------------
export function verifySignature(rawBody, signature) {
  if (!SECRET || !signature) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(rawBody).digest();
  const got = Buffer.from(String(signature), 'base64');
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

async function lineApi(endpoint, body) {
  if (!TOKEN) {
    console.warn('[line] ยังไม่ได้ตั้ง LINE_CHANNEL_ACCESS_TOKEN');
    return;
  }
  try {
    const res = await fetch(`https://api.line.me/v2/bot/message/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.error('[line] API error', res.status, await res.text());
  } catch (err) {
    console.error('[line] ส่งข้อความไม่สำเร็จ:', err.message);
  }
}

const textMsg = (text) => ({ type: 'text', text: text.slice(0, 4900) });
export const reply = (replyToken, text) => lineApi('reply', { replyToken, messages: [textMsg(text)] });
export const push = (to, text) => lineApi('push', { to, messages: [textMsg(text)] });

export async function handleWebhook(body) {
  for (const ev of body?.events || []) {
    try {
      await handleEvent(ev);
    } catch (err) {
      console.error('[line] event error:', err);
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

const NOT_REGISTERED = `สวัสดีครับ 👋 บัญชี LINE นี้ยังไม่ได้เชื่อมกับระบบ

ขอ "รหัสเชื่อม" 6 ตัวจากผู้ดูแล แล้วพิมพ์:
เชื่อม ABC123`;

/** ผู้ใช้ที่ยังไม่ได้เชื่อม LINE พิมพ์ "เชื่อม XXXXXX" */
function tryLink(lineId, text) {
  const m = text.trim().match(/^(?:เชื่อม|link)\s*([A-Za-z0-9]{6})$/i);
  if (!m) return NOT_REGISTERED;
  if (linkBlocked(lineId)) return 'ลองผิดหลายครั้งเกินไป รอ 1 ชั่วโมงแล้วลองใหม่ครับ';
  const user = repo.getUserByLinkCode(m[1]);
  if (!user || user.line_user_id) {
    linkFailed(lineId);
    return 'รหัสเชื่อมไม่ถูกต้องครับ ตรวจสอบกับผู้ดูแลอีกครั้ง';
  }
  repo.linkLine(user.id, lineId);
  console.log(`[line] เชื่อม LINE กับผู้ใช้ "${user.username}" แล้ว`);
  return `✅ เชื่อมกับบัญชี "${user.name}" เรียบร้อย!\n\n${WELCOME}`;
}

async function handleEvent(ev) {
  const lineId = ev.source?.userId;
  if (!lineId || ev.source?.type !== 'user') return; // รับเฉพาะแชตส่วนตัว

  const user = repo.getUserByLine(lineId);

  if (ev.type === 'follow') {
    return reply(ev.replyToken, user ? `ยินดีต้อนรับกลับครับ ${user.name} 👋\n\n${WELCOME}` : NOT_REGISTERED);
  }
  if (ev.type !== 'message') return;

  if (ev.message.type !== 'text') {
    return reply(ev.replyToken, user ? 'ตอนนี้รับเฉพาะข้อความนะครับ ลองพิมพ์ เช่น "ข้าว 60"' : NOT_REGISTERED);
  }

  if (!user) return reply(ev.replyToken, tryLink(lineId, ev.message.text));
  await reply(ev.replyToken, handleText(user, ev.message.text));
}

// ---------------- คำสั่งในแชต ----------------
const WELCOME = `พิมพ์แบบนี้ได้เลย:
• ข้าว 60
• +เงินเดือน 30000

พิมพ์ "ช่วย" เพื่อดูคำสั่งทั้งหมด`;

const HELP = `📝 วิธีจด
• ข้าว 60 → รายจ่าย (เดาหมวดให้)
• กาแฟ 65 #อาหาร → กำหนดหมวดเอง
• +เงินเดือน 30000 → รายรับ
• เมื่อวาน ข้าว 60 → ลงวันที่เมื่อวาน

📊 ดูข้อมูล
• วันนี้ → รายการวันนี้
• สรุป → สรุปเดือนนี้
• สรุปเดือนที่แล้ว
• ลบ → ลบรายการล่าสุด

🧾 บิลรายเดือน
• บิล → ดูบิลทั้งหมด
• เพิ่มบิล ค่าเน็ต 599 วันที่ 5
• จ่าย ค่าเน็ต → บันทึกว่าจ่ายแล้ว
• จ่าย ค่าไฟ 1250 → จ่ายด้วยยอดจริง
• ลบบิล ค่าเน็ต

👤 อื่นๆ
• บัญชี → ดูชื่อบัญชีที่เชื่อมอยู่
• เว็บ → ลิงก์หน้าเว็บ`;

const ICON = {
  'อาหาร': '🍜', 'เดินทาง': '🚗', 'ช้อปปิ้ง': '🛍️', 'บิลและที่พัก': '🏠',
  'สุขภาพ': '💊', 'บันเทิง': '🎬', 'ครอบครัว': '👨‍👩‍👧', 'รายรับ': '💰', 'อื่นๆ': '📌',
};
const icon = (cat) => ICON[cat] || '📌';

function todayText(uid) {
  const n = now();
  const txs = repo.listTxByDate(uid, n.date);
  if (!txs.length) return 'วันนี้ยังไม่มีรายการครับ';
  const exp = txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const lines = txs.map(
    (t) => `${icon(t.category)} ${t.note || t.category}  ${t.type === 'income' ? '+' : ''}${fmt(t.amount)}`
  );
  return `📅 วันนี้\n${lines.join('\n')}\n\nรวมจ่าย ${fmt(exp)} บาท`;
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

function billLine(b) {
  if (b.paid) return `✅ ${b.name} ${fmt(b.amount)} (จ่ายแล้ว)`;
  if (b.daysLeft < 0) return `🔴 ${b.name} ${fmt(b.amount)} เลยกำหนด ${-b.daysLeft} วัน`;
  if (b.daysLeft === 0) return `🟠 ${b.name} ${fmt(b.amount)} ครบกำหนดวันนี้`;
  if (b.daysLeft <= 3) return `🟡 ${b.name} ${fmt(b.amount)} อีก ${b.daysLeft} วัน`;
  return `⚪ ${b.name} ${fmt(b.amount)} วันที่ ${b.dueDay}`;
}

function billsText(uid) {
  const n = now();
  const bills = repo.listBills(uid).map((b) => repo.billStatus(b, n));
  if (!bills.length) return 'ยังไม่มีบิลครับ\nเพิ่มด้วย: เพิ่มบิล ค่าเน็ต 599 วันที่ 5';
  const unpaid = bills.filter((b) => !b.paid).reduce((s, b) => s + b.amount, 0);
  return `🧾 บิลเดือนนี้\n${bills.map(billLine).join('\n')}\n\nยังไม่จ่ายรวม ${fmt(unpaid)} บาท`;
}

/** ประมวลผลข้อความของผู้ใช้ แล้วคืนข้อความตอบกลับ */
export function handleText(user, input) {
  const uid = user.id;
  const t = String(input || '').trim();
  const lower = t.toLowerCase();
  const n = now();

  if (['ช่วย', 'help', 'วิธีใช้', 'คำสั่ง', '?'].includes(lower)) return HELP;
  if (['เว็บ', 'web', 'ลิงก์'].includes(lower)) {
    return PUBLIC_URL ? `${PUBLIC_URL}\nชื่อผู้ใช้: ${user.username}` : 'ยังไม่ได้ตั้ง PUBLIC_URL ครับ';
  }
  if (['บัญชี', 'ฉัน', 'me'].includes(lower)) {
    return `👤 ${user.name}\nชื่อผู้ใช้เว็บ: ${user.username}${user.is_admin ? '\n(ผู้ดูแลระบบ)' : ''}`;
  }
  if (/^(เชื่อม|link)\s*[A-Za-z0-9]{6}$/i.test(t)) return 'บัญชี LINE นี้เชื่อมอยู่แล้วครับ';
  if (t === 'วันนี้') return todayText(uid);
  if (/^สรุป\s*(เดือน)?ที่แล้ว$/.test(t)) return summaryText(uid, prevMonth(n.month));
  if (/^สรุป(\s*เดือนนี้)?$/.test(t)) return summaryText(uid, n.month);

  if (/^(ลบ|ลบล่าสุด|ยกเลิก|undo)$/i.test(t)) {
    const last = repo.lastTx(uid);
    if (!last) return 'ไม่มีรายการให้ลบครับ';
    repo.deleteTx(uid, last.id);
    return `🗑️ ลบแล้ว: ${last.note || last.category} ${fmt(last.amount)}`;
  }

  if (t === 'บิล') return billsText(uid);

  let m = t.match(/^เพิ่มบิล\s+(.+?)\s+([\d,]+(?:\.\d+)?)\s*(?:บาท)?\s+(?:วันที่|ทุกวันที่)?\s*(\d{1,2})$/);
  if (m) {
    const day = Number(m[3]);
    if (day < 1 || day > 31) return 'วันที่ต้องอยู่ระหว่าง 1–31 ครับ';
    const bill = repo.addBill(uid, { name: m[1], amount: Number(m[2].replace(/,/g, '')), due_day: day });
    return `🧾 เพิ่มบิล "${bill.name}" ${fmt(bill.amount)} บาท ทุกวันที่ ${bill.due_day}\nจะเตือนล่วงหน้า 3 วันครับ`;
  }
  if (/^เพิ่มบิล/.test(t)) return 'รูปแบบ: เพิ่มบิล ค่าเน็ต 599 วันที่ 5';

  m = t.match(/^ลบบิล\s+(.+)$/);
  if (m) {
    const bill = repo.findBillByName(uid, m[1]);
    if (!bill) return `ไม่เจอบิล "${m[1]}" ครับ`;
    repo.deleteBill(uid, bill.id);
    return `🗑️ ลบบิล "${bill.name}" แล้ว`;
  }

  m = t.match(/^จ่าย(?:บิล)?\s*(.+?)(?:\s+([\d,]+(?:\.\d+)?))?$/);
  if (m) {
    const bill = repo.findBillByName(uid, m[1]);
    if (bill) {
      if (bill.last_paid_month === n.month && !m[2]) {
        return `"${bill.name}" จ่ายไปแล้วเดือนนี้ครับ`;
      }
      const amount = m[2] ? Number(m[2].replace(/,/g, '')) : undefined;
      const tx = repo.payBill(uid, bill, amount);
      return `✅ จ่าย ${bill.name} ${fmt(tx.amount)} บาท บันทึกแล้ว`;
    }
    // ไม่ใช่ชื่อบิล → จดเป็นรายจ่ายปกติด้านล่าง
  }

  const e = parseEntry(t);
  if (!e) return 'ไม่เข้าใจครับ 😅 ลองพิมพ์ เช่น "ข้าว 60" หรือพิมพ์ "ช่วย"';

  const date = now(e.dateOffset).date;
  const tx = repo.addTx(uid, { ...e, date, source: 'line' });
  const todayExp = repo
    .listTxByDate(uid, n.date)
    .filter((x) => x.type === 'expense')
    .reduce((s, x) => s + x.amount, 0);

  const head = tx.type === 'income' ? '💰 บันทึกรายรับ' : '✅ บันทึกรายจ่าย';
  const when = e.dateOffset ? ` (${date})` : '';
  return `${head} ${fmt(tx.amount)} บาท${when}\n${icon(tx.category)} ${tx.note || '-'} · ${tx.category}\nวันนี้ใช้ไป ${fmt(todayExp)} บาท\n(ผิด? พิมพ์ "ลบ")`;
}

// ---------------- แจ้งเตือนอัตโนมัติ (แยกรายคน) ----------------
export function buildDailyReminder(uid, n = now()) {
  const parts = [];

  const due = repo
    .listBills(uid)
    .map((b) => repo.billStatus(b, n))
    .filter((b) => !b.paid && b.daysLeft <= 3);
  if (due.length) {
    parts.push(`⏰ บิลที่ต้องจ่าย\n${due.map(billLine).join('\n')}\n\nจ่ายแล้วพิมพ์: จ่าย ${due[0].name}`);
  }

  if (n.day === 1) {
    const last = repo.summary(uid, prevMonth(n.month));
    if (last.income || last.expense) parts.push(summaryText(uid, prevMonth(n.month)));
  }

  return parts.join('\n\n────────\n\n');
}

async function checkReminders() {
  const n = now();
  if (n.hour < REMIND_HOUR) return;

  for (const user of repo.listUsers()) {
    if (!user.line_user_id || user.last_remind_date === n.date) continue;
    repo.setLastRemind(user.id, n.date);
    const text = buildDailyReminder(user.id, n);
    if (text) {
      await push(user.line_user_id, text);
      console.log(`[remind] ส่งแจ้งเตือนให้ ${user.username}`);
    }
  }
}

export function startReminders() {
  checkReminders().catch((e) => console.error('[remind]', e));
  setInterval(() => checkReminders().catch((e) => console.error('[remind]', e)), 5 * 60 * 1000);
}
