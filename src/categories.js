// หมวดหมู่ทั้งหมดของระบบ: ชื่อ ไอคอน ชนิด และคำที่ใช้เดาหมวด (ที่เดียวทั้งระบบ)
// ใช้ทั้งใน LINE (bot.js, flex.js), ตัวแปลงข้อความ (parser.js) และหน้าเว็บ (ผ่าน GET /api/categories)
//
// การเดาหมวดเลือกคำที่ "ยาวที่สุด" ที่เจอ เช่น "น้ำมัน" ชนะ "น้ำ" และ "ค่าน้ำ" ชนะ "น้ำ"
// ลำดับในรายการนี้ = ลำดับปุ่มเลือกหมวดใน LINE และในหน้าเว็บ

export const INCOME_CATEGORY = 'รายรับ';
export const DEFAULT_CATEGORY = 'อื่นๆ';
export const DEFAULT_ICON = '📌';
/** หมวดค่าใช้จ่ายประจำ (บิลใหม่ใช้หมวดนี้ และรายงานไม่นับเป็นค่าใช้จ่ายรายวัน) */
export const BILL_CATEGORY = 'บิลและที่พัก';

export const CATEGORIES = [
  {
    name: 'อาหาร', icon: '🍜', type: 'expense',
    keywords: [
      'ข้าว', 'กาแฟ', 'ก๋วยเตี๋ยว', 'ชา', 'ชานม', 'น้ำ', 'ขนม', 'อาหาร', 'มื้อ', 'ส้มตำ', 'ชาบู',
      'หมูกระทะ', 'บุฟเฟ่ต์', 'ผลไม้', 'เซเว่น', '7-11', 'grab food', 'grabfood', 'lineman',
      'foodpanda', 'robinhood', 'starbucks', 'kfc', 'mk', 'pizza', 'กับข้าว', 'ตลาด',
    ],
  },
  {
    name: 'เดินทาง', icon: '🚗', type: 'expense',
    keywords: [
      'น้ำมัน', 'bts', 'mrt', 'แท็กซี่', 'taxi', 'grab', 'bolt', 'วิน', 'มอไซค์', 'ทางด่วน',
      'ค่ารถ', 'รถเมล์', 'รถไฟ', 'จอดรถ', 'ตั๋วเครื่องบิน', 'easy pass', 'm-flow',
    ],
  },
  {
    name: 'ช้อปปิ้ง', icon: '🛍️', type: 'expense',
    keywords: ['shopee', 'lazada', 'เสื้อ', 'กางเกง', 'รองเท้า', 'กระเป๋า', 'ของใช้', 'tiktok', 'ห้าง'],
  },
  {
    name: BILL_CATEGORY, icon: '🏠', type: 'expense',
    keywords: [
      'ค่าไฟ', 'ค่าน้ำ', 'ค่าเน็ต', 'เน็ตบ้าน', 'ค่าโทร', 'ค่ามือถือ', 'ค่าเช่า', 'ค่าห้อง',
      'ค่าส่วนกลาง', 'ประกัน', 'บัตรเครดิต', 'ผ่อน',
    ],
  },
  {
    name: 'สุขภาพ', icon: '💊', type: 'expense',
    keywords: ['ยา', 'หมอ', 'โรงพยาบาล', 'คลินิก', 'ทำฟัน', 'ฟิตเนส', 'gym', 'วิตามิน'],
  },
  {
    name: 'บันเทิง', icon: '🎬', type: 'expense',
    keywords: [
      'หนัง', 'netflix', 'spotify', 'youtube', 'disney', 'เกม', 'game', 'เหล้า', 'เบียร์',
      'คอนเสิร์ต', 'เที่ยว', 'โรงแรม',
    ],
  },
  {
    name: 'ครอบครัว', icon: '👨‍👩‍👧', type: 'expense',
    keywords: ['ให้แม่', 'ให้พ่อ', 'ลูก', 'ทำบุญ', 'ซองงาน'],
  },
  { name: DEFAULT_CATEGORY, icon: DEFAULT_ICON, type: 'expense', keywords: [] },
  {
    name: INCOME_CATEGORY, icon: '💰', type: 'income',
    // คำที่ทำให้ข้อความไม่มี + นำหน้าถูกนับเป็นรายรับ
    keywords: ['เงินเดือน', 'โบนัส', 'รายได้', 'ได้เงิน', 'ขายของ', 'ปันผล', 'ดอกเบี้ย', 'คืนเงิน', 'ค่าจ้าง', 'ฟรีแลนซ์'],
  },
];

export const ALL_CATEGORIES = CATEGORIES.map((c) => c.name);
export const EXPENSE_CATEGORIES = CATEGORIES.filter((c) => c.type === 'expense').map((c) => c.name);

/** หมวดรายจ่ายที่มีคำให้เดา: { ชื่อหมวด: [คำ, ...] } */
export const CATEGORY_KEYWORDS = Object.fromEntries(
  CATEGORIES.filter((c) => c.type === 'expense' && c.keywords.length).map((c) => [c.name, c.keywords])
);
export const INCOME_KEYWORDS = CATEGORIES.find((c) => c.name === INCOME_CATEGORY).keywords;

const ICONS = new Map(CATEGORIES.map((c) => [c.name, c.icon]));
/** ไอคอนของหมวด (หมวดที่ไม่รู้จัก เช่น หมวดที่ผู้ใช้ตั้งเองในอนาคต → 📌) */
export const icon = (name) => ICONS.get(name) || DEFAULT_ICON;

/** ข้อมูลที่ส่งให้หน้าเว็บ (ไม่มีคำที่ใช้เดา) */
export const publicCategories = () => CATEGORIES.map(({ name, icon, type }) => ({ name, icon, type }));
