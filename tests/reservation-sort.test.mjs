import test from 'node:test';
import assert from 'node:assert/strict';

import { compareReservationsByUseDate } from '../reservation-sort.js';

test('이용 희망 날짜가 가까운 예약부터 정렬한다', () => {
  const reservations = [
    { id: 'later', date: '2026-12-20', timeSlot: 'am', createdAt: '2026-12-01T09:00:00Z' },
    { id: 'near', date: '2026-12-03', timeSlot: 'pm', createdAt: '2026-12-01T10:00:00Z' },
  ];
  assert.deepEqual([...reservations].sort(compareReservationsByUseDate).map(({ id }) => id), ['near', 'later']);
});

test('같은 날짜는 주간, 야간, 종일 순서로 정렬한다', () => {
  const reservations = [
    { id: 'all-day', date: '2026-12-03', timeSlot: '' },
    { id: 'night', date: '2026-12-03', timeSlot: 'pm' },
    { id: 'day', date: '2026-12-03', timeSlot: 'am' },
  ];
  assert.deepEqual([...reservations].sort(compareReservationsByUseDate).map(({ id }) => id), ['day', 'night', 'all-day']);
});

test('날짜와 시간대가 같으면 접수 일시가 빠른 예약부터 정렬한다', () => {
  const reservations = [
    { id: 'new', date: '2026-12-03', timeSlot: 'am', createdAt: '2026-12-01T11:00:00Z' },
    { id: 'old', date: '2026-12-03', timeSlot: 'am', createdAt: '2026-12-01T09:00:00Z' },
  ];
  assert.deepEqual([...reservations].sort(compareReservationsByUseDate).map(({ id }) => id), ['old', 'new']);
});

test('유효하지 않은 날짜는 정상 날짜 뒤로 정렬한다', () => {
  const reservations = [
    { id: 'invalid', date: '' },
    { id: 'impossible', date: '2026-02-31' },
    { id: 'valid', date: '2026-12-03' },
  ];
  const sorted = [...reservations].sort(compareReservationsByUseDate);
  assert.equal(sorted[0].id, 'valid');
  assert.deepEqual(new Set(sorted.slice(1).map(({ id }) => id)), new Set(['invalid', 'impossible']));
});

test('정렬 비교 함수는 예약 객체를 변경하지 않는다', () => {
  const first = Object.freeze({ date: '2026-12-20', timeSlot: 'pm', createdAt: '2026-12-01T09:00:00Z' });
  const second = Object.freeze({ date: '2026-12-03', timeSlot: 'am', createdAt: '2026-12-01T10:00:00Z' });
  assert.doesNotThrow(() => compareReservationsByUseDate(first, second));
});
