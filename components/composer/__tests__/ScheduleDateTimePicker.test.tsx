import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ScheduleDateTimePicker } from '../ScheduleDateTimePicker';

describe('ScheduleDateTimePicker', () => {
  const fixedNow = new Date(2026, 11, 30, 12, 43, 8, 0); // Wed Dec 30, 2026 12:43:08 PM

  it('renders an inline bespoke calendar with zero native datetime-local inputs', () => {
    const onChange = vi.fn();
    const { container } = render(
      <ScheduleDateTimePicker value="2026-12-31T09:00" onChange={onChange} now={fixedNow} />
    );

    expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
    expect(screen.getByTestId('schedule-datetime-picker')).toBeDefined();
    expect(screen.getByText('December 2026')).toBeDefined();
    expect(screen.getByText(/Thu, Dec 31, 2026 · 9:00 AM/)).toBeDefined();
  });

  it('disables previous month and all past days on the current month', () => {
    const onChange = vi.fn();
    render(
      <ScheduleDateTimePicker value="2026-12-31T09:00" onChange={onChange} now={fixedNow} />
    );

    const prevMonthBtn = screen.getByRole('button', { name: 'Previous month' }) as HTMLButtonElement;
    expect(prevMonthBtn.disabled).toBe(true);

    const dec29 = screen.getByRole('button', { name: /December 29, 2026/i }) as HTMLButtonElement;
    expect(dec29.disabled).toBe(true);
    fireEvent.click(dec29);
    expect(onChange).not.toHaveBeenCalled();

    const dec30 = screen.getByRole('button', { name: /December 30, 2026/i }) as HTMLButtonElement;
    expect(dec30.disabled).toBe(false);
  });

  it('disables AM and past minutes on Today down to the exact minute boundary', () => {
    const onChange = vi.fn();
    render(
      <ScheduleDateTimePicker value="2026-12-30T12:44" onChange={onChange} now={fixedNow} />
    );

    const amBtn = screen.getByRole('button', { name: 'AM' }) as HTMLButtonElement;
    const pmBtn = screen.getByRole('button', { name: 'PM' }) as HTMLButtonElement;
    expect(amBtn.disabled).toBe(true);
    expect(pmBtn.disabled).toBe(false);

    const hour11 = screen.getByRole('option', { name: 'Hour 11 PM' }) as HTMLButtonElement;
    expect(hour11.disabled).toBe(false);
    const hour12 = screen.getByRole('option', { name: 'Hour 12 PM' }) as HTMLButtonElement;
    expect(hour12.disabled).toBe(false);
    const hour1 = screen.getByRole('option', { name: 'Hour 1 PM' }) as HTMLButtonElement;
    expect(hour1.disabled).toBe(false);

    const min00 = screen.getByRole('option', { name: 'Minute 00' }) as HTMLButtonElement;
    const min43 = screen.getByRole('option', { name: 'Minute 43' }) as HTMLButtonElement;
    const min44 = screen.getByRole('option', { name: 'Minute 44' }) as HTMLButtonElement;
    expect(min00.disabled).toBe(true);
    expect(min43.disabled).toBe(true);
    expect(min44.disabled).toBe(false);

    const min45 = screen.getByRole('option', { name: 'Minute 45' }) as HTMLButtonElement;
    fireEvent.click(min45);
    expect(onChange).toHaveBeenCalledWith('2026-12-30T12:45');
  });

  it('auto-clamps a past initial value forward to the earliest valid future minute', () => {
    const onChange = vi.fn();
    render(
      <ScheduleDateTimePicker value="2026-12-30T09:00" onChange={onChange} now={fixedNow} />
    );

    expect(onChange).toHaveBeenCalledWith('2026-12-30T12:44');
  });

  it('applies quick presets and supports switching between 12h and 24h formats', () => {
    const onChange = vi.fn();
    render(
      <ScheduleDateTimePicker value="2026-12-31T09:00" onChange={onChange} now={fixedNow} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Today 6:00 PM' }));
    expect(onChange).toHaveBeenCalledWith('2026-12-30T18:00');

    fireEvent.click(screen.getByRole('button', { name: '24h' }));
    expect(screen.getByText(/Thu, Dec 31, 2026 · 09:00/)).toBeDefined();
    expect(screen.getByRole('option', { name: 'Hour 00' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Hour 23' })).toBeDefined();
  });

  it('locks dates beyond the next 14 days and disables Next month past the window', () => {
    const onChange = vi.fn();
    render(
      <ScheduleDateTimePicker value="2026-12-31T09:00" onChange={onChange} now={fixedNow} />
    );

    const nextMonthBtn = screen.getByRole('button', { name: 'Next month' }) as HTMLButtonElement;
    expect(nextMonthBtn.disabled).toBe(false);

    // Move to January 2027 (contains Jan 1–13 within the 14-day window)
    fireEvent.click(nextMonthBtn);
    expect(screen.getByText('January 2027')).toBeDefined();

    // Cannot navigate further into February 2027
    expect((screen.getByRole('button', { name: 'Next month' }) as HTMLButtonElement).disabled).toBe(true);

    // Jan 13 is selectable; Jan 14 is disabled and does not call onChange
    const jan13 = screen.getByRole('button', { name: /January 13, 2027/i }) as HTMLButtonElement;
    const jan14 = screen.getByRole('button', { name: /January 14, 2027/i }) as HTMLButtonElement;
    expect(jan13.disabled).toBe(false);
    expect(jan14.disabled).toBe(true);

    fireEvent.click(jan14);
    expect(onChange).not.toHaveBeenCalled();
  });
});
