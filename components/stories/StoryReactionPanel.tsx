'use client';

import React, { useState } from 'react';
import { AlertTriangle, Heart, MessageCircle, Plus, Sparkles } from 'lucide-react';
import {
  STORY_REACTION_PRESETS,
  type StoryEngagementConfig,
} from '@/lib/stories/schemas';

interface StoryReactionPanelProps {
  config: StoryEngagementConfig;
  onChange: (next: StoryEngagementConfig) => void;
  hasInstagramDestination: boolean;
}

const HEART_EMOJIS = new Set(['❤️', '❤', '♥️', '♥']);

export function StoryReactionPanel({
  config,
  onChange,
  hasInstagramDestination,
}: StoryReactionPanelProps) {
  const [customEmojiInput, setCustomEmojiInput] = useState('');

  const availableReactions = Array.from(
    new Set([
      ...STORY_REACTION_PRESETS,
      ...(Array.isArray(config.customReactions) ? config.customReactions : []),
      config.positiveReactionEmoji,
    ])
  ).filter(Boolean);

  const isHeartSelected = HEART_EMOJIS.has((config.positiveReactionEmoji || '').trim());

  const handleSelectReaction = (emoji: string) => {
    onChange({
      ...config,
      positiveReactionEmoji: emoji,
    });
  };

  const handleAddCustomReaction = () => {
    const trimmed = customEmojiInput.trim();
    if (!trimmed) return;
    if (trimmed.length > 16) return;
    const existing = Array.isArray(config.customReactions) ? config.customReactions : [];
    const nextCustom = existing.includes(trimmed)
      ? existing
      : [...existing, trimmed].slice(-12);
    onChange({
      ...config,
      positiveReactionEmoji: trimmed,
      customReactions: nextCustom,
    });
    setCustomEmojiInput('');
  };

  return (
    <div className="rounded-2xl border border-[#E5DFD5] bg-[#FFFDF9] p-3.5 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <Heart className="w-3.5 h-3.5 text-[#C8613D]" />
            <h4 className="text-xs font-bold text-[#231C16]">
              Story Reactions &amp; AI Replies
            </h4>
          </div>
          <p className="text-[10px] text-[#7A6B60]">
            Instagram Stories only
          </p>
        </div>

        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => onChange({ ...config, enabled: e.target.checked })}
            aria-label="Enable Story auto-reactions"
            className="h-3.5 w-3.5 accent-[#C8613D] rounded cursor-pointer"
          />
          <span className="text-[10px] font-semibold text-[#3D2B1F]">
            {config.enabled ? 'On' : 'Off'}
          </span>
        </label>
      </div>

      {!hasInstagramDestination && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[10px] text-amber-900 leading-snug flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
          <span>
            Select an Instagram Story destination above to activate automated Story reactions &amp; context-aware AI replies (Meta does not expose Story reply webhooks for Facebook Pages).
          </span>
        </div>
      )}

      {/* Positive Reaction Emoji Picker */}
      <div className={`space-y-2 ${config.enabled ? '' : 'opacity-60'}`}>
        <p className="text-[11px] font-semibold text-[#3D2B1F]">
          Auto-reaction for positive Story reactions
        </p>

        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Reaction emoji presets">
          {availableReactions.map((emoji) => {
            const active = config.positiveReactionEmoji === emoji;
            return (
              <button
                key={emoji}
                type="button"
                onClick={() => handleSelectReaction(emoji)}
                aria-pressed={active}
                title={`Send ${emoji} for positive reactions`}
                className={`h-9 rounded-lg border text-base flex items-center justify-center transition cursor-pointer ${
                  active
                    ? 'border-[#C8613D] bg-[#FCEEE8] ring-1 ring-[#C8613D]'
                    : 'border-[#E8E0D4] bg-white hover:border-[#C8613D]/60'
                }`}
              >
                {emoji}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={customEmojiInput}
            maxLength={16}
            onChange={(e) => setCustomEmojiInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustomReaction();
              }
            }}
            placeholder="Add emoji (e.g. 🥳)"
            aria-label="Custom reaction emoji"
            className="flex-1 min-w-0 rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#C8613D]"
          />
          <button
            type="button"
            onClick={handleAddCustomReaction}
            className="inline-flex items-center gap-1 rounded-lg bg-[#231C16] text-white px-2.5 py-1.5 text-[11px] font-semibold hover:bg-[#3D2B1F] cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            Add
          </button>
        </div>

        <p className="text-[10px] text-[#7A6B60] leading-snug">
          {isHeartSelected ? (
            <>
              Selected <strong>{config.positiveReactionEmoji}</strong> → sent as a native Instagram Love reaction.
            </>
          ) : (
            <>
              Selected <strong>{config.positiveReactionEmoji}</strong> → delivered cleanly as an instant emoji reply on the Story thread (Meta&apos;s native react API only guarantees heart/love across all versions).
            </>
          )}
        </p>
      </div>

      {/* Context-Aware Story Reply AI */}
      <div className="border-t border-[#EFE8DC] pt-3 space-y-2">
        <label className="flex items-start gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={config.autoReplyStoryMessages}
            onChange={(e) =>
              onChange({ ...config, autoReplyStoryMessages: e.target.checked })
            }
            className="mt-0.5 h-3.5 w-3.5 accent-[#C8613D] rounded cursor-pointer"
          />
          <span className="text-[11px] text-[#231C16] leading-snug">
            <span className="font-semibold inline-flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-[#C8613D]" />
              Context-aware AI Story replies
            </span>
            <span className="block text-[10px] text-[#7A6B60]">
              When viewers tap &ldquo;Send message&rdquo;, AI reads this Story&apos;s title &amp; slide text and replies naturally (no generic DM hooks).
            </span>
          </span>
        </label>

        {config.autoReplyStoryMessages && (
          <label className="block text-[10px] font-semibold text-[#3D2B1F]">
            Extra Story context for AI (optional)
            <textarea
              rows={2}
              maxLength={500}
              value={config.storyContextSummary || ''}
              onChange={(e) =>
                onChange({ ...config, storyContextSummary: e.target.value })
              }
              placeholder="e.g. Behind-the-scenes launch teaser for our new autumn roast"
              className="mt-1 w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-[11px] font-normal text-[#231C16] focus:outline-none focus:border-[#C8613D]"
            />
          </label>
        )}
      </div>

      {/* Negative Flagging Policy */}
      <div className="rounded-lg border border-[#E8E0D4] bg-[#FAF6F0] px-2.5 py-2 text-[10px] text-[#5C4B3E] leading-snug flex items-start gap-1.5">
        <MessageCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#C8613D]" />
        <span>
          <strong>Negative safety:</strong> negative emoji reactions &amp; negative Story messages never get auto-replied — they drop into the <strong>Automation Triage Queue</strong> for human review.
        </span>
      </div>
    </div>
  );
}
