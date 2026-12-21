'use client';

import React, { useState } from 'react';
import { Copy, GripVertical, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { StoryJobStatus, StorySlide } from '@/lib/stories/schemas';

interface StorySlideStripProps {
  slides: StorySlide[];
  activeSlideId: string;
  jobStatusesBySlideId?: Record<string, StoryJobStatus[]>;
  onSelectSlide: (slideId: string) => void;
  onAddSlide: () => void;
  onDuplicateSlide: (slideId: string) => void;
  onRemoveSlide: (slideId: string) => void;
  onReorderSlides: (fromIndex: number, toIndex: number) => void;
  onApplyStyleToAll: () => void;
}

export function StorySlideStrip({
  slides,
  activeSlideId,
  jobStatusesBySlideId,
  onSelectSlide,
  onAddSlide,
  onDuplicateSlide,
  onRemoveSlide,
  onReorderSlides,
  onApplyStyleToAll,
}: StorySlideStripProps) {
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  return (
    <div className="rounded-2xl border border-[#E5DFD5] bg-[#FFFDF9] p-3">
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-[#231C16]">Slides ({slides.length})</span>
          <span className="text-[10px] text-[#7A6B60]">Drag to reorder · Published individually per platform</span>
        </div>
        <button
          type="button"
          onClick={onApplyStyleToAll}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-[#DDD2C0] bg-[#FAF7F2] text-[#3D2B1F] hover:bg-[#F3EAD9] cursor-pointer"
          title="Copy current slide background & font style to all slides"
        >
          <Sparkles className="w-3 h-3 text-[#C8613D]" />
          <span>Apply style to all</span>
        </button>
      </div>

      <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
        {slides.map((slide, idx) => {
          const isActive = slide.id === activeSlideId;
          const statuses = jobStatusesBySlideId?.[slide.id] || [];
          const hasPublished = statuses.some((s) => s === 'published');
          const hasFailed = statuses.some((s) => s === 'failed');

          return (
            <div
              key={slide.id}
              draggable
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIdx !== null && dragIdx !== idx) {
                  onReorderSlides(dragIdx, idx);
                }
                setDragIdx(null);
              }}
              onClick={() => onSelectSlide(slide.id)}
              className={`group relative shrink-0 w-[86px] rounded-xl border-2 transition-all cursor-pointer overflow-hidden ${
                isActive ? 'border-[#C8613D] shadow-md' : 'border-[#E5DFD5] hover:border-[#C8B7A6]'
              }`}
            >
              <div
                className="relative w-full h-[116px] flex items-center justify-center overflow-hidden"
                style={{
                  background:
                    slide.backgroundTreatment?.mode === 'gradient' &&
                    slide.backgroundTreatment.gradientFrom &&
                    slide.backgroundTreatment.gradientTo
                      ? `linear-gradient(160deg, ${slide.backgroundTreatment.gradientFrom}, ${slide.backgroundTreatment.gradientTo})`
                      : slide.backgroundColor,
                }}
              >
                {slide.sourceMediaUrl && slide.sourceMediaType === 'image' && (
                  <img src={slide.sourceMediaUrl} alt={`Slide ${idx + 1}`} className="w-full h-full object-cover" />
                )}
                {slide.sourceMediaUrl && slide.sourceMediaType === 'video' && (
                  <video src={slide.sourceMediaUrl} className="w-full h-full object-cover" muted />
                )}
                {!slide.sourceMediaUrl && (
                  <span className="text-[10px] text-white/75 font-semibold px-1 text-center">
                    {slide.layers.length > 0 ? `${slide.layers.length} layer(s)` : 'Empty'}
                  </span>
                )}

                <span className="absolute top-1 left-1 inline-flex items-center gap-0.5 rounded bg-black/60 px-1 py-0.5 text-[9px] font-bold text-white">
                  <GripVertical className="w-2.5 h-2.5" />
                  {idx + 1}
                </span>

                <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1 py-0.5 text-[9px] text-white">
                  {slide.durationSeconds}s
                </span>

                {hasPublished && (
                  <span className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-emerald-500 border border-white" title="Published" />
                )}
                {!hasPublished && hasFailed && (
                  <span className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-red-500 border border-white" title="Publish failed" />
                )}
              </div>

              <div className="flex items-center justify-between bg-[#FAF7F2] px-1.5 py-1 border-t border-[#E5DFD5]">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDuplicateSlide(slide.id);
                  }}
                  title="Duplicate slide"
                  className="p-0.5 text-[#6E5A48] hover:text-[#231C16] cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                </button>
                {slides.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveSlide(slide.id);
                    }}
                    title="Delete slide"
                    className="p-0.5 text-[#6E5A48] hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {slides.length < 15 && (
          <button
            type="button"
            onClick={onAddSlide}
            className="shrink-0 w-[86px] h-[142px] rounded-xl border-2 border-dashed border-[#D6C7B4] bg-[#FAF7F2] hover:bg-[#F3EAD9] hover:border-[#C8613D] flex flex-col items-center justify-center gap-1.5 text-[#6E5A48] hover:text-[#C8613D] transition-colors cursor-pointer"
          >
            <Plus className="w-5 h-5" />
            <span className="text-[11px] font-semibold">Add Slide</span>
          </button>
        )}
      </div>
    </div>
  );
}
