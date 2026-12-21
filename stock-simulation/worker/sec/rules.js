const MINUTE_MS = 60_000;

export function validCode(code) { return /^\d{4,5}$/.test(String(code)); }
export function validShares(shares) { return Number.isSafeInteger(shares) && shares > 0; }
export function validClose(price) { return Number.isSafeInteger(price) && price > 0; }
export function validDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function jstParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map(({ type, value }) => [type, value]));
}

export function isWeekday(day) {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday > 0 && weekday < 6;
}

export function inOrderWindow(date = new Date()) {
  const parts = jstParts(date);
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return parts.weekday !== 'Sun' && minutes >= 8 * 60 + 30 && minutes <= 22 * 60;
}

export function nextWeekday(day) {
  let candidate = day;
  do {
    const date = new Date(`${candidate}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    candidate = date.toISOString().slice(0, 10);
  } while (!isWeekday(candidate));
  return candidate;
}

export function requestedTradingDay(date = new Date(), isHoliday = () => false) {
  const parts = jstParts(date);
  let day = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  if (minutes < 8 * 60 + 30 || minutes > 22 * 60 || parts.weekday === 'Sun') day = nextWeekday(day);
  while (!isWeekday(day) || isHoliday(day)) day = nextWeekday(day);
  return day;
}

export function sessionExpiry(now = Date.now()) { return new Date(now + 12 * 60 * MINUTE_MS).toISOString(); }

export function normalizeLoginId(value) { return String(value || '').trim(); }
export function validPassword(value) { return typeof value === 'string' && value.length >= 10 && value.length <= 128; }

