# CLAUDE.md — money-bot

ระบบจัดการเงินส่วนตัวแบบหลายผู้ใช้ บันทึกผ่าน LINE bot และหน้าเว็บ ภาษาไทยทั้งระบบ

## สภาพแวดล้อมจริง (production)
- รันบน **Windows VPS** ที่ `C:\money-bot` ไม่ใช้ Docker (มีไฟล์ Docker ไว้สำหรับ Linux แต่ตอนนี้ไม่ได้ใช้)
- Node.js >= 22.13 รันด้วย `node --env-file=.env src\server.js` ผ่าน Scheduled Task (`windows\run-app.bat`) ด้วยสิทธิ์ SYSTEM
- Caddy (`windows\caddy.exe` + `windows\Caddyfile`) ทำ HTTPS แล้ว reverse proxy ไปที่ `127.0.0.1:3000`
- URL จริง: `https://168-222-28-132.sslip.io` / LINE webhook: `/webhook`
- ข้อมูล: `data\money.db` (SQLite, WAL) — **ห้ามลบ ห้ามแก้ตรงๆ ห้าม commit**
- อ่านสลิป: Tesseract OCR + ภาษาไทย ติดตั้งด้วย `windows\install-tesseract.ps1` (Admin)
- Log: `logs\app.log` (แอปเขียนเองผ่าน `src/log.js` หมุนไฟล์ที่ 5 MB เก็บ 5 ไฟล์ ทุก event จาก LINE มี 1 บรรทัด `[line] ผู้ใช้ ชนิด → ผลที่ตอบ` ตัวเลขเป็น # ข้อความที่ไม่เข้าใจเก็บคำที่พิมพ์ไว้ด้วย ใช้ไล่ว่าคำสั่งไหนใช้ไม่ได้), `logs\app-console.log` (error ที่หลุดจาก logger), `logs\caddy.log`

## คำสั่ง
- รีสตาร์ต (ต้องใช้สิทธิ์ Admin): `powershell -ExecutionPolicy Bypass -File windows\restart.ps1` หรือ VS Code `Ctrl+Shift+B`
- ดู log: `Get-Content logs\app.log -Tail 40 -Encoding UTF8`
- สำรองข้อมูล: `windows\backup.bat` (เรียก `scripts\backup.js`)
- ทดสอบแบบไม่กระทบระบบจริง: รันอีกตัวด้วย `PORT=3001`, `DATA_DIR` แยก, `REMIND_HOUR=99` (ปิดแจ้งเตือน)
- รีเซ็ตรหัสผ่าน: `node scripts\reset-password.js <username> <password>`

## โครงสร้างโค้ด
| ไฟล์ | หน้าที่ |
|---|---|
| `src/server.js` | HTTP server (`node:http` ล้วน ไม่มี framework), routing, auth, REST API |
| `src/bot.js` | LINE webhook, คำสั่งในแชต (`handleText(user, text)`), แจ้งเตือนรายวัน |
| `src/categories.js` | หมวดหมู่ทั้งระบบที่เดียว: ชื่อ ไอคอน ชนิด คำที่ใช้เดาหมวด (หน้าเว็บดึงผ่าน `GET /api/categories`) |
| `src/parser.js` | แปลง "ข้าว 60" → `{type, amount, note, category, dateOffset}` และเดาหมวด (เลือก keyword ที่ยาวที่สุด) |
| `src/accounts.js` | กระเป๋าเงิน: ชนิด/ไอคอน, `findAccount(list, word)` (จาก @ชื่อ, ชื่อธนาคารไทย/อังกฤษแทนกันได้), `parseEntryAccount(text, list)` (parseEntry + กระเป๋าจาก @ หรือชื่อเต็มติดกับจำนวนเงิน ใช้ทั้ง LINE และพิมพ์ด่วนบนเว็บ), `parseTransfer(text)` (โอน 5000 ก > ข), เดาชนิดจากชื่อ ข้อมูลอยู่ในตาราง `accounts` `transfers` (ฟังก์ชันใน db.js) ทุกรายการมี `account_id` (ไม่ระบุ = `defaultAccountId(userId)`) ในระบบเรียก "กระเป๋า" ไม่ใช่ "บัญชี" (ชนกับบัญชีผู้ใช้) |
| `src/budget.js` | ข้อความเตือนงบหลังจดรายจ่าย (`budgetAlerts(userId, txs)` ข้าม 80% / ครบ / เกินงบ) ใช้ทั้ง bot และ API งบเก็บในตาราง `budgets` (`category = ''` = งบรวม) |
| `src/recurring.js` | รายการประจำอัตโนมัติ: `startRecurring()` ตรวจตอนเปิดระบบ + ทุก 5 นาที, `runRecurringFor(userId, n)` จดที่ถึงวัน (รวมย้อนหลัง ≤ 24 เดือน) กันซ้ำด้วยตาราง `recurring_runs` (รายการประจำ + เดือน), `nextDue()`, วันที่ 31 = สิ้นเดือน ไม่ส่ง push |
| `src/goals.js` | เป้าหมายการออม: `goalView(g, today)` (percent, per_month, behind, overdue), `parseDeadline(text, today)` ("ภายใน 6 เดือน", "มิ.ย. 70"), `findGoal` ไม่แตะฐานข้อมูล ข้อมูลอยู่ในตาราง `goals` `goal_entries` (บวก = เก็บ ลบ = ถอน) **ไม่นับเป็นรายจ่าย** · `goals.account_id` = กระเป๋าของเป้า (NULL = ไม่ผูก ไม่ย้ายเงิน) ผูกแล้ว `addGoalEntry` โอนเงินเข้า/ออกกระเป๋านั้นให้ เก็บ `goal_entries.transfer_id` ลบรายการ = ลบการโอนด้วย (ลบการโอนตรงๆ ไม่ได้) |
| `src/importcsv.js` | นำเข้า CSV: `parseCsv`, `parseDateCell` (ค.ศ./พ.ศ./ชื่อเดือนไทย), `parseAmountCell`, `guessMapping`, `buildItems`, `markDuplicates` (วันที่ + จำนวน + รายละเอียด นับเป็นคู่) ไม่แตะฐานข้อมูล server.js (`analyzeImport`) ส่งกระเป๋าและรายการเดิมมาให้ |
| `src/slip.js` | อ่านสลิปโอนเงิน: เรียก Tesseract (`TESSERACT_PATH`, ค่าเริ่มต้น `C:\Program Files\Tesseract-OCR\tesseract.exe`) และ `parseSlip(text)` แยกยอด/วันที่/ชื่อ/เลขอ้างอิง |
| `src/migrations.js` | โครงสร้างตารางแบบมีเลขเวอร์ชัน (`schema_migrations`) เพิ่มของใหม่ต่อท้ายเท่านั้น สำรอง DB อัตโนมัติก่อนรัน |
| `src/db.js` | เปิด DB + เรียก `migrate()`, ฟังก์ชันเข้าถึงข้อมูลทั้งหมด, hash รหัสผ่าน (scrypt) |
| `src/config.js` | ตรวจค่า `.env` ตอนเปิดระบบ (`src/preflight.js` เรียกเป็นอันแรกใน server.js) เพิ่ม env ใหม่ต้องเพิ่มการตรวจที่นี่ |
| `src/time.js` | วันเวลาตามโซน `Asia/Bangkok` (`now()`, `monthLabel()`, `shortDate()`, `thaiDate()`, `fmt()`) แสดงวันที่ปี พ.ศ. ด้วย `TH_LOCALE` เท่านั้น ห้ามใช้ `'th-TH'` เปล่าๆ หรือบวก 543 เอง |
| `src/log.js` | `log.info/warn/error` มีเวลาไทยนำหน้า (ใช้แทน `console.*`) |
| `test/` | เทสต์อัตโนมัติ (`node --test`) ตัวช่วยเปิด server ทดสอบอยู่ใน `test/helpers.js` **ห้าม import ไฟล์ใน src ที่แตะ db.js แบบ static** (bot, server, budget, recurring) ให้ตั้ง `DATA_DIR` แล้ว `await import()` ใน `before()` (db.js โยน error ถ้าลืม) |
| `public/index.html` + `app.js` + `styles.css` | หน้าเว็บหลัก (โครง HTML / vanilla JS / CSS) ทุกหน้าใช้ `.cols` > `.col-main` (เนื้อหาหลัก) + `.col-side` (ฟอร์ม/ข้อมูลประกอบ) มือถือเรียงลงมา จอ ≥ 960px เป็น 2 คอลัมน์ ฟอนต์ Anuphan (Cadson Demak) อยู่ใน `public/fonts/` (OFL) ไม่ฝัง `<script>` `<style>` ในหน้า (เตรียมทำ CSP) แจ้งผลใช้ `toast()` ถาม/ยืนยันใช้ `ask()` `confirmBox()` ห้ามใช้ alert/confirm/prompt วันที่ใช้ `thDate()`/`dayName()` ตั้งค่าช่องวันที่ด้วย `setDate()` ช่องกรอกใหม่ต้องมีป้ายชื่อ (aria-label หรือ `<label>`) |
| `public/theme.js` | ตั้งธีมสว่าง/มืดจาก localStorage ก่อนโหลด CSS (ทุกหน้าต้องใส่ก่อน `<link rel="stylesheet">`) |
| `public/login.html` + `login.js` + `login.css` | หน้าเข้าสู่ระบบ (session cookie `sid`, ตาราง `sessions` เก็บแค่ hash, `login_attempts` กันเดารหัส) |
| `public/register.html` + `register.js` (ใช้ `login.css`) | สมัครใช้งานเอง `POST /api/register` (เปิด/ปิดที่ `settings.register_open`) แล้วเลือกเชื่อม LINE ด้วยรหัสเชื่อม (`lineLinks()` ใน bot.js ทำปุ่มจากไอดีบอท) ห้ามเชื่อม LINE ด้วยลิงก์/token ที่ส่งจาก LINE มาเว็บ (คนอื่นส่งลิงก์ให้แล้วผูกบัญชีได้) |
| ไฟล์ static ใน `public/` | `server.js` ส่งให้โดยไม่ต้องล็อกอิน เฉพาะนามสกุล .js .css .svg .png .ico .webmanifest .woff2 (ไม่ส่ง .html ทางนี้) ใช้ ETag + `no-cache` แก้ไฟล์แล้วเบราว์เซอร์ได้ของใหม่ทันที ยกเว้น `public/fonts/` เก็บ cache 1 ปี (เปลี่ยนฟอนต์ = ตั้งชื่อไฟล์ใหม่) |
| `public/sw.js` + `manifest.webmanifest` | ติดตั้งเป็นแอป: sw เก็บเฉพาะไฟล์หน้าเว็บ (ขอจาก server ก่อนเสมอ ใช้ที่เก็บเมื่อเน็ตหลุด) **ห้ามเก็บ `/api/*`** แก้วิธีเก็บแล้วเปลี่ยนชื่อ `CACHE` |
| `src/richmenu.js` | ช่องของเมนู LINE (Rich menu) และข้อความที่แต่ละปุ่มส่ง เปลี่ยนแล้วต้องรัน `npm run richmenu` ใหม่ (และแก้รูป `assets/richmenu.png` ถ้าป้ายเปลี่ยน) |
| `scripts/` | backup, reset-password, setup-richmenu, make-icons (ไอคอนแอปจาก `assets/app-icon.svg`) |
| `windows/` | สคริปต์ติดตั้งและรันบน Windows |

## กฎที่ต้องทำตาม
1. **ไม่เพิ่ม npm dependency** ใช้แค่ built-in ของ Node (`node:sqlite`, `node:http`, `node:crypto`, `node:test`) ถ้าจำเป็นจริงต้องถามเจ้าของก่อน
2. **ข้อมูลแยกรายผู้ใช้เสมอ** ทุกฟังก์ชันใน `db.js` ที่แตะ transactions/bills ต้องรับ `userId` เป็นพารามิเตอร์แรก และทุก query ต้องมี `WHERE user_id = ?` ห้ามคืนข้อมูลของคนอื่น แม้จะเป็นผู้ดูแล
3. **Migration ต้องปลอดภัยกับข้อมูลเดิม** เพิ่มเป็นเวอร์ชันใหม่ต่อท้ายใน `src/migrations.js` ห้ามแก้ตัวเดิม ห้าม DROP หรือสร้างตารางใหม่ทับ ใช้ ALTER/CREATE IF NOT EXISTS และทดสอบกับสำเนาฐานข้อมูลจริงก่อนเสมอ
4. **วันเวลาใช้ `now()` จาก `src/time.js`** ห้ามใช้ `new Date()` ตรงๆ สำหรับวันที่ที่บันทึก (เซิร์ฟเวอร์อาจไม่ใช่เวลาไทย)
5. **ข้อความที่ผู้ใช้เห็นเป็นภาษาไทย** สุภาพ สั้น ลงท้าย "ครับ" ได้ ใช้อีโมจิพอประมาณเหมือนของเดิม
6. **LINE:** reply ฟรี แต่ push นับโควตารายเดือน (นับรวมทุกผู้ใช้) อย่าเพิ่ม push โดยไม่จำเป็น
7. **ความปลอดภัย:** escape HTML ทุกครั้งที่แสดงข้อมูลผู้ใช้ (`esc()` ในหน้าเว็บ), validate input ฝั่งเซิร์ฟเวอร์, ห้าม log รหัสผ่านหรือ token
8. **ไฟล์ .bat ต้องเป็น CRLF และไม่มีภาษาไทย** / ไฟล์ .ps1 ต้องเป็น UTF-8 with BOM
9. แก้ทีละเรื่อง แล้ว commit ทีละเรื่อง ข้อความ commit ภาษาไทยได้

## หลังแก้โค้ดทุกครั้ง
1. `node --check` ไฟล์ที่แก้
2. รันเทสต์ (ถ้ามี `test/`): `node --test`
3. รีสตาร์ตแล้วดู log ว่าขึ้น `money-bot พร้อมแล้ว` และไม่มี error
4. บอกเจ้าของว่าต้องทดสอบอะไรใน LINE หรือหน้าเว็บ

## แผนงาน
ดู `PLAN.md`
