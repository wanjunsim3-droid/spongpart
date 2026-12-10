import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

import { validateBooking, rowToRecord, recordToRow, bookedSlots, MANUAL_NAME } from '../src/reservations.js';
import { verifyFirebaseToken, requireAdmin } from '../src/firebase-auth.js';

const NOW = Date.parse('2026-12-10T03:00:00Z'); // 한국시간 12:00
const good = {
  name: '홍길동', phone: '010-1234-5678', date: '2026-12-20', timeSlot: 'pm', guests: '8',
  price: '250,000', originalPrice: '300,000', optionSummary: '주말 / 야간 / 6시간', note: '', brand: '스폰지 파티룸',
};

test('정상 예약 신청은 통과하고 상태는 서버가 정한다', () => {
  const { value, error } = validateBooking({ ...good, status: 'confirmed' }, NOW);
  assert.equal(error, undefined);
  assert.equal(value.guests, '8');
  assert.equal(value.note, '없음');
  assert.equal(value.status, undefined);
});

test('잘못된 예약 신청은 막는다', () => {
  const cases = [
    [{ name: '' }, '이름'],
    [{ phone: 'abc' }, '연락처'],
    [{ date: '2026-12-09' }, '지난 날짜'],
    [{ date: '2028-12-31' }, '먼 날짜'],
    [{ date: '2026-13-40' }, '날짜 형식'],
    [{ timeSlot: 'all' }, '시간대'],
    [{ guests: '0' }, '인원'],
    [{ price: '<script>' }, '금액'],
  ];
  for (const [patch, label] of cases) {
    assert.ok(validateBooking({ ...good, ...patch }, NOW).error, label);
  }
  assert.ok(validateBooking(null, NOW).error);
});

test('오늘 날짜(한국시간)는 예약할 수 있다', () => {
  assert.equal(validateBooking({ ...good, date: '2026-12-10' }, NOW).error, undefined);
});

test('모르는 브랜드는 기본값으로, 긴 글은 잘라 저장', () => {
  const { value } = validateBooking({ ...good, brand: 'evil', note: 'x'.repeat(900) }, NOW);
  assert.equal(value.brand, '스폰지 파티룸');
  assert.equal(value.note.length, 500);
});

test('수동 마감은 관리자 화면이 쓰던 모양으로 돌려준다', () => {
  const rec = rowToRecord({ kind: 'manual', date: '2026-12-24', time_slot: 'pm', status: 'confirmed', manual_name: '김OO', phone: '010', note: '메모', created_at: 'x', created_by_admin: 'a@b.c' });
  assert.equal(rec.name, MANUAL_NAME);
  assert.equal(rec.manualName, '김OO');
  assert.equal(rec.price, '0');
});

test('옛 저장소 예약을 행으로 바꿀 때 상태·종류를 지킨다', () => {
  const manual = recordToRow('manual_1', { name: MANUAL_NAME, date: '2026-12-24', timeSlot: 'am', status: 'pending' });
  assert.equal(manual.kind, 'manual');
  assert.equal(manual.status, 'confirmed');
  const customer = recordToRow('res_1', { name: '고객', date: '2026-12-24', timeSlot: 'x', status: 'weird', guests: '4', price: '100,000' });
  assert.equal(customer.kind, 'customer');
  assert.equal(customer.time_slot, '');
  assert.equal(customer.status, 'pending');
});

test('마감 시간대 목록: 종일 예약은 주간·야간 모두 마감', () => {
  assert.deepEqual(
    bookedSlots([{ date: '2026-12-24', time_slot: 'pm' }, { date: '2026-12-25', time_slot: '' }]),
    ['2026-12-24:pm', '2026-12-25:am', '2026-12-25:pm'],
  );
});

// ---------------------------------------------------------------- 토큰 검증

const crypto = webcrypto;
const PROJECT = 'spongpart-7dccd';
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'],
);
const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
const keys = [{ kid: 'k1', kty: pub.kty, n: pub.n, e: pub.e, alg: 'RS256' }];
const getKeys = async () => keys;
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

async function token(claims = {}, { kid = 'k1', signer = pair.privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', kid });
  const body = b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'u1', email: 'boss@example.com',
    email_verified: true, iat: now - 10, exp: now + 600, ...claims,
  });
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${Buffer.from(sig).toString('base64url')}`;
}

test('올바른 토큰은 통과', async () => {
  const claims = await verifyFirebaseToken(await token(), { projectId: PROJECT, getKeys });
  assert.equal(claims.email, 'boss@example.com');
});

test('위조·만료·다른 프로젝트 토큰은 거절', async () => {
  const other = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign'],
  );
  const bad = [
    await token({}, { signer: other.privateKey }),
    await token({ exp: Math.floor(Date.now() / 1000) - 1 }),
    await token({ aud: 'another-project' }),
    await token({ iss: 'https://evil.example' }),
    await token({}, { kid: 'unknown' }),
    'not.a.token',
  ];
  for (const t of bad) {
    await assert.rejects(verifyFirebaseToken(t, { projectId: PROJECT, getKeys }));
  }
  // 서명은 그대로 두고 내용만 바꾼 토큰
  const [h, , s] = (await token()).split('.');
  await assert.rejects(verifyFirebaseToken(`${h}.${b64({ aud: PROJECT, email: 'x' })}.${s}`, { projectId: PROJECT, getKeys }));
});

test('관리자 판정: 허용 이메일 + 이메일 인증 필요', async () => {
  const env = { FIREBASE_PROJECT_ID: PROJECT, ADMIN_EMAILS: 'Boss@Example.com, other@example.com' };
  const req = (t) => new Request('https://x/api/admin/me', { headers: t ? { Authorization: `Bearer ${t}` } : {} });

  assert.equal((await requireAdmin(req(await token()), env, { getKeys })).email, 'boss@example.com');
  assert.equal((await requireAdmin(req(null), env, { getKeys })).status, 401);
  assert.equal((await requireAdmin(req(await token({ email: 'stranger@example.com' })), env, { getKeys })).status, 403);
  const unverified = await requireAdmin(req(await token({ email_verified: false })), env, { getKeys });
  assert.equal(unverified.code, 'email_not_verified');
});
