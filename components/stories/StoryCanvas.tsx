'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Maximize2, Pause, Play, ShieldAlert, X } from 'lucide-react';
import {
  STORY_CANVAS_HEIGHT,
  STORY_CANVAS_WIDTH,
  STORY_SAFE_ZONES,
  type StoryDestination,
  type StoryLayer,
  type StorySlide,
  type TextLayer,
  type ShapeLayer,
  type EmojiLayer,
  type StickerLayer,
} from '@/lib/stories/schemas';

interface StoryCanvasProps {
  slide: StorySlide;
  allSlides?: StorySlide[];
  selectedLayerId: string | null;
  onSelectLayer: (id: string | null) => void;
  onUpdateLayer: (id: string, patch: Partial<StoryLayer>) => void;
  showSafeZones: boolean;
  safeZoneDestination: StoryDestination;
  onToggleSafeZones: () => void;
  onChangeSafeZoneDest: (dest: StoryDestination) => void;
}

function getPreviewAnimStyle(layer: StoryLayer, isPlaying: boolean, elapsedSec: number): React.CSSProperties {
  if (!isPlaying) return {};
  const anim = layer.animation;
  const activeStart = (anim?.startTimeSec ?? 0) + (anim?.delaySec ?? 0);
  const dur = Math.max(anim?.durationSec ?? 0.6, 0.1);
  const progress = Math.max(0, Math.min(1, (elapsedSec - activeStart) / dur));

  let opacity = layer.opacity;
  let tx = 0;
  let ty = 0;
  let scale = 1;

  if (anim && anim.type !== 'none') {
    if (elapsedSec < activeStart && anim.type !== 'fade_out' && anim.type !== 'zoom_out') {
      opacity = 0;
    } else if (anim.type === 'fade_in') {
      opacity *= progress;
    } else if (anim.type === 'fade_out') {
      opacity *= 1 - progress;
    } else if (anim.type === 'slide_left') {
      tx = (1 - progress) * 160;
      opacity *= Math.min(1, progress * 1.4);
    } else if (anim.type === 'slide_right') {
      tx = -(1 - progress) * 160;
      opacity *= Math.min(1, progress * 1.4);
    } else if (anim.type === 'slide_up') {
      ty = (1 - progress) * 140;
      opacity *= Math.min(1, progress * 1.4);
    } else if (anim.type === 'slide_down') {
      ty = -(1 - progress) * 140;
      opacity *= Math.min(1, progress * 1.4);
    } else if (anim.type === 'zoom_in') {
      scale = 0.65 + progress * 0.35;
      opacity *= Math.min(1, progress * 1.4);
    } else if (anim.type === 'zoom_out') {
      scale = 1.35 - progress * 0.35;
    } else if (anim.type === 'pop') {
      scale = progress < 0.7 ? progress * 1.55 : 1.085 - ((progress - 0.7) / 0.3) * 0.085;
    }
  }

  if (layer.type === 'sticker' && layer.animatedPreset !== 'none') {
    if (layer.animatedPreset === 'pulse') scale *= 1 + Math.sin(elapsedSec * 4) * 0.06;
    if (layer.animatedPreset === 'float') ty += Math.sin(elapsedSec * 2.5) * 14;
    if (layer.animatedPreset === 'bounce') ty -= Math.abs(Math.sin(elapsedSec * 4)) * 18;
    if (layer.animatedPreset === 'wiggle') tx += Math.sin(elapsedSec * 5) * 6;
  }

  return {
    opacity,
    transform: `rotate(${layer.rotation || 0}deg) translate(${tx * 0.25}px, ${ty * 0.25}px) scale(${scale})`,
  };
}

function renderBackgroundStyle(slide: StorySlide): React.CSSProperties {
  const t = slide.backgroundTreatment;
  if (t?.mode === 'gradient' && t.gradientFrom && t.gradientTo) {
    return {
      background: `linear-gradient(${t.gradientAngle ?? 160}deg, ${t.gradientFrom}, ${t.gradientTo})`,
    };
  }
  return { backgroundColor: slide.backgroundColor || '#1E1814' };
}

function ShapeSvg({ layer }: { layer: ShapeLayer }) {
  const common = { fill: layer.fillColor, stroke: layer.strokeColor || 'none', strokeWidth: layer.strokeWidth || 0 };
  if (layer.shapeType === 'circle') {
    return (
      <svg className="w-full h-full" viewBox={`0 0 ${layer.width} ${layer.height}`} preserveAspectRatio="none">
        <ellipse cx={layer.width / 2} cy={layer.height / 2} rx={layer.width / 2 - (layer.strokeWidth || 0)} ry={layer.height / 2 - (layer.strokeWidth || 0)} {...common} />
      </svg>
    );
  }
  if (layer.shapeType === 'line') {
    return (
      <svg className="w-full h-full" viewBox={`0 0 ${layer.width} ${Math.max(layer.height, 8)}`} preserveAspectRatio="none">
        <line x1="4" y1="50%" x2={layer.width - 4} y2="50%" stroke={layer.fillColor} strokeWidth={Math.max(4, layer.height)} strokeLinecap="round" />
      </svg>
    );
  }
  if (layer.shapeType === 'arrow') {
    return (
      <svg className="w-full h-full" viewBox="0 0 200 80" preserveAspectRatio="none">
        <path d="M12 40 H176 M146 14 L182 40 L146 66" fill="none" stroke={layer.fillColor} strokeWidth="14" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (layer.shapeType === 'triangle') {
    return (
      <svg className="w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        <polygon points="50,4 96,96 4,96" {...common} />
      </svg>
    );
  }
  if (layer.shapeType === 'star') {
    return (
      <svg className="w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        <polygon points="50,4 62,36 96,36 68,56 79,90 50,70 21,90 32,56 4,36 38,36" {...common} />
      </svg>
    );
  }
  return (
    <div
      className="w-full h-full"
      style={{
        backgroundColor: layer.fillColor,
        borderRadius:
          layer.shapeType === 'rectangle'
            ? 0
            : layer.shapeType === 'pill'
              ? 9999
              : `${Math.round((layer.borderRadius || 24) * 0.28)}px`,
        border: layer.strokeColor && layer.strokeWidth > 0 ? `${Math.max(1, layer.strokeWidth * 0.28)}px solid ${layer.strokeColor}` : undefined,
      }}
    />
  );
}

export function StoryCanvas({
  slide,
  allSlides,
  selectedLayerId,
  onSelectLayer,
  onUpdateLayer,
  showSafeZones,
  safeZoneDestination,
  onToggleSafeZones,
  onChangeSafeZoneDest,
}: StoryCanvasProps) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState<{
    id: string;
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [showFullscreen, setShowFullscreen] = useState(false);
  const [fullscreenSlideIdx, setFullscreenSlideIdx] = useState(0);

  const orderedLayers = useMemo(
    () => [...slide.layers].filter((l) => l.visible).sort((a, b) => a.zIndex - b.zIndex),
    [slide.layers]
  );

  const hasDecorativeOverlays = useMemo(
    () => slide.layers.some((l) => l.visible && (l.type === 'sticker' || l.type === 'gif' || l.type === 'emoji')),
    [slide.layers]
  );

  // Playback timer for animated preview
  useEffect(() => {
    if (!isPlaying) {
      setElapsedSec(0);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const duration = Math.max(slide.durationSeconds || 5, 1);
    const loop = () => {
      const e = (performance.now() - start) / 1000;
      if (e >= duration) {
        setElapsedSec(0);
        setIsPlaying(false);
        return;
      }
      setElapsedSec(e);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, slide.durationSeconds]);

  // Sequence playback in fullscreen modal
  useEffect(() => {
    if (!showFullscreen || !allSlides || allSlides.length <= 1) return;
    const active = allSlides[fullscreenSlideIdx];
    const timer = setTimeout(() => {
      setFullscreenSlideIdx((prev) => (prev + 1) % allSlides.length);
    }, Math.max((active?.durationSeconds || 5) * 1000, 1500));
    return () => clearTimeout(timer);
  }, [showFullscreen, allSlides, fullscreenSlideIdx]);

  // Pointer drag / resize handling mapped from DOM size to 1080x1920 logical coordinates
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const rect = frameRef.current?.getBoundingClientRect();
      if (!rect) return;
      const scaleX = STORY_CANVAS_WIDTH / rect.width;
      const scaleY = STORY_CANVAS_HEIGHT / rect.height;
      const dx = (e.clientX - dragging.startX) * scaleX;
      const dy = (e.clientY - dragging.startY) * scaleY;

      if (dragging.mode === 'move') {
        onUpdateLayer(dragging.id, {
          x: Math.round(dragging.origX + dx),
          y: Math.round(dragging.origY + dy),
        });
      } else {
        onUpdateLayer(dragging.id, {
          width: Math.max(48, Math.round(dragging.origW + dx)),
          height: Math.max(36, Math.round(dragging.origH + dy)),
        });
      }
    };
    const onUp = () => setDragging(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [dragging, onUpdateLayer]);

  const zone = STORY_SAFE_ZONES[safeZoneDestination];
  const zoneTopPct = (zone.top / STORY_CANVAS_HEIGHT) * 100;
  const zoneBottomPct = (zone.bottom / STORY_CANVAS_HEIGHT) * 100;
  const zoneSidePct = (zone.left / STORY_CANVAS_WIDTH) * 100;

  const renderLayerContent = (layer: StoryLayer, scaleFactor: number, allowInlineEdit: boolean) => {
    if (layer.type === 'text') {
      const t = layer as TextLayer;
      const s = t.style;
      const isEditing = allowInlineEdit && editingTextId === layer.id;
      const anim = layer.animation;
      const displayText =
        isPlaying && anim?.type === 'typewriter'
          ? t.text.slice(0, Math.round(t.text.length * Math.max(0, Math.min(1, (elapsedSec - (anim.startTimeSec + anim.delaySec)) / Math.max(anim.durationSec, 0.1)))))
          : t.text;

      const textStyle: React.CSSProperties = {
        fontFamily: `"${s.fontFamily}", sans-serif`,
        fontSize: `${Math.max(8, s.fontSize * scaleFactor)}px`,
        fontWeight: s.fontWeight,
        fontStyle: s.fontStyle,
        color: s.color,
        textAlign: s.textAlign,
        lineHeight: s.lineHeight,
        letterSpacing: `${s.letterSpacing * scaleFactor}px`,
        textTransform: s.uppercase ? 'uppercase' : 'none',
        backgroundColor: s.backgroundColor || 'transparent',
        padding: s.backgroundColor ? `${(s.backgroundPadding ?? 16) * scaleFactor}px` : undefined,
        borderRadius: s.borderRadius ? `${s.borderRadius * scaleFactor}px` : undefined,
        WebkitTextStroke: s.strokeColor && s.strokeWidth ? `${Math.max(1, s.strokeWidth * scaleFactor)}px ${s.strokeColor}` : undefined,
        paintOrder: 'stroke fill',
        textShadow: s.shadowColor && s.shadowBlur ? `0 2px ${s.shadowBlur * scaleFactor}px ${s.shadowColor}` : undefined,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        boxSizing: 'border-box',
      };

      if (isEditing) {
        return (
          <textarea
            autoFocus
            value={t.text}
            onChange={(e) => onUpdateLayer(layer.id, { text: e.target.value } as Partial<StoryLayer>)}
            onBlur={() => setEditingTextId(null)}
            onPointerDown={(e) => e.stopPropagation()}
            className="w-full h-full resize-none bg-black/25 outline-none ring-2 ring-[#C8613D] rounded"
            style={textStyle}
          />
        );
      }

      return (
        <div
          className="w-full h-full flex items-center justify-center overflow-hidden select-none"
          style={{
            justifyContent:
              s.textAlign === 'left' ? 'flex-start' : s.textAlign === 'right' ? 'flex-end' : 'center',
          }}
        >
          <span className="inline-block max-w-full" style={textStyle}>
            {displayText || 'Double-click to edit'}
          </span>
        </div>
      );
    }

    if (layer.type === 'shape') {
      return <ShapeSvg layer={layer as ShapeLayer} />;
    }

    if (layer.type === 'emoji') {
      const e = layer as EmojiLayer;
      return (
        <div
          className="w-full h-full flex items-center justify-center select-none leading-none"
          style={{ fontSize: `${e.fontSize * scaleFactor}px` }}
        >
          {e.emoji}
        </div>
      );
    }

    if (layer.type === 'sticker') {
      const st = layer as StickerLayer;
      if (st.svgMarkup) {
        return (
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(st.svgMarkup)}`}
            alt={st.label}
            className="w-full h-full object-contain pointer-events-none select-none"
            draggable={false}
          />
        );
      }
      if (st.url) {
        return (
          <img
            src={st.url}
            alt={st.label}
            className="w-full h-full object-contain pointer-events-none select-none"
            draggable={false}
          />
        );
      }
    }

    if (layer.type === 'image' || layer.type === 'gif') {
      return (
        <img
          src={layer.url}
          alt={layer.alt || 'Overlay graphic'}
          className="w-full h-full pointer-events-none select-none"
          style={{
            objectFit: layer.type === 'image' ? layer.fit : 'contain',
            borderRadius: layer.type === 'image' ? `${layer.borderRadius * scaleFactor}px` : undefined,
          }}
          draggable={false}
        />
      );
    }

    return null;
  };

  const renderMediaLayer = (s: StorySlide) => {
    if (!s.sourceMediaUrl || s.sourceMediaType === 'none') return null;
    const tf = s.mediaTransform;
    const style: React.CSSProperties = {
      objectFit: tf?.fit || 'cover',
      transform: `translate(${(tf?.offsetX || 0) * 0.28}px, ${(tf?.offsetY || 0) * 0.28}px) scale(${tf?.scale || 1})`,
    };
    if (s.sourceMediaType === 'video') {
      return (
        <video
          src={s.sourceMediaUrl}
          className="absolute inset-0 w-full h-full pointer-events-none"
          style={style}
          muted
          loop
          playsInline
          autoPlay={isPlaying}
        />
      );
    }
    return (
      <img
        src={s.sourceMediaUrl}
        alt="Story background media"
        className="absolute inset-0 w-full h-full pointer-events-none select-none"
        style={style}
        draggable={false}
      />
    );
  };

  const DOM_SCALE = 306 / STORY_CANVAS_WIDTH;
  const playPct = isPlaying
    ? Math.min(100, (elapsedSec / Math.max(slide.durationSeconds || 5, 1)) * 100)
    : 0;

  return (
    <div
      className="w-full rounded-[28px] border border-[#E6DDD0] bg-[#F5EFE6]/70 px-3 sm:px-5 py-5 flex flex-col items-center gap-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)]"
      style={{
        backgroundImage: 'radial-gradient(#D8CCBC 1px, transparent 1px)',
        backgroundSize: '18px 18px',
      }}
    >
      {/* Floating Frosted Studio Control Pill */}
      <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-full bg-[#FFFDF9]/95 backdrop-blur-md border border-[#E4DACB] p-1 shadow-[0_4px_16px_rgba(35,28,22,0.06)]">
        <button
          type="button"
          onClick={onToggleSafeZones}
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
            showSafeZones
              ? 'bg-[#FCEEE8] text-[#B24B29]'
              : 'text-[#3D2B1F] hover:bg-[#F3ECE2]'
          }`}
        >
          {showSafeZones ? <Eye className="w-3.5 h-3.5 text-[#C8613D]" /> : <EyeOff className="w-3.5 h-3.5" />}
          <span>Safe Zones</span>
        </button>

        {showSafeZones && (
          <select
            value={safeZoneDestination}
            onChange={(e) => onChangeSafeZoneDest(e.target.value as StoryDestination)}
            className="rounded-full border border-[#E2D8C8] bg-[#FAF6F0] px-2.5 py-1 text-[11px] font-semibold text-[#3D2B1F] outline-none cursor-pointer"
            aria-label="Safe zone platform"
          >
            <option value="instagram_story">Instagram 9:16</option>
            <option value="facebook_story">Facebook 9:16</option>
          </select>
        )}

        <span className="h-4 w-px bg-[#E6DDD0] mx-0.5 hidden sm:inline-block" aria-hidden="true" />

        <button
          type="button"
          onClick={() => setIsPlaying((p) => !p)}
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
            isPlaying
              ? 'bg-[#231C16] text-white'
              : 'text-[#3D2B1F] hover:bg-[#F3ECE2]'
          }`}
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5 text-amber-300" /> : <Play className="w-3.5 h-3.5 text-[#C8613D]" />}
          <span>{isPlaying ? `${elapsedSec.toFixed(1)}s / ${slide.durationSeconds}s` : 'Animate'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setFullscreenSlideIdx(0);
            setShowFullscreen(true);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold text-[#3D2B1F] hover:bg-[#F3ECE2] transition-colors cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5" />
          <span>Full Preview</span>
        </button>
      </div>

      {/* Sculpted Obsidian Device Bezel */}
      <div className="rounded-[40px] p-[9px] bg-gradient-to-b from-[#332B25] via-[#1C1714] to-[#26201B] shadow-[0_24px_60px_-14px_rgba(26,22,18,0.42),0_0_0_1px_rgba(255,255,255,0.08)_inset]">
        {/* 9:16 Interactive Frame */}
        <div
          ref={frameRef}
          onPointerDown={() => {
            onSelectLayer(null);
            setEditingTextId(null);
          }}
          className="relative rounded-[31px] overflow-hidden select-none"
          style={{
            width: '306px',
            height: '544px',
            ...renderBackgroundStyle(slide),
          }}
        >
          {/* Decorative Dynamic Island pill (never exported) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 w-[78px] h-[18px] rounded-full bg-black/80 z-[1000]"
          />

          {/* Live Playback Progress Track (never exported) */}
          {isPlaying && (
            <div className="pointer-events-none absolute top-1 left-3 right-3 h-[2.5px] rounded-full bg-white/25 overflow-hidden z-[1001]">
              <div
                className="h-full rounded-full bg-[#D96B43]"
                style={{ width: `${playPct}%` }}
              />
            </div>
          )}

          {renderMediaLayer(slide)}

          {/* Editable Layers */}
          {orderedLayers.map((layer) => {
            const isSelected = layer.id === selectedLayerId;
            const animStyle = getPreviewAnimStyle(layer, isPlaying, elapsedSec);

            return (
              <div
                key={layer.id}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSelectLayer(layer.id);
                  if (layer.locked || isPlaying) return;
                  setDragging({
                    id: layer.id,
                    mode: 'move',
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: layer.x,
                    origY: layer.y,
                    origW: layer.width,
                    origH: layer.height,
                  });
                }}
                onDoubleClick={(e) => {
                  if (layer.type === 'text' && !layer.locked) {
                    e.stopPropagation();
                    setEditingTextId(layer.id);
                  }
                }}
                style={{
                  position: 'absolute',
                  left: `${(layer.x / STORY_CANVAS_WIDTH) * 100}%`,
                  top: `${(layer.y / STORY_CANVAS_HEIGHT) * 100}%`,
                  width: `${(layer.width / STORY_CANVAS_WIDTH) * 100}%`,
                  height: `${(layer.height / STORY_CANVAS_HEIGHT) * 100}%`,
                  zIndex: layer.zIndex,
                  opacity: layer.opacity,
                  transform: `rotate(${layer.rotation || 0}deg)`,
                  cursor: layer.locked ? 'not-allowed' : 'move',
                  ...animStyle,
                }}
                className={isSelected ? 'ring-2 ring-[#C8613D] ring-offset-2 ring-offset-transparent rounded-sm' : ''}
              >
                {renderLayerContent(layer, DOM_SCALE, true)}

                {/* Resize handle */}
                {isSelected && !layer.locked && !isPlaying && (
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setDragging({
                        id: layer.id,
                        mode: 'resize',
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: layer.x,
                        origY: layer.y,
                        origW: layer.width,
                        origH: layer.height,
                      });
                    }}
                    title="Drag to resize"
                    className="absolute -bottom-2 -right-2 w-4.5 h-4.5 w-[18px] h-[18px] rounded-full bg-[#C8613D] border-2 border-white cursor-nwse-resize shadow-md"
                  />
                )}
              </div>
            );
          })}

          {/* Safe-zone guides (NEVER burned into exported media) */}
          {showSafeZones && (
            <div className="absolute inset-0 pointer-events-none z-[999]">
              <div
                className="absolute top-0 left-0 right-0 bg-amber-400/10 border-b border-dashed border-amber-200/75 flex items-end justify-center pb-1.5"
                style={{ height: `${zoneTopPct}%` }}
              >
                <span className="text-[8.5px] font-bold uppercase tracking-wider text-amber-50 bg-black/45 backdrop-blur-sm px-2 py-0.5 rounded-full">
                  Header Safe Zone
                </span>
              </div>
              <div
                className="absolute bottom-0 left-0 right-0 bg-amber-400/10 border-t border-dashed border-amber-200/75 flex items-start justify-center pt-1.5"
                style={{ height: `${zoneBottomPct}%` }}
              >
                <span className="text-[8.5px] font-bold uppercase tracking-wider text-amber-50 bg-black/45 backdrop-blur-sm px-2 py-0.5 rounded-full">
                  Reply / Controls Zone
                </span>
              </div>
              <div
                className="absolute top-0 bottom-0 left-0 border-r border-dashed border-amber-200/35"
                style={{ width: `${zoneSidePct}%` }}
              />
              <div
                className="absolute top-0 bottom-0 right-0 border-l border-dashed border-amber-200/35"
                style={{ width: `${zoneSidePct}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {/* Flattened Overlay Transparency Indicator */}
      <div className="flex flex-col items-center gap-1.5 text-center max-w-[324px]">
        <p className="text-[10.5px] font-medium text-[#6E5A48] bg-[#FFFDF9]/90 border border-[#E6DDD0] rounded-full px-3 py-1">
          1080×1920 (9:16) · Drag to move · Double-click text to edit
        </p>
        {hasDecorativeOverlays && (
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50/95 border border-amber-200 text-[10px] text-amber-900">
            <ShieldAlert className="w-3 h-3 shrink-0 text-amber-700" />
            <span>Overlays flatten into final media (not native interactive stickers)</span>
          </div>
        )}
        {slide.renderStatus === 'ready' && slide.renderedUrl && (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-800">
            Rendered ({slide.renderedMimeType?.includes('video') ? 'Video' : 'JPEG'}) ready to publish
          </span>
        )}
      </div>

      {/* Full-screen sequence preview modal */}
      {showFullscreen && (
        <div className="fixed inset-0 z-50 bg-black/85 flex flex-col items-center justify-center p-4">
          <button
            type="button"
            onClick={() => setShowFullscreen(false)}
            className="absolute top-5 right-5 p-2 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
            aria-label="Close preview"
          >
            <X className="w-5 h-5" />
          </button>

          {allSlides && allSlides.length > 1 && (
            <div className="flex gap-1.5 w-[320px] mb-3">
              {allSlides.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setFullscreenSlideIdx(idx)}
                  className={`h-1.5 flex-1 rounded-full cursor-pointer ${idx === fullscreenSlideIdx ? 'bg-white' : 'bg-white/30'}`}
                  aria-label={`Preview slide ${idx + 1}`}
                />
              ))}
            </div>
          )}

          {(() => {
            const previewSlide = (allSlides && allSlides[fullscreenSlideIdx]) || slide;
            const fsScale = 342 / STORY_CANVAS_WIDTH;
            return (
              <div
                className="relative rounded-3xl overflow-hidden shadow-2xl border border-white/20"
                style={{ width: '342px', height: '608px', ...renderBackgroundStyle(previewSlide) }}
              >
                {renderMediaLayer(previewSlide)}
                {[...previewSlide.layers]
                  .filter((l) => l.visible)
                  .sort((a, b) => a.zIndex - b.zIndex)
                  .map((layer) => (
                    <div
                      key={layer.id}
                      style={{
                        position: 'absolute',
                        left: `${(layer.x / STORY_CANVAS_WIDTH) * 100}%`,
                        top: `${(layer.y / STORY_CANVAS_HEIGHT) * 100}%`,
                        width: `${(layer.width / STORY_CANVAS_WIDTH) * 100}%`,
                        height: `${(layer.height / STORY_CANVAS_HEIGHT) * 100}%`,
                        zIndex: layer.zIndex,
                        opacity: layer.opacity,
                        transform: `rotate(${layer.rotation || 0}deg)`,
                      }}
                    >
                      {renderLayerContent(layer, fsScale, false)}
                    </div>
                  ))}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
