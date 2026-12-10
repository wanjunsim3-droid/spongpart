// =========================================================================
// 옛 예약 저장소 옮기기 전용 (한 번만 사용)
// 예전에는 예약을 '공개된 비밀번호를 쓰는 공유 Firebase 계정'의 프로필 칸에 저장했습니다.
// 이 파일은 그 데이터를 읽어 새 예약 서버로 옮기고, 옮긴 뒤 그 공유 계정을 삭제하는 데만 씁니다.
// 옮기기를 마치면 이 파일과 admin.html의 '옛 예약 옮기기' 영역을 지워도 됩니다.
// =========================================================================
const LEGACY_API_KEY = 'AIzaSyDx_p55uLN3shY5FwKyVqFd0q0bVMAJ3o8';
const CLOUD_SYNC_PASS = 'sponge_sync_db_2026';
const CLOUD_SHARD_MAX = 5;
const CLOUD_CHUNK_SIZE = 1850;
const PHOTO_PREFIX = 'https://db.sponge.local/';
const syncTokenCache = {};

function getShardEmail(index) {
  return index === 0 ? 'sync_db@sponge.local' : `sync_db_${index}@sponge.local`;
}

async function authRestCall(endpoint, payload) {
  const url = `https://identitytoolkit.googleapis.com/v1/${endpoint}?key=${LEGACY_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res.json();
}

async function getShardToken(index) {
  const cached = syncTokenCache[index];
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }
  const email = getShardEmail(index);
  let data;
  data = await authRestCall('accounts:signInWithPassword', {
    email,
    password: CLOUD_SYNC_PASS,
    returnSecureToken: true
  });
  syncTokenCache[index] = {
    token: data.idToken,
    expiresAt: Date.now() + 45 * 60 * 1000
  };
  return data.idToken;
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Utf8(b64) {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function packReservations(dataObj) {
  if (!dataObj || typeof dataObj !== 'object') return [];
  return Object.entries(dataObj).map(([key, val]) => {
    if (!val || typeof val !== 'object') return null;
    if (val.name === '[수동 마감]' && val.status === 'confirmed') {
      return ['M', key, val.date || '', val.createdAt || '', val.timeSlot || '', val.createdByAdmin || '', val.manualName || '', val.phone || '-', val.note || ''];
    }
    return [
      'R',
      key,
      val.date || '',
      val.name || '',
      val.phone || '-',
      String(val.guests ?? '0'),
      String(val.price ?? '0'),
      val.status || 'pending',
      val.note || '',
      val.createdAt || '',
      val.brand || '',
      val.timeSlot || '',
      val.createdByAdmin || '',
      val.manualName || ''
    ];
  }).filter(Boolean);
}

function unpackReservations(packedList) {
  const result = {};
  if (!Array.isArray(packedList)) return result;
  packedList.forEach((item) => {
    if (!Array.isArray(item)) return;
    if (item[0] === 'M') {
      const [, key, date, createdAt, timeSlot, createdByAdmin, manualName, phone, note] = item;
      if (key && date) {
        result[key] = {
          name: '[수동 마감]',
          phone: phone || '-',
          manualName: manualName || '',
          date,
          timeSlot: timeSlot || '',
          createdByAdmin: createdByAdmin || '',
          guests: '0',
          note: note ?? '관리자 페이지 달력에서 수동으로 예약 불가능(마감) 처리한 날짜입니다.',
          price: '0',
          status: 'confirmed',
          createdAt: createdAt || new Date().toISOString()
        };
      }
    } else if (item[0] === 'R') {
      const [, key, date, name, phone, guests, price, status, note, createdAt, brand, timeSlot, createdByAdmin, manualName] = item;
      if (key && date) {
        result[key] = {
          name: name || '예약자',
          manualName: manualName || '',
          phone: phone || '-',
          date,
          timeSlot: timeSlot || '',
          createdByAdmin: createdByAdmin || '',
          guests: guests || '0',
          price: price || '0',
          status: status || 'pending',
          note: note || '',
          createdAt: createdAt || new Date().toISOString(),
          brand: brand || '스폰지 파티룸'
        };
      }
    }
  });
  return result;
}

export async function fetchLegacyReservations() {
  try {
    const token0 = await getShardToken(0);
    const lookup0 = await authRestCall('accounts:lookup', { idToken: token0 });
    const user0 = lookup0.users && lookup0.users[0];
    if (!user0) return {};

    let meta = { v: 1, c: 0 };
    if (user0.displayName && user0.displayName.startsWith('{')) {
      try {
        meta = JSON.parse(user0.displayName);
      } catch (_) {
        meta = { v: 1, c: 0 };
      }
    }

    const chunkCount = Number(meta.c) || 0;
    if (chunkCount <= 0) {
      return {};
    }

    const extractChunk = (u) => {
      const url = (u && u.photoUrl) || '';
      return url.startsWith(PHOTO_PREFIX) ? url.slice(PHOTO_PREFIX.length) : '';
    };

    const chunks = [extractChunk(user0)];
    if (chunkCount > 1) {
      const extraPromises = [];
      for (let i = 1; i < Math.min(chunkCount, CLOUD_SHARD_MAX); i++) {
        extraPromises.push(
          getShardToken(i)
            .then((tok) => authRestCall('accounts:lookup', { idToken: tok }))
            .then((res) => extractChunk(res.users && res.users[0]))
        );
      }
      const extraChunks = await Promise.all(extraPromises);
      chunks.push(...extraChunks);
    }

    const joined = chunks.join('');
    if (!joined) return {};
    const jsonStr = decodeBase64Utf8(joined);
    const packed = JSON.parse(jsonStr);
    return unpackReservations(packed);
  } catch (err) {
    console.warn('클라우드 동기화 데이터 로드 실패:', err);
    return null;
  }
}

// 공유 계정을 삭제해 옛 저장소를 없앤다(되돌릴 수 없음). 삭제한 계정 수를 돌려준다
export async function deleteLegacyStore() {
  let deleted = 0;
  for (let i = 0; i < CLOUD_SHARD_MAX; i++) {
    let idToken;
    try {
      const data = await authRestCall('accounts:signInWithPassword', {
        email: getShardEmail(i),
        password: CLOUD_SYNC_PASS,
        returnSecureToken: true
      });
      idToken = data.idToken;
    } catch (_) {
      continue; // 이미 없거나 비밀번호가 바뀐 계정
    }
    await authRestCall('accounts:delete', { idToken });
    deleted++;
  }
  return deleted;
}
