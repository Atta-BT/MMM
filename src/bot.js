import crypto from 'node:crypto';
import * as repo from './db.js';
import { parseEntry, ALL_CATEGORIES, INCOME_CATEGORY } from './parser.js';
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

// ---------------- ปุ่มกดใต้ข้อความ (Quick Reply) ----------------
// ข้อความตอบกลับเป็นได้ทั้ง string หรือ { text, quick: [action, ...] }
// LINE จำกัดป้ายปุ่ม 20 ตัวอักษร และไม่เกิน 13 ปุ่ม; ปุ่มแสดงเฉพาะในแอปมือถือ
const cut = (s, n) => Array.from(String(s)).slice(0, n).join('');
const qText = (label, text = label) => ({ type: 'message', label: cut(label, 20), text: cut(text, 300) });
const qPost = (label, data, displayText) => ({
  type: 'postback', label: cut(label, 20), data: cut(data, 300), displayText: cut(displayText || label, 300),
});

const MENU = [qText('📅 วันนี้', 'วันนี้'), qText('📊 สรุป', 'สรุป'), qText('🧾 บิล', 'บิล'), qText('❓ วิธีใช้', 'ช่วย')];

/** เติมปุ่มเมนูหลักให้ข้อความที่ยังไม่มีปุ่ม */
const withMenu = (m) => (typeof m === 'string' ? { text: m, quick: MENU } : m);

function toMessage(m) {
  const { text, quick } = typeof m === 'string' ? { text: m } : m;
  const msg = { type: 'text', text: cut(text, 4900) };
  if (quick?.length) msg.quickReply = { items: quick.slice(0, 13).map((action) => ({ type: 'action', action })) };
  return msg;
}
export const reply = (replyToken, m) => lineApi('reply', { replyToken, messages: [toMessage(m)] });
export const push = (to, m) => lineApi('push', { to, messages: [toMessage(m)] });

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
    return reply(ev.replyToken, user ? withMenu(`ยินดีต้อนรับกลับครับ ${user.name} 👋\n\n${WELCOME}`) : NOT_REGISTERED);
  }

  // กดปุ่มใต้ข้อความ (ลบ / เปลี่ยนหมวด / แก้ไข)
  if (ev.type === 'postback') {
    if (!user) return reply(ev.replyToken, NOT_REGISTERED);
    return reply(ev.replyToken, withMenu(handlePostback(user, String(ev.postback?.data || ''))));
  }

  if (ev.type !== 'message') return;

  if (ev.message.type !== 'text') {
    return reply(ev.replyToken, user ? withMenu('ตอนนี้รับเฉพาะข้อความนะครับ ลองพิมพ์ เช่น "ข้าว 60"') : NOT_REGISTERED);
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

พิมพ์ "ช่วย" เพื่อดูคำสั่งทั้งหมด`;

const HELP = `📝 วิธีจด
• ข้าว 60 → รายจ่าย (เดาหมวดให้)
• กาแฟ 65 #อาหาร → กำหนดหมวดเอง
• +เงินเดือน 30000 → รายรับ
• เมื่อวาน ข้าว 60 → ลงวันที่เมื่อวาน
• จดหลายรายการ: พิมพ์บรรทัดละรายการในข้อความเดียว

✏️ แก้ / ลบ (รายการล่าสุด)
• แก้ 80 → แก้จำนวนเงิน
• แก้ #เดินทาง → แก้หมวด
• แก้ ข้าวมันไก่ 50 → แก้ทั้งรายการ
• ลบ → ลบรายการล่าสุด
หรือกดปุ่มใต้ข้อความที่บอทตอบ

📊 ดูข้อมูล
• วันนี้ → รายการวันนี้
• สรุป → สรุปเดือนนี้
• สรุปเดือนที่แล้ว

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
  const unpaid = bills.filter((b) => !b.paid);
  const total = unpaid.reduce((s, b) => s + b.amount, 0);
  return {
    text: `🧾 บิลเดือนนี้\n${bills.map(billLine).join('\n')}\n\nยังไม่จ่ายรวม ${fmt(total)} บาท`,
    quick: [...payButtons(unpaid), ...MENU].slice(0, 13),
  };
}

/** ปุ่ม "จ่าย ..." สำหรับบิลที่ยังไม่จ่าย (เรียงจากใกล้ครบกำหนดก่อน) */
function payButtons(bills) {
  return [...bills]
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .slice(0, 9)
    .map((b) => qText(`💸 จ่าย ${b.name}`, `จ่าย ${b.name}`));
}

// ---------------- บันทึก / แก้ / ลบ รายการ ----------------
const EXPENSE_CATEGORIES = ALL_CATEGORIES.filter((c) => c !== INCOME_CATEGORY);
const round2 = (n) => Math.round(n * 100) / 100;

const txLabel = (tx) =>
  `${icon(tx.category)} ${tx.note || tx.category} ${tx.type === 'income' ? '+' : ''}${fmt(tx.amount)} · ${tx.category}`;

/** ปุ่มใต้รายการที่เพิ่งบันทึกหรือแก้ */
const txButtons = (tx) => [
  qPost('↩️ ลบ', `del:${tx.id}`, 'ลบรายการนี้'),
  qPost('🏷️ เปลี่ยนหมวด', `cat:${tx.id}`, 'เปลี่ยนหมวด'),
  qPost('✏️ แก้ไข', `edit:${tx.id}`, 'แก้ไขรายการนี้'),
  qText('📅 วันนี้', 'วันนี้'),
  qText('📊 สรุป', 'สรุป'),
];

function spentToday(uid, date) {
  return repo
    .listTxByDate(uid, date)
    .filter((x) => x.type === 'expense')
    .reduce((s, x) => s + x.amount, 0);
}

// ผู้ใช้ที่กดปุ่ม "แก้ไข" แล้วรอพิมพ์ค่าใหม่: userId -> { txId, exp }
const pendingEdit = new Map();
const EDIT_TTL = 10 * 60 * 1000;

/**
 * แปลงข้อความแก้ไขเป็นช่องที่จะเปลี่ยน
 *   "80" → จำนวนเงิน · "#เดินทาง" → หมวด · "80 #เดินทาง" → ทั้งสองอย่าง
 *   "ข้าวมันไก่ 50" / "เมื่อวาน ข้าว 60" → แทนทั้งรายการ
 */
export function parseEdit(input) {
  let s = String(input || '').trim().replace(/\s+/g, ' ');
  let category = null;
  const tag = s.match(/#(\S+)/);
  if (tag) {
    category = tag[1].slice(0, 50);
    s = s.replace(tag[0], '').trim();
  }
  if (!s) return category ? { category } : null;

  const num = s.match(/^([\d,]*\.?\d+)\s*(?:บาท|฿)?$/);
  if (num) {
    const amount = Number(num[1].replace(/,/g, ''));
    if (!(amount > 0 && amount < 1e9)) return null;
    return { amount: round2(amount), ...(category && { category }) };
  }

  const e = parseEntry(input);
  if (!e) return null;
  const { dateOffset, ...fields } = e;
  return dateOffset ? { ...fields, date: now(dateOffset).date } : fields;
}

function applyEdit(uid, tx, changes) {
  const next = { ...tx, ...changes };
  // เปลี่ยนหมวดอย่างเดียว: ถ้าย้ายไป/ออกจากหมวดรายรับ ให้ชนิดรายการเปลี่ยนตาม
  if (changes.category && !changes.type) {
    if (changes.category === INCOME_CATEGORY) next.type = 'income';
    else if (tx.type === 'income' && EXPENSE_CATEGORIES.includes(changes.category)) next.type = 'expense';
  }
  const updated = repo.updateTx(uid, tx.id, next);
  if (!updated) return 'ไม่พบรายการนี้แล้วครับ (อาจถูกลบไปแล้ว)';
  const when = updated.date !== tx.date ? `\nวันที่ ${updated.date}` : '';
  return {
    text: `✏️ แก้แล้ว\nเดิม: ${txLabel(tx)}\nใหม่: ${txLabel(updated)}${when}`,
    quick: txButtons(updated),
  };
}

function startEdit(uid, tx) {
  pendingEdit.set(uid, { txId: tx.id, exp: Date.now() + EDIT_TTL });
  return {
    text:
      `✏️ แก้ไข: ${txLabel(tx)}\n\nพิมพ์ค่าใหม่ได้เลย เช่น\n` +
      `• 80 → แก้จำนวนเงิน\n• #เดินทาง → แก้หมวด\n• ข้าวมันไก่ 50 → แก้ทั้งรายการ\n• เมื่อวาน ข้าว 60 → แก้วันที่ด้วย`,
    quick: [qText('ไม่แก้แล้ว', 'ยกเลิก')],
  };
}

/** จดหลายรายการจากข้อความหลายบรรทัด (บรรทัด "เมื่อวาน" / "วันนี้" ใช้กำหนดวันของบรรทัดถัดไป) */
function recordMany(uid, lines) {
  const saved = [];
  const failed = [];
  let offset = 0;
  for (const line of lines.slice(0, 30)) {
    const day = line.match(/^(วันนี้|เมื่อวาน|เมื่อวานซืน)$/);
    if (day) {
      offset = { 'วันนี้': 0, 'เมื่อวาน': -1, 'เมื่อวานซืน': -2 }[day[1]];
      continue;
    }
    const e = parseEntry(line);
    if (!e) { failed.push(line); continue; }
    const date = now(e.dateOffset || offset).date;
    saved.push(repo.addTx(uid, { ...e, date, source: 'line' }));
  }
  if (lines.length > 30) failed.push(`(อีก ${lines.length - 30} บรรทัด: ส่งได้ครั้งละไม่เกิน 30 รายการ)`);

  if (!saved.length) {
    return `อ่านไม่ออกเลยครับ 😅 พิมพ์บรรทัดละรายการ เช่น\nข้าว 60\nกาแฟ 45`;
  }

  const n = now();
  const exp = saved.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  const inc = saved.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const rows = saved.map((t) => `${txLabel(t)}${t.date !== n.date ? ` (${t.date})` : ''}`);
  const text = [
    `✅ บันทึก ${saved.length} รายการ`,
    rows.join('\n'),
    '',
    exp ? `รวมจ่าย ${fmt(exp)} บาท` : '',
    inc ? `รวมรับ ${fmt(inc)} บาท` : '',
    `วันนี้ใช้ไป ${fmt(spentToday(uid, n.date))} บาท`,
    failed.length ? `\n⚠️ อ่านไม่ออก ไม่ได้บันทึก:\n${failed.map((f) => `• ${f}`).join('\n')}` : '',
  ].filter((x) => x !== '').join('\n');

  return {
    text,
    quick: [
      qPost(`↩️ ลบทั้ง ${saved.length} รายการ`, `del:${saved.map((t) => t.id).join(',')}`, `ลบ ${saved.length} รายการนี้`),
      qText('📅 วันนี้', 'วันนี้'),
      qText('📊 สรุป', 'สรุป'),
    ],
  };
}

/** ปุ่มที่ผู้ใช้กด: del:<id,id,...> · cat:<id> · setcat:<id>:<หมวด> · edit:<id> */
export function handlePostback(user, data) {
  const uid = user.id;
  const [action, idPart = '', ...rest] = data.split(':');

  if (action === 'del') {
    const ids = idPart.split(',').map(Number).filter(Number.isInteger).slice(0, 30);
    const txs = ids.map((id) => repo.getTx(uid, id)).filter(Boolean);
    if (!txs.length) return 'รายการนี้ถูกลบไปแล้วครับ';
    for (const tx of txs) repo.deleteTx(uid, tx.id);
    if (txs.length === 1) return `🗑️ ลบแล้ว: ${txLabel(txs[0])}`;
    return `🗑️ ลบแล้ว ${txs.length} รายการ (รวม ${fmt(txs.reduce((s, t) => s + t.amount, 0))} บาท)`;
  }

  const tx = repo.getTx(uid, Number(idPart));
  if (!['cat', 'setcat', 'edit'].includes(action)) return 'ปุ่มนี้ใช้ไม่ได้แล้วครับ';
  if (!tx) return 'ไม่พบรายการนี้แล้วครับ (อาจถูกลบไปแล้ว)';

  if (action === 'cat') {
    return {
      text: `เลือกหมวดใหม่ให้\n${txLabel(tx)}`,
      quick: ALL_CATEGORIES.filter((c) => c !== tx.category).map((c) =>
        qPost(`${icon(c)} ${c}`, `setcat:${tx.id}:${c}`, `หมวด ${c}`)
      ),
    };
  }
  if (action === 'setcat') {
    const category = rest.join(':');
    if (!ALL_CATEGORIES.includes(category)) return 'หมวดนี้ใช้ไม่ได้ครับ';
    return applyEdit(uid, tx, { category });
  }
  return startEdit(uid, tx); // edit
}

/** ประมวลผลข้อความของผู้ใช้ แล้วคืนข้อความตอบกลับ */
export function handleText(user, input) {
  const uid = user.id;
  const t = String(input || '').trim();
  const lower = t.toLowerCase();
  const n = now();
  const lines = t.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

  // กำลังรอค่าใหม่หลังกดปุ่ม "แก้ไข"
  const pending = pendingEdit.get(uid);
  if (pending) {
    pendingEdit.delete(uid);
    if (pending.exp > Date.now() && lines.length === 1) {
      if (/^(ยกเลิก|ไม่แก้|cancel)$/i.test(t)) return 'โอเค ไม่แก้ครับ';
      const changes = parseEdit(t);
      if (changes) {
        const tx = repo.getTx(uid, pending.txId);
        return tx ? applyEdit(uid, tx, changes) : 'รายการที่จะแก้ถูกลบไปแล้วครับ';
      }
      // อ่านเป็นค่าแก้ไขไม่ได้ → ถือว่าเป็นคำสั่งปกติ
    }
  }

  // หลายบรรทัด = จดหลายรายการ
  if (lines.length > 1) return recordMany(uid, lines);

  // แก้รายการล่าสุด: "แก้ 80", "แก้ #เดินทาง", "แก้ ข้าวมันไก่ 50", หรือ "แก้" เฉยๆ
  let m = t.match(/^แก้(?:ไข)?(?:\s+(.+))?$/);
  if (m) {
    const last = repo.lastTx(uid);
    if (!last) return 'ยังไม่มีรายการให้แก้ครับ';
    if (!m[1]) return startEdit(uid, last);
    const changes = parseEdit(m[1]);
    if (!changes) return 'อ่านไม่ออกครับ ลองพิมพ์ เช่น "แก้ 80" หรือ "แก้ #เดินทาง"';
    return applyEdit(uid, last, changes);
  }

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

  m = t.match(/^เพิ่มบิล\s+(.+?)\s+([\d,]+(?:\.\d+)?)\s*(?:บาท)?\s+(?:วันที่|ทุกวันที่)?\s*(\d{1,2})$/);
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

  const head = tx.type === 'income' ? '💰 บันทึกรายรับ' : '✅ บันทึกรายจ่าย';
  const when = e.dateOffset ? ` (${date})` : '';
  return {
    text: `${head} ${fmt(tx.amount)} บาท${when}\n${icon(tx.category)} ${tx.note || '-'} · ${tx.category}\nวันนี้ใช้ไป ${fmt(spentToday(uid, n.date))} บาท`,
    quick: txButtons(tx),
  };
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

  if (!parts.length) return null;
  return { text: parts.join('\n\n────────\n\n'), quick: [...payButtons(due), ...MENU].slice(0, 13) };
}

async function checkReminders() {
  const n = now();
  if (n.hour < REMIND_HOUR) return;

  for (const user of repo.listUsers()) {
    if (!user.line_user_id || user.last_remind_date === n.date) continue;
    repo.setLastRemind(user.id, n.date);
    const msg = buildDailyReminder(user.id, n);
    if (msg) {
      await push(user.line_user_id, msg);
      console.log(`[remind] ส่งแจ้งเตือนให้ ${user.username}`);
    }
  }
}

export function startReminders() {
  checkReminders().catch((e) => console.error('[remind]', e));
  setInterval(() => checkReminders().catch((e) => console.error('[remind]', e)), 5 * 60 * 1000);
}
