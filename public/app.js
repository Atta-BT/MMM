const TZ = 'Asia/Bangkok';
// ไอคอนหมวดได้จาก GET /api/categories (ข้อมูลหมวดอยู่ที่ src/categories.js ที่เดียว)
let ICON = {};
const icon = (cat) => ICON[cat] || '📌';
const $ = (s) => document.querySelector(s);
const fmt = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const todayStr = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
const thisMonth = () => todayStr().slice(0, 7);
const sumExpense = (list) => list.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);

let month = thisMonth();
let me = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    location.replace('/login');
    throw new Error('ต้องเข้าสู่ระบบใหม่');
  }
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function monthName(mo) {
  const [y, m] = mo.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('th-TH', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function dayName(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// ================= หน้า (เปลี่ยนด้วย #hash เพื่อให้ปุ่มย้อนกลับของมือถือใช้ได้) =================
const VIEWS = {
  home:    { title: '💰 เงินของฉัน', load: loadHome },
  add:     { title: '➕ จดรายการ', load: loadToday },
  tx:      { title: '📋 รายการ', load: loadTx, month: true },
  summary: { title: '📊 สรุป', load: loadSummary, month: true },
  bills:   { title: '🧾 บิลรายเดือน', load: loadBills },
  account: { title: '👤 บัญชีของฉัน', load: async () => renderAccount() },
  users:   { title: '👥 จัดการผู้ใช้', load: loadUsers, admin: true },
};
let current = 'home';
const NO_FAB = ['add', 'account', 'users']; // หน้าที่ไม่แสดงปุ่มลอย +

function route() {
  let v = location.hash.slice(1) || 'home';
  if (!VIEWS[v] || (VIEWS[v].admin && !me?.is_admin)) v = 'home';
  current = v;
  for (const id of Object.keys(VIEWS)) $('#view-' + id).hidden = id !== v;
  $('#title').textContent = VIEWS[v].title;
  $('#back').hidden = v === 'home';
  $('#fab').hidden = NO_FAB.includes(v);
  $('#who').hidden = v !== 'home';
  $('#monthNav').hidden = !VIEWS[v].month;
  $('#loadMsg').hidden = true;
  window.scrollTo(0, 0);
  refresh();
  if (v === 'add') setTimeout(() => $('#quickText').focus(), 50);
}

async function refresh() {
  $('#monthLabel').textContent = monthName(month);
  try {
    await VIEWS[current].load();
  } catch (e) {
    $('#loadMsg').hidden = false;
    $('#loadMsg').textContent = 'โหลดข้อมูลไม่สำเร็จ: ' + e.message;
  }
}

function goHome() {
  // ถ้าเข้ามาจากหน้าเมนู ให้ย้อนประวัติ (ปุ่ม back ของมือถือจะไม่วนกลับมาหน้านี้)
  if (history.state?.fromHome) history.back();
  else location.hash = '';
}

window.addEventListener('hashchange', route);
$('#back').onclick = goHome;
// ปุ่มลอย + : กดย้อนกลับแล้วกลับมาหน้าเดิม (เช่น หน้ารายการ)
$('#fab').addEventListener('click', (ev) => {
  ev.preventDefault();
  history.pushState({ fromHome: true }, '', '#add');
  route();
});
document.querySelectorAll('.tile').forEach((a) => a.addEventListener('click', (ev) => {
  ev.preventDefault();
  history.pushState({ fromHome: true }, '', a.getAttribute('href'));
  route();
}));

function shiftMonth(delta) {
  const [y, m] = month.split('-').map(Number);
  month = new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
  refresh();
}
$('#prev').onclick = () => shiftMonth(-1);
$('#next').onclick = () => shiftMonth(1);

// ================= หน้าแรก =================
async function loadHome() {
  const cur = thisMonth();
  const today = todayStr();
  const [s, txs, bills, users] = await Promise.all([
    api(`/api/summary?month=${cur}`),
    api(`/api/transactions?month=${cur}`),
    api('/api/bills'),
    me?.is_admin ? api('/api/users') : null,
  ]);

  $('#hMonth').textContent = monthName(cur);
  $('#hBalance').textContent = (s.balance < 0 ? '-' : '') + fmt(Math.abs(s.balance)) + ' ฿';
  $('#hIncome').textContent = fmt(s.income);
  $('#hExpense').textContent = fmt(s.expense);
  const todayTx = txs.filter((t) => t.date === today);
  $('#hToday').textContent = fmt(sumExpense(todayTx));

  $('#tTx').textContent = todayTx.length ? `วันนี้ ${todayTx.length} รายการ` : 'วันนี้ยังไม่มีรายการ';

  const top = s.byCategory[0];
  $('#tSummary').textContent = top ? `จ่ายมากสุด ${icon(top.category)} ${top.category}` : 'ยังไม่มีรายจ่ายเดือนนี้';

  const unpaid = bills.filter((b) => !b.paid);
  const late = unpaid.filter((b) => b.daysLeft <= 0);
  const soon = unpaid.filter((b) => b.daysLeft > 0 && b.daysLeft <= 3);
  const tb = $('#tBills');
  tb.className = late.length ? 'late' : soon.length ? 'warn' : '';
  if (!bills.length) tb.textContent = 'ยังไม่มีบิล';
  else if (late.length) tb.textContent = `ถึงกำหนดแล้ว ${late.length} บิล`;
  else if (soon.length) tb.textContent = `ใกล้ครบกำหนด ${soon.length} บิล`;
  else if (unpaid.length) tb.textContent = `ยังไม่จ่าย ${unpaid.length} บิล`;
  else tb.textContent = 'จ่ายครบแล้ว ✓';
  const due = late.length + soon.length;
  $('#tBillsDot').hidden = !due;
  $('#tBillsDot').textContent = due;

  if (me) $('#tAccount').textContent = me.line_linked ? '✅ เชื่อม LINE แล้ว' : 'ยังไม่ได้เชื่อม LINE';
  if (users) $('#tUsers').textContent = `ผู้ใช้ ${users.length} คน`;
}

// ================= แสดงรายการ =================
let txById = new Map();

function txRow(t) {
  txById.set(String(t.id), t);
  return `<div class="tx" data-edit="${t.id}" role="button" tabindex="0" title="แตะเพื่อแก้ไขหรือลบ">
    <div>${icon(t.category)}</div>
    <div><div class="note">${esc(t.note || t.category)}</div><div class="cat">${esc(t.category)}${t.source === 'line' ? ' · LINE' : t.source === 'bill' ? ' · บิล' : t.source === 'slip' ? ' · สลิป' : ''}</div></div>
    <div class="amt ${t.type}">${t.type === 'income' ? '+' : '-'}${fmt(t.amount)}</div>
    <button class="ghost edit" data-edit="${t.id}" title="แก้ไข" aria-label="แก้ไข">✎</button>
  </div>`;
}

async function loadToday() {
  const today = todayStr();
  const txs = (await api(`/api/transactions?month=${today.slice(0, 7)}`)).filter((t) => t.date === today);
  $('#todayTotal').textContent = txs.length ? `จ่ายไป ${fmt(sumExpense(txs))} บาท` : '';
  $('#todayList').innerHTML = txs.length ? txs.map(txRow).join('') : '<div class="empty">วันนี้ยังไม่มีรายการ</div>';
}

// ---------- ค้นหาและกรอง ----------
const PAGE = 50;
const txState = { items: [], total: null, seq: 0 };

function monthsAgo(mo, n) {
  const [y, m] = mo.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
}

/** query string ของตัวกรองปัจจุบัน (ใช้ทั้งรายการและ CSV) */
function txQuery() {
  const p = new URLSearchParams();
  const range = $('#fRange').value;
  const cur = thisMonth();
  if (range === 'month') p.set('month', month);
  else if (range === '3m') p.set('from', `${monthsAgo(cur, 2)}-01`);
  else if (range === 'year') { p.set('from', `${cur.slice(0, 4)}-01-01`); p.set('to', `${cur.slice(0, 4)}-12-31`); }
  else if (range === 'custom') {
    if ($('#fFrom').value) p.set('from', $('#fFrom').value);
    if ($('#fTo').value) p.set('to', $('#fTo').value);
    if (!p.has('from') && !p.has('to')) p.set('all', '1');
  } else p.set('all', '1');
  const q = $('#fQ').value.trim();
  if (q) p.set('q', q);
  if ($('#fType').value) p.set('type', $('#fType').value);
  if ($('#fCat').value) p.set('category', $('#fCat').value);
  return p;
}

const filtersActive = () =>
  !!($('#fQ').value.trim() || $('#fType').value || $('#fCat').value || $('#fRange').value !== 'month');

/** หัววัน: ปีอื่นใส่ปีด้วย (ตอนดูหลายเดือน/ทั้งหมด) */
function dayHead(date) {
  const name = dayName(date);
  return date.slice(0, 4) === thisMonth().slice(0, 4) ? name : `${name} ${Number(date.slice(0, 4)) + 543}`;
}

function renderTx() {
  const { items, total } = txState;
  $('#txCount').textContent = total ? `${fmt(total.count)} รายการ` : 'รายการ';
  $('#fTotals').innerHTML = total && total.count
    ? [total.expense ? `<span class="expense">จ่าย ${fmt(total.expense)}</span>` : '',
       total.income ? `<span class="income">รับ ${fmt(total.income)}</span>` : ''].filter(Boolean).join(' · ')
    : '';
  $('#fClear').hidden = !filtersActive();
  $('#txMore').hidden = !(total && items.length < total.count);
  $('#txMore').textContent = total ? `โหลดเพิ่ม (เหลืออีก ${fmt(total.count - items.length)} รายการ)` : 'โหลดเพิ่ม';

  const el = $('#txList');
  if (!items.length) {
    el.innerHTML = `<div class="empty">${filtersActive() ? 'ไม่พบรายการที่ตรงกับตัวกรอง' : 'ยังไม่มีรายการในเดือนนี้'}</div>`;
    return;
  }
  const groups = {};
  for (const t of items) (groups[t.date] ||= []).push(t);
  el.innerHTML = Object.entries(groups).map(([date, txs]) => {
    const exp = sumExpense(txs);
    return `<div class="day-group">
      <div class="day-head"><span>${dayHead(date)}</span><span>${exp ? 'จ่าย ' + fmt(exp) : ''}</span></div>
      ${txs.map(txRow).join('')}
    </div>`;
  }).join('');
}

/** โหลดหน้าแรกใหม่ (more = true → ต่อท้ายหน้าถัดไป) คำขอเก่าที่ตอบกลับช้ากว่าจะถูกทิ้ง */
async function loadTx(more = false) {
  const range = $('#fRange').value;
  $('#monthNav').hidden = range !== 'month';
  $('#fCustom').hidden = range !== 'custom';
  const p = txQuery();
  $('#exportLink').href = `/api/export.csv?${p}`;
  p.set('limit', PAGE);
  p.set('offset', more ? txState.items.length : 0);
  const seq = ++txState.seq;
  const r = await api(`/api/transactions?${p}`);
  if (seq !== txState.seq) return;
  txState.items = more ? [...txState.items, ...r.items] : r.items;
  txState.total = { count: r.count, income: r.income, expense: r.expense };
  renderTx();
}

let searchTimer;
$('#fQ').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refresh, 300);
});
for (const id of ['#fRange', '#fType', '#fCat', '#fFrom', '#fTo']) $(id).addEventListener('change', refresh);
$('#fClear').onclick = () => {
  $('#fQ').value = '';
  $('#fType').value = '';
  $('#fCat').value = '';
  $('#fRange').value = 'month';
  refresh();
};
$('#txMore').onclick = async () => {
  const btn = $('#txMore');
  btn.disabled = true;
  try { await loadTx(true); } catch (e) { alert('โหลดไม่สำเร็จ: ' + e.message); } finally { btn.disabled = false; }
};

// ================= สรุป =================
async function loadSummary() {
  const s = await api(`/api/summary?month=${month}`);
  $('#sIncome').textContent = fmt(s.income);
  $('#sExpense').textContent = fmt(s.expense);
  const b = $('#sBalance');
  b.textContent = fmt(s.balance);
  b.className = 'value ' + (s.balance >= 0 ? 'income' : 'expense');

  const cats = $('#cats');
  if (!s.byCategory.length) { cats.innerHTML = '<div class="empty">ยังไม่มีรายจ่าย</div>'; }
  else {
    const max = s.byCategory[0].total;
    cats.innerHTML = s.byCategory.map((c) => `
      <div class="cat-row">
        <div>${icon(c.category)} ${esc(c.category)}</div>
        <div class="track"><div class="fill" style="width:${(c.total / max * 100).toFixed(1)}%"></div></div>
        <div class="amt">${fmt(c.total)}</div>
      </div>`).join('');
  }

  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDay = Object.fromEntries(s.daily.map((d) => [Number(d.date.slice(8)), d.total]));
  const max = Math.max(1, ...Object.values(byDay));
  const today = todayStr();
  let html = '';
  for (let d = 1; d <= days; d++) {
    const v = byDay[d] || 0;
    const dateStr = `${month}-${String(d).padStart(2, '0')}`;
    const cls = [v ? '' : 'zero', dateStr === today ? 'today' : ''].join(' ');
    html += `<div class="${cls}" style="height:${v ? Math.max(3, v / max * 100) : 1}%" title="${d}: ${fmt(v)} บาท"></div>`;
  }
  $('#daily').innerHTML = html;
  $('#dailyMid').textContent = Math.ceil(days / 2);
  $('#dailyEnd').textContent = days;

  const isCurrent = month === today.slice(0, 7);
  const passed = isCurrent ? Number(today.slice(8)) : days;
  $('#dailyAvg').textContent = s.expense ? `เฉลี่ยวันละ ${fmt(s.expense / passed)} บาท` : '';
}

// ================= บิล =================
async function loadBills() {
  const bills = await api('/api/bills');
  const el = $('#bills');
  if (!bills.length) { el.innerHTML = '<div class="empty">ยังไม่มีบิล เพิ่มด้านล่างได้เลย</div>'; return; }
  el.innerHTML = bills.map((b) => {
    let badge;
    if (b.paid) badge = '<span class="badge paid">จ่ายแล้ว</span>';
    else if (b.daysLeft < 0) badge = `<span class="badge late">เลยกำหนด ${-b.daysLeft} วัน</span>`;
    else if (b.daysLeft === 0) badge = '<span class="badge late">วันนี้</span>';
    else if (b.daysLeft <= 3) badge = `<span class="badge soon">อีก ${b.daysLeft} วัน</span>`;
    else badge = `<span class="badge">วันที่ ${b.dueDay}</span>`;
    return `<div class="bill">
      <div><b>${esc(b.name)}</b> <span class="small muted">· ${fmt(b.amount)} บาท</span></div>
      ${badge}
      ${b.paid ? '<span></span>' : `<button data-pay="${b.id}" data-amount="${b.amount}">💸 จ่าย</button>`}
      <button class="ghost" data-delbill="${b.id}" title="ลบบิล" aria-label="ลบบิล">✕</button>
    </div>`;
  }).join('');
}

// ================= ฟอร์มจดรายการ =================
$('#quickDate').value = todayStr();

$('#examples').onclick = (ev) => {
  if (ev.target.tagName !== 'BUTTON') return;
  $('#quickText').value = ev.target.textContent;
  $('#quickText').focus();
};

$('#quickForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#quickMsg');
  const date = $('#quickDate').value;
  try {
    const tx = await api('/api/quick', {
      method: 'POST',
      body: JSON.stringify({ text: $('#quickText').value, date: date !== todayStr() ? date : undefined }),
    });
    msg.className = 'msg ok';
    msg.textContent = `✅ บันทึกแล้ว: ${tx.note || tx.category} ${fmt(tx.amount)} บาท (${tx.category})${tx.date !== todayStr() ? ' · ' + dayName(tx.date) : ''}`;
    $('#quickText').value = '';
    $('#quickText').focus();
    loadToday();
  } catch (e) {
    msg.className = 'msg err';
    msg.textContent = e.message;
  }
};

$('#billForm').onsubmit = async (ev) => {
  ev.preventDefault();
  try {
    await api('/api/bills', {
      method: 'POST',
      body: JSON.stringify({ name: $('#billName').value, amount: Number($('#billAmount').value), due_day: Number($('#billDay').value) }),
    });
    ev.target.reset();
    refresh();
  } catch (e) { alert(e.message); }
};

// ================= ปุ่มในรายการ =================
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button, .tx[data-edit]');
  if (!t || t.closest('dialog')) return; // ปุ่มใน modal มีตัวจัดการของตัวเอง
  try {
    if (t.dataset.edit) {
      openEdit(txById.get(t.dataset.edit));
    } else if (t.dataset.pay) {
      const amt = prompt('ยอดที่จ่ายจริง (บาท)', t.dataset.amount);
      if (amt === null) return;
      await api(`/api/bills/${t.dataset.pay}/pay`, { method: 'POST', body: JSON.stringify({ amount: Number(amt) }) });
      refresh();
    } else if (t.dataset.delbill) {
      if (!confirm('ลบบิลนี้? (รายการที่จ่ายไปแล้วจะยังอยู่)')) return;
      await api(`/api/bills/${t.dataset.delbill}`, { method: 'DELETE' });
      refresh();
    } else if ('unlinkme' in t.dataset) {
      if (!confirm('ยกเลิกการเชื่อม LINE? (จดผ่าน LINE ไม่ได้จนกว่าจะเชื่อมใหม่)')) return;
      me = await api('/api/me/line', { method: 'DELETE' });
      renderAccount();
    } else if (t.dataset.renameuser) {
      const name = prompt('ชื่อที่แสดงใหม่', t.dataset.name);
      if (name === null || !name.trim()) return;
      await api(`/api/users/${t.dataset.renameuser}`, { method: 'PATCH', body: JSON.stringify({ name }) });
      if (Number(t.dataset.renameuser) === me.id) { me = await api('/api/me'); renderAccount(); }
      loadUsers();
    } else if (t.dataset.resetpw) {
      const pw = prompt('ตั้งรหัสผ่านใหม่ให้ผู้ใช้นี้ (8 ตัวขึ้นไป)', randomPassword());
      if (pw === null) return;
      await api(`/api/users/${t.dataset.resetpw}/password`, { method: 'POST', body: JSON.stringify({ password: pw }) });
      alert('เปลี่ยนรหัสผ่านแล้ว: ' + pw + '\nทุกเครื่องที่ผู้ใช้นี้ล็อกอินไว้จะต้องเข้าสู่ระบบใหม่');
    } else if (t.dataset.newcode) {
      await api(`/api/users/${t.dataset.newcode}/link-code`, { method: 'POST' });
      loadUsers();
    } else if (t.dataset.unlink) {
      if (!confirm('ยกเลิกการเชื่อม LINE ของผู้ใช้นี้?')) return;
      await api(`/api/users/${t.dataset.unlink}/line`, { method: 'DELETE' });
      if (Number(t.dataset.unlink) === me.id) me = await api('/api/me');
      loadUsers();
    } else if (t.dataset.deluser) {
      if (!confirm(`ลบผู้ใช้ "${t.dataset.name}"?\n\nรายการและบิลทั้งหมดของเขาจะถูกลบด้วย และกู้คืนไม่ได้`)) return;
      await api(`/api/users/${t.dataset.deluser}`, { method: 'DELETE' });
      loadUsers();
    }
  } catch (e) { alert(e.message); }
});

// ================= แก้ไขรายการ =================
let editing = null;

async function loadCategories() {
  const cats = await api('/api/categories'); // [{ name, icon, type }]
  ICON = Object.fromEntries(cats.map((c) => [c.name, c.icon]));
  $('#catList').innerHTML = cats.map((c) => `<option value="${esc(c.name)}">`).join('');
  const sel = $('#fCat');
  const keep = sel.value;
  sel.innerHTML = '<option value="">ทุกหมวด</option>' +
    cats.map((c) => `<option value="${esc(c.name)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('');
  sel.value = keep;
}

function openEdit(tx) {
  if (!tx) return;
  editing = tx;
  $('#eType').value = tx.type;
  $('#eAmount').value = tx.amount;
  $('#eNote').value = tx.note;
  $('#eCategory').value = tx.category;
  $('#eDate').value = tx.date;
  $('#editInfo').textContent = editInfo(tx);
  $('#editMsg').textContent = '';
  $('#editDlg').showModal();
  $('#eAmount').focus();
}

$('#editCancel').onclick = () => $('#editDlg').close();

const SOURCE_NAME = { web: 'หน้าเว็บ', line: 'LINE', bill: 'จ่ายบิล', slip: 'สลิป' };
/** "จดจาก LINE · 2 ธ.ค. 15:01 · แก้ไขล่าสุด 2 ธ.ค. 15:30" (เวลาในฐานข้อมูลเป็นเวลาไทยอยู่แล้ว) */
function editInfo(tx) {
  const when = (stamp) => `${dayName(stamp.slice(0, 10)).replace(/^\S+\s/, '')} ${stamp.slice(11, 16)}`;
  return [
    `จดจาก${SOURCE_NAME[tx.source] || tx.source}`,
    tx.created_at && when(tx.created_at),
    tx.updated_at && `แก้ไขล่าสุด ${when(tx.updated_at)}`,
  ].filter(Boolean).join(' · ');
}

$('#editDelete').onclick = async () => {
  const name = editing.note || editing.category;
  if (!confirm(`ลบ "${name}" ${fmt(editing.amount)} บาท?

ลบแล้วกู้คืนไม่ได้`)) return;
  try {
    await api(`/api/transactions/${editing.id}`, { method: 'DELETE' });
    $('#editDlg').close();
    refresh();
  } catch (e) {
    $('#editMsg').textContent = e.message;
  }
};

// แป้นพิมพ์: Enter / Space บนแถวรายการ = เปิดแก้ไข
document.addEventListener('keydown', (ev) => {
  const row = ev.target.closest?.('.tx[data-edit]');
  if (!row || ev.target !== row || (ev.key !== 'Enter' && ev.key !== ' ')) return;
  ev.preventDefault();
  openEdit(txById.get(row.dataset.edit));
});

$('#editForm').onsubmit = async (ev) => {
  ev.preventDefault();
  try {
    const tx = await api(`/api/transactions/${editing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        type: $('#eType').value,
        amount: Number($('#eAmount').value),
        note: $('#eNote').value,
        category: $('#eCategory').value,
        date: $('#eDate').value,
      }),
    });
    $('#editDlg').close();
    if (VIEWS[current].month) month = tx.date.slice(0, 7);
    refresh();
    loadCategories().catch(() => {});
  } catch (e) {
    $('#editMsg').textContent = e.message;
  }
};

// ================= บัญชีและผู้ใช้ =================
function randomPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = crypto.getRandomValues(new Uint32Array(10));
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

const hh = (h) => `${String(h).padStart(2, '0')}:00 น.`;

function renderAccount() {
  $('#who').textContent = `👤 ${me.name}`;
  $('#meName').value = me.name;
  renderSettings();
  renderSessions();
  $('#lineStatus').innerHTML = me.line_linked
    ? `✅ เชื่อม LINE แล้ว <button class="ghost" data-unlinkme>ยกเลิกการเชื่อม</button>`
    : `ยังไม่ได้เชื่อม LINE: เพิ่มเพื่อนบอทใน LINE แล้วพิมพ์ <code>เชื่อม ${esc(me.link_code)}</code>`;
}

function renderSessions() {
  const n = me.sessions || 1;
  $('#sessionInfo').textContent = n > 1
    ? `ตอนนี้เข้าสู่ระบบอยู่ ${n} เครื่อง (รวมเครื่องนี้)`
    : 'ตอนนี้เข้าสู่ระบบอยู่เครื่องนี้เครื่องเดียว';
}

$('#logoutBtn').onclick = async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch {}
  location.replace('/login');
};
$('#logoutAllBtn').onclick = async () => {
  if (!confirm('ออกจากระบบทุกเครื่อง รวมเครื่องนี้ด้วย?\nทุกเครื่องต้องเข้าสู่ระบบใหม่')) return;
  try { await api('/api/logout-all', { method: 'POST' }); } catch {}
  location.replace('/login');
};

function renderSettings() {
  const st = me.settings;
  const def = me.remind_default_hour;
  $('#stHour').innerHTML =
    `<option value="">ค่าเริ่มต้น (${def === null ? 'ไม่ได้ตั้ง' : hh(def)})</option>` +
    Array.from({ length: 24 }, (_, h) => `<option value="${h}">${hh(h)}</option>`).join('');
  $('#stHour').value = st.remind_hour === null ? '' : String(st.remind_hour);
  $('#stBillDays').innerHTML = Array.from({ length: 8 }, (_, d) =>
    `<option value="${d}">${d === 0 ? 'วันครบกำหนด' : `ล่วงหน้า ${d} วัน`}</option>`).join('');
  $('#stBillDays').value = String(st.bill_days_before);
  $('#stEnabled').checked = st.remind_enabled;
  $('#stMonthly').checked = st.monthly_summary;
  $('#stWeekly').checked = st.weekly_summary;
  syncSettingsForm();
}

function syncSettingsForm() {
  $('#remindForm .st-detail').classList.toggle('off', !$('#stEnabled').checked);
  const hints = [];
  if (me.remind_default_hour === null) hints.push('⚠️ ตอนนี้ระบบปิดแจ้งเตือนทั้งหมดอยู่ ค่าที่ตั้งจะใช้เมื่อผู้ดูแลเปิดอีกครั้ง');
  if (!me.line_linked) hints.push('ต้องเชื่อม LINE ก่อนถึงจะได้รับแจ้งเตือน');
  hints.push('แจ้งเตือนวันละไม่เกิน 1 ข้อความ ส่งเฉพาะวันที่มีบิลใกล้ครบกำหนดหรือมีสรุป');
  $('#stHint').textContent = hints.join(' · ');
}
$('#stEnabled').onchange = syncSettingsForm;

$('#remindForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#stMsg');
  const hour = $('#stHour').value;
  try {
    me = await api('/api/me', {
      method: 'PATCH',
      body: JSON.stringify({
        remind_enabled: $('#stEnabled').checked,
        remind_hour: hour === '' ? null : Number(hour),
        bill_days_before: Number($('#stBillDays').value),
        monthly_summary: $('#stMonthly').checked,
        weekly_summary: $('#stWeekly').checked,
      }),
    });
    renderSettings();
    msg.className = 'msg ok';
    msg.textContent = 'บันทึกการตั้งค่าแล้ว';
  } catch (e) {
    msg.className = 'msg err';
    msg.textContent = e.message;
  }
};

$('#nameForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#nameMsg');
  try {
    me = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ name: $('#meName').value }) });
    renderAccount();
    msg.className = 'msg ok';
    msg.textContent = 'เปลี่ยนชื่อแล้ว';
  } catch (e) {
    msg.className = 'msg err';
    msg.textContent = e.message;
  }
};

async function loadUsers() {
  const users = await api('/api/users');
  $('#users').innerHTML = users.map((u) => `
    <div class="user">
      <div>
        <b>${esc(u.name)}</b> <span class="muted small">@${esc(u.username)}${u.is_admin ? ' · ผู้ดูแล' : ''}${u.id === me.id ? ' · คุณ' : ''}</span>
        <div class="muted small">${u.line_linked ? '✅ เชื่อม LINE แล้ว' : `ยังไม่เชื่อม LINE · รหัสเชื่อม <code>${esc(u.link_code)}</code>`}</div>
      </div>
      <div class="actions">
        <button data-renameuser="${u.id}" data-name="${esc(u.name)}">เปลี่ยนชื่อ</button>
        <button data-resetpw="${u.id}">ตั้งรหัสใหม่</button>
        ${u.line_linked ? `<button data-unlink="${u.id}">ยกเลิก LINE</button>` : `<button data-newcode="${u.id}">เปลี่ยนรหัสเชื่อม</button>`}
        ${u.id !== me.id ? `<button class="ghost" data-deluser="${u.id}" data-name="${esc(u.name)}" title="ลบผู้ใช้">✕</button>` : ''}
      </div>
    </div>`).join('');
}

$('#pwForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#pwMsg');
  try {
    await api('/api/me/password', {
      method: 'POST',
      body: JSON.stringify({ current: $('#pwCurrent').value, password: $('#pwNew').value }),
    });
    ev.target.reset();
    msg.className = 'msg ok';
    msg.textContent = 'เปลี่ยนรหัสผ่านแล้ว เครื่องอื่นที่เคยเข้าไว้ต้องเข้าสู่ระบบใหม่';
    me = await api('/api/me');
    renderAccount();
  } catch (e) {
    msg.className = 'msg err';
    msg.textContent = e.message;
  }
};

$('#genPw').onclick = () => { $('#uPassword').value = randomPassword(); };

$('#userForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const password = $('#uPassword').value;
  try {
    const u = await api('/api/users', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#uName').value,
        username: $('#uUsername').value,
        password,
        is_admin: $('#uAdmin').checked,
      }),
    });
    ev.target.reset();
    const notice = $('#userNotice');
    notice.hidden = false;
    notice.textContent =
      `สร้างผู้ใช้ "${u.name}" แล้ว ส่งข้อมูลนี้ให้เขา:\n\n` +
      `หน้าเว็บ: ${location.origin}\n` +
      `ชื่อผู้ใช้: ${u.username}\n` +
      `รหัสผ่าน: ${password}\n\n` +
      `เชื่อม LINE: เพิ่มเพื่อนบอท แล้วพิมพ์ "เชื่อม ${u.link_code}"`;
    loadUsers();
  } catch (e) { alert(e.message); }
};

// ================= เริ่มต้น =================
(async () => {
  try {
    me = await api('/api/me');
    renderAccount();
    $('#tileUsers').hidden = !me.is_admin;
  } catch (e) { console.error(e); }
  // โหลดไอคอนหมวดก่อนแสดงหน้าแรก (ถ้าโหลดไม่ได้ ยังใช้งานได้ แค่ไอคอนเป็น 📌)
  await loadCategories().catch((e) => console.error(e));
  route();
})();
