import { clickMonitorUrl } from './click-monitor-config.js';

const storageKey = 'spongpart-ad-visit-v1';
const lifetime = 86_400_000;
let visit;
let visibleSince = 0;
let pending;
let checkpoint;

function save() {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(visit));
  } catch {
    // 추적 저장소를 사용할 수 없어도 사이트는 정상 동작합니다.
  }
}

async function send(path, body) {
  const response = await fetch(new URL('/collect/' + path, clickMonitorUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    keepalive: true,
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('Tracking unavailable');
  return response.json();
}

function ensureVisit() {
  if (visit.token) return Promise.resolve(visit.token);
  if (!pending) {
    pending = send('visit', { id: visit.id, keyword: visit.keyword, landing: visit.landing })
      .then(({ token }) => {
        visit.token = token;
        save();
        return token;
      })
      .finally(() => { pending = undefined; });
  }
  return pending;
}

function flush() {
  if (!visit || Date.now() - visit.started >= lifetime) return;
  const elapsed = visibleSince ? performance.now() - visibleSince : 0;
  const seconds = Math.min(86400, Math.floor((visit.activeMs + elapsed) / 1000));
  const converted = visit.converted === true;
  void ensureVisit().then(token => {
    if (!seconds && !converted) return;
    return send('update', { token, seconds, converted });
  }).catch(() => {});
}

function visibilityChanged() {
  if (document.visibilityState === 'visible') {
    if (!visibleSince) {
      visibleSince = performance.now();
      // Keep one useful measurement if a mobile browser kills the tab without a final event.
      checkpoint = window.setTimeout(flush, 30000);
    }
    return;
  }
  window.clearTimeout(checkpoint);
  if (visibleSince) {
    visit.activeMs += performance.now() - visibleSince;
    visibleSince = 0;
    save();
    flush();
  }
}

function start() {
  const params = new URLSearchParams(location.search);
  const keyword = params.get('n_keyword')?.normalize('NFC').trim();
  const naverLanding = keyword && Array.from(keyword).length <= 100 && !/[\p{Cc}\p{Cf}]/u.test(keyword) &&
    (params.get('n_ad') || params.get('n_campaign_type') || params.get('n_media') || params.get('utm_source') === 'naver');
  const landing = location.pathname.endsWith('/ddanddara.html') ? 'ddanddara' : 'sponge';
  const navigation = performance.getEntriesByType('navigation')[0]?.type;
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    if (stored && Date.now() - stored.started < lifetime) visit = stored;
  } catch {
    // 새 광고 유입에 대해서는 메모리에만 기록할 수 있습니다.
  }

  const sameLanding = visit?.keyword === keyword && visit?.landing === landing;
  if (naverLanding && (!sameLanding || !['reload', 'back_forward'].includes(navigation))) {
    visit = { id: crypto.randomUUID(), keyword, landing, started: Date.now(), activeMs: 0, converted: false };
    save();
  }
  if (!visit) return;
  visibilityChanged();
  flush();
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('pagehide', () => {
    window.clearTimeout(checkpoint);
    if (!visibleSince) return;
    visit.activeMs += performance.now() - visibleSince;
    visibleSince = 0;
    save();
    flush();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) visibilityChanged();
  });
}

export function recordAdReservation() {
  if (!visit || Date.now() - visit.started >= lifetime) return;
  visit.converted = true;
  save();
  flush();
}

if (clickMonitorUrl && navigator.globalPrivacyControl !== true && navigator.doNotTrack !== '1') {
  try {
    if (new URL(clickMonitorUrl).protocol === 'https:') start();
  } catch {
    // 추적 설정 오류가 예약 화면 및 기능에 영향을 주지 않습니다.
  }
}
