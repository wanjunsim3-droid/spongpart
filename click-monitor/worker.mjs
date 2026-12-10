import { isIP } from 'node:net';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const ipKeyPattern = /^[A-Za-z0-9_-]{43}$/;
const visitLifetime = 86_400_000;
const reviewStatuses = ['watch', 'shared', 'reported', 'excluded'];

function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(str) {
  return Uint8Array.from(atob(str.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}

function secret(value) {
  const bytes = typeof value === 'string' ? decode(value) : [];
  if (bytes.length !== 32) throw new Error('Invalid key configuration');
  return bytes;
}

async function signKey(value) {
  return crypto.subtle.importKey('raw', secret(value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function cipherKey(value) {
  return crypto.subtle.importKey('raw', secret(value), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function clientIp(request) {
  const raw = request.headers.get('CF-Connecting-IP')?.toLowerCase();
  if (isIP(raw ?? '') === 4) return raw;
  if (isIP(raw ?? '') !== 6) return null;
  const canonical = new URL('http://[' + raw + ']').hostname.slice(1, -1);
  const mapped = canonical.match(/^::ffff:([a-f0-9]+):([a-f0-9]+)$/);
  if (!mapped) return canonical;
  return mapped.slice(1).flatMap(part => {
    const number = Number.parseInt(part, 16);
    return [number >> 8, number & 255];
  }).join('.');
}

async function protectIp(env, ip) {
  const [hmac, aes] = await Promise.all([signKey(env.IP_HASH_KEY), cipherKey(env.IP_ENCRYPTION_KEY)]);
  const ipKey = encode(await crypto.subtle.sign('HMAC', hmac, encoder.encode(ip)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(ipKey) }, aes, encoder.encode(ip));
  return { ip_key: ipKey, ip_cipher: encode(iv) + '.' + encode(ciphertext) };
}

async function revealIp(env, row) {
  const [iv, data] = row.ip_cipher.split('.').map(decode);
  const plaintext = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv, additionalData: encoder.encode(row.ip_key)
  }, await cipherKey(env.IP_ENCRYPTION_KEY), data);
  return decoder.decode(plaintext);
}

async function issueToken(env, id) {
  const message = id + '.' + Date.now();
  return message + '.' + encode(await crypto.subtle.sign('HMAC', await signKey(env.VISIT_TOKEN_KEY), encoder.encode(message)));
}

async function verifyToken(env, token) {
  if (typeof token !== 'string' || token.length > 100) return null;
  const [id, time, signature, extra] = token.split('.');
  const age = Date.now() - Number(time);
  if (extra !== undefined || !uuidPattern.test(id) || !/^\d{13}$/.test(time) || !ipKeyPattern.test(signature) || age < 0 || age > visitLifetime) return null;
  const ok = await crypto.subtle.verify('HMAC', await signKey(env.VISIT_TOKEN_KEY), decode(signature), encoder.encode(id + '.' + time));
  return ok ? id : null;
}

function respond(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

async function readBody(request) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json' || !request.body) return null;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(2048);
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (length + value.length > buffer.length) {
      await reader.cancel();
      return null;
    }
    buffer.set(value, length);
    length += value.length;
  }
  try {
    const data = JSON.parse(decoder.decode(buffer.subarray(0, length)));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

async function db(env, path, { method = 'GET', body, prefer } = {}) {
  // Set the legacy service_role key or a Supabase secret API key as a Worker secret.
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, 'Content-Type': 'application/json' };
  if (env.SUPABASE_SERVICE_KEY?.startsWith('eyJ')) headers.Authorization = 'Bearer ' + env.SUPABASE_SERVICE_KEY;
  if (prefer) headers.Prefer = prefer;
  const result = await fetch(new URL('/rest/v1/' + path, env.SUPABASE_URL), {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000)
  });
  if (!result.ok) throw new Error('Database operation failed');
  const content = await result.text();
  return content ? JSON.parse(content) : null;
}

async function auth(env, path, { token, body } = {}) {
  const headers = { apikey: env.SUPABASE_PUBLIC_KEY, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  return fetch(new URL('/auth/v1/' + path, env.SUPABASE_URL), {
    method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000)
  });
}

function allowedAdmin(env, id) {
  return uuidPattern.test(id) && (env.ADMIN_USER_IDS ?? '').split(',').map(x => x.trim()).includes(id);
}

async function collect(request, env, path) {
  const origin = request.headers.get('Origin');
  if (!origin || !env.SITE_ORIGINS?.split(',').map(x => x.trim()).includes(origin)) return respond({ error: '허용되지 않은 출처' }, 403);
  const cors = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  if (request.method === 'OPTIONS') return new Response(null, {
    status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' }
  });
  if (request.method !== 'POST') return respond({ error: '허용되지 않은 요청' }, 405, cors);
  const ip = clientIp(request);
  if (!ip) return respond({ error: '접속 주소를 확인할 수 없습니다' }, 400, cors);
  if (!(await env.COLLECT_LIMIT.limit({ key: ip })).success) return respond({ error: '요청 한도 초과' }, 429, cors);
  const body = await readBody(request);
  const invalid = () => respond({ error: '잘못된 데이터' }, 400, cors);
  if (!body) return invalid();

  try {
    if (path === '/collect/visit') {
      const keyword = typeof body.keyword === 'string' ? body.keyword.normalize('NFC').trim() : '';
      if (typeof body.id !== 'string' || !uuidPattern.test(body.id) || !['sponge', 'ddanddara'].includes(body.landing) ||
        !keyword || Array.from(keyword).length > 100 || /[\p{Cc}\p{Cf}]/u.test(keyword)) return invalid();
      await db(env, 'ad_visits?on_conflict=id', {
        method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal',
        body: { id: body.id, keyword, landing: body.landing, ...await protectIp(env, ip) }
      });
      return respond({ token: await issueToken(env, body.id) }, 200, cors);
    }
    const id = await verifyToken(env, body.token);
    if (!id || !Number.isInteger(body.seconds) || body.seconds < 0 || body.seconds > 86400 ||
      typeof body.converted !== 'boolean') return invalid();
    await db(env, 'rpc/ad_update_visit', {
      method: 'POST', body: { visit_id: id, seconds_seen: body.seconds, converted: body.converted }
    });
    return respond({ ok: true }, 200, cors);
  } catch {
    return respond({ error: '유입 기록 서비스를 사용할 수 없습니다' }, 503, cors);
  }
}

function validThresholds(body) {
  if (!body) return false;
  const values = [body.ten_minutes, body.one_hour, body.one_day];
  return values.every(x => Number.isInteger(x) && x >= 2 && x <= 1000) && values[0] <= values[1] && values[1] <= values[2];
}

function csvCell(value) {
  let cell = String(value ?? '');
  if (/^[\s\p{Cf}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(cell)) cell = "'" + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

async function admin(request, env, url) {
  const { pathname } = url;
  const method = request.method;
  if (!['GET', 'POST'].includes(method)) return respond({ error: '허용되지 않은 요청' }, 405);
  if (method === 'POST' && request.headers.get('Origin') !== url.origin) return respond({ error: '허용되지 않은 출처' }, 403);
  if (pathname === '/api/login' && method === 'POST') {
    const ip = clientIp(request);
    if (!ip || !(await env.LOGIN_LIMIT.limit({ key: ip })).success) return respond({ error: '로그인 요청 한도 초과' }, 429);
    const body = await readBody(request);
    if (typeof body?.email !== 'string' || typeof body.password !== 'string') return respond({ error: '이메일과 비밀번호를 입력하세요' }, 400);
    const result = await auth(env, 'token?grant_type=password', { body: { email: body.email, password: body.password } });
    if (result.status === 429) return respond({ error: '로그인 요청 한도 초과' }, 429);
    if (!result.ok) return respond({ error: '로그인에 실패했습니다' }, 401);
    const session = await result.json();
    if (!allowedAdmin(env, session.user?.id)) return respond({ error: '관리자 권한이 필요합니다' }, 403);
    return respond({ token: session.access_token });
  }
  const bearer = request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{1,4096})$/)?.[1];
  if (!bearer) return respond({ error: '관리자 로그인이 필요합니다' }, 401);
  const result = await auth(env, 'user', { token: bearer });
  if (!result.ok) return respond({ error: '다시 로그인해 주세요' }, 401);
  const { id } = await result.json();
  if (!allowedAdmin(env, id)) return respond({ error: '관리자 권한이 필요합니다' }, 403);

  if (pathname === '/api/thresholds' && method === 'GET') {
    const [row] = await db(env, 'ad_thresholds?select=ten_minutes,one_hour,one_day&id=eq.true');
    return respond(row);
  }
  if (pathname === '/api/thresholds' && method === 'POST') {
    const body = await readBody(request);
    if (!validThresholds(body)) return respond({ error: '2~1000의 정수를 작은 시간 기준부터 오름차순으로 입력하세요' }, 400);
    const { ten_minutes, one_hour, one_day } = body;
    await db(env, 'ad_thresholds?id=eq.true', { method: 'PATCH', body: { ten_minutes, one_hour, one_day } });
    return respond({ ok: true });
  }
  if (pathname === '/api/candidates' && method === 'GET') {
    return respond(await db(env, 'rpc/ad_candidates'));
  }

  const key = url.searchParams.get('key');
  if (!ipKeyPattern.test(key || '')) return respond({ error: '잘못된 IP 식별자' }, 400);
  const filter = 'ip_key=eq.' + key;
  const recent = encodeURIComponent(new Date(Date.now() - visitLifetime).toISOString());
  if (pathname === '/api/review' && method === 'POST') {
    const body = await readBody(request);
    if (!reviewStatuses.includes(body?.status)) return respond({ error: '잘못된 검토 상태' }, 400);
    const rows = await db(env, 'ad_visits?select=id&' + filter + '&arrived_at=gte.' + recent + '&limit=1');
    if (!rows.length) return respond({ error: '유입 내역이 없습니다' }, 404);
    await db(env, 'ad_reviews?on_conflict=ip_key', {
      method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
      body: { ip_key: key, status: body.status, reviewed_at: new Date().toISOString(), reviewed_by: id }
    });
    return respond({ ok: true });
  }
  if (pathname === '/api/ip' && method === 'GET') {
    const [row] = await db(env, 'ad_visits?select=ip_key,ip_cipher&' + filter + '&arrived_at=gte.' + recent + '&order=arrived_at.desc&limit=1');
    return row ? respond({ ip: await revealIp(env, row) }) : respond({ error: '유입 내역이 없습니다' }, 404);
  }
  if (method === 'GET' && ['/api/visits', '/api/export'].includes(pathname)) {
    const fields = 'keyword,landing,arrived_at,active_seconds,converted_at';
    const rows = await db(env, 'ad_visits?select=' + fields + '&' + filter + '&arrived_at=gte.' + recent + '&order=arrived_at.desc&limit=500');
    if (pathname === '/api/visits') return respond(rows);
    const includeIp = url.searchParams.get('include_ip') === '1';
    const [ipRow] = includeIp ? await db(env, 'ad_visits?select=ip_key,ip_cipher&' + filter + '&arrived_at=gte.' + recent + '&limit=1') : [];
    const address = ipRow ? await revealIp(env, ipRow) : '';
    const headings = ['IP 식별자', 'IP', '광고 키워드', '페이지', '접속 시각(UTC)', '관측 체류(초)', '예약 신청 저장 시각(UTC)'];
    const lines = [headings, ...rows.map(row => [
      key, address, row.keyword, row.landing, row.arrived_at, row.active_seconds, row.converted_at
    ])];
    return new Response('\uFEFF' + lines.map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n', {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="naver-ad-visits.csv"',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
      }
    });
  }
  return respond({ error: '경로를 찾을 수 없습니다' }, 404);
}

async function purge(env) {
  const days = Number(env.RETENTION_DAYS);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('Invalid retention configuration');
  const cutoff = n => encodeURIComponent(new Date(Date.now() - n * visitLifetime).toISOString());
  await Promise.all([
    db(env, 'ad_visits?arrived_at=lt.' + cutoff(days), { method: 'DELETE' }),
    db(env, 'ad_reviews?reviewed_at=lt.' + cutoff(30), { method: 'DELETE' })
  ]);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (['/collect/visit', '/collect/update'].includes(url.pathname)) return await collect(request, env, url.pathname);
      if (url.pathname.startsWith('/api/')) return await admin(request, env, url);
      const asset = await env.ASSETS.fetch(request);
      const response = new Response(asset.body, asset);
      response.headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      response.headers.set('Referrer-Policy', 'no-referrer');
      response.headers.set('X-Content-Type-Options', 'nosniff');
      return response;
    } catch {
      return respond({ error: '서비스 설정 또는 연결을 확인하세요' }, 503);
    }
  },
  scheduled(_event, env, ctx) {
    ctx.waitUntil(purge(env));
  }
};
