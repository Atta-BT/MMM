import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as repo from './db.js';
import { parseEntry, ALL_CATEGORIES } from './parser.js';
import { verifySignature, handleWebhook, startReminders } from './bot.js';
import { now } from './time.js';

const PORT = Number(process.env.PORT || 3000);
const WEB_USER = process.env.WEB_USER || 'admin';
const WEB_PASSWORD = process.env.WEB_PASSWORD || '';
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// ---------- helpers ----------
const MONTH_RE = /^\d{4}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': typeof data === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    ...headers,
  });
  res.end(body);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  try { return JSON.parse(raw.toString('utf8') || '{}'); } catch { return {}; }
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// กันเดารหัสผ่าน: ผิดเกิน 10 ครั้งใน 15 นาที → บล็อกชั่วคราว
const failed = new Map();
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
}
function isBlocked(ip) {
  const f = failed.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60 * 1000) { failed.delete(ip); return false; }
  return f.count >= 10;
}
function recordFail(ip) {
  const f = failed.get(ip);
  if (!f || Date.now() - f.first > 15 * 60 * 1000) failed.set(ip, { count: 1, first: Date.now() });
  else f.count++;
}

function checkAuth(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const decoded = Buffer.from(h.slice(6), 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i < 0) return false;
  const okUser = safeEqual(decoded.slice(0, i), WEB_USER);
  const okPass = safeEqual(decoded.slice(i + 1), WEB_PASSWORD);
  return okUser && okPass;
}

function validTx(b) {
  const amount = Number(b.amount);
  if (!['expense', 'income'].includes(b.type)) return 'type ต้องเป็น expense หรือ income';
  if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e9) return 'จำนวนเงินไม่ถูกต้อง';
  if (!b.category || String(b.category).length > 50) return 'ต้องระบุหมวด';
  if (b.date && !DATE_RE.test(b.date)) return 'วันที่ไม่ถูกต้อง';
  return null;
}

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---------- routes ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const method = req.method;

  if (p === '/health') return send(res, 200, 'ok');

  // LINE webhook (ไม่ต้องใช้รหัสผ่าน แต่ต้องมีลายเซ็นถูกต้อง)
  if (p === '/webhook' && method === 'POST') {
    const raw = await readBody(req);
    if (!verifySignature(raw, req.headers['x-line-signature'])) return send(res, 401, 'invalid signature');
    send(res, 200, 'ok'); // ตอบ LINE ทันที แล้วค่อยประมวลผล
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
    handleWebhook(body);
    return;
  }

  // ทุกอย่างที่เหลือต้องล็อกอิน
  if (!WEB_PASSWORD) return send(res, 503, 'กรุณาตั้งค่า WEB_PASSWORD ในไฟล์ .env ก่อนใช้หน้าเว็บ');
  const ip = clientIp(req);
  if (isBlocked(ip)) return send(res, 429, 'ลองผิดหลายครั้งเกินไป รอ 15 นาทีแล้วลองใหม่');
  if (!checkAuth(req)) {
    if (req.headers.authorization) recordFail(ip);
    return send(res, 401, 'ต้องล็อกอิน', { 'WWW-Authenticate': 'Basic realm="money", charset="UTF-8"' });
  }

  if (method === 'GET' && (p === '/' || p === '/index.html')) {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(html);
  }

  if (!p.startsWith('/api/')) return send(res, 404, 'not found');

  const month = url.searchParams.get('month') || now().month;
  if (!MONTH_RE.test(month)) return send(res, 400, { error: 'month ต้องเป็น YYYY-MM' });

  // --- transactions ---
  if (p === '/api/summary' && method === 'GET') return send(res, 200, repo.summary(month));
  if (p === '/api/transactions' && method === 'GET') return send(res, 200, repo.listTx(month));

  if (p === '/api/transactions' && method === 'POST') {
    const b = await readJson(req);
    const err = validTx(b);
    if (err) return send(res, 400, { error: err });
    const tx = repo.addTx({
      type: b.type,
      amount: Math.round(Number(b.amount) * 100) / 100,
      category: String(b.category).trim(),
      note: String(b.note || '').trim().slice(0, 200),
      date: b.date,
      source: 'web',
    });
    return send(res, 201, tx);
  }

  // พิมพ์แบบเดียวกับใน LINE เช่น "ข้าว 60"
  if (p === '/api/quick' && method === 'POST') {
    const b = await readJson(req);
    const e = parseEntry(b.text);
    if (!e) return send(res, 400, { error: 'อ่านไม่ออก ลองพิมพ์ เช่น "ข้าว 60"' });
    const date = b.date && DATE_RE.test(b.date) ? b.date : now(e.dateOffset).date;
    return send(res, 201, repo.addTx({ ...e, date, source: 'web' }));
  }

  let m = p.match(/^\/api\/transactions\/(\d+)$/);
  if (m && method === 'DELETE') {
    return repo.deleteTx(Number(m[1])) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'ไม่พบรายการ' });
  }

  if (p === '/api/categories' && method === 'GET') {
    const set = new Set([...ALL_CATEGORIES, ...repo.categoriesUsed()]);
    return send(res, 200, [...set]);
  }

  if (p === '/api/export.csv' && method === 'GET') {
    const rows = url.searchParams.get('month') ? repo.listTx(month) : repo.db.prepare('SELECT * FROM transactions ORDER BY date, id').all();
    const header = 'date,type,amount,category,note,source';
    const lines = rows.map((r) => [r.date, r.type, r.amount, r.category, r.note, r.source].map(csvEscape).join(','));
    const name = url.searchParams.get('month') ? `money-${month}.csv` : 'money-all.csv';
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
    });
    return res.end('﻿' + [header, ...lines].join('\n')); // BOM ให้ Excel อ่านภาษาไทยได้
  }

  // --- bills ---
  if (p === '/api/bills' && method === 'GET') {
    const n = now();
    return send(res, 200, repo.listBills().map((b) => repo.billStatus(b, n)));
  }

  if (p === '/api/bills' && method === 'POST') {
    const b = await readJson(req);
    const amount = Number(b.amount);
    const day = Number(b.due_day);
    if (!b.name || String(b.name).length > 50) return send(res, 400, { error: 'ต้องใส่ชื่อบิล' });
    if (!Number.isFinite(amount) || amount <= 0) return send(res, 400, { error: 'จำนวนเงินไม่ถูกต้อง' });
    if (!Number.isInteger(day) || day < 1 || day > 31) return send(res, 400, { error: 'วันที่ต้องเป็น 1–31' });
    const bill = repo.addBill({
      name: String(b.name).trim(),
      amount,
      due_day: day,
      category: String(b.category || 'บิลและที่พัก').trim(),
    });
    return send(res, 201, bill);
  }

  m = p.match(/^\/api\/bills\/(\d+)(\/pay)?$/);
  if (m) {
    const bill = repo.getBill(Number(m[1]));
    if (!bill) return send(res, 404, { error: 'ไม่พบบิล' });
    if (m[2] && method === 'POST') {
      const b = await readJson(req);
      const amount = b.amount ? Number(b.amount) : undefined;
      if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) return send(res, 400, { error: 'จำนวนเงินไม่ถูกต้อง' });
      return send(res, 201, repo.payBill(bill, amount));
    }
    if (!m[2] && method === 'DELETE') {
      repo.deleteBill(bill.id);
      return send(res, 200, { ok: true });
    }
  }

  return send(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'เกิดข้อผิดพลาด' });
  });
});

server.listen(PORT, () => {
  console.log(`💰 money-bot พร้อมแล้วที่พอร์ต ${PORT}`);
  if (!WEB_PASSWORD) console.warn('⚠️  ยังไม่ได้ตั้ง WEB_PASSWORD — หน้าเว็บจะยังใช้ไม่ได้');
  if (!process.env.LINE_CHANNEL_SECRET) console.warn('⚠️  ยังไม่ได้ตั้ง LINE_CHANNEL_SECRET — LINE bot จะยังใช้ไม่ได้');
  startReminders();
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close();
    repo.db.close();
    process.exit(0);
  });
}
