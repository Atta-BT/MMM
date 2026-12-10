// ความสม่ำเสมอของหน้าเว็บ (PLAN 2.6): ปี พ.ศ., ป้ายชื่อช่องกรอก, meta ของหน้า
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';
import { monthLabel, shortDate, thaiDate, now, fmt } from '../src/time.js';

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const PAGES = ['public/index.html', 'public/login.html', 'public/register.html'];

describe('ปี พ.ศ. ทุกที่', () => {
  test('ชื่อเดือนและวันที่เป็นปี พ.ศ.', () => {
    assert.equal(monthLabel('2026-12'), 'ธันวาคม 2569');
    assert.equal(monthLabel('2025-01'), 'มกราคม 2568');
    assert.equal(thaiDate('2026-12-08', { day: 'numeric', month: 'short', year: 'numeric' }), '8 ธ.ค. 2569');
  });

  test('วันที่สั้นใน LINE: ปีนี้ไม่ใส่ปี ปีอื่นใส่ปี พ.ศ.', () => {
    const y = Number(now().date.slice(0, 4));
    assert.equal(shortDate(`${y}-03-05`), '5 มี.ค.');
    assert.equal(shortDate(`${y - 1}-12-31`), `31 ธ.ค. ${y - 1 + 543}`);
  });

  test('ตัวเลขเป็นเลขอารบิกมีจุลภาค', () => {
    assert.equal(fmt(1234.5), '1,234.5');
  });

  test('ไม่มีที่ไหนใช้ locale th-TH เปล่าๆ หรือบวก 543 เอง (ต้องผ่านตัวจัดวันที่กลาง)', () => {
    for (const f of ['public/app.js', 'src/time.js', 'src/bot.js', 'src/flex.js', 'src/server.js']) {
      const src = read(f);
      assert.doesNotMatch(src, /['"]th-TH['"]/, f);
      assert.doesNotMatch(src, /\+\s*543/, f);
    }
  });
});

/** ช่องกรอกทุกช่องต้องมีชื่อให้โปรแกรมอ่านหน้าจอ: aria-label, aria-labelledby, <label for> หรืออยู่ใน <label> */
function unlabeledFields(html) {
  const labelFor = new Set([...html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map((m) => m[1]));
  const labelSpans = [];
  const re = /<label\b[^>]*>|<\/label>/g;
  let open = null;
  for (const m of html.matchAll(re)) {
    if (m[0].startsWith('</')) { if (open !== null) labelSpans.push([open, m.index]); open = null; }
    else open = m.index;
  }
  const bad = [];
  for (const m of html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
    const attrs = m[2];
    if (/type="hidden"/.test(attrs)) continue;
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    const ok = /aria-label="[^"]+"/.test(attrs) || /aria-labelledby="/.test(attrs) ||
      (id && labelFor.has(id)) || labelSpans.some(([a, b]) => m.index > a && m.index < b);
    if (!ok) bad.push(id || m[0]);
  }
  return bad;
}

describe('ป้ายชื่อช่องกรอก', () => {
  for (const page of PAGES) {
    test(`${page}: ทุกช่องมีป้ายชื่อ`, () => {
      assert.deepEqual(unlabeledFields(read(page)), []);
    });
  }

  test('ตัวตรวจจับช่องที่ไม่มีป้ายได้จริง', () => {
    assert.deepEqual(unlabeledFields('<input id="a"><label>x <input id="b"></label><label for="c">c</label><input id="c">'), ['a']);
  });

  test('ปุ่มที่มีแต่สัญลักษณ์ในหน้าเว็บมี aria-label', () => {
    const html = read('public/index.html') + read('public/app.js');
    for (const m of html.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)) {
      const text = m[2].replace(/\$\{[^}]*\}/g, '').trim();
      if (/[฀-๿a-zA-Z0-9]/.test(text)) continue; // มีตัวหนังสือ/ตัวเลข อ่านออกเสียงได้
      assert.match(m[1], /aria-label="[^"]+"/, `ปุ่ม "${m[2]}" ไม่มี aria-label`);
    }
  });
});

describe('meta ของหน้า', () => {
  for (const page of PAGES) {
    test(`${page}: viewport, theme-color สว่าง/มืด, favicon, theme.js อยู่หลัง theme-color`, () => {
      const html = read(page);
      assert.match(html, /<html lang="th">/);
      assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1[^"]*">/);
      assert.match(html, /<meta name="theme-color" content="#[0-9a-f]{6}" media="\(prefers-color-scheme: light\)">/i);
      assert.match(html, /<meta name="theme-color" content="#[0-9a-f]{6}" media="\(prefers-color-scheme: dark\)">/i);
      assert.match(html, /<link rel="icon" [^>]*href="\/icon-192\.png">/);
      assert.ok(html.lastIndexOf('name="theme-color"') < html.indexOf('src="/theme.js"'), 'theme.js ต้องอยู่หลัง meta theme-color');
      assert.doesNotMatch(html, /user-scalable=no|maximum-scale=1\b/, 'ห้ามล็อกการซูม');
    });
  }
});
