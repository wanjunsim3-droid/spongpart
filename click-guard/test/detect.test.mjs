import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyze, maxInWindow, normalizeSettings, kstRangeToUtc, kstDayKey, toCsv, DEFAULT_SETTINGS,
} from '../src/detect.js';

const MIN = 60 * 1000;
const BASE = Date.parse('2026-12-10T01:00:00Z'); // 한국시간 10:00

let seq = 0;
function click(ip, minutesAfter, extra = {}) {
  seq++;
  return {
    id: `v${seq}`, ip, ts: BASE + minutesAfter * MIN, session_id: `s${seq}`, is_ad: 1,
    keyword: '광명파티룸', ad_query: '철산 파티룸', nav_type: 'navigate', ua: 'UA-1', dwell_ms: 3000,
    converted: 0, net_org: 'KT', country: 'KR', ...extra,
  };
}

test('maxInWindow는 구간 안 최대 개수를 센다', () => {
  assert.equal(maxInWindow([], 10), 0);
  assert.equal(maxInWindow([0, 5, 9, 10, 30], 10), 3); // 0,5,9 (10은 경계 밖)
  assert.equal(maxInWindow([0, 1, 2, 3], 100), 4);
});

test('10분 안 3회 클릭은 주의로 잡힌다', () => {
  const visits = [click('1.1.1.1', 0), click('1.1.1.1', 4), click('1.1.1.1', 9)];
  const { suspects, summary } = analyze(visits, DEFAULT_SETTINGS);
  assert.equal(suspects.length, 1);
  assert.equal(suspects[0].level, 'watch');
  assert.deepEqual(suspects[0].reasons, ['10분 3회']);
  assert.equal(summary.adClicks, 3);
});

test('10분 안 2회는 잡히지 않는다', () => {
  const visits = [click('1.1.1.2', 0), click('1.1.1.2', 9), click('1.1.1.2', 25)];
  assert.equal(analyze(visits, DEFAULT_SETTINGS).suspects.length, 0);
});

test('1시간 5회와 10분 3회를 함께 넘으면 높음', () => {
  const visits = [0, 3, 6, 20, 40].map((m) => click('2.2.2.2', m));
  const [s] = analyze(visits, DEFAULT_SETTINGS).suspects;
  assert.equal(s.level, 'high');
  assert.deepEqual(s.reasons, ['10분 3회', '1시간 5회']);
});

test('하루 10회는 한국시간 날짜 기준으로 센다', () => {
  // 2시간 간격 10회 → 10분·1시간 기준은 안 넘고 하루 기준만 넘음
  const visits = Array.from({ length: 10 }, (_, i) => click('3.3.3.3', i * 61));
  const [s] = analyze(visits, DEFAULT_SETTINGS).suspects;
  assert.equal(s.maxDay, 10);
  assert.equal(s.level, 'high');
});

test('새로고침·뒤로가기는 클릭으로 세지 않는다', () => {
  const visits = [click('4.4.4.4', 0), click('4.4.4.4', 1, { nav_type: 'reload' }), click('4.4.4.4', 2, { nav_type: 'back_forward' })];
  const { suspects, summary } = analyze(visits, DEFAULT_SETTINGS);
  assert.equal(suspects.length, 0);
  assert.equal(summary.ignoredReloads, 2);
  // 설정을 끄면 센다
  assert.equal(analyze(visits, { ...DEFAULT_SETTINGS, ignoreReloads: false }).suspects.length, 1);
});

test('예약 전환이 있는 IP는 제외(실제 손님 보호)', () => {
  const visits = [click('5.5.5.5', 0), click('5.5.5.5', 2), click('5.5.5.5', 4, { converted: 1 })];
  const [s] = analyze(visits, DEFAULT_SETTINGS).suspects;
  assert.equal(s.level, 'excluded');
  assert.ok(s.warnings.some((w) => w.includes('예약')));
  const [s2] = analyze(visits, { ...DEFAULT_SETTINGS, excludeConverted: false }).suspects;
  assert.equal(s2.level, 'watch');
});

test('광고가 아닌 방문에서 예약해도 같은 IP면 전환으로 본다', () => {
  const visits = [click('5.5.5.6', 0), click('5.5.5.6', 2), click('5.5.5.6', 4), click('5.5.5.6', 30, { is_ad: 0, converted: 1 })];
  assert.equal(analyze(visits, DEFAULT_SETTINGS).suspects[0].level, 'excluded');
});

test('여러 기기가 쓰는 공유 IP는 높음을 주의로 낮추고 경고한다', () => {
  const visits = [0, 3, 6, 20, 40].map((m, i) => click('6.6.6.6', m, { ua: `UA-${i}` }));
  const [s] = analyze(visits, DEFAULT_SETTINGS).suspects;
  assert.equal(s.level, 'watch');
  assert.ok(s.warnings[0].includes('공유 IP'));
});

test('예외(whitelist) IP는 목록에 나오지 않는다', () => {
  const visits = [click('7.7.7.7', 0), click('7.7.7.7', 1), click('7.7.7.7', 2)];
  const { suspects } = analyze(visits, DEFAULT_SETTINGS, { '7.7.7.7': { status: 'whitelist' } });
  assert.equal(suspects.length, 0);
});

test('처리 상태와 짧은 체류가 결과에 담긴다', () => {
  const visits = [click('8.8.8.8', 0, { dwell_ms: 1000 }), click('8.8.8.8', 1, { dwell_ms: 2000 }), click('8.8.8.8', 2, { dwell_ms: 60000 })];
  const [s] = analyze(visits, DEFAULT_SETTINGS, { '8.8.8.8': { status: 'blocked', memo: '12/10 등록' } }).suspects;
  assert.equal(s.status, 'blocked');
  assert.equal(s.memo, '12/10 등록');
  assert.equal(s.shortDwell, 2);
  assert.equal(s.avgDwellSec, 21);
});

test('설정값은 허용 범위로 잘린다', () => {
  const s = normalizeSettings({ limit10m: 0, limit1h: '7', limitDay: 99999, retentionDays: 1, ignoreReloads: 'no' });
  assert.equal(s.limit10m, 1);
  assert.equal(s.limit1h, 7);
  assert.equal(s.limitDay, 2000);
  assert.equal(s.retentionDays, 7);
  assert.equal(s.ignoreReloads, true);
});

test('한국시간 날짜 범위 변환', () => {
  const r = kstRangeToUtc('2026-12-10', '2026-12-10');
  assert.equal(new Date(r.start).toISOString(), '2026-12-09T15:00:00.000Z');
  assert.equal(new Date(r.end).toISOString(), '2026-12-10T15:00:00.000Z');
  assert.equal(kstRangeToUtc('2026-12-10', '2026-12-01'), null);
  assert.equal(kstRangeToUtc('bad', '2026-12-01'), null);
  assert.equal(kstDayKey(Date.parse('2026-12-09T15:30:00Z')), '2026-12-10');
});

test('CSV는 BOM을 붙이고 엑셀 수식 주입을 막는다', () => {
  const csv = toCsv(['a', 'b'], [['=HYPERLINK("x")', '쉼표,있음']]);
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('"쉼표,있음"'));
});
