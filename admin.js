import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged, sendEmailVerification } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import { compareReservationsByUseDate } from './reservation-sort.js';
import { apiRequest } from './sponge-api.js';
import { fetchLegacyReservations, deleteLegacyStore } from './legacy-migration.js';

// =========================================================================
// Firebase 프로젝트 환경 설정 정보 (관리자 로그인에만 사용)
// =========================================================================
const firebaseConfig = {
  apiKey: "AIzaSyDx_p55uLN3shY5FwKyVqFd0q0bVMAJ3o8",
  authDomain: "spongpart-7dccd.firebaseapp.com",
  databaseURL: "https://spongpart-7dccd-default-rtdb.firebaseio.com/",
  projectId: "spongpart-7dccd",
  storageBucket: "spongpart-7dccd.firebasestorage.app",
  messagingSenderId: "1004167039743",
  appId: "1:1004167039743:web:f6aac03671736cd6fbdaca",
  measurementId: "G-2ZRB0XF50C"
};

let app, auth;
let useFirebase = false;

// 관리자 이메일 (화면 안내용). 실제 권한 확인은 예약 서버(Worker)의 ADMIN_EMAILS 설정으로 한다
const adminEmails = [
  'edusim71@gmail.com',
  'edukim48@gmail.com',
  'wanjunsim3@gmail.com'
];

let currentAdminEmail = '';
const newAdminEmail = 'wanjunsim3@gmail.com';

function adminDisplay(email) {
  if (email === newAdminEmail) return { label: '추가 관리자', className: 'owner-new' };
  if (adminEmails.includes(email)) return { label: '기존 관리자', className: 'owner-existing' };
  return { label: '등록자 미지정', className: 'owner-unknown' };
}

function rememberAdmin(email) {
  currentAdminEmail = email.toLowerCase();
  const badge = document.getElementById('current-admin-email');
  if (badge) badge.textContent = currentAdminEmail;
}

try {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  useFirebase = true;
} catch (err) {
  console.error("Firebase 초기화 에러:", err);
}

// 예전 버전이 이 브라우저에 남긴 예약 사본(개인정보)과 로그인 흔적을 지운다
try {
  ['sponge_reservations_obj', 'mock_reservations', 'admin_logged_in', 'admin_email'].forEach((k) => localStorage.removeItem(k));
} catch (_) {}

// 예약 서버 호출: Firebase 로그인 토큰을 함께 보내 서버가 관리자인지 확인한다
async function adminApi(path, options = {}) {
  if (!auth || !auth.currentUser) throw new Error('관리자 로그인이 필요합니다.');
  const token = await auth.currentUser.getIdToken();
  return apiRequest(path, { ...options, token });
}

async function offerEmailVerification() {
  const user = auth && auth.currentUser;
  if (!user) return;
  if (!confirm(`${user.email} 계정의 이메일 인증이 아직 되지 않았습니다.\n인증 메일을 보낼까요? 메일의 링크를 누른 뒤 로그아웃했다가 다시 로그인해 주세요.`)) return;
  try {
    await sendEmailVerification(user);
    alert(`${user.email} 로 인증 메일을 보냈습니다. 메일함(스팸함 포함)을 확인해 주세요.`);
  } catch (err) {
    alert('인증 메일 발송 실패: ' + err.message);
  }
}

function handleApiError(err, prefix) {
  if (err.code === 'email_not_verified') {
    offerEmailVerification();
    return;
  }
  alert(`${prefix}: ${err.message}`);
}

const reservationPath = (key) => `/api/admin/reservations/${encodeURIComponent(key)}`;

document.addEventListener('DOMContentLoaded', () => {
  const loginOverlay = document.getElementById('admin-login-overlay');
  const loginForm = document.getElementById('admin-login-form');
  const logoutBtn = document.getElementById('btn-admin-logout');
  const refreshBtn = document.getElementById('btn-refresh-list');
  const reservationsBody = document.getElementById('reservations-list-body');
  const emptyState = document.getElementById('table-empty-state');

  // Stats Elements
  const statTotal = document.getElementById('stat-total');
  const statPending = document.getElementById('stat-pending');
  const statConfirmed = document.getElementById('stat-confirmed');
  const statSales = document.getElementById('stat-sales');

  // Admin Calendar Elements
  const adminPrevMonthBtn = document.getElementById('admin-prev-month-btn');
  const adminNextMonthBtn = document.getElementById('admin-next-month-btn');
  const adminCurrentMonthYear = document.getElementById('admin-current-month-year');
  const adminCalendarDaysGrid = document.getElementById('admin-calendar-days-grid');

  let adminCalendarDate = new Date();
  let latestReservationsData = {}; // 실시간 캘린더용 캐시 데이터

  // 페이지 진입 시 달력 틀을 즉시 1회 렌더링하여 빈 달력 방지
  renderAdminCalendar();

  // 1. 관리자 보안 로그인 처리 (Firebase 계정으로만 로그인)
  if (loginForm) {
    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const email = document.getElementById('admin-email').value.trim().toLowerCase();
      const password = document.getElementById('admin-password').value;

      // 관리자 권한 이메일 여부 1차 필터링 (최종 확인은 예약 서버가 한다)
      if (!adminEmails.includes(email)) {
        alert("🚨 관리자 권한이 부여되지 않은 계정입니다. 진입이 거부되었습니다.");
        return;
      }
      if (!useFirebase || !auth) {
        alert("로그인 서비스를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.");
        return;
      }

      signInWithEmailAndPassword(auth, email, password)
        .then(() => {
          alert("🔓 관리자 대시보드 로그인 성공!");
          loginForm.reset();
        })
        .catch((err) => {
          alert(`로그인 실패: 비밀번호 또는 계정 정보를 다시 확인하세요. (${err.message})`);
        });
    });
  }

  // 2. 로그아웃 처리
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      if (confirm("대시보드에서 로그아웃 하시겠습니까?")) {
        currentAdminEmail = '';
        const done = () => {
          loginOverlay.style.display = 'flex';
          alert("로그아웃 되었습니다.");
        };
        if (useFirebase && auth) signOut(auth).finally(done);
        else done();
      }
    });
  }

  // 3. 새로고침 수동 갱신
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      loadReservations();
    });
  }

  // 4. 예약 목록 및 통계 불러오기 (예약 서버)
  async function loadReservations() {
    renderAdminCalendar();
    try {
      const { reservations } = await adminApi('/api/admin/reservations');
      renderReservations(reservations || {});
    } catch (err) {
      handleApiError(err, '예약 목록을 불러오지 못했습니다');
    }
  }

  function renderReservations(data) {
    if (!reservationsBody) return;
    reservationsBody.innerHTML = '';

    // 실시간 달력 렌더링용 최신 데이터 캐싱 및 달력 호출
    latestReservationsData = data || {};
    renderAdminCalendar();

    if (!data || Object.keys(data).length === 0) {
      emptyState.style.display = 'block';
      updateStats(0, 0, 0, 0);
      return;
    }

    emptyState.style.display = 'none';

    let totalCount = 0;
    let pendingCount = 0;
    let confirmedCount = 0;
    let totalSales = 0;

    // 이용 희망 날짜가 가까운 순으로 정렬한다.
    // 같은 날짜는 주간, 야간, 종일 순이며, 완전히 같으면 접수 일시가 빠른 순이다.
    const sortedList = Object.entries(data).map(([key, value]) => ({
      key,
      ...value
    })).sort(compareReservationsByUseDate);

    sortedList.forEach((res) => {
      totalCount++;
      if (res.status === 'confirmed') {
        confirmedCount++;
        const numericPrice = parseInt(String(res.price || '0').replace(/,/g, ''), 10) || 0;
        totalSales += numericPrice;
      } else {
        pendingCount++;
      }

      // 테이블 행 생성
      const tr = document.createElement('tr');

      // 예약 희망일자
      const tdDate = document.createElement('td');
      tdDate.innerHTML = `<strong style="color: var(--accent-gold); font-size:15px;">${res.date}</strong>`;
      const slotLabel = document.createElement('div');
      slotLabel.textContent = res.timeSlot === 'am' ? '주간' : res.timeSlot === 'pm' ? '야간' : '종일';
      tdDate.appendChild(slotLabel);
      const owner = adminDisplay(res.createdByAdmin);
      const ownerLabel = document.createElement('span');
      ownerLabel.className = `reservation-owner ${owner.className}`;
      ownerLabel.textContent = owner.label;
      ownerLabel.title = res.createdByAdmin || '기존 예약 또는 아직 관리자가 확정하지 않은 신청';
      tdDate.appendChild(ownerLabel);
      tr.classList.add(owner.className);
      tr.appendChild(tdDate);

      // 신청자 (이름)
      const tdUser = document.createElement('td');
      const userLabel = document.createElement('strong');
      userLabel.textContent = res.name === '[수동 마감]' && res.manualName ? `${res.manualName} [수동 마감]` : res.name;
      tdUser.appendChild(userLabel);
      tr.appendChild(tdUser);

      // 연락처
      const tdPhone = document.createElement('td');
      tdPhone.textContent = res.phone;
      tr.appendChild(tdPhone);

      // 인원수
      const tdGuests = document.createElement('td');
      tdGuests.textContent = `${res.guests}명`;
      tr.appendChild(tdGuests);

      // 금액
      const tdPrice = document.createElement('td');
      tdPrice.innerHTML = `<span style="color: var(--accent-magenta); font-weight:700;">₩${res.price}</span>`;
      tr.appendChild(tdPrice);

      // 요청사항
      const tdNote = document.createElement('td');
      tdNote.style.maxWidth = '200px';
      tdNote.style.whiteSpace = 'normal';
      tdNote.style.wordBreak = 'break-all';
      tdNote.textContent = res.note;
      tr.appendChild(tdNote);

      // 접수일시 포맷팅
      const tdCreated = document.createElement('td');
      const createDate = new Date(res.createdAt || Date.now());
      tdCreated.textContent = `${createDate.getFullYear()}-${String(createDate.getMonth() + 1).padStart(2, '0')}-${String(createDate.getDate()).padStart(2, '0')} ${String(createDate.getHours()).padStart(2, '0')}:${String(createDate.getMinutes()).padStart(2, '0')}`;
      tr.appendChild(tdCreated);

      // 예약 상태 뱃지
      const tdStatus = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = `status-badge ${res.status}`;
      badge.textContent = res.status === 'confirmed' ? '예약 확정' : '대기 중';
      tdStatus.appendChild(badge);
      tr.appendChild(tdStatus);

      // 제어용 버튼그룹
      const tdActions = document.createElement('td');
      const actionGroup = document.createElement('div');
      actionGroup.className = 'action-btn-group';

      if (res.name === '[수동 마감]') {
        const memoBtn = document.createElement('button');
        memoBtn.className = 'action-btn';
        memoBtn.textContent = '메모 수정';
        memoBtn.addEventListener('click', () => openManualBooking(res.date, res.timeSlot, res));
        actionGroup.appendChild(memoBtn);
      }

      // 승인 확정 버튼
      if (res.status !== 'confirmed') {
        const confirmBtn = document.createElement('button');
        confirmBtn.className = 'action-btn confirm';
        confirmBtn.innerHTML = '<i class="fa-solid fa-calendar-check"></i> 확정';
        confirmBtn.addEventListener('click', () => {
          confirmReservation(res.key, res.date);
        });
        actionGroup.appendChild(confirmBtn);
      } else {
        // 확정 취소 버튼 (대기로 되돌림)
        const pendingBtn = document.createElement('button');
        pendingBtn.className = 'action-btn';
        pendingBtn.style.background = 'rgba(255, 183, 3, 0.1)';
        pendingBtn.style.color = 'var(--accent-gold)';
        pendingBtn.style.border = '1px solid rgba(255, 183, 3, 0.2)';
        pendingBtn.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i> 보류';
        pendingBtn.addEventListener('click', () => {
          pendingReservation(res.key);
        });
        actionGroup.appendChild(pendingBtn);
      }

      // 삭제 버튼
      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'action-btn delete';
      deleteBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i> 삭제';
      deleteBtn.addEventListener('click', () => {
        deleteReservation(res.key, res.date);
      });
      actionGroup.appendChild(deleteBtn);

      tdActions.appendChild(actionGroup);
      tr.appendChild(tdActions);

      reservationsBody.appendChild(tr);
    });

    updateStats(totalCount, pendingCount, confirmedCount, totalSales);
  }

  // 통계 수치 갱신 함수
  function updateStats(total, pending, confirmed, sales) {
    if (statTotal) statTotal.textContent = total;
    if (statPending) statPending.textContent = pending;
    if (statConfirmed) statConfirmed.textContent = confirmed;
    if (statSales) statSales.textContent = sales.toLocaleString('ko-KR');
  }

  // 5. 예약 확정(status -> confirmed)
  async function confirmReservation(key, date) {
    if (!currentAdminEmail) { alert('관리자 계정으로 다시 로그인해 주세요.'); return; }
    if (!confirm(`${date} 예약을 '확정'하시겠습니까?\n확정 시 메인 캘린더에 예약 완료 마감 표시됩니다.`)) return;
    try {
      await adminApi(reservationPath(key), { method: 'PATCH', body: { status: 'confirmed' } });
      alert("✅ 해당 예약이 최종 확정되었습니다.");
      loadReservations();
    } catch (err) {
      handleApiError(err, '확정 실패');
    }
  }

  // 6. 예약 보류/대기(status -> pending)
  async function pendingReservation(key) {
    if (!confirm("해당 예약을 다시 '대기 상태(보류)'로 돌려놓으시겠습니까?")) return;
    try {
      await adminApi(reservationPath(key), { method: 'PATCH', body: { status: 'pending' } });
      alert("⏰ 예약이 대기 상태로 변경되었습니다.");
      loadReservations();
    } catch (err) {
      handleApiError(err, '변경 실패');
    }
  }

  // 7. 예약 취소(데이터 삭제)
  async function deleteReservation(key, date) {
    if (!confirm(`⚠️ 경고: [${date}] 예약 내역을 영구 삭제하시겠습니까?\n삭제된 내역은 복구되지 않습니다.`)) return;
    try {
      await adminApi(reservationPath(key), { method: 'DELETE' });
      alert("🗑️ 예약 내역이 성공적으로 삭제되었습니다.");
      loadReservations();
    } catch (err) {
      handleApiError(err, '삭제 실패');
    }
  }

  // 8. 로그인 상태에 따라 대시보드 노출
  if (useFirebase && auth) {
    onAuthStateChanged(auth, (user) => {
      if (user && adminEmails.includes((user.email || '').toLowerCase())) {
        rememberAdmin(user.email);
        loginOverlay.style.display = 'none';
        loadReservations();
      } else {
        if (user) {
          alert("🚨 관리자 이메일로 등록되지 않은 계정입니다. 관리자 전용 대시보드 접근이 제한됩니다.");
          signOut(auth);
        }
        loginOverlay.style.display = 'flex';
      }
    });
  } else {
    loginOverlay.style.display = 'flex';
  }

  // 9. 옛 예약 저장소 옮기기 (한 번만)
  const migrateBtn = document.getElementById('btn-legacy-migrate');
  const purgeBtn = document.getElementById('btn-legacy-purge');
  const migrateStatus = document.getElementById('legacy-migrate-status');
  if (migrateBtn) {
    migrateBtn.addEventListener('click', async () => {
      if (!confirm('예전 저장소의 예약을 새 예약 서버로 옮깁니다. 이미 옮긴 예약은 건너뜁니다. 진행할까요?')) return;
      migrateBtn.disabled = true;
      migrateStatus.textContent = '옛 예약을 읽는 중...';
      try {
        const legacy = await fetchLegacyReservations();
        if (legacy === null) {
          migrateStatus.textContent = '옛 저장소를 읽지 못했습니다. 이미 삭제되었을 수 있습니다.';
          return;
        }
        const count = Object.keys(legacy).length;
        const result = await adminApi('/api/admin/import', { method: 'POST', body: { reservations: legacy } });
        migrateStatus.textContent = `옛 예약 ${count}건 중 ${result.imported}건을 새로 옮겼습니다(이미 있던 건은 건너뜀). 목록을 확인한 뒤 '옛 저장소 삭제'를 눌러 주세요.`;
        if (purgeBtn) purgeBtn.disabled = false;
        loadReservations();
      } catch (err) {
        migrateStatus.textContent = '';
        handleApiError(err, '옮기기 실패');
      } finally {
        migrateBtn.disabled = false;
      }
    });
  }
  if (purgeBtn) {
    purgeBtn.addEventListener('click', async () => {
      if (!confirm('⚠️ 옛 저장소(공개 비밀번호를 쓰던 공유 계정)를 삭제합니다.\n되돌릴 수 없습니다. 새 목록에 예약이 모두 옮겨진 것을 확인하셨나요?')) return;
      purgeBtn.disabled = true;
      try {
        const deleted = await deleteLegacyStore();
        migrateStatus.textContent = `옛 저장소 공유 계정 ${deleted}개를 삭제했습니다.`;
      } catch (err) {
        migrateStatus.textContent = '삭제 실패: ' + err.message;
        purgeBtn.disabled = false;
      }
    });
  }

  // =========================================================================
  // 관리자 예약 통제 달력 구현부
  // =========================================================================

  if (adminPrevMonthBtn) {
    adminPrevMonthBtn.addEventListener('click', () => {
      adminCalendarDate.setMonth(adminCalendarDate.getMonth() - 1);
      renderAdminCalendar();
    });
  }
  if (adminNextMonthBtn) {
    adminNextMonthBtn.addEventListener('click', () => {
      adminCalendarDate.setMonth(adminCalendarDate.getMonth() + 1);
      renderAdminCalendar();
    });
  }

  function renderAdminCalendar() {
    if (!adminCalendarDaysGrid || !adminCurrentMonthYear) return;

    adminCalendarDaysGrid.innerHTML = '';
    const currentYear = adminCalendarDate.getFullYear();
    const currentMonth = adminCalendarDate.getMonth();

    adminCurrentMonthYear.textContent = `${currentYear}년 ${currentMonth + 1}월`;

    const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
    const lastDate = new Date(currentYear, currentMonth + 1, 0).getDate();

    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    // 1. 첫째 날 이전의 빈 셀 채우기
    for (let i = 0; i < firstDayIndex; i++) {
      const emptyCell = document.createElement('div');
      emptyCell.className = 'calendar-day-cell empty-cell';
      adminCalendarDaysGrid.appendChild(emptyCell);
    }

    // 2. 일자별 셀 생성 및 예약 연동
    for (let day = 1; day <= lastDate; day++) {
      const dayCell = document.createElement('div');
      dayCell.className = 'calendar-day-cell';
      const dayLabel = document.createElement('span');
      dayLabel.textContent = day;
      dayCell.appendChild(dayLabel);

      const formattedMonth = String(currentMonth + 1).padStart(2, '0');
      const formattedDay = String(day).padStart(2, '0');
      const dateStr = `${currentYear}-${formattedMonth}-${formattedDay}`;

      if (dateStr === todayStr) {
        dayCell.classList.add('today-cell');
      }

      const isPast = dateStr < todayStr;
      for (const [timeSlot, label] of [['am', '주간'], ['pm', '야간']]) {
        const bookings = Object.entries(latestReservationsData || {})
          .filter(([, val]) => val && val.date === dateStr && val.status === 'confirmed'
            && (!val.timeSlot || val.timeSlot === timeSlot))
          .map(([key, val]) => ({ ...val, key }));
        // 고객 예약을 우선 표시하여 겹치는 수동 마감 해제로 예약을 숨기지 않는다.
        const foundBooking = bookings.find(val => val.name !== '[수동 마감]') || bookings[0];
        const slotButton = document.createElement('button');
        slotButton.type = 'button';
        slotButton.className = 'calendar-slot ' + (foundBooking
          ? foundBooking.name === '[수동 마감]' ? 'status-manual-booked' : 'status-confirmed'
          : 'status-available');
        slotButton.textContent = `${label} · ${foundBooking ? '마감' : '가능'}`;
        slotButton.setAttribute('aria-label', `${dateStr} ${slotButton.textContent}`);
        if (foundBooking) {
          const owner = adminDisplay(foundBooking.createdByAdmin);
          slotButton.classList.add(owner.className);
          slotButton.title = `${foundBooking.name === '[수동 마감]' ? '수동 마감' : '예약 확정'} · ${owner.label}`;
          slotButton.setAttribute('aria-label', `${dateStr} ${slotButton.textContent} · ${owner.label}`);
        }
        slotButton.disabled = isPast;
        slotButton.addEventListener('click', () => {
          handleAdminCalendarClick(dateStr, foundBooking, isPast, timeSlot);
        });
        dayCell.appendChild(slotButton);
      }

      adminCalendarDaysGrid.appendChild(dayCell);
    }
  }

  function handleAdminCalendarClick(dateStr, booking, isPast, timeSlot) {
    const label = timeSlot === 'am' ? '주간' : '야간';
    if (isPast) {
      alert("⚠️ 지난 날짜는 수동 예약을 마감하거나 해제하실 수 없습니다.");
      return;
    }

    if (booking) {
      if (booking.name === '[수동 마감]') {
        openManualBooking(dateStr, booking.timeSlot, booking);
      } else {
        alert(`🚨 [${dateStr} ${label}] 시간대는 이미 일반 고객(${booking.name}님) 예약이 최종 확정되어 마감되었습니다.\n\n해제를 원하시는 경우 하단 예약 목록에서 직접 [보류] 또는 [삭제]로 조치해 주세요.`);
      }
    } else {
      openManualBooking(dateStr, timeSlot);
    }
  }

  const manualDialog = document.getElementById('manual-booking-dialog');
  const manualForm = document.getElementById('manual-booking-form');
  const manualSave = document.getElementById('manual-booking-save');
  const manualRelease = document.getElementById('manual-booking-release');
  const manualError = document.getElementById('manual-booking-error');
  let manualTarget = null;
  let savingManual = false;

  function openManualBooking(date, timeSlot, booking = null) {
    if (!currentAdminEmail) { alert('관리자 계정으로 다시 로그인해 주세요.'); return; }
    manualTarget = { date, timeSlot, booking };
    manualForm.reset();
    document.getElementById('manual-booking-name').value = booking?.manualName || '';
    document.getElementById('manual-booking-phone').value = booking?.phone === '-' ? '' : booking?.phone || '';
    document.getElementById('manual-booking-note').value = booking?.note || '';
    document.getElementById('manual-booking-title').textContent = booking ? '수동 예약 메모 수정' : '수동 예약 마감';
    document.getElementById('manual-booking-summary').textContent = `${date} · ${timeSlot === 'am' ? '주간' : timeSlot === 'pm' ? '야간' : '종일'}`;
    manualSave.textContent = booking ? '메모 저장' : '마감 저장';
    manualRelease.hidden = !booking;
    manualError.textContent = '';
    manualDialog.showModal();
  }

  document.getElementById('manual-booking-cancel').addEventListener('click', () => {
    if (!savingManual) manualDialog.close();
  });
  manualDialog.addEventListener('cancel', event => { if (savingManual) event.preventDefault(); });
  manualRelease.addEventListener('click', () => {
    if (savingManual || !manualTarget?.booking) return;
    const { date, timeSlot, booking } = manualTarget;
    if (confirm(`${date} ${timeSlot === 'am' ? '주간' : timeSlot === 'pm' ? '야간' : '종일'} 수동 마감을 해제하시겠습니까?`)) {
      manualDialog.close();
      deleteReservationWithoutConfirm(booking.key, date, timeSlot);
    }
  });
  manualForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (savingManual || !manualTarget || !currentAdminEmail) return;
    const target = manualTarget;
    const details = {
      manualName: document.getElementById('manual-booking-name').value.trim(),
      phone: document.getElementById('manual-booking-phone').value.trim() || '-',
      note: document.getElementById('manual-booking-note').value.trim()
    };
    savingManual = true;
    manualSave.disabled = true;
    manualRelease.disabled = true;
    try {
      if (target.booking) {
        await persistManualBooking(target.booking.key, details, true);
      } else {
        await createManualBlockReservation(target.date, target.timeSlot, details);
      }
      manualDialog.close();
    } catch (error) {
      manualError.textContent = `저장 실패: ${error.message}`;
    } finally {
      savingManual = false;
      manualSave.disabled = false;
      manualRelease.disabled = false;
    }
  });

  async function persistManualBooking(key, data) {
    await adminApi(reservationPath(key), { method: 'PATCH', body: data });
    await loadReservations();
  }

  // 수동 마감 만들기
  async function createManualBlockReservation(dateStr, timeSlot, details = {}) {
    if (!currentAdminEmail) throw new Error('관리자 계정으로 다시 로그인해 주세요.');
    await adminApi('/api/admin/reservations', {
      method: 'POST',
      body: { date: dateStr, timeSlot, manualName: details.manualName || '', phone: details.phone || '-', note: details.note }
    });
    await loadReservations();
  }

  // 알림창 확인 없이 수동 예약 삭제(해제) 처리
  async function deleteReservationWithoutConfirm(key) {
    try {
      await adminApi(reservationPath(key), { method: 'DELETE' });
      alert("✅ 해당 날짜의 수동 예약 마감이 해제되었습니다.");
      loadReservations();
    } catch (err) {
      handleApiError(err, '해제 실패');
    }
  }
});

