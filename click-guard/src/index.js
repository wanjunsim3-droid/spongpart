// 스폰지파티룸 부정클릭 감시 Worker
//  - POST /collect        : 사이트에서 보내는 방문·체류·예약전환 기록
//  - /admin/              : 관리자 대시보드(정적 파일, public/admin)
//  - /admin/api/*         : 관리자 전용 API(로그인 필요)
//  - 매일 03:00(한국시간)  : 보관 기간이 지난 기록 자동 삭제

import { analyze, normalizeSettings, kstRangeToUtc, kstDayKey, suspectsCsv, clicksCsv } from './detect.js';
import { passwordMatches, createSessionCookie, clearSessionCookie, isValidSession } from './auth.js';
import { handlePublicApi, handleAdminReservationsApi } from './reservations.js';

const MAX_BODY = 4096;
const EVENTS_PER_10MIN_PER_IP = 120;
const LOGIN_FAILS_PER_15MIN = 5;
const VALID_STATUS = new Set(['blocked', 'reported', 'false_positive', 'whitelist']);
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const IP_RE = /^[0-9A-Fa-f:.]{2,45}$/;

function clip(value, max) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s.slice(0, max) : null;
}

function clientIp(request, env) {
  if (env.DEV_ALLOW_IP_HEADER === '1') {
    const fake = request.headers.get('X-Test-IP');
    if (fake && IP_RE.test(fake)) return fake;
  }
  return request.headers.get('CF-Connecting-IP') || '0.0.0.0';
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

// ---------------------------------------------------------------- 수집

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function handleCollect(request, env) {
  const cors = corsHeaders(request, env);
  if (!cors) return new Response(null, { status: 403 });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const text = await request.text();
  if (text.length > MAX_BODY) return new Response(null, { status: 413, headers: cors });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400, headers: cors });
  }

  const ip = clientIp(request, env);
  const now = Date.now();
  const sid = typeof body.sid === 'string' && ID_RE.test(body.sid) ? body.sid : null;
  const vid = typeof body.vid === 'string' && ID_RE.test(body.vid) ? body.vid : null;
  if (!sid) return new Response(null, { status: 400, headers: cors });

  if (body.t === 'landing' && vid) {
    // 한 IP가 기록을 폭주시키지 못하게 막는다(무료 한도 보호)
    const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM visits WHERE ip = ? AND ts > ?')
      .bind(ip, now - 10 * 60 * 1000).first();
    if (recent && recent.n >= EVENTS_PER_10MIN_PER_IP) return new Response(null, { status: 204, headers: cors });

    const ad = body.ad && typeof body.ad === 'object' ? body.ad : {};
    const isAd = Object.values(ad).some((v) => v) ? 1 : 0;
    let refHost = null;
    try {
      refHost = body.ref ? new URL(String(body.ref)).hostname : null;
    } catch { /* 잘못된 주소는 버린다 */ }

    await env.DB.prepare(
      `INSERT OR IGNORE INTO visits (id, ts, ip, session_id, is_ad, keyword, ad_query, media, ad_rank, campaign_type, nav_type, page, ref_host, ua, net_org, country)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      vid, now, ip, sid, isAd,
      clip(ad.keyword, 100), clip(ad.query, 100), clip(ad.media, 40), clip(ad.rank, 10), clip(ad.campaignType, 10),
      clip(body.nav, 20), clip(body.page, 120), clip(refHost, 120),
      clip(request.headers.get('User-Agent'), 200),
      clip(request.cf?.asOrganization, 100), clip(request.cf?.country, 4),
    ).run();
  } else if (body.t === 'leave' && vid) {
    const dwell = Math.min(Math.max(0, Math.round(Number(body.dwell) || 0)), 6 * 3600 * 1000);
    await env.DB.prepare('UPDATE visits SET dwell_ms = ? WHERE id = ? AND session_id = ? AND (dwell_ms IS NULL OR dwell_ms < ?)')
      .bind(dwell, vid, sid, dwell).run();
  } else if (body.t === 'conversion') {
    await env.DB.prepare('UPDATE visits SET converted = 1, converted_ts = ? WHERE session_id = ? AND converted = 0 AND ts > ?')
      .bind(now, sid, now - 7 * 24 * 3600 * 1000).run();
  } else {
    return new Response(null, { status: 400, headers: cors });
  }
  return new Response(null, { status: 204, headers: cors });
}

// ---------------------------------------------------------------- 관리자

async function loadSettings(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'detection'").first();
  let raw = null;
  try {
    raw = row ? JSON.parse(row.value) : null;
  } catch { /* 깨진 설정은 기본값으로 */ }
  return normalizeSettings(raw);
}

async function loadStatuses(env) {
  const { results } = await env.DB.prepare('SELECT ip, status, memo, updated_ts FROM ip_status').all();
  const map = {};
  for (const r of results) map[r.ip] = r;
  return map;
}

function rangeFrom(url) {
  const today = kstDayKey(Date.now());
  const from = url.searchParams.get('from') || today;
  const to = url.searchParams.get('to') || today;
  return kstRangeToUtc(from, to);
}

async function loadVisits(env, range, extraWhere = '', binds = [], limit = 50000) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM visits WHERE ts >= ? AND ts < ? ${extraWhere} ORDER BY ts DESC LIMIT ${limit}`,
  ).bind(range.start, range.end, ...binds).all();
  return results;
}

async function handleLogin(request, env, secure) {
  const ip = clientIp(request, env);
  const now = Date.now();
  const fails = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND ts > ?')
    .bind(ip, now - 15 * 60 * 1000).first();
  if (fails && fails.n >= LOGIN_FAILS_PER_15MIN) {
    return json({ error: '로그인 실패가 많아 15분 동안 잠겼습니다.' }, 429);
  }
  let body = {};
  try {
    body = await request.json();
  } catch { /* 빈 요청 */ }
  if (!(await passwordMatches(body.password, env.ADMIN_PASSWORD))) {
    await env.DB.prepare('INSERT INTO login_attempts (ip, ts) VALUES (?, ?)').bind(ip, now).run();
    return json({ error: '비밀번호가 맞지 않습니다.' }, 401);
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
  return json({ ok: true }, 200, { 'Set-Cookie': await createSessionCookie(env.SESSION_SECRET, now, secure) });
}

async function handleAdminApi(request, env, url) {
  const secure = url.protocol === 'https:';
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
    return json({ error: 'Worker에 ADMIN_PASSWORD와 SESSION_SECRET 비밀값을 먼저 등록해 주세요.' }, 503);
  }
  const path = url.pathname.slice('/admin/api'.length);
  const mutating = request.method !== 'GET';
  // 다른 사이트에서 몰래 요청을 보내지 못하게(CSRF) 사용자 정의 헤더를 요구한다
  if (mutating && request.headers.get('X-Click-Guard') !== '1') return json({ error: 'bad request' }, 400);

  if (path === '/login' && request.method === 'POST') return handleLogin(request, env, secure);
  if (path === '/logout' && request.method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(secure) });
  }
  if (!(await isValidSession(request, env.SESSION_SECRET))) return json({ error: '로그인이 필요합니다.' }, 401);

  if (path === '/me') return json({ ok: true });

  if (path === '/report' && request.method === 'GET') {
    const range = rangeFrom(url);
    if (!range) return json({ error: '날짜 형식이 맞지 않습니다.' }, 400);
    const [visits, settings, statuses] = await Promise.all([loadVisits(env, range), loadSettings(env), loadStatuses(env)]);
    const report = analyze(visits, settings, statuses);
    const recentClicks = visits.filter((v) => v.is_ad).slice(0, 200);
    const whitelist = Object.values(statuses).filter((s) => s.status === 'whitelist');
    return json({ ...report, recentClicks, whitelist });
  }

  if (path === '/visits' && request.method === 'GET') {
    const range = rangeFrom(url);
    const ip = url.searchParams.get('ip') || '';
    if (!range || !IP_RE.test(ip)) return json({ error: '잘못된 요청입니다.' }, 400);
    return json({ visits: await loadVisits(env, range, 'AND ip = ?', [ip], 500) });
  }

  if (path === '/settings' && request.method === 'PUT') {
    const settings = normalizeSettings(await request.json().catch(() => null));
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('detection', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(JSON.stringify(settings)).run();
    return json({ settings });
  }

  if (path === '/ip-status' && request.method === 'PUT') {
    const body = await request.json().catch(() => ({}));
    const ip = String(body.ip || '');
    if (!IP_RE.test(ip)) return json({ error: 'IP 형식이 맞지 않습니다.' }, 400);
    if (!body.status) {
      await env.DB.prepare('DELETE FROM ip_status WHERE ip = ?').bind(ip).run();
      return json({ ok: true });
    }
    if (!VALID_STATUS.has(body.status)) return json({ error: '알 수 없는 상태입니다.' }, 400);
    await env.DB.prepare(
      'INSERT INTO ip_status (ip, status, memo, updated_ts) VALUES (?, ?, ?, ?) ON CONFLICT(ip) DO UPDATE SET status = excluded.status, memo = excluded.memo, updated_ts = excluded.updated_ts',
    ).bind(ip, body.status, clip(body.memo, 200), Date.now()).run();
    return json({ ok: true });
  }

  if (path === '/export.csv' && request.method === 'GET') {
    const range = rangeFrom(url);
    if (!range) return json({ error: '날짜 형식이 맞지 않습니다.' }, 400);
    const kind = url.searchParams.get('kind') === 'clicks' ? 'clicks' : 'suspects';
    let csv;
    if (kind === 'clicks') {
      const visits = await loadVisits(env, range, 'AND is_ad = 1');
      csv = clicksCsv(visits.reverse());
    } else {
      const [visits, settings, statuses] = await Promise.all([loadVisits(env, range), loadSettings(env), loadStatuses(env)]);
      csv = suspectsCsv(analyze(visits, settings, statuses).suspects);
    }
    const name = `${kind === 'clicks' ? 'ad-clicks' : 'suspect-ips'}_${url.searchParams.get('from')}_${url.searchParams.get('to')}.csv`;
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9_.-]/g, '')}"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  return json({ error: 'not found' }, 404);
}

// ---------------------------------------------------------------- 예약 API (홈페이지·예약관리 화면에서 호출)

async function handleApi(request, env, url) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return json({ error: '허용되지 않은 사이트입니다.' }, 403);
  const cors = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const helpers = { json, clientIp: clientIp(request, env) };
  const res = url.pathname.startsWith('/api/admin/')
    ? await handleAdminReservationsApi(request, env, url, helpers)
    : await handlePublicApi(request, env, url, helpers);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

// ---------------------------------------------------------------- 진입점

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/collect') return await handleCollect(request, env);
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, url);
      if (url.pathname.startsWith('/admin/api/')) return await handleAdminApi(request, env, url);
      if (url.pathname === '/' || url.pathname === '/admin') return Response.redirect(`${url.origin}/admin/`, 302);
      return new Response('Not found', { status: 404 });
    } catch (err) {
      console.error(err);
      return json({ error: '서버 오류가 발생했습니다.' }, 500);
    }
  },

  async scheduled(_event, env) {
    const settings = await loadSettings(env);
    const cutoff = Date.now() - settings.retentionDays * 24 * 3600 * 1000;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM visits WHERE ts < ?').bind(cutoff),
      env.DB.prepare('DELETE FROM login_attempts WHERE ts < ?').bind(Date.now() - 24 * 3600 * 1000),
      env.DB.prepare('DELETE FROM rate_events WHERE ts < ?').bind(Date.now() - 24 * 3600 * 1000),
    ]);
  },
};
