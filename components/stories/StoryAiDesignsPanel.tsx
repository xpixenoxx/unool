'use client';

import React, { useState } from 'react';
import { Check, Loader2, RefreshCw, Sparkles, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  STORY_CANVAS_HEIGHT,
  STORY_CANVAS_WIDTH,
  STORY_DESIGN_STYLES,
  type AiDesignVariation,
  type StoryDesignStyle,
  type StorySlide,
} from '@/lib/stories/schemas';

interface StoryAiDesignsPanelProps {
  slide: StorySlide;
  onApplyVariation: (variation: AiDesignVariation, applyToAllSlides?: boolean) => void;
}

const STYLE_LABELS: Record<StoryDesignStyle, string> = {
  minimal: 'Minimal',
  professional: 'Professional',
  aesthetic: 'Aesthetic',
  promotional: 'Promotional',
  playful: 'Playful',
  luxury: 'Luxury',
  editorial: 'Editorial',
  bold: 'Bold',
};

export function StoryAiDesignsPanel({ slide, onApplyVariation }: StoryAiDesignsPanelProps) {
  const [style, setStyle] = useState<StoryDesignStyle>('editorial');
  const [headline, setHeadline] = useState('');
  const [body, setBody] = useState('');
  const [cta, setCta] = useState('');
  const [refinement, setRefinement] = useState('');
  const [generating, setGenerating] = useState(false);
  const [suggestingCopy, setSuggestingCopy] = useState(false);
  const [variations, setVariations] = useState<AiDesignVariation[]>([]);
  const [selectedVarId, setSelectedVarId] = useState<string | null>(null);
  const [sourceTag, setSourceTag] = useState<'ai' | 'template_fallback' | null>(null);

  const handleSuggestCopy = async () => {
    setSuggestingCopy(true);
    try {
      const res = await fetch('/api/stories/ai-designs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          mode: 'copy',
          style,
          topic: headline || body || 'Creator announcement',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.suggestedCopy) {
        toast.error(data?.error || 'Could not suggest copy');
        return;
      }
      setHeadline(data.suggestedCopy.headline || '');
      setBody(data.suggestedCopy.body || '');
      setCta(data.suggestedCopy.cta || '');
      toast.success('AI copy suggested!');
    } catch {
      toast.error('Copy suggestion failed');
    } finally {
      setSuggestingCopy(false);
    }
  };

  const handleGenerate = async (overrideRefinement?: string) => {
    setGenerating(true);
    try {
      const res = await fetch('/api/stories/ai-designs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          mode: 'designs',
          style,
          headline: headline.trim() || undefined,
          body: body.trim() || undefined,
          cta: cta.trim() || undefined,
          hasSourceMedia: Boolean(slide.sourceMediaUrl),
          sourceMediaType: slide.sourceMediaType,
          refinement: (overrideRefinement ?? refinement).trim() || undefined,
          seed: Date.now(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.variations)) {
        toast.error(data?.error || 'Failed to generate design variations. Your original creative is unchanged.');
        return;
      }
      setVariations(data.variations);
      setSourceTag(data.source || null);
      if (data.suggestedCopy && !headline && !body) {
        setHeadline(data.suggestedCopy.headline || '');
        setBody(data.suggestedCopy.body || '');
        setCta(data.suggestedCopy.cta || '');
      }
      toast.success('Generated 3 editable design variations over your media.');
    } catch {
      toast.error('Could not reach AI designer. Your current design is safe.');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-[#231C16]">Story Copy</span>
          <button
            type="button"
            onClick={handleSuggestCopy}
            disabled={suggestingCopy}
            className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#C8613D] hover:underline cursor-pointer"
          >
            {suggestingCopy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
            <span>AI suggest copy</span>
          </button>
        </div>

        <input
          type="text"
          value={headline}
          onChange={(e) => setHeadline(e.target.value)}
          placeholder="Headline (e.g. Just launched v2.0)"
          maxLength={140}
          className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
        />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Short supporting body copy (optional)"
          maxLength={260}
          rows={2}
          className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16] resize-none"
        />
        <input
          type="text"
          value={cta}
          onChange={(e) => setCta(e.target.value)}
          placeholder="CTA (e.g. Read more)"
          maxLength={60}
          className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
        />
      </div>

      {/* 8 visual styles */}
      <div className="space-y-1.5">
        <span className="text-[11px] font-bold text-[#3D2B1F]">Visual Style</span>
        <div className="flex flex-wrap gap-1.5">
          {STORY_DESIGN_STYLES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStyle(s)}
              className={`px-2.5 py-1 rounded-full text-[10px] font-semibold border transition-colors cursor-pointer ${
                style === s
                  ? 'bg-[#C8613D] text-white border-[#C8613D]'
                  : 'bg-[#FAF7F2] text-[#3D2B1F] border-[#DDD2C0] hover:bg-[#F3EAD9]'
              }`}
            >
              {STYLE_LABELS[s]}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={() => handleGenerate()}
        disabled={generating}
        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#231C16] hover:bg-black px-3 py-2 text-xs font-bold text-white disabled:opacity-60 cursor-pointer"
      >
        {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
        <span>{variations.length > 0 ? 'Regenerate 3 designs' : 'Generate 3 designs'}</span>
      </button>

      {variations.length > 0 && (
        <div className="space-y-2.5 pt-2 border-t border-[#E8E0D4]">
          {/* Quick refinement pills */}
          <div className="flex flex-wrap gap-1">
            {['Simpler & minimal', 'More bold', 'Move text lower/higher'].map((ref) => (
              <button
                key={ref}
                type="button"
                onClick={() => {
                  setRefinement(ref);
                  handleGenerate(ref);
                }}
                disabled={generating}
                className="inline-flex items-center gap-1 rounded-md border border-[#DDD2C0] bg-[#FAF7F2] px-2 py-0.5 text-[10px] font-medium text-[#3D2B1F] hover:bg-[#F3EAD9] cursor-pointer"
              >
                <RefreshCw className="w-2.5 h-2.5" />
                <span>{ref}</span>
              </button>
            ))}
          </div>

          {sourceTag === 'template_fallback' && (
            <p className="text-[10px] text-[#7A6B60]">
              Using Unool curated layout engine (keeps your original media intact).
            </p>
          )}

          {/* 3 Editable Mini-Canvas Previews */}
          <div className="grid grid-cols-3 gap-2">
            {variations.map((v) => {
              const isSelected = selectedVarId === v.id;
              return (
                <div
                  key={v.id}
                  className={`rounded-xl border-2 overflow-hidden bg-white transition-all ${
                    isSelected ? 'border-[#C8613D] shadow-md' : 'border-[#E5DFD5] hover:border-[#C8B7A6]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedVarId(v.id);
                      onApplyVariation(v, false);
                    }}
                    className="block w-full text-left cursor-pointer"
                  >
                    <div
                      className="relative w-full h-[136px] overflow-hidden"
                      style={{
                        background:
                          v.backgroundTreatment?.mode === 'gradient' &&
                          v.backgroundTreatment.gradientFrom &&
                          v.backgroundTreatment.gradientTo
                            ? `linear-gradient(${v.backgroundTreatment.gradientAngle ?? 160}deg, ${v.backgroundTreatment.gradientFrom}, ${v.backgroundTreatment.gradientTo})`
                            : v.backgroundColor,
                      }}
                    >
                      {slide.sourceMediaUrl && slide.sourceMediaType === 'image' && (
                        <img src={slide.sourceMediaUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />
                      )}
                      {v.layers.map((l) => (
                        <div
                          key={l.id}
                          style={{
                            position: 'absolute',
                            left: `${(l.x / STORY_CANVAS_WIDTH) * 100}%`,
                            top: `${(l.y / STORY_CANVAS_HEIGHT) * 100}%`,
                            width: `${(l.width / STORY_CANVAS_WIDTH) * 100}%`,
                            height: `${(l.height / STORY_CANVAS_HEIGHT) * 100}%`,
                            zIndex: l.zIndex,
                            opacity: l.opacity,
                          }}
                        >
                          {l.type === 'shape' && (
                            <div
                              className="w-full h-full"
                              style={{
                                backgroundColor: l.fillColor,
                                borderRadius: l.shapeType === 'pill' ? 999 : 4,
                              }}
                            />
                          )}
                          {l.type === 'text' && (
                            <div
                              className="w-full h-full overflow-hidden flex items-center"
                              style={{
                                fontFamily: l.style.fontFamily,
                                fontSize: `${Math.max(4, l.style.fontSize * 0.08)}px`,
                                fontWeight: l.style.fontWeight,
                                color: l.style.color,
                                textAlign: l.style.textAlign,
                                backgroundColor: l.style.backgroundColor,
                                borderRadius: 3,
                                padding: l.style.backgroundColor ? '1px 2px' : undefined,
                                lineHeight: 1.1,
                              }}
                            >
                              <span className="w-full truncate">{l.text}</span>
                            </div>
                          )}
                        </div>
                      ))}
                      {isSelected && (
                        <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#C8613D] text-white flex items-center justify-center">
                          <Check className="w-2.5 h-2.5" />
                        </span>
                      )}
                    </div>
                    <div className="p-1.5">
                      <p className="text-[10px] font-bold text-[#231C16] truncate">{v.name}</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyVariation(v, true)}
                    className="w-full border-t border-[#E8E0D4] py-0.5 text-[9px] font-semibold text-[#C8613D] hover:bg-[#FAF7F2] cursor-pointer"
                  >
                    Apply to all slides
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
