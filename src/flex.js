// การ์ด Flex Message ของ LINE: ใช้แสดง วันนี้ / สรุป / บิล ให้อ่านง่ายกว่าข้อความยาว
// ทุกฟังก์ชันคืนค่า "bubble" (ส่วน contents ของ flex message)
import { fmt } from './time.js';

const C = {
  text: '#1d232b', muted: '#8a929c', line: '#e5e8ec', bar: '#2f6fde',
  income: '#1f8a5b', expense: '#d0453f', warn: '#c98a00',
  blue: '#2f6fde', purple: '#6a4fd6', red: '#d0453f',
};

const MAX_ROWS = 20; // กันการ์ดยาวเกิน (LINE จำกัดขนาด bubble)

const txt = (text, o = {}) => ({
  type: 'text', text: String(text ?? '').trim() || '-', size: 'sm', color: C.text, ...o,
});
const hbox = (contents, o = {}) => ({ type: 'box', layout: 'horizontal', spacing: 'md', contents, ...o });
const vbox = (contents, o = {}) => ({ type: 'box', layout: 'vertical', contents, ...o });
const sep = (margin = 'lg') => ({ type: 'separator', margin, color: C.line });

/** ปุ่มที่กดแล้วส่งข้อความแทนผู้ใช้ */
export const msgButton = (label, text, style = 'secondary') => ({
  type: 'button', style, height: 'sm', ...(style === 'primary' ? { color: C.blue } : {}),
  action: { type: 'message', label, text },
});
/** ปุ่มเปิดหน้าเว็บ (เปิดในเบราว์เซอร์ของเครื่อง เพราะหน้าเว็บต้องล็อกอิน) */
export const uriButton = (label, url) => ({
  type: 'button', style: 'link', height: 'sm',
  action: { type: 'uri', label, uri: `${url.replace(/\/+$/, '')}/?openExternalBrowser=1` },
});

function bubble({ title, subtitle, color, body, footer = [] }) {
  return {
    type: 'bubble',
    size: 'mega',
    header: vbox(
      [
        txt(title, { color: '#ffffff', weight: 'bold', size: 'lg' }),
        ...(subtitle ? [txt(subtitle, { color: '#ffffffcc', size: 'xs', margin: 'xs' })] : []),
      ],
      { backgroundColor: color, paddingAll: '16px' }
    ),
    body: vbox(body, { spacing: 'sm', paddingAll: '16px' }),
    ...(footer.length ? { footer: vbox(footer, { spacing: 'sm', paddingAll: '12px' }) } : {}),
  };
}

/** แถว "ชื่อ ....... จำนวน" */
function moneyRow(left, amount, { color = C.text, bold = false, sub, size = 'sm' } = {}) {
  const leftBox = sub
    ? vbox([txt(left, { size, wrap: false }), txt(sub, { size: 'xxs', color: C.muted })], { flex: 6 })
    : txt(left, { size, flex: 6, wrap: false });
  return hbox([leftBox, txt(amount, { size, flex: 4, align: 'end', color, weight: bold ? 'bold' : 'regular', gravity: 'center' })]);
}

const signed = (t) => `${t.type === 'income' ? '+' : '-'}${fmt(t.amount)}`;

/**
 * รายการวันนี้
 * @param {{ dateLabel: string, txs: object[], icon: (cat:string)=>string, totalExpense: number, totalIncome: number }} p
 */
export function todayBubble({ dateLabel, txs, icon, totalExpense, totalIncome, title = '📅 วันนี้' }) {
  const rows = txs.slice(-MAX_ROWS).map((t) =>
    moneyRow(`${icon(t.category)} ${t.note || t.category}`, signed(t), {
      color: t.type === 'income' ? C.income : C.text,
      sub: t.category,
    })
  );
  const hidden = txs.length - rows.length;
  return bubble({
    title,
    subtitle: `${dateLabel} · ${txs.length} รายการ`,
    color: C.blue,
    body: [
      ...(hidden > 0 ? [txt(`…และก่อนหน้าอีก ${hidden} รายการ`, { size: 'xs', color: C.muted })] : []),
      ...rows,
      sep(),
      moneyRow('รวมจ่าย', `${fmt(totalExpense)} บาท`, { color: C.expense, bold: true, size: 'md' }),
      ...(totalIncome ? [moneyRow('รายรับ', `+${fmt(totalIncome)} บาท`, { color: C.income })] : []),
    ],
    footer: [msgButton('✏️ แก้ไข / ลบรายการ', 'แก้')],
  });
}

/**
 * สรุปรายเดือน
 * @param {{ title: string, s: object, icon: (cat:string)=>string, webUrl?: string, isCurrent: boolean }} p
 */
export function summaryBubble({ title, s, icon, webUrl, isCurrent }) {
  const cats = s.byCategory.slice(0, 8).flatMap((c, i) => {
    const pct = s.expense ? Math.round((c.total / s.expense) * 100) : 0;
    return [
      hbox(
        [
          txt(`${icon(c.category)} ${c.category}`, { flex: 6 }),
          txt(`${fmt(c.total)} · ${pct}%`, { flex: 4, align: 'end', size: 'xs', color: C.muted, gravity: 'center' }),
        ],
        { margin: i ? 'md' : 'lg' }
      ),
      vbox(
        [vbox([], { width: `${Math.max(2, pct)}%`, height: '6px', backgroundColor: C.bar, cornerRadius: '3px' })],
        { height: '6px', backgroundColor: C.line, cornerRadius: '3px', margin: 'xs' }
      ),
    ];
  });
  const footer = [isCurrent ? msgButton('ดูเดือนที่แล้ว', 'สรุปเดือนที่แล้ว') : msgButton('ดูเดือนนี้', 'สรุป')];
  if (webUrl) footer.push(uriButton('🌐 ดูละเอียดในหน้าเว็บ', webUrl));
  return bubble({
    title: '📊 สรุป',
    subtitle: title,
    color: C.purple,
    body: [
      moneyRow('รายรับ', fmt(s.income), { color: C.income }),
      moneyRow('รายจ่าย', fmt(s.expense), { color: C.expense }),
      sep('md'),
      moneyRow('คงเหลือ', `${s.balance < 0 ? '-' : ''}${fmt(Math.abs(s.balance))} บาท`, {
        color: s.balance < 0 ? C.expense : C.income, bold: true, size: 'md',
      }),
      ...(cats.length ? [sep(), txt('รายจ่ายแยกตามหมวด', { size: 'xs', color: C.muted, margin: 'lg' }), ...cats] : []),
    ],
    footer,
  });
}

/**
 * บิล (🔔 เตือนแล้วรอกดจ่าย) + รายการประจำ (🤖 จดให้เอง) ในการ์ดเดียว
 * @param {{ bills: object[], unpaidTotal: number, auto?: { name: string, amount: number, type: string, active: boolean, status: string }[] }} p
 *   bills ผ่าน billStatus() แล้ว · auto = รายการประจำที่ bot.js เตรียมป้ายสถานะไว้แล้ว
 */
export function billsBubble({ bills, unpaidTotal, auto = [] }) {
  const status = (b) => {
    // บิลที่ไม่ใช่ของเดือนนี้ (รายปี / ทุก N เดือน): บอกวันครบกำหนดรอบถัดไป
    if (b.this_month === false) return [b.paid ? '✅ จ่ายล่วงหน้าแล้ว' : `ครบ ${b.due_label}`, C.muted];
    if (b.paid) return ['✅ จ่ายแล้ว', C.income];
    if (b.daysLeft < 0) return [`เลยกำหนด ${-b.daysLeft} วัน`, C.expense];
    if (b.daysLeft === 0) return ['ครบกำหนดวันนี้', C.expense];
    if (b.daysLeft <= 3) return [`อีก ${b.daysLeft} วัน`, C.warn];
    return [`วันที่ ${b.dueDay}`, C.muted];
  };
  const head = (text, first) => txt(text, { size: 'xs', color: C.muted, weight: 'bold', ...(first ? {} : { margin: 'xl' }) });
  const shownBills = bills.slice(0, MAX_ROWS);
  const billRows = shownBills.map((b) => {
    const [label, color] = status(b);
    return hbox([
      vbox([txt(b.name, { weight: 'bold', wrap: false }), txt(`${b.variable ? '~' : ''}${fmt(b.amount)} บาท`, { size: 'xxs', color: C.muted })], { flex: 6 }),
      txt(label, { flex: 4, align: 'end', size: 'xs', color, gravity: 'center', weight: b.paid ? 'regular' : 'bold' }),
    ], { margin: 'md' });
  });
  const autoRows = auto.slice(0, Math.max(0, MAX_ROWS - shownBills.length)).map((r) => hbox([
    vbox([
      txt(r.name, { weight: 'bold', wrap: false, color: r.active ? C.text : C.muted }),
      txt(`${r.type === 'income' ? '+' : ''}${fmt(r.amount)} บาท`, { size: 'xxs', color: r.type === 'income' ? C.income : C.muted }),
    ], { flex: 6 }),
    txt(r.status || '-', { flex: 4, align: 'end', size: 'xs', color: C.muted, gravity: 'center' }),
  ], { margin: 'md' }));

  const body = [];
  if (billRows.length) {
    body.push(
      head('🔔 เตือนแล้วรอกดจ่าย', true),
      ...billRows,
      sep(),
      moneyRow('ยังไม่จ่ายรวม', `${fmt(unpaidTotal)} บาท`, { color: unpaidTotal ? C.expense : C.income, bold: true, size: 'md' }),
    );
  }
  if (autoRows.length) body.push(head('🤖 จดให้เอง ไม่ต้องกด', !billRows.length), ...autoRows);
  if (!body.length) body.push(txt('ไม่มีบิลที่ต้องจ่ายแล้ว', { color: C.muted }));

  const unpaid = bills.filter((b) => !b.paid && b.this_month !== false).length;
  const subtitle = [
    bills.length ? (unpaid ? `ค้างจ่าย ${unpaid} บิล กด 💸 ด้านล่าง` : `${bills.length} บิล`) : '',
    auto.length ? `จดให้เอง ${auto.filter((r) => r.active).length} รายการ` : '',
  ].filter(Boolean).join(' · ');
  return bubble({ title: '🧾 บิล & รายการประจำ', subtitle, color: C.red, body });
}
