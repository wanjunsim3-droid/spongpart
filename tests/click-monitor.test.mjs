import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../click-monitor/worker.mjs';

const workerOrigin = 'https://monitor.example.com';
const site = 'https://party.example.com';
const user = '24f6e24a-0e17-489b-b33d-b1804e664ac3';
const id = 'e522324f-afc9-447a-923a-a62ac0dbb266';

test('광고 유입의 IP 보호, 토큰 확인, 관리자 검증 및 안전한 CSV', async t => {
  const keys = Array.from({ length: 3 }, () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
  const env = {
    SITE_ORIGINS: site, SUPABASE_URL: 'https://db.example.com', SUPABASE_SERVICE_KEY: 'server-key',
    SUPABASE_PUBLIC_KEY: 'login-key', ADMIN_USER_IDS: user,
    IP_HASH_KEY: keys[0], IP_ENCRYPTION_KEY: keys[1], VISIT_TOKEN_KEY: keys[2],
    COLLECT_LIMIT: { limit: async () => ({ success: true }) },
    LOGIN_LIMIT: { limit: async () => ({ success: true }) }
  };
  const ip = '2001:db8::1';
  const updates = [];
  const rows = new Map();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = options.method ?? 'GET';
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.pathname.startsWith('/auth/')) {
      assert.equal(options.headers.apikey, 'login-key');
      if (url.pathname.endsWith('/token')) {
        return Response.json({ access_token: 'admin-token', user: { id: user } });
      }
      if (options.headers.Authorization === 'Bearer admin-token') return Response.json({ id: user });
      return Response.json({ id: id });
    }
    assert.equal(options.headers.apikey, 'server-key');
    if (url.pathname.endsWith('/ad_visits')) {
      if (method === 'POST') {
        assert.equal(options.headers.Prefer, 'resolution=ignore-duplicates,return=minimal');
        if (!rows.has(body.id)) rows.set(body.id, body);
        return new Response(null, { status: 201 });
      }
      return Response.json([...rows.values()].map(row => ({ ...row, active_seconds: 9 })));
    }
    if (url.pathname.endsWith('/ad_update_visit')) {
      updates.push(body);
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/ad_thresholds') && method === 'PATCH') {
      assert.deepEqual(body, { ten_minutes: 3, one_hour: 5, one_day: 11 });
      return new Response(null, { status: 204 });
    }
    assert.fail('Unexpected URL ' + url);
  });

  function call(path, { body, origin = site, bearer, method, cfIp = '2001:0DB8:0:0:0:0:0:1' } = {}) {
    const headers = { Origin: origin, 'CF-Connecting-IP': cfIp, 'X-Forwarded-For': '192.0.2.10' };
    if (body) headers['Content-Type'] = 'application/json';
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    return worker.fetch(new Request(workerOrigin + path, {
      method: method ?? (body ? 'POST' : 'GET'), headers, body: body && JSON.stringify(body)
    }), env);
  }

  const input = { id, keyword: '=1+1', landing: 'sponge' };
  assert.equal((await call('/collect/visit', { body: input, origin: 'https://other.example.com' })).status, 403);
  assert.equal((await call('/collect/visit', { body: input, cfIp: 'n/a' })).status, 400);
  const preflight = await call('/collect/visit', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), site);

  const first = await call('/collect/visit', { body: input });
  assert.equal(first.status, 200);
  const { token } = await first.json();
  assert.equal((await call('/collect/visit', { body: input })).status, 200);
  assert.equal(rows.size, 1);
  const saved = rows.get(id);
  assert.match(saved.ip_key, /^[\w-]{43}$/);
  assert.equal(JSON.stringify(saved).includes(ip), false);

  assert.equal((await call('/collect/update', { body: { token: token + 'A', seconds: 9, converted: true } })).status, 400);
  assert.equal((await call('/collect/update', { body: { token, seconds: 9, converted: true } })).status, 200);
  assert.deepEqual(updates, [{ visit_id: id, seconds_seen: 9, converted: true }]);

  const query = '?key=' + saved.ip_key;
  assert.equal((await call('/api/ip' + query)).status, 401);
  assert.equal((await call('/api/ip' + query, { bearer: 'ordinary-user' })).status, 403);
  const login = await call('/api/login', { body: { email: 'admin@example.com', password: 'test' }, origin: workerOrigin });
  const admin = { bearer: (await login.json()).token, origin: workerOrigin };
  const address = await call('/api/ip' + query, admin);
  assert.equal(address.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await address.json(), { ip });
  assert.equal((await call('/api/thresholds', { ...admin, body: { ten_minutes: 5, one_hour: 2, one_day: 10 } })).status, 400);
  assert.equal((await call('/api/thresholds', { ...admin, body: { ten_minutes: 3, one_hour: 5, one_day: 11 } })).status, 200);

  const masked = await (await call('/api/export' + query, admin)).text();
  assert.equal(masked.includes(ip), false);
  assert.ok(masked.includes('"\'=1+1"'));
  const csv = await call('/api/export' + query + '&include_ip=1', admin);
  assert.match(csv.headers.get('Content-Type'), /^text\/csv/);
  assert.ok((await csv.text()).includes(ip));
});
