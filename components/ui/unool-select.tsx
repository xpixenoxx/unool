'use client';

import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface UnoolSelectOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
  group?: string;
  disabled?: boolean;
}

export interface UnoolSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: UnoolSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  variant?: 'default' | 'pill' | 'dark';
  size?: 'xs' | 'sm' | 'md';
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyMessage?: string;
  id?: string;
  name?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'data-testid'?: string;
  className?: string;
  menuClassName?: string;
  align?: 'start' | 'end';
  required?: boolean;
}

interface MenuPosition {
  portalTarget: HTMLElement;
  position: 'fixed' | 'absolute';
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  zIndex: number;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-7 px-2.5 text-[11px] gap-1.5',
  sm: 'h-8 px-3 text-xs gap-2',
  md: 'h-10 px-3.5 text-sm gap-2',
};

const PILL_SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-7 px-2.5 text-[11px] gap-1',
  sm: 'h-8 px-3.5 text-xs gap-1.5',
  md: 'h-9 px-4 text-xs gap-1.5',
};

export function UnoolSelect({
  value,
  onValueChange,
  options,
  placeholder = 'Select an option…',
  disabled = false,
  variant = 'default',
  size = 'md',
  searchable,
  searchPlaceholder = 'Search…',
  emptyMessage = 'No matches found',
  id,
  name,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'data-testid': dataTestId,
  className,
  menuClassName,
  align = 'start',
  required,
}: UnoolSelectProps) {
  const reactId = useId();
  const listboxId = `unool-select-list-${reactId}`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);

  const isSearchable = searchable ?? options.length >= 8;
  const isDark = variant === 'dark';
  const isPill = variant === 'pill';

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const hay = `${opt.label} ${opt.description ?? ''} ${opt.badge ?? ''} ${opt.group ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  const groupedEntries = useMemo(() => {
    const hasGroups = filteredOptions.some((o) => Boolean(o.group));
    if (!hasGroups) {
      return [{ group: null as string | null, items: filteredOptions.map((opt, idx) => ({ opt, idx })) }];
    }
    const order: string[] = [];
    const buckets = new Map<string, Array<{ opt: UnoolSelectOption; idx: number }>>();
    filteredOptions.forEach((opt, idx) => {
      const key = opt.group ?? '';
      if (!buckets.has(key)) {
        buckets.set(key, []);
        order.push(key);
      }
      buckets.get(key)!.push({ opt, idx });
    });
    return order.map((g) => ({ group: g || null, items: buckets.get(g)! }));
  }, [filteredOptions]);

  const findNextEnabledIndex = useCallback(
    (start: number, step: 1 | -1): number => {
      if (filteredOptions.length === 0) return -1;
      let idx = start;
      for (let i = 0; i < filteredOptions.length; i++) {
        idx = (idx + step + filteredOptions.length) % filteredOptions.length;
        if (!filteredOptions[idx].disabled) return idx;
      }
      return -1;
    },
    [filteredOptions]
  );

  const computePosition = useCallback((): MenuPosition | null => {
    if (typeof window === 'undefined' || !triggerRef.current) return null;
    const triggerRect = triggerRef.current.getBoundingClientRect();
    const dialogEl = triggerRef.current.closest('[role="dialog"]') as HTMLElement | null;
    const gap = 6;
    const estHeight = Math.min(320, Math.max(120, filteredOptions.length * 38 + (isSearchable ? 48 : 12)));
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minWidth = isPill
      ? Math.max(176, Math.round(triggerRect.width))
      : Math.max(Math.round(triggerRect.width), 160);
    const maxWidth = Math.min(Math.max(minWidth, 360), vw - 16);

    const spaceBelow = vh - triggerRect.bottom - gap - 8;
    const spaceAbove = triggerRect.top - gap - 8;
    const openUpward = spaceBelow < Math.min(estHeight, 220) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(320, openUpward ? spaceAbove : spaceBelow));

    if (dialogEl) {
      const dialogRect = dialogEl.getBoundingClientRect();
      const scrollTop = dialogEl.scrollTop;
      const scrollLeft = dialogEl.scrollLeft;
      let left =
        align === 'end'
          ? triggerRect.right - dialogRect.left + scrollLeft - minWidth
          : triggerRect.left - dialogRect.left + scrollLeft;
      const maxLeft = dialogEl.clientWidth + scrollLeft - minWidth - 8;
      left = Math.max(8 + scrollLeft, Math.min(left, Math.max(8 + scrollLeft, maxLeft)));

      if (openUpward) {
        const bottom = dialogRect.bottom - triggerRect.top - scrollTop + gap;
        return {
          portalTarget: dialogEl,
          position: 'absolute',
          bottom,
          left,
          minWidth,
          maxWidth,
          maxHeight,
          zIndex: 60,
        };
      }
      const top = triggerRect.bottom - dialogRect.top + scrollTop + gap;
      return {
        portalTarget: dialogEl,
        position: 'absolute',
        top,
        left,
        minWidth,
        maxWidth,
        maxHeight,
        zIndex: 60,
      };
    }

    let left = align === 'end' ? triggerRect.right - minWidth : triggerRect.left;
    left = Math.max(8, Math.min(left, Math.max(8, vw - minWidth - 8)));

    if (openUpward) {
      return {
        portalTarget: document.body,
        position: 'fixed',
        bottom: vh - triggerRect.top + gap,
        left,
        minWidth,
        maxWidth,
        maxHeight,
        zIndex: 70,
      };
    }
    return {
      portalTarget: document.body,
      position: 'fixed',
      top: triggerRect.bottom + gap,
      left,
      minWidth,
      maxWidth,
      maxHeight,
      zIndex: 70,
    };
  }, [align, filteredOptions.length, isPill, isSearchable]);

  const closeMenu = useCallback((returnFocus = false) => {
    setOpen(false);
    setQuery('');
    setActiveIndex(-1);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    setQuery('');
    const currentIdx = options.findIndex((opt) => opt.value === value && !opt.disabled);
    const initialIdx =
      currentIdx >= 0 ? currentIdx : options.findIndex((opt) => !opt.disabled);
    setActiveIndex(initialIdx);
    setOpen(true);
  }, [disabled, options, value]);

  // Reposition on open, resize, or scroll
  useEffect(() => {
    if (!open) return;
    const update = () => {
      const next = computePosition();
      if (next) setMenuPos(next);
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, computePosition]);

  // Focus search input when opening a searchable menu
  useEffect(() => {
    if (!open || !isSearchable) return;
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, isSearchable]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      closeMenu(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [open, closeMenu]);

  // Scroll active item into view safely
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current.get(activeIndex)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

  // Keep activeIndex valid when filtering
  useEffect(() => {
    if (!open) return;
    if (filteredOptions.length === 0) {
      setActiveIndex(-1);
      return;
    }
    if (activeIndex < 0 || activeIndex >= filteredOptions.length || filteredOptions[activeIndex]?.disabled) {
      const firstEnabled = filteredOptions.findIndex((o) => !o.disabled);
      setActiveIndex(firstEnabled);
    }
  }, [open, filteredOptions, activeIndex]);

  const commitSelection = (opt: UnoolSelectOption) => {
    if (opt.disabled) return;
    onValueChange(opt.value);
    closeMenu(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;

    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => findNextEnabledIndex(prev < 0 ? -1 : prev, 1));
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => findNextEnabledIndex(prev < 0 ? 0 : prev, -1));
      return;
    }

    if (e.key === 'Home') {
      e.preventDefault();
      const first = filteredOptions.findIndex((o) => !o.disabled);
      setActiveIndex(first);
      return;
    }

    if (e.key === 'End') {
      e.preventDefault();
      for (let i = filteredOptions.length - 1; i >= 0; i--) {
        if (!filteredOptions[i].disabled) {
          setActiveIndex(i);
          break;
        }
      }
      return;
    }

    if (e.key === 'Enter' || (e.key === ' ' && e.currentTarget === triggerRef.current)) {
      e.preventDefault();
      const chosen = activeIndex >= 0 ? filteredOptions[activeIndex] : undefined;
      if (chosen && !chosen.disabled) {
        commitSelection(chosen);
      }
      return;
    }

    if (e.key === 'Tab') {
      closeMenu(false);
    }
  };

  const triggerVariantClasses = isDark
    ? cn(
        'rounded-xl border border-[#3B2F24] bg-[#251E18] text-[#FAF6EE]',
        'hover:border-[#C4A265]/80 focus:outline-none focus:border-[#C4A265] focus:ring-2 focus:ring-[#C4A265]/20',
        open && 'border-[#C4A265] ring-2 ring-[#C4A265]/20'
      )
    : isPill
    ? cn(
        'rounded-full border transition-all',
        open
          ? 'bg-[#1C1611] text-[#FAF6EE] border-[#1C1611] shadow-xs'
          : 'bg-[#FFFDF9] text-[#231C16] border-[#E8DEC8] hover:border-[#C4A265] hover:bg-[#FAF6EE]',
        'focus:outline-none focus:ring-2 focus:ring-[#C4A265]/25'
      )
    : cn(
        'rounded-xl border border-[#E8DEC8] bg-[#FFFDF9] text-[#1C1611]',
        'hover:border-[#C4A265] hover:bg-[#FAF6EE]/60 focus:outline-none focus:border-[#C4A265] focus:ring-2 focus:ring-[#C4A265]/20',
        open && 'border-[#C4A265] ring-2 ring-[#C4A265]/20'
      );

  const menuSurfaceClasses = isDark
    ? 'bg-[#221B15] border-[#3B2F24] text-[#E8DFD1] shadow-[0_20px_54px_rgba(0,0,0,0.5)]'
    : 'bg-[#FFFDF9] border-[#EADBBD] text-[#1C1611] shadow-[0_18px_48px_rgba(28,22,17,0.14),0_2px_8px_rgba(28,22,17,0.05)]';

  const displayLabel = selectedOption ? selectedOption.label : placeholder;
  const isPlaceholder = !selectedOption;

  const menuContent =
    open && menuPos && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            onKeyDown={handleKeyDown}
            style={{
              position: menuPos.position,
              top: menuPos.top,
              bottom: menuPos.bottom,
              left: menuPos.left,
              minWidth: menuPos.minWidth,
              maxWidth: menuPos.maxWidth,
              zIndex: menuPos.zIndex,
            }}
            className={cn(
              'rounded-2xl border p-1.5 backdrop-blur-sm animate-in fade-in-0 zoom-in-95 duration-100',
              menuSurfaceClasses,
              menuClassName
            )}
          >
            {isSearchable && (
              <div className="px-0.5 pb-1.5 mb-1 border-b border-black/5">
                <div className="relative">
                  <Search
                    className={cn(
                      'w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none',
                      isDark ? 'text-[#8E7D6B]' : 'text-[#8E7D6B]'
                    )}
                  />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    className={cn(
                      'w-full rounded-xl border pl-8 pr-2.5 py-1.5 text-xs outline-none transition-colors',
                      isDark
                        ? 'bg-[#1A140F] border-[#3B2F24] text-[#FAF6EE] placeholder:text-[#8E7D6B] focus:border-[#C4A265]'
                        : 'bg-[#FAF6EE] border-[#E8DEC8] text-[#1C1611] placeholder:text-[#8E7D6B] focus:border-[#C4A265]'
                    )}
                  />
                </div>
              </div>
            )}

            <div
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              style={{ maxHeight: Math.max(110, menuPos.maxHeight - (isSearchable ? 52 : 12)) }}
              className="overflow-y-auto space-y-0.5 pr-0.5"
            >
              {filteredOptions.length === 0 ? (
                <div
                  className={cn(
                    'px-3 py-5 text-center text-xs',
                    isDark ? 'text-[#A99985]' : 'text-[#8E7D6B]'
                  )}
                >
                  {emptyMessage}
                </div>
              ) : (
                groupedEntries.map(({ group, items }, gIdx) => (
                  <div key={group ?? `g-${gIdx}`} role={group ? 'group' : undefined}>
                    {group && (
                      <div
                        className={cn(
                          'px-2.5 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider',
                          isDark ? 'text-[#A99985]' : 'text-[#8B7355]'
                        )}
                      >
                        {group}
                      </div>
                    )}
                    {items.map(({ opt, idx }) => {
                      const isSelected = opt.value === value;
                      const isHighlighted = idx === activeIndex;
                      return (
                        <button
                          key={`${opt.value}__${idx}`}
                          ref={(el) => {
                            if (el) optionRefs.current.set(idx, el);
                            else optionRefs.current.delete(idx);
                          }}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          aria-disabled={opt.disabled || undefined}
                          disabled={opt.disabled}
                          onMouseEnter={() => !opt.disabled && setActiveIndex(idx)}
                          onClick={() => commitSelection(opt)}
                          className={cn(
                            'w-full text-left rounded-xl px-3 py-2 flex items-center justify-between gap-2.5 transition-colors outline-none',
                            opt.disabled
                              ? 'opacity-40 cursor-not-allowed'
                              : 'cursor-pointer',
                            isDark
                              ? isSelected
                                ? 'bg-[#33271B] text-[#F3DFB4] font-semibold'
                                : isHighlighted
                                ? 'bg-[#2C231B] text-[#FAF6EE]'
                                : 'text-[#E8DFD1] hover:bg-[#2C231B]'
                              : isSelected
                              ? 'bg-[#FAF2E1] text-[#1C1611] font-semibold'
                              : isHighlighted
                              ? 'bg-[#FAF6EE] text-[#1C1611]'
                              : 'text-[#2C221A] hover:bg-[#FAF6EE]'
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-xs leading-snug truncate">{opt.label}</div>
                            {opt.description && (
                              <div
                                className={cn(
                                  'text-[11px] font-normal leading-snug mt-0.5 truncate',
                                  isDark ? 'text-[#A99985]' : 'text-[#7A6B5D]'
                                )}
                              >
                                {opt.description}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {opt.badge && (
                              <span
                                className={cn(
                                  'text-[11px] font-medium tabular-nums px-2 py-0.5 rounded-full',
                                  isDark
                                    ? 'bg-[#1A140F] text-[#C4B49D]'
                                    : 'bg-[#F5EFE2] text-[#6E5A48]'
                                )}
                              >
                                {opt.badge}
                              </span>
                            )}
                            {isSelected && (
                              <Check
                                className={cn(
                                  'w-3.5 h-3.5 shrink-0',
                                  isDark ? 'text-[#C4A265]' : 'text-[#A67C32]'
                                )}
                                aria-hidden="true"
                              />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </div>,
          menuPos.portalTarget
        )
      : null;

  return (
    <>
      {name && (
        <input
          type="hidden"
          name={name}
          value={value}
          required={required}
          readOnly
        />
      )}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        data-testid={dataTestId}
        disabled={disabled}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleKeyDown}
        className={cn(
          'inline-flex items-center justify-between font-medium transition-all select-none cursor-pointer',
          isPill ? 'w-auto' : 'w-full',
          isPill ? PILL_SIZE_CLASSES[size] : SIZE_CLASSES[size],
          triggerVariantClasses,
          disabled && 'opacity-50 cursor-not-allowed',
          className
        )}
      >
        <span
          className={cn(
            'truncate text-left',
            isPlaceholder && (isDark ? 'text-[#A99985]' : 'text-[#8E7D6B]')
          )}
        >
          {displayLabel}
        </span>
        <ChevronDown
          className={cn(
            'shrink-0 transition-transform duration-150',
            size === 'xs' ? 'w-3 h-3' : 'w-3.5 h-3.5',
            open && 'rotate-180',
            isDark
              ? open
                ? 'text-[#C4A265]'
                : 'text-[#A99985]'
              : isPill && open
              ? 'text-[#FAF6EE]'
              : 'text-[#7A6B5D]'
          )}
          aria-hidden="true"
        />
      </button>
      {menuContent}
    </>
  );
}
