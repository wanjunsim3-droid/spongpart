// 로컬 통합 테스트: `npm run dev` 로 Worker를 띄운 뒤 `npm run test:smoke`
// (.dev.vars 의 DEV_ALLOW_IP_HEADER=1, ALLOWED_ORIGINS에 http://localhost:5173 필요)
import assert from 'node:assert/strict';

const BASE = process.env.CG_URL || 'http://127.0.0.1:8787';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = process.env.CG_PASSWORD || 'local-test-password';
const run = Date.now().toString(36);
const testIp = `10.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}.9`;

async function collect(payload, ip = testIp, origin = ORIGIN) {
  return fetch(`${BASE}/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Origin: origin, 'X-Test-IP': ip, 'User-Agent': 'smoke-test' },
    body: JSON.stringify(payload),
  });
}

function step(name) {
  console.log(`✔ ${name}`);
}

// 1. 허용되지 않은 사이트에서 온 기록은 거절
assert.equal((await collect({ t: 'landing', sid: `sid-${run}-x`, vid: `vid-${run}-x` }, testIp, 'https://evil.example')).status, 403);
step('허용 안 된 Origin 거절');

// 2. 광고 클릭 3회(10분 안) + 새로고침 1회 + 체류 + 다른 IP의 예약 전환
for (let i = 0; i < 3; i++) {
  const res = await collect({ t: 'landing', sid: `sid-${run}-${i}`, vid: `vid-${run}-${i}`, nav: 'navigate', page: '/', ad: { keyword: '광명파티룸', query: '철산 파티룸', media: '27758', rank: '1' } });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
}
await collect({ t: 'landing', sid: `sid-${run}-0`, vid: `vid-${run}-r`, nav: 'reload', page: '/', ad: { keyword: '광명파티룸' } });
assert.equal((await collect({ t: 'leave', sid: `sid-${run}-0`, vid: `vid-${run}-0`, dwell: 2500 })).status, 204);
assert.equal((await collect({ t: 'bogus', sid: `sid-${run}-0` })).status, 400);
step('광고 접속·새로고침·체류 기록');

const guestIp = `10.250.${Math.floor(Math.random() * 200)}.7`;
for (let i = 0; i < 3; i++) {
  await collect({ t: 'landing', sid: `sid-${run}-g`, vid: `vid-${run}-g${i}`, nav: 'navigate', page: '/', ad: { keyword: '파티룸 대여' } }, guestIp);
}
await collect({ t: 'conversion', sid: `sid-${run}-g` }, guestIp);
step('예약 전환 기록');

// 3. 로그인 전에는 관리자 API 접근 불가
assert.equal((await fetch(`${BASE}/admin/api/report`)).status, 401);
assert.equal((await fetch(`${BASE}/admin/api/login`, { method: 'POST', body: '{}' })).status, 400); // CSRF 헤더 없음
step('미로그인·CSRF 차단');

// 4. 로그인
const login = await fetch(`${BASE}/admin/api/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Click-Guard': '1', 'X-Test-IP': `10.1.1.${run.length}` },
  body: JSON.stringify({ password: PASSWORD }),
});
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
assert.match(login.headers.get('set-cookie'), /HttpOnly/);
const auth = { Cookie: cookie, 'X-Click-Guard': '1', 'Content-Type': 'application/json' };
step('관리자 로그인');

// 5. 리포트 판정 확인
let report = await (await fetch(`${BASE}/admin/api/report`, { headers: auth })).json();
const mine = report.suspects.find((s) => s.ip === testIp);
assert.ok(mine, '반복 클릭 IP가 의심 목록에 있어야 함');
assert.equal(mine.clicks, 3, '새로고침은 빼고 3회');
assert.equal(mine.level, 'watch');
assert.equal(mine.shortDwell, 1);
const guest = report.suspects.find((s) => s.ip === guestIp);
assert.equal(guest.level, 'excluded', '예약한 IP는 제외');
step('반복 클릭 탐지·새로고침 제외·예약 IP 제외');

// 6. 처리 상태 저장 → 반영
assert.equal((await fetch(`${BASE}/admin/api/ip-status`, { method: 'PUT', headers: auth, body: JSON.stringify({ ip: testIp, status: 'blocked', memo: 'smoke' }) })).status, 200);
report = await (await fetch(`${BASE}/admin/api/report`, { headers: auth })).json();
assert.equal(report.suspects.find((s) => s.ip === testIp).status, 'blocked');
step('처리 상태 저장');

// 7. 기준 변경(10분 4회) → 이제 잡히지 않음 → 원래대로
await fetch(`${BASE}/admin/api/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ limit10m: 4 }) });
report = await (await fetch(`${BASE}/admin/api/report`, { headers: auth })).json();
assert.equal(report.settings.limit10m, 4);
assert.ok(!report.suspects.find((s) => s.ip === testIp));
await fetch(`${BASE}/admin/api/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ limit10m: 3 }) });
step('탐지 기준 변경');

// 8. CSV
const csvRes = await fetch(`${BASE}/admin/api/export.csv?kind=suspects`, { headers: auth });
assert.equal(csvRes.status, 200);
const csv = await csvRes.text();
assert.ok(csv.includes(testIp) && csv.includes('판정 사유'));
const clicksCsv = await (await fetch(`${BASE}/admin/api/export.csv?kind=clicks`, { headers: auth })).text();
assert.ok(clicksCsv.includes('광명파티룸'));
step('CSV 출력');

// 9. 로그인 5회 실패하면 잠금
const badIp = `10.2.2.${Math.floor(Math.random() * 200)}`;
let last;
for (let i = 0; i < 6; i++) {
  last = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Click-Guard': '1', 'X-Test-IP': badIp }, body: JSON.stringify({ password: 'wrong' }),
  });
}
assert.equal(last.status, 429);
step('로그인 실패 잠금');

// 10. 대시보드 화면과 보안 헤더
const page = await fetch(`${BASE}/admin/`);
assert.equal(page.status, 200);
assert.match(await page.text(), /광고 클릭 감시/);
step('대시보드 화면 제공');

// ------------------------------------------------------------------ 예약 API
const { makeToken } = await import('./dev-token.mjs');
const api = (path, { method = 'GET', body, token, origin = ORIGIN, ip = `10.3.${Math.floor(Math.random() * 200)}.1` } = {}) => fetch(`${BASE}${path}`, {
  method,
  headers: {
    Origin: origin, 'X-Test-IP': ip,
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
  body: body ? JSON.stringify(body) : undefined,
});
const kstToday = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const futureDate = (days) => new Date(Date.now() + 9 * 3600e3 + days * 86400e3).toISOString().slice(0, 10);
const bookDate = futureDate(30 + Math.floor(Math.random() * 300));
const booking = { name: '테스트', phone: '010-0000-0000', date: bookDate, timeSlot: 'pm', guests: '6', price: '250,000', originalPrice: '300,000', optionSummary: '테스트', note: '', brand: '스폰지 파티룸' };

assert.equal((await api('/api/availability', { origin: 'https://evil.example' })).status, 403);
const created = await api('/api/reservations', { method: 'POST', body: booking });
assert.equal(created.status, 201);
const { id: resId } = await created.json();
assert.equal((await api('/api/reservations', { method: 'POST', body: { ...booking, date: '2020-01-01' } })).status, 400);
step('예약 신청 저장·잘못된 신청 거절');

let avail = await (await api('/api/availability')).json();
assert.ok(!avail.booked.includes(`${bookDate}:pm`), '대기 중 예약은 마감으로 보이지 않음');
assert.ok(!JSON.stringify(avail).includes('010-0000-0000'), '공개 API에 연락처 없음');
step('공개 예약 현황에 개인정보 없음');

// 관리자 권한
assert.equal((await api('/api/admin/reservations')).status, 401);
const strangerToken = await makeToken({ email: 'stranger@example.com' });
assert.equal((await api('/api/admin/reservations', { token: strangerToken })).status, 403);
const unverified = await api('/api/admin/reservations', { token: await makeToken({ email: 'edusim71@gmail.com', emailVerified: false }) });
assert.equal(unverified.status, 403);
assert.equal((await unverified.json()).code, 'email_not_verified');
// 서명 가운데 글자를 바꾼 위조 토큰 (마지막 글자는 의미 없는 비트라 바꿔도 같은 값이 될 수 있음)
const realToken = await makeToken({ email: 'edusim71@gmail.com' });
const mid = realToken.length - 40;
const forged = realToken.slice(0, mid) + (realToken[mid] === 'A' ? 'B' : 'A') + realToken.slice(mid + 1);
assert.equal((await api('/api/admin/reservations', { token: forged })).status, 401);
step('관리자 API: 미로그인·외부인·미인증·위조 토큰 거절');

const adminToken = await makeToken({ email: 'edusim71@gmail.com' });
let list = (await (await api('/api/admin/reservations', { token: adminToken })).json()).reservations;
assert.equal(list[resId].phone, '010-0000-0000');
assert.equal(list[resId].status, 'pending');

assert.equal((await api(`/api/admin/reservations/${resId}`, { method: 'PATCH', body: { status: 'confirmed' }, token: adminToken })).status, 200);
avail = await (await api('/api/availability')).json();
assert.ok(avail.booked.includes(`${bookDate}:pm`));
assert.equal((await api('/api/reservations', { method: 'POST', body: booking })).status, 409);
step('관리자 확정 → 달력 마감 → 같은 시간대 신청 거절');

const manual = await api('/api/admin/reservations', { method: 'POST', body: { date: bookDate, timeSlot: 'am', manualName: '전화 예약', note: '메모' }, token: adminToken });
assert.equal(manual.status, 201);
const { id: manualId } = await manual.json();
await api(`/api/admin/reservations/${manualId}`, { method: 'PATCH', body: { manualName: '전화 예약2', phone: '010-1', note: '수정' }, token: adminToken });
list = (await (await api('/api/admin/reservations', { token: adminToken })).json()).reservations;
assert.equal(list[manualId].name, '[수동 마감]');
assert.equal(list[manualId].manualName, '전화 예약2');
assert.equal(list[manualId].createdByAdmin, 'edusim71@gmail.com');
assert.equal((await api(`/api/admin/reservations/${manualId}`, { method: 'DELETE', token: adminToken })).status, 200);
step('수동 마감 만들기·수정·해제');

const legacyKey = `res_legacy_${run}`;
const imported = await (await api('/api/admin/import', {
  method: 'POST', token: adminToken,
  body: { reservations: { [legacyKey]: { name: '옛 고객', phone: '010-9', date: futureDate(5), timeSlot: 'am', status: 'confirmed', guests: '3', price: '100,000' }, 'bad key!': { date: 'x' } } },
})).json();
assert.equal(imported.imported, 1);
const again = await (await api('/api/admin/import', { method: 'POST', token: adminToken, body: { reservations: { [legacyKey]: { name: '중복', date: futureDate(5) } } } })).json();
assert.equal(again.imported, 0, '같은 예약은 두 번 들어가지 않음');
step('옛 예약 옮기기(중복 건너뜀)');

for (const key of [resId, legacyKey]) await api(`/api/admin/reservations/${key}`, { method: 'DELETE', token: adminToken });
list = (await (await api('/api/admin/reservations', { token: adminToken })).json()).reservations;
assert.ok(!list[resId] && !list[legacyKey]);
step('예약 삭제');

const spamIp = `10.4.${Math.floor(Math.random() * 200)}.4`;
let lastStatus;
for (let i = 0; i < 6; i++) {
  lastStatus = (await api('/api/reservations', { method: 'POST', ip: spamIp, body: { ...booking, timeSlot: 'am', date: futureDate(400 - i) } })).status;
}
assert.equal(lastStatus, 429);
step('같은 IP의 예약 신청 폭주 차단');
void kstToday;

console.log('\n모든 통합 테스트 통과');
