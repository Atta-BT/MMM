// เมนูการ์ดด้านล่างแชต LINE (Rich menu): ช่องในรูป assets/richmenu.png และสิ่งที่แต่ละช่องทำ
// ใช้ทั้งสคริปต์ตั้งเมนู (scripts/setup-richmenu.js) และเทสต์ ปุ่มแบบข้อความต้องเป็นคำสั่งที่ bot.js รู้จัก
export const RICH_MENU = { name: 'money-bot-menu', width: 2500, height: 1686, chatBarText: 'เมนู' };

/** ข้อความที่ปุ่มเมนูส่งเข้าแชต (กดระหว่างแก้รายการ = เลิกแก้ แล้วทำตามเมนู) */
export const RICH_MENU_TEXTS = ['วันนี้', 'สรุป', 'บิล', 'กระเป๋า', 'เว็บ', 'ช่วย'];

/** รูป 2500x1686 แบ่ง 3 คอลัมน์ x 2 แถว เรียงตามช่องในรูป */
export function richMenuAreas(publicUrl = '') {
  const { width: W, height: H } = RICH_MENU;
  const url = String(publicUrl).replace(/\/+$/, '');
  const col = (i) => ({ x: Math.round((W / 3) * i), width: Math.round((W / 3) * (i + 1)) - Math.round((W / 3) * i) });
  const row = (j) => ({ y: (H / 2) * j, height: H / 2 });
  const area = (i, j, action) => ({ bounds: { ...col(i), ...row(j) }, action });
  return [
    area(0, 0, { type: 'message', label: 'วันนี้', text: 'วันนี้' }),
    area(1, 0, { type: 'message', label: 'สรุป', text: 'สรุป' }),
    area(2, 0, { type: 'message', label: 'บิล', text: 'บิล' }),
    // แก้ไขกดได้จากปุ่มใต้รายการที่จดอยู่แล้ว ช่องนี้จึงเป็นกระเป๋าเงิน
    area(0, 1, { type: 'message', label: 'กระเป๋า', text: 'กระเป๋า' }),
    area(1, 1, url
      // เปิดในเบราว์เซอร์ของเครื่อง (จำรหัสผ่านได้) แทนเบราว์เซอร์ใน LINE
      ? { type: 'uri', label: 'หน้าเว็บ', uri: `${url}/?openExternalBrowser=1` }
      : { type: 'message', label: 'หน้าเว็บ', text: 'เว็บ' }),
    area(2, 1, { type: 'message', label: 'วิธีใช้', text: 'ช่วย' }),
  ];
}
