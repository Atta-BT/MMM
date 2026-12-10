// แปลงข้อความแบบ "ข้าว 60" ให้เป็นรายการรับจ่าย

// หมวด ไอคอน และคำที่ใช้เดาหมวด อยู่ใน categories.js (ส่งต่อชื่อเดิมไว้ให้ไฟล์ที่ import จากที่นี่)
import { CATEGORY_KEYWORDS, INCOME_KEYWORDS, INCOME_CATEGORY, DEFAULT_CATEGORY, ALL_CATEGORIES } from './categories.js';
export { CATEGORY_KEYWORDS, INCOME_CATEGORY, DEFAULT_CATEGORY, ALL_CATEGORIES };

export function guessCategory(note) {
  const text = note.toLowerCase();
  let best = null;
  let bestLen = 0;
  for (const [cat, words] of Object.entries(CATEGORY_KEYWORDS)) {
    for (const w of words) {
      if (w.length > bestLen && text.includes(w.toLowerCase())) {
        best = cat;
        bestLen = w.length;
      }
    }
  }
  return best || DEFAULT_CATEGORY;
}

/**
 * @กระเป๋า: ต้องขึ้นต้นคำ (กันอีเมลในรายละเอียด) หรือต่อท้ายตัวเลข ("ข้าว 50@scb")
 * เว้นวรรคหลัง @ ได้ ("@ scb")
 */
export const AT_ACCOUNT = /(?:^|\s|(?<=\d))@\s*([^\s@#]+)/;

const NUM_TOKEN = /^([\d,]*\.?\d+)(?:บาท|฿|บ\.?)?$/;
const toNumber = (s) => Number(s.replace(/,/g, ''));

/**
 * ขึ้นต้นด้วย "เงินเข้า" หรือ "เข้า" ที่ตามด้วยเว้นวรรค/บัญชี/ธนาคาร = รายรับ
 * ("เข้าห้องน้ำ", "เข้าฟิตเนส", "โอนเงินเข้าบัญชีแม่" ยังเป็นรายจ่าย)
 */
const MONEY_IN = /^(เงินเข้า|เข้า(?=$|\s|บัญชี|ธนาคาร|แบงก์|แบงค์|bank))/i;

/**
 * รองรับรูปแบบ:
 *   ข้าว 60            → รายจ่าย 60 หมวดอาหาร
 *   60 ข้าวมันไก่      → ตัวเลขไว้หน้าก็ได้
 *   กาแฟ 65 บาท        → มีคำว่า บาท ได้
 *   ของขวัญ 500 #ครอบครัว → กำหนดหมวดเองด้วย #
 *   +เงินเดือน 30000   → รายรับ (ขึ้นต้นด้วย + หรือมี + ที่อื่น เช่น "ขายของ 500+", "เข้ากรุงไทย + 500")
 *   เงินเข้า 500       → รายรับ (ขึ้นต้นด้วย "เงินเข้า" / "เข้า" ดู MONEY_IN)
 *   เมื่อวาน ข้าว 60    → ลงวันที่เมื่อวาน
 *   ข้าว 60 @บัตร      → ระบุกระเป๋า (มีช่อง account = ชื่อที่พิมพ์ เฉพาะเมื่อระบุ)
 * คืน null ถ้าไม่ใช่ข้อความรายการ
 */
export function parseEntry(input) {
  let text = String(input || '').trim().replace(/\s+/g, ' ');
  if (!text) return null;

  let dateOffset = 0;
  const dayWord = text.match(/^(เมื่อวานซืน|เมื่อวาน)\s*/);
  if (dayWord) {
    dateOffset = dayWord[1] === 'เมื่อวานซืน' ? -2 : -1;
    text = text.slice(dayWord[0].length);
  }

  let account = null;
  const at = text.match(AT_ACCOUNT);
  if (at) {
    account = at[1];
    text = text.replace(at[0], ' ').trim().replace(/\s+/g, ' ');
  }

  let category = null;
  const tag = text.match(/#(\S+)/);
  if (tag) {
    category = tag[1];
    text = text.replace(tag[0], '').trim();
  }

  let sign = 0;
  if (text.startsWith('+')) { sign = 1; text = text.slice(1).trim(); }
  else if (text.startsWith('-')) { sign = -1; text = text.slice(1).trim(); }

  // "+" ที่อื่นในข้อความก็นับเป็นรายรับ: "เข้ากรุงไทย + 500", "ขายของ +500", "ขายของ 500+"
  const tokens = text.split(' ').flatMap((tk) => {
    if (sign === -1) return [tk];
    if (tk === '+') { sign = 1; return []; }
    const m = tk.match(/^\+([\d,]*\.?\d+.*)$/) || tk.match(/^([\d,]*\.?\d+)\+$/);
    if (m) { sign = 1; return [m[1]]; }
    return [tk];
  });
  if (sign === 1 && !tokens.length) return null;
  text = tokens.join(' ');

  // หาจำนวนเงิน: ใช้ token ตัวเลขตัวสุดท้าย
  let idx = -1;
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (NUM_TOKEN.test(tokens[i])) { idx = i; break; }
  }

  let amount;
  if (idx >= 0) {
    amount = toNumber(tokens[idx].match(NUM_TOKEN)[1]);
    tokens.splice(idx, 1);
    if (tokens[idx] === 'บาท' || tokens[idx] === '฿') tokens.splice(idx, 1);
  } else {
    // เขียนติดกัน เช่น "ข้าว60"
    const m = text.match(/^(.*?\D)([\d,]*\.?\d+)\s*(?:บาท|฿)?$/);
    if (!m) return null;
    amount = toNumber(m[2]);
    tokens.length = 0;
    tokens.push(m[1].trim());
  }

  if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e9) return null;

  const note = tokens.join(' ').trim();
  if (!note && !category) return null; // ตัวเลขอย่างเดียว ไม่บันทึก กันพิมพ์ผิด

  const isIncome =
    sign === 1 || (sign === 0 && (INCOME_KEYWORDS.some((k) => note.includes(k)) || MONEY_IN.test(note)));
  const type = isIncome ? 'income' : 'expense';

  if (!category) category = isIncome ? INCOME_CATEGORY : guessCategory(note);

  const entry = { type, amount: Math.round(amount * 100) / 100, note, category, dateOffset };
  if (account) entry.account = account;
  return entry;
}
