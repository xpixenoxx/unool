import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { UnoolSelect, type UnoolSelectOption } from '../unool-select';

describe('UnoolSelect', () => {
  const baseOptions: UnoolSelectOption[] = [
    { value: '', label: 'All platforms' },
    { value: 'ig', label: 'Instagram', badge: '24 pins' },
    { value: 'li', label: 'LinkedIn', description: 'Professional feed' },
    { value: 'x', label: 'X / Twitter', disabled: true },
  ];

  it('opens and selects options including empty-string values', () => {
    const onChange = vi.fn();
    render(
      <UnoolSelect
        value="ig"
        onValueChange={onChange}
        options={baseOptions}
        aria-label="Platform filter"
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Platform filter' });
    expect(trigger.textContent).toContain('Instagram');

    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeDefined();
    expect(screen.getByText('24 pins')).toBeDefined();
    expect(screen.getByText('Professional feed')).toBeDefined();

    // Selecting disabled option does nothing
    const disabledOpt = screen.getByRole('option', { name: /X \/ Twitter/i });
    fireEvent.click(disabledOpt);
    expect(onChange).not.toHaveBeenCalled();

    // Selecting empty-string option fires cleanly
    fireEvent.click(screen.getByRole('option', { name: 'All platforms' }));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('supports keyboard navigation (ArrowDown, Enter, Escape)', () => {
    const onChange = vi.fn();
    render(
      <UnoolSelect
        value=""
        onValueChange={onChange}
        options={baseOptions}
        aria-label="Keyboard select"
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Keyboard select' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeDefined();

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('ig');

    // Escape closes without firing onChange
    onChange.mockClear();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(screen.getByRole('listbox')).toBeDefined();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('auto-enables search when there are 8 or more options and groups items', () => {
    const manyOptions: UnoolSelectOption[] = [
      { value: 'Asia/Kolkata', label: 'Asia/Kolkata', badge: 'UTC+05:30', group: 'Asia' },
      { value: 'Asia/Singapore', label: 'Asia/Singapore', badge: 'UTC+08:00', group: 'Asia' },
      { value: 'Asia/Tokyo', label: 'Asia/Tokyo', badge: 'UTC+09:00', group: 'Asia' },
      { value: 'Europe/London', label: 'Europe/London', badge: 'UTC+00:00', group: 'Europe' },
      { value: 'Europe/Paris', label: 'Europe/Paris', badge: 'UTC+01:00', group: 'Europe' },
      { value: 'America/New_York', label: 'America/New_York', badge: 'UTC-05:00', group: 'America' },
      { value: 'America/Chicago', label: 'America/Chicago', badge: 'UTC-06:00', group: 'America' },
      { value: 'America/Los_Angeles', label: 'America/Los_Angeles', badge: 'UTC-08:00', group: 'America' },
    ];
    const onChange = vi.fn();
    render(
      <UnoolSelect
        value="Asia/Kolkata"
        onValueChange={onChange}
        options={manyOptions}
        searchPlaceholder="Filter timezones…"
        aria-label="Timezone"
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Timezone' }));
    expect(screen.getByText('Asia')).toBeDefined();
    expect(screen.getByText('America')).toBeDefined();

    const search = screen.getByPlaceholderText('Filter timezones…');
    fireEvent.change(search, { target: { value: 'tokyo' } });
    expect(screen.getByRole('option', { name: /Asia\/Tokyo/i })).toBeDefined();
    expect(screen.queryByRole('option', { name: /Europe\/London/i })).toBeNull();

    fireEvent.change(search, { target: { value: 'zzzzz' } });
    expect(screen.getByText('No matches found')).toBeDefined();
  });

  it('respects disabled state and renders pill & dark variants cleanly', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <UnoolSelect
        value="ig"
        onValueChange={onChange}
        options={baseOptions}
        disabled
        aria-label="Disabled select"
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Disabled select' }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();

    rerender(
      <UnoolSelect
        value="ig"
        onValueChange={onChange}
        options={baseOptions}
        variant="pill"
        aria-label="Pill select"
      />
    );
    expect(screen.getByRole('combobox', { name: 'Pill select' }).className).toContain('rounded-full');

    rerender(
      <UnoolSelect
        value="ig"
        onValueChange={onChange}
        options={baseOptions}
        variant="dark"
        aria-label="Dark select"
      />
    );
    expect(screen.getByRole('combobox', { name: 'Dark select' }).className).toContain('bg-[#251E18]');
  });
});
