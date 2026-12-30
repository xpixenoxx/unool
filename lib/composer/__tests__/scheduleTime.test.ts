import { describe, it, expect } from 'vitest';
import {
  MAX_SCHEDULE_DAYS_AHEAD,
  clampToFutureSchedule,
  formatLocalDateTimeValue,
  formatRelativeCountdown,
  getDefaultScheduleDate,
  getEarliestValidScheduleDate,
  getLatestValidScheduleDate,
  getQuickSchedulePresets,
  isDateSelectable,
  isHourSelectable,
  isMinuteSelectable,
  isMonthAfterLatest,
  isMonthBeforeEarliest,
  isPeriodSelectable,
  parseLocalDateTimeValue,
  snapTimeForDay,
} from '../scheduleTime';

describe('scheduleTime helpers', () => {
  it('formats and parses local datetime values without UTC shift', () => {
    const dt = new Date(2026, 11, 31, 9, 5, 42, 999);
    const formatted = formatLocalDateTimeValue(dt);
    expect(formatted).toBe('2026-12-31T09:05');

    const parsed = parseLocalDateTimeValue(formatted);
    expect(parsed).not.toBeNull();
    expect(parsed!.getFullYear()).toBe(2026);
    expect(parsed!.getMonth()).toBe(11);
    expect(parsed!.getDate()).toBe(31);
    expect(parsed!.getHours()).toBe(9);
    expect(parsed!.getMinutes()).toBe(5);
    expect(parsed!.getSeconds()).toBe(0);
    expect(parsed!.getMilliseconds()).toBe(0);
  });

  it('rejects invalid local datetime strings', () => {
    expect(parseLocalDateTimeValue('')).toBeNull();
    expect(parseLocalDateTimeValue('not-a-date')).toBeNull();
    expect(parseLocalDateTimeValue('2026-02-31T09:00')).toBeNull();
    expect(parseLocalDateTimeValue('2026-12-30T24:00')).toBeNull();
  });

  it('computes exact next-minute earliest valid slot across second boundaries', () => {
    const atZero = new Date(2026, 11, 30, 12, 43, 0, 0);
    const atOne = new Date(2026, 11, 30, 12, 43, 1, 0);
    const at59 = new Date(2026, 11, 30, 12, 43, 59, 999);

    expect(formatLocalDateTimeValue(getEarliestValidScheduleDate(atZero))).toBe('2026-12-30T12:44');
    expect(formatLocalDateTimeValue(getEarliestValidScheduleDate(atOne))).toBe('2026-12-30T12:44');
    expect(formatLocalDateTimeValue(getEarliestValidScheduleDate(at59))).toBe('2026-12-30T12:44');

    // Rolls over to next day at 23:59:01
    const endOfDay = new Date(2026, 11, 30, 23, 59, 1, 0);
    expect(formatLocalDateTimeValue(getEarliestValidScheduleDate(endOfDay))).toBe('2026-12-31T00:00');

    // Rolls over year on Dec 31 at 23:59:01
    const endOfYear = new Date(2026, 11, 31, 23, 59, 1, 0);
    expect(formatLocalDateTimeValue(getEarliestValidScheduleDate(endOfYear))).toBe('2027-01-01T00:00');
  });

  it('blocks past dates, months, AM/PM periods, hours, and minutes', () => {
    const now = new Date(2026, 11, 30, 12, 43, 8, 0);
    const yesterday = new Date(2026, 11, 29);
    const today = new Date(2026, 11, 30);
    const tomorrow = new Date(2026, 11, 31);

    expect(isDateSelectable(yesterday, now)).toBe(false);
    expect(isDateSelectable(today, now)).toBe(true);
    expect(isDateSelectable(tomorrow, now)).toBe(true);

    // At 23:59:01, today has zero selectable minutes left
    const lateNight = new Date(2026, 11, 30, 23, 59, 1, 0);
    expect(isDateSelectable(today, lateNight)).toBe(false);
    expect(isDateSelectable(tomorrow, lateNight)).toBe(true);

    expect(isMonthBeforeEarliest(new Date(2026, 11, 1), now)).toBe(true);
    expect(isMonthBeforeEarliest(new Date(2027, 0, 1), now)).toBe(false);

    // AM/PM checks
    expect(isPeriodSelectable(today, 'AM', now)).toBe(false);
    expect(isPeriodSelectable(today, 'PM', now)).toBe(true);
    expect(isPeriodSelectable(tomorrow, 'AM', now)).toBe(true);

    // Hour checks
    expect(isHourSelectable(today, 11, now)).toBe(false);
    expect(isHourSelectable(today, 12, now)).toBe(true);
    expect(isHourSelectable(today, 13, now)).toBe(true);

    // Minute checks on current hour
    expect(isMinuteSelectable(today, 12, 42, now)).toBe(false);
    expect(isMinuteSelectable(today, 12, 43, now)).toBe(false);
    expect(isMinuteSelectable(today, 12, 44, now)).toBe(true);
    expect(isMinuteSelectable(today, 13, 0, now)).toBe(true);
  });

  it('clamps past or null candidates forward and snaps time when switching to today', () => {
    const now = new Date(2026, 11, 30, 12, 43, 8, 0);
    const past = new Date(2026, 11, 30, 9, 0, 0, 0);
    const sameMinute = new Date(2026, 11, 30, 12, 43, 59, 0);
    const future = new Date(2026, 11, 31, 15, 30, 45, 0);

    expect(formatLocalDateTimeValue(clampToFutureSchedule(null, now))).toBe('2026-12-30T12:44');
    expect(formatLocalDateTimeValue(clampToFutureSchedule(past, now))).toBe('2026-12-30T12:44');
    expect(formatLocalDateTimeValue(clampToFutureSchedule(sameMinute, now))).toBe('2026-12-30T12:44');
    expect(formatLocalDateTimeValue(clampToFutureSchedule(future, now))).toBe('2026-12-31T15:30');

    expect(formatLocalDateTimeValue(snapTimeForDay(new Date(2026, 11, 30), 9, 0, now))).toBe('2026-12-30T12:44');
    expect(formatLocalDateTimeValue(snapTimeForDay(new Date(2026, 11, 31), 9, 0, now))).toBe('2026-12-31T09:00');
  });

  it('defaults to tomorrow at 09:00 local time and returns strictly-future presets', () => {
    const now = new Date(2026, 11, 30, 12, 43, 8, 0); // Wed Dec 30, 2026
    expect(formatLocalDateTimeValue(getDefaultScheduleDate(now))).toBe('2026-12-31T09:00');

    const presets = getQuickSchedulePresets(now);
    const earliest = getEarliestValidScheduleDate(now).getTime();
    expect(presets.length).toBeGreaterThanOrEqual(4);
    for (const preset of presets) {
      expect(preset.date.getTime()).toBeGreaterThanOrEqual(earliest);
    }
    expect(presets.some(p => p.label === 'Today 6:00 PM')).toBe(true);
    expect(presets.some(p => p.label === 'Tomorrow 9:00 AM')).toBe(true);
    expect(presets.some(p => p.label === 'Next Mon 9:00 AM')).toBe(true);

    // Sunday evening avoids duplicating "Tomorrow 9:00 AM" and "Next Mon 9:00 AM"
    const sundayNight = new Date(2026, 11, 27, 22, 0, 0, 0);
    const sunPresets = getQuickSchedulePresets(sundayNight);
    expect(sunPresets.some(p => p.label === 'Today 6:00 PM')).toBe(false);
    expect(sunPresets.some(p => p.label === 'Tonight 9:00 PM')).toBe(false);
    expect(sunPresets.some(p => p.label === 'Next Mon 9:00 AM')).toBe(false);
    expect(sunPresets.some(p => p.label === 'In 3 days · 9:00 AM')).toBe(true);
  });

  it('enforces the 14-day (2-week) maximum scheduling window', () => {
    expect(MAX_SCHEDULE_DAYS_AHEAD).toBe(14);
    const now = new Date(2026, 11, 30, 12, 43, 8, 0);
    const latest = getLatestValidScheduleDate(now);
    expect(formatLocalDateTimeValue(latest)).toBe('2027-01-13T23:59');

    // Day +14 selectable, Day +15 blocked
    expect(isDateSelectable(new Date(2027, 0, 13), now)).toBe(true);
    expect(isDateSelectable(new Date(2027, 0, 14), now)).toBe(false);

    // Month upper-bound navigation checks
    expect(isMonthAfterLatest(new Date(2026, 11, 1), now)).toBe(false); // Dec 2026 -> can view Jan 2027
    expect(isMonthAfterLatest(new Date(2027, 0, 1), now)).toBe(true);   // Jan 2027 -> cannot view Feb 2027
    expect(isMonthAfterLatest(new Date(2027, 0, 1), new Date(2027, 0, 1, 9, 0, 0))).toBe(true);

    // Clamping dates past +14 days clamps back to latest valid slot
    const tooFar = new Date(2027, 0, 20, 10, 0, 0);
    expect(formatLocalDateTimeValue(clampToFutureSchedule(tooFar, now))).toBe('2027-01-13T23:59');
  });

  it('formats relative countdown strings clearly', () => {
    const now = new Date(2026, 11, 30, 12, 43, 8, 0);
    expect(formatRelativeCountdown(new Date(2026, 11, 30, 12, 43, 40, 0), now)).toBe('In 32s');
    expect(formatRelativeCountdown(new Date(2026, 11, 30, 12, 58, 0, 0), now)).toBe('In 14m 52s');
    expect(formatRelativeCountdown(new Date(2026, 11, 30, 15, 0, 0, 0), now)).toBe('In 2h 16m');
    expect(formatRelativeCountdown(new Date(2027, 0, 1, 14, 0, 0, 0), now)).toBe('In 2d 1h');
  });
});
