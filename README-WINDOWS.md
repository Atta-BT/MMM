# 💰 money-bot บน Windows VPS (ไม่ต้องใช้ Docker)

คู่มือนี้ใช้กับ VPS ที่เป็น Windows และเข้าผ่าน Remote Desktop
ตั้งค่าไว้สำหรับ IP `168.222.28.132` โดยใช้ชื่อ `168-222-28-132.sslip.io` แทนโดเมน

> คำสั่งทั้งหมดในคู่มือนี้ให้พิมพ์ใน **PowerShell แบบ Admin บน VPS**
> วิธีเปิด: คลิกขวาที่ปุ่ม Start → **Windows PowerShell (Admin)** แล้วกด Yes

---

## ขั้นที่ 0: ปิด Proton VPN บน VPS ⚠️

VPS เครื่องนี้มี Proton VPN เปิดอยู่ ถ้าไม่ปิด LINE และเบราว์เซอร์จากข้างนอกจะเชื่อมต่อเข้ามาไม่ได้ เพราะ VPN จะส่งข้อมูลขาออกไปผิดทาง

1. เปิดโปรแกรม **Proton VPN** บน VPS แล้วกด **Disconnect**
2. ไปที่ **Settings** แล้วปิด **Auto-connect** และปิด **Start on boot / Launch on startup**
3. ถ้าไม่ได้ใช้ VPN บน VPS เลย แนะนำให้ปิดโปรแกรมไปเลย (คลิกขวาที่ไอคอนในถาดมุมขวาล่าง → Quit)

เช็กว่าปิดแล้ว (ต้อง**ไม่มี**บรรทัดที่ขึ้นต้นด้วย `10.2.0.2`):
```powershell
netstat -ano | findstr "10.2.0.2"
```

---

## ขั้นที่ 1: ติดตั้ง Node.js

1. เปิด **Google Chrome บน VPS** แล้วไปที่ **https://nodejs.org**
2. กดดาวน์โหลดเวอร์ชัน **LTS** (ปุ่มซ้าย) แล้วเลือก **Windows Installer (.msi)**
3. เปิดไฟล์ที่ดาวน์โหลดมา แล้วกด **Next** ไปเรื่อยๆ ใช้ค่าเริ่มต้นทั้งหมด
   - ถ้ามีหน้าที่ถามเรื่อง "Tools for Native Modules" **ไม่ต้องติ๊ก**
4. **ปิดหน้าต่าง PowerShell เดิมแล้วเปิดใหม่** (สำคัญ ไม่อย่างนั้นจะยังไม่รู้จักคำสั่ง node)
5. เช็ก:
   ```powershell
   node --version
   ```
   ต้องได้ `v22.13.0` ขึ้นไป (เช่น `v22.x` หรือ `v24.x`)

---

## ขั้นที่ 2: เอาโค้ดเข้า VPS

**วิธี A (ง่ายสุด):** เปิด claude.ai ใน Chrome บน VPS เข้าแชตนี้ แล้วดาวน์โหลด `money-bot.zip`

**วิธี B:** ดาวน์โหลดไฟล์ไว้ในเครื่องตัวเอง → คลิกขวา Copy → ไปที่หน้าต่าง Remote Desktop → คลิกขวาที่ Desktop ของ VPS → Paste

จากนั้นแตกไฟล์ไปไว้ที่ไดรฟ์ C:
1. คลิกขวาที่ `money-bot.zip` → **Extract files...** (WinRAR)
2. ช่อง Destination path ใส่ `C:\` แล้วกด OK

เช็กว่าโฟลเดอร์ถูกที่:
```powershell
dir C:\money-bot
```
ต้องเห็น `src`, `public`, `windows`, `scripts`, `.env.example`
(ถ้ากลายเป็น `C:\money-bot\money-bot\...` ให้ย้ายโฟลเดอร์ด้านในออกมาไว้ที่ `C:\money-bot`)

---

## ขั้นที่ 3: ดาวน์โหลด Caddy (ตัวทำ HTTPS)

LINE บังคับว่า webhook ต้องเป็น HTTPS โปรแกรม Caddy จะขอใบรับรอง HTTPS ฟรีให้เอง

1. ใน Chrome บน VPS ไปที่ **https://github.com/caddyserver/caddy/releases/latest**
2. เลื่อนลงไปที่หัวข้อ **Assets** แล้วดาวน์โหลดไฟล์ที่ชื่อลงท้ายว่า **`_windows_amd64.zip`**
   (เช่น `caddy_2.x.x_windows_amd64.zip` อย่าเลือกตัวที่เป็น arm64)
3. แตกไฟล์ แล้วเอา **`caddy.exe`** ไปวางไว้ที่ `C:\money-bot\windows\`

เช็ก:
```powershell
C:\money-bot\windows\caddy.exe version
```
ต้องขึ้นเลขเวอร์ชัน เช่น `v2.x.x`

---

## ขั้นที่ 4: สร้าง LINE Bot

ทำตามหัวข้อ **"5. สร้าง LINE Bot"** ใน `README.md` (ทำบนเครื่องไหนก็ได้) ให้ได้ 2 อย่างนี้มา:
- **Channel secret**
- **Channel access token (long-lived)**

ยังไม่ต้องใส่ Webhook URL ตอนนี้ เดี๋ยวใส่ในขั้นที่ 7

---

## ขั้นที่ 5: ตั้งค่าไฟล์ .env

```powershell
cd C:\money-bot
Copy-Item .env.example .env
```

สร้างรหัสผ่านสำหรับเข้าหน้าเว็บ (คัดลอกผลลัพธ์เก็บไว้):
```powershell
-join ((48..57) + (65..90) + (97..122) | Get-Random -Count 20 | ForEach-Object {[char]$_})
```

เปิดไฟล์มาแก้:
```powershell
notepad .env
```

แก้ให้เป็นแบบนี้:
```ini
DOMAIN=168-222-28-132.sslip.io
PUBLIC_URL=https://168-222-28-132.sslip.io

WEB_USER=admin
WEB_PASSWORD=รหัสที่สร้างไว้

LINE_CHANNEL_SECRET=ค่าจาก LINE
LINE_CHANNEL_ACCESS_TOKEN=ค่าจาก LINE
LINE_OWNER_ID=

REMIND_HOUR=9
```
กด `Ctrl + S` เพื่อบันทึก แล้วปิด Notepad

> ระวังอย่าให้มีช่องว่างหน้าหรือหลังเครื่องหมาย `=`

---

## ขั้นที่ 6: ทดสอบรันด้วยมือ

```powershell
cd C:\money-bot
node --env-file=.env src\server.js
```
ต้องเห็น:
```
💰 money-bot พร้อมแล้วที่พอร์ต 3000
```
(ถ้าขึ้นคำเตือน ExperimentalWarning เรื่อง SQLite ไม่เป็นไรครับ)

ทดสอบ: เปิด Chrome **บน VPS** ไปที่ `http://localhost:3000`
ล็อกอินด้วย `admin` กับรหัสใน `.env` แล้วลองพิมพ์ `ข้าว 60` และกดบันทึก

ใช้ได้แล้วให้กลับมาที่ PowerShell แล้วกด **`Ctrl + C`** เพื่อหยุด (ขั้นต่อไปจะตั้งให้รันเองอัตโนมัติ)

---

## ขั้นที่ 7: ตั้งให้ระบบรันเองอัตโนมัติ + เปิด HTTPS

รันคำสั่งเดียว:
```powershell
powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\install-autostart.ps1
```

สคริปต์นี้จะ:
- เปิด Windows Firewall ให้พอร์ต 80 และ 443
- ตั้งให้ money-bot และ Caddy **เปิดเองทุกครั้งที่ VPS รีสตาร์ต** (และเปิดใหม่เองถ้าหยุดทำงาน)
- ตั้งสำรองข้อมูลอัตโนมัติทุกคืนตอนตี 3
- เริ่มรันระบบทันที

รอ 30–60 วินาที แล้วดูว่า Caddy ขอ HTTPS สำเร็จหรือยัง:
```powershell
Get-Content C:\money-bot\logs\caddy.log -Tail 20
```
ถ้ามีคำว่า `certificate obtained successfully` แปลว่าใช้ได้แล้ว

**ทดสอบจากมือถือหรือเครื่องตัวเอง (ไม่ใช่บน VPS):** เปิด
```
https://168-222-28-132.sslip.io
```
ต้องขึ้นกล่องล็อกอิน และมีรูปกุญแจ 🔒 ที่ช่อง URL

> ถ้าเปิดไม่ได้ ผู้ให้บริการ VPS อาจมี Firewall บนหน้าเว็บอีกชั้น ให้เข้าไปเปิดพอร์ต 80 และ 443 ที่นั่นด้วย

---

## ขั้นที่ 8: เชื่อม LINE

1. ไปที่ **LINE Developers Console → Channel ของคุณ → แท็บ Messaging API**
2. **Webhook URL** ให้ใส่:
   ```
   https://168-222-28-132.sslip.io/webhook
   ```
3. กด **Update** แล้วกด **Verify** ต้องขึ้นว่า **Success**
4. เปิดสวิตช์ **Use webhook**
5. เปิดหน้าเว็บแล้วล็อกอิน กดการ์ด **👤 บัญชีของฉัน** จะเห็นข้อความ เช่น `เชื่อม K7P2QX`
6. สแกน QR code ด้วยมือถือเพื่อเพิ่มเพื่อนบอท แล้วพิมพ์ `เชื่อม K7P2QX` (ใช้รหัสที่เห็นในหน้าเว็บ)
7. บอทตอบว่าเชื่อมเรียบร้อยแล้ว ลองพิมพ์ `ช่วย` และ `ข้าว 60` 🎉

ให้คนอื่นใช้ด้วย (ข้อมูลแยกกันรายคน): ดูหัวข้อ **"9.1 ให้คนอื่นใช้ด้วย"** ใน `README.md`

**ผู้ดูแลลืมรหัสผ่าน:**
```powershell
cd C:\money-bot
node scripts\reset-password.js --list
node scripts\reset-password.js admin รหัสใหม่อย่างน้อย8ตัว
```

---

## การดูแลระบบบน Windows

| ต้องการ | คำสั่ง |
|---|---|
| ดู log แอป | `Get-Content C:\money-bot\logs\app.log -Tail 30 -Encoding UTF8` |
| ดู log แบบ real-time | `Get-Content C:\money-bot\logs\app.log -Tail 30 -Wait -Encoding UTF8` (กด Ctrl+C เพื่อออก) |
| ดู log เก่า | `app.1.log` (ใหม่สุด) ถึง `app.4.log` (เก่าสุด) ในโฟลเดอร์ `logs` |
| ดู error ที่หลุดจาก log ปกติ (เช่น node พังตอนเปิด) | `Get-Content C:\money-bot\logs\app-console.log -Tail 30 -Encoding UTF8` |
| ดู log Caddy | `Get-Content C:\money-bot\logs\caddy.log -Tail 30` |
| รีสตาร์ต (หลังแก้ .env หรือโค้ด) | `powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\restart.ps1` |
| หยุดระบบ | `powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\restart.ps1 -StopOnly` |
| ดูว่าสคริปต์จะหยุดโปรเซสไหน (ไม่หยุดจริง) | `powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\restart.ps1 -DryRun` |
| สำรองข้อมูลทันที | `C:\money-bot\windows\backup.bat` |
| ดูไฟล์สำรอง | `dir C:\money-bot\backups` |

> **log แอปไม่โตไม่หยุดแล้ว:** แอปเขียน `logs\app.log` เอง ทุกบรรทัดมีเวลาไทยนำหน้า เช่น `[2026-12-02 13:45:01] INFO ...`
> เมื่อไฟล์เกิน 5 MB จะย้ายไปเป็น `app.1.log` แล้วเริ่มไฟล์ใหม่ เก็บไว้ทั้งหมด 5 ไฟล์ (รวมไม่เกินราว 25 MB)
> ถ้าเปิดดูแบบ `-Wait` ค้างไว้ตอนถึงรอบหมุนไฟล์ ระบบจะเขียนไฟล์เดิมต่อไปก่อน แล้วลองหมุนใหม่ทุก 1 นาที

**ข้อมูลอยู่ที่:** `C:\money-bot\data\money.db`
**ไฟล์สำรองอยู่ที่:** `C:\money-bot\backups\` (เก็บย้อนหลัง 30 วัน)

> 💡 ควรคัดลอกไฟล์ในโฟลเดอร์ `backups` ออกมาเก็บไว้ในเครื่องตัวเองเป็นระยะ ถ้า VPS พัง ไฟล์บน VPS ก็จะหายไปด้วย

### กู้คืนข้อมูลจากไฟล์สำรอง
```powershell
powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\restart.ps1 -StopOnly
cd C:\money-bot
Remove-Item data\money.db-wal, data\money.db-shm -ErrorAction SilentlyContinue
Copy-Item backups\money-2026-12-01_0300.db data\money.db -Force
powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\restart.ps1
```

### อัปเดตโค้ดเวอร์ชันใหม่
1. สำรองข้อมูลก่อน: `C:\money-bot\windows\backup.bat`
2. หยุดระบบด้วย `restart.ps1 -StopOnly`
3. แตกไฟล์ zip ใหม่ไปที่ `C:\` ให้ทับโฟลเดอร์ `money-bot` เดิม ถ้า WinRAR ถามว่าจะเขียนทับไหม ให้กด **Yes to All**
   (ไฟล์ `.env`, `caddy.exe` และโฟลเดอร์ `data` จะไม่ถูกทับ เพราะไม่ได้อยู่ใน zip)
4. รัน `restart.ps1`
5. ดู log: `Get-Content C:\money-bot\logs\app.log -Tail 15`

---

## แก้ปัญหา

| อาการ | วิธีแก้ |
|---|---|
| `node` ไม่รู้จักคำสั่ง | ปิด PowerShell แล้วเปิดใหม่ ถ้ายังไม่ได้ ให้ติดตั้ง Node.js ใหม่ |
| รันแล้วขึ้น `node:sqlite` not found | Node.js เก่าเกินไป ให้ติดตั้งเวอร์ชัน LTS ล่าสุด |
| รันแล้วขึ้น `.env: not found` | ยังไม่ได้สร้างไฟล์ `.env` หรือไม่ได้อยู่ในโฟลเดอร์ `C:\money-bot` |
| `EADDRINUSE` พอร์ต 3000 | มีแอปรันอยู่แล้ว (เช่น task อัตโนมัติ) ให้หยุดด้วย `restart.ps1 -StopOnly` ก่อน |
| เปิด https จากข้างนอกไม่ได้ | ① Proton VPN ยังเปิดอยู่ (ขั้นที่ 0) ② Firewall ของผู้ให้บริการยังไม่เปิดพอร์ต 80/443 ③ ดู `logs\caddy.log` |
| Caddy log ขึ้น error เรื่อง certificate / timeout | มักเป็นเพราะพอร์ต 80 เข้ามาไม่ถึง ให้แก้ตามแถวบน แล้วรัน `restart.ps1` |
| Verify webhook ขึ้น 401 | `LINE_CHANNEL_SECRET` ผิด แก้ `.env` แล้วรัน `restart.ps1` |
| บอทไม่ตอบ | ดู `logs\app.log` ถ้าเห็น `LINE API error 401` แปลว่า access token ผิด |

คำสั่งและการใช้งานในแชต LINE ทั้งหมด ดูได้ที่หัวข้อ **"10. วิธีใช้งานประจำวัน"** ใน `README.md`
