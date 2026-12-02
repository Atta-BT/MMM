// แปลงข้อความแบบ "ข้าว 60" ให้เป็นรายการรับจ่าย

// หมวดหมู่และคำที่ใช้เดา (แก้/เพิ่มได้ตามใจ)
// ระบบจะเลือกคำที่ "ยาวที่สุด" ที่เจอ เช่น "น้ำมัน" ชนะ "น้ำ" และ "ค่าน้ำ" ชนะ "น้ำ"
export const CATEGORY_KEYWORDS = {
  'อาหาร': [
    'ข้าว', 'กาแฟ', 'ก๋วยเตี๋ยว', 'ชา', 'ชานม', 'น้ำ', 'ขนม', 'อาหาร', 'มื้อ', 'ส้มตำ', 'ชาบู',
    'หมูกระทะ', 'บุฟเฟ่ต์', 'ผลไม้', 'เซเว่น', '7-11', 'grab food', 'grabfood', 'lineman',
    'foodpanda', 'robinhood', 'starbucks', 'kfc', 'mk', 'pizza', 'กับข้าว', 'ตลาด',
  ],
  'เดินทาง': [
    'น้ำมัน', 'bts', 'mrt', 'แท็กซี่', 'taxi', 'grab', 'bolt', 'วิน', 'มอไซค์', 'ทางด่วน',
    'ค่ารถ', 'รถเมล์', 'รถไฟ', 'จอดรถ', 'ตั๋วเครื่องบิน', 'easy pass', 'm-flow',
  ],
  'ช้อปปิ้ง': [
    'shopee', 'lazada', 'เสื้อ', 'กางเกง', 'รองเท้า', 'กระเป๋า', 'ของใช้', 'tiktok', 'ห้าง',
  ],
  'บิลและที่พัก': [
    'ค่าไฟ', 'ค่าน้ำ', 'ค่าเน็ต', 'เน็ตบ้าน', 'ค่าโทร', 'ค่ามือถือ', 'ค่าเช่า', 'ค่าห้อง',
    'ค่าส่วนกลาง', 'ประกัน', 'บัตรเครดิต', 'ผ่อน',
  ],
  'สุขภาพ': ['ยา', 'หมอ', 'โรงพยาบาล', 'คลินิก', 'ทำฟัน', 'ฟิตเนส', 'gym', 'วิตามิน'],
  'บันเทิง': [
    'หนัง', 'netflix', 'spotify', 'youtube', 'disney', 'เกม', 'game', 'เหล้า', 'เบียร์',
    'คอนเสิร์ต', 'เที่ยว', 'โรงแรม',
  ],
  'ครอบครัว': ['ให้แม่', 'ให้พ่อ', 'ลูก', 'ทำบุญ', 'ซองงาน'],
};

export const INCOME_CATEGORY = 'รายรับ';
export const DEFAULT_CATEGORY = 'อื่นๆ';
const INCOME_KEYWORDS = ['เงินเดือน', 'โบนัส', 'รายได้', 'ได้เงิน', 'ขายของ', 'ปันผล', 'ดอกเบี้ย', 'คืนเงิน', 'ค่าจ้าง', 'ฟรีแลนซ์'];

export const ALL_CATEGORIES = [...Object.keys(CATEGORY_KEYWORDS), DEFAULT_CATEGORY, INCOME_CATEGORY];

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

const NUM_TOKEN = /^([\d,]*\.?\d+)(?:บาท|฿|บ\.?)?$/;
const toNumber = (s) => Number(s.replace(/,/g, ''));

/**
 * รองรับรูปแบบ:
 *   ข้าว 60            → รายจ่าย 60 หมวดอาหาร
 *   60 ข้าวมันไก่      → ตัวเลขไว้หน้าก็ได้
 *   กาแฟ 65 บาท        → มีคำว่า บาท ได้
 *   ของขวัญ 500 #ครอบครัว → กำหนดหมวดเองด้วย #
 *   +เงินเดือน 30000   → รายรับ (ขึ้นต้นด้วย +)
 *   เมื่อวาน ข้าว 60    → ลงวันที่เมื่อวาน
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

  let category = null;
  const tag = text.match(/#(\S+)/);
  if (tag) {
    category = tag[1];
    text = text.replace(tag[0], '').trim();
  }

  let sign = 0;
  if (text.startsWith('+')) { sign = 1; text = text.slice(1).trim(); }
  else if (text.startsWith('-')) { sign = -1; text = text.slice(1).trim(); }

  // หาจำนวนเงิน: ใช้ token ตัวเลขตัวสุดท้าย
  const tokens = text.split(' ');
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
    sign === 1 || (sign === 0 && INCOME_KEYWORDS.some((k) => note.includes(k)));
  const type = isIncome ? 'income' : 'expense';

  if (!category) category = isIncome ? INCOME_CATEGORY : guessCategory(note);

  return { type, amount: Math.round(amount * 100) / 100, note, category, dateOffset };
}
