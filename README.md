# 스펀지파티룸 운영 페이지

기존 스펀지파티룸·딴따라 사이트와 Firebase 예약 관리자에 네이버 검색광고 유입 모니터를 추가했습니다. 모니터 관리자 화면은 별도의 Cloudflare Worker 주소에서 열립니다.

## 광고 유입과 예약 전환

- 광고 추적 URL의 `n_keyword`와 네이버 유입 표지(`n_ad`, `n_campaign_type`, `n_media`, 또는 `utm_source=naver`)가 있을 때 기록합니다. 운영 전 네이버 광고 미리보기에서 실제 도착 URL을 확인하세요. 이 시스템에서 기록하는 수치는 홈페이지 도착 기준이며 네이버의 과금 클릭 수와 다를 수 있습니다.
- 첫 접속 시각은 서버 시각입니다. 체류 시간은 브라우저에서 사이트 탭이 보이는 시간의 합으로 추정합니다. 브라우저 종료, 네트워크 차단, 저장소 제한 등의 상황에는 체류 기록이 일부 누락될 수 있습니다. 대시보드에서 0초는 미관측으로 표시합니다.
- 같은 탭에서 기존 광고 페이지를 새로고침하거나 뒤로 갔다 돌아오는 일반적인 경우는 중복 기록을 줄입니다. DB는 같은 유입 ID의 재전송을 한 건으로 처리합니다. 마지막 광고 유입과 같은 탭에서 24시간 이내에 Firebase 또는 기존 클라우드 백업에 예약 신청 저장이 성공한 경우 전환으로 집계합니다. 전환은 브라우저가 관측한 신청 저장 성공이며 결제·예약 확정과 구분됩니다.
- 같은 IP의 최근 10분·1시간·24시간 유입을 각각 3회·5회·10회부터 표시합니다. 관리자는 각 횟수를 2~1,000 범위에서 조정할 수 있으며 짧은 구간 기준부터 작거나 같은 순서로 설정합니다. 하루 기준은 서울 자정이 아닌 조회 시점부터 거슬러 올라가는 24시간입니다.
- 공유 Wi-Fi·회사망·통신사 NAT에서는 여러 방문자가 같은 IP를 사용할 수 있습니다. 키워드, 시각, 관측 체류, 예약 신청 저장을 함께 확인하세요. 전환이 있는 후보와 검토된 후보의 표시 순위를 낮추며, `공유망·정상 추정` 상태를 저장할 수 있습니다. 방문자 차단과 광고 노출 제한은 운영자가 수동으로 결정합니다.
- 대시보드는 현재 후보 최대 200개, IP별 최근 24시간 기록 최대 500건을 표시하고 같은 범위의 CSV를 내보냅니다. 화면 시각은 한국 표준시이며 CSV 시각은 UTC입니다. CSV는 원본 IP가 기본 제외됩니다. 네이버에서 공식 업로드 양식을 요구하면 필요한 열만 해당 양식에 옮기세요.

## 배포

### 1. Supabase Free

1. 광고 유입 전용 프로젝트를 만듭니다. SQL Editor에서 [마이그레이션](click-monitor/supabase/migrations/202612100001_click_monitor.sql)을 한 번 실행합니다.
2. Authentication 설정에서 신규 가입을 끕니다. Users에서 관리자 이메일·비밀번호로 계정을 만들고 사용자 UUID를 보관합니다. 프로젝트의 HTTPS URL, publishable key(또는 anon key), 서버 secret key(또는 legacy service_role key)를 준비합니다.
3. 마이그레이션은 광고 테이블에 RLS를 적용하고 공개·일반 사용자 역할의 테이블 및 RPC 접근을 제거합니다. 전용 프로젝트를 사용하여 광고 데이터 접근 자격 증명과 기존 운영 데이터를 분리하세요.

### 2. Cloudflare Workers Free

저장소 루트에서 아래 명령의 순서로 배포합니다. Wrangler 로그인을 위한 Cloudflare 계정 권한이 필요합니다. 환경 비밀값은 대화, 저장소, 사이트 소스에 붙여 넣지 말고 프롬프트나 Cloudflare 대시보드의 Secret에 직접 입력하세요.

```sh
cd click-monitor
npx wrangler login
npx wrangler deploy --dry-run
npx wrangler deploy
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_PUBLIC_KEY
npx wrangler secret put SUPABASE_SERVICE_KEY
npx wrangler secret put ADMIN_USER_IDS
npx wrangler secret put IP_HASH_KEY
npx wrangler secret put IP_ENCRYPTION_KEY
npx wrangler secret put VISIT_TOKEN_KEY
```

- `ADMIN_USER_IDS`에는 관리자 UUID를 쉼표로 구분해 넣습니다. 마지막 세 키는 각각 별도의 `openssl rand -base64 32` 값으로 설정합니다. IP 암호화 키를 교체하기 전에 기존 데이터의 삭제 또는 이전을 계획하세요. 새 HMAC 키 적용 후에는 이전 식별자와 새 유입이 분리됩니다.
- [Worker 설정](click-monitor/wrangler.jsonc)의 `SITE_ORIGINS`에는 광고 도착 페이지의 실제 HTTPS 출처만 등록합니다. 여러 주소는 쉼표로 구분하고 끝의 슬래시는 제거합니다. 기본값은 현 저장소 CNAME의 Punycode 주소입니다. 원본 사이트가 다른 호스트에 있으면 등록 후 재배포합니다.
- 배포 주소에서 관리자로 로그인해 3·5·10 설정을 확인하세요. Worker를 배포해도 초기 사이트 설정은 비어 있으므로 방문 데이터는 아직 수집되지 않습니다.
- 운영자가 개인정보 처리 근거와 안내를 검토하고 반영한 후 [클라이언트 설정](click-monitor-config.js)에 Worker HTTPS 주소를 입력해 사이트를 배포합니다. 기존 호스팅의 상업적 이용 조건도 확인하세요. 롤백이 필요하면 설정값을 빈 문자열로 복원해 사이트를 배포합니다.

### 3. 연결 검증과 수동 처리

- 운영 광고를 직접 클릭해 검증하면 비용이 발생할 수 있으므로 테스트 도착 URL을 사용합니다. 예시 쿼리는 `?n_keyword=테스트&utm_source=naver`입니다.
- 같은 IP에서 테스트 페이지에 별도로 3회 접속한 뒤 새로고침은 집계가 증가하지 않는지 확인합니다. 관리자에서 최근 10분 후보와 키워드·시간을 확인하고 IP 복사 및 CSV를 검증합니다. 테스트용 예약 저장 성공도 확인하고 테스트 행 및 예약은 제거합니다.
- 후보 상세에서 공유망·전환·체류를 확인한 뒤 필요할 때만 IP를 복사합니다. PC에서 [네이버 광고주센터](https://manage.searchad.naver.com/)의 광고 노출 제한 관리에서 IP 지원 형식과 계정 적용 범위를 확인하고 수동 등록합니다. 신고는 광고주센터의 안내에 따라 처리하고, 대시보드에서 검토 상태를 표시합니다.

## 개인정보와 보관

예약자 이름·전화번호·메모, 전체 URL·검색어(`n_query`), 리퍼러는 광고 DB로 전달하지 않습니다. 광고 키워드에는 연락처 등 개인정보가 포함되지 않게 관리하세요. IP는 Worker가 Cloudflare 제공 헤더에서 읽고 HMAC으로 묶으며, 운영자가 필요한 경우에만 복호화할 수 있도록 AES-GCM 암호문을 별도로 저장합니다. 일반 사용자에게 IP 조회 권한을 부여하지 않습니다. 관리자 세션은 화면 메모리에만 유지되고 API는 모든 관리자 요청에서 Supabase 사용자와 허용 목록을 확인합니다.

시간당 정리 작업이 방문 기록을 기본 14일 후 삭제합니다. `RETENTION_DAYS`는 1~30일로 설정할 수 있으며 검토 상태는 30일 후 삭제됩니다. 내려받은 CSV와 클립보드는 Supabase 정리 대상에 포함되지 않으므로 별도로 관리하세요. Global Privacy Control과 브라우저 DNT 신호가 활성화된 경우 수집을 건너뜁니다. 수집 전 처리 목적·항목·기간·서비스 제공자와 국외 처리 여부를 확인하고 고지 및 동의가 필요한 경우 실제 사이트에 반영하세요. 유입 표지는 브라우저가 전달하며 출처 검사, 요청 제한, 서명 토큰을 적용하더라도 네이버의 실제 유료 클릭이나 예약 의도를 증명하지 않습니다.

## 무료 한도와 상업적 이용 확인

2026-12-10 조회 기준입니다.

| 항목 | 확인 내용 |
| --- | --- |
| Cloudflare Workers Free | 동적 요청 일 100,000건, CPU 요청당 10ms. 일 한도는 UTC 자정에 갱신됩니다. 무료 서비스는 Cloudflare 온라인 서비스 계약과 허용 사용 정책 적용을 받습니다. 검토한 조항에서 자사 광고 운영 모니터의 상업적 이용을 일괄 금지하는 조항은 확인되지 않았습니다. [가격](https://developers.cloudflare.com/workers/platform/pricing/) · [한도](https://developers.cloudflare.com/workers/platform/limits/) · [서비스 계약](https://www.cloudflare.com/terms/) |
| Supabase Free | 프로젝트당 DB 500MB, egress 5GB와 cached egress 5GB, 무료 활성 프로젝트 2개, 비활동 1주 후 일시 중지 가능. 약관은 고객의 내부 비즈니스 목적에 따른 사용을 규정합니다. 이 구성은 자사 운영용입니다. [가격](https://supabase.com/pricing) · [약관](https://supabase.com/terms) |
| GitHub Pages | 공식 제한 사항은 온라인 비즈니스를 운영하거나 주로 상거래를 지원하는 사이트의 무료 호스팅 용도를 제한합니다. 현재 예약 접수 사이트에 어떻게 적용되는지 확인하고, 필요시 사업용 정적 호스팅으로 사이트를 이전한 뒤 광고 추적을 켜세요. [GitHub Pages 사용 한도](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) |
| 네이버 검색광고 | 공식 OpenAPI 명세에는 IP 노출 제한 조회·등록·삭제와 통계 API가 있습니다. 공개 명세에서 개별 의심 클릭을 직접 신고하거나 환불을 요청하는 전용 엔드포인트는 확인하지 못했습니다. 통계 보고서는 네이버가 무효 클릭을 제거하면 변경될 수 있습니다. 이 구현은 네이버 API 키를 필요로 하지 않으며 계정에서의 실동작과 허용 IP 형식은 운영 확인 사항입니다. [API 명세](https://naver.github.io/searchad-apidoc/) · [IP 노출 제한 명세](https://github.com/naver/searchad-apidoc/blob/121eb1b1f395c87e26eee319bca48e8d48eab6fb/assets/json/ncc-heroes-tool.json#L397) · [통계 변경 공지](https://github.com/naver/searchad-apidoc/blob/121eb1b1f395c87e26eee319bca48e8d48eab6fb/_posts/2025-09-26-notice2.md) |

두 서비스의 무료 플랜과 한도 안에서 **광고 모니터의 추가 인프라 월 0원**을 목표로 구성했습니다. 기존 도메인, 광고비, 예약 인프라 비용과 향후 요금 변경은 이 산정 범위 밖입니다. Worker에서는 유입 등록, 체류·전환 갱신, CORS 사전 요청과 관리자 API가 동적 요청을 사용합니다. 실제 트래픽에서 양쪽 콘솔의 요청·전송량·DB 용량을 확인하세요.

## 로컬 검증

```sh
npm ci
node --test tests/*.test.mjs
npm run build
cd click-monitor
npx wrangler deploy --dry-run
```
