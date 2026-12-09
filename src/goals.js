// เป้าหมายการออม (PLAN 4.5): คำนวณความคืบหน้า / ต้องเก็บเดือนละเท่าไร / อ่านวันกำหนดจากข้อความ
// ไฟล์นี้ไม่แตะฐานข้อมูล (db.js ส่งข้อมูลมาให้) ใช้ได้ทั้ง bot.js server.js และเทสต์
import { addDays, addMonths, daysInMonth } from './time.js';
import { parseDateCell, fullYear, isoDate } from './importcsv.js';
import { monthIndex } from './slip.js';

export const GOAL_NAME_MAX = 50;
export const MAX_GOALS = 20;
export const MAX_DEADLINE_YEARS = 50;
const round2 = (n) => Math.round(n * 100) / 100;
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** ชื่อเป้าหมาย: ตัดช่องว่างซ้ำ ต้องมีตัวอักษร คืน { name } หรือ { error } */
export function cleanGoalName(v) {
  const name = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'ใส่ชื่อเป้าหมายก่อนครับ' };
  if (name.length > GOAL_NAME_MAX) return { error: `ชื่อเป้าหมายยาวไม่เกิน ${GOAL_NAME_MAX} ตัวอักษร` };
  if (/^[\d,.\s฿]+$/.test(name)) return { error: 'ชื่อเป้าหมายต้องมีตัวอักษร เช่น เที่ยวญี่ปุ่น' };
  return { name };
}

/** วันกำหนดต้องอยู่หลังวันนี้ และไม่เกิน 50 ปี */
export function checkDeadline(date, today) {
  if (date <= today) return 'วันที่ต้องการต้องอยู่หลังวันนี้';
  if (date > `${Number(today.slice(0, 4)) + MAX_DEADLINE_YEARS}${today.slice(4)}`) return `วันที่ต้องการไกลเกิน ${MAX_DEADLINE_YEARS} ปี`;
  return null;
}

/** เลื่อนวันที่ไป n เดือน (วันที่เกินเดือนนั้น = วันสุดท้าย เช่น 31 ม.ค. + 1 เดือน = 28 ก.พ.) */
export function addMonthsToDate(date, n) {
  const m = addMonths(date.slice(0, 7), n);
  return `${m}-${String(Math.min(Number(date.slice(8)), daysInMonth(m))).padStart(2, '0')}`;
}

const lastDay = (month) => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;

/**
 * วันกำหนดจากข้อความ (LINE): "ภายใน 6 เดือน" "1 ปี" "สิ้นปี" "30/6/2570" "30 มิ.ย. 70" "มิ.ย. 70" "6/2570" (เดือน = วันสุดท้ายของเดือน)
 * คืน { date } หรือ { error } หรือ null ถ้าไม่ได้ระบุ
 */
export function parseDeadline(input, today) {
  const s = String(input ?? '').trim().replace(/^(?:ให้ได้)?\s*(?:ภายใน(?:วันที่)?|ก่อน(?:วันที่)?|ถึง|วันที่|เส้นตาย|กำหนด)\s*/, '').trim();
  if (!s) return null;
  let date = null;
  let m = s.match(/^(?:อีก\s*)?(\d{1,3})\s*(วัน|สัปดาห์|อาทิตย์|เดือน|ปี)$/);
  if (m) {
    const n = Number(m[1]);
    if (!n) return { error: 'ระยะเวลาต้องมากกว่า 0' };
    date = m[2] === 'วัน' ? addDays(today, n)
      : m[2] === 'ปี' ? addMonthsToDate(today, 12 * n)
        : m[2] === 'เดือน' ? addMonthsToDate(today, n) : addDays(today, 7 * n);
  } else if (/^สิ้นปี(?:นี้)?$/.test(s)) date = `${today.slice(0, 4)}-12-31`;
  else if (/^สิ้นเดือน(?:นี้)?$/.test(s)) date = lastDay(today.slice(0, 7));
  else {
    date = parseDateCell(s);
    if (!date) {
      // เดือน + ปี → วันสุดท้ายของเดือน
      m = s.match(/^(\d{1,2})[/-](\d{4})$/);
      let month = null;
      if (m && +m[1] >= 1 && +m[1] <= 12) month = `${fullYear(+m[2])}-${String(+m[1]).padStart(2, '0')}`;
      m = s.match(/^([^\d\s][^\d]*?)\s*(\d{4}|\d{2})$/);
      if (m && monthIndex(m[1]) >= 0) month = `${fullYear(+m[2])}-${String(monthIndex(m[1]) + 1).padStart(2, '0')}`;
      date = month && isoDate(+month.slice(0, 4), +month.slice(5), 1) ? lastDay(month) : null;
    }
  }
  if (!date) return { error: `อ่านวันที่ต้องการไม่ออก "${s.slice(0, 30)}" ลองแบบ 30/6/2570, มิ.ย. 70 หรือ ภายใน 6 เดือน` };
  const err = checkDeadline(date, today);
  return err ? { error: err } : { date };
}

/**
 * ข้อมูลสำหรับแสดงผล: g มาจาก repo.listGoals (มี saved, this_month)
 * per_month = ยอดที่เหลือ ÷ จำนวนเดือนที่เหลือ (ปัดขึ้นเป็นบาท) · behind = ช้ากว่าการเก็บเท่าๆ กันทุกวันตั้งแต่วันตั้งเป้า
 */
export function goalView(g, today) {
  const saved = round2(g.saved || 0);
  const remaining = round2(Math.max(0, g.target - saved));
  const done = saved >= g.target;
  const v = {
    ...g, archived: !!g.archived, saved, remaining, done,
    percent: done ? 100 : Math.min(99, Math.floor((saved / g.target) * 100)), // ยังไม่ครบไม่แสดง 100%
    this_month: round2(g.this_month || 0),
    days_left: null, months_left: null, per_month: null, overdue: false, behind: 0,
  };
  if (!g.deadline || done) return v;
  const days = daysBetween(today, g.deadline);
  if (days < 0) return { ...v, overdue: true };
  v.days_left = days;
  v.months_left = Math.max(1, Math.round((days + 1) / 30.44));
  v.per_month = Math.ceil(remaining / v.months_left);
  const start = String(g.created_at || today).slice(0, 10);
  const total = daysBetween(start, g.deadline);
  if (total > 0) {
    const expected = g.target * Math.min(1, Math.max(0, daysBetween(start, today) / total));
    const behind = round2(expected - saved);
    if (behind >= g.target * 0.01) v.behind = behind; // ต่างไม่ถึง 1% ไม่ต้องเตือน
  }
  return v;
}

/** หาเป้าจากคำที่พิมพ์: ชื่อตรง → ขึ้นต้นด้วย → มีคำนี้ (ต้องเจออันเดียว) เฉพาะที่ยังไม่ปิด */
export function findGoal(goals, word) {
  const w = String(word ?? '').trim().toLowerCase();
  const list = goals.filter((g) => !g.archived);
  if (!w) return null;
  const by = (fn) => { const hit = list.filter(fn); return hit.length === 1 ? hit[0] : null; };
  return list.find((g) => g.name.toLowerCase() === w) || by((g) => g.name.toLowerCase().startsWith(w)) || by((g) => g.name.toLowerCase().includes(w));
}
