const $ = (s) => document.querySelector(s);

$('#togglePw').onclick = () => {
  const pw = $('#password');
  const show = pw.type === 'password';
  pw.type = show ? 'text' : 'password';
  $('#togglePw').textContent = show ? 'ซ่อน' : 'แสดง';
  $('#togglePw').setAttribute('aria-label', show ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน');
};

$('#loginForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const msg = $('#msg');
  const username = $('#username').value.trim();
  const password = $('#password').value;
  if (!username || !password) {
    msg.textContent = 'กรอกชื่อผู้ใช้และรหัสผ่านก่อนครับ';
    (username ? $('#password') : $('#username')).focus();
    return;
  }
  $('#submit').disabled = true;
  msg.textContent = '';
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, remember: $('#remember').checked }),
    });
    if (res.ok) {
      location.replace('/');
      return;
    }
    const data = await res.json().catch(() => ({}));
    msg.textContent = data.error || 'เข้าสู่ระบบไม่สำเร็จ ลองใหม่อีกครั้งครับ';
    $('#password').value = '';
    $('#password').focus();
  } catch {
    msg.textContent = 'เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่ครับ';
  } finally {
    $('#submit').disabled = false;
  }
};

// เปิดรับสมัครอยู่ → แสดงลิงก์สมัครใช้งาน
fetch('/api/register')
  .then((r) => r.json())
  .then((d) => { $('#signup').hidden = !d.open; })
  .catch(() => {});

// ติดตั้งเป็นแอปได้ + เปิดหน้าเว็บตอนไม่มีเน็ตได้ (sw.js เก็บเฉพาะไฟล์หน้าเว็บ ไม่เก็บข้อมูล)
if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
