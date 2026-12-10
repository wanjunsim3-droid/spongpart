// Firebase 로그인 토큰(ID 토큰) 검증 — 관리자 확인용
// 구글이 공개한 서명 키로 토큰이 진짜인지, 우리 프로젝트용인지, 만료되지 않았는지 확인한다.

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let keyCache = { keys: null, expiresAt: 0 };

async function fetchGoogleKeys() {
  if (keyCache.keys && keyCache.expiresAt > Date.now()) return keyCache.keys;
  const res = await fetch(JWKS_URL);
  if (!res.ok) throw new Error('구글 서명 키를 가져오지 못했습니다.');
  const body = await res.json();
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
  keyCache = { keys: body.keys || [], expiresAt: Date.now() + (maxAge ? Number(maxAge[1]) * 1000 : 3600 * 1000) };
  return keyCache.keys;
}

function base64UrlToBytes(text) {
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function decodePart(text) {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(text)));
}

export async function verifyFirebaseToken(token, { projectId, now = Date.now(), getKeys = fetchGoogleKeys }) {
  if (typeof token !== 'string' || !projectId) throw new Error('토큰이 없습니다.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('토큰 형식이 아닙니다.');
  let header;
  try {
    header = decodePart(parts[0]);
  } catch {
    throw new Error('토큰 형식이 아닙니다.');
  }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('지원하지 않는 토큰입니다.');

  const jwk = (await getKeys()).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('서명 키를 찾을 수 없습니다.');
  const key = await crypto.subtle.importKey(
    'jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'],
  );
  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5', key, base64UrlToBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
  } catch { /* 깨진 서명 */ }
  if (!valid) throw new Error('서명이 맞지 않습니다.');

  const claims = decodePart(parts[1]);
  const nowSec = Math.floor(now / 1000);
  if (claims.aud !== projectId) throw new Error('다른 프로젝트의 토큰입니다.');
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('발급자가 맞지 않습니다.');
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) throw new Error('로그인이 만료되었습니다.');
  if (typeof claims.iat !== 'number' || claims.iat > nowSec + 60) throw new Error('토큰 발급 시각이 맞지 않습니다.');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('사용자 정보가 없습니다.');
  return claims;
}

// 관리자 판정: 허용 목록의 이메일이고, 그 이메일 주인이 인증을 마친 계정일 것
export async function requireAdmin(request, env, options = {}) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return { error: '관리자 로그인이 필요합니다.', status: 401 };
  let claims;
  try {
    claims = await verifyFirebaseToken(token, { projectId: env.FIREBASE_PROJECT_ID, ...options });
  } catch (err) {
    return { error: err.message, status: 401 };
  }
  const email = String(claims.email || '').toLowerCase();
  const allowed = (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!allowed.includes(email)) return { error: '관리자 권한이 없는 계정입니다.', status: 403 };
  if (claims.email_verified !== true) {
    return { error: '이메일 인증이 필요합니다. 관리자 화면의 "인증 메일 보내기"를 눌러 주세요.', status: 403, code: 'email_not_verified' };
  }
  return { email };
}
