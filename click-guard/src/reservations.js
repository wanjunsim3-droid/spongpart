// 예약 API
//  공개: GET /api/availability (마감된 날짜·시간대만, 개인정보 없음)
//        POST /api/reservations (예약 신청)
//  관리자(Firebase 로그인 + 허용 이메일): /api/admin/reservations ...

import { kstDayKey } from './detect.js';
import { requireAdmin } from './firebase-auth.js';

export const MANUAL_NAME = '[수동 마감]';
const BRANDS = new Set(['스폰지 파티룸', '딴따라 공간대여']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLOT_RE = /^(am|pm)$/;
const PHONE_RE = /^[0-9+\-\s()]{8,20}$/;
const PRICE_RE = /^[0-9,]{1,12}$/;
const ID_RE = /^[A-Za-z0-9_-]{4,80}$/;
const CREATES_PER_HOUR_PER_IP = 5;
const DAY = 24 * 3600 * 1000;

function text(value, max) {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, max);
}

function addDays(dateStr, days) {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

// 예약 신청 입력값 검사. 통과하면 저장할 값, 아니면 { error }
export function validateBooking(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return { error: '잘못된 요청입니다.' };
  const today = kstDayKey(now);
  const name = text(body.name, 40);
  const phone = text(body.phone, 20);
  const date = text(body.date, 10);
  const timeSlot = text(body.timeSlot, 2);
  const guests = Number(body.guests);
  const price = text(body.price, 12);
  const originalPrice = text(body.originalPrice, 12);
  const brand = text(body.brand, 20);

  if (!name) return { error: '예약자 이름을 입력해 주세요.' };
  if (!PHONE_RE.test(phone)) return { error: '연락처 형식이 맞지 않습니다.' };
  if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return { error: '날짜 형식이 맞지 않습니다.' };
  if (date < today) return { error: '지난 날짜는 예약할 수 없습니다.' };
  if (date > addDays(today, 400)) return { error: '너무 먼 날짜입니다.' };
  if (!SLOT_RE.test(timeSlot)) return { error: '시간대를 선택해 주세요.' };
  if (!Number.isInteger(guests) || guests < 1 || guests > 200) return { error: '인원 수를 확인해 주세요.' };
  if (!PRICE_RE.test(price)) return { error: '금액 정보가 맞지 않습니다.' };
  if (originalPrice && !PRICE_RE.test(originalPrice)) return { error: '금액 정보가 맞지 않습니다.' };

  return {
    value: {
      name, phone, date, timeSlot,
      guests: String(guests), price, originalPrice,
      optionSummary: text(body.optionSummary, 200),
      note: text(body.note, 500) || '없음',
      brand: BRANDS.has(brand) ? brand : '스폰지 파티룸',
    },
  };
}

// D1 행 → 관리자 화면이 쓰던 예약 객체 모양
export function rowToRecord(r) {
  const base = {
    date: r.date,
    timeSlot: r.time_slot || '',
    phone: r.phone || '-',
    note: r.note || '',
    status: r.status,
    createdAt: r.created_at,
    createdByAdmin: r.created_by_admin || '',
    manualName: r.manual_name || '',
  };
  if (r.kind === 'manual') return { ...base, name: MANUAL_NAME, guests: '0', price: '0' };
  return {
    ...base,
    name: r.name || '예약자',
    guests: r.guests || '0',
    price: r.price || '0',
    originalPrice: r.original_price || '',
    optionSummary: r.option_summary || '',
    brand: r.brand || '스폰지 파티룸',
  };
}

// 예약 객체 → D1 행 (옛 저장소 옮기기용)
export function recordToRow(id, rec) {
  const manual = rec.name === MANUAL_NAME;
  return {
    id,
    kind: manual ? 'manual' : 'customer',
    date: text(rec.date, 10),
    time_slot: SLOT_RE.test(rec.timeSlot || '') ? rec.timeSlot : '',
    status: manual ? 'confirmed' : rec.status === 'confirmed' ? 'confirmed' : 'pending',
    name: manual ? null : text(rec.name, 40),
    manual_name: text(rec.manualName, 40) || null,
    phone: text(rec.phone, 20) || '-',
    guests: manual ? '0' : text(rec.guests, 5),
    price: manual ? '0' : text(rec.price, 12),
    original_price: text(rec.originalPrice, 12) || null,
    option_summary: text(rec.optionSummary, 200) || null,
    note: text(rec.note, 500),
    brand: manual ? null : text(rec.brand, 20) || '스폰지 파티룸',
    created_at: text(rec.createdAt, 40) || new Date().toISOString(),
    created_by_admin: text(rec.createdByAdmin, 100) || null,
  };
}

export function bookedSlots(rows) {
  const set = new Set();
  for (const r of rows) {
    const slots = r.time_slot === 'am' || r.time_slot === 'pm' ? [r.time_slot] : ['am', 'pm'];
    for (const s of slots) set.add(`${r.date}:${s}`);
  }
  return [...set].sort();
}

const INSERT_SQL = `INSERT INTO reservations
  (id, kind, date, time_slot, status, name, manual_name, phone, guests, price, original_price, option_summary, note, brand, created_at, created_by_admin)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function insertStatement(env, row, orIgnore = false) {
  const sql = orIgnore ? INSERT_SQL.replace('INSERT INTO', 'INSERT OR IGNORE INTO') : INSERT_SQL;
  return env.DB.prepare(sql).bind(
    row.id, row.kind, row.date, row.time_slot, row.status, row.name, row.manual_name, row.phone, row.guests,
    row.price, row.original_price, row.option_summary, row.note, row.brand, row.created_at, row.created_by_admin,
  );
}

async function slotTaken(env, date, timeSlot, exceptId = '') {
  const row = await env.DB.prepare(
    "SELECT id FROM reservations WHERE date = ? AND status = 'confirmed' AND (time_slot = ? OR time_slot = '') AND id != ? LIMIT 1",
  ).bind(date, timeSlot, exceptId).first();
  return Boolean(row);
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
}

// ------------------------------------------------------------------ 공개 API

export async function handlePublicApi(request, env, url, { json, clientIp }) {
  if (url.pathname === '/api/availability' && request.method === 'GET') {
    const from = addDays(kstDayKey(Date.now()), -1);
    const { results } = await env.DB.prepare(
      "SELECT date, time_slot FROM reservations WHERE status = 'confirmed' AND date >= ?",
    ).bind(from).all();
    return json({ booked: bookedSlots(results) }, 200, { 'Cache-Control': 'no-store' });
  }

  if (url.pathname === '/api/reservations' && request.method === 'POST') {
    const ip = clientIp;
    const now = Date.now();
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE kind = 'reservation' AND ip = ? AND ts > ?")
      .bind(ip, now - 3600 * 1000).first();
    if (recent && recent.n >= CREATES_PER_HOUR_PER_IP) {
      return json({ error: '짧은 시간에 신청이 너무 많습니다. 잠시 후 다시 시도하거나 전화로 문의해 주세요.' }, 429);
    }
    const body = await request.json().catch(() => null);
    const checked = validateBooking(body, now);
    if (checked.error) return json({ error: checked.error }, 400);
    const v = checked.value;
    if (await slotTaken(env, v.date, v.timeSlot)) {
      return json({ error: '선택하신 날짜와 시간대는 이미 마감되었습니다. 다른 시간대를 선택해 주세요.' }, 409);
    }
    const id = newId('res');
    await env.DB.batch([
      insertStatement(env, {
        id, kind: 'customer', date: v.date, time_slot: v.timeSlot, status: 'pending', name: v.name, manual_name: null,
        phone: v.phone, guests: v.guests, price: v.price, original_price: v.originalPrice || null,
        option_summary: v.optionSummary || null, note: v.note, brand: v.brand, created_at: new Date(now).toISOString(), created_by_admin: null,
      }),
      env.DB.prepare("INSERT INTO rate_events (ip, kind, ts) VALUES (?, 'reservation', ?)").bind(ip, now),
    ]);
    return json({ ok: true, id }, 201);
  }

  return json({ error: 'not found' }, 404);
}

// ------------------------------------------------------------------ 관리자 API

export async function handleAdminReservationsApi(request, env, url, { json }) {
  // 로컬 테스트에서만: 테스트용 서명 키(DEV_JWKS)로 만든 토큰을 받아 준다. 실제 배포에는 이 값을 넣지 않는다
  const devKeys = env.DEV_ALLOW_IP_HEADER === '1' && env.DEV_JWKS ? JSON.parse(env.DEV_JWKS) : null;
  const admin = await requireAdmin(request, env, devKeys ? { getKeys: async () => devKeys } : {});
  if (admin.error) return json({ error: admin.error, code: admin.code }, admin.status);

  const path = url.pathname.slice('/api/admin'.length);

  if (path === '/me' && request.method === 'GET') return json({ email: admin.email });

  if (path === '/reservations' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM reservations ORDER BY date ASC, created_at ASC LIMIT 5000').all();
    const reservations = {};
    for (const r of results) reservations[r.id] = rowToRecord(r);
    return json({ reservations });
  }

  // 수동 마감 만들기
  if (path === '/reservations' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const date = text(body.date, 10);
    const timeSlot = text(body.timeSlot, 2);
    if (!DATE_RE.test(date) || !SLOT_RE.test(timeSlot)) return json({ error: '날짜·시간대가 맞지 않습니다.' }, 400);
    const id = newId(`manual_${date.replace(/-/g, '')}`);
    await insertStatement(env, {
      id, kind: 'manual', date, time_slot: timeSlot, status: 'confirmed', name: null,
      manual_name: text(body.manualName, 80) || null, phone: text(body.phone, 40) || '-', guests: '0', price: '0',
      original_price: null, option_summary: null,
      note: text(body.note, 1000) || '관리자 페이지 달력에서 수동으로 예약 불가능(마감) 처리한 날짜입니다.',
      brand: null, created_at: new Date().toISOString(), created_by_admin: admin.email,
    }).run();
    return json({ ok: true, id }, 201);
  }

  // 옛 저장소에서 옮겨 오기 (같은 ID는 건너뜀)
  if (path === '/import' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const entries = Object.entries(body.reservations || {}).slice(0, 3000);
    const statements = [];
    for (const [key, rec] of entries) {
      if (!ID_RE.test(key) || !rec || typeof rec !== 'object' || !DATE_RE.test(String(rec.date || ''))) continue;
      statements.push(insertStatement(env, recordToRow(key, rec), true));
    }
    let imported = 0;
    for (let i = 0; i < statements.length; i += 50) {
      const results = await env.DB.batch(statements.slice(i, i + 50));
      imported += results.reduce((sum, r) => sum + (r.meta?.changes || 0), 0);
    }
    return json({ ok: true, received: entries.length, imported });
  }

  const match = /^\/reservations\/([A-Za-z0-9_-]{4,80})$/.exec(path);
  if (match) {
    const id = match[1];
    const row = await env.DB.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first();
    if (!row) return json({ error: '예약이 변경되거나 삭제되었습니다. 새로고침해 주세요.' }, 404);

    if (request.method === 'DELETE') {
      if (row.kind === 'manual') {
        // 같은 날짜·시간대의 수동 마감은 함께 해제(기존 동작 유지)
        await env.DB.prepare("DELETE FROM reservations WHERE kind = 'manual' AND date = ? AND time_slot = ?")
          .bind(row.date, row.time_slot).run();
      }
      await env.DB.prepare('DELETE FROM reservations WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }

    if (request.method === 'PATCH') {
      const body = await request.json().catch(() => ({}));
      const now = new Date().toISOString();
      if (row.kind === 'manual') {
        await env.DB.prepare('UPDATE reservations SET manual_name = ?, phone = ?, note = ?, updated_at = ? WHERE id = ?')
          .bind(text(body.manualName, 80) || null, text(body.phone, 40) || '-', text(body.note, 1000), now, id).run();
        return json({ ok: true });
      }
      if (body.status !== 'confirmed' && body.status !== 'pending') return json({ error: '알 수 없는 상태입니다.' }, 400);
      if (body.status === 'confirmed' && (await slotTaken(env, row.date, row.time_slot || 'am', id))) {
        return json({ error: '같은 날짜·시간대에 이미 확정된 예약이나 수동 마감이 있습니다.' }, 409);
      }
      await env.DB.prepare('UPDATE reservations SET status = ?, created_by_admin = COALESCE(created_by_admin, ?), updated_at = ? WHERE id = ?')
        .bind(body.status, body.status === 'confirmed' ? admin.email : null, now, id).run();
      return json({ ok: true });
    }
  }

  return json({ error: 'not found' }, 404);
}
