// 예약 서버(Cloudflare Worker) 호출 도우미 — app.js, admin.js 공용

export function apiBase() {
  const base = (window.SPONGE_CONFIG && window.SPONGE_CONFIG.apiBase) || '';
  return base && !base.includes('REPLACE') ? base.replace(/\/+$/, '') : '';
}

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const base = apiBase();
  if (!base) throw new Error('예약 서버 주소가 아직 설정되지 않았습니다. 전화로 문의해 주세요.');
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (_) {
    throw new Error('예약 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `서버 오류 (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}
