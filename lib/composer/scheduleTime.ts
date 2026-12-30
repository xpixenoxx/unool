/**
 * Pure, deterministic local scheduling time helpers for Studio.
 * All comparisons enforce strictly-future scheduling down to the exact second
 * (since scheduled timestamps carry minute precision `YYYY-MM-DDTHH:mm` with
 * seconds/ms zeroed, the earliest valid slot is always the next whole minute).
 */

const LOCAL_DT_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Maximum scheduling horizon: next 2 weeks (14 days ahead from today). */
export const MAX_SCHEDULE_DAYS_AHEAD = 14;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Formats a Date into local `YYYY-MM-DDTHH:mm` without UTC conversion.
 */
export function formatLocalDateTimeValue(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

/**
 * Strictly parses a local `YYYY-MM-DDTHH:mm` string into a local Date
 * with seconds and milliseconds set to 0. Falls back to standard Date parsing
 * for full ISO timestamps. Returns null if invalid.
 */
export function parseLocalDateTimeValue(value: string | null | undefined): Date | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = LOCAL_DT_REGEX.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31 ||
      hour < 0 ||
      hour > 23 ||
      minute < 0 ||
      minute > 59
    ) {
      return null;
    }
    const parsed = new Date(year, month - 1, day, hour, minute, 0, 0);
    if (
      isNaN(parsed.getTime()) ||
      parsed.getFullYear() !== year ||
      parsed.getMonth() !== month - 1 ||
      parsed.getDate() !== day ||
      parsed.getHours() !== hour ||
      parsed.getMinutes() !== minute
    ) {
      return null;
    }
    return parsed;
  }

  const fallback = new Date(trimmed);
  if (isNaN(fallback.getTime())) return null;
  return new Date(
    fallback.getFullYear(),
    fallback.getMonth(),
    fallback.getDate(),
    fallback.getHours(),
    fallback.getMinutes(),
    0,
    0
  );
}

/**
 * Earliest valid whole-minute schedule slot strictly after `now`.
 * Always advances to the next minute (rolling over midnight / month / year at 23:59:xx)
 * so the selected timestamp can never be in the past even by 1 second.
 */
export function getEarliestValidScheduleDate(now: Date): Date {
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    now.getMinutes() + 1,
    0,
    0
  );
}

/**
 * Latest valid whole-minute schedule slot allowed (`today + maxDaysAhead` at 23:59 local time).
 */
export function getLatestValidScheduleDate(
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): Date {
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + maxDaysAhead,
    23,
    59,
    0,
    0
  );
}

/**
 * Returns true iff `day` contains at least one selectable future minute within the allowed window.
 */
export function isDateSelectable(
  day: Date,
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): boolean {
  const earliest = getEarliestValidScheduleDate(now);
  const latest = getLatestValidScheduleDate(now, maxDaysAhead);
  const startOfDay = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    0,
    0,
    0,
    0
  );
  const endOfDay = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    23,
    59,
    0,
    0
  );
  return endOfDay.getTime() >= earliest.getTime() && startOfDay.getTime() <= latest.getTime();
}

/**
 * Returns true iff the month strictly before `viewMonth` contains no selectable days.
 */
export function isMonthBeforeEarliest(viewMonth: Date, now: Date): boolean {
  const lastDayOfPrevMonth = new Date(
    viewMonth.getFullYear(),
    viewMonth.getMonth(),
    0,
    23,
    59,
    0,
    0
  );
  return lastDayOfPrevMonth.getTime() < getEarliestValidScheduleDate(now).getTime();
}

/**
 * Returns true iff the month strictly after `viewMonth` is completely beyond the max scheduling window.
 */
export function isMonthAfterLatest(
  viewMonth: Date,
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): boolean {
  const firstDayOfNextMonth = new Date(
    viewMonth.getFullYear(),
    viewMonth.getMonth() + 1,
    1,
    0,
    0,
    0,
    0
  );
  return firstDayOfNextMonth.getTime() > getLatestValidScheduleDate(now, maxDaysAhead).getTime();
}

/**
 * Returns true iff the given AM/PM period on `day` contains at least one selectable minute.
 */
export function isPeriodSelectable(
  day: Date,
  period: 'AM' | 'PM',
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): boolean {
  const earliest = getEarliestValidScheduleDate(now);
  const latest = getLatestValidScheduleDate(now, maxDaysAhead);
  const startHour = period === 'AM' ? 0 : 12;
  const endHour = period === 'AM' ? 11 : 23;
  const startOfPeriod = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    startHour,
    0,
    0,
    0
  );
  const endOfPeriod = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    endHour,
    59,
    0,
    0
  );
  return endOfPeriod.getTime() >= earliest.getTime() && startOfPeriod.getTime() <= latest.getTime();
}

/**
 * Returns true iff `hour24` (0..23) on `day` contains at least one selectable minute.
 */
export function isHourSelectable(
  day: Date,
  hour24: number,
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): boolean {
  const earliest = getEarliestValidScheduleDate(now);
  const latest = getLatestValidScheduleDate(now, maxDaysAhead);
  const startOfHour = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    hour24,
    0,
    0,
    0
  );
  const endOfHour = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    hour24,
    59,
    0,
    0
  );
  return endOfHour.getTime() >= earliest.getTime() && startOfHour.getTime() <= latest.getTime();
}

/**
 * Returns true iff `day` at `hour24:minute:00` is within `[earliestValid, latestValid]`.
 */
export function isMinuteSelectable(
  day: Date,
  hour24: number,
  minute: number,
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): boolean {
  const earliest = getEarliestValidScheduleDate(now);
  const latest = getLatestValidScheduleDate(now, maxDaysAhead);
  const candidate = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    hour24,
    minute,
    0,
    0
  );
  return candidate.getTime() >= earliest.getTime() && candidate.getTime() <= latest.getTime();
}

/**
 * Clamps any null, invalid, past, or beyond-horizon candidate into `[earliestValid, latestValid]`.
 */
export function clampToFutureSchedule(
  candidate: Date | null,
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): Date {
  const earliest = getEarliestValidScheduleDate(now);
  const latest = getLatestValidScheduleDate(now, maxDaysAhead);
  if (!candidate || isNaN(candidate.getTime())) {
    return earliest;
  }
  const normalized = new Date(
    candidate.getFullYear(),
    candidate.getMonth(),
    candidate.getDate(),
    candidate.getHours(),
    candidate.getMinutes(),
    0,
    0
  );
  if (normalized.getTime() < earliest.getTime()) return earliest;
  if (normalized.getTime() > latest.getTime()) return latest;
  return normalized;
}

/**
 * Combines `day` with a preferred hour/minute and clamps it into the allowed scheduling window.
 */
export function snapTimeForDay(
  day: Date,
  preferredHour24: number,
  preferredMinute: number,
  now: Date,
  maxDaysAhead: number = MAX_SCHEDULE_DAYS_AHEAD
): Date {
  const candidate = new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    preferredHour24,
    preferredMinute,
    0,
    0
  );
  return clampToFutureSchedule(candidate, now, maxDaysAhead);
}

/**
 * Default schedule slot: tomorrow at 09:00 local time.
 */
export function getDefaultScheduleDate(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
}

export interface QuickSchedulePreset {
  id: string;
  label: string;
  date: Date;
}

/**
 * Generates strictly-future one-click scheduling presets tailored to local time.
 */
export function getQuickSchedulePresets(now: Date): QuickSchedulePreset[] {
  const earliest = getEarliestValidScheduleDate(now);
  const presets: QuickSchedulePreset[] = [];

  // In 15 min (rounded up from next whole minute)
  const in15Min = new Date(earliest.getTime() + 15 * 60 * 1000);
  presets.push({ id: 'in-15m', label: 'In 15 min', date: in15Min });

  // In 1 hour
  const in1Hour = new Date(earliest.getTime() + 60 * 60 * 1000);
  presets.push({ id: 'in-1h', label: 'In 1 hour', date: in1Hour });

  // Today 6:00 PM or Tonight 9:00 PM if at least 15m after earliest valid
  const minEveningCutoff = earliest.getTime() + 15 * 60 * 1000;
  const today6pm = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0);
  const tonight9pm = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 21, 0, 0, 0);
  if (today6pm.getTime() >= minEveningCutoff) {
    presets.push({ id: 'today-6pm', label: 'Today 6:00 PM', date: today6pm });
  } else if (tonight9pm.getTime() >= minEveningCutoff) {
    presets.push({ id: 'tonight-9pm', label: 'Tonight 9:00 PM', date: tonight9pm });
  }

  // Tomorrow 9:00 AM
  const tomorrow9am = getDefaultScheduleDate(now);
  presets.push({ id: 'tomorrow-9am', label: 'Tomorrow 9:00 AM', date: tomorrow9am });

  // Next Mon 9:00 AM (or In 3 days · 9:00 AM if tomorrow is already Monday)
  if (tomorrow9am.getDay() === 1) {
    const in3Days9am = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3, 9, 0, 0, 0);
    presets.push({ id: 'in-3d-9am', label: 'In 3 days · 9:00 AM', date: in3Days9am });
  } else {
    const dayOfWeek = now.getDay(); // 0 = Sun, 1 = Mon, ...
    const daysUntilNextMon = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
    const nextMon9am = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + daysUntilNextMon,
      9,
      0,
      0,
      0
    );
    presets.push({ id: 'next-mon-9am', label: 'Next Mon 9:00 AM', date: nextMon9am });
  }

  return presets;
}

/**
 * Formats the countdown from `now` to `target` as a concise human string:
 * `In Xs`, `In Xm Ys`, `In Xh Ym`, or `In Xd Yh`.
 */
export function formatRelativeCountdown(target: Date, now: Date): string {
  const diffSec = Math.max(0, Math.ceil((target.getTime() - now.getTime()) / 1000));
  if (diffSec < 60) {
    return `In ${diffSec}s`;
  }
  const totalMinutes = Math.floor(diffSec / 60);
  const seconds = diffSec % 60;
  if (totalMinutes < 60) {
    return `In ${totalMinutes}m ${seconds}s`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) {
    return `In ${totalHours}h ${minutes}m`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return `In ${days}d ${hours}h`;
}

/**
 * Safely returns the user's local IANA timezone identifier and short display abbreviation.
 */
export function getLocalTimezoneDisplay(now: Date): { iana: string; shortName: string } {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    const iana = resolved.timeZone || 'Local Time';
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZoneName: 'short',
    }).formatToParts(now);
    const shortName = parts.find(p => p.type === 'timeZoneName')?.value || iana;
    return { iana, shortName };
  } catch {
    return { iana: 'Local Time', shortName: 'LOCAL' };
  }
}
