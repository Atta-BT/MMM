// งบประมาณ: ข้อความเตือนเมื่อบันทึกรายจ่ายแล้วใช้ถึง 80% / 100% ของงบ
// ใช้ตอบกลับทันที (LINE reply / หน้าเว็บ) ไม่ส่ง push
import * as repo from './db.js';
import { now, fmt, thaiDate } from './time.js';

const WARN_PCT = 80;

/** "เดือนนี้" หรือ "เดือน พ.ย." */
const monthWord = (month) => (month === now().month ? 'เดือนนี้' : `เดือน ${thaiDate(month, { month: 'short' })}`);

/** ข้อความเตือนของงบหนึ่งก้อน: before/after = ยอดใช้ก่อน/หลังบันทึก คืน null ถ้าไม่ต้องเตือน */
function alertFor(name, month, amount, before, after) {
  if (after <= before) return null;
  const when = monthWord(month);
  if (after > amount) {
    // เกินงบ: บอกทุกครั้งที่จดเพิ่มในงบนี้ (ตอบกลับไม่เสียโควตา)
    return `🔴 ${name}${when}เกินงบแล้ว ${fmt(Math.round((after - amount) * 100) / 100)} บาท (ใช้ ${fmt(after)} จากงบ ${fmt(amount)})`;
  }
  if (after === amount) return `🔴 ${name}${when}ใช้ครบงบ ${fmt(amount)} บาทแล้ว`;
  const pct = (v) => (v / amount) * 100;
  if (pct(before) < WARN_PCT && pct(after) >= WARN_PCT) {
    return `⚠️ ${name}${when}ใช้ไป ${Math.floor(pct(after))}% ของงบ (เหลือ ${fmt(Math.round((amount - after) * 100) / 100)} บาท)`;
  }
  return null;
}

/**
 * ข้อความเตือนงบหลังบันทึกรายการ txs (รายการที่เพิ่งบันทึก ดูเฉพาะรายจ่าย)
 * คืน array ของข้อความ (ว่าง = ไม่มีอะไรต้องเตือน)
 */
export function budgetAlerts(userId, txs) {
  const expenses = (txs || []).filter((t) => t && t.type === 'expense');
  if (!expenses.length) return [];
  const budgets = repo.listBudgets(userId);
  if (!budgets.length) return [];

  const alerts = [];
  const months = [...new Set(expenses.map((t) => t.date.slice(0, 7)))].sort();
  for (const month of months) {
    const inMonth = expenses.filter((t) => t.date.startsWith(month));
    const status = repo.budgetStatus(userId, month);
    for (const b of status.items) {
      const added = inMonth.filter((t) => t.category === b.category).reduce((s, t) => s + t.amount, 0);
      if (!added) continue;
      const a = alertFor(b.category, month, b.amount, b.spent - added, b.spent);
      if (a) alerts.push(a);
    }
    if (status.total) {
      const added = inMonth.reduce((s, t) => s + t.amount, 0);
      const a = alertFor('รายจ่ายรวม', month, status.total.amount, status.total.spent - added, status.total.spent);
      if (a) alerts.push(a);
    }
  }
  return alerts;
}
