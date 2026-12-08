// ใช้ธีมที่เลือกไว้ (สว่าง/มืด) ก่อนหน้าเว็บแสดง จะได้ไม่กระพริบ ไม่ได้เลือก = ตามเครื่อง
(function () {
  try {
    var t = localStorage.getItem('theme');
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  } catch (e) { /* เบราว์เซอร์ปิด localStorage: ใช้ตามเครื่อง */ }
})();
