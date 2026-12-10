// Service worker: เก็บเฉพาะไฟล์หน้าเว็บไว้เปิดตอนไม่มีเน็ต ไม่เก็บข้อมูลการเงินเลย
// - /api/*, /webhook, /health และคำขอที่ไม่ใช่ GET: ไม่ยุ่ง (ไปที่ server ตรงๆ ทุกครั้ง)
// - หน้าเว็บและไฟล์ประกอบ: ขอจาก server ก่อนเสมอ (ได้ของใหม่ทันทีหลังอัปเดตระบบ)
//   สำเร็จ → เก็บสำเนาล่าสุดไว้, เน็ตหลุด → ใช้สำเนาที่เก็บไว้
const CACHE = 'money-shell-v3';
const SHELL = ['/app.js', '/styles.css', '/theme.js', '/login.js', '/login.css', '/register.js', '/manifest.webmanifest', '/icon-192.png',
  '/fonts/anuphan.woff2', '/fonts/anuphan-latin.woff2'];
const PAGES = ['/', '/login', '/register'];

self.addEventListener('install', (event) => {
  // หน้า / ไม่เก็บตอนติดตั้ง (ถ้ายังไม่ล็อกอินจะได้ redirect) เก็บตอนเปิดใช้จริงแทน
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function cacheable(url, request) {
  if (request.method !== 'GET' || url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/') || url.pathname === '/webhook' || url.pathname === '/health') return false;
  return request.mode === 'navigate' || PAGES.includes(url.pathname) || SHELL.includes(url.pathname) ||
    /^\/(?:fonts\/)?[\w.-]+\.(js|css|png|svg|webmanifest|woff2)$/.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!cacheable(url, event.request)) return; // ให้เบราว์เซอร์จัดการตามปกติ
  const isPage = event.request.mode === 'navigate';
  // หน้าเว็บเก็บแยกตาม path (ไม่สน #hash และ ?query) ไฟล์อื่นเก็บตาม URL
  const key = isPage ? url.origin + url.pathname : event.request.url;

  event.respondWith((async () => {
    try {
      const res = await fetch(event.request);
      // เก็บเฉพาะคำตอบปกติ ไม่เก็บ redirect (เช่น ยังไม่ล็อกอิน → /login) หรือ error
      if (res.ok && !res.redirected && res.type === 'basic' && (!isPage || PAGES.includes(url.pathname))) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const cached = await caches.match(key);
      if (cached) return cached;
      if (isPage) {
        return new Response(
          '<!DOCTYPE html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<title>ไม่มีอินเทอร์เน็ต</title><body style="font-family:sans-serif;text-align:center;padding:48px 16px">' +
          '<h1 style="font-size:20px">📡 ไม่มีอินเทอร์เน็ต</h1><p>ต่อเน็ตแล้วลองเปิดใหม่อีกครั้งครับ</p></body></html>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }
      throw err;
    }
  })());
});
