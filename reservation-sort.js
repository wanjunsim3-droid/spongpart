const TIME_SLOT_ORDER = {
  am: 0,
  pm: 1,
};

function parseUseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return Number.POSITIVE_INFINITY;
  }

  const [year, month, day] = value.split('-').map(Number);
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  const isExactDate = parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day;

  return isExactDate ? timestamp : Number.POSITIVE_INFINITY;
}

function parseCreatedAt(value) {
  const timestamp = Date.parse(value || '');
  return Number.isNaN(timestamp) ? Number.POSITIVE_INFINITY : timestamp;
}

export function compareReservationsByUseDate(a, b) {
  const dateDifference = parseUseDate(a.date) - parseUseDate(b.date);
  if (dateDifference !== 0) return dateDifference;

  const slotDifference = (TIME_SLOT_ORDER[a.timeSlot] ?? 2) - (TIME_SLOT_ORDER[b.timeSlot] ?? 2);
  if (slotDifference !== 0) return slotDifference;

  return parseCreatedAt(a.createdAt) - parseCreatedAt(b.createdAt);
}
