// 로컬 테스트용 Firebase 비슷한 토큰 만들기 (실제 Firebase와 무관한 테스트 키)
//   node test/dev-token.mjs setup   → test/.dev-key.json 생성 + .dev.vars 에 DEV_JWKS 추가
//   import { makeToken } from './dev-token.mjs'
import { webcrypto as crypto } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const KEY_FILE = join(here, '.dev-key.json');
const DEV_VARS = join(here, '..', '.dev.vars');
const KID = 'dev-test-key';

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

export async function setup() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'],
  );
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const priv = await crypto.subtle.exportKey('jwk', pair.privateKey);
  writeFileSync(KEY_FILE, JSON.stringify({ priv }));
  const jwks = JSON.stringify([{ kid: KID, kty: pub.kty, n: pub.n, e: pub.e, alg: 'RS256' }]);
  let vars = existsSync(DEV_VARS) ? readFileSync(DEV_VARS, 'utf8') : '';
  vars = vars.split(/\r?\n/).filter((l) => !l.startsWith('DEV_JWKS=')).join('\n').trimEnd();
  writeFileSync(DEV_VARS, `${vars}\nDEV_JWKS='${jwks}'\n`); // JSON은 작은따옴표로 감싸야 그대로 읽힌다
  console.log('테스트 키를 만들고 .dev.vars 에 DEV_JWKS 를 넣었습니다. wrangler dev 를 다시 시작하세요.');
}

export async function makeToken({ email, emailVerified = true, projectId = 'spongpart-7dccd', expiresIn = 3600, kid = KID }) {
  const { priv } = JSON.parse(readFileSync(KEY_FILE, 'utf8'));
  const key = await crypto.subtle.importKey('jwk', priv, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    iss: `https://securetoken.google.com/${projectId}`, aud: projectId, sub: `uid-${email}`, email,
    email_verified: emailVerified, iat: now - 5, exp: now + expiresIn, auth_time: now - 5,
  }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

if (process.argv[2] === 'setup') await setup();
