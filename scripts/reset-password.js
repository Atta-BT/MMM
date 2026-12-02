// ใช้ตอนลืมรหัสผ่าน (รันจากโฟลเดอร์ money-bot)
//   node scripts/reset-password.js <ชื่อผู้ใช้> <รหัสผ่านใหม่>
// ดูรายชื่อผู้ใช้ทั้งหมด:
//   node scripts/reset-password.js --list
import * as repo from '../src/db.js';

const [, , username, password] = process.argv;

if (username === '--list') {
  for (const u of repo.listUsers()) {
    console.log(`${u.username}\t${u.name}${u.is_admin ? '\t(ผู้ดูแล)' : ''}`);
  }
  process.exit(0);
}

if (!username || !password || password.length < 8) {
  console.log('ใช้: node scripts/reset-password.js <ชื่อผู้ใช้> <รหัสผ่านใหม่ อย่างน้อย 8 ตัว>');
  console.log('ดูรายชื่อ: node scripts/reset-password.js --list');
  process.exit(1);
}

const user = repo.getUserByUsername(username);
if (!user) {
  console.error(`ไม่พบผู้ใช้ "${username}"`);
  process.exit(1);
}
repo.setPassword(user.id, password);
console.log(`เปลี่ยนรหัสผ่านของ "${user.username}" แล้ว`);
