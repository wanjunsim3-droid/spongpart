// 관리자 인증: 비밀번호(Worker 비밀값) → 서명된 세션 쿠키(HttpOnly)

const enc = new TextEncoder();
export const SESSION_COOKIE = 'cg_session';
const SESSION_SECONDS = 12 * 3600;

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

// 길이·내용이 달라도 걸리는 시간이 같도록 해시끼리 비교
export async function passwordMatches(input, expected) {
  if (typeof input !== 'string' || !expected) return false;
  const [a, b] = await Promise.all([sha256(input), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function createSessionCookie(secret, now = Date.now(), secure = true) {
  const exp = Math.floor(now / 1000) + SESSION_SECONDS;
  const token = `${exp}.${await hmac(secret, `admin:${exp}`)}`;
  return `${SESSION_COOKIE}=${token}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure = true) {
  return `${SESSION_COOKIE}=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

export async function isValidSession(request, secret, now = Date.now()) {
  if (!secret) return false;
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!match) return false;
  const [expText, sig] = match[1].split('.');
  const exp = Number(expText);
  if (!Number.isInteger(exp) || exp * 1000 < now || !sig) return false;
  const expected = await hmac(secret, `admin:${exp}`);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
