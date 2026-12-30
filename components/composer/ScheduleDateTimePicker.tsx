'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  MAX_SCHEDULE_DAYS_AHEAD,
  clampToFutureSchedule,
  formatLocalDateTimeValue,
  formatRelativeCountdown,
  getLocalTimezoneDisplay,
  getQuickSchedulePresets,
  isDateSelectable,
  isHourSelectable,
  isMinuteSelectable,
  isMonthAfterLatest,
  isMonthBeforeEarliest,
  isPeriodSelectable,
  parseLocalDateTimeValue,
  snapTimeForDay,
} from '@/lib/composer/scheduleTime';

export interface ScheduleDateTimePickerProps {
  value: string;
  onChange: (nextValue: string) => void;
  /** Maximum number of days ahead allowed for scheduling (defaults to 14 days / 2 weeks). */
  maxDaysAhead?: number;
  /** Optional fixed clock reference (primarily for deterministic testing). */
  now?: Date;
}

const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;
const HOURS_12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => i);

function toHour24(hour12: number, period: 'AM' | 'PM'): number {
  if (period === 'AM') return hour12 === 12 ? 0 : hour12;
  return hour12 === 12 ? 12 : hour12 + 12;
}

function toHour12(hour24: number): { hour12: number; period: 'AM' | 'PM' } {
  const period: 'AM' | 'PM' = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return { hour12, period };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function ScheduleDateTimePicker({
  value,
  onChange,
  maxDaysAhead = MAX_SCHEDULE_DAYS_AHEAD,
  now: controlledNow,
}: ScheduleDateTimePickerProps) {
  const [liveNow, setLiveNow] = useState<Date>(() => controlledNow ?? new Date());
  const effectiveNow = controlledNow ?? liveNow;

  // Tick every second when running live so countdown, clock, and disabled past slots never lag
  useEffect(() => {
    if (controlledNow) return;
    setLiveNow(new Date());
    const id = window.setInterval(() => {
      setLiveNow(new Date());
    }, 1000);
    return () => window.clearInterval(id);
  }, [controlledNow]);

  const parsedValue = useMemo(() => parseLocalDateTimeValue(value), [value]);
  const selectedDate = useMemo(
    () => clampToFutureSchedule(parsedValue, effectiveNow, maxDaysAhead),
    [parsedValue, effectiveNow, maxDaysAhead]
  );

  // Auto-clamp invalid or past values forward immediately so a past timestamp never sits in state
  useEffect(() => {
    const formatted = formatLocalDateTimeValue(selectedDate);
    if (formatted !== value) {
      onChange(formatted);
    }
  }, [selectedDate, value, onChange]);

  const [viewMonth, setViewMonth] = useState<Date>(() => startOfMonth(selectedDate));
  const [clockFormat, setClockFormat] = useState<'12h' | '24h'>('12h');

  const activeHourRef = useRef<HTMLButtonElement | null>(null);
  const activeMinuteRef = useRef<HTMLButtonElement | null>(null);

  const selectedHour24 = selectedDate.getHours();
  const selectedMinute = selectedDate.getMinutes();
  const { hour12: selectedHour12, period: selectedPeriod } = toHour12(selectedHour24);

  // Keep selected hour/minute gently centered in view
  useEffect(() => {
    activeHourRef.current?.scrollIntoView?.({ block: 'center' });
  }, [selectedHour24, clockFormat]);

  useEffect(() => {
    activeMinuteRef.current?.scrollIntoView?.({ block: 'center' });
  }, [selectedMinute]);

  const tz = useMemo(() => getLocalTimezoneDisplay(effectiveNow), [effectiveNow]);
  const presets = useMemo(() => getQuickSchedulePresets(effectiveNow), [effectiveNow]);
  const countdown = useMemo(
    () => formatRelativeCountdown(selectedDate, effectiveNow),
    [selectedDate, effectiveNow]
  );

  const calendarDays = useMemo(() => {
    const monthStart = startOfMonth(viewMonth);
    const monthEnd = endOfMonth(viewMonth);
    const gridStart = startOfWeek(monthStart, { weekStartsOn: 0 });
    const gridEnd = endOfWeek(monthEnd, { weekStartsOn: 0 });
    return eachDayOfInterval({ start: gridStart, end: gridEnd });
  }, [viewMonth]);

  const prevMonthDisabled = isMonthBeforeEarliest(viewMonth, effectiveNow);
  const nextMonthDisabled = isMonthAfterLatest(viewMonth, effectiveNow, maxDaysAhead);
  const isViewingCurrentMonth = isSameMonth(viewMonth, effectiveNow);

  const amSelectable = isPeriodSelectable(selectedDate, 'AM', effectiveNow, maxDaysAhead);
  const pmSelectable = isPeriodSelectable(selectedDate, 'PM', effectiveNow, maxDaysAhead);

  const commitDate = (next: Date) => {
    const clamped = clampToFutureSchedule(next, effectiveNow, maxDaysAhead);
    onChange(formatLocalDateTimeValue(clamped));
    if (!isSameMonth(clamped, viewMonth)) {
      setViewMonth(startOfMonth(clamped));
    }
  };

  const handleSelectDay = (day: Date) => {
    if (!isDateSelectable(day, effectiveNow, maxDaysAhead)) return;
    const next = snapTimeForDay(day, selectedHour24, selectedMinute, effectiveNow, maxDaysAhead);
    commitDate(next);
  };

  const handleSelectPeriod = (nextPeriod: 'AM' | 'PM') => {
    if (!isPeriodSelectable(selectedDate, nextPeriod, effectiveNow, maxDaysAhead)) return;
    let candidateHour24 = toHour24(selectedHour12, nextPeriod);
    // If that exact hour is out of range, pick first valid hour in period
    if (!isHourSelectable(selectedDate, candidateHour24, effectiveNow, maxDaysAhead)) {
      const hoursInPeriod = nextPeriod === 'AM' ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
      const firstValid = hoursInPeriod.find(h => isHourSelectable(selectedDate, h, effectiveNow, maxDaysAhead));
      if (firstValid === undefined) return;
      candidateHour24 = firstValid;
    }
    const next = snapTimeForDay(selectedDate, candidateHour24, selectedMinute, effectiveNow, maxDaysAhead);
    commitDate(next);
  };

  const handleSelectHour24 = (hour24: number) => {
    if (!isHourSelectable(selectedDate, hour24, effectiveNow, maxDaysAhead)) return;
    const next = snapTimeForDay(selectedDate, hour24, selectedMinute, effectiveNow, maxDaysAhead);
    commitDate(next);
  };

  const handleSelectMinute = (minute: number) => {
    if (!isMinuteSelectable(selectedDate, selectedHour24, minute, effectiveNow, maxDaysAhead)) return;
    const next = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth(),
      selectedDate.getDate(),
      selectedHour24,
      minute,
      0,
      0
    );
    commitDate(next);
  };

  const selectedValueFormatted = formatLocalDateTimeValue(selectedDate);
  const formattedSelectionHeadline =
    clockFormat === '12h'
      ? `${format(selectedDate, 'EEE, MMM d, yyyy')} · ${format(selectedDate, 'h:mm a')}`
      : `${format(selectedDate, 'EEE, MMM d, yyyy')} · ${format(selectedDate, 'HH:mm')}`;
  const formattedLiveNow =
    clockFormat === '12h'
      ? format(effectiveNow, 'h:mm:ss a')
      : format(effectiveNow, 'HH:mm:ss');

  return (
    <div className="space-y-3.5" data-testid="schedule-datetime-picker">
      {/* Top Selected Summary & Live Local Clock Banner */}
      <div className="rounded-2xl border border-[#EADBBD] bg-gradient-to-br from-[#FAF6EE] to-[#FFFDF9] px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-bold text-[#1C1611] tabular-nums truncate">
            {formattedSelectionHeadline}
          </p>
          <p className="text-[11px] font-medium text-[#7A6B5D] tabular-nums truncate">
            {tz.iana} ({tz.shortName}) · Now {formattedLiveNow}
          </p>
        </div>
        <span
          className="inline-flex items-center px-3 py-1 rounded-full bg-[#1C1611] text-[#FAF6EE] text-[11px] font-semibold tabular-nums shrink-0 shadow-2xs"
          aria-live="polite"
        >
          {countdown}
        </span>
      </div>

      {/* Quick Presets Row */}
      <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Quick schedule presets">
        {presets.map((preset) => {
          const isActive = formatLocalDateTimeValue(preset.date) === selectedValueFormatted;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => commitDate(preset.date)}
              className={cn(
                'px-3 py-1.5 rounded-full text-[11px] font-semibold border transition-all cursor-pointer whitespace-nowrap',
                isActive
                  ? 'bg-[#1C1611] text-white border-[#1C1611] shadow-2xs'
                  : 'bg-white text-[#4A3B2E] border-[#E8DEC8] hover:border-[#C4A265] hover:bg-[#FAF6EE]'
              )}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Inline 2-Column Cockpit: Custom Month Calendar + Precision Time Picker */}
      <div className="grid grid-cols-1 sm:grid-cols-[1.15fr_1fr] gap-3.5 items-stretch">
        {/* Left — Custom Month Calendar */}
        <div className="rounded-2xl border border-[#EADBBD] bg-white p-3.5 flex flex-col justify-between">
          <div>
            {/* Month Header */}
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-sm font-bold text-[#1C1611] tracking-tight pl-1">
                {format(viewMonth, 'MMMM yyyy')}
              </span>
              <div className="flex items-center gap-1">
                {!isViewingCurrentMonth && (
                  <button
                    type="button"
                    onClick={() => setViewMonth(startOfMonth(effectiveNow))}
                    className="px-2 py-1 rounded-lg text-[11px] font-semibold text-[#8B6A32] hover:bg-[#FAF6EE] transition-colors cursor-pointer mr-0.5"
                  >
                    Today
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Previous month"
                  disabled={prevMonthDisabled}
                  onClick={() => !prevMonthDisabled && setViewMonth(prev => addMonths(prev, -1))}
                  className={cn(
                    'w-7 h-7 rounded-lg border flex items-center justify-center transition-colors',
                    prevMonthDisabled
                      ? 'border-[#F0E9DC] text-[#CFC4B2] bg-[#FAF8F5] cursor-not-allowed'
                      : 'border-[#E8DEC8] text-[#231C16] bg-white hover:bg-[#FAF6EE] hover:border-[#C4A265] cursor-pointer'
                  )}
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Next month"
                  disabled={nextMonthDisabled}
                  onClick={() => !nextMonthDisabled && setViewMonth(prev => addMonths(prev, 1))}
                  className={cn(
                    'w-7 h-7 rounded-lg border flex items-center justify-center transition-colors',
                    nextMonthDisabled
                      ? 'border-[#F0E9DC] text-[#CFC4B2] bg-[#FAF8F5] cursor-not-allowed'
                      : 'border-[#E8DEC8] text-[#231C16] bg-white hover:bg-[#FAF6EE] hover:border-[#C4A265] cursor-pointer'
                  )}
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Weekday Row */}
            <div className="grid grid-cols-7 gap-1 mb-1">
              {WEEKDAY_LABELS.map((label) => (
                <div
                  key={label}
                  className="text-center text-[10px] font-bold uppercase tracking-wider text-[#9B8B7A] py-1"
                >
                  {label}
                </div>
              ))}
            </div>

            {/* Day Grid */}
            <div className="grid grid-cols-7 gap-1" role="grid" aria-label={format(viewMonth, 'MMMM yyyy')}>
              {calendarDays.map((day) => {
                const inCurrentMonth = isSameMonth(day, viewMonth);
                const selectable = isDateSelectable(day, effectiveNow, maxDaysAhead);
                const isSelected = isSameDay(day, selectedDate);
                const isToday = isSameDay(day, effectiveNow);

                return (
                  <button
                    key={format(day, 'yyyy-MM-dd')}
                    type="button"
                    disabled={!selectable}
                    aria-disabled={!selectable}
                    aria-selected={isSelected}
                    aria-label={`${format(day, 'EEEE, MMMM d, yyyy')}${isToday ? ' (Today)' : ''}`}
                    onClick={() => handleSelectDay(day)}
                    className={cn(
                      'relative h-8 w-full rounded-lg text-xs font-medium tabular-nums flex items-center justify-center transition-all',
                      !selectable
                        ? 'text-[#CFC4B2] line-through decoration-[#DFD5C5] cursor-not-allowed opacity-60'
                        : isSelected
                        ? 'bg-[#1C1611] text-white font-bold shadow-xs cursor-pointer'
                        : isToday
                        ? 'bg-[#FAF6EE] text-[#1C1611] font-bold ring-1 ring-inset ring-[#C4A265] hover:bg-[#F3E9D4] cursor-pointer'
                        : inCurrentMonth
                        ? 'text-[#231C16] hover:bg-[#FAF6EE] hover:text-[#1C1611] cursor-pointer'
                        : 'text-[#9B8B7A] hover:bg-[#FAF6EE] hover:text-[#231C16] cursor-pointer'
                    )}
                  >
                    <span>{format(day, 'd')}</span>
                    {isToday && !isSelected && (
                      <span
                        className="absolute bottom-1 w-1 h-1 rounded-full bg-[#C4A265]"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-[10px] text-[#8E7D6B] mt-2.5 pt-2 border-t border-[#F2EADE] flex items-center justify-between">
            <span>Next {maxDaysAhead} days · Past locked</span>
            <span className="font-semibold text-[#6B5744]">Local time</span>
          </p>
        </div>

        {/* Right — Precision Time Picker */}
        <div className="rounded-2xl border border-[#EADBBD] bg-[#FAF6EE]/65 p-3.5 flex flex-col">
          {/* Header + 12h/24h Toggle */}
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#6B5744]">
              Select Time
            </span>
            <div
              className="inline-flex rounded-lg border border-[#E3D5BC] bg-white p-0.5"
              role="group"
              aria-label="Clock format"
            >
              <button
                type="button"
                aria-pressed={clockFormat === '12h'}
                onClick={() => setClockFormat('12h')}
                className={cn(
                  'px-2 py-0.5 rounded-md text-[10px] font-bold transition-colors cursor-pointer',
                  clockFormat === '12h' ? 'bg-[#1C1611] text-white' : 'text-[#7A6B5D] hover:text-[#1C1611]'
                )}
              >
                12h
              </button>
              <button
                type="button"
                aria-pressed={clockFormat === '24h'}
                onClick={() => setClockFormat('24h')}
                className={cn(
                  'px-2 py-0.5 rounded-md text-[10px] font-bold transition-colors cursor-pointer',
                  clockFormat === '24h' ? 'bg-[#1C1611] text-white' : 'text-[#7A6B5D] hover:text-[#1C1611]'
                )}
              >
                24h
              </button>
            </div>
          </div>

          {/* AM / PM Period Toggle in 12h mode */}
          {clockFormat === '12h' && (
            <div className="grid grid-cols-2 gap-1.5 mb-2.5" role="group" aria-label="Time period">
              {(['AM', 'PM'] as const).map((period) => {
                const selectable = period === 'AM' ? amSelectable : pmSelectable;
                const isActive = selectedPeriod === period;
                return (
                  <button
                    key={period}
                    type="button"
                    disabled={!selectable}
                    aria-disabled={!selectable}
                    aria-pressed={isActive}
                    onClick={() => handleSelectPeriod(period)}
                    className={cn(
                      'py-1.5 rounded-xl text-xs font-bold border transition-all',
                      !selectable
                        ? 'bg-[#F5EFE4] text-[#C8BBA7] border-[#EAE1D0] opacity-50 cursor-not-allowed line-through'
                        : isActive
                        ? 'bg-[#1C1611] text-white border-[#1C1611] shadow-2xs cursor-pointer'
                        : 'bg-white text-[#4A3B2E] border-[#E3D5BC] hover:border-[#C4A265] cursor-pointer'
                    )}
                  >
                    {period}
                  </button>
                );
              })}
            </div>
          )}

          {/* Dual Scrollable Columns: Hour + Minute */}
          <div className="grid grid-cols-2 gap-2 flex-1 min-h-0">
            {/* Hour Column */}
            <div className="flex flex-col min-h-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#9B8B7A] text-center mb-1">
                Hour
              </span>
              <div
                className={cn(
                  'overflow-y-auto rounded-xl border border-[#E8DEC8] bg-white px-1.5 py-1 space-y-0.5',
                  clockFormat === '12h' ? 'max-h-[168px]' : 'max-h-[208px]'
                )}
                role="listbox"
                aria-label="Hour"
              >
                {(clockFormat === '12h' ? HOURS_12 : HOURS_24).map((h) => {
                  const hour24 = clockFormat === '12h' ? toHour24(h, selectedPeriod) : h;
                  const selectable = isHourSelectable(selectedDate, hour24, effectiveNow, maxDaysAhead);
                  const isActive = hour24 === selectedHour24;
                  const label = clockFormat === '12h' ? String(h) : pad2(h);
                  const ariaLabel =
                    clockFormat === '12h' ? `Hour ${h} ${selectedPeriod}` : `Hour ${pad2(h)}`;

                  return (
                    <button
                      key={`${clockFormat}-h-${h}`}
                      ref={isActive ? activeHourRef : null}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      aria-disabled={!selectable}
                      aria-label={ariaLabel}
                      disabled={!selectable}
                      onClick={() => handleSelectHour24(hour24)}
                      className={cn(
                        'w-full py-1.5 rounded-lg text-xs tabular-nums transition-colors text-center',
                        !selectable
                          ? 'text-[#CFC4B2] opacity-35 cursor-not-allowed line-through'
                          : isActive
                          ? 'bg-[#1C1611] text-white font-bold shadow-2xs cursor-pointer'
                          : 'text-[#231C16] font-medium hover:bg-[#FAF6EE] cursor-pointer'
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Minute Column */}
            <div className="flex flex-col min-h-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#9B8B7A] text-center mb-1">
                Min
              </span>
              <div
                className={cn(
                  'overflow-y-auto rounded-xl border border-[#E8DEC8] bg-white px-1.5 py-1 space-y-0.5',
                  clockFormat === '12h' ? 'max-h-[168px]' : 'max-h-[208px]'
                )}
                role="listbox"
                aria-label="Minute"
              >
                {MINUTES_60.map((m) => {
                  const selectable = isMinuteSelectable(selectedDate, selectedHour24, m, effectiveNow, maxDaysAhead);
                  const isActive = m === selectedMinute;
                  const isQuarter = m % 15 === 0;
                  const label = pad2(m);

                  return (
                    <button
                      key={`m-${m}`}
                      ref={isActive ? activeMinuteRef : null}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      aria-disabled={!selectable}
                      aria-label={`Minute ${label}`}
                      disabled={!selectable}
                      onClick={() => handleSelectMinute(m)}
                      className={cn(
                        'w-full py-1.5 rounded-lg text-xs tabular-nums transition-colors text-center',
                        !selectable
                          ? 'text-[#CFC4B2] opacity-35 cursor-not-allowed line-through'
                          : isActive
                          ? 'bg-[#1C1611] text-white font-bold shadow-2xs cursor-pointer'
                          : isQuarter
                          ? 'text-[#1C1611] font-semibold hover:bg-[#FAF6EE] cursor-pointer'
                          : 'text-[#4A3B2E] font-normal hover:bg-[#FAF6EE] cursor-pointer'
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
