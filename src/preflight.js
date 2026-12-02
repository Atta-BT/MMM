// ตรวจ config ก่อนส่วนอื่นของระบบเริ่มทำงาน (server.js import ไฟล์นี้เป็นอันแรก ก่อนเปิดฐานข้อมูล)
// ค่าที่ผิดจนรันต่อไม่ได้ → เขียน log บอกวิธีแก้แล้วหยุด; ค่าอื่นเตือนแล้วทำงานต่อ
//
// ต้องหยุดแบบ synchronous (process.exit ทันที): ถ้าใช้ await ไฟล์อื่นที่ server.js import ไว้
// (เช่น db.js) จะเริ่มทำงานต่อโดยไม่รอ ตามกติกาของ ES module
// log ไม่หาย: ลงไฟล์ด้วย appendFileSync และ stdout/stderr ที่เป็นไฟล์หรือ pipe เขียนแบบ synchronous
import { reportConfig } from './config.js';
import { log } from './log.js';

if (!reportConfig(log)) {
  log.error('[config] หยุดระบบ: แก้ค่าใน .env ตามข้อความด้านบน แล้วรีสตาร์ต');
  process.exit(1);
}
