import { formatMonthYear, formatShortDateLocalized } from './i18n';

/*
 * Manila-time date helpers for the Admin Dashboard filter.
 *
 * The hospital runs on Philippine Time (UTC+8) and the backend buckets tickets
 * with MySQL's DATE(issued_at) in that zone. A browser set to another time
 * zone (or a plain toISOString(), which is UTC) would ask for the wrong day, so
 * every date here is a "YYYY-MM-DD" key and "today" is read in Asia/Manila.
 * Day arithmetic goes through UTC midnight so it never drifts with the
 * browser's own zone.
 */

const todayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function manilaTodayKey(now = new Date()) {
  return todayFormatter.format(now);
}

function parseKey(key) {
  const [year, month, day] = String(key).split('-').map(Number);
  return { year, month, day };
}

function fromUtc(date) {
  return date.toISOString().slice(0, 10);
}

export function addDaysKey(key, amount) {
  const { year, month, day } = parseKey(key);
  return fromUtc(new Date(Date.UTC(year, month - 1, day + amount)));
}

export function monthStartKey(key) {
  return `${String(key).slice(0, 7)}-01`;
}

export function addMonthsKey(key, amount) {
  const { year, month } = parseKey(key);
  return fromUtc(new Date(Date.UTC(year, month - 1 + amount, 1)));
}

export function monthEndKey(key) {
  return addDaysKey(addMonthsKey(monthStartKey(key), 1), -1);
}

// A local Date carrying the same year/month/day, for display helpers only.
export function keyToDate(key) {
  const { year, month, day } = parseKey(key);
  return new Date(year, month - 1, day);
}

// Monday-first grid of 42 day keys covering the month of `monthKey`.
export function monthGridKeys(monthKey) {
  const first = monthStartKey(monthKey);
  const { year, month, day } = parseKey(first);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const start = addDaysKey(first, -((weekday + 6) % 7));

  return Array.from({ length: 42 }, (_, index) => addDaysKey(start, index));
}

/*
 * Filter state: { mode, start, end, month, counterIds }
 *   mode  'today' | 'single' | 'range' | 'month'
 * 'today' is resolved when the request is made, so a dashboard left open past
 * midnight rolls over to the new day on its next refresh.
 */
export function makeDefaultFilter() {
  const today = manilaTodayKey();

  return {
    mode: 'today',
    start: today,
    end: null,
    month: monthStartKey(today),
    counterIds: [],
  };
}

export function resolveDashboardRange(filter, now = new Date()) {
  if (filter.mode === 'today') {
    const today = manilaTodayKey(now);
    return { startDate: today, endDate: today };
  }

  if (filter.mode === 'month') {
    return {
      startDate: monthStartKey(filter.month),
      endDate: monthEndKey(filter.month),
    };
  }

  const start = filter.start;
  const end = filter.mode === 'single' ? start : filter.end || start;

  return end < start
    ? { startDate: end, endDate: start }
    : { startDate: start, endDate: end };
}

export function formatDashboardRange({ startDate, endDate }, langCode = 'en') {
  const first = keyToDate(startDate);
  const last = keyToDate(endDate);

  if (startDate === endDate) {
    return `${formatShortDateLocalized(first, langCode)}, ${first.getFullYear()}`;
  }

  const firstYear = first.getFullYear() === last.getFullYear() ? '' : `, ${first.getFullYear()}`;

  return `${formatShortDateLocalized(first, langCode)}${firstYear} – ${formatShortDateLocalized(
    last,
    langCode
  )}, ${last.getFullYear()}`;
}

export function formatFilterLabel(filter, translateToday, langCode = 'en') {
  if (filter.mode === 'today') return translateToday;

  if (filter.mode === 'month') {
    return formatMonthYear(keyToDate(filter.month), langCode);
  }

  return formatDashboardRange(resolveDashboardRange(filter), langCode);
}
