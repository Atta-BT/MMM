// หน้าสมัครใช้งานเอง: สมัครแล้วเข้าสู่ระบบให้เลย จากนั้นเลือกได้ว่าจะเชื่อม LINE หรือใช้เว็บอย่างเดียว
const $ = (s) => document.querySelector(s);
const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;

async function init() {
  try {
    const r = await fetch('/api/register');
    const data = await r.json();
    if (!data.open) {
      $('#closed').hidden = false;
      $('#sub').hidden = true;
      return;
    }
  } catch {
    // เปิดฟอร์มไว้ก่อน ถ้าเน็ตมีปัญหาจะเห็นข้อความตอนกดสมัคร
  }
  $('#regForm').hidden = false;
  $('#username').focus();
}

$('#togglePw').onclick = () => {
  const show = $('#password').type === 'password';
  for (const id of ['#password', '#password2']) $(id).type = show ? 'text' : 'password';
  $('#togglePw').textContent = show ? 'ซ่อน' : 'แสดง';
  $('#togglePw').setAttribute('aria-label', show ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน');
};

// พิมพ์ตัวใหญ่หรือช่องว่างมา แปลงให้เลย (ชื่อผู้ใช้ที่สมัครเองเป็นตัวเล็กเสมอ)
$('#username').addEventListener('input', (ev) => {
  const v = ev.target.value.toLowerCase().replace(/\s+/g, '');
  if (v !== ev.target.value) ev.target.value = v;
});

function fail(text, field) {
  $('#msg').textContent = text;
  if (field) $(field).focus();
}

$('#regForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const username = $('#username').value.trim().toLowerCase();
  const password = $('#password').value;
  if (!USERNAME_RE.test(username)) return fail('ชื่อผู้ใช้ใช้ได้แค่ a-z, 0-9, _ . - ยาว 3–32 ตัวครับ', '#username');
  if (password.length < 8) return fail('รหัสผ่านต้องยาวอย่างน้อย 8 ตัวครับ', '#password');
  if (password !== $('#password2').value) return fail('รหัสผ่านสองช่องไม่ตรงกันครับ', '#password2');

  $('#submit').disabled = true;
  $('#msg').textContent = '';
  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, name: $('#name').value, website: $('#website').value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      fail(data.error || 'สมัครไม่สำเร็จ ลองใหม่อีกครั้งครับ', /ชื่อผู้ใช้/.test(data.error || '') ? '#username' : null);
      return;
    }
    showDone(data);
  } catch {
    fail('เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่ครับ');
  } finally {
    $('#submit').disabled = false;
  }
};

function showDone(data) {
  $('#regForm').hidden = true;
  $('#sub').hidden = true;
  $('#toLogin').hidden = true;
  $('#done').hidden = false;
  $('#doneName').textContent = data.name;
  $('#codeText').textContent = `เชื่อม ${data.link_code}`;
  if (data.line?.add_url) {
    $('#addFriend').href = data.line.add_url;
    $('#sendCode').href = data.line.link_url;
    $('#lineButtons').hidden = false;
    $('#codeHint').firstChild.textContent = 'หรือเปิดแชตบอทแล้วพิมพ์ ';
  }
  watchLine();
}

// กดส่งรหัสใน LINE แล้วกลับมาหน้านี้ → ตรวจว่าเชื่อมแล้วหรือยัง (ทุก 4 วินาที ไม่เกิน 10 นาที)
function watchLine() {
  const until = Date.now() + 10 * 60 * 1000;
  const check = async () => {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/me');
      if (!r.ok) return;
      const me = await r.json();
      if (me.line_linked) {
        $('#lineBox').hidden = true;
        $('#lineOk').hidden = false;
        clearInterval(timer);
      }
    } catch {}
  };
  const timer = setInterval(() => (Date.now() > until ? clearInterval(timer) : check()), 4000);
  document.addEventListener('visibilitychange', check);
}

if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

init();
