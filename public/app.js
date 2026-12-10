const TZ = 'Asia/Bangkok';
// ไอคอนหมวดได้จาก GET /api/categories (ข้อมูลหมวดอยู่ที่ src/categories.js ที่เดียว)
let ICON = {};
let CATS = []; // [{ name, icon, type }] จาก /api/categories
const icon = (cat) => ICON[cat] || '📌';
const $ = (s) => document.querySelector(s);
// ภาษาไทย ปฏิทินพุทธ (ปี พ.ศ.) ตัวเลขอารบิก: เขียนไว้ชัดๆ ทุกเบราว์เซอร์จะได้แสดงเหมือนกัน
const TH = 'th-TH-u-ca-buddhist-nu-latn';
const fmt = (n) => Number(n).toLocaleString(TH, { maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const todayStr = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
const thisMonth = () => todayStr().slice(0, 7);
const sumExpense = (list) => list.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);

let month = thisMonth();
let me = null;
let ACCOUNTS = []; // กระเป๋าทั้งหมดพร้อมยอด จาก /api/accounts
let ACC_TYPES = []; // [{ type, label, icon }]
const activeAccounts = () => ACCOUNTS.filter((a) => !a.archived);
const accountById = (id) => ACCOUNTS.find((a) => a.id === id);
const multiAccounts = () => activeAccounts().length > 1; // ใบเดียว = ไม่ต้องให้เลือก/ไม่ต้องแสดง
const money = (v) => (v < 0 ? '-' : '') + fmt(Math.abs(v));

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  } catch {
    throw new Error('เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่ครับ');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    location.replace('/login');
    throw new Error('ต้องเข้าสู่ระบบใหม่');
  }
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// ================= ส่วนประกอบ: แจ้งผล / กล่องถาม / กำลังโหลด / หน้าว่าง / ธีม =================
/** แจ้งผลมุมล่าง หายเอง action = { label, run } เช่น ปุ่ม "เลิกทำ" */
function toast(text, { type = 'ok', action = null, ms } = {}) {
  const box = $('#toasts');
  while (box.children.length >= 3) box.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.setAttribute('role', type === 'err' ? 'alert' : 'status');
  const span = document.createElement('span');
  span.textContent = text;
  el.append(span);
  let timer;
  const close = () => {
    clearTimeout(timer);
    el.classList.add('out');
    setTimeout(() => el.remove(), 200);
  };
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = action.label;
    btn.onclick = async () => {
      close();
      try { await action.run(); } catch (e) { toast(e.message, { type: 'err' }); }
    };
    el.append(btn);
  }
  span.onclick = close; // แตะข้อความเพื่อปิด
  box.append(el);
  timer = setTimeout(close, ms ?? (action ? 5000 : type === 'err' ? 6000 : 3000));
}

const showError = (e) => toast(e.message || String(e), { type: 'err' });

/**
 * กล่องถาม คืน Promise: ตกลง → true (หรือค่าที่พิมพ์ ถ้ามี input) / ยกเลิก → null
 * input = { label, value, type, inputmode, min, step, maxlength, readonly }
 * select = { label, options: [{ value, text }], value } มีช่องเลือกด้วย → ตกลงคืน { value, choice } แทน
 * validate(value) คืนข้อความผิด หรือ '' ถ้าใช้ได้
 */
let askState = null;
function ask({ title, message = '', input = null, select = null, ok = 'ตกลง', cancel = 'ยกเลิก', danger = false, validate = null }) {
  if (askState) askState.resolve(null); // มีกล่องเก่าค้าง ถือว่ายกเลิก
  $('#askTitle').textContent = title;
  $('#askMsg').textContent = message;
  $('#askMsg').hidden = !message;
  $('#askErr').textContent = '';
  $('#askField').hidden = !input;
  const inp = $('#askInput');
  if (input) {
    $('#askLabel').textContent = input.label || '';
    inp.type = input.type || 'text';
    inp.value = input.value ?? '';
    inp.readOnly = !!input.readonly;
    for (const a of ['inputmode', 'min', 'step', 'maxlength']) {
      if (input[a] !== undefined) inp.setAttribute(a, input[a]);
      else inp.removeAttribute(a);
    }
  }
  $('#askSelField').hidden = !select;
  if (select) {
    $('#askSelLabel').textContent = select.label || '';
    $('#askSelect').innerHTML = select.options.map((o) => `<option value="${esc(o.value)}">${esc(o.text)}</option>`).join('');
    $('#askSelect').value = select.value ?? select.options[0]?.value ?? '';
  }
  $('#askOk').textContent = ok;
  $('#askOk').className = danger ? 'danger-fill' : 'primary';
  $('#askCancel').textContent = cancel || '';
  $('#askCancel').hidden = !cancel;
  return new Promise((resolve) => {
    askState = { resolve, input, select, validate };
    $('#askDlg').showModal();
    if (input) { inp.focus(); inp.select(); }
    else (danger && cancel ? $('#askCancel') : $('#askOk')).focus(); // ลบ/ยกเลิก: ปุ่มที่โฟกัสก่อนคือ "ยกเลิก" กด Enter พลาดก็ไม่เสียหาย
  });
}

function finishAsk(value) {
  const st = askState;
  askState = null;
  $('#askDlg').close();
  st?.resolve(value);
}

$('#askForm').onsubmit = (ev) => {
  ev.preventDefault();
  if (!askState) return;
  const value = askState.input ? $('#askInput').value : true;
  const err = askState.validate?.(value);
  if (err) {
    $('#askErr').textContent = err;
    $('#askInput').focus();
    return;
  }
  finishAsk(askState.select ? { value, choice: $('#askSelect').value } : value);
};
$('#askCancel').onclick = () => finishAsk(null);
$('#askDlg').addEventListener('cancel', (ev) => { ev.preventDefault(); finishAsk(null); }); // ปุ่ม Esc / ย้อนกลับ
// กล่องถูกปิดทางอื่น (เช่น เบราว์เซอร์ปิดให้เมื่อกด Esc ซ้ำ) ถือว่ายกเลิก
$('#askDlg').addEventListener('close', () => { if (askState) finishAsk(null); });

const confirmBox = (title, message, { ok = 'ตกลง', danger = false } = {}) =>
  ask({ title, message, ok, danger }).then(Boolean);

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('คัดลอกแล้ว');
  } catch {
    toast('คัดลอกอัตโนมัติไม่ได้ กดค้างที่ข้อความเพื่อคัดลอกเองครับ', { type: 'err' });
  }
}

/** แถวสีเทาระหว่างรอข้อมูล */
const skeleton = (n = 4) =>
  `<div aria-busy="true" aria-label="กำลังโหลด">${'<div class="skel"><span></span><span></span><span></span></div>'.repeat(n)}</div>`;

/** หน้าว่างที่บอกว่าทำอะไรต่อได้ (text/hint/action เป็น HTML ที่เขียนในโค้ด ไม่ใช่ข้อมูลผู้ใช้) */
const emptyState = (text, hint = '', action = '') =>
  `<div class="empty"><div>${text}</div>${hint ? `<div class="small">${hint}</div>` : ''}${action}</div>`;
const ADD_BUTTON = '<a class="btn" href="#add" data-nav>➕ จดรายการ</a>';

// ธีม: system (ตามเครื่อง) / light / dark จำไว้ใน localStorage (theme.js ใช้ตอนเปิดหน้า)
function currentTheme() {
  try { return localStorage.getItem('theme') || 'system'; } catch { return 'system'; }
}
function setTheme(t) {
  if (!['system', 'light', 'dark'].includes(t)) t = 'system';
  try {
    if (t === 'system') localStorage.removeItem('theme');
    else localStorage.setItem('theme', t);
  } catch {}
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  window.applyThemeColor?.(t);
  renderTheme();
}
function renderTheme() {
  const t = currentTheme();
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeSet === t)));
}

/** "YYYY-MM-DD" หรือ "YYYY-MM" -> ข้อความวันที่ไทย ปี พ.ศ. (ทุกวันที่ในหน้าเว็บผ่านฟังก์ชันนี้) */
function thDate(date, opts) {
  const [y, m, d = 15] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(TH, { ...opts, timeZone: 'UTC' });
}

/** "ธันวาคม 2569" */
const monthName = (mo) => thDate(mo, { month: 'long', year: 'numeric' });

/** "จ. 8 ธ.ค." ปีนี้ / "จ. 8 ธ.ค. 2568" ปีอื่น (ใส่ปี พ.ศ. เมื่อไม่ใช่ปีนี้) */
function dayName(date, withYear = date.slice(0, 4) !== todayStr().slice(0, 4)) {
  return thDate(date, { weekday: 'short', day: 'numeric', month: 'short', ...(withYear && { year: 'numeric' }) });
}

// ช่องเลือกวันที่ของเบราว์เซอร์แสดงปีตามการตั้งค่าเครื่อง (บางเครื่องเป็น ค.ศ.)
// จึงเขียนวันที่ปี พ.ศ. กำกับไว้ใต้ช่อง: ช่อง #x แสดงที่ #xBe, ช่วงวันที่ในตัวกรองแสดงที่ #fRangeBe
function renderDateHint(input) {
  if (input.id === 'fFrom' || input.id === 'fTo') {
    const from = $('#fFrom').value;
    const to = $('#fTo').value;
    $('#fRangeBe').textContent = from && to ? `📅 ${dayName(from, true)} – ${dayName(to, true)}`
      : from ? `📅 ตั้งแต่ ${dayName(from, true)}` : to ? `📅 ถึง ${dayName(to, true)}` : '';
    return;
  }
  const out = document.getElementById(input.id + 'Be');
  if (!out) return;
  const v = input.value;
  out.textContent = v ? `📅 ${v === todayStr() ? 'วันนี้ · ' : ''}${dayName(v, true)}` : '';
}
function setDate(sel, value) {
  $(sel).value = value;
  renderDateHint($(sel));
}
for (const type of ['input', 'change']) {
  document.addEventListener(type, (ev) => { if (ev.target.type === 'date') renderDateHint(ev.target); });
}

// ================= หน้า (เปลี่ยนด้วย #hash เพื่อให้ปุ่มย้อนกลับของมือถือใช้ได้) =================
const VIEWS = {
  home:    { title: 'เงินของฉัน', load: loadHome, skel: '#recentList' },
  add:     { title: 'จดรายการ', load: loadAdd, skel: '#todayList' },
  tx:      { title: 'รายการ', load: loadTx, month: true, skel: '#txList' },
  summary: { title: 'สรุป', load: loadSummary, month: true, skel: '#cats' },
  budget:  { title: 'งบประมาณ', load: loadBudget, month: true, skel: '#budgetList' },
  wallets: { title: 'กระเป๋าเงิน', load: loadWallets, skel: '#walletList' },
  goals:   { title: 'เป้าหมายการออม', load: loadGoals, skel: '#goalList' },
  import:  { title: 'นำเข้า CSV', load: async () => {} },
  bills:   { title: 'บิล & รายการประจำ', load: loadPlans, skel: '#bills' },
  account: { title: 'บัญชีของฉัน', load: async () => renderAccount() },
  users:   { title: 'จัดการผู้ใช้', load: loadUsers, admin: true, skel: '#users' },
};
let current = 'home';
// หน้าที่อยู่ในแถบเมนูล่าง (ไม่ต้องมีปุ่ม ‹ กลับ) หน้าอื่นอยู่ในแท็บ "เมนู"
const TABS = ['home', 'tx', 'summary'];
const NO_TABBAR = ['add', 'import']; // หน้าที่ซ่อนแถบเมนูล่าง (ให้พื้นที่กับฟอร์ม)

function route() {
  let v = location.hash.slice(1) || 'home';
  if (v === 'recurring') v = 'bills'; // ลิงก์เก่า: รายการประจำอยู่หน้าเดียวกับบิลแล้ว
  if (!VIEWS[v] || (VIEWS[v].admin && !me?.is_admin)) v = 'home';
  current = v;
  for (const id of Object.keys(VIEWS)) $('#view-' + id).hidden = id !== v;
  $('#title').textContent = v === 'home' && me ? homeTitle() : VIEWS[v].title;
  document.body.dataset.view = v;
  $('#back').hidden = TABS.includes(v);
  $('#tabbar').hidden = NO_TABBAR.includes(v);
  $('#who').hidden = v !== 'home' || !me;
  $('#greet').hidden = v !== 'home' || !me;
  for (const a of document.querySelectorAll('.tabbar a[data-tab]')) toggleCurrent(a, a.dataset.tab === v);
  $('#tabMore').classList.toggle('on', !TABS.includes(v));
  if ($('#menuDlg').open) $('#menuDlg').close();
  for (const a of document.querySelectorAll('.sidebar a[data-tab]')) toggleCurrent(a, a.dataset.tab === v);
  $('#monthNav').hidden = !VIEWS[v].month;
  $('#loadMsg').hidden = true;
  window.scrollTo(0, 0);
  if (VIEWS[v].skel) $(VIEWS[v].skel).innerHTML = skeleton(); // ไม่โชว์ข้อมูลเก่าระหว่างโหลด
  refresh();
  if (v === 'add') setTimeout(() => (addMode === 'quick' ? $('#quickText') : $('#nAmount')).focus(), 50);
}

async function refresh() {
  $('#monthLabel').textContent = monthName(month);
  try {
    await VIEWS[current].load();
  } catch (e) {
    $('#loadMsg').hidden = false;
    $('#loadMsg').textContent = 'โหลดข้อมูลไม่สำเร็จ: ' + e.message;
    const sk = VIEWS[current].skel && $(VIEWS[current].skel);
    if (sk?.querySelector('.skel')) sk.innerHTML = '';
  }
}

/** หัวหน้าแรก: ทักตามช่วงเวลา (เวลาไทย) */
function homeTitle() {
  const h = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: TZ }));
  const hi = h < 5 ? 'สวัสดี' : h < 12 ? 'อรุณสวัสดิ์' : h < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนเย็น';
  return `${hi} ${String(me.name || '').trim()} 👋`;
}

function toggleCurrent(a, on) {
  if (on) a.setAttribute('aria-current', 'page');
  else a.removeAttribute('aria-current');
}

// ประวัติการเปิดหน้า: history.state.depth = เปิดต่อจากหน้าแรกมากี่ชั้น
// ‹ กลับ = ย้อนหนึ่งชั้น, แท็บ "หน้าแรก" = ย้อนกลับไปถึงหน้าแรก ปุ่ม back ของมือถือจึงไม่วนกลับมาหน้าเดิม
const depth = () => history.state?.depth || 0;
function goBack() {
  if (depth()) history.back();
  else location.hash = '';
}
function goHome() {
  if (depth()) history.go(-depth());
  else location.hash = '';
}

window.addEventListener('hashchange', route);
$('#back').onclick = goBack;
$('#tabMore').onclick = () => $('#menuDlg').showModal();
$('#menuClose').onclick = () => $('#menuDlg').close();
// แตะพื้นหลังนอกแผ่นเมนู = ปิด
$('#menuDlg').addEventListener('click', (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });
// การ์ดเมนู ปุ่ม + และลิงก์ในหน้า (data-nav) = เปิดหน้าใหม่ซ้อน กดกลับแล้วมาหน้าเดิม
// แถบเมนู (data-tab) = สลับหน้า ไม่ซ้อนประวัติ (เหมือนแอปทั่วไป) ยกเว้นเปิดจากหน้าแรก
document.addEventListener('click', (ev) => {
  const a = ev.target.closest('a.tile, a[data-nav], a[data-tab]');
  if (!a || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
  ev.preventDefault();
  a.closest('dialog')?.close();
  const href = a.getAttribute('href');
  const target = href.slice(1) || 'home';
  if (target === current) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  if (target === 'home') { goHome(); return; }
  if (a.dataset.tab && current !== 'home') history.replaceState({ depth: depth() || 1 }, '', href);
  else history.pushState({ depth: depth() + 1 }, '', href);
  route();
});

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
  const [s, txs, bills, users, budget, acc, recur, goalsRes] = await Promise.all([
    api(`/api/summary?month=${cur}`),
    api(`/api/transactions?month=${cur}`),
    api('/api/bills'),
    me?.is_admin ? api('/api/users') : null,
    api(`/api/budgets?month=${cur}`),
    loadAccounts(),
    api('/api/recurring'),
    api('/api/goals'),
  ]);
  $('#hMonth').textContent = monthName(cur);
  $('#hBalance').textContent = (s.balance < 0 ? '-' : '') + fmt(Math.abs(s.balance)) + ' ฿';
  $('#hIncome').textContent = fmt(s.income);
  $('#hExpense').textContent = fmt(s.expense);
  $('#hToday').textContent = fmt(sumExpense(txs.filter((t) => t.date === today)));

  // บิลที่ยังไม่จ่ายเดือนนี้ ใกล้ครบกำหนดก่อน (กดจ่ายได้จากหน้าแรกเลย)
  const unpaid = bills.filter((b) => b.this_month && !b.paid && !b.done).sort((x, y) => x.daysLeft - y.daysLeft);
  const late = unpaid.filter((b) => b.daysLeft <= 0);
  const soon = unpaid.filter((b) => b.daysLeft > 0 && b.daysLeft <= 3);
  billById = new Map(bills.map((b) => [String(b.id), b]));
  $('#dueCard').hidden = !unpaid.length;
  $('#dueList').innerHTML = unpaid.slice(0, 4).map(billRow).join('') +
    (unpaid.length > 4 ? `<div class="muted small more-note">และอีก ${unpaid.length - 4} บิล</div>` : '');

  $('#recentList').innerHTML = txs.length
    ? txs.slice(0, 6).map(txRow).join('')
    : emptyState('เดือนนี้ยังไม่มีรายการ', 'จดได้ทั้งที่หน้าเว็บและพิมพ์ในแชต LINE เช่น <b>ข้าว 60</b>', ADD_BUTTON);

  const wallets = acc.accounts.filter((a) => !a.archived);
  $('#homeWallets').innerHTML = wallets.slice(0, 5).map((a) => `<a class="mini-row" href="#wallets" data-nav>
      <span class="mini-ic" aria-hidden="true">${esc(a.icon)}</span><span class="mini-name">${esc(a.name)}</span>
      <b class="amt${a.balance < 0 ? ' neg' : ''}">${money(a.balance)}</b></a>`).join('') +
    (wallets.length > 1 ? `<div class="mini-total"><span>รวม${wallets.length > 5 ? ` ${wallets.length} กระเป๋า` : ''}</span><b>${money(acc.total)} ฿</b></div>` : '');

  const hasBudget = budget.total || budget.items.length;
  $('#homeBudgetLink').textContent = hasBudget ? 'ดูงบ' : 'ตั้งงบ';
  $('#homeBudget').innerHTML = hasBudget
    ? budgetBars({ total: budget.total, items: [...budget.items].sort((x, y) => y.pct - x.pct).slice(0, budget.total ? 2 : 3) })
    : emptyState('ยังไม่ได้ตั้งงบ', 'ตั้งงบแล้วจะเตือนเมื่อใช้ถึง 80% หรือเกินงบ');

  const goals = goalsRes.goals.filter((g) => !g.archived).sort((x, y) => x.done - y.done).slice(0, 3);
  $('#homeGoals').innerHTML = goals.length
    ? goals.map((g) => `<a class="mini-goal${g.done ? ' done' : ''}" href="#goals" data-nav>
        <span class="goal-head"><b>${esc(g.name)}</b><span class="pct">${g.percent}%</span></span>
        <span class="bud-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${g.percent}"
          aria-label="${esc(g.name)} เก็บได้ ${g.percent}% ของเป้า"><span class="bud-fill" style="width:${g.percent}%"></span></span>
        <span class="goal-nums muted">${fmt(g.saved)} / ${fmt(g.target)} บาท</span></a>`).join('')
    : emptyState('ยังไม่มีเป้าหมาย', 'เช่น เที่ยวญี่ปุ่น เงินสำรองฉุกเฉิน');

  // ข้อความในเมนู (แท็บ "เมนู" บนมือถือ) และจุดแจ้งบิลที่ใกล้ครบกำหนด
  $('#tGoals').textContent = goalTileText(goalsRes.goals);
  $('#tBudget').textContent = budgetTileText(budget);
  $('#tWallets').textContent = wallets.length > 1 ? `รวม ${money(acc.total)} บาท · ${wallets.length} กระเป๋า` : `มี ${money(acc.total)} บาท`;
  const tb = $('#tBills');
  tb.className = late.length ? 'late' : soon.length ? 'warn' : '';
  const autoOn = recur.filter((r) => r.active).length;
  const autoText = autoOn ? `จดให้เอง ${autoOn} รายการ` : '';
  if (!bills.length) tb.textContent = autoText || 'ค่าไฟ ค่าเน็ต เงินเดือน ค่าผ่อน';
  else if (late.length) tb.textContent = `ถึงกำหนดแล้ว ${late.length} บิล`;
  else if (soon.length) tb.textContent = `ใกล้ครบกำหนด ${soon.length} บิล`;
  else if (unpaid.length) tb.textContent = [`ยังไม่จ่าย ${unpaid.length} บิล`, autoText].filter(Boolean).join(' · ');
  else tb.textContent = ['บิลจ่ายครบแล้ว ✓', autoText].filter(Boolean).join(' · ');
  const due = late.length + soon.length;
  for (const id of ['#tBillsDot', '#tabDot', '#sideDot']) {
    $(id).hidden = !due;
    $(id).textContent = due;
  }
  if (me) $('#tAccount').textContent = me.line_linked ? '✅ เชื่อม LINE แล้ว' : 'ยังไม่ได้เชื่อม LINE';
  if (users) $('#tUsers').textContent = `ผู้ใช้ ${users.length} คน`;
}

// ================= แสดงรายการ =================
let txById = new Map();

function txRow(t) {
  txById.set(String(t.id), t);
  return `<div class="tx" data-edit="${t.id}" role="button" tabindex="0" title="แตะเพื่อแก้ไขหรือลบ">
    <div class="tx-ic ${t.type}" aria-hidden="true">${icon(t.category)}</div>
    <div><div class="note">${esc(t.note || t.category)}</div><div class="cat">${esc(t.category)}${ACCOUNTS.length > 1 && accountById(t.account_id) ? ' · ' + esc(accountById(t.account_id).name) : ''}${t.source === 'line' ? ' · LINE' : t.source === 'bill' ? ' · บิล' : t.source === 'slip' ? ' · สลิป' : t.source === 'recurring' ? ' · อัตโนมัติ' : t.source === 'import' ? ' · นำเข้า' : ''}</div></div>
    <div class="amt ${t.type}">${t.type === 'income' ? '+' : '-'}${fmt(t.amount)}</div>
    <span class="edit" aria-hidden="true">✎</span>
  </div>`;
}

async function loadToday() {
  const today = todayStr();
  const txs = (await api(`/api/transactions?month=${today.slice(0, 7)}`)).filter((t) => t.date === today);
  $('#todayTotal').textContent = txs.length ? `จ่ายไป ${fmt(sumExpense(txs))} บาท` : '';
  $('#todayList').innerHTML = txs.length
    ? txs.map(txRow).join('')
    : emptyState('วันนี้ยังไม่มีรายการ', 'พิมพ์ในช่องด้านบน เช่น <b>ข้าว 60</b> แล้วกดบันทึก');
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
  if ($('#fAcc').value) p.set('account', $('#fAcc').value);
  return p;
}

const filtersActive = () =>
  !!($('#fQ').value.trim() || $('#fType').value || $('#fCat').value || $('#fAcc').value || $('#fRange').value !== 'month');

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
    el.innerHTML = filtersActive()
      ? emptyState('ไม่พบรายการที่ตรงกับตัวกรอง', 'ลองคำค้นอื่น หรือเลือกช่วงวันที่ให้กว้างขึ้น', '<button type="button" data-clearfilters>ล้างตัวกรอง</button>')
      : emptyState(`ยังไม่มีรายการใน${monthName(month)}`, 'จดได้ทั้งที่หน้านี้และพิมพ์ในแชต LINE', ADD_BUTTON);
    return;
  }
  const groups = {};
  for (const t of items) (groups[t.date] ||= []).push(t);
  el.innerHTML = Object.entries(groups).map(([date, txs]) => {
    const exp = sumExpense(txs);
    return `<div class="day-group">
      <div class="day-head"><span>${dayName(date)}</span><span>${exp ? 'จ่าย ' + fmt(exp) : ''}</span></div>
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
for (const id of ['#fRange', '#fType', '#fCat', '#fAcc', '#fFrom', '#fTo']) $(id).addEventListener('change', refresh);
$('#fClear').onclick = () => {
  $('#fQ').value = '';
  $('#fType').value = '';
  $('#fCat').value = '';
  $('#fAcc').value = '';
  $('#fRange').value = 'month';
  refresh();
};
$('#txMore').onclick = async () => {
  const btn = $('#txMore');
  btn.disabled = true;
  try { await loadTx(true); } catch (e) { toast('โหลดไม่สำเร็จ: ' + e.message, { type: 'err' }); } finally { btn.disabled = false; }
};

// ================= สรุป / รายงาน =================
const MONTH_SHORT = (mo) => thDate(mo, { month: 'short' }); // "ธ.ค."
// "69" (พ.ศ.) ขอปีอย่างเดียวจะได้ "พ.ศ. 69" จึงหยิบเฉพาะตัวเลขปี
const beYear = (mo) => new Intl.DateTimeFormat(TH, { year: '2-digit', timeZone: 'UTC' })
  .formatToParts(new Date(`${mo}-15T00:00:00Z`)).find((p) => p.type === 'year').value;
const pct = (cur, prev) => (prev ? ((cur - prev) / prev) * 100 : null);

/** "▲ 12%" / "▼ 8%" / "เท่าเดิม" (รายจ่ายเพิ่ม = up สีแดง, ลด = down สีเขียว) */
function deltaHtml(cur, prev) {
  if (!prev) return cur ? { cls: 'new', text: 'ใหม่' } : { cls: 'same', text: '–' };
  const p = pct(cur, prev);
  if (Math.abs(p) < 1) return { cls: 'same', text: 'เท่าเดิม' };
  return { cls: p > 0 ? 'up' : 'down', text: `${p > 0 ? '▲' : '▼'} ${fmt(Math.abs(Math.round(p)))}%` };
}

let report = null;

async function loadSummary() {
  const [s, r, budget] = await Promise.all([
    api(`/api/summary?month=${month}`), api(`/api/report?month=${month}`), api(`/api/budgets?month=${month}`),
  ]);
  report = r;
  $('#budgetCard').hidden = !budget.total && !budget.items.length;
  $('#budgetSummary').innerHTML = budgetBars(budget);
  $('#sIncome').textContent = fmt(s.income);
  $('#sExpense').textContent = fmt(s.expense);
  const b = $('#sBalance');
  b.textContent = fmt(s.balance);
  b.className = 'value ' + (s.balance >= 0 ? 'income' : 'expense');

  renderPace(r.pace);
  renderTrend();
  renderCategories(r.categories);
  renderDaily(s);
  renderTop(r.top);
}

// ---------- จังหวะการใช้เงิน: เฉลี่ยต่อวัน / คาดการณ์สิ้นเดือน / เทียบเดือนก่อน ----------
function renderPace(p) {
  $('#paceCard').hidden = !p.daysPassed; // เดือนในอนาคต
  if (!p.daysPassed) return;
  const tiles = [];
  tiles.push({
    label: 'ใช้ทั่วไปเฉลี่ยวันละ',
    value: `${fmt(Math.round(p.avgPerDay))} บาท`,
    sub: `จาก ${p.daysPassed} วัน${p.daysPassed < p.days ? 'ที่ผ่านมา' : ''} · ไม่รวมบิลและค่าที่พัก`,
  });
  if (p.forecast !== null) {
    const left = p.days - p.daysPassed;
    tiles.push({
      label: 'คาดว่าทั้งเดือนจะจ่าย',
      value: `${fmt(Math.round(p.forecast))} บาท`,
      sub: `จ่ายแล้ว ${fmt(p.expense)}${left ? ` + อีก ${left} วัน` : ''}${p.unpaidBills ? ` + บิลที่ยังไม่จ่าย ${fmt(p.unpaidBills)}` : ''}${p.recurringDue ? ` + รายการประจำ ${fmt(p.recurringDue)}` : ''}`,
    });
  }
  // เดือนนี้ยังไม่จบ: เอายอดคาดการณ์ไปเทียบกับทั้งเดือนก่อน (เทียบยอดที่จ่ายไปแล้วจะดูน้อยเกินจริง)
  const base = p.forecast ?? p.expense;
  const d = deltaHtml(base, p.prevExpense);
  tiles.push({
    label: p.forecast !== null ? 'คาดการณ์เทียบเดือนก่อน' : 'เทียบเดือนก่อน',
    value: d.text, cls: d.cls,
    sub: p.prevExpense ? `เดือนก่อนจ่าย ${fmt(p.prevExpense)} บาท` : 'เดือนก่อนไม่มีรายจ่าย',
  });
  $('#pace').innerHTML = tiles.map((t) => `<div><div class="label">${t.label}</div>
    <div class="value ${t.cls || ''}">${t.value}</div><div class="sub">${t.sub}</div></div>`).join('');
  const hints = [];
  if (p.forecast !== null && p.daysPassed < 7) hints.push(`เพิ่งผ่านไป ${p.daysPassed} วัน ตัวเลขคาดการณ์ยังเปลี่ยนได้มาก`);
  if (p.forecast !== null) hints.push('คาดการณ์ = ที่จ่ายแล้ว + ค่าใช้จ่ายทั่วไปเฉลี่ยต่อวัน × วันที่เหลือ + บิลที่ยังไม่จ่ายเดือนนี้ + รายการประจำที่ยังไม่ถึงวัน');
  $('#paceHint').textContent = hints.join(' · ');
}

// ---------- กราฟแท่งรายรับ-รายจ่าย 12 เดือน (SVG วาดเอง) ----------
function niceAxis(max) {
  if (max <= 0) return { top: 1000, step: 250, unit: 1, suffix: '' };
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * pow).find((x) => x >= raw);
  const top = Math.ceil(max / step) * step;
  // ทั้งแกนใช้หน่วยเดียวกัน: เต็มถ้าไม่ถึงหมื่น, K ถ้าถึงหมื่น, M ถ้าถึงล้าน
  const [unit, suffix] = top >= 1e6 ? [1e6, 'M'] : top >= 1e4 ? [1e3, 'K'] : [1, ''];
  return { top, step, unit, suffix };
}

function barPath(x, y, w, h, r) {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  // มุมบนมน 4px ฐานเหลี่ยม
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function renderTrend() {
  const svg = $('#trend');
  const data = report.monthly;
  const width = $('#trendWrap').clientWidth || 320;
  const max = Math.max(0, ...data.flatMap((d) => [d.income, d.expense]));
  const ax = niceAxis(max);
  const tickText = (v) => (ax.unit === 1 || v === 0 ? fmt(v) : fmt(v / ax.unit) + ax.suffix);
  const left = Math.max(28, 8 + 6.5 * tickText(ax.top).length);
  const plotH = 170, top = 8, xAxisH = 34;
  const height = top + plotH + xAxisH;
  const plotW = width - left;
  const band = plotW / data.length;
  const barW = Math.max(3, Math.min(20, (band * 0.72 - 2) / 2));
  const y = (v) => top + plotH - (v / ax.top) * plotH;
  const showEvery = band >= 26 ? 1 : 2;

  let out = '';
  for (let v = 0; v <= ax.top + 1e-9; v += ax.step) {
    const yy = Math.round(y(v)) + 0.5;
    out += `<line class="grid" x1="${left}" x2="${width}" y1="${yy}" y2="${yy}"/>`;
    out += `<text class="tick" x="${left - 6}" y="${yy + 4}" text-anchor="end">${esc(tickText(v))}</text>`;
  }
  let yearShown = false; // ปี พ.ศ. ใต้ป้ายเดือนแรกที่แสดง และใต้ ม.ค.
  data.forEach((d, i) => {
    const x0 = left + i * band;
    const cx = x0 + band / 2;
    const sel = d.month === month;
    out += `<rect class="band-bg${sel ? ' sel' : ''}" data-bg="${i}" x="${x0 + 1}" y="${top}" width="${band - 2}" height="${plotH}" rx="6"/>`;
    out += `<path class="bar-income" d="${barPath(cx - barW - 1, y(d.income), barW, y(0) - y(d.income), 4)}"/>`;
    out += `<path class="bar-expense" d="${barPath(cx + 1, y(d.expense), barW, y(0) - y(d.expense), 4)}"/>`;
    if (sel || i % showEvery === (data.length - 1) % showEvery) {
      out += `<text class="tick${sel ? ' sel' : ''}" x="${cx}" y="${top + plotH + 16}" text-anchor="middle">${esc(MONTH_SHORT(d.month))}</text>`;
      if (!yearShown || d.month.endsWith('-01')) {
        yearShown = true;
        out += `<text class="tick" x="${cx}" y="${top + plotH + 30}" text-anchor="middle">${beYear(d.month)}</text>`;
      }
    }
    // พื้นที่กด/ชี้ = ทั้งช่องของเดือน (ใหญ่กว่าแท่ง) โฟกัสด้วยคีย์บอร์ดได้ กด Enter = ไปเดือนนั้น
    out += `<rect class="band" data-i="${i}" x="${x0}" y="${top}" width="${band}" height="${plotH + xAxisH - 6}"
      tabindex="0" role="button" aria-label="${esc(monthName(d.month))} รายรับ ${fmt(d.income)} รายจ่าย ${fmt(d.expense)} บาท"/>`;
  });
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('height', height);
  svg.innerHTML = out;

  const sel = data.find((d) => d.month === month);
  $('#trendSub').textContent = sel
    ? `${monthName(month)}: รับ ${fmt(sel.income)} · จ่าย ${fmt(sel.expense)} บาท · แตะแท่งเพื่อดูเดือนนั้น`
    : 'แตะแท่งเพื่อดูเดือนนั้น';
  $('#trendTable').innerHTML = data.slice().reverse().map((d) => `<tr><td>${esc(monthName(d.month))}</td>
    <td>${fmt(d.income)}</td><td>${fmt(d.expense)}</td><td>${fmt(d.income - d.expense)}</td></tr>`).join('');
  trendLayout = { left, band, top, width };
}

let trendLayout = null;
function showTrendTip(i) {
  const d = report?.monthly[i];
  if (!d || !trendLayout) return;
  document.querySelectorAll('#trend .band-bg.hover').forEach((e) => e.classList.remove('hover'));
  document.querySelector(`#trend [data-bg="${i}"]`)?.classList.add('hover');
  const tip = $('#trendTip');
  tip.replaceChildren();
  const head = document.createElement('div');
  head.className = 't-head';
  head.textContent = monthName(d.month);
  tip.append(head);
  for (const [cls, label, v] of [['income', 'รายรับ', d.income], ['expense', 'รายจ่าย', d.expense], ['', 'คงเหลือ', d.income - d.expense]]) {
    const row = document.createElement('div');
    row.className = 't-row';
    const key = document.createElement('i');
    if (cls) key.className = cls;
    const val = document.createElement('b');
    val.textContent = fmt(v);
    const name = document.createElement('span');
    name.textContent = label;
    row.append(key, val, name);
    tip.append(row);
  }
  tip.hidden = false;
  const { left, band, width } = trendLayout;
  const cx = left + band * (i + 0.5);
  const w = tip.offsetWidth;
  // วางข้างแท่ง ไม่บังแท่งที่กำลังดู และไม่ล้นกรอบ
  let x = cx + band / 2 + 6;
  if (x + w > width) x = cx - band / 2 - 6 - w;
  tip.style.left = Math.max(0, x) + 'px';
}
function hideTrendTip() {
  $('#trendTip').hidden = true;
  document.querySelectorAll('#trend .band-bg.hover').forEach((e) => e.classList.remove('hover'));
}
$('#trend').addEventListener('pointermove', (ev) => {
  const b = ev.target.closest?.('.band');
  if (b) showTrendTip(Number(b.dataset.i));
});
$('#trend').addEventListener('pointerleave', hideTrendTip);
$('#trend').addEventListener('focusin', (ev) => { if (ev.target.dataset?.i) showTrendTip(Number(ev.target.dataset.i)); });
$('#trend').addEventListener('focusout', hideTrendTip);
function pickTrendMonth(target) {
  const d = report?.monthly[Number(target?.dataset?.i)];
  if (!d || d.month === month) return;
  month = d.month;
  hideTrendTip();
  refresh();
}
$('#trend').addEventListener('click', (ev) => pickTrendMonth(ev.target.closest('.band')));
$('#trend').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickTrendMonth(ev.target); }
});
// วาดใหม่เมื่อความกว้างเปลี่ยน (หมุนจอ / ปรับขนาดหน้าต่าง)
let trendW = 0;
new ResizeObserver(() => {
  const w = $('#trendWrap').clientWidth;
  if (report && w && w !== trendW && current === 'summary') { trendW = w; renderTrend(); }
}).observe($('#trendWrap'));

// ---------- หมวด: เดือนนี้ เทียบเดือนก่อน ----------
function renderCategories(list) {
  const cats = $('#cats');
  if (!list.some((c) => c.total > 0)) {
    cats.innerHTML = emptyState(`ยังไม่มีรายจ่ายใน${monthName(month)}`, '', month === thisMonth() ? ADD_BUTTON : '');
    return;
  }
  const max = Math.max(...list.map((c) => c.total));
  cats.innerHTML = list.map((c) => {
    const d = deltaHtml(c.total, c.prev);
    const was = c.prev ? `จาก ${fmt(c.prev)}` : 'เดือนก่อนไม่มี';
    return `<div class="cmp-row${c.total ? '' : ' gone'}">
      <div class="name">${icon(c.category)} ${esc(c.category)}</div>
      <div class="track"><div class="fill" style="width:${(c.total / max * 100).toFixed(1)}%"></div></div>
      <div class="amt">${fmt(c.total)}</div>
      <div class="delta ${d.cls}">${d.text}<small>${was}</small></div>
    </div>`;
  }).join('');
}

// ---------- รายจ่ายรายวัน ----------
function renderDaily(s) {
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
  const top = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0];
  $('#daily').setAttribute('aria-label', top
    ? `กราฟรายจ่ายรายวัน ${monthName(month)} จ่ายมากสุดวันที่ ${top[0]} ${fmt(top[1])} บาท`
    : `กราฟรายจ่ายรายวัน ${monthName(month)} ยังไม่มีรายจ่าย`);
  $('#dailyMid').textContent = Math.ceil(days / 2);
  $('#dailyEnd').textContent = days;
}

// ---------- 10 รายจ่ายสูงสุด (กดเพื่อแก้ไขได้) ----------
function renderTop(list) {
  if (!list.length) {
    $('#topList').innerHTML = emptyState('ยังไม่มีรายจ่ายเดือนนี้');
    return;
  }
  $('#topList').innerHTML = list.map((t, i) => {
    txById.set(String(t.id), t);
    return `<div class="tx" data-edit="${t.id}" role="button" tabindex="0" title="แตะเพื่อแก้ไขหรือลบ">
      <div class="rank">${i + 1}</div>
      <div><div class="note">${icon(t.category)} ${esc(t.note || t.category)}</div><div class="cat">${esc(t.category)} · ${dayName(t.date)}</div></div>
      <div class="amt expense">-${fmt(t.amount)}</div>
      <span class="edit" aria-hidden="true">✎</span>
    </div>`;
  }).join('');
}

// ================= งบประมาณ =================
/** ข้อความเตือนงบที่ server ส่งมากับผลบันทึก (ใช้ถึง 80% / เกินงบ) */
function showBudgetAlerts(tx) {
  for (const a of tx?.budget_alerts || []) toast(a, { type: 'warn', ms: 8000 });
}

function budgetTileText(b) {
  if (b.total) return `ใช้ไป ${b.total.pct}% ของงบรวม`;
  if (!b.items.length) return 'ตั้งงบรายเดือน';
  const over = b.items.filter((i) => i.spent > i.amount).length;
  return over ? `เกินงบ ${over} หมวด` : `ตั้งงบไว้ ${b.items.length} หมวด`;
}

/** แถบความคืบหน้าของงบ (งบรวมก่อน แล้วหมวดที่ใช้ไปมาก % ก่อน) สถานะบอกด้วยข้อความ+ไอคอน ไม่ใช่สีอย่างเดียว */
function budgetBars(b) {
  const row = (name, s, cls = '') => {
    const state = s.spent > s.amount ? 'over' : s.pct >= 80 ? 'warn' : '';
    const stateText = state === 'over' ? `🔴 เกิน ${fmt(-s.left)} บาท` : state === 'warn' ? `⚠️ เหลือ ${fmt(s.left)} บาท` : `เหลือ ${fmt(s.left)} บาท`;
    return `<div class="bud-row ${cls} ${state}">
      <div class="bud-head"><span class="name">${name}</span><span class="amt">${fmt(s.spent)} / ${fmt(s.amount)}</span></div>
      <div class="bud-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, s.pct)}"
        aria-label="${esc(name.replace(/^\S+\s/, ''))} ใช้ไป ${s.pct}% ของงบ"><div class="bud-fill" style="width:${Math.min(100, s.pct)}%"></div></div>
      <div class="bud-foot"><span>${s.pct}%</span><span class="state">${stateText}</span></div>
    </div>`;
  };
  return [
    b.total ? row('รายจ่ายรวม', b.total, 'total') : '',
    ...b.items.map((i) => row(`${esc(icon(i.category))} ${esc(i.category)}`, i)),
  ].join('');
}

const cleanMoney = (v) => String(v).replace(/[,\s฿]|บาท/g, '');

function renderBudgetForm(b) {
  const amountOf = new Map(b.items.map((i) => [i.category, i.amount]));
  const field = (key, label, value, cls = '') => `<label class="budget-row ${cls}">
      <span>${label}</span>
      <input type="text" inputmode="decimal" autocomplete="off" data-budget="${esc(key)}" value="${value ? esc(value) : ''}" placeholder="ไม่ตั้ง">
      <span class="unit">บาท</span>
    </label>`;
  $('#budgetRows').innerHTML = [
    field('', 'รายจ่ายรวมทุกหมวด', b.total?.amount, 'total'),
    ...CATS.filter((c) => c.type === 'expense').map((c) => field(c.name, `<span aria-hidden="true">${esc(c.icon)}</span> ${esc(c.name)}`, amountOf.get(c.name))),
  ].join('');
}

async function loadBudget() {
  const b = await api(`/api/budgets?month=${month}`);
  $('#budgetList').innerHTML = b.total || b.items.length
    ? budgetBars(b)
    : emptyState('ยังไม่ได้ตั้งงบ', 'ใส่งบรายเดือนในช่องด้านล่าง เช่น อาหาร 5000 บาท แล้วกดบันทึกงบ');
  // ฟอร์มแสดงงบที่ตั้งไว้ (เหมือนกันทุกเดือน) ไม่วาดใหม่ถ้ากำลังพิมพ์อยู่
  if (!$('#budgetRows').contains(document.activeElement)) {
    renderBudgetForm(b);
    $('#budgetMsg').textContent = '';
  }
}

$('#budgetForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#budgetMsg');
  msg.textContent = '';
  const budgets = {};
  for (const input of document.querySelectorAll('#budgetRows [data-budget]')) {
    const raw = cleanMoney(input.value);
    if (raw && !(Number(raw) > 0)) {
      msg.textContent = 'ใส่เป็นตัวเลขมากกว่า 0 หรือเว้นว่างถ้าไม่ตั้งงบ';
      input.focus();
      return;
    }
    budgets[input.dataset.budget] = raw ? Number(raw) : null;
  }
  const btn = $('#budgetSave');
  btn.disabled = true;
  try {
    await api('/api/budgets', { method: 'PUT', body: JSON.stringify({ budgets }) });
    toast('บันทึกงบแล้ว');
    document.activeElement?.blur();
    await loadBudget();
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

// ================= กระเป๋าเงิน =================
const accTypeOf = (type) => ACC_TYPES.find((x) => x.type === type) || { label: type, icon: '👛' };
const accountOptions = (list) => list.map((a) => `<option value="${a.id}">${esc(a.icon)} ${esc(a.name)}</option>`).join('');
/** " · 💳 บัตร" ต่อท้ายข้อความบันทึกแล้ว (เฉพาะคนที่มีหลายกระเป๋า) */
const accountSuffix = (tx) => {
  const a = multiAccounts() && accountById(tx.account_id);
  return a ? ` · ${a.icon} ${a.name}` : '';
};

async function loadAccounts() {
  const r = await api('/api/accounts');
  ACCOUNTS = r.accounts;
  ACC_TYPES = r.types;
  renderAccountPickers();
  return r;
}

/** ช่องเลือกกระเป๋าในหน้าจดและตัวกรอง: แสดงเมื่อมีมากกว่า 1 ใบ */
function renderAccountPickers() {
  const act = activeAccounts();
  const def = ACCOUNTS.find((a) => a.is_default);
  const keep = Number($('#nAccount').value);
  $('#nAccount').innerHTML = accountOptions(act);
  $('#nAccount').value = act.some((a) => a.id === keep) ? keep : def?.id ?? '';
  $('#nAccountRow').hidden = act.length < 2;
  $('#quickAccHint').hidden = act.length < 2;
  const fk = $('#fAcc').value;
  $('#fAcc').innerHTML = '<option value="">ทุกกระเป๋า</option>' + accountOptions(ACCOUNTS);
  $('#fAcc').value = ACCOUNTS.some((a) => String(a.id) === fk) ? fk : '';
  $('#fAcc').hidden = ACCOUNTS.length < 2;
  if (!$('#wType').options.length) {
    $('#wType').innerHTML = '<option value="">ชนิด: เดาจากชื่อ</option>' +
      ACC_TYPES.map((t) => `<option value="${t.type}">${esc(t.icon)} ${esc(t.label)}</option>`).join('');
    $('#weType').innerHTML = ACC_TYPES.map((t) => `<option value="${t.type}">${esc(t.icon)} ${esc(t.label)}</option>`).join('');
  }
}

function walletRow(a) {
  const owe = a.type === 'credit' && a.balance < 0 ? ' · ค้างจ่าย' : '';
  return `<button type="button" class="wallet" data-wallet="${a.id}" aria-label="${esc(a.name)}${a.is_default ? ' กระเป๋าหลัก' : ''} ยอด ${money(a.balance)} บาท แตะเพื่อแก้ไข">
    <span class="ic" aria-hidden="true">${esc(a.icon)}</span>
    <span class="name"><b>${esc(a.name)}</b>${a.is_default ? '<span class="badge">หลัก</span>' : ''}<span class="sub">${esc(accTypeOf(a.type).label)}${owe}</span></span>
    <span class="amt${a.balance < 0 ? ' neg' : ''}">${money(a.balance)}</span>
  </button>`;
}

function xferRow(x) {
  const route = `${esc(accTypeOf(x.from_type).icon)} ${esc(x.from_name)} → ${esc(accTypeOf(x.to_type).icon)} ${esc(x.to_name)}`;
  const label = `${fmt(x.amount)} บาท ${x.from_name} ไป ${x.to_name}`;
  return `<div class="xfer">
    <div><div class="route">${route}</div><div class="sub">${dayName(x.date)}${x.note ? ' · ' + esc(x.note) : ''}</div></div>
    <div class="amt">${fmt(x.amount)}</div>
    <button class="ghost" data-xdel="${x.id}" data-name="${esc(label)}" aria-label="ลบการโอน ${esc(label)}">✕</button>
  </div>`;
}

async function loadWallets() {
  const [r, xs] = await Promise.all([loadAccounts(), api('/api/transfers?limit=20')]);
  $('#wTotal').textContent = money(r.total) + ' ฿';
  $('#wTotal').className = r.total < 0 ? 'amt neg' : '';
  const act = r.accounts.filter((a) => !a.archived);
  const arch = r.accounts.filter((a) => a.archived);
  $('#walletList').innerHTML = act.map(walletRow).join('');
  $('#walletArchivedBox').hidden = !arch.length;
  $('#walletArchivedCount').textContent = arch.length;
  $('#walletArchived').innerHTML = arch.map(walletRow).join('');

  const two = act.length >= 2;
  $('#transferForm').hidden = !two;
  $('#transferNeedTwo').hidden = two;
  if (two && !$('#transferForm').contains(document.activeElement)) {
    const keepFrom = Number($('#tFrom').value);
    const keepTo = Number($('#tTo').value);
    $('#tFrom').innerHTML = accountOptions(act);
    $('#tTo').innerHTML = accountOptions(act);
    // ค่าเริ่มต้น: จากกระเป๋าที่ไม่ใช่เงินสด → ไปกระเป๋าหลัก (เช่น ถอนเงิน)
    const from = act.find((a) => a.id === keepFrom) || act.find((a) => a.type !== 'cash' && !a.is_default) || act[1];
    const to = act.find((a) => a.id === keepTo && a.id !== from.id) || act.find((a) => a.is_default && a.id !== from.id) || act.find((a) => a.id !== from.id);
    $('#tFrom').value = from.id;
    $('#tTo').value = to.id;
    if (!$('#tDate').value) setDate('#tDate', todayStr());
  }
  $('#transferList').innerHTML = xs.length
    ? xs.map(xferRow).join('')
    : emptyState('ยังไม่มีการโอน', 'เช่น ถอนเงินจากธนาคารเป็นเงินสด หรือจ่ายบัตรเครดิต');
}

$('#walletForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#wMsg');
  msg.textContent = '';
  const opening = cleanMoney($('#wOpening').value);
  if (opening && !Number.isFinite(Number(opening))) {
    msg.textContent = 'ยอดเงินต้องเป็นตัวเลข (บัตรเครดิตที่ค้างจ่ายใส่ติดลบ เช่น -2500)';
    $('#wOpening').focus();
    return;
  }
  try {
    const a = await api('/api/accounts', {
      method: 'POST',
      body: JSON.stringify({ name: $('#wName').value, type: $('#wType').value || undefined, opening_balance: opening ? Number(opening) : 0 }),
    });
    toast(`เพิ่มกระเป๋า "${a.name}" แล้ว`);
    ev.target.reset();
    document.activeElement?.blur();
    await loadWallets();
  } catch (e) {
    msg.textContent = e.message;
  }
};

$('#transferForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#tMsg');
  msg.textContent = '';
  const amount = Number(cleanMoney($('#tAmount').value));
  if (!(amount > 0)) {
    msg.textContent = 'ใส่จำนวนเงินมากกว่า 0';
    $('#tAmount').focus();
    return;
  }
  const btn = $('#tSave');
  btn.disabled = true;
  try {
    const x = await api('/api/transfers', {
      method: 'POST',
      body: JSON.stringify({
        from_id: Number($('#tFrom').value), to_id: Number($('#tTo').value), amount,
        date: $('#tDate').value || todayStr(), note: $('#tNote').value,
      }),
    });
    toast(`🔁 โอน ${fmt(x.amount)} บาท: ${x.from_name} → ${x.to_name}`, {
      action: {
        label: 'เลิกทำ',
        run: async () => {
          await api(`/api/transfers/${x.id}`, { method: 'DELETE' });
          toast('ยกเลิกการโอนแล้ว');
          loadWallets();
        },
      },
    });
    $('#tAmount').value = '';
    $('#tNote').value = '';
    document.activeElement?.blur();
    await loadWallets();
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

// ---------- แก้ไขกระเป๋า ----------
let walletEditing = null;

function openWallet(a) {
  if (!a) return;
  walletEditing = a;
  $('#weName').value = a.name;
  $('#weType').value = a.type;
  $('#weOpening').value = a.opening_balance ? String(a.opening_balance) : '';
  $('#weDefault').checked = a.is_default;
  $('#weDefault').disabled = a.is_default || a.archived; // เปลี่ยนกระเป๋าหลักได้โดยเลือกใบอื่น
  $('#weMsg').textContent = '';
  $('#weInfo').textContent = `ยอดตอนนี้ ${money(a.balance)} บาท${a.used ? ` · มีรายการและการโอน ${fmt(a.used)} รายการ` : ' · ยังไม่มีรายการ'}`;
  const rm = $('#weRemove');
  rm.hidden = a.is_default; // กระเป๋าหลักปิดใช้/ลบไม่ได้
  rm.textContent = a.archived ? 'เปิดใช้อีกครั้ง' : a.used ? 'ปิดใช้' : '🗑️ ลบ';
  rm.classList.toggle('danger', !a.archived);
  $('#walletDlg').showModal();
  $('#weName').focus();
}

$('#weCancel').onclick = () => $('#walletDlg').close();

async function walletChanged(text) {
  $('#walletDlg').close();
  toast(text);
  await loadWallets();
}

$('#walletEditForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const a = walletEditing;
  const opening = cleanMoney($('#weOpening').value);
  if (opening && !Number.isFinite(Number(opening))) {
    $('#weMsg').textContent = 'ยอดเงินตั้งต้นต้องเป็นตัวเลข';
    return;
  }
  try {
    await api(`/api/accounts/${a.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: $('#weName').value,
        type: $('#weType').value,
        opening_balance: opening ? Number(opening) : 0,
        ...($('#weDefault').checked && !a.is_default && { is_default: true }),
      }),
    });
    await walletChanged('บันทึกกระเป๋าแล้ว');
  } catch (e) {
    $('#weMsg').textContent = e.message;
  }
};

$('#weRemove').onclick = async () => {
  const a = walletEditing;
  try {
    if (a.archived) {
      await api(`/api/accounts/${a.id}`, { method: 'PATCH', body: JSON.stringify({ archived: false }) });
      return await walletChanged(`เปิดใช้ "${a.name}" อีกครั้งแล้ว`);
    }
    if (a.used) {
      if (!await confirmBox(`ปิดใช้ "${a.name}"?`, 'รายการเดิมยังอยู่ครบ แต่จะเลือกกระเป๋านี้ตอนจดไม่ได้ และไม่นับในยอดรวม เปิดใช้อีกครั้งได้', { ok: 'ปิดใช้' })) return;
      await api(`/api/accounts/${a.id}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
      return await walletChanged(`ปิดใช้ "${a.name}" แล้ว`);
    }
    if (!await confirmBox(`ลบกระเป๋า "${a.name}"?`, 'ยังไม่มีรายการในกระเป๋านี้', { ok: 'ลบ', danger: true })) return;
    await api(`/api/accounts/${a.id}`, { method: 'DELETE' });
    await walletChanged(`ลบกระเป๋า "${a.name}" แล้ว`);
  } catch (e) {
    $('#weMsg').textContent = e.message;
  }
};

// ================= บิล =================
// ผู้ใช้เลือกเองว่า รายเดือน / รายปี และจ่ายกี่งวด (ว่าง = ไม่มีกำหนด)
// server คำนวณรอบให้: due_month, due_date, this_month, paid, daysLeft, paid_count, done
let billById = new Map();
const freqText = (f) => (f === 12 ? 'รายปี' : f > 1 ? `ทุก ${f} เดือน` : '');
const unitText = (f) => (f === 12 ? 'ปี' : 'เดือน');
const timesText = (b) => (b.times ? `งวด ${Math.min(b.paid_count, b.times)}/${b.times}` : '');
const billAmt = (b) => `${b.variable ? '~' : ''}${fmt(b.amount)}`;

/** ตัวเลือกเดือนที่ครบกำหนดครั้งถัดไปของบิลรายปี: 12 เดือนนับจากเดือนนี้ */
function monthOptions(sel, selected) {
  const [y, m] = todayStr().slice(0, 7).split('-').map(Number);
  const opts = [];
  for (let i = 0; i < 12; i++) {
    const mm = ((m - 1 + i) % 12) + 1;
    const value = `${y + Math.floor((m - 1 + i) / 12)}-${String(mm).padStart(2, '0')}`;
    opts.push(`<option value="${value}"${value === selected ? ' selected' : ''}>${thDate(value, { month: 'short', year: 'numeric' })}</option>`);
  }
  $(sel).innerHTML = opts.join('');
}

function billBadge(b) {
  if (b.done) return `<span class="badge paid">🏁 ครบ ${b.times} งวด</span>`;
  if (!b.this_month) {
    return b.paid
      ? `<span class="badge paid">จ่ายแล้ว รอบ ${thDate(b.due_date, { day: 'numeric', month: 'short' })}</span>`
      : `<span class="badge">ครบ ${thDate(b.due_date, { day: 'numeric', month: 'short', year: '2-digit' })}</span>`;
  }
  if (b.paid) return '<span class="badge paid">จ่ายแล้ว</span>';
  if (b.daysLeft < 0) return `<span class="badge late">เลยกำหนด ${-b.daysLeft} วัน</span>`;
  if (b.daysLeft === 0) return '<span class="badge late">วันนี้</span>';
  if (b.daysLeft <= 3) return `<span class="badge soon">อีก ${b.daysLeft} วัน</span>`;
  return `<span class="badge">วันที่ ${b.dueDay}</span>`;
}

function billRow(b) {
  const sub = [freqText(b.freq_months), b.done ? '' : timesText(b), b.variable ? 'ยอดไม่คงที่' : ''].filter(Boolean).join(' · ');
  const action = b.paid
    ? `<button class="ghost" data-unpay="${b.id}" aria-label="ยกเลิกจ่าย ${esc(b.name)}">↩️ ยกเลิก</button>`
    : b.done ? '<span></span>'
    : `<button data-pay="${b.id}" aria-label="จ่าย ${esc(b.name)}">💸 จ่าย</button>`;
  return `<div class="bill">
    <div class="bill-name"><button type="button" class="link" data-billedit="${b.id}" aria-label="แก้ไขบิล ${esc(b.name)} และดูประวัติ">${esc(b.name)}</button>${billBadge(b)}${sub ? `<span class="muted small">${esc(sub)}</span>` : ''}</div>
    <div class="amt">${billAmt(b)}</div>
    ${action}
    <button class="ghost" data-billedit="${b.id}" title="แก้ไข / ประวัติ" aria-label="แก้ไขบิล ${esc(b.name)}">✏️</button>
  </div>`;
}

/**
 * หน้า "บิล & รายการประจำ": รายการเดียว แยกเป็น 2 กลุ่มตามสิ่งที่ระบบทำเมื่อถึงวัน
 * 🔔 เตือนแล้วรอกดจ่าย (ตาราง bills) · 🤖 จดให้เอง (ตาราง recurring)
 */
async function loadPlans() {
  const [bills, recur] = await Promise.all([api('/api/bills'), api('/api/recurring'), loadAccounts()]);
  billById = new Map(bills.map((b) => [String(b.id), b]));
  recurById = new Map(recur.map((r) => [r.id, r]));
  const el = $('#bills');
  if (!bills.length && !recur.length) {
    el.innerHTML = emptyState('ยังไม่มีบิลหรือรายการประจำ', 'เงินที่จ่ายหรือได้รับซ้ำทุกเดือน/ทุกปี เพิ่มในช่องด้านล่าง แล้วเลือกว่าจะให้ระบบเตือนให้กดจ่าย หรือจดให้เองอัตโนมัติ');
  } else {
    // บิลของเดือนนี้ก่อน แล้วตามด้วยรอบถัดไป · รายการประจำ: ที่ใช้อยู่ก่อน เรียงตามครั้งถัดไป
    const sortedBills = [...bills].sort((a, b) => (b.this_month - a.this_month) || a.due_date.localeCompare(b.due_date));
    const sortedRecur = [...recur].sort((a, b) => (b.active - a.active) || (a.next_date || '9').localeCompare(b.next_date || '9'));
    el.innerHTML = [
      bills.length ? `<h3 class="plan-head">🔔 เตือนแล้วรอกดจ่าย <small>เตือนใน LINE ก่อนครบกำหนด กด 💸 จ่าย แล้วจึงบันทึก</small></h3>${sortedBills.map(billRow).join('')}` : '',
      recur.length ? `<h3 class="plan-head">🤖 จดให้เอง <small>ถึงวันแล้วระบบบันทึกให้ ไม่ต้องกด</small></h3>${sortedRecur.map(recurRow).join('')}` : '',
    ].join('');
  }
  if (!planReady) { resetPlanForm(); planReady = true; }
  else if (!$('#planForm').contains(document.activeElement)) renderPlanAccounts();
}

/** จ่ายบิล: ถามยอดจริง (บิลยอดไม่คงที่ไม่ใส่ยอดตั้งต้นให้) */
async function payBill(b) {
  const amt = await ask({
    title: `💸 จ่าย ${b.name}`,
    message: b.variable ? `ยอดไม่คงที่ ประมาณ ${fmt(b.amount)} บาท` : '',
    input: { label: 'ยอดที่จ่ายจริง (บาท)', type: 'number', value: b.variable ? '' : String(b.amount), inputmode: 'decimal', min: '0.01', step: '0.01' },
    ok: 'บันทึกว่าจ่ายแล้ว',
    validate: (v) => (Number(v) > 0 ? '' : 'ใส่ยอดเงินมากกว่า 0'),
  });
  if (amt === null) return;
  const paid = await api(`/api/bills/${b.id}/pay`, { method: 'POST', body: JSON.stringify({ amount: Number(amt) }) });
  toast(`จ่าย ${b.name} ${fmt(amt)} บาทแล้ว (บันทึกเป็นรายจ่ายให้ด้วย)`);
  showBudgetAlerts(paid);
  refresh();
}

/** ยกเลิก "จ่ายแล้ว": ลบรายจ่ายที่สร้างตอนจ่ายด้วย */
async function unpayBill(b) {
  if (!await confirmBox(`ยกเลิกจ่าย "${b.name}"?`, 'บิลรอบนี้จะกลับเป็นยังไม่จ่าย และรายจ่ายที่บันทึกตอนกดจ่ายจะถูกลบด้วย', { ok: 'ยกเลิกจ่าย', danger: true })) return;
  const r = await api(`/api/bills/${b.id}/unpay`, { method: 'POST', body: '{}' });
  toast(r.deleted_tx ? `ยกเลิกจ่าย ${b.name} แล้ว (ลบรายจ่าย ${fmt(r.deleted_tx.amount)} บาท)` : `ยกเลิกจ่าย ${b.name} แล้ว`);
  refresh();
}

const checkedFreq = (name) => Number(document.querySelector(`input[name="${name}"]:checked`)?.value || 0);

/** ความถี่ + เดือน (รายปี) + จำนวนงวด จากฟอร์ม prefix = bill (เพิ่ม) / be (แก้) คืน { error } ถ้ายังไม่ครบ */
function billFormBody(prefix) {
  const freq = checkedFreq(`${prefix}Freq`);
  if (!freq) return { error: 'เลือกก่อนว่าบิลนี้จ่ายรายเดือนหรือรายปี' };
  const t = $(`#${prefix}Times`).value.trim();
  const times = t ? Number(t) : null;
  if (times !== null && !(Number.isInteger(times) && times >= 1 && times <= 120)) return { error: 'จำนวนงวดต้องเป็น 1–120 หรือเว้นว่าง' };
  return { freq_months: freq, start_month: freq === 12 ? $(`#${prefix}Start`).value : null, times };
}

// ---------- ฟอร์มเพิ่ม (ที่เดียว): เลือกก่อนว่าถึงวันแล้วให้ "เตือนแล้วรอกดจ่าย" (บิล) หรือ "จดให้เอง" (รายการประจำ) ----------
let planReady = false;
const planMode = () => document.querySelector('input[name="pMode"]:checked')?.value || '';
const PLAN_TEXT = {
  bill: {
    name: 'เช่น ค่าเน็ต, ค่าไฟ, ภาษีรถ', day: 'ครบกำหนดทุกวันที่', save: '🔔 เพิ่มบิล',
    hint: 'ระบบเตือนใน LINE ก่อนครบกำหนด (ตั้งจำนวนวันได้ที่หน้า "บัญชีของฉัน") แล้วรอคุณกด 💸 จ่าย จึงบันทึกเป็นรายจ่าย ตอนจ่ายแก้ยอดได้',
  },
  auto: {
    name: 'เช่น เงินเดือน, ค่าผ่อนรถ, ค่าห้อง', day: 'จดทุกวันที่', save: '🤖 เพิ่มรายการประจำ',
    hint: 'ถึงวันแล้วระบบบันทึกให้เอง ไม่เตือนและไม่ต้องกด · ระบบปิดอยู่วันนั้น เปิดมาจะจดย้อนหลังให้ (ไม่จดซ้ำ) · เลือกวันเริ่มย้อนหลัง = จดย้อนหลังให้ตั้งแต่วันนั้น',
  },
};

/** ตัวเลือกวันที่ 1–30 + สิ้นเดือน (31) */
function dayOptions(sel) {
  if ($(sel).options.length) return;
  $(sel).innerHTML = Array.from({ length: 30 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('') +
    '<option value="31">สิ้นเดือน</option>';
}

/** หมวดของชนิด type (รายจ่ายเริ่มที่หมวดบิล/ประจำ) คงหมวด keep ไว้ถ้ายังใช้ได้ */
function fillCats(sel, type, keep) {
  const cats = CATS.filter((c) => c.type === type);
  $(sel).innerHTML = cats.map((c) => `<option value="${esc(c.name)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('');
  const fallback = type === 'expense' ? cats.find((c) => /บิล|ประจำ/.test(c.name)) || cats[0] : cats[0];
  $(sel).value = cats.some((c) => c.name === keep) ? keep : fallback?.name ?? '';
}

function renderPlanAccounts() {
  const act = activeAccounts();
  const keep = Number($('#pAccount').value);
  $('#pAccount').innerHTML = accountOptions(act);
  const def = ACCOUNTS.find((a) => a.is_default);
  $('#pAccount').value = act.some((a) => a.id === keep) ? keep : def?.id ?? '';
  syncPlanForm();
}

function syncPlanForm() {
  const mode = planMode();
  $('#pBody').hidden = !mode;
  if (!mode) return;
  for (const el of $('#pBody').querySelectorAll('[data-mode]')) el.hidden = el.dataset.mode !== mode;
  const freq = mode === 'bill' ? checkedFreq('pFreq') : 1;
  $('#pMonthRow').hidden = !(mode === 'bill' && freq === 12);
  if (freq === 12 && !$('#pMonth').options.length) monthOptions('#pMonth', todayStr().slice(0, 7));
  $('#pAccountRow').hidden = mode !== 'auto' || activeAccounts().length < 2;
  const t = PLAN_TEXT[mode];
  $('#pName').placeholder = t.name;
  $('#pDayLabel').textContent = t.day;
  $('#pSave').textContent = t.save;
  $('#pHint').textContent = t.hint;
  $('#pTimesLabel').textContent = mode === 'bill' ? `จ่ายกี่${unitText(freq)} (ว่าง = ไม่มีกำหนด)` : 'จำนวนงวด (เดือน)';
  $('#pAmountLabel').textContent = mode === 'bill' && $('#pVariable').checked ? 'ยอดประมาณ (บาท)' : 'จำนวนเงิน (บาท)';
  fillCats('#pCategory', mode === 'auto' ? $('#pType').value : 'expense', $('#pCategory').value);
}

function resetPlanForm() {
  $('#planForm').reset();
  $('#pMonth').innerHTML = '';
  dayOptions('#pDay');
  $('#pDay').value = String(Math.min(Number(todayStr().slice(8)), 31));
  setDate('#pStart', todayStr());
  $('#pMsg').textContent = '';
  renderPlanAccounts();
}

for (const el of document.querySelectorAll('#planForm input[type=radio], #pType, #pVariable')) el.addEventListener('change', syncPlanForm);

$('#planForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const mode = planMode();
  const msg = $('#pMsg');
  msg.textContent = '';
  const fail = (text, el) => { msg.textContent = text; el?.focus(); };
  if (!mode) return toast('เลือกก่อนว่าถึงวันแล้วจะให้ระบบเตือน หรือจดให้เอง');
  const name = $('#pName').value.trim();
  const amount = Number(cleanMoney($('#pAmount').value));
  if (mode === 'bill' && !name) return fail('ใส่ชื่อบิลก่อนครับ', $('#pName'));
  if (!(amount > 0)) return fail('ใส่จำนวนเงินมากกว่า 0', $('#pAmount'));
  const freq = mode === 'bill' ? checkedFreq('pFreq') : 1;
  if (!freq) return fail('เลือกว่าบิลนี้จ่ายรายเดือนหรือรายปี', document.querySelector('input[name="pFreq"]'));
  const tRaw = $('#pTimes').value.trim();
  const times = tRaw ? Number(tRaw) : null;
  const maxTimes = mode === 'bill' ? 120 : 600;
  if (tRaw && !(Number.isInteger(times) && times >= 1 && times <= maxTimes)) {
    return fail(`จำนวนงวดต้องเป็น 1–${maxTimes} (เว้นว่าง = ไม่มีกำหนด)`, $('#pTimes'));
  }
  const day = Number($('#pDay').value);
  const btn = $('#pSave');
  btn.disabled = true;
  try {
    if (mode === 'bill') {
      const bill = await api('/api/bills', {
        method: 'POST',
        body: JSON.stringify({
          name, amount, due_day: day, category: $('#pCategory').value, variable: $('#pVariable').checked,
          freq_months: freq, start_month: freq === 12 ? $('#pMonth').value : null, times,
        }),
      });
      toast(`🔔 เพิ่มบิล "${bill.name}" แล้ว ระบบจะเตือนก่อนครบกำหนด`);
    } else {
      const body = {
        type: $('#pType').value, amount, note: name, category: $('#pCategory').value, day, times,
        start_date: $('#pStart').value || todayStr(),
      };
      if (!$('#pAccountRow').hidden) body.account_id = Number($('#pAccount').value) || null;
      const r = await api('/api/recurring', { method: 'POST', body: JSON.stringify(body) });
      const made = r.created.length;
      toast(`🤖 เพิ่ม "${recurName(r)}" แล้ว${made ? ` · จดให้แล้ว ${made} รายการ${made > 1 ? ' (รวมย้อนหลัง)' : ''}` : r.next_date ? ` · ระบบจะจดให้ ${dayName(r.next_date)}` : ''}`);
    }
    resetPlanForm();
    document.activeElement?.blur();
    await refresh();
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

// ---------- แก้ไขบิล + ประวัติ ----------
let billEditing = null;

function syncEditFreq() {
  const freq = checkedFreq('beFreq');
  $('#beStartRow').hidden = freq !== 12;
  $('#beTimesLabel').textContent = `จ่ายกี่${unitText(freq)}`;
}
for (const r of document.querySelectorAll('input[name="beFreq"]')) r.onchange = syncEditFreq;

async function openBill(b) {
  if (!b) return;
  billEditing = b;
  $('#beName').value = b.name;
  $('#beAmount').value = String(b.amount);
  $('#beVariable').checked = b.variable;
  $('#beDay').value = String(b.due_day);
  for (const r of document.querySelectorAll('input[name="beFreq"]')) r.checked = Number(r.value) === b.freq_months;
  $('#beTimes').value = b.times ? String(b.times) : '';
  monthOptions('#beStart', b.due_month);
  syncEditFreq();
  const cats = CATS.filter((c) => c.type === 'expense').map((c) => c.name);
  if (!cats.includes(b.category)) cats.unshift(b.category);
  $('#beCategory').innerHTML = cats.map((c) => `<option${c === b.category ? ' selected' : ''}>${esc(c)}</option>`).join('');
  $('#beMsg').textContent = '';
  $('#beInfo').textContent = b.done
    ? `จ่ายครบ ${b.times} งวดแล้ว (ยังต้องจ่ายต่อ เพิ่มจำนวนงวดด้านล่าง)`
    : [`${b.paid ? 'จ่ายรอบนี้แล้ว · ' : ''}รอบนี้ครบกำหนด ${thDate(b.due_date, { day: 'numeric', month: 'long', year: 'numeric' })}`, b.times ? `จ่ายแล้ว ${b.paid_count}/${b.times} งวด` : ''].filter(Boolean).join(' · ');
  $('#beHist').textContent = 'กำลังโหลดประวัติ…';
  $('#billDlg').showModal();
  $('#beName').focus();
  try {
    const h = await api(`/api/bills/${b.id}/history`);
    if (billEditing !== b) return;
    $('#beHist').innerHTML = h.payments.length
      ? `<h3>ประวัติการจ่าย (${h.payments.length} ครั้งล่าสุด${h.average ? ` · เฉลี่ย ${fmt(h.average)} บาท` : ''})</h3>
         <ul>${h.payments.map((t) => `<li><span>รอบ ${thDate(t.bill_month, { month: 'short', year: 'numeric' })} <span class="muted">· จ่าย ${thDate(t.date, { day: 'numeric', month: 'short' })}</span></span><b>${fmt(t.amount)}</b></li>`).join('')}</ul>`
      : '<p class="muted">ยังไม่มีประวัติการจ่ายในระบบ</p>';
  } catch {
    $('#beHist').textContent = 'โหลดประวัติไม่ได้';
  }
}

$('#beCancel').onclick = () => $('#billDlg').close();

$('#billEditForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const b = billEditing;
  const amount = Number(cleanMoney($('#beAmount').value));
  if (!(amount > 0)) { $('#beMsg').textContent = 'ใส่จำนวนเงินมากกว่า 0'; return; }
  const day = Number($('#beDay').value);
  if (!Number.isInteger(day) || day < 1 || day > 31) { $('#beMsg').textContent = 'วันที่ต้องเป็น 1–31'; return; }
  const plan = billFormBody('be');
  if (plan.error) { $('#beMsg').textContent = plan.error; return; }
  try {
    await api(`/api/bills/${b.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: $('#beName').value,
        amount,
        due_day: day,
        variable: $('#beVariable').checked,
        category: $('#beCategory').value,
        ...plan,
      }),
    });
    $('#billDlg').close();
    toast('บันทึกบิลแล้ว');
    refresh();
  } catch (e) {
    $('#beMsg').textContent = e.message;
  }
};

$('#beRemove').onclick = async () => {
  const b = billEditing;
  if (!await confirmBox(`ลบบิล "${b.name}"?`, 'รายจ่ายที่จ่ายไปแล้วจะยังอยู่', { ok: 'ลบบิล', danger: true })) return;
  try {
    await api(`/api/bills/${b.id}`, { method: 'DELETE' });
    $('#billDlg').close();
    toast('ลบบิลแล้ว');
    refresh();
  } catch (e) {
    $('#beMsg').textContent = e.message;
  }
};

// ================= ฟอร์มจดรายการ =================
setDate('#quickDate', todayStr());

$('#examples').onclick = (ev) => {
  if (ev.target.tagName !== 'BUTTON') return;
  $('#quickText').value = ev.target.textContent;
  $('#quickText').focus();
  updatePreview();
};

// ---------- พิมพ์ด่วน: ตัวอย่างผลการอ่านขณะพิมพ์ ----------
let previewTimer;
let previewSeq = 0;
const quickDateValue = () => ($('#quickDate').value !== todayStr() ? $('#quickDate').value : undefined);
const whenLabel = (date) => (date === todayStr() ? 'วันนี้' : dayName(date));

async function updatePreview() {
  const text = $('#quickText').value.trim();
  const box = $('#quickPreview');
  const seq = ++previewSeq;
  if (!text) { box.textContent = ''; box.className = 'preview'; return; }
  let r;
  try {
    r = await api('/api/parse', { method: 'POST', body: JSON.stringify({ text, date: quickDateValue() }) });
  } catch { return; } // ดูตัวอย่างไม่ได้ ก็ยังกดบันทึกได้ตามปกติ
  if (seq !== previewSeq) return; // มีคำขอใหม่กว่าแล้ว
  if (!r.ok) {
    box.className = 'preview bad';
    box.textContent = r.error || 'ยังอ่านไม่ออก ต้องมีชื่อและจำนวนเงิน เช่น ข้าว 60';
    return;
  }
  box.className = 'preview';
  box.innerHTML = `→ ${esc(r.icon)} <b>${esc(r.category)}</b>${r.note ? ' · ' + esc(r.note) : ''} · ` +
    `<span class="amt ${r.type}">${r.type === 'income' ? '+' : '-'}${fmt(r.amount)} บาท</span> · ${whenLabel(r.date)}` +
    (multiAccounts() && r.account ? ` · ${esc(r.account.icon)} ${esc(r.account.name)}` : '');
}
$('#quickText').addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 250);
});
$('#quickDate').addEventListener('change', updatePreview);

// ---------- เลือกวิธีจด: พิมพ์ด่วน / กรอกเอง (จำไว้ในเครื่อง) ----------
let addMode = (() => { try { return localStorage.getItem('addMode') === 'full' ? 'full' : 'quick'; } catch { return 'quick'; } })();

function setAddMode(mode, { remember = true } = {}) {
  addMode = mode === 'full' ? 'full' : 'quick';
  if (remember) try { localStorage.setItem('addMode', addMode); } catch {}
  $('#quickCard').hidden = addMode !== 'quick';
  $('#fullCard').hidden = addMode !== 'full';
  document.querySelectorAll('[data-addmode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.addmode === addMode)));
  if (addMode === 'full') renderFull();
}
document.querySelectorAll('[data-addmode]').forEach((b) => b.addEventListener('click', () => {
  setAddMode(b.dataset.addmode);
  (addMode === 'quick' ? $('#quickText') : $('#nAmount')).focus();
}));

// ---------- กรอกเอง ----------
const full = { type: 'expense', category: null, picked: false, guessed: null };

/** กดแป้นตัวเลข: ทศนิยมไม่เกิน 2 ตำแหน่ง ไม่เกิน 9 หลัก (ต่ำกว่า 1,000 ล้าน) */
function applyKey(cur, k) {
  if (k === 'back') return cur.slice(0, -1);
  if (k === '.') return cur.includes('.') ? cur : (cur || '0') + '.';
  if (!/^\d$/.test(k)) return cur;
  if (cur === '0') cur = '';
  const [int, dec] = (cur + k).split('.');
  if (dec !== undefined && dec.length > 2) return cur;
  if (int.length > 9) return cur;
  return cur + k;
}
/** พิมพ์จากคีย์บอร์ดเอง: เหลือเฉพาะตัวเลขและจุดตามกฎเดียวกับแป้น */
const cleanAmount = (s) => [...String(s).replace(/,/g, '')].reduce(applyKey, '');

function fullCategories() {
  return CATS.filter((c) => c.type === full.type);
}

function renderFull() {
  document.querySelectorAll('[data-ntype]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.ntype === full.type)));
  $('#nAmountBox').className = 'amount-box ' + full.type;
  const cats = fullCategories();
  if (full.category && !cats.some((c) => c.name === full.category)) { full.category = null; full.picked = false; }
  if (!full.category && cats.length === 1) full.category = cats[0].name; // รายรับมีหมวดเดียว
  $('#nCats').innerHTML = cats.map((c) => `<button type="button" role="radio" data-ncat="${esc(c.name)}"
    aria-checked="${c.name === full.category}"><span class="ic">${esc(c.icon)}</span>${esc(c.name)}</button>`).join('');
  $('#nCatHint').textContent = !full.picked && full.category && full.category === full.guessed && cats.length > 1
    ? `เดาหมวดจากรายละเอียดให้แล้ว (${full.category}) กดเปลี่ยนได้` : '';
  const amt = Number($('#nAmount').value);
  $('#nSave').textContent = amt > 0 ? `บันทึก${full.type === 'income' ? 'รายรับ' : 'รายจ่าย'} ${fmt(amt)} บาท` : 'บันทึก';
}

function resetFull({ keepDate = true } = {}) {
  $('#nAmount').value = '';
  $('#nNote').value = '';
  if (!keepDate || !$('#nDate').value) setDate('#nDate', todayStr());
  full.category = null; full.picked = false; full.guessed = null;
  $('#nMsg').textContent = '';
  renderFull();
}

$('#nPad').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-key]');
  if (!b) return;
  $('#nAmount').value = applyKey($('#nAmount').value, b.dataset.key);
  $('#nMsg').textContent = '';
  renderFull();
});
$('#nAmount').addEventListener('input', () => {
  const v = cleanAmount($('#nAmount').value);
  if (v !== $('#nAmount').value) $('#nAmount').value = v;
  renderFull();
});
document.querySelectorAll('[data-ntype]').forEach((b) => b.addEventListener('click', () => {
  full.type = b.dataset.ntype;
  guessFromNote();
  renderFull();
}));
$('#nCats').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-ncat]');
  if (!b) return;
  full.category = b.dataset.ncat;
  full.picked = true;
  renderFull();
});

// เดาหมวดจากรายละเอียด (ใช้ตัวแปลงเดียวกับพิมพ์ด่วน) จนกว่าผู้ใช้จะเลือกหมวดเอง
let guessTimer;
let guessSeq = 0;
async function guessFromNote() {
  if (full.picked) return;
  const note = $('#nNote').value.trim().replace(/#/g, '');
  const seq = ++guessSeq;
  if (!note || full.type !== 'expense') {
    full.guessed = null;
    if (full.type === 'expense') full.category = null;
    renderFull();
    return;
  }
  let r;
  try { r = await api('/api/parse', { method: 'POST', body: JSON.stringify({ text: `-${note} 1` }) }); } catch { return; }
  if (seq !== guessSeq || full.picked) return;
  full.guessed = r.ok && r.type === 'expense' ? r.category : null;
  full.category = full.guessed;
  renderFull();
}
$('#nNote').addEventListener('input', () => {
  clearTimeout(guessTimer);
  guessTimer = setTimeout(guessFromNote, 300);
});

$('#fullForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const amount = Number($('#nAmount').value);
  if (!(amount > 0)) {
    $('#nMsg').textContent = 'ใส่จำนวนเงินก่อนครับ';
    $('#nAmount').focus();
    return;
  }
  const note = $('#nNote').value.trim();
  const category = full.category || (full.type === 'income' ? 'รายรับ' : 'อื่นๆ');
  const btn = $('#nSave');
  btn.disabled = true;
  try {
    const tx = await api('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        type: full.type, amount, category, note, date: $('#nDate').value || todayStr(),
        account_id: multiAccounts() ? Number($('#nAccount').value) || undefined : undefined,
      }),
    });
    showBudgetAlerts(tx);
    toast(`✅ บันทึกแล้ว: ${tx.note || tx.category} ${fmt(tx.amount)} บาท (${tx.category})${accountSuffix(tx)}`, {
      action: {
        label: 'เลิกทำ',
        run: async () => {
          await api(`/api/transactions/${tx.id}`, { method: 'DELETE' });
          toast('ยกเลิกรายการนั้นแล้ว');
          loadAdd();
        },
      },
    });
    resetFull();
    $('#nAmount').focus();
    loadAdd();
  } catch (e) {
    $('#nMsg').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

// ---------- ใช้บ่อย: กดแล้วเติมฟอร์มกรอกเองให้ ตรวจแล้วกดบันทึก ----------
let frequentList = [];
async function loadFrequent() {
  frequentList = await api('/api/frequent');
  $('#frequentCard').hidden = !frequentList.length;
  $('#frequent').innerHTML = frequentList.map((f, i) =>
    `<button type="button" data-freq="${i}" title="จดไปแล้ว ${f.count} ครั้ง">${esc(f.icon)} ${esc(f.note)}<small>${f.type === 'income' ? '+' : ''}${fmt(f.amount)}</small></button>`).join('');
}
$('#frequent').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-freq]');
  const f = b && frequentList[Number(b.dataset.freq)];
  if (!f) return;
  setAddMode('full', { remember: false });
  full.type = f.type;
  full.category = f.category;
  full.picked = true;
  $('#nAmount').value = cleanAmount(String(f.amount));
  $('#nNote').value = f.note;
  if (!$('#nDate').value) setDate('#nDate', todayStr());
  $('#nMsg').textContent = '';
  renderFull();
  $('#fullCard').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  $('#nSave').focus();
});

async function loadAdd() {
  setAddMode(addMode, { remember: false });
  if (!$('#nDate').value) setDate('#nDate', todayStr());
  await Promise.all([loadToday(), loadFrequent().catch(() => { $('#frequentCard').hidden = true; })]);
}

$('#quickForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#quickMsg');
  const date = $('#quickDate').value;
  try {
    const tx = await api('/api/quick', {
      method: 'POST',
      body: JSON.stringify({ text: $('#quickText').value, date: date !== todayStr() ? date : undefined }),
    });
    showBudgetAlerts(tx);
    msg.className = 'msg ok';
    msg.textContent = `✅ บันทึกแล้ว: ${tx.note || tx.category} ${fmt(tx.amount)} บาท (${tx.category})${tx.date !== todayStr() ? ' · ' + dayName(tx.date) : ''}${accountSuffix(tx)}`;
    $('#quickText').value = '';
    $('#quickPreview').textContent = '';
    $('#quickText').focus();
    loadAdd();
  } catch (e) {
    msg.className = 'msg err';
    msg.textContent = e.message;
  }
};


// ================= เป้าหมายการออม =================
let goalById = new Map();
let goalEditing = null;

function goalTileText(list) {
  const open = list.filter((g) => !g.archived);
  if (!open.length) return 'ตั้งเป้าเก็บเงิน';
  const g = open.filter((x) => !x.done).sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999'))[0] || open[0];
  return `${g.name} ${g.percent}%${open.length > 1 ? ` · ${open.length} เป้า` : ''}`;
}

/** บรรทัดแผน: วันที่ต้องการ / ต้องเก็บเดือนละ / ช้ากว่าแผน (บอกด้วยข้อความ ไม่ใช้สีอย่างเดียว) */
function goalPlan(g) {
  if (g.done) return '<div class="goal-plan ok">🎉 ครบเป้าแล้ว เก่งมาก!</div>';
  const lines = [];
  if (g.overdue) lines.push(`<span class="warn">⏰ เลยวันที่ต้องการ (${dayName(g.deadline)}) แล้ว ยังขาด ${fmt(g.remaining)} บาท</span>`);
  else if (g.deadline) {
    const left = g.days_left === 0 ? 'วันนี้' : g.days_left <= 31 ? `อีก ${g.days_left} วัน` : `อีก ${g.months_left} เดือน`;
    lines.push(`📅 ภายใน ${dayName(g.deadline)} · ${left}`);
    lines.push(`💡 ต้องเก็บ${g.months_left === 1 ? 'อีก' : 'เดือนละ'} <b>${fmt(g.per_month)}</b> บาท${g.this_month > 0 ? ` · เดือนนี้เก็บแล้ว ${fmt(g.this_month)}` : ''}`);
    if (g.behind) lines.push(`<span class="warn">⚠️ ช้ากว่าแผน ${fmt(g.behind)} บาท</span>`);
  } else if (g.this_month > 0) lines.push(`เดือนนี้เก็บแล้ว ${fmt(g.this_month)} บาท`);
  return lines.length ? `<div class="goal-plan">${lines.join('<br>')}</div>` : '';
}

/** กระเป๋าของเป้า (ยังใช้อยู่) หรือ null */
const goalAccountOf = (g) => {
  const a = g.account_id ? accountById(g.account_id) : null;
  return a && !a.archived ? a : null;
};

function goalAccountLine(g) {
  const a = goalAccountOf(g);
  return a ? `<div class="goal-plan">🏦 เก็บไว้ใน ${esc(a.icon)} ${esc(a.name)} · ยอดในกระเป๋า ${money(a.balance)} บาท</div>` : '';
}

function goalRow(g) {
  const name = esc(g.name);
  const acts = g.archived
    ? `<button type="button" data-garch="off" data-id="${g.id}">เปิดใช้อีกครั้ง</button>
       <button class="ghost" data-gdel="${g.id}" data-name="${name}" aria-label="ลบเป้า ${name}" title="ลบ">✕</button>`
    : `<button type="button" class="primary" data-gsave="${g.id}">+ เก็บเงิน</button>
       ${g.saved > 0 ? `<button type="button" data-gtake="${g.id}">ถอน</button>` : ''}
       ${g.done ? `<button type="button" data-garch="on" data-id="${g.id}">ปิดเป้า</button>` : ''}
       <span class="goal-icons"><button class="ghost" data-ghist="${g.id}" aria-expanded="false" aria-controls="gHist${g.id}" aria-label="ประวัติการเก็บเงิน ${name}" title="ประวัติ">🕘</button>
       <button class="ghost edit" data-gedit="${g.id}" aria-label="แก้ไข ${name}" title="แก้ไข">✎</button>
       <button class="ghost" data-gdel="${g.id}" data-name="${name}" aria-label="ลบเป้า ${name}" title="ลบ">✕</button></span>`;
  return `<div class="goal${g.done ? ' done' : ''}${g.archived ? ' off' : ''}">
    <div class="goal-head"><b>${name}</b>${g.done ? '<span class="badge paid">ครบแล้ว</span>' : ''}<span class="pct">${g.percent}%</span></div>
    <div class="bud-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${g.percent}"
      aria-label="${name} เก็บได้ ${g.percent}% ของเป้า"><div class="bud-fill" style="width:${g.percent}%"></div></div>
    <div class="goal-nums">${fmt(g.saved)} / ${fmt(g.target)} บาท${g.done ? '' : ` · เหลือ ${fmt(g.remaining)}`}</div>
    ${goalAccountLine(g)}
    ${g.archived ? '' : goalPlan(g)}
    <div class="goal-acts">${acts}</div>
    <div class="goal-hist" id="gHist${g.id}" hidden></div>
  </div>`;
}

async function loadGoals() {
  const [r] = await Promise.all([api('/api/goals'), loadAccounts()]);
  goalById = new Map(r.goals.map((g) => [g.id, g]));
  const open = r.goals.filter((g) => !g.archived);
  const arch = r.goals.filter((g) => g.archived);
  $('#goalTotalRow').hidden = open.length < 2;
  $('#goalTotal').textContent = fmt(r.total_saved) + ' ฿';
  $('#goalList').innerHTML = open.length
    ? open.map(goalRow).join('')
    : emptyState('ยังไม่มีเป้าหมาย', 'ตั้งเป้า เช่น เที่ยวญี่ปุ่น 50,000 บาท ภายในเดือนมิถุนายน ระบบจะบอกว่าต้องเก็บเดือนละเท่าไร');
  $('#goalArchivedBox').hidden = !arch.length;
  $('#goalArchivedCount').textContent = arch.length;
  $('#goalArchived').innerHTML = arch.map(goalRow).join('');
  if (!goalEditing && !$('#goalForm').contains(document.activeElement)) resetGoalForm();
}

/** ช่องเลือกกระเป๋าของเป้า: แสดงเมื่อมีกระเป๋ามากกว่า 1 ใบ หรือเป้าที่แก้อยู่ผูกไว้แล้ว */
function renderGoalAccount(g = null) {
  const act = activeAccounts();
  const cur = g ? goalAccountOf(g) : null;
  $('#gAccount').innerHTML = '<option value="">ไม่ผูก (แค่จดว่ากันเงินไว้)</option>' + accountOptions(act);
  $('#gAccount').value = cur ? String(cur.id) : '';
  $('#gAccountRow').hidden = act.length < 2 && !cur;
}

function resetGoalForm() {
  goalEditing = null;
  $('#goalForm').reset();
  renderGoalAccount();
  setDate('#gDeadline', '');
  $('#gSavedRow').hidden = false;
  $('#goalFormTitle').textContent = '+ ตั้งเป้าใหม่';
  $('#gSave').textContent = 'ตั้งเป้า';
  $('#gCancel').hidden = true;
  $('#gMsg').textContent = '';
}

function openGoalEdit(g) {
  if (!g) return;
  goalEditing = g;
  $('#gName').value = g.name;
  $('#gTarget').value = String(g.target);
  setDate('#gDeadline', g.deadline || '');
  renderGoalAccount(g);
  $('#gSavedRow').hidden = true; // แก้ยอดที่เก็บ: ใช้ปุ่มเก็บเงิน/ถอน
  $('#goalFormTitle').textContent = `✏️ แก้ไข "${g.name}"`;
  $('#gSave').textContent = 'บันทึกการแก้ไข';
  $('#gCancel').hidden = false;
  $('#gMsg').textContent = '';
  $('#goalCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#gName').focus({ preventScroll: true });
}

$('#gCancel').onclick = () => resetGoalForm();

$('#goalForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#gMsg');
  msg.textContent = '';
  const target = Number(cleanMoney($('#gTarget').value));
  if (!$('#gName').value.trim()) { msg.textContent = 'ใส่ชื่อเป้าหมายก่อน'; $('#gName').focus(); return; }
  if (!(target > 0)) { msg.textContent = 'ใส่ยอดเป้าหมายมากกว่า 0'; $('#gTarget').focus(); return; }
  const savedRaw = cleanMoney($('#gSaved').value);
  if (!goalEditing && savedRaw && !(Number(savedRaw) >= 0)) { msg.textContent = 'ยอดที่เก็บไว้แล้วต้องเป็นตัวเลข'; $('#gSaved').focus(); return; }
  const body = { name: $('#gName').value, target, deadline: $('#gDeadline').value || null };
  if (!goalEditing && savedRaw) body.saved = Number(savedRaw);
  const old = goalEditing;
  if (old && body.deadline === old.deadline) delete body.deadline; // ไม่ได้เปลี่ยน (เป้าที่เลยกำหนดแล้วแก้ชื่อได้)
  if (!$('#gAccountRow').hidden) {
    const acc = $('#gAccount').value ? Number($('#gAccount').value) : null;
    if (!old || acc !== (goalAccountOf(old)?.id ?? null)) body.account_id = acc;
    if (old && acc !== (goalAccountOf(old)?.id ?? null) && old.saved > 0
      && !await confirmBox('เปลี่ยนกระเป๋าของเป้า?', `เงินที่เก็บไว้แล้ว ${fmt(old.saved)} บาท จะไม่ย้ายตามให้ (ย้ายเองได้ที่ "โอน" ในหน้ากระเป๋าเงิน) ต่อไปเก็บเงินจะใช้กระเป๋าใหม่`, { ok: 'เปลี่ยน' })) return;
  }
  const btn = $('#gSave');
  btn.disabled = true;
  try {
    const g = old
      ? await api(`/api/goals/${old.id}`, { method: 'PATCH', body: JSON.stringify(body) })
      : await api('/api/goals', { method: 'POST', body: JSON.stringify(body) });
    toast(old ? `✏️ แก้ไข "${g.name}" แล้ว` : `🐷 ตั้งเป้า "${g.name}" แล้ว${g.per_month ? ` · ต้องเก็บเดือนละ ${fmt(g.per_month)} บาท` : ''}`);
    resetGoalForm();
    document.activeElement?.blur();
    await loadGoals();
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

/** เก็บ (+1) / ถอน (−1) ถามจำนวนก่อน */
async function goalMoneyAsk(g, sign) {
  if (!g) return;
  const home = goalAccountOf(g);
  const others = activeAccounts();
  // ค่าเริ่มต้น: กระเป๋าหลัก (ถ้ากระเป๋าหลักคือกระเป๋าของเป้า ใช้ใบอื่นใบแรก)
  const pick = others.find((a) => a.is_default && a.id !== home?.id) || others.find((a) => a.id !== home?.id);
  const select = home && pick ? {
    label: sign > 0 ? `โอนจากกระเป๋า → ${home.name}` : `${home.name} → โอนเข้ากระเป๋า`,
    options: others.map((a) => ({ value: String(a.id), text: a.id === home.id ? `${a.icon} ${a.name} (ไม่โอน เงินอยู่ในนี้แล้ว)` : `${a.icon} ${a.name} · ${money(a.balance)}` })),
    value: String(pick.id),
  } : null;
  const res = await ask({
    select,
    title: sign > 0 ? `🐷 เก็บเข้า "${g.name}"` : `↩️ ถอนจาก "${g.name}"`,
    message: sign > 0
      ? (g.per_month && !g.done ? `ต้องเก็บเดือนละ ${fmt(g.per_month)} บาท` : `เก็บแล้ว ${fmt(g.saved)} / ${fmt(g.target)} บาท`)
      : `ถอนได้ไม่เกิน ${fmt(g.saved)} บาท`,
    input: { label: 'จำนวนเงิน (บาท)', type: 'number', inputmode: 'decimal', min: '0.01', step: '0.01', value: sign > 0 && g.per_month && !g.done ? String(g.per_month) : '' },
    ok: sign > 0 ? 'เก็บเงิน' : 'ถอนเงิน',
    validate: (v) => (!(Number(v) > 0) ? 'ใส่จำนวนเงินมากกว่า 0' : sign < 0 && Number(v) > g.saved ? `ถอนได้ไม่เกิน ${fmt(g.saved)} บาท` : ''),
  });
  if (res === null) return;
  const amt = select ? res.value : res;
  const body = { amount: sign * Number(amt) };
  if (select) body.account_id = Number(res.choice);
  const r = await api(`/api/goals/${g.id}/entries`, { method: 'POST', body: JSON.stringify(body) });
  const done = r.goal.done && !g.done;
  const moved = r.entry.transfer_id ? ` · โอน ${r.entry.from_name} → ${r.entry.to_name}` : '';
  toast((done ? `🎉 ครบเป้า "${g.name}" แล้ว เก่งมาก!` : sign > 0 ? `🐷 เก็บเข้า "${g.name}" ${fmt(amt)} บาท · ${r.goal.percent}%` : `↩️ ถอนจาก "${g.name}" ${fmt(amt)} บาท`) + moved, {
    action: {
      label: 'เลิกทำ',
      run: async () => {
        await api(`/api/goals/${g.id}/entries/${r.entry.id}`, { method: 'DELETE' });
        toast('ยกเลิกแล้ว');
        loadGoals();
      },
    },
  });
  await loadGoals();
}

async function toggleGoalHistory(btn) {
  const id = Number(btn.dataset.ghist);
  const box = $(`#gHist${id}`);
  const open = box.hidden;
  btn.setAttribute('aria-expanded', String(open));
  if (!open) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = '<div class="muted small">กำลังโหลด…</div>';
  const rows = await api(`/api/goals/${id}/entries`);
  box.innerHTML = rows.length
    ? rows.map((e) => `<div class="goal-entry">
        <span>${dayName(e.date)}${e.note ? ' · ' + esc(e.note) : ''}${e.source === 'line' ? ' · LINE' : ''}${e.transfer_id && e.from_name ? ` · 🔁 ${esc(e.from_name)} → ${esc(e.to_name)}` : ''}</span>
        <span class="amt ${e.amount > 0 ? 'income' : 'expense'}">${e.amount > 0 ? '+' : '-'}${fmt(Math.abs(e.amount))}</span>
        <button class="ghost" data-gentdel="${e.id}" data-goal="${id}"${e.transfer_id ? ' data-moved="1"' : ''} aria-label="ลบรายการ ${dayName(e.date)} ${fmt(Math.abs(e.amount))} บาท" title="ลบ">✕</button>
      </div>`).join('')
    : '<div class="muted small">ยังไม่มีการเก็บเงิน</div>';
}

// ================= นำเข้า CSV =================
// ไฟล์อ่านในเครื่อง แล้วส่งข้อความให้ server ตรวจ (ดูตัวอย่าง) ก่อนกดนำเข้าจริง
const IMP_FIELDS = [
  ['date', 'วันที่', true], ['amount', 'จำนวนเงิน', true], ['type', 'ประเภท (รับ/จ่าย)'],
  ['note', 'รายละเอียด'], ['category', 'หมวด'], ['account', 'กระเป๋า'],
];
const imp = { text: '', name: '', header: undefined, mapping: undefined, defaultType: 'expense', last: null, result: null, seq: 0 };

/** UTF-8 ก่อน ถ้าไม่ใช่ (Excel ภาษาไทยรุ่นเก่าบันทึกเป็น TIS-620) ใช้ windows-874 */
function decodeCsv(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-874').decode(buf);
  }
}

function resetImport({ clearFile = true } = {}) {
  Object.assign(imp, { text: '', name: '', header: undefined, mapping: undefined, defaultType: 'expense', last: null });
  if (clearFile) $('#impFile').value = '';
  $('#impMapCard').hidden = true;
  $('#impCheckCard').hidden = true;
  $('#impMap').dataset.sig = '';
}

$('#impFile').onchange = async () => {
  const f = $('#impFile').files[0];
  $('#impFileMsg').textContent = '';
  $('#impMsg').textContent = '';
  if (!f) return;
  if (f.size > 3 * 1024 * 1024) {
    $('#impFileMsg').textContent = 'ไฟล์ใหญ่เกิน 3 MB แบ่งเป็นหลายไฟล์ก่อนนะครับ';
    return;
  }
  const text = decodeCsv(await f.arrayBuffer());
  resetImport({ clearFile: false }); // ไฟล์ใหม่: ล้างตัวเลือกเดิม แต่ช่องไฟล์ยังแสดงชื่อไฟล์ที่เลือก
  Object.assign(imp, { text, name: f.name });
  $('#impDoneCard').hidden = true;
  await importPreview();
};

async function importPreview() {
  const seq = ++imp.seq;
  const body = { text: imp.text, default_type: imp.defaultType };
  if (imp.header !== undefined) body.header = imp.header;
  if (imp.mapping) body.mapping = imp.mapping;
  try {
    const r = await api('/api/import/preview', { method: 'POST', body: JSON.stringify(body) });
    if (seq === imp.seq) renderImport(r); // เปลี่ยนตัวเลือกเร็วๆ: ใช้เฉพาะผลล่าสุด
  } catch (e) {
    if (seq !== imp.seq) return;
    $('#impFileMsg').textContent = e.message;
    $('#impMapCard').hidden = true;
    $('#impCheckCard').hidden = true;
  }
}

const impCount = (r = imp.last) => (r ? r.counts.ok + ($('#impSkip').checked ? 0 : r.counts.dup) : 0);

function impRow(t) {
  return `<div class="imp-row">
    <span class="ic" aria-hidden="true">${esc(t.icon || '')}</span>
    <div class="main"><div class="note">${esc(t.note || t.category)}</div>
      <div class="sub">${dayName(t.date)} · ${esc(t.category)}${t.account ? ' · ' + esc(t.account) : ''}</div></div>
    <div class="amt ${t.type}">${t.type === 'income' ? '+' : '-'}${fmt(t.amount)}</div>
  </div>`;
}

function renderImport(r) {
  Object.assign(imp, { last: r, header: r.header, mapping: r.mapping, defaultType: r.default_type });
  $('#impMapCard').hidden = false;
  $('#impCheckCard').hidden = false;
  $('#impFileInfo').textContent = `📄 ${imp.name} · ${fmt(r.total)} แถว`;
  $('#impHeader').checked = r.header;

  // สร้างช่องเลือกใหม่เฉพาะเมื่อคอลัมน์เปลี่ยน (ไม่ให้โฟกัสหลุดระหว่างเลือก)
  const map = $('#impMap');
  const sig = r.headers.join('\u0001');
  if (map.dataset.sig !== sig) {
    map.dataset.sig = sig;
    const opts = '<option value="-1">— ไม่มี —</option>' + r.headers.map((h, i) => `<option value="${i}">${esc(h)}</option>`).join('');
    map.innerHTML = IMP_FIELDS.map(([f, label, need]) =>
      `<label><span>${label}${need ? ' *' : ''}</span><select data-impfield="${f}">${opts}</select></label>`).join('');
  }
  for (const s of map.querySelectorAll('select')) s.value = String(r.mapping[s.dataset.impfield]);
  $('#impDefaultRow').hidden = r.mapping.type >= 0;
  $('#impDefault').value = r.default_type;

  const fieldOf = Object.fromEntries(IMP_FIELDS.filter(([f]) => r.mapping[f] >= 0).map(([f, label]) => [r.mapping[f], label]));
  $('#impSample').innerHTML = r.sample.length ? `<table class="imp-sample"><caption class="sr-only">ตัวอย่าง 3 แถวแรกในไฟล์</caption>
    <thead><tr>${r.headers.map((h, i) => `<th scope="col">${esc(h)}${fieldOf[i] ? `<small>→ ${fieldOf[i]}</small>` : ''}</th>`).join('')}</tr></thead>
    <tbody>${r.sample.map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '';

  const c = r.counts;
  $('#impCounts').innerHTML = r.problem
    ? `<div class="msg err">${esc(r.problem)}</div>`
    : `<span class="ok">✓ พร้อมนำเข้า <b>${fmt(c.ok)}</b></span>${c.dup ? `<span class="dup">ซ้ำ <b>${fmt(c.dup)}</b></span>` : ''}${c.error ? `<span class="bad">อ่านไม่ได้ <b>${fmt(c.error)}</b></span>` : ''}`;
  $('#impSkipRow').hidden = !c.dup;

  const more = (shown, total) => (total > shown ? `<li class="muted">… และอีก ${fmt(total - shown)} รายการ</li>` : '');
  const parts = [];
  if (r.errors.length) {
    parts.push(`<details class="imp-box bad" open><summary>⚠️ อ่านไม่ได้ ${fmt(c.error)} แถว (จะข้ามไป)</summary><ul>
      ${r.errors.map((e) => `<li>แถว ${e.line}: ${esc(e.error)}</li>`).join('')}${more(r.errors.length, c.error)}</ul></details>`);
  }
  if (r.dups.length) {
    parts.push(`<details class="imp-box dup"><summary>🔁 ซ้ำกับที่มีอยู่แล้ว ${fmt(c.dup)} รายการ</summary><ul>
      ${r.dups.map((t) => `<li>แถว ${t.line}: ${dayName(t.date)} · ${esc(t.note || t.category)} ${fmt(t.amount)}</li>`).join('')}${more(r.dups.length, c.dup)}</ul></details>`);
  }
  if (r.warnings.length) parts.push(`<div class="hint">${r.warnings.map(esc).join('<br>')}</div>`);
  if (r.new_categories.length) parts.push(`<div class="hint">หมวดใหม่ที่ยังไม่มีในระบบ: ${r.new_categories.map(esc).join(', ')}</div>`);
  $('#impProblems').innerHTML = parts.join('');

  $('#impPreviewTitle').hidden = !r.preview.length;
  $('#impPreview').innerHTML = r.preview.map(impRow).join('') +
    (c.ok > r.preview.length ? `<div class="muted small">แสดง ${r.preview.length} รายการแรกจาก ${fmt(c.ok)}</div>` : '');
  renderImportButton();
}

function renderImportButton() {
  const n = impCount();
  const btn = $('#impGo');
  btn.hidden = !imp.last || !!imp.last.problem;
  btn.disabled = !n;
  btn.textContent = n ? `นำเข้า ${fmt(n)} รายการ` : 'ไม่มีรายการให้นำเข้า';
}

$('#impHeader').onchange = () => {
  imp.header = $('#impHeader').checked;
  imp.mapping = undefined; // ชื่อคอลัมน์เปลี่ยน → ให้ระบบเดาใหม่
  importPreview();
};
$('#impMap').onchange = () => {
  imp.mapping = Object.fromEntries([...$('#impMap').querySelectorAll('select')].map((s) => [s.dataset.impfield, Number(s.value)]));
  importPreview();
};
$('#impDefault').onchange = () => {
  imp.defaultType = $('#impDefault').value;
  importPreview();
};
$('#impSkip').onchange = renderImportButton;

$('#impGo').onclick = async () => {
  const btn = $('#impGo');
  $('#impMsg').textContent = '';
  btn.disabled = true;
  try {
    const r = await api('/api/import', {
      method: 'POST',
      body: JSON.stringify({ text: imp.text, header: imp.header, mapping: imp.mapping, default_type: imp.defaultType, skip_duplicates: $('#impSkip').checked }),
    });
    imp.result = r;
    const range = r.from === r.to ? dayName(r.from) : `${dayName(r.from)} – ${dayName(r.to)}`;
    $('#impDoneText').textContent = [
      `นำเข้า ${fmt(r.imported)} รายการ (${range})`,
      r.skipped_dup ? `ข้ามรายการซ้ำ ${fmt(r.skipped_dup)}` : '',
      r.skipped_error ? `ข้ามแถวที่อ่านไม่ได้ ${fmt(r.skipped_error)}` : '',
    ].filter(Boolean).join(' · ');
    resetImport();
    $('#impDoneCard').hidden = false;
    toast(`📥 นำเข้าแล้ว ${fmt(r.imported)} รายการ`);
    loadAccounts().catch(() => {});
  } catch (e) {
    $('#impMsg').textContent = e.message;
    btn.disabled = false;
  }
};

$('#impUndo').onclick = async () => {
  const r = imp.result;
  if (!r) return;
  if (!await confirmBox(`ยกเลิกการนำเข้า ${fmt(r.imported)} รายการ?`, 'รายการที่นำเข้าครั้งนี้จะถูกลบทั้งหมด รายการอื่นไม่เกี่ยว', { ok: 'ยกเลิกการนำเข้า', danger: true })) return;
  try {
    const d = await api('/api/import/undo', { method: 'POST', body: JSON.stringify({ ids: r.ids }) });
    imp.result = null;
    $('#impDoneCard').hidden = true;
    toast(`ยกเลิกการนำเข้าแล้ว (ลบ ${fmt(d.deleted)} รายการ)`);
  } catch (e) { showError(e); }
};

// ================= รายการประจำอัตโนมัติ (แสดงในหน้า "บิล & รายการประจำ" แก้ไขใน dialog) =================
let recurById = new Map();
let recurEditing = null;
const recurDayLabel = (day) => (day >= 31 ? 'ทุกสิ้นเดือน' : `ทุกวันที่ ${day}`);
const recurName = (r) => r.note || r.category;

function recurBadge(r) {
  if (r.ended) return '<span class="badge paid">🏁 ครบแล้ว</span>';
  if (!r.active) return '<span class="badge">⏸ หยุดไว้</span>';
  return r.next_date ? `<span class="badge">จดให้ ${esc(thDate(r.next_date, { day: 'numeric', month: 'short' }))}</span>` : '';
}

/** แถวเดียวกับบิล: ชื่อ (กดแก้) ป้ายครั้งถัดไป | ยอด | หยุด/ใช้ต่อ | ✏️ */
function recurRow(r) {
  const acc = multiAccounts() && r.account_id && accountById(r.account_id);
  const sub = [recurDayLabel(r.day), r.times ? `งวด ${Math.min(r.runs, r.times)}/${r.times}` : '', r.type === 'income' ? 'รายรับ' : '', acc ? acc.name : '']
    .filter(Boolean).join(' · ');
  const name = esc(recurName(r));
  const action = r.ended
    ? '<span></span>'
    : `<button class="ghost" data-ractive="${r.active ? 'off' : 'on'}" data-id="${r.id}" aria-label="${r.active ? 'หยุด' : 'ใช้ต่อ'} ${name}" title="${r.active ? 'หยุดชั่วคราว' : 'ใช้ต่อ'}">${r.active ? '⏸ หยุด' : '▶ ใช้ต่อ'}</button>`;
  return `<div class="bill${r.active ? '' : ' off'}">
    <div class="bill-name"><button type="button" class="link" data-redit="${r.id}" aria-label="แก้ไข ${name}">${name}</button>${recurBadge(r)}<span class="muted small">${esc(sub)}</span></div>
    <div class="amt${r.type === 'income' ? ' income' : ''}">${r.type === 'income' ? '+' : ''}${fmt(r.amount)}</div>
    ${action}
    <button class="ghost" data-redit="${r.id}" title="แก้ไข" aria-label="แก้ไข ${name}">✏️</button>
  </div>`;
}

function renderRecurPickers(accountId = Number($('#rAccount').value) || null) {
  const act = activeAccounts();
  const cur = accountId && accountById(accountId);
  // กระเป๋าที่ปิดใช้ไปแล้วแต่รายการนี้ยังเลือกอยู่: แสดงไว้ให้เห็น
  const list = cur && cur.archived ? [...act, cur] : act;
  $('#rAccount').innerHTML = accountOptions(list);
  const def = ACCOUNTS.find((a) => a.is_default);
  $('#rAccount').value = cur ? cur.id : def?.id ?? '';
  $('#rAccountRow').hidden = list.length < 2;
}

function openRecurEdit(r) {
  if (!r) return;
  recurEditing = r;
  dayOptions('#rDay');
  $('#rType').value = r.type;
  fillCats('#rCategory', r.type, r.category);
  $('#rAmount').value = String(r.amount);
  $('#rNote').value = r.note;
  $('#rDay').value = String(Math.min(r.day, 31));
  $('#rTimes').value = r.times ? String(r.times) : '';
  setDate('#rStart', r.start_date);
  renderRecurPickers(r.account_id);
  $('#recurFormTitle').textContent = `🤖 แก้ไข "${recurName(r)}"`;
  $('#rInfo').textContent = r.ended
    ? `ครบ ${r.times} งวดแล้ว เพิ่มจำนวนงวดถ้าจะใช้ต่อ`
    : ['ระบบจดให้เองเมื่อถึงวัน', !r.active ? 'หยุดไว้อยู่' : r.next_date ? `ครั้งถัดไป ${dayName(r.next_date)}` : '', r.times ? `จดแล้ว ${Math.min(r.runs, r.times)}/${r.times} งวด` : ''].filter(Boolean).join(' · ');
  $('#rMsg').textContent = '';
  $('#recurDlg').showModal();
  $('#rAmount').focus();
}

$('#rType').onchange = () => fillCats('#rCategory', $('#rType').value, $('#rCategory').value);
$('#rCancel').onclick = () => $('#recurDlg').close();
$('#recurDlg').addEventListener('close', () => { recurEditing = null; });

$('#recurForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const old = recurEditing;
  if (!old) return;
  const msg = $('#rMsg');
  msg.textContent = '';
  const amount = Number(cleanMoney($('#rAmount').value));
  if (!(amount > 0)) {
    msg.textContent = 'ใส่จำนวนเงินมากกว่า 0';
    $('#rAmount').focus();
    return;
  }
  const timesRaw = $('#rTimes').value.trim();
  const times = timesRaw ? Number(timesRaw) : null;
  if (timesRaw && !(Number.isInteger(times) && times >= 1)) {
    msg.textContent = 'จำนวนงวดต้องเป็นจำนวนเต็มตั้งแต่ 1 (เว้นว่าง = ไม่มีกำหนด)';
    $('#rTimes').focus();
    return;
  }
  const body = {
    type: $('#rType').value, amount, note: $('#rNote').value.trim(), category: $('#rCategory').value,
    day: Number($('#rDay').value), times,
  };
  if (!$('#rAccountRow').hidden) body.account_id = Number($('#rAccount').value) || null;
  const start = $('#rStart').value || todayStr();
  if (start !== old.start_date) body.start_date = start;
  const btn = $('#rSave');
  btn.disabled = true;
  try {
    const r = await api(`/api/recurring/${old.id}`, { method: 'PATCH', body: JSON.stringify(body) });
    const made = r.created.length;
    $('#recurDlg').close();
    toast(`✏️ แก้ไข "${recurName(r)}" แล้ว${made ? ` · จดให้แล้ว ${made} รายการ${made > 1 ? ' (รวมย้อนหลัง)' : ''}` : r.next_date ? ` · ครั้งถัดไป ${dayName(r.next_date)}` : ''}`);
    await refresh();
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

$('#rRemove').onclick = async () => {
  const r = recurEditing;
  if (!r) return;
  if (!await confirmBox(`ลบรายการประจำ "${recurName(r)}"?`, 'รายการที่ระบบจดให้ไปแล้วยังอยู่ครบ', { ok: 'ลบ', danger: true })) return;
  try {
    await api(`/api/recurring/${r.id}`, { method: 'DELETE' });
    $('#recurDlg').close();
    toast('ลบรายการประจำแล้ว');
    refresh();
  } catch (e) {
    $('#rMsg').textContent = e.message;
  }
};

// ================= ปุ่มในรายการ =================
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button, .tx[data-edit]');
  if (!t || t.closest('dialog')) return; // ปุ่มใน modal มีตัวจัดการของตัวเอง
  try {
    if (t.dataset.edit) {
      openEdit(txById.get(t.dataset.edit));
    } else if (t.dataset.pay) {
      await payBill(billById.get(t.dataset.pay));
    } else if (t.dataset.unpay) {
      await unpayBill(billById.get(t.dataset.unpay));
    } else if (t.dataset.billedit) {
      await openBill(billById.get(t.dataset.billedit));
    } else if ('unlinkme' in t.dataset) {
      if (!await confirmBox('ยกเลิกการเชื่อม LINE?', 'จดผ่าน LINE ไม่ได้จนกว่าจะเชื่อมใหม่', { ok: 'ยกเลิกการเชื่อม', danger: true })) return;
      me = await api('/api/me/line', { method: 'DELETE' });
      renderAccount();
      toast('ยกเลิกการเชื่อม LINE แล้ว');
    } else if (t.dataset.renameuser) {
      const name = await ask({
        title: 'เปลี่ยนชื่อที่แสดง',
        input: { label: 'ชื่อใหม่', value: t.dataset.name, maxlength: '50' },
        ok: 'บันทึก',
        validate: (v) => (v.trim() ? '' : 'ใส่ชื่อก่อนครับ'),
      });
      if (name === null) return;
      await api(`/api/users/${t.dataset.renameuser}`, { method: 'PATCH', body: JSON.stringify({ name }) });
      if (Number(t.dataset.renameuser) === me.id) { me = await api('/api/me'); renderAccount(); }
      toast('เปลี่ยนชื่อแล้ว');
      loadUsers();
    } else if (t.dataset.resetpw) {
      const pw = await ask({
        title: `ตั้งรหัสผ่านใหม่ให้ ${t.dataset.name}`,
        input: { label: 'รหัสผ่านใหม่ (8 ตัวขึ้นไป) สุ่มไว้ให้แล้ว แก้ได้', value: randomPassword(), maxlength: '200' },
        ok: 'ตั้งรหัสนี้',
        validate: (v) => (v.length >= 8 ? '' : 'รหัสผ่านต้องยาว 8 ตัวขึ้นไป'),
      });
      if (pw === null) return;
      await api(`/api/users/${t.dataset.resetpw}/password`, { method: 'POST', body: JSON.stringify({ password: pw }) });
      const copy = await ask({
        title: '🔑 ตั้งรหัสผ่านใหม่แล้ว',
        message: 'ส่งรหัสนี้ให้เจ้าของบัญชี ทุกเครื่องที่เขาล็อกอินไว้ต้องเข้าสู่ระบบใหม่',
        input: { label: 'รหัสผ่านใหม่', value: pw, readonly: true },
        ok: 'คัดลอก',
        cancel: 'ปิด',
      });
      if (copy !== null) copyText(pw);
    } else if (t.dataset.newcode) {
      await api(`/api/users/${t.dataset.newcode}/link-code`, { method: 'POST' });
      toast('เปลี่ยนรหัสเชื่อมแล้ว');
      loadUsers();
    } else if (t.dataset.unlink) {
      if (!await confirmBox(`ยกเลิกการเชื่อม LINE ของ ${t.dataset.name}?`, 'จะจดผ่าน LINE ไม่ได้จนกว่าจะเชื่อมใหม่', { ok: 'ยกเลิกการเชื่อม', danger: true })) return;
      await api(`/api/users/${t.dataset.unlink}/line`, { method: 'DELETE' });
      if (Number(t.dataset.unlink) === me.id) me = await api('/api/me');
      toast('ยกเลิกการเชื่อม LINE แล้ว');
      loadUsers();
    } else if (t.dataset.deluser) {
      if (!await confirmBox(`ลบผู้ใช้ "${t.dataset.name}"?`, 'รายการและบิลทั้งหมดของเขาจะถูกลบด้วย และกู้คืนไม่ได้', { ok: 'ลบผู้ใช้', danger: true })) return;
      await api(`/api/users/${t.dataset.deluser}`, { method: 'DELETE' });
      toast('ลบผู้ใช้แล้ว');
      loadUsers();
    } else if (t.dataset.wallet) {
      openWallet(accountById(Number(t.dataset.wallet)));
    } else if (t.dataset.xdel) {
      if (!await confirmBox(`ลบการโอน ${t.dataset.name}?`, 'ยอดในทั้งสองกระเป๋าจะกลับเป็นเหมือนก่อนโอน', { ok: 'ลบการโอน', danger: true })) return;
      await api(`/api/transfers/${t.dataset.xdel}`, { method: 'DELETE' });
      toast('ลบการโอนแล้ว');
      loadWallets();
    } else if (t.dataset.gsave) {
      await goalMoneyAsk(goalById.get(Number(t.dataset.gsave)), 1);
    } else if (t.dataset.gtake) {
      await goalMoneyAsk(goalById.get(Number(t.dataset.gtake)), -1);
    } else if (t.dataset.ghist) {
      await toggleGoalHistory(t);
    } else if (t.dataset.gedit) {
      openGoalEdit(goalById.get(Number(t.dataset.gedit)));
    } else if (t.dataset.garch) {
      const on = t.dataset.garch === 'on';
      const g = await api(`/api/goals/${t.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ archived: on }) });
      toast(on ? `ปิดเป้า "${g.name}" แล้ว (ดูได้ใน "เป้าที่ปิดแล้ว")` : `เปิดเป้า "${g.name}" อีกครั้งแล้ว`);
      loadGoals();
    } else if (t.dataset.gdel) {
      const g = goalById.get(Number(t.dataset.gdel));
      if (!await confirmBox(`ลบเป้า "${t.dataset.name}"?`, `เก็บไว้แล้ว ${fmt(g?.saved ?? 0)} บาท ประวัติการเก็บเงินของเป้านี้จะหายทั้งหมด (ไม่กระทบรายรับรายจ่าย${g && goalAccountOf(g) ? ` และเงินใน ${goalAccountOf(g).name} ยังอยู่เหมือนเดิม` : ''})`, { ok: 'ลบเป้า', danger: true })) return;
      await api(`/api/goals/${t.dataset.gdel}`, { method: 'DELETE' });
      if (goalEditing?.id === Number(t.dataset.gdel)) resetGoalForm();
      toast('ลบเป้าแล้ว');
      loadGoals();
    } else if (t.dataset.gentdel) {
      if (!await confirmBox('ลบรายการเก็บเงินนี้?', t.dataset.moved ? 'ยอดที่เก็บของเป้านี้จะเปลี่ยนตาม และยกเลิกการโอนเงินระหว่างกระเป๋าของรายการนี้ด้วย' : 'ยอดที่เก็บของเป้านี้จะเปลี่ยนตาม', { ok: 'ลบ', danger: true })) return;
      await api(`/api/goals/${t.dataset.goal}/entries/${t.dataset.gentdel}`, { method: 'DELETE' });
      toast('ลบรายการแล้ว');
      await loadGoals();
      const hb = document.querySelector(`[data-ghist="${t.dataset.goal}"]`);
      if (hb) await toggleGoalHistory(hb); // เปิดประวัติค้างไว้ให้เห็นผล
    } else if (t.dataset.redit) {
      openRecurEdit(recurById.get(Number(t.dataset.redit)));
    } else if (t.dataset.ractive) {
      const on = t.dataset.ractive === 'on';
      const r = await api(`/api/recurring/${t.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ active: on }) });
      toast(on
        ? `▶️ ใช้ "${recurName(r)}" ต่อแล้ว${r.created.length ? ` · จดให้ ${r.created.length} รายการ` : ''} (ช่วงที่หยุดไว้ไม่จดย้อนหลัง)`
        : `⏸️ หยุด "${recurName(r)}" ไว้แล้ว ระบบจะไม่จดจนกว่าจะกดใช้ต่อ`);
      refresh();
    } else if ('clearfilters' in t.dataset) {
      $('#fClear').click();
    } else if (t.dataset.themeSet) {
      setTheme(t.dataset.themeSet);
    }
  } catch (e) { showError(e); }
});

// ================= แก้ไขรายการ =================
let editing = null;

async function loadCategories() {
  const cats = await api('/api/categories'); // [{ name, icon, type }]
  CATS = cats;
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
  setDate('#eDate', tx.date);
  // กระเป๋าที่ใช้อยู่ + กระเป๋าเดิมของรายการ (แม้ปิดใช้แล้ว)
  const accs = ACCOUNTS.filter((a) => !a.archived || a.id === tx.account_id);
  $('#eAccount').innerHTML = accountOptions(accs);
  $('#eAccount').value = tx.account_id ?? '';
  $('#eAccountRow').hidden = ACCOUNTS.length < 2;
  $('#editInfo').textContent = editInfo(tx);
  $('#editMsg').textContent = '';
  $('#editDlg').showModal();
  $('#eAmount').focus();
}

$('#editCancel').onclick = () => $('#editDlg').close();

const SOURCE_NAME = { web: 'หน้าเว็บ', line: 'LINE', bill: 'จ่ายบิล', slip: 'สลิป', recurring: 'รายการประจำ (อัตโนมัติ)', import: 'ไฟล์ CSV (นำเข้า)' };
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
  const tx = editing;
  const name = tx.note || tx.category;
  if (!await confirmBox(`ลบ "${name}" ${fmt(tx.amount)} บาท?`, 'ลบแล้วกด "เลิกทำ" ได้ภายใน 5 วินาที', { ok: 'ลบ', danger: true })) return;
  try {
    await api(`/api/transactions/${tx.id}`, { method: 'DELETE' });
    $('#editDlg').close();
    refresh();
    toast(`ลบ "${name}" แล้ว`, {
      action: {
        label: 'เลิกทำ',
        run: async () => {
          await api(`/api/transactions/${tx.id}/restore`, { method: 'POST' });
          toast(`กู้คืน "${name}" แล้ว`);
          refresh();
        },
      },
    });
  } catch (e) {
    $('#editMsg').textContent = e.message;
  }
};

// แป้นพิมพ์: กลุ่มตัวเลือก (role=radiogroup) ใช้ลูกศรเลือก และ Tab เข้ามาที่ตัวที่เลือกอยู่ตัวเดียว
function syncRadioTabs(group) {
  const items = [...group.querySelectorAll('[role=radio]')];
  const sel = items.find((b) => b.getAttribute('aria-checked') === 'true') || items[0];
  items.forEach((b) => { b.tabIndex = b === sel ? 0 : -1; });
}
document.querySelectorAll('[role=radiogroup]').forEach(syncRadioTabs);
new MutationObserver((list) => {
  const groups = new Set();
  for (const m of list) {
    const g = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('[role=radiogroup]');
    if (g) groups.add(g);
  }
  groups.forEach(syncRadioTabs);
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-checked'] });
document.addEventListener('keydown', (ev) => {
  const btn = ev.target.closest?.('[role=radio]');
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
  if (!btn || (!step && ev.key !== 'Home' && ev.key !== 'End')) return;
  const group = btn.closest('[role=radiogroup]');
  const items = [...group.querySelectorAll('[role=radio]')].filter((b) => !b.hidden && !b.disabled);
  const i = items.indexOf(btn);
  const next = ev.key === 'Home' ? items[0] : ev.key === 'End' ? items.at(-1) : items[(i + step + items.length) % items.length];
  ev.preventDefault();
  next.focus();
  next.click();
  // บางกลุ่ม (หมวด) วาดปุ่มใหม่ทั้งหมดหลังเลือก: ย้ายโฟกัสไปปุ่มที่เลือกในชุดใหม่
  if (!next.isConnected) group.querySelector('[role=radio][aria-checked="true"]')?.focus();
});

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
        ...(!$('#eAccountRow').hidden && $('#eAccount').value && { account_id: Number($('#eAccount').value) }),
      }),
    });
    $('#editDlg').close();
    if (VIEWS[current].month) month = tx.date.slice(0, 7);
    toast('บันทึกการแก้ไขแล้ว');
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
  const name = String(me.name || '').trim();
  // ตัวอักษรแรกของชื่อ (ข้ามสระหน้า เ แ โ ใ ไ: 'เอ' → 'อ')
  $('#who').textContent = (Array.from(name).find((c) => !/[เแโใไ\s]/.test(c)) || '?').toUpperCase();
  $('#who').title = name;
  $('#who').setAttribute('aria-label', `บัญชีของฉัน (${name})`);
  $('#greet').textContent = thDate(todayStr(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  if (current === 'home') {
    $('#who').hidden = $('#greet').hidden = false;
    $('#title').textContent = homeTitle();
  }
  $('#meName').value = me.name;
  renderSettings();
  renderSessions();
  renderTheme();
  renderInstall();
  $('#lineStatus').innerHTML = lineStatusHtml();
}

/** สถานะ LINE: ยังไม่เชื่อม → ปุ่มเพิ่มเพื่อน + ส่งรหัสเชื่อม (ถ้ารู้ไอดีบอท) และรหัสให้พิมพ์เอง */
function lineStatusHtml() {
  if (me.line_linked) return `✅ เชื่อม LINE แล้ว <button class="ghost" data-unlinkme>ยกเลิกการเชื่อม</button>`;
  const typeIt = `เปิดแชตบอทใน LINE แล้วพิมพ์ <code>เชื่อม ${esc(me.link_code)}</code>`;
  const btns = me.line?.add_url
    ? `<div class="line-btns">
        <a class="btn-line" href="${esc(me.line.add_url)}" target="_blank" rel="noopener">➕ เพิ่มเพื่อนบอท</a>
        <a class="btn-line" href="${esc(me.line.link_url)}" target="_blank" rel="noopener">💬 ส่งรหัสเชื่อมใน LINE</a>
      </div>`
    : '';
  return `<div>ยังไม่ได้เชื่อม LINE <span class="muted small">(ไม่บังคับ ใช้หน้าเว็บอย่างเดียวได้)</span></div>
    <div class="small">เชื่อมแล้วจดผ่านแชตได้ เช่น พิมพ์ "ข้าว 60" และได้รับแจ้งเตือนบิล</div>
    ${btns}
    <div class="hint">${btns ? 'หรือ' : ''}${typeIt}</div>`;
}

// กลับมาจาก LINE (กดส่งรหัสเชื่อมแล้ว) → ดูว่าเชื่อมสำเร็จหรือยัง
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !me || me.line_linked || $('#view-account').hidden) return;
  try {
    const fresh = await api('/api/me');
    if (fresh.line_linked) {
      me = fresh;
      renderAccount();
      toast('✅ เชื่อม LINE แล้ว');
    }
  } catch {}
});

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
  if (!await confirmBox('ออกจากระบบทุกเครื่อง?', 'รวมเครื่องนี้ด้วย ทุกเครื่องต้องเข้าสู่ระบบใหม่', { ok: 'ออกจากระบบทุกเครื่อง', danger: true })) return;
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

function renderRegOpen() {
  $('#regOpen').checked = !!me.register_open;
  $('#regHint').innerHTML = me.register_open
    ? `ลิงก์สมัคร: <code>${esc(location.origin)}/register</code><br>คนที่ทักบอทใน LINE แต่ยังไม่มีบัญชีจะได้ลิงก์นี้ด้วย สมัครแล้วเห็นเฉพาะข้อมูลของตัวเอง`
    : 'ปิดอยู่: เพิ่มผู้ใช้ได้จากฟอร์มด้านล่างเท่านั้น';
}

$('#regOpen').onchange = async (ev) => {
  const open = ev.target.checked;
  try {
    const r = await api('/api/users/register', { method: 'PUT', body: JSON.stringify({ open }) });
    me.register_open = r.open;
    toast(r.open ? 'เปิดรับสมัครแล้ว' : 'ปิดรับสมัครแล้ว');
  } catch (e) {
    showError(e);
  }
  renderRegOpen();
};

async function loadUsers() {
  renderRegOpen();
  const users = await api('/api/users');
  $('#users').innerHTML = users.map((u) => `
    <div class="user">
      <div>
        <b>${esc(u.name)}</b> <span class="muted small">@${esc(u.username)}${u.is_admin ? ' · ผู้ดูแล' : ''}${u.id === me.id ? ' · คุณ' : ''}</span>
        <div class="muted small">${u.line_linked ? '✅ เชื่อม LINE แล้ว' : `ยังไม่เชื่อม LINE · รหัสเชื่อม <code>${esc(u.link_code)}</code>`}</div>
      </div>
      <div class="actions">
        <button data-renameuser="${u.id}" data-name="${esc(u.name)}">เปลี่ยนชื่อ</button>
        <button data-resetpw="${u.id}" data-name="${esc(u.name)}">ตั้งรหัสใหม่</button>
        ${u.line_linked ? `<button data-unlink="${u.id}" data-name="${esc(u.name)}">ยกเลิก LINE</button>` : `<button data-newcode="${u.id}">เปลี่ยนรหัสเชื่อม</button>`}
        ${u.id !== me.id ? `<button class="ghost" data-deluser="${u.id}" data-name="${esc(u.name)}" title="ลบผู้ใช้" aria-label="ลบผู้ใช้ ${esc(u.name)}">✕</button>` : ''}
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
  } catch (e) { showError(e); }
};

// ================= ติดตั้งเป็นแอป (PWA) =================
const UA = navigator.userAgent;
const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/i.test(UA);
const IN_LINE = /\bLine\//i.test(UA); // เบราว์เซอร์ในแอป LINE ติดตั้งไม่ได้
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installEvent = null; // Chrome/Edge บน Android และคอมฯ ให้กดติดตั้งจากปุ่มในหน้าได้

function renderInstall() {
  const status = $('#installStatus');
  $('#installBtn').hidden = !installEvent;
  if (isStandalone()) {
    status.textContent = '✅ ตอนนี้เปิดจากแอปบนหน้าจออยู่แล้ว';
    $('#installSteps').hidden = true;
    return;
  }
  $('#installSteps').hidden = false;
  if (IN_LINE) status.textContent = '⚠️ ตอนนี้เปิดอยู่ในแอป LINE ซึ่งติดตั้งไม่ได้ กดปุ่ม ⋮ หรือ ⋯ มุมขวาบน เลือก "เปิดในเบราว์เซอร์" แล้วทำตามขั้นตอนด้านล่าง';
  else if (installEvent) status.textContent = 'กดปุ่มด้านล่างเพื่อติดตั้งได้เลย หรือทำตามขั้นตอนของเครื่อง';
  else status.textContent = 'ทำตามขั้นตอนของเครื่องที่ใช้:';
  document.querySelectorAll('#installSteps [data-os]').forEach((el) => {
    el.classList.toggle('mine', (IS_IOS && el.dataset.os === 'ios') || (IS_ANDROID && el.dataset.os === 'android'));
  });
}
addEventListener('beforeinstallprompt', (ev) => {
  ev.preventDefault();
  installEvent = ev;
  renderInstall();
});
addEventListener('appinstalled', () => {
  installEvent = null;
  toast('ติดตั้งแอปแล้ว เปิดได้จากหน้าจอหลักครับ');
  renderInstall();
});
$('#installBtn').onclick = async () => {
  if (!installEvent) return;
  const ev = installEvent;
  installEvent = null;
  ev.prompt();
  await ev.userChoice.catch(() => {});
  renderInstall();
};

// ติดตั้งเป็นแอปได้ + เปิดหน้าเว็บตอนไม่มีเน็ตได้ (sw.js เก็บเฉพาะไฟล์หน้าเว็บ ไม่เก็บข้อมูล)
if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// ================= เริ่มต้น =================
(async () => {
  try {
    me = await api('/api/me');
    renderAccount();
    $('#tileUsers').hidden = $('#sideUsers').hidden = !me.is_admin;
  } catch (e) { console.error(e); }
  // โหลดไอคอนหมวดก่อนแสดงหน้าแรก (ถ้าโหลดไม่ได้ ยังใช้งานได้ แค่ไอคอนเป็น 📌)
  await Promise.all([loadCategories().catch((e) => console.error(e)), loadAccounts().catch((e) => console.error(e))]);
  route();
})();
