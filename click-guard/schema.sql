-- 스폰지파티룸 부정클릭 기록용 D1 스키마
-- 적용: npx wrangler d1 execute click-guard --remote --file=schema.sql

-- 사이트 방문(접속) 1건 = 1행. 광고로 들어온 접속은 is_ad = 1
CREATE TABLE IF NOT EXISTS visits (
  id            TEXT PRIMARY KEY,          -- 방문 ID(브라우저가 만든 임의값)
  ts            INTEGER NOT NULL,          -- 접속 시각(UTC 밀리초)
  ip            TEXT NOT NULL,
  session_id    TEXT NOT NULL,             -- 브라우저 탭 단위 임의값(이름·전화번호와 연결하지 않음)
  is_ad         INTEGER NOT NULL DEFAULT 0,
  keyword       TEXT,                      -- n_keyword: 광고주가 등록한 키워드
  ad_query      TEXT,                      -- n_query: 사용자가 실제 검색한 말
  media         TEXT,                      -- n_media: 노출 매체 ID
  ad_rank       TEXT,                      -- n_rank: 노출 순위
  campaign_type TEXT,                      -- n_campaign_type
  nav_type      TEXT,                      -- navigate / reload / back_forward
  page          TEXT,                      -- 접속한 페이지 경로
  ref_host      TEXT,                      -- 유입 사이트 도메인만
  ua            TEXT,                      -- 브라우저 정보(최대 200자)
  net_org       TEXT,                      -- 네트워크(통신사) 이름, Cloudflare 제공
  country       TEXT,
  dwell_ms      INTEGER,                   -- 머문 시간
  converted     INTEGER NOT NULL DEFAULT 0,-- 같은 탭에서 예약 신청 완료
  converted_ts  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_visits_ts ON visits(ts);
CREATE INDEX IF NOT EXISTS idx_visits_ip_ts ON visits(ip, ts);
CREATE INDEX IF NOT EXISTS idx_visits_session ON visits(session_id);

-- 예약 (기존 Firebase 공유계정 저장소를 대체). 이름·연락처는 관리자 로그인으로만 조회 가능
CREATE TABLE IF NOT EXISTS reservations (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL DEFAULT 'customer',  -- customer(고객 신청) / manual(관리자 수동 마감)
  date             TEXT NOT NULL,                     -- 이용 날짜 YYYY-MM-DD
  time_slot        TEXT NOT NULL DEFAULT '',          -- am(주간) / pm(야간) / ''(종일, 옛 데이터)
  status           TEXT NOT NULL DEFAULT 'pending',   -- pending(대기) / confirmed(확정)
  name             TEXT,
  manual_name      TEXT,
  phone            TEXT,
  guests           TEXT,
  price            TEXT,
  original_price   TEXT,
  option_summary   TEXT,
  note             TEXT,
  brand            TEXT,
  created_at       TEXT NOT NULL,
  created_by_admin TEXT,
  updated_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_reservations_date ON reservations(date, time_slot);

-- 예약 신청 남용 방지용 기록(하루 지나면 삭제)
CREATE TABLE IF NOT EXISTS rate_events (
  ip   TEXT NOT NULL,
  kind TEXT NOT NULL,
  ts   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_events ON rate_events(kind, ip, ts);

-- 관리자가 IP별로 남긴 처리 상태: blocked(네이버 차단 등록) / reported(무효클릭 신고) / false_positive(오탐) / whitelist(예외)
CREATE TABLE IF NOT EXISTS ip_status (
  ip         TEXT PRIMARY KEY,
  status     TEXT NOT NULL,
  memo       TEXT,
  updated_ts INTEGER NOT NULL
);

-- 탐지 기준 등 설정(JSON)
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 관리자 로그인 실패 기록(무차별 대입 방지)
CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_ip_ts ON login_attempts(ip, ts);
