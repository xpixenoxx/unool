'use client';

import React from 'react';
import { MessageSquarePlus, X } from 'lucide-react';
import {
  INSTAGRAM_FIRST_COMMENT_MAX_CHARS,
  validateInstagramFirstComment,
} from '@/lib/platforms/instagram/firstComment';

interface InstagramFirstCommentCardProps {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  accountLabel?: string;
}

export function InstagramFirstCommentCard({
  value,
  onChange,
  disabled = false,
  accountLabel,
}: InstagramFirstCommentCardProps) {
  const charCount = value.length;
  const overLimit = charCount > INSTAGRAM_FIRST_COMMENT_MAX_CHARS;
  const validationError = validateInstagramFirstComment(value);

  return (
    <div
      data-testid="instagram-first-comment-card"
      className="rounded-xl border border-[#E6E0D6] bg-[#FFFDF9] p-3.5 space-y-2.5 shadow-[0_1px_2px_rgba(35,28,22,0.03)]"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[#FDF1EC] text-[#C8613D] shrink-0">
            <MessageSquarePlus className="h-3.5 w-3.5" />
          </span>
          <span className="text-xs font-bold text-[#231C16]">Instagram First Comment</span>
          {accountLabel && (
            <span className="text-[10px] font-semibold text-[#6E5A48] bg-[#F3ECE1] px-2 py-0.5 rounded-full truncate max-w-[160px]">
              {accountLabel}
            </span>
          )}
          <span className="text-[10px] font-semibold text-[#8A7B6D] bg-[#F7F3EC] border border-[#E6E0D6] px-1.5 py-0.5 rounded-full">
            Optional
          </span>
        </div>

        {value.length > 0 && !disabled && (
          <button
            type="button"
            data-testid="instagram-first-comment-clear"
            onClick={() => onChange('')}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6E5A48] hover:text-[#231C16] cursor-pointer"
          >
            <X className="h-3 w-3" />
            <span>Clear</span>
          </button>
        )}
      </div>

      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        rows={3}
        aria-label="Instagram first comment"
        data-testid="instagram-first-comment-input"
        placeholder="Add hashtags, a link mention, or a conversation starter to post automatically as the first comment..."
        className={`w-full resize-y rounded-lg border bg-white px-3 py-2 text-xs text-[#231C16] placeholder:text-[#9A8C7E] focus:outline-none focus:ring-2 transition-colors disabled:opacity-60 ${
          overLimit
            ? 'border-[#C83D3D] focus:ring-[#C83D3D]/20'
            : 'border-[#DDD2C0] focus:border-[#C8613D] focus:ring-[#C8613D]/15'
        }`}
      />

      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 text-[11px] leading-snug text-[#7A6B60]">
          <p>
            Posted automatically right after your Instagram post or Reel publishes (applies to feed
            posts &amp; Reels, not Stories).
          </p>
          <p data-testid="instagram-pin-limitation-note" className="text-[#8A6D4B]">
            Pinning isn&apos;t supported by Meta&apos;s Instagram API — use the{' '}
            <strong className="font-semibold">Open on Instagram to Pin</strong> link in Signal after
            publishing to pin it in one tap.
          </p>
        </div>
        <span
          data-testid="instagram-first-comment-counter"
          className={`text-[11px] font-mono font-semibold shrink-0 ${
            overLimit ? 'text-[#C83D3D]' : 'text-[#6E5A48]'
          }`}
        >
          {charCount.toLocaleString()} / {INSTAGRAM_FIRST_COMMENT_MAX_CHARS.toLocaleString()}
        </span>
      </div>

      {validationError && (
        <p
          role="alert"
          data-testid="instagram-first-comment-error"
          className="text-[11px] font-semibold text-[#C83D3D]"
        >
          {validationError}
        </p>
      )}
    </div>
  );
}
