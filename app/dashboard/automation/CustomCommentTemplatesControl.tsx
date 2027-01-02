'use client';

import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH,
  normalizeCustomCommentTemplates,
  padCustomCommentTemplates,
  type CustomCommentTemplatesPlatform,
} from '@/lib/services/automation/customCommentTemplates';

export interface CustomCommentTemplatesControlProps {
  platform: CustomCommentTemplatesPlatform;
  enabled: boolean;
  templates: string[];
  disabled?: boolean;
  onSave: (next: {
    customCommentRepliesEnabled: boolean;
    customCommentReplyTemplates: string[];
  }) => void;
}

const PLACEHOLDERS_BY_PLATFORM: Record<CustomCommentTemplatesPlatform, [string, string, string]> = {
  instagram: [
    'e.g. Sent it to your DMs! Check your requests 🙌',
    'e.g. Just dropped the link in your inbox ✨',
    'e.g. Thanks for the love! Check your DMs for the resource 💜',
  ],
  facebook: [
    'e.g. Sent the link straight to your Messenger! 🙌',
    'e.g. Just dropped the details in your inbox ✨',
    'e.g. Appreciate you commenting — check your messages! 💜',
  ],
  threads: [
    'e.g. Appreciate you! Here is the link to check it out 🙌',
    'e.g. Thanks for the love — dropping the details right below ✨',
    'e.g. Glad this resonated! Feel free to share what you think 💜',
  ],
};

export function CustomCommentTemplatesControl({
  platform,
  enabled,
  templates,
  disabled = false,
  onSave,
}: CustomCommentTemplatesControlProps) {
  const uid = useId();
  const normalizedPropTemplates = useMemo(
    () => normalizeCustomCommentTemplates(templates),
    [templates]
  );
  const propKey = normalizedPropTemplates.join('\u0001');

  const [slots, setSlots] = useState<[string, string, string]>(() =>
    padCustomCommentTemplates(templates)
  );

  // Sync local slots whenever saved props change externally
  useEffect(() => {
    setSlots(padCustomCommentTemplates(normalizedPropTemplates));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propKey]);

  const draftNormalized = useMemo(() => normalizeCustomCommentTemplates(slots), [slots]);
  const isDirty = draftNormalized.join('\u0001') !== propKey;
  const filledCount = draftNormalized.length;
  const placeholders = PLACEHOLDERS_BY_PLATFORM[platform];

  const handleToggle = (nextEnabled: boolean) => {
    if (disabled) return;
    onSave({
      customCommentRepliesEnabled: nextEnabled,
      customCommentReplyTemplates: draftNormalized,
    });
  };

  const handleSlotChange = (index: 0 | 1 | 2, value: string) => {
    const capped = value.slice(0, MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH);
    setSlots((prev) => {
      const next: [string, string, string] = [prev[0], prev[1], prev[2]];
      next[index] = capped;
      return next;
    });
  };

  const commitSave = () => {
    if (disabled || !isDirty) return;
    onSave({
      customCommentRepliesEnabled: enabled,
      customCommentReplyTemplates: draftNormalized,
    });
  };

  return (
    <div style={{ borderTop: '1px solid #F0EBE3', paddingTop: 12, marginTop: 4 }}>
      <div className="un-rule-row" style={{ borderBottom: 'none', paddingBottom: enabled ? 8 : 0 }}>
        <div style={{ paddingRight: 16 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <span className="un-rule-name">Custom Comment Replies (3 Templates)</span>
            {enabled && (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: filledCount > 0 ? '#ECFDF5' : '#FEF3C7',
                  color: filledCount > 0 ? '#047857' : '#92400E',
                  border: `1px solid ${filledCount > 0 ? '#A7F3D0' : '#FDE68A'}`,
                  whiteSpace: 'nowrap',
                }}
              >
                {filledCount > 0 ? `Custom · ${filledCount}/3 active` : 'Needs 1+ template'}
              </span>
            )}
          </div>
          <div className="un-rule-desc">
            Reply to positive comments &amp; resource requests randomly with your own 3 custom replies instead of AI-generated replies.
          </div>
        </div>
        <label className="un-capsule-toggle color-amethyst">
          <input
            type="checkbox"
            checked={enabled}
            disabled={disabled}
            aria-label="Enable custom comment reply templates"
            onChange={(e) => handleToggle(e.target.checked)}
          />
          <div className="un-capsule-track" />
          <div className="un-capsule-thumb" />
        </label>
      </div>

      {enabled && (
        <div
          style={{
            marginTop: 8,
            padding: '12px 14px',
            borderRadius: 12,
            background: '#FCF9F3',
            border: '1px solid #EAE2D6',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <p style={{ margin: 0, fontSize: 11.5, color: '#6B5A45', lineHeight: 1.45 }}>
            Picked randomly for <strong>positive comments</strong> and{' '}
            <strong>resource requests</strong> (AI won&apos;t write or rewrite these). Questions &amp; buyer asks still use AI.
          </p>

          {filledCount === 0 && (
            <div
              style={{
                fontSize: 11.5,
                color: '#92400E',
                background: '#FFFBEB',
                border: '1px solid #FDE68A',
                borderRadius: 8,
                padding: '7px 10px',
              }}
            >
              Fill in at least 1 template below and save — AI will keep replying until at least one template is saved.
            </div>
          )}

          {([0, 1, 2] as const).map((idx) => {
            const inputId = `${uid}-tpl-${idx}`;
            const val = slots[idx];
            return (
              <div key={inputId}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 4,
                  }}
                >
                  <label
                    htmlFor={inputId}
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: '#3D2B1F',
                    }}
                  >
                    Reply Template {idx + 1}
                  </label>
                  <span style={{ fontSize: 10.5, color: '#8B7355' }}>
                    {val.length}/{MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH}
                  </span>
                </div>
                <input
                  id={inputId}
                  type="text"
                  className="un-input"
                  value={val}
                  maxLength={MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH}
                  disabled={disabled}
                  placeholder={placeholders[idx]}
                  onChange={(e) => handleSlotChange(idx, e.target.value)}
                  onBlur={commitSave}
                  style={{
                    width: '100%',
                    fontSize: 12.5,
                    padding: '8px 11px',
                    background: '#FFFFFF',
                  }}
                />
              </div>
            );
          })}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              paddingTop: 4,
            }}
          >
            <span style={{ fontSize: 11.5, fontWeight: 600, color: '#6B5A45' }}>
              {filledCount} of 3 templates filled
            </span>
            <button
              type="button"
              disabled={disabled || !isDirty}
              onClick={commitSave}
              style={{
                fontSize: 12,
                fontWeight: 700,
                padding: '6px 14px',
                borderRadius: 9,
                border: 'none',
                background: disabled || !isDirty ? '#D5CBB8' : '#3D2B1F',
                color: '#FFFDF9',
                cursor: disabled || !isDirty ? 'not-allowed' : 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {isDirty ? 'Save templates' : 'Saved'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
