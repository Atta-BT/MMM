// เวลาทั้งหมดในระบบคิดตามโซนเวลานี้ (ค่าเริ่มต้น: กรุงเทพฯ)
export const APP_TZ = process.env.APP_TZ || 'Asia/Bangkok';

/** คืนค่าวันเวลาปัจจุบันตามโซนเวลาของแอป */
export function now(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const s = d.toLocaleString('sv-SE', { timeZone: APP_TZ }); // "2026-12-02 09:39:00"
  const [date, time] = s.split(' ');
  return {
    date,                       // YYYY-MM-DD
    time,                       // HH:MM:SS
    month: date.slice(0, 7),    // YYYY-MM
    day: Number(date.slice(8, 10)),
    hour: Number(time.slice(0, 2)),
    weekday: weekday(date),     // 0 = อาทิตย์ … 1 = จันทร์ … 6 = เสาร์
    stamp: s,
  };
}

/** วันในสัปดาห์ของวันที่ YYYY-MM-DD (0 = อาทิตย์) คิดจากปฏิทิน ไม่ขึ้นกับโซนเวลาเครื่อง */
export function weekday(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** บวก/ลบวันจากวันที่ YYYY-MM-DD */
export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** เลื่อนเดือน: addMonths("2026-01", -1) → "2025-12" */
export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

export function prevMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** "2026-12" -> "ธันวาคม 2569" */
export function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('th-TH', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

export const fmt = (n) =>
  Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
