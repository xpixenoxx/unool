'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Maximize2, Pause, Play, ShieldAlert, X } from 'lucide-react';
import { UnoolSelect } from '@/components/ui/unool-select';
import {
  STORY_CANVAS_HEIGHT,
  STORY_CANVAS_WIDTH,
  STORY_SAFE_ZONES,
  type DrawingLayer,
  type EmojiLayer,
  type PrivacyLayer,
  type ShapeLayer,
  type StickerLayer,
  type StoryDestination,
  type StoryLayer,
  type StorySlide,
  type TextLayer,
} from '@/lib/stories/schemas';
import {
  buildCssMediaFilter,
  getEffectiveVignette,
  getMediaTintOverlay,
} from '@/lib/stories/mediaFilters';
import { computeSlideTransitionState } from '@/lib/stories/renderer';

export interface StoryDrawingToolConfig {
  active: boolean;
  color: string;
  strokeWidth: number;
  brushMode: 'pen' | 'highlighter';
}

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
  drawingConfig?: StoryDrawingToolConfig;
  onCommitDrawingLayer?: (layer: DrawingLayer) => void;
  onVideoDurationLoaded?: (durationSec: number) => void;
  onVideoTimeUpdate?: (currentTimeSec: number) => void;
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

function buildSmoothPathFromPoints(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

function MediaLookOverlays({ slide }: { slide: StorySlide }) {
  const tf = slide.mediaTransform;
  if (!tf) return null;
  const tint = getMediaTintOverlay(tf);
  const vignette = getEffectiveVignette(tf);
  const frame = tf.framePreset || 'none';

  return (
    <>
      {tint && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{ backgroundColor: tint.color, opacity: tint.opacity }}
        />
      )}
      {vignette > 0 && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            background: `radial-gradient(circle at center, rgba(0,0,0,0) 34%, rgba(0,0,0,${Math.min(
              0.78,
              (vignette / 100) * 0.72
            ).toFixed(3)}) 100%)`,
          }}
        />
      )}
      {frame === 'thin_border' && (
        <div
          aria-hidden="true"
          className="absolute pointer-events-none border-2 border-[#FFFDF9]/90"
          style={{ inset: '4% 4%' }}
        />
      )}
      {frame === 'polaroid' && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            borderTop: '30px solid #FFFDF9',
            borderLeft: '17px solid #FFFDF9',
            borderRight: '17px solid #FFFDF9',
            borderBottom: '79px solid #FFFDF9',
            boxShadow: 'inset 0 0 0 1px rgba(35,28,22,0.08)',
          }}
        />
      )}
      {frame === 'matte_rounded' && (
        <div
          aria-hidden="true"
          className="absolute pointer-events-none"
          style={{
            inset: '4.5% 5.5%',
            borderRadius: '18px',
            boxShadow: '0 0 0 60px #F5EFE6',
          }}
        />
      )}
      {frame === 'cinematic_bars' && (
        <>
          <div
            aria-hidden="true"
            className="absolute top-0 left-0 right-0 bg-[#0B0908] pointer-events-none"
            style={{ height: '11.5%' }}
          />
          <div
            aria-hidden="true"
            className="absolute bottom-0 left-0 right-0 bg-[#0B0908] pointer-events-none"
            style={{ height: '11.5%' }}
          />
        </>
      )}
    </>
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
  drawingConfig,
  onCommitDrawingLayer,
  onVideoDurationLoaded,
  onVideoTimeUpdate,
}: StoryCanvasProps) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [liveStroke, setLiveStroke] = useState<Array<{ x: number; y: number }> | null>(null);
  const liveStrokeRef = useRef<Array<{ x: number; y: number }>>([]);
  const [dragging, setDragging] = useState<{
    id: string;
    layerType: StoryLayer['type'];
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
  const [fullscreenElapsedSec, setFullscreenElapsedSec] = useState(0);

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

  // Sync preview video with trim start/end and original volume
  useEffect(() => {
    const v = videoRef.current;
    if (!v || slide.sourceMediaType !== 'video') return;
    const vol = slide.mediaTransform?.originalVideoVolume ?? 1;
    v.volume = Math.max(0, Math.min(1, vol));
    v.muted = !isPlaying || vol <= 0;
  }, [isPlaying, slide.sourceMediaType, slide.mediaTransform?.originalVideoVolume]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || slide.sourceMediaType !== 'video' || isPlaying) return;
    const trimStart = slide.mediaTransform?.trimStartSec ?? 0;
    if (Number.isFinite(trimStart) && Math.abs(v.currentTime - trimStart) > 0.15) {
      try {
        v.currentTime = trimStart;
      } catch {
        // ignore before metadata loaded
      }
    }
  }, [slide.sourceMediaType, slide.mediaTransform?.trimStartSec, isPlaying]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || slide.sourceMediaType !== 'video') return;
    if (isPlaying) {
      const trimStart = slide.mediaTransform?.trimStartSec ?? 0;
      const trimEnd = slide.mediaTransform?.trimEndSec;
      if (v.currentTime < trimStart || (typeof trimEnd === 'number' && v.currentTime >= trimEnd)) {
        try {
          v.currentTime = trimStart;
        } catch {
          // ignore
        }
      }
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [isPlaying, slide.sourceMediaType, slide.mediaTransform?.trimStartSec, slide.mediaTransform?.trimEndSec]);

  // Per-slide elapsed timer in Full Preview so transitions & layer animations play live
  useEffect(() => {
    if (!showFullscreen) {
      setFullscreenElapsedSec(0);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const active = (allSlides && allSlides[fullscreenSlideIdx]) || slide;
    const maxSec = Math.max(active?.durationSeconds || 5, 1.5);
    const loop = () => {
      const e = (performance.now() - start) / 1000;
      setFullscreenElapsedSec(Math.min(e, maxSec));
      if (e < maxSec) {
        raf = requestAnimationFrame(loop);
      }
    };
    setFullscreenElapsedSec(0);
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [showFullscreen, fullscreenSlideIdx, allSlides, slide]);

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
      } else if (dragging.layerType === 'emoji') {
        const boxSize = Math.max(48, Math.min(640, Math.round(Math.max(dragging.origW + dx, dragging.origH + dy))));
        const fontSize = Math.max(24, Math.min(520, Math.round(boxSize * 0.74)));
        onUpdateLayer(dragging.id, {
          width: boxSize,
          height: boxSize,
          fontSize,
        } as Partial<StoryLayer>);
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

    if (layer.type === 'drawing') {
      const d = layer as DrawingLayer;
      const viewW = Math.max(1, d.width);
      const viewH = Math.max(1, d.height);
      const scaledPts = d.points.map((p) => ({ x: p.x * viewW, y: p.y * viewH }));
      const pathD = buildSmoothPathFromPoints(scaledPts);
      return (
        <svg
          className="w-full h-full overflow-visible pointer-events-none select-none"
          viewBox={`0 0 ${viewW} ${viewH}`}
          preserveAspectRatio="none"
        >
          <path
            d={pathD}
            fill="none"
            stroke={d.strokeColor || '#FFFFFF'}
            strokeWidth={Math.max(2, d.strokeWidth || 12)}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={d.brushMode === 'highlighter' ? 0.42 : 1}
          />
        </svg>
      );
    }

    if (layer.type === 'privacy') {
      const p = layer as PrivacyLayer;
      const radiusPx = `${Math.round((p.borderRadius || 0) * scaleFactor)}px`;
      if (p.effect === 'pixelate') {
        const blockPx = Math.max(5, Math.round((p.intensity || 16) * 1.4 * scaleFactor));
        return (
          <div
            className="w-full h-full pointer-events-none select-none"
            style={{
              borderRadius: radiusPx,
              backdropFilter: `blur(${Math.max(2, (p.intensity || 16) * 0.48 * scaleFactor).toFixed(1)}px) contrast(1.18)`,
              WebkitBackdropFilter: `blur(${Math.max(2, (p.intensity || 16) * 0.48 * scaleFactor).toFixed(1)}px) contrast(1.18)`,
              backgroundImage: `linear-gradient(to right, rgba(20,17,15,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(20,17,15,0.22) 1px, transparent 1px)`,
              backgroundSize: `${blockPx}px ${blockPx}px`,
              backgroundColor: 'rgba(255,255,255,0.06)',
            }}
          />
        );
      }
      return (
        <div
          className="w-full h-full pointer-events-none select-none"
          style={{
            borderRadius: radiusPx,
            backdropFilter: `blur(${Math.max(3, (p.intensity || 16) * scaleFactor).toFixed(1)}px)`,
            WebkitBackdropFilter: `blur(${Math.max(3, (p.intensity || 16) * scaleFactor).toFixed(1)}px)`,
            backgroundColor: 'rgba(255,255,255,0.08)',
          }}
        />
      );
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

  const renderMediaLayer = (s: StorySlide, attachRef = false) => {
    if (!s.sourceMediaUrl || s.sourceMediaType === 'none') return null;
    const tf = s.mediaTransform;
    const cssFilter = buildCssMediaFilter(tf);
    const rot = tf?.rotation || 0;
    const sx = tf?.flipX ? -1 : 1;
    const sy = tf?.flipY ? -1 : 1;
    const style: React.CSSProperties = {
      objectFit: tf?.fit || 'cover',
      transform: `translate(${(tf?.offsetX || 0) * 0.28}px, ${(tf?.offsetY || 0) * 0.28}px) scale(${tf?.scale || 1}) rotate(${rot}deg) scaleX(${sx}) scaleY(${sy})`,
      filter: cssFilter !== 'none' ? cssFilter : undefined,
    };
    return (
      <>
        {s.sourceMediaType === 'video' ? (
          <video
            ref={attachRef ? videoRef : undefined}
            src={s.sourceMediaUrl}
            className="absolute inset-0 w-full h-full pointer-events-none"
            style={style}
            muted={!attachRef || !isPlaying || (tf?.originalVideoVolume ?? 1) <= 0}
            loop
            playsInline
            autoPlay={attachRef ? isPlaying : false}
            onLoadedMetadata={(e) => {
              if (!attachRef) return;
              const dur = e.currentTarget.duration;
              if (Number.isFinite(dur) && dur > 0) {
                onVideoDurationLoaded?.(dur);
              }
            }}
            onTimeUpdate={(e) => {
              if (!attachRef) return;
              const v = e.currentTarget;
              onVideoTimeUpdate?.(v.currentTime);
              const trimStart = tf?.trimStartSec ?? 0;
              const trimEnd = tf?.trimEndSec;
              if (typeof trimEnd === 'number' && Number.isFinite(trimEnd) && v.currentTime >= trimEnd) {
                v.currentTime = trimStart;
                if (!isPlaying) v.pause();
              }
            }}
          />
        ) : (
          <img
            src={s.sourceMediaUrl}
            alt="Story background media"
            className="absolute inset-0 w-full h-full pointer-events-none select-none"
            style={style}
            draggable={false}
          />
        )}
        <MediaLookOverlays slide={s} />
      </>
    );
  };

  const toCanvasCoords = (clientX: number, clientY: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = Math.max(0, Math.min(STORY_CANVAS_WIDTH, ((clientX - rect.left) / rect.width) * STORY_CANVAS_WIDTH));
    const y = Math.max(0, Math.min(STORY_CANVAS_HEIGHT, ((clientY - rect.top) / rect.height) * STORY_CANVAS_HEIGHT));
    return { x, y };
  };

  const handleDrawPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawingConfig?.active) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toCanvasCoords(e.clientX, e.clientY);
    if (!pt) return;
    liveStrokeRef.current = [pt];
    setLiveStroke([pt]);
  };

  const handleDrawPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawingConfig?.active || !liveStroke) return;
    e.stopPropagation();
    const pt = toCanvasCoords(e.clientX, e.clientY);
    if (!pt) return;
    const prev = liveStrokeRef.current;
    const last = prev[prev.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 4) return;
    const next = prev.length >= 1499 ? prev : [...prev, pt];
    liveStrokeRef.current = next;
    setLiveStroke(next);
  };

  const handleDrawPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawingConfig?.active) return;
    e.stopPropagation();
    const pts = liveStrokeRef.current;
    liveStrokeRef.current = [];
    setLiveStroke(null);
    if (pts.length < 2 || !onCommitDrawingLayer) return;

    const pad = Math.max(12, Math.round(drawingConfig.strokeWidth * 1.1));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    const bx = Math.max(0, Math.round(minX - pad));
    const by = Math.max(0, Math.round(minY - pad));
    const bw = Math.max(32, Math.min(STORY_CANVAS_WIDTH - bx, Math.round(maxX - minX + pad * 2)));
    const bh = Math.max(32, Math.min(STORY_CANVAS_HEIGHT - by, Math.round(maxY - minY + pad * 2)));
    const normalized = pts.map((p) => ({
      x: Math.max(0, Math.min(1, (p.x - bx) / bw)),
      y: Math.max(0, Math.min(1, (p.y - by) / bh)),
    }));
    const maxZ = slide.layers.reduce((m, l) => Math.max(m, l.zIndex), 0);

    onCommitDrawingLayer({
      id: `drw-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      type: 'drawing',
      points: normalized,
      strokeColor: drawingConfig.color,
      strokeWidth: drawingConfig.strokeWidth,
      brushMode: drawingConfig.brushMode,
      x: bx,
      y: by,
      width: bw,
      height: bh,
      rotation: 0,
      zIndex: maxZ + 1,
      opacity: 1,
      locked: false,
      visible: true,
      animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
    });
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
          <UnoolSelect
            value={safeZoneDestination}
            onValueChange={(next) => onChangeSafeZoneDest(next as StoryDestination)}
            variant="pill"
            size="xs"
            searchable={false}
            aria-label="Safe zone platform"
            options={[
              { value: 'instagram_story', label: 'Instagram 9:16' },
              { value: 'facebook_story', label: 'Facebook 9:16' },
            ]}
          />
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
        {(() => {
          const slideTr = isPlaying
            ? computeSlideTransitionState(slide.transition, elapsedSec)
            : { active: false, opacity: 1, translateXPct: 0, scale: 1 };
          return (
            <div
              ref={frameRef}
              onPointerDown={() => {
                if (drawingConfig?.active) return;
                onSelectLayer(null);
                setEditingTextId(null);
              }}
              className="relative isolate rounded-[31px] overflow-hidden select-none"
              style={{
                width: '306px',
                height: '544px',
                backgroundColor: slideTr.active ? '#0B0908' : undefined,
              }}
            >
              {/* Decorative Dynamic Island pill (never exported) */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 w-[78px] h-[18px] rounded-full bg-black/80 z-40"
              />

              {/* Live Playback Progress Track (never exported) */}
              {isPlaying && (
                <div className="pointer-events-none absolute top-1 left-3 right-3 h-[2.5px] rounded-full bg-white/25 overflow-hidden z-40">
                  <div
                    className="h-full rounded-full bg-[#D96B43]"
                    style={{ width: `${playPct}%` }}
                  />
                </div>
              )}

              <div
                className="absolute inset-0"
                style={{
                  ...renderBackgroundStyle(slide),
                  opacity: slideTr.opacity,
                  transform: slideTr.active
                    ? `translateX(${slideTr.translateXPct}%) scale(${slideTr.scale})`
                    : undefined,
                  willChange: slideTr.active ? 'transform, opacity' : undefined,
                }}
              >
                {renderMediaLayer(slide, true)}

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
                          layerType: layer.type,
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
                              layerType: layer.type,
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
              </div>

              {/* Freehand Drawing Capture Overlay */}
              {drawingConfig?.active && (
                <div
                  onPointerDown={handleDrawPointerDown}
                  onPointerMove={handleDrawPointerMove}
                  onPointerUp={handleDrawPointerUp}
                  onPointerCancel={handleDrawPointerUp}
                  className="absolute inset-0 z-20 cursor-crosshair touch-none"
                  aria-label="Freehand drawing canvas"
                >
                  {liveStroke && liveStroke.length >= 2 && (
                    <svg
                      className="w-full h-full pointer-events-none"
                      viewBox={`0 0 ${STORY_CANVAS_WIDTH} ${STORY_CANVAS_HEIGHT}`}
                      preserveAspectRatio="none"
                    >
                      <path
                        d={buildSmoothPathFromPoints(liveStroke)}
                        fill="none"
                        stroke={drawingConfig.color}
                        strokeWidth={Math.max(2, drawingConfig.strokeWidth)}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={drawingConfig.brushMode === 'highlighter' ? 0.42 : 1}
                      />
                    </svg>
                  )}
                </div>
              )}

              {/* Safe-zone guides (NEVER burned into exported media) */}
              {showSafeZones && (
                <div className="absolute inset-0 pointer-events-none z-30">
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
          );
        })()}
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
        <div className="fixed inset-0 z-[1100] bg-black/85 flex flex-col items-center justify-center p-4">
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
            const fsTr = computeSlideTransitionState(previewSlide.transition, fullscreenElapsedSec);
            return (
              <div
                className="relative rounded-3xl overflow-hidden shadow-2xl border border-white/20 bg-[#0B0908]"
                style={{ width: '342px', height: '608px' }}
              >
                <div
                  className="absolute inset-0"
                  style={{
                    ...renderBackgroundStyle(previewSlide),
                    opacity: fsTr.opacity,
                    transform: fsTr.active
                      ? `translateX(${fsTr.translateXPct}%) scale(${fsTr.scale})`
                      : undefined,
                    willChange: fsTr.active ? 'transform, opacity' : undefined,
                  }}
                >
                  {renderMediaLayer(previewSlide)}
                  {[...previewSlide.layers]
                    .filter((l) => l.visible)
                    .sort((a, b) => a.zIndex - b.zIndex)
                    .map((layer) => {
                      const animStyle = getPreviewAnimStyle(layer, true, fullscreenElapsedSec);
                      return (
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
                            ...animStyle,
                          }}
                        >
                          {renderLayerContent(layer, fsScale, false)}
                        </div>
                      );
                    })}
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
