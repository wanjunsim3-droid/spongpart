// 관리자 대시보드. 화면에 넣는 값은 모두 textContent로 넣는다(키워드 등은 외부에서 조작 가능한 값이라 HTML로 넣지 않음)
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const KST = 9 * 3600 * 1000;
  const LEVEL = { high: '높음', watch: '주의', excluded: '제외(예약)' };
  const NAV = { navigate: '새 접속', reload: '새로고침', back_forward: '뒤로가기', prerender: '미리 불러오기' };
  const STATUS_OPTIONS = [
    ['', '미처리'],
    ['blocked', '네이버 차단 등록'],
    ['reported', '무효클릭 신고'],
    ['false_positive', '오탐(정상)'],
    ['whitelist', '예외 IP로'],
  ];

  let report = null;

  // ------------------------------------------------------------ 도우미
  function todayKst() {
    return new Date(Date.now() + KST).toISOString().slice(0, 10);
  }
  function daysAgoKst(n) {
    return new Date(Date.now() + KST - n * 86400000).toISOString().slice(0, 10);
  }
  function fmtTime(ts) {
    return new Date(ts + KST).toISOString().slice(5, 16).replace('T', ' ');
  }
  function fmtDwell(ms) {
    if (ms === null || ms === undefined) return '-';
    const s = Math.round(ms / 1000);
    return s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`;
  }
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v);
      }
    }
    for (const c of children) if (c !== null && c !== undefined) node.append(c);
    return node;
  }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  async function api(path, options = {}) {
    const res = await fetch(`/admin/api${path}`, {
      ...options,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Click-Guard': '1', ...(options.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/login') {
      showLogin();
      throw new Error(data.error || '로그인이 필요합니다.');
    }
    if (!res.ok) throw new Error(data.error || `오류 (${res.status})`);
    return data;
  }

  async function copyText(text, count) {
    if (!text) {
      toast('복사할 IP가 없습니다.');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = el('textarea');
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    toast(`IP ${count}개를 복사했습니다. 네이버 광고 IP 노출제한에 붙여 넣으세요.`);
  }

  // ------------------------------------------------------------ 화면 전환
  function showLogin() {
    $('app-view').hidden = true;
    $('login-view').hidden = false;
    $('login-password').focus();
  }
  function showApp() {
    $('login-view').hidden = true;
    $('app-view').hidden = false;
  }

  // ------------------------------------------------------------ 조회
  function rangeQuery() {
    return `from=${encodeURIComponent($('from').value)}&to=${encodeURIComponent($('to').value)}`;
  }

  async function load() {
    try {
      report = await api(`/report?${rangeQuery()}`);
      render();
    } catch (err) {
      toast(err.message);
    }
  }

  function render() {
    const { summary, settings, suspects, recentClicks, whitelist } = report;
    $('t-clicks').textContent = summary.adClicks;
    $('t-ips').textContent = `서로 다른 IP ${summary.uniqueAdIps}개`;
    $('t-high').textContent = summary.high;
    $('t-watch').textContent = summary.watch;
    $('t-conv').textContent = summary.conversions;
    $('t-reload').textContent = summary.ignoredReloads ? `새로고침 ${summary.ignoredReloads}건은 클릭에서 제외` : '';
    $('rule-text').textContent =
      `기준: 10분 ${settings.limit10m}회 · 1시간 ${settings.limit1h}회 · 하루 ${settings.limitDay}회 이상 광고 클릭`;

    const q = rangeQuery();
    $('csv-suspects').href = `/admin/api/export.csv?kind=suspects&${q}`;
    $('csv-clicks').href = `/admin/api/export.csv?kind=clicks&${q}`;

    renderSuspects(suspects);
    renderRecent(recentClicks);
    renderWhitelist(whitelist);
    fillSettings(settings);
  }

  function isDone(s) {
    return s.status === 'blocked' || s.status === 'reported' || s.status === 'false_positive';
  }

  function renderSuspects(suspects) {
    const body = $('suspect-body');
    body.replaceChildren();
    $('check-all').checked = false;
    const hideDone = $('hide-done').checked;
    const rows = suspects.filter((s) => !(hideDone && isDone(s)));
    $('suspect-empty').hidden = rows.length > 0;

    for (const s of rows) {
      const select = el('select', { 'aria-label': `${s.ip} 처리 상태` });
      for (const [value, label] of STATUS_OPTIONS) {
        const opt = el('option', { value, text: label });
        if (value === s.status) opt.selected = true;
        select.append(opt);
      }
      select.addEventListener('change', () => setStatus(s.ip, select.value));

      const reasonCell = el('td');
      for (const r of s.reasons) reasonCell.append(el('span', { class: 'reason', text: r }));
      if (s.shortDwell) reasonCell.append(el('span', { class: 'sub', text: `짧은 체류 ${s.shortDwell}회` }));
      for (const w of s.warnings) reasonCell.append(el('span', { class: 'warning', text: w }));

      body.append(
        el('tr', { class: isDone(s) ? 'done' : '' },
          el('td', null, el('input', { type: 'checkbox', class: 'row-check', 'data-ip': s.ip, 'aria-label': `${s.ip} 선택` })),
          el('td', null, el('span', { class: `badge ${s.level}`, text: LEVEL[s.level] })),
          el('td', null,
            el('div', { class: 'ip-cell' },
              el('button', { type: 'button', class: 'ip-link', text: s.ip, title: '이 IP의 접속 기록 보기', onclick: () => showDetail(s.ip) }),
              el('button', { type: 'button', class: 'btn small', text: '복사', onclick: () => copyText(s.ip, 1) }),
            ),
          ),
          reasonCell,
          el('td', { class: 'num' }, `${s.clicks}회`, el('span', { class: 'sub', text: `세션 ${s.sessions} · 기기 ${s.uaCount}` })),
          el('td', { class: 'num', text: s.avgDwellSec === null ? '-' : `${s.avgDwellSec}초` }),
          el('td', { class: 'keywords', text: s.keywords.join(', ') || '-' }),
          el('td', null, s.netOrg || '-', el('span', { class: 'sub', text: s.country })),
          el('td', { text: fmtTime(s.lastTs) }),
          el('td', null, select),
        ),
      );
    }
  }

  function renderRecent(clicks) {
    const body = $('recent-body');
    body.replaceChildren();
    $('recent-empty').hidden = clicks.length > 0;
    for (const v of clicks) {
      body.append(
        el('tr', null,
          el('td', { text: fmtTime(v.ts) }),
          el('td', null, el('button', { type: 'button', class: 'ip-link', text: v.ip, onclick: () => showDetail(v.ip) })),
          el('td', null, v.keyword || '-', v.ad_query ? el('span', { class: 'sub', text: `검색어: ${v.ad_query}` }) : null),
          el('td', { text: NAV[v.nav_type] || v.nav_type || '-' }),
          el('td', { class: 'num', text: fmtDwell(v.dwell_ms) }),
          el('td', { text: v.converted ? '예약' : '' }),
        ),
      );
    }
  }

  function renderWhitelist(list) {
    const ul = $('whitelist');
    ul.replaceChildren();
    if (!list.length) {
      ul.append(el('li', { class: 'hint', text: '등록된 예외 IP가 없습니다.' }));
      return;
    }
    for (const w of list) {
      ul.append(
        el('li', null,
          el('span', null, el('span', { class: 'mono', text: w.ip }), w.memo ? el('span', { class: 'sub', text: w.memo }) : null),
          el('button', { type: 'button', class: 'btn small ghost', text: '삭제', onclick: () => setStatus(w.ip, '') }),
        ),
      );
    }
  }

  function fillSettings(settings) {
    const form = $('settings-form');
    for (const [key, value] of Object.entries(settings)) {
      const input = form.elements[key];
      if (!input) continue;
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
    }
  }

  async function showDetail(ip) {
    try {
      const { visits } = await api(`/visits?${rangeQuery()}&ip=${encodeURIComponent(ip)}`);
      $('detail-ip').textContent = ip;
      const body = $('detail-body');
      body.replaceChildren();
      for (const v of visits) {
        body.append(
          el('tr', null,
            el('td', { text: fmtTime(v.ts) }),
            el('td', { text: v.is_ad ? '광고' : '일반' }),
            el('td', null, v.keyword || '-', v.ad_query ? el('span', { class: 'sub', text: `검색어: ${v.ad_query}` }) : null),
            el('td', { text: NAV[v.nav_type] || v.nav_type || '-' }),
            el('td', { class: 'num', text: fmtDwell(v.dwell_ms) }),
            el('td', { text: v.converted ? '예약' : '' }),
            el('td', { class: 'sub', text: v.ua || '' }),
          ),
        );
      }
      $('detail-card').hidden = false;
      $('detail-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      toast(err.message);
    }
  }

  async function setStatus(ip, status, memo) {
    try {
      await api('/ip-status', { method: 'PUT', body: JSON.stringify({ ip, status, memo }) });
      toast(status ? '처리 상태를 저장했습니다.' : '처리 상태를 지웠습니다.');
      await load();
    } catch (err) {
      toast(err.message);
    }
  }

  // ------------------------------------------------------------ 이벤트
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').textContent = '';
    try {
      await api('/login', { method: 'POST', body: JSON.stringify({ password: $('login-password').value }) });
      $('login-password').value = '';
      showApp();
      await load();
    } catch (err) {
      $('login-error').textContent = err.message;
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await api('/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const days = Number(chip.dataset.days);
      $('from').value = days === 1 ? todayKst() : daysAgoKst(days - 1);
      $('to').value = todayKst();
      document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
      load();
    });
  });
  $('btn-refresh').addEventListener('click', () => {
    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    load();
  });
  $('hide-done').addEventListener('change', () => report && renderSuspects(report.suspects));
  $('check-all').addEventListener('change', (e) => {
    document.querySelectorAll('.row-check').forEach((c) => { c.checked = e.target.checked; });
  });
  $('btn-detail-close').addEventListener('click', () => { $('detail-card').hidden = true; });

  $('btn-copy-selected').addEventListener('click', () => {
    const ips = [...document.querySelectorAll('.row-check:checked')].map((c) => c.dataset.ip);
    copyText(ips.join('\n'), ips.length);
  });
  $('btn-copy-all').addEventListener('click', () => {
    if (!report) return;
    const ips = report.suspects.filter((s) => s.level !== 'excluded' && !s.status).map((s) => s.ip);
    copyText(ips.join('\n'), ips.length);
  });

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const payload = {};
    for (const input of form.querySelectorAll('input[name]')) {
      payload[input.name] = input.type === 'checkbox' ? input.checked : Number(input.value);
    }
    try {
      await api('/settings', { method: 'PUT', body: JSON.stringify(payload) });
      $('settings-msg').textContent = '저장했습니다. 지난 기록도 새 기준으로 다시 판정합니다.';
      await load();
    } catch (err) {
      $('settings-msg').textContent = err.message;
    }
  });

  $('whitelist-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    await setStatus(form.elements.ip.value.trim(), 'whitelist', form.elements.memo.value.trim());
    form.reset();
  });

  // ------------------------------------------------------------ 시작
  $('from').value = todayKst();
  $('to').value = todayKst();
  document.querySelector('.chip[data-days="1"]').classList.add('active');

  api('/me')
    .then(() => { showApp(); return load(); })
    .catch(() => showLogin());
})();
