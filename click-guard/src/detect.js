// 부정클릭 탐지 로직 (DB·네트워크와 무관한 순수 함수만 둔다 → 단위 테스트 대상)

export const DEFAULT_SETTINGS = Object.freeze({
  limit10m: 3,          // 10분 안에 광고 클릭 N회 이상
  limit1h: 5,           // 1시간 안에 N회 이상
  limitDay: 10,         // 하루(한국시간 0시~24시) N회 이상
  ignoreReloads: true,  // 새로고침·뒤로가기는 클릭으로 세지 않음
  excludeConverted: true, // 예약 전환이 있는 IP는 의심 목록에서 제외(실제 손님)
  shortDwellSec: 5,     // 이 시간보다 짧게 머문 방문은 '짧은 체류'로 표시
  sharedIpUaCount: 3,   // 한 IP에서 기기(브라우저)가 N종 이상이면 공유 IP 경고
  retentionDays: 90,    // 기록 보관 기간(일). 지나면 자동 삭제
});

const LIMITS = {
  limit10m: [1, 100], limit1h: [1, 500], limitDay: [1, 2000],
  shortDwellSec: [0, 600], sharedIpUaCount: [2, 50], retentionDays: [7, 365],
};

export function normalizeSettings(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const n = Number(raw[key]);
    if (Number.isFinite(n)) out[key] = Math.min(max, Math.max(min, Math.round(n)));
  }
  for (const key of ['ignoreReloads', 'excludeConverted']) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  return out;
}

const KST_OFFSET = 9 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;

export function kstDayKey(ts) {
  return new Date(ts + KST_OFFSET).toISOString().slice(0, 10);
}

export function kstDateTime(ts) {
  return new Date(ts + KST_OFFSET).toISOString().replace('T', ' ').slice(0, 19);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// 'YYYY-MM-DD' ~ 'YYYY-MM-DD'(한국시간, 양끝 포함) → UTC 밀리초 [start, end)
export function kstRangeToUtc(from, to) {
  if (!DATE_RE.test(from || '') || !DATE_RE.test(to || '')) return null;
  const start = Date.parse(`${from}T00:00:00Z`) - KST_OFFSET;
  const end = Date.parse(`${to}T00:00:00Z`) - KST_OFFSET + DAY;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  if (end - start > 366 * DAY) return null;
  return { start, end };
}

// 정렬된 시각 배열에서, 길이 windowMs 구간 안에 들어가는 최대 개수
export function maxInWindow(sortedTs, windowMs) {
  let best = 0;
  let left = 0;
  for (let right = 0; right < sortedTs.length; right++) {
    while (sortedTs[right] - sortedTs[left] >= windowMs) left++;
    best = Math.max(best, right - left + 1);
  }
  return best;
}

export function isCountedClick(visit, settings) {
  if (!visit.is_ad) return false;
  if (settings.ignoreReloads && (visit.nav_type === 'reload' || visit.nav_type === 'back_forward')) return false;
  return true;
}

// visits: D1 visits 행 배열, statuses: { ip: {status, memo} }
export function analyze(visits, rawSettings, statuses = {}) {
  const settings = normalizeSettings(rawSettings);
  const byIp = new Map();
  let adClicks = 0;
  let ignoredReloads = 0;
  const convertedSessions = new Set();

  for (const v of visits) {
    if (v.converted) convertedSessions.add(v.session_id);
    if (!byIp.has(v.ip)) byIp.set(v.ip, []);
    byIp.get(v.ip).push(v);
    if (v.is_ad) {
      if (isCountedClick(v, settings)) adClicks++;
      else ignoredReloads++;
    }
  }

  const suspects = [];
  for (const [ip, list] of byIp) {
    const status = statuses[ip]?.status || '';
    if (status === 'whitelist') continue;

    const clicks = list.filter((v) => isCountedClick(v, settings)).sort((a, b) => a.ts - b.ts);
    if (clicks.length === 0) continue;
    const times = clicks.map((v) => v.ts);

    const max10m = maxInWindow(times, 10 * 60 * 1000);
    const max1h = maxInWindow(times, 60 * 60 * 1000);
    const perDay = {};
    for (const t of times) {
      const k = kstDayKey(t);
      perDay[k] = (perDay[k] || 0) + 1;
    }
    const maxDay = Math.max(...Object.values(perDay));

    const reasons = [];
    if (max10m >= settings.limit10m) reasons.push(`10분 ${max10m}회`);
    if (max1h >= settings.limit1h) reasons.push(`1시간 ${max1h}회`);
    if (maxDay >= settings.limitDay) reasons.push(`하루 ${maxDay}회`);
    if (reasons.length === 0) continue;

    const converted = list.some((v) => v.converted);
    const dwellList = clicks.map((v) => v.dwell_ms).filter((d) => d !== null && d !== undefined);
    const avgDwellSec = dwellList.length ? Math.round(dwellList.reduce((a, b) => a + b, 0) / dwellList.length / 1000) : null;
    const shortDwell = dwellList.filter((d) => d < settings.shortDwellSec * 1000).length;
    const uaCount = new Set(clicks.map((v) => v.ua || '')).size;
    const sessions = new Set(clicks.map((v) => v.session_id)).size;
    const keywords = [...new Set(clicks.map((v) => v.keyword || v.ad_query).filter(Boolean))];

    const warnings = [];
    if (uaCount >= settings.sharedIpUaCount) {
      warnings.push(`기기 ${uaCount}종이 같은 IP 사용 — 회사·와이파이·통신사 공유 IP일 수 있음`);
    }
    if (converted) warnings.push('예약 전환 있음 — 실제 손님일 수 있음');

    let level;
    if (converted && settings.excludeConverted) level = 'excluded';
    else if (reasons.length >= 2 || maxDay >= settings.limitDay) level = 'high';
    else level = 'watch';
    // 공유 IP로 보이면 '높음'을 '주의'로 낮춘다(오탐 방지)
    if (level === 'high' && uaCount >= settings.sharedIpUaCount) level = 'watch';

    suspects.push({
      ip,
      level,
      reasons,
      warnings,
      clicks: clicks.length,
      max10m,
      max1h,
      maxDay,
      sessions,
      uaCount,
      keywords,
      avgDwellSec,
      shortDwell,
      converted,
      netOrg: clicks[clicks.length - 1].net_org || '',
      country: clicks[clicks.length - 1].country || '',
      firstTs: times[0],
      lastTs: times[times.length - 1],
      status,
      memo: statuses[ip]?.memo || '',
    });
  }

  const rank = { high: 0, watch: 1, excluded: 2 };
  suspects.sort((a, b) => rank[a.level] - rank[b.level] || b.clicks - a.clicks || b.lastTs - a.lastTs);

  return {
    settings,
    summary: {
      adClicks,
      ignoredReloads,
      uniqueAdIps: new Set(visits.filter((v) => isCountedClick(v, settings)).map((v) => v.ip)).size,
      conversions: convertedSessions.size,
      high: suspects.filter((s) => s.level === 'high').length,
      watch: suspects.filter((s) => s.level === 'watch').length,
    },
    suspects,
  };
}

// 엑셀에서 수식으로 실행되지 않도록(=,+,-,@ 로 시작) 앞에 ' 를 붙인다
function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n'; // BOM: 엑셀 한글 깨짐 방지
}

const LEVEL_LABEL = { high: '높음', watch: '주의', excluded: '제외(전환)' };
const STATUS_LABEL = { '': '미처리', blocked: '네이버 차단 등록', reported: '무효클릭 신고', false_positive: '오탐', whitelist: '예외' };

export function suspectsCsv(suspects) {
  return toCsv(
    ['등급', 'IP', '판정 사유', '경고', '광고 클릭 수', '10분 최대', '1시간 최대', '하루 최대', '세션 수', '기기 종류', '키워드', '평균 체류(초)', '짧은 체류 횟수', '예약 전환', '네트워크', '국가', '첫 클릭', '마지막 클릭', '처리 상태', '메모'],
    suspects.map((s) => [
      LEVEL_LABEL[s.level], s.ip, s.reasons.join(' / '), s.warnings.join(' / '), s.clicks, s.max10m, s.max1h, s.maxDay,
      s.sessions, s.uaCount, s.keywords.join(' | '), s.avgDwellSec ?? '', s.shortDwell, s.converted ? '있음' : '없음',
      s.netOrg, s.country, kstDateTime(s.firstTs), kstDateTime(s.lastTs), STATUS_LABEL[s.status] ?? s.status, s.memo,
    ]),
  );
}

export function clicksCsv(visits) {
  return toCsv(
    ['접속 시각(한국)', 'IP', '광고 키워드', '검색어', '매체', '노출 순위', '방문 방식', '체류(초)', '예약 전환', '페이지', '유입 사이트', '네트워크', '국가', '브라우저'],
    visits.map((v) => [
      kstDateTime(v.ts), v.ip, v.keyword, v.ad_query, v.media, v.ad_rank, NAV_LABEL[v.nav_type] || v.nav_type,
      v.dwell_ms === null || v.dwell_ms === undefined ? '' : Math.round(v.dwell_ms / 1000),
      v.converted ? '있음' : '', v.page, v.ref_host, v.net_org, v.country, v.ua,
    ]),
  );
}

const NAV_LABEL = { navigate: '새 접속', reload: '새로고침', back_forward: '뒤로/앞으로', prerender: '미리 불러오기' };
