// ใช้ธีมที่เลือกไว้ (สว่าง/มืด) ก่อนหน้าเว็บแสดง จะได้ไม่กระพริบ ไม่ได้เลือก = ตามเครื่อง
// ต้องใส่หลัง <meta name="theme-color"> และก่อน <link rel="stylesheet">
(function () {
  var COLOR = { light: '#2f6fde', dark: '#12161b' }; // สีแถบสถานะของมือถือ

  /** t = 'light' | 'dark' | อื่นๆ (ตามเครื่อง: ใช้ meta แยกตาม prefers-color-scheme) */
  window.applyThemeColor = function (t) {
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      var own = /dark/.test(metas[i].media) ? 'dark' : 'light';
      metas[i].content = COLOR[t === 'light' || t === 'dark' ? t : own];
    }
  };

  try {
    var t = localStorage.getItem('theme');
    if (t === 'light' || t === 'dark') {
      document.documentElement.dataset.theme = t;
      window.applyThemeColor(t);
    }
  } catch (e) { /* เบราว์เซอร์ปิด localStorage: ใช้ตามเครื่อง */ }
})();
