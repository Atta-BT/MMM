// รายการประจำอัตโนมัติ (เช่น เงินเดือนเข้าทุกวันที่ 25, ค่าผ่อนตัดทุกวันที่ 1)
// ต่างจากบิล: ไม่ต้องกดจ่าย ระบบจดให้เองเมื่อถึงวัน ถ้าระบบปิดอยู่ในวันนั้น เปิดมาจะจดย้อนหลังให้ (ไม่ซ้ำ: ดู recurring_runs)
// ไม่ส่ง LINE push (ประหยัดโควตา) รายการที่จดให้มี source = 'recurring'
import * as repo from './db.js';
import { now, daysInMonth, addMonths } from './time.js';
import { log } from './log.js';

export const MAX_CATCHUP_MONTHS = 24; // ย้อนหลังไม่เกินนี้ (กันสร้างรายการจำนวนมากเกินคาด)
export const MAX_TIMES = 600;
export const MAX_RECURRING = 50;
const CHECK_EVERY_MS = 5 * 60 * 1000;

/** วันที่ครบกำหนดในเดือน (วันที่ 31 ในเดือนที่สั้นกว่า = วันสุดท้ายของเดือน) */
export const dueDate = (month, day) => `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, '0')}`;

/** "ทุกวันที่ 25" / "ทุกสิ้นเดือน" */
export const dayLabel = (day) => (day >= 31 ? 'ทุกสิ้นเดือน' : `ทุกวันที่ ${day}`);

/** ครบจำนวนงวดแล้ว */
export const isEnded = (r) => !!r.times && r.runs >= r.times;

/**
 * วันที่ที่จะจดครั้งถัดไป (อาจเป็นวันนี้หรือก่อนหน้าถ้ายังไม่ได้จด) หรือ null ถ้าหยุดไว้/ครบงวด
 * r ต้องมี runs และ last_month (จาก repo.listRecurring)
 */
export function nextDue(r, n = now()) {
  if (!r.active || isEnded(r)) return null;
  const floor = addMonths(n.month, -MAX_CATCHUP_MONTHS);
  let m = [r.start_date.slice(0, 7), r.last_month ? addMonths(r.last_month, 1) : '', floor].sort().at(-1);
  for (let i = 0; i < 2; i++, m = addMonths(m, 1)) {
    const d = dueDate(m, r.day);
    if (d >= r.start_date) return d;
  }
  return null;
}

/** จดรายการที่ถึงกำหนดแล้วของผู้ใช้คนนี้ (รวมที่ค้างย้อนหลัง) คืนรายการที่สร้าง */
export function runRecurringFor(userId, n = now()) {
  const created = [];
  for (const r of repo.listRecurring(userId)) {
    const first = nextDue(r, n);
    if (!first || first > n.date) continue;
    for (let m = first.slice(0, 7); m <= n.month; m = addMonths(m, 1)) {
      const d = dueDate(m, r.day);
      if (d < r.start_date || d > n.date) continue;
      const tx = repo.runRecurringOnce(userId, r.id, m, d);
      if (tx === null) break; // หยุดไว้ / ครบงวด / ถูกลบระหว่างทำ
      if (tx) created.push(tx);
    }
  }
  return created;
}

/** ทุกผู้ใช้ (เรียกตอนเปิดระบบและทุก 5 นาที) */
export function runAllRecurring(n = now()) {
  let count = 0;
  for (const u of repo.listUsers()) {
    try {
      const made = runRecurringFor(u.id, n);
      if (made.length) {
        count += made.length;
        log.info(`[recurring] จดรายการประจำให้ ${u.username} ${made.length} รายการ`);
      }
    } catch (e) {
      log.error(`[recurring] ${u.username}:`, e);
    }
  }
  return count;
}

export function startRecurring() {
  runAllRecurring();
  setInterval(runAllRecurring, CHECK_EVERY_MS).unref();
}

/** ข้อมูลสำหรับแสดงผล: + วันถัดไป, ครบงวดแล้ว */
export const recurringView = (r, n = now()) => ({ ...r, active: !!r.active, ended: isEnded(r), next_date: nextDue(r, n) });

/** ยอดรายจ่ายประจำที่ยังไม่ได้จดของเดือนปัจจุบัน (ใช้คาดการณ์ยอดสิ้นเดือน) */
export function pendingRecurringExpense(userId, n = now()) {
  return repo
    .listRecurring(userId)
    .filter((r) => r.type === 'expense')
    .reduce((sum, r) => {
      const d = nextDue(r, n);
      return d && d.slice(0, 7) === n.month ? sum + r.amount : sum;
    }, 0);
}
