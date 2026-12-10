const $ = id => document.getElementById(id);
const labels = {
  watch: '검토 대기',
  shared: '공유망·정상 추정',
  reported: '신고 완료',
  excluded: '광고 노출 제한 등록'
};
const dateFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'medium'
});
let token;
let selected;
let detailRequest = 0;
let candidateRequest = 0;

function reset() {
  token = undefined;
  selected = undefined;
  detailRequest++;
  candidateRequest++;
  $('details').hidden = true;
  $('dashboard').hidden = true;
  $('logout').hidden = true;
  $('login').hidden = false;
  $('candidates').replaceChildren();
  $('visits').replaceChildren();
  $('revealed').textContent = '';
  $('login').reset();
}

async function api(path, body) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store'
  });
  if (!response.ok) {
    if (response.status === 401 && token) reset();
    const { error } = await response.json().catch(() => ({}));
    throw new Error(error || '요청에 실패했습니다');
  }
  return response;
}

async function json(path, body) {
  return (await api(path, body)).json();
}

function task(button, action) {
  return async event => {
    event.preventDefault();
    button.disabled = true;
    $('message').textContent = '';
    try {
      await action();
    } catch (error) {
      $('message').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

function row(values) {
  const tr = document.createElement('tr');
  for (const value of values) {
    const td = document.createElement('td');
    if (value instanceof Node) td.append(value);
    else td.textContent = value;
    tr.append(td);
  }
  return tr;
}

function time(value) {
  return value ? dateFormat.format(new Date(value)) : '—';
}

function keyQuery(key) {
  return '?key=' + encodeURIComponent(key);
}

async function showDetails(item) {
  const request = ++detailRequest;
  selected = undefined;
  $('details').hidden = true;
  $('revealed').textContent = '';
  $('include-ip').checked = false;
  const visits = await json('visits' + keyQuery(item.ip_key));
  if (request !== detailRequest) return;
  selected = item;
  $('detail-heading').textContent = '유입 상세 · ' + item.ip_key.slice(0, 10);
  $('review').value = item.review;
  $('visits').replaceChildren(...visits.map(visit => row([
    visit.keyword, visit.landing === 'sponge' ? '스펀지파티룸' : '딴따라',
    time(visit.arrived_at), visit.active_seconds ? visit.active_seconds + '초' : '미관측', time(visit.converted_at)
  ])));
  $('details').hidden = false;
  $('detail-heading').focus();
}

async function loadCandidates() {
  const request = ++candidateRequest;
  const items = await json('candidates');
  if (request !== candidateRequest) return;
  $('empty').hidden = items.length > 0;
  $('candidates').replaceChildren(...items.map(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '상세';
    button.setAttribute('aria-label', item.ip_key.slice(0, 10) + ' 유입 상세');
    button.addEventListener('click', task(button, () => showDetails(item)));
    return row([
      item.ip_key.slice(0, 10), time(item.last_seen), item.hits_10m, item.hits_1h, item.hits_24h,
      item.conversions, item.avg_active === null ? '미관측' : item.avg_active + '초', labels[item.review], button
    ]);
  }));
}

const login = $('login');
login.addEventListener('submit', task(login.querySelector('button'), async () => {
  const credentials = Object.fromEntries(new FormData(login));
  const { token: accessToken } = await json('login', credentials);
  login.reset();
  token = accessToken;
  const values = await json('thresholds');
  for (const [name, value] of Object.entries(values)) $('thresholds').elements[name].value = value;
  await loadCandidates();
  login.hidden = true;
  $('dashboard').hidden = false;
  $('logout').hidden = false;
}));

$('logout').addEventListener('click', () => {
  reset();
  $('message').textContent = '로그아웃했습니다.';
  login.elements.email.focus();
});

const thresholds = $('thresholds');
thresholds.addEventListener('submit', task(thresholds.querySelector('button'), async () => {
  const values = Object.fromEntries([...new FormData(thresholds)].map(([key, value]) => [key, Number(value)]));
  await json('thresholds', values);
  await loadCandidates();
  $('message').textContent = '반복 유입 기준을 저장했습니다.';
}));

$('refresh').addEventListener('click', task($('refresh'), loadCandidates));
$('save-review').addEventListener('click', task($('save-review'), async () => {
  const status = $('review').value;
  await json('review' + keyQuery(selected.ip_key), { status });
  await loadCandidates();
  $('message').textContent = '검토 상태를 저장했습니다.';
}));

$('copy').addEventListener('click', task($('copy'), async () => {
  const item = selected;
  const { ip } = await json('ip' + keyQuery(item.ip_key));
  if (selected !== item) return;
  try {
    await navigator.clipboard.writeText(ip);
    $('message').textContent = 'IP를 복사했습니다.';
  } catch {
    $('revealed').textContent = ip;
    $('message').textContent = '클립보드 권한이 없어 IP를 화면에 표시했습니다.';
  }
}));

$('export').addEventListener('click', task($('export'), async () => {
  const include = $('include-ip').checked ? '&include_ip=1' : '';
  const result = await api('export' + keyQuery(selected.ip_key) + include);
  if (!token) return;
  const url = URL.createObjectURL(await result.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'naver-ad-visits.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}));
