/*
 * 네이버 검색광고 부정클릭 감시용 방문 기록 스크립트
 * - 광고로 들어온 접속(키워드·검색어), 머문 시간, 예약 신청 완료 여부만 보낸다
 * - 이름·전화번호 등 예약 입력값은 보내지 않는다
 * - Worker 주소(site-config.js 또는 data-endpoint)가 없으면 아무 일도 하지 않는다
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var endpoint = (script && script.getAttribute('data-endpoint')) ||
    (window.SPONGE_CONFIG && window.SPONGE_CONFIG.apiBase);
  var noop = { conversion: function () {} };
  window.spongeClickGuard = noop;
  if (!endpoint || endpoint.indexOf('REPLACE') !== -1) return;
  endpoint = endpoint.replace(/\/+$/, '') + '/collect';

  var params = new URLSearchParams(location.search);

  // 관리자 본인 기기 제외: ?cg_ignore=1 로 한 번 접속하면 이 기기는 기록하지 않음
  try {
    if (params.get('cg_ignore') === '1') localStorage.setItem('cg_ignore', '1');
    if (params.get('cg_ignore') === '0') localStorage.removeItem('cg_ignore');
    if (localStorage.getItem('cg_ignore') === '1') return;
  } catch (e) { /* 저장소를 못 쓰는 브라우저는 그냥 기록 */ }

  function randomId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  var sid;
  try {
    sid = sessionStorage.getItem('cg_sid');
    if (!sid) {
      sid = randomId();
      sessionStorage.setItem('cg_sid', sid);
    }
  } catch (e) {
    sid = randomId();
  }
  var vid = randomId();

  function send(payload) {
    payload.sid = sid;
    var body = JSON.stringify(payload);
    try {
      // text/plain 이면 사전 확인 요청 없이 바로 보내진다
      if (navigator.sendBeacon && navigator.sendBeacon(endpoint, new Blob([body], { type: 'text/plain' }))) return;
    } catch (e) { /* 아래 fetch로 재시도 */ }
    try {
      fetch(endpoint, { method: 'POST', body: body, keepalive: true, mode: 'cors', headers: { 'Content-Type': 'text/plain' } });
    } catch (e) { /* 기록 실패는 사이트 이용에 영향 주지 않음 */ }
  }

  // 네이버 검색광고 '자동 추적 URL 파라미터'
  var ad = {
    keyword: params.get('n_keyword'),
    query: params.get('n_query'),
    media: params.get('n_media'),
    rank: params.get('n_rank'),
    campaignType: params.get('n_campaign_type'),
  };
  // 파라미터를 꺼 두었더라도 네이버 광고 클릭 표시(NaPm)가 있으면 광고 접속으로 본다
  if (!ad.media && !ad.keyword && !ad.query && params.get('NaPm')) ad.media = 'NaPm';

  var nav = 'navigate';
  try {
    var entry = performance.getEntriesByType('navigation')[0];
    if (entry && entry.type) nav = entry.type;
  } catch (e) { /* 오래된 브라우저 */ }

  var ref = '';
  try {
    ref = document.referrer ? new URL(document.referrer).origin : '';
  } catch (e) { /* 무시 */ }

  send({ t: 'landing', vid: vid, ad: ad, nav: nav, page: location.pathname, ref: ref });

  // 화면을 실제로 보고 있던 시간만 체류 시간으로 센다
  var visibleMs = 0;
  var visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  function flush() {
    if (visibleSince !== null) {
      visibleMs += Date.now() - visibleSince;
      visibleSince = null;
    }
    send({ t: 'leave', vid: vid, dwell: visibleMs });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flush();
    else visibleSince = Date.now();
  });
  window.addEventListener('pagehide', flush);

  window.spongeClickGuard = {
    conversion: function () {
      send({ t: 'conversion' });
    },
  };
})();
