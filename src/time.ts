export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
  dateStr: string;
  timeStr: string;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

export function parseTimezoneOffset(timezone: string): number | null {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(timezone);
  if (!m) return null;
  const hours = Number(m[2]);
  const minutes = Number(m[3]);
  if (hours > 14 || minutes > 59) return null;
  if (hours === 14 && minutes > 0) return null;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (hours * 60 + minutes);
}

export function isValidDateString(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function parseTimestamp(value: string): Date | null {
  const m = TIMESTAMP_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (!isValidDateString(`${m[1]}-${m[2]}-${m[3]}`)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const offset = m[8];
  if (offset !== 'Z') {
    const oh = Number(offset.slice(1, 3));
    const om = Number(offset.slice(4, 6));
    if (oh > 14 || om > 59 || (oh === 14 && om > 0)) return null;
  }
  const ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  // Date.parse is lenient in some engines; verify the calendar components too.
  const check = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second, ms),
  );
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return new Date(timestamp);
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function localDateTimeToInstant(
  dateStr: string,
  timeStr: string,
  offsetMinutes: number,
): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm, ss = 0] = timeStr.split(':').map(Number);
  return new Date(
    Date.UTC(y, m - 1, d, hh, mm, ss) - offsetMinutes * 60_000,
  );
}

export function cutoffInstant(morningDate: string, offsetMinutes: number): Date {
  return localDateTimeToInstant(morningDate, '07:00:00', offsetMinutes);
}

export function shiftStartInstant(
  morningDate: string,
  offsetMinutes: number,
): Date {
  return localDateTimeToInstant(
    addDays(morningDate, -1),
    '23:00:00',
    offsetMinutes,
  );
}

export function hotelLocalParts(
  instant: Date,
  offsetMinutes: number,
): LocalParts {
  const shifted = new Date(instant.getTime() + offsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: shifted.getUTCDay(),
    dateStr: `${year}-${pad(month)}-${pad(day)}`,
    timeStr: `${pad(hour)}:${pad(minute)}:${pad(second)}`,
  };
}

export function isInShift(
  instant: Date,
  morningDate: string,
  offsetMinutes: number,
): boolean {
  const t = instant.getTime();
  return (
    t >= shiftStartInstant(morningDate, offsetMinutes).getTime() &&
    t <= cutoffInstant(morningDate, offsetMinutes).getTime()
  );
}

export function inferMorningForEvent(
  instant: Date,
  offsetMinutes: number,
): string {
  const parts = hotelLocalParts(instant, offsetMinutes);
  if (parts.hour >= 23) return addDays(parts.dateStr, 1);
  return parts.dateStr;
}

export function formatOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}
