// กระเป๋าเงิน (บัญชี): ชนิด ไอคอน การหาจากชื่อที่ผู้ใช้พิมพ์ และคำสั่งโอนระหว่างกระเป๋า
// ข้อมูลอยู่ในตาราง accounts / transfers (ฟังก์ชันเข้าถึงอยู่ใน db.js)
// ในระบบเรียกว่า "กระเป๋า" เพราะคำว่า "บัญชี" ใช้กับบัญชีผู้ใช้อยู่แล้ว (หน้า "บัญชีของฉัน", คำสั่ง "บัญชี" ใน LINE)
import { parseEntry } from './parser.js';

export const ACCOUNT_TYPES = {
  cash: { label: 'เงินสด', icon: '💵' },
  bank: { label: 'ธนาคาร', icon: '🏦' },
  credit: { label: 'บัตรเครดิต', icon: '💳' },
  ewallet: { label: 'e-Wallet', icon: '📱' },
};
export const ACCOUNT_TYPE_KEYS = Object.keys(ACCOUNT_TYPES);
export const DEFAULT_ACCOUNT = { name: 'เงินสด', type: 'cash' };
export const ACCOUNT_NAME_MAX = 30;
export const MAX_ACCOUNTS = 20;

export const accountIcon = (a) => a?.icon || ACCOUNT_TYPES[a?.type]?.icon || '👛';

// คำที่ผู้ใช้มักพิมพ์แทนชนิดกระเป๋า (ใช้ทั้งเดาชนิดตอนสร้าง และหากระเป๋าเมื่อชื่อไม่ตรง)
const TYPE_WORDS = {
  credit: ['บัตรเครดิต', 'เครดิต', 'บัตร', 'credit', 'card', 'ktc', 'visa', 'master'],
  ewallet: ['วอลเล็ท', 'วอลเลท', 'วอลเล็ต', 'wallet', 'truemoney', 'ทรูมันนี่', 'ทรู', 'shopeepay', 'linepay', 'rabbit', 'paotang', 'เป๋าตัง'],
  bank: ['ธนาคาร', 'แบงก์', 'แบงค์', 'bank', 'กสิกร', 'kbank', 'ไทยพาณิชย์', 'scb', 'กรุงเทพ', 'bbl', 'กรุงไทย', 'ktb', 'กรุงศรี', 'krungsri', 'ttb', 'ออมสิน', 'gsb', 'ธกส', 'ยูโอบี', 'uob', 'ซีไอเอ็มบี', 'เกียรตินาคิน', 'แลนด์', 'make', 'ออมทรัพย์'],
  cash: ['เงินสด', 'สด', 'cash', 'กระเป๋าตัง', 'กระเป๋าสตางค์'],
};

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');
const normAlias = (s) => norm(s).replace(/[.\-]/g, '');

// ชื่อเดียวกันคนละแบบ (ไทย/อังกฤษ/ชื่อแอป) ตั้งกระเป๋าชื่อ "Kasikorn" แล้วพิมพ์ "@กสิกร" ก็เจอ
const SAME_NAMES = [
  ['กสิกร', 'กสิกรไทย', 'kbank', 'kasikorn', 'kasikornbank', 'kplus', 'k+', 'เคแบงก์'],
  ['ไทยพาณิชย์', 'ไทยพานิชย์', 'scb', 'scbeasy', 'siamcommercial'],
  ['กรุงเทพ', 'bbl', 'bangkokbank', 'บัวหลวง'],
  ['กรุงไทย', 'ktb', 'krungthai', 'ktbnext'],
  ['กรุงศรี', 'krungsri', 'bay', 'kma', 'กรุงศรีอยุธยา'],
  ['ทีทีบี', 'ttb', 'ทหารไทย', 'ธนชาต', 'tmb', 'tbank'],
  ['ออมสิน', 'gsb', 'mymo'],
  ['ธกส', 'baac'],
  ['ยูโอบี', 'uob'],
  ['ซีไอเอ็มบี', 'cimb'],
  ['เกียรตินาคิน', 'kkp'],
  ['ทรูมันนี่', 'truemoney', 'ทรูวอลเล็ท', 'truewallet'],
  ['เป๋าตัง', 'paotang'],
  ['ไลน์เพย์', 'linepay', 'rabbitlinepay'],
  ['ช้อปปี้เพย์', 'shopeepay'],
  ['เงินสด', 'cash'],
].map((g) => g.map(normAlias));

/** กระเป๋าที่ชื่อตรงคำนี้ทั้งคำ หรือเป็นชื่อเดียวกันคนละแบบ (กสิกร = Kasikorn) มีอันเดียว · ไม่เดาจากบางส่วนของชื่อ */
export function findAccountByName(accounts, word) {
  const w = norm(word).replace(/^@/, '');
  if (!w) return null;
  const list = accounts.filter((a) => !a.archived);
  const exact = list.find((a) => norm(a.name) === w);
  if (exact) return exact;
  const group = SAME_NAMES.find((g) => g.includes(normAlias(w)));
  if (!group) return null;
  const hits = list.filter((a) => group.some((x) => normAlias(a.name).includes(x)));
  return hits.length === 1 ? hits[0] : null;
}

/** เดาชนิดจากชื่อ เช่น "บัตร KTC" → credit, "กสิกร" → bank (เดาไม่ได้ = cash) */
export function guessAccountType(name) {
  const n = norm(name);
  let best = 'cash';
  let bestLen = 0;
  for (const [type, words] of Object.entries(TYPE_WORDS)) {
    for (const w of words) {
      if (w.length > bestLen && n.includes(norm(w))) { best = type; bestLen = w.length; }
    }
  }
  return best;
}

/**
 * ตรวจชื่อกระเป๋า: ตัดช่องว่างหัวท้าย ห้ามว่าง ห้ามยาวเกิน และห้ามมี @ # > (ใช้เป็นสัญลักษณ์ในคำสั่ง)
 * คืน { name } หรือ { error }
 */
export function cleanAccountName(value) {
  // eslint-disable-next-line no-control-regex
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return { error: 'ต้องใส่ชื่อกระเป๋า' };
  if ([...name].length > ACCOUNT_NAME_MAX) return { error: `ชื่อกระเป๋ายาวไม่เกิน ${ACCOUNT_NAME_MAX} ตัวอักษร` };
  if (/[@#>→]/.test(name)) return { error: 'ชื่อกระเป๋าห้ามมีเครื่องหมาย @ # >' };
  if (/^[\d.,]+$/.test(name)) return { error: 'ชื่อกระเป๋าต้องมีตัวอักษร ไม่ใช่ตัวเลขอย่างเดียว' };
  return { name };
}

/**
 * หากระเป๋าจากคำที่ผู้ใช้พิมพ์ (ไม่สนตัวพิมพ์เล็กใหญ่และช่องว่าง) เฉพาะที่ยังใช้อยู่
 * ชื่อตรงทั้งคำ → ชื่อขึ้นต้นด้วยคำนั้นอันเดียว → ชื่อมีคำนั้นอันเดียว → คำชนิด (บัตร/ธนาคาร/...) ที่มีกระเป๋าชนิดนั้นอันเดียว
 * คืนกระเป๋า หรือ null (ไม่เจอ / กำกวม)
 */
export function findAccount(accounts, word) {
  const w = norm(word).replace(/^@/, '');
  if (!w) return null;
  const list = accounts.filter((a) => !a.archived);
  const one = (hits) => (hits.length === 1 ? hits[0] : null);
  const byName = findAccountByName(list, w);
  if (byName) return byName;
  const byPrefix = one(list.filter((a) => norm(a.name).startsWith(w)));
  if (byPrefix) return byPrefix;
  const byPart = one(list.filter((a) => norm(a.name).includes(w)));
  if (byPart) return byPart;
  for (const [type, words] of Object.entries(TYPE_WORDS)) {
    if (words.some((x) => norm(x) === w)) return one(list.filter((a) => a.type === type));
  }
  return null;
}

/**
 * parseEntry + หากระเป๋าของผู้ใช้: "@ชื่อ" หรือชื่อกระเป๋าที่ติดกับจำนวนเงิน
 * ("หมูกระทะ 419 kasikorn", "ก๋วยเตี๋ยว scb 60" ต้องเหลือชื่อรายการอย่างน้อยหนึ่งคำ)
 * คืน null (อ่านไม่ออก) · { entry, account } (account = null คือกระเป๋าหลัก) · { entry, unknown } (พิมพ์ @ชื่อ ที่ไม่มี)
 */
export function parseEntryAccount(text, accounts) {
  const entry = parseEntry(text);
  if (!entry) return null;
  if (entry.account) {
    const account = findAccount(accounts, entry.account);
    return account ? { entry, account } : { entry, unknown: entry.account };
  }
  // คำที่ติดกับจำนวนเงินต้องตรงชื่อกระเป๋าเท่านั้น (ไม่เดาจากบางส่วน) ไม่งั้น "ข้าว 60 ไข่" ก็จะหากระเป๋า
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  const after = t.match(/^(.*\d\s*(?:บาท|฿)?) ([^\s\d@#+]+)$/); // หมูกระทะ 419 kasikorn
  const before = t.match(/^(.*\S) ([^\s\d@#+]+) (\d[\d,]*(?:\.\d+)?\s*(?:บาท|฿)?)$/); // ก๋วยเตี๋ยว scb 60
  const tries = [after && [after[2], after[1]], before && [before[2], `${before[1]} ${before[3]}`]];
  for (const [word, rest] of tries.filter(Boolean)) {
    const account = findAccountByName(accounts, word);
    const e = account && parseEntry(rest);
    if (e?.note) return { entry: e, account }; // ต้องเหลือชื่อรายการ
  }
  return { entry, account: null };
}

const AMOUNT = String.raw`([\d,]*\.?\d+)\s*(?:บาท|฿)?`;
// โอน 5000 ธนาคาร > เงินสด · โอน 5000 จาก ธนาคาร ไป เงินสด · โอน ธนาคาร > เงินสด 5000
const TRANSFER_AMOUNT_FIRST = new RegExp(String.raw`^โอน(?:เงิน)?\s*${AMOUNT}\s+(?:จาก\s*)?(.+?)\s*(?:>|→|\s+ไป(?:ที่|ยัง)?\s+)\s*(.+?)$`);
const TRANSFER_AMOUNT_LAST = new RegExp(String.raw`^โอน(?:เงิน)?\s*(?:จาก\s*)?(.+?)\s*(?:>|→|\s+ไป(?:ที่|ยัง)?\s+)\s*(.+?)\s+${AMOUNT}$`);

/** "โอน 5000 ธนาคาร > เงินสด" → { amount, from, to } (ชื่อตามที่พิมพ์) หรือ null ถ้าไม่ใช่รูปแบบโอน */
export function parseTransfer(text) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  let m = t.match(TRANSFER_AMOUNT_FIRST);
  let amount, from, to;
  if (m) [, amount, from, to] = m;
  else {
    m = t.match(TRANSFER_AMOUNT_LAST);
    if (!m) return null;
    [, from, to, amount] = m;
  }
  const n = Number(amount.replace(/,/g, ''));
  if (!(n > 0) || n >= 1e9) return null;
  return { amount: Math.round(n * 100) / 100, from: from.replace(/^@/, '').trim(), to: to.replace(/^@/, '').trim() };
}

/** ข้อมูลชนิดกระเป๋าสำหรับหน้าเว็บ */
export const publicAccountTypes = () =>
  ACCOUNT_TYPE_KEYS.map((type) => ({ type, label: ACCOUNT_TYPES[type].label, icon: ACCOUNT_TYPES[type].icon }));
