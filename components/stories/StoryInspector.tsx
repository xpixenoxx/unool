'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { UnoolSelect } from '@/components/ui/unool-select';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Music,
  PenTool,
  Plus,
  RotateCcw,
  RotateCw,
  Scissors,
  ShieldAlert,
  SlidersHorizontal,
  Smile,
  Trash2,
  Type,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  STORY_ANIMATION_EASINGS,
  STORY_ANIMATION_TYPES,
  STORY_FONT_FAMILIES,
  STORY_SHAPE_TYPES,
  type AiDesignVariation,
  type PrivacyLayer,
  type StoryAudioConfig,
  type StoryFontFamily,
  type StoryLayer,
  type StoryMediaAdjustments,
  type StoryMediaAsset,
  type StoryShapeType,
  type StorySlide,
  type TextLayer,
} from '@/lib/stories/schemas';
import {
  DEFAULT_MEDIA_ADJUSTMENTS,
  STORY_FILTER_META,
  STORY_FRAME_META,
  hasActiveMediaLook,
} from '@/lib/stories/mediaFilters';
import type { StoryDrawingToolConfig } from './StoryCanvas';
import {
  BUILTIN_STORY_STICKERS,
  CURATED_STORY_EMOJIS,
  NATIVE_STICKER_LIMITATIONS,
} from '@/lib/stories/stickers';
import { StoryAiDesignsPanel } from './StoryAiDesignsPanel';
import { StoryAudioPanel } from './StoryAudioPanel';

type InspectorTab = 'media' | 'text' | 'graphics' | 'ai' | 'audio' | 'layers';

interface StoryInspectorProps {
  slide: StorySlide;
  selectedLayerId: string | null;
  mediaLibrary: StoryMediaAsset[];
  onLoadMediaLibrary: () => void;
  onUpdateSlide: (patch: Partial<StorySlide>) => void;
  onAddLayer: (layer: StoryLayer) => void;
  onUpdateLayer: (id: string, patch: Partial<StoryLayer>, recordHistory?: boolean) => void;
  onDeleteLayer: (id: string) => void;
  onDuplicateLayer: (id: string) => void;
  onReorderLayer: (id: string, dir: 'up' | 'down' | 'front' | 'back') => void;
  onSelectLayer: (id: string | null) => void;
  onApplyAiVariation: (variation: AiDesignVariation, applyToAll?: boolean) => void;
  onPreviewLayerChange?: (preview: { layerId: string; patch: Partial<StoryLayer> } | null) => void;
  onUploadFile: (
    file: File,
    kind: 'source' | 'audio' | 'sticker'
  ) => Promise<{ id: string; url: string; filename: string; mimeType: string; durationSeconds?: number | null }>;
  videoSourceDurationSec?: number | null;
  videoCurrentTimeSec?: number;
  onSplitVideoSlide?: (splitAtSec: number) => void;
  drawingConfig?: StoryDrawingToolConfig;
  onChangeDrawingConfig?: (next: StoryDrawingToolConfig) => void;
  onClearDrawings?: () => void;
}

const QUICK_COLOR_SWATCHES = [
  '#FFFFFF',
  '#14110F',
  '#C8613D',
  '#EAB308',
  '#EF4444',
  '#22C55E',
  '#3B82F6',
  '#A855F7',
] as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeHexInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.startsWith('#') ? trimmed.toUpperCase() : `#${trimmed.toUpperCase()}`;
}

interface TextStyleDraft {
  text: string;
  fontFamily: StoryFontFamily;
  textAlign: 'left' | 'center' | 'right';
  fontSize: number;
  opacity: number;
  color: string;
  highlightEnabled: boolean;
  backgroundColor: string;
  outlineEnabled: boolean;
  strokeColor: string;
  strokeWidth: number;
  animationType: StoryLayer['animation']['type'];
  animationEasing: StoryLayer['animation']['easing'];
  delaySec: number;
  durationSec: number;
}

function buildTextDraftFromLayer(layer: TextLayer): TextStyleDraft {
  return {
    text: layer.text,
    fontFamily: layer.style.fontFamily,
    textAlign: layer.style.textAlign,
    fontSize: layer.style.fontSize,
    opacity: layer.opacity,
    color: layer.style.color || '#FFFFFF',
    highlightEnabled: Boolean(layer.style.backgroundColor),
    backgroundColor: layer.style.backgroundColor || '#C8613D',
    outlineEnabled: Boolean(layer.style.strokeColor && (layer.style.strokeWidth ?? 0) > 0),
    strokeColor: layer.style.strokeColor || '#14110F',
    strokeWidth: layer.style.strokeWidth && layer.style.strokeWidth > 0 ? layer.style.strokeWidth : 6,
    animationType: layer.animation.type,
    animationEasing: layer.animation.easing,
    delaySec: layer.animation.delaySec,
    durationSec: layer.animation.durationSec,
  };
}

function buildTextLayerPatchFromDraft(layer: TextLayer, draft: TextStyleDraft): Partial<TextLayer> {
  const nextColor = HEX_COLOR_RE.test(draft.color) ? draft.color : layer.style.color;
  const nextBg = draft.highlightEnabled
    ? HEX_COLOR_RE.test(draft.backgroundColor)
      ? draft.backgroundColor
      : '#C8613D'
    : undefined;
  const nextStroke = draft.outlineEnabled
    ? HEX_COLOR_RE.test(draft.strokeColor)
      ? draft.strokeColor
      : '#14110F'
    : undefined;

  return {
    text: draft.text,
    opacity: draft.opacity,
    style: {
      ...layer.style,
      fontFamily: draft.fontFamily,
      textAlign: draft.textAlign,
      fontSize: draft.fontSize,
      color: nextColor,
      backgroundColor: nextBg,
      backgroundPadding: nextBg ? layer.style.backgroundPadding ?? 18 : undefined,
      borderRadius: nextBg ? layer.style.borderRadius ?? 20 : undefined,
      strokeColor: nextStroke,
      strokeWidth: nextStroke ? draft.strokeWidth : undefined,
    },
    animation: {
      ...layer.animation,
      type: draft.animationType,
      easing: draft.animationEasing,
      delaySec: draft.delaySec,
      durationSec: draft.durationSec,
    },
  };
}

function ColorSwatchField({
  label,
  value,
  onChange,
  disabled,
  toggle,
  testIdPrefix,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  disabled?: boolean;
  toggle?: { enabled: boolean; onToggle: (next: boolean) => void };
  testIdPrefix: string;
}) {
  const [hexText, setHexText] = useState(value.toUpperCase());

  useEffect(() => {
    setHexText(value.toUpperCase());
  }, [value]);

  const pickerValue = HEX_COLOR_RE.test(value) ? value : '#C8613D';

  return (
    <div className="rounded-lg border border-[#E8E0D4] bg-[#FAF7F2]/70 p-2 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold text-[#3D2B1F]">{label}</span>
        {toggle && (
          <button
            type="button"
            data-testid={`${testIdPrefix}-toggle`}
            onClick={() => toggle.onToggle(!toggle.enabled)}
            aria-pressed={toggle.enabled}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold border transition-colors cursor-pointer ${
              toggle.enabled
                ? 'bg-[#C8613D] text-white border-[#C8613D]'
                : 'bg-white text-[#6E5A48] border-[#DDD2C0] hover:bg-[#F3EAD9]'
            }`}
          >
            {toggle.enabled ? 'On' : 'Off'}
          </button>
        )}
      </div>

      {!disabled && (
        <>
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              aria-label={`${label} picker`}
              data-testid={`${testIdPrefix}-picker`}
              value={pickerValue}
              onChange={(e) => {
                const next = e.target.value.toUpperCase();
                setHexText(next);
                onChange(next);
              }}
              className="w-8 h-7 rounded border border-[#DDD2C0] bg-white p-0.5 cursor-pointer shrink-0"
            />
            <input
              type="text"
              aria-label={`${label} hex`}
              data-testid={`${testIdPrefix}-hex`}
              value={hexText}
              maxLength={7}
              placeholder="#C8613D"
              onChange={(e) => {
                const normalized = normalizeHexInput(e.target.value);
                setHexText(normalized);
                if (HEX_COLOR_RE.test(normalized)) {
                  onChange(normalized);
                }
              }}
              onBlur={() => {
                if (!HEX_COLOR_RE.test(hexText)) {
                  setHexText(pickerValue.toUpperCase());
                }
              }}
              className="flex-1 min-w-0 rounded border border-[#DDD2C0] bg-white px-2 py-1 text-[11px] font-mono text-[#231C16]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {QUICK_COLOR_SWATCHES.map((swatch) => {
              const active = pickerValue.toUpperCase() === swatch.toUpperCase();
              return (
                <button
                  key={swatch}
                  type="button"
                  title={`Use ${swatch}`}
                  aria-label={`${label} swatch ${swatch}`}
                  data-testid={`${testIdPrefix}-swatch-${swatch.slice(1)}`}
                  onClick={() => {
                    setHexText(swatch.toUpperCase());
                    onChange(swatch.toUpperCase());
                  }}
                  className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                    active
                      ? 'scale-110 ring-2 ring-[#C8613D] ring-offset-1 border-[#231C16]'
                      : 'border-[#C8B7A6] hover:scale-105'
                  }`}
                  style={{ backgroundColor: swatch }}
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function StoryInspector({
  slide,
  selectedLayerId,
  mediaLibrary,
  onLoadMediaLibrary,
  onUpdateSlide,
  onAddLayer,
  onUpdateLayer,
  onDeleteLayer,
  onDuplicateLayer,
  onReorderLayer,
  onSelectLayer,
  onApplyAiVariation,
  onPreviewLayerChange,
  onUploadFile,
  videoSourceDurationSec,
  videoCurrentTimeSec = 0,
  onSplitVideoSlide,
  drawingConfig,
  onChangeDrawingConfig,
  onClearDrawings,
}: StoryInspectorProps) {
  const [showAdjustments, setShowAdjustments] = useState(true);
  const [tab, setTab] = useState<InspectorTab>('media');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadingSticker, setUploadingSticker] = useState(false);
  const [stickerSearch, setStickerSearch] = useState('');
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const stickerInputRef = useRef<HTMLInputElement | null>(null);

  const selectedLayer = slide.layers.find((l) => l.id === selectedLayerId) || null;
  const maxZ = slide.layers.reduce((m, l) => Math.max(m, l.zIndex), 0);

  const selectedTextLayer = selectedLayer && selectedLayer.type === 'text' ? selectedLayer : null;
  const [textDraft, setTextDraft] = useState<TextStyleDraft | null>(() =>
    selectedTextLayer ? buildTextDraftFromLayer(selectedTextLayer) : null
  );
  const [justApplied, setJustApplied] = useState(false);
  const onPreviewLayerChangeRef = useRef(onPreviewLayerChange);
  useEffect(() => {
    onPreviewLayerChangeRef.current = onPreviewLayerChange;
  }, [onPreviewLayerChange]);

  // Clear stale live preview on unmount
  useEffect(() => {
    return () => {
      onPreviewLayerChangeRef.current?.(null);
    };
  }, []);

  // Sync draft when switching selected layer
  useEffect(() => {
    if (selectedTextLayer) {
      setTextDraft(buildTextDraftFromLayer(selectedTextLayer));
      setJustApplied(false);
    } else {
      setTextDraft(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTextLayer?.id, slide.id]);

  // Keep draft text synced if the user double-click-edits inline on the canvas
  useEffect(() => {
    if (!selectedTextLayer) return;
    setTextDraft((prev) =>
      prev && prev.text !== selectedTextLayer.text ? { ...prev, text: selectedTextLayer.text } : prev
    );
  }, [selectedTextLayer?.text]);

  const hasTextChanges = useMemo(() => {
    if (!selectedTextLayer || !textDraft) return false;
    const baseline = buildTextDraftFromLayer(selectedTextLayer);
    return (
      baseline.text !== textDraft.text ||
      baseline.fontFamily !== textDraft.fontFamily ||
      baseline.textAlign !== textDraft.textAlign ||
      baseline.fontSize !== textDraft.fontSize ||
      baseline.opacity !== textDraft.opacity ||
      baseline.color.toUpperCase() !== textDraft.color.toUpperCase() ||
      baseline.highlightEnabled !== textDraft.highlightEnabled ||
      (textDraft.highlightEnabled &&
        baseline.backgroundColor.toUpperCase() !== textDraft.backgroundColor.toUpperCase()) ||
      baseline.outlineEnabled !== textDraft.outlineEnabled ||
      (textDraft.outlineEnabled &&
        (baseline.strokeColor.toUpperCase() !== textDraft.strokeColor.toUpperCase() ||
          baseline.strokeWidth !== textDraft.strokeWidth)) ||
      baseline.animationType !== textDraft.animationType ||
      baseline.animationEasing !== textDraft.animationEasing ||
      baseline.delaySec !== textDraft.delaySec ||
      baseline.durationSec !== textDraft.durationSec
    );
  }, [selectedTextLayer, textDraft]);

  // Emit live pending text edits straight to the mobile canvas preview
  useEffect(() => {
    if (selectedTextLayer && textDraft && hasTextChanges) {
      onPreviewLayerChangeRef.current?.({
        layerId: selectedTextLayer.id,
        patch: buildTextLayerPatchFromDraft(selectedTextLayer, textDraft) as Partial<StoryLayer>,
      });
    } else {
      onPreviewLayerChangeRef.current?.(null);
    }
  }, [selectedTextLayer, textDraft, hasTextChanges]);

  const handleApplyTextChanges = () => {
    if (!selectedTextLayer || !textDraft) return;
    const patch = buildTextLayerPatchFromDraft(selectedTextLayer, textDraft);

    onUpdateLayer(selectedTextLayer.id, patch as Partial<StoryLayer>, true);
    onPreviewLayerChangeRef.current?.(null);

    setJustApplied(true);
    toast.success('Text style applied!');
    setTimeout(() => setJustApplied(false), 1800);
  };

  const handleSourceUpload = async (file: File) => {
    setUploadingMedia(true);
    try {
      const uploaded = await onUploadFile(file, 'source');
      const isVideo = uploaded.mimeType.startsWith('video/');
      onUpdateSlide({
        sourceMediaAssetId: uploaded.id,
        sourceMediaUrl: uploaded.url,
        sourceMediaType: isVideo ? 'video' : 'image',
        sourceMediaMimeType: uploaded.mimeType,
        durationSeconds: isVideo && uploaded.durationSeconds ? Math.min(Math.max(uploaded.durationSeconds, 3), 60) : slide.durationSeconds,
        renderStatus: 'idle',
        renderedUrl: null,
        renderedMimeType: null,
      });
      toast.success(isVideo ? 'Video added to slide!' : 'Image added to slide!');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Media upload failed');
    } finally {
      setUploadingMedia(false);
    }
  };

  const handleStickerUpload = async (file: File) => {
    setUploadingSticker(true);
    try {
      const uploaded = await onUploadFile(file, 'sticker');
      const isGif = uploaded.mimeType === 'image/gif';
      const layer: StoryLayer = isGif
        ? {
            id: `gif-${Date.now()}`,
            type: 'gif',
            assetId: uploaded.id,
            url: uploaded.url,
            label: uploaded.filename,
            x: 340,
            y: 780,
            width: 400,
            height: 400,
            rotation: 0,
            zIndex: maxZ + 1,
            opacity: 1,
            locked: false,
            visible: true,
            assetMetadata: { source: 'user_upload', isNativePlatformSticker: false },
            animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
          }
        : {
            id: `img-${Date.now()}`,
            type: 'image',
            assetId: uploaded.id,
            url: uploaded.url,
            fit: 'contain',
            borderRadius: 0,
            x: 340,
            y: 780,
            width: 400,
            height: 400,
            rotation: 0,
            zIndex: maxZ + 1,
            opacity: 1,
            locked: false,
            visible: true,
            assetMetadata: { source: 'user_upload', isNativePlatformSticker: false },
            animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
          };
      onAddLayer(layer);
      toast.success('Graphic overlay added!');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Overlay upload failed');
    } finally {
      setUploadingSticker(false);
    }
  };

  const addTextLayer = (preset: 'headline' | 'body' | 'cta') => {
    const base: TextLayer = {
      id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      type: 'text',
      role: preset,
      text: preset === 'headline' ? 'Your headline here' : preset === 'cta' ? 'Learn more' : 'Add supporting text…',
      x: preset === 'cta' ? 290 : 100,
      y: preset === 'headline' ? 480 : preset === 'cta' ? 1320 : 820,
      width: preset === 'cta' ? 500 : 880,
      height: preset === 'headline' ? 180 : preset === 'cta' ? 96 : 160,
      rotation: 0,
      zIndex: maxZ + 1,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: preset === 'headline' ? 'Playfair Display' : 'Inter',
        fontSize: preset === 'headline' ? 76 : preset === 'cta' ? 38 : 42,
        fontWeight: preset === 'body' ? 500 : 700,
        fontStyle: 'normal',
        color: '#FFFFFF',
        textAlign: 'center',
        lineHeight: 1.2,
        letterSpacing: 0,
        backgroundColor: preset === 'cta' ? '#C8613D' : undefined,
        backgroundPadding: preset === 'cta' ? 20 : undefined,
        borderRadius: preset === 'cta' ? 48 : undefined,
      },
      animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
    };
    onAddLayer(base);
    onSelectLayer(base.id);
  };

  const addShapeLayer = (shapeType: StoryShapeType) => {
    onAddLayer({
      id: `shp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      type: 'shape',
      shapeType,
      fillColor: '#C8613D',
      strokeWidth: 0,
      borderRadius: shapeType === 'pill' ? 120 : 28,
      x: 340,
      y: 860,
      width: shapeType === 'line' ? 480 : shapeType === 'arrow' ? 260 : 320,
      height: shapeType === 'line' ? 14 : shapeType === 'arrow' ? 100 : 180,
      rotation: 0,
      zIndex: maxZ + 1,
      opacity: 1,
      locked: false,
      visible: true,
      animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
    });
  };

  const tabs: Array<{ id: InspectorTab; label: string; icon?: React.ComponentType<{ className?: string }> }> = [
    { id: 'media', label: 'Media', icon: ImageIcon },
    { id: 'text', label: 'Text', icon: Type },
    { id: 'graphics', label: 'Decor', icon: Smile },
    { id: 'ai', label: 'AI 3×' },
    { id: 'audio', label: 'Audio', icon: Music },
    { id: 'layers', label: 'Layers', icon: Layers },
  ];

  const filteredStickers = BUILTIN_STORY_STICKERS.filter((s) =>
    stickerSearch.trim() ? s.label.toLowerCase().includes(stickerSearch.toLowerCase()) : true
  );

  return (
    <div className="rounded-2xl border border-[#E6DDD0] bg-[#FFFDF9] overflow-hidden flex flex-col shadow-[0_2px_12px_rgba(35,28,22,0.03)]">
      {/* Segmented Pill Tab Bar */}
      <div className="grid grid-cols-6 gap-1 p-1.5 border-b border-[#E6DDD0] bg-[#F4EDE2]">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                if (t.id === 'media') onLoadMediaLibrary();
              }}
              className={`py-2 px-1 rounded-xl text-[10px] font-bold flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer ${
                active
                  ? 'bg-white text-[#C8613D] shadow-xs ring-1 ring-[#E4DACB]'
                  : 'text-[#6E5A48] hover:text-[#231C16] hover:bg-white/50'
              }`}
            >
              {Icon && <Icon className="w-3.5 h-3.5" />}
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="p-4 max-h-[600px] overflow-y-auto space-y-3.5">
        {/* MEDIA TAB */}
        {tab === 'media' && (
          <div className="space-y-3.5">
            <button
              type="button"
              onClick={() => mediaInputRef.current?.click()}
              disabled={uploadingMedia}
              className="w-full flex flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-[#D6C7B4] bg-[#FAF6F0]/80 hover:border-[#C8613D] hover:bg-[#FCEEE8]/45 py-4 px-3 transition-colors cursor-pointer"
            >
              <span className="w-8 h-8 rounded-xl bg-white border border-[#E6DDD0] flex items-center justify-center shadow-xs">
                {uploadingMedia ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#C8613D]" />
                ) : (
                  <Upload className="w-4 h-4 text-[#C8613D]" />
                )}
              </span>
              <span className="text-xs font-bold text-[#231C16]">
                {slide.sourceMediaUrl ? 'Replace Image / Video' : 'Upload Image or Video'}
              </span>
              <span className="text-[10px] text-[#8B7355]">
                JPG, PNG, WEBP, MP4, MOV · Best at 9:16
              </span>
            </button>
            <input
              ref={mediaInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleSourceUpload(f);
                e.target.value = '';
              }}
            />

            {slide.sourceMediaUrl && (
              <div className="rounded-xl border border-[#E6DDD0] bg-white p-3 space-y-3">
                <div className="flex items-center justify-between text-[11px] font-bold text-[#231C16]">
                  <span className="capitalize">Media Framing ({slide.sourceMediaType})</span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSlide({
                          mediaTransform: {
                            ...slide.mediaTransform,
                            scale: 1,
                            offsetX: 0,
                            offsetY: 0,
                          },
                        })
                      }
                      className="text-[#7A6B60] hover:text-[#231C16] text-[10px] font-semibold cursor-pointer"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSlide({
                          sourceMediaUrl: null,
                          sourceMediaAssetId: null,
                          sourceMediaType: 'none',
                          renderedUrl: null,
                          renderStatus: 'idle',
                        })
                      }
                      className="text-red-600 hover:underline text-[10px] cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F4EDE2]">
                  {(['cover', 'contain', 'fill'] as const).map((fit) => (
                    <button
                      key={fit}
                      type="button"
                      onClick={() =>
                        onUpdateSlide({ mediaTransform: { ...slide.mediaTransform, fit } })
                      }
                      className={`py-1.5 rounded-lg text-[10.5px] font-bold capitalize transition-all cursor-pointer ${
                        slide.mediaTransform.fit === fit
                          ? 'bg-white text-[#C8613D] shadow-xs ring-1 ring-[#E4DACB]'
                          : 'text-[#6E5A48] hover:text-[#231C16]'
                      }`}
                    >
                      {fit}
                    </button>
                  ))}
                </div>

                <label className="block space-y-1">
                  <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                    <span>Zoom</span>
                    <span className="font-mono tabular-nums text-[#231C16] bg-[#FAF6F0] px-1.5 py-0.5 rounded border border-[#ECE4D8]">
                      {(slide.mediaTransform.scale || 1).toFixed(2)}×
                    </span>
                  </span>
                  <input
                    type="range"
                    min={0.5}
                    max={2.5}
                    step={0.05}
                    value={slide.mediaTransform.scale || 1}
                    onChange={(e) =>
                      onUpdateSlide({
                        mediaTransform: { ...slide.mediaTransform, scale: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-[#C8613D]"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                      <span>Offset X</span>
                      <span className="font-mono tabular-nums text-[#231C16]">
                        {slide.mediaTransform.offsetX || 0}
                      </span>
                    </span>
                    <input
                      type="range"
                      min={-400}
                      max={400}
                      value={slide.mediaTransform.offsetX || 0}
                      onChange={(e) =>
                        onUpdateSlide({
                          mediaTransform: { ...slide.mediaTransform, offsetX: Number(e.target.value) },
                        })
                      }
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                      <span>Offset Y</span>
                      <span className="font-mono tabular-nums text-[#231C16]">
                        {slide.mediaTransform.offsetY || 0}
                      </span>
                    </span>
                    <input
                      type="range"
                      min={-400}
                      max={400}
                      value={slide.mediaTransform.offsetY || 0}
                      onChange={(e) =>
                        onUpdateSlide({
                          mediaTransform: { ...slide.mediaTransform, offsetY: Number(e.target.value) },
                        })
                      }
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                </div>

                {/* Rotate & Flip */}
                <div className="pt-2 border-t border-[#F0E9DC] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold text-[#6E5A48]">Rotate &amp; Flip</span>
                    <span className="text-[10px] font-mono tabular-nums text-[#231C16]">
                      {Math.round(slide.mediaTransform.rotation || 0)}°
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const cur = slide.mediaTransform.rotation || 0;
                        const next = ((cur - 90 + 180) % 360 + 360) % 360 - 180;
                        onUpdateSlide({ mediaTransform: { ...slide.mediaTransform, rotation: next } });
                      }}
                      title="Rotate 90° left"
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#E2D8C8] bg-[#FAF6F0] hover:bg-[#F1E8DA] py-1.5 text-[10px] font-semibold text-[#3D2B1F] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      90°
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const cur = slide.mediaTransform.rotation || 0;
                        const next = ((cur + 90 + 180) % 360 + 360) % 360 - 180;
                        onUpdateSlide({ mediaTransform: { ...slide.mediaTransform, rotation: next } });
                      }}
                      title="Rotate 90° right"
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#E2D8C8] bg-[#FAF6F0] hover:bg-[#F1E8DA] py-1.5 text-[10px] font-semibold text-[#3D2B1F] cursor-pointer"
                    >
                      <RotateCw className="w-3 h-3" />
                      90°
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSlide({
                          mediaTransform: {
                            ...slide.mediaTransform,
                            flipX: !slide.mediaTransform.flipX,
                          },
                        })
                      }
                      title="Flip horizontally"
                      className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[10px] font-semibold cursor-pointer ${
                        slide.mediaTransform.flipX
                          ? 'border-[#C8613D] bg-[#FCEEE8] text-[#B24B29]'
                          : 'border-[#E2D8C8] bg-[#FAF6F0] hover:bg-[#F1E8DA] text-[#3D2B1F]'
                      }`}
                    >
                      <FlipHorizontal2 className="w-3 h-3" />
                      Flip H
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSlide({
                          mediaTransform: {
                            ...slide.mediaTransform,
                            flipY: !slide.mediaTransform.flipY,
                          },
                        })
                      }
                      title="Flip vertically"
                      className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[10px] font-semibold cursor-pointer ${
                        slide.mediaTransform.flipY
                          ? 'border-[#C8613D] bg-[#FCEEE8] text-[#B24B29]'
                          : 'border-[#E2D8C8] bg-[#FAF6F0] hover:bg-[#F1E8DA] text-[#3D2B1F]'
                      }`}
                    >
                      <FlipVertical2 className="w-3 h-3" />
                      Flip V
                    </button>
                  </div>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    step={1}
                    value={slide.mediaTransform.rotation || 0}
                    onChange={(e) =>
                      onUpdateSlide({
                        mediaTransform: { ...slide.mediaTransform, rotation: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-[#C8613D]"
                    aria-label="Free rotation angle"
                  />
                </div>
              </div>
            )}

            {/* Video Clip Trim, Audio Toggle & Split */}
            {slide.sourceMediaUrl && slide.sourceMediaType === 'video' && (() => {
              const sourceMax = Math.max(
                1,
                Math.min(60, Math.round((videoSourceDurationSec || slide.durationSeconds || 15) * 10) / 10)
              );
              const trimStart = Math.max(0, Math.min(sourceMax - 0.5, slide.mediaTransform.trimStartSec ?? 0));
              const trimEnd = Math.max(
                trimStart + 0.5,
                Math.min(sourceMax, slide.mediaTransform.trimEndSec ?? sourceMax)
              );
              const vol = slide.mediaTransform.originalVideoVolume ?? 1;
              const isMuted = vol <= 0.001;
              const splitPoint =
                videoCurrentTimeSec > trimStart + 0.4 && videoCurrentTimeSec < trimEnd - 0.4
                  ? Math.round(videoCurrentTimeSec * 10) / 10
                  : Math.round(((trimStart + trimEnd) / 2) * 10) / 10;
              const canSplit = trimEnd - trimStart >= 1.2 && Boolean(onSplitVideoSlide);

              return (
                <div className="rounded-xl border border-[#E6DDD0] bg-white p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-[#231C16]">Video Clip &amp; Audio</span>
                    <span className="text-[10px] font-mono tabular-nums text-[#6E5A48] bg-[#FAF6F0] px-1.5 py-0.5 rounded border border-[#ECE4D8]">
                      {(trimEnd - trimStart).toFixed(1)}s clip
                    </span>
                  </div>

                  {/* Original Video Audio Toggle & Volume */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSlide({
                          mediaTransform: {
                            ...slide.mediaTransform,
                            originalVideoVolume: isMuted ? 1 : 0,
                          },
                        })
                      }
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[10.5px] font-bold shrink-0 cursor-pointer ${
                        isMuted
                          ? 'border-red-200 bg-red-50 text-red-700'
                          : 'border-[#E2D8C8] bg-[#FAF6F0] text-[#3D2B1F]'
                      }`}
                    >
                      {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5 text-[#C8613D]" />}
                      <span>{isMuted ? 'Muted' : 'Sound On'}</span>
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={vol}
                      onChange={(e) =>
                        onUpdateSlide({
                          mediaTransform: {
                            ...slide.mediaTransform,
                            originalVideoVolume: Number(e.target.value),
                          },
                        })
                      }
                      className="flex-1 accent-[#C8613D]"
                      aria-label="Original video volume"
                    />
                    <span className="text-[10px] font-mono tabular-nums text-[#231C16] w-8 text-right">
                      {Math.round(vol * 100)}%
                    </span>
                  </div>

                  {/* Trim Start / End */}
                  <div className="grid grid-cols-2 gap-3 pt-1 border-t border-[#F0E9DC]">
                    <label className="space-y-1">
                      <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                        <span>Trim Start</span>
                        <span className="font-mono tabular-nums text-[#231C16]">{trimStart.toFixed(1)}s</span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, trimEnd - 0.5)}
                        step={0.1}
                        value={trimStart}
                        onChange={(e) => {
                          const nextStart = Number(e.target.value);
                          onUpdateSlide({
                            mediaTransform: {
                              ...slide.mediaTransform,
                              trimStartSec: nextStart,
                              trimEndSec: trimEnd,
                            },
                            durationSeconds: Math.max(1, Math.min(60, Math.round((trimEnd - nextStart) * 10) / 10)),
                          });
                        }}
                        className="w-full accent-[#C8613D]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                        <span>Trim End</span>
                        <span className="font-mono tabular-nums text-[#231C16]">{trimEnd.toFixed(1)}s</span>
                      </span>
                      <input
                        type="range"
                        min={Math.min(sourceMax, trimStart + 0.5)}
                        max={sourceMax}
                        step={0.1}
                        value={trimEnd}
                        onChange={(e) => {
                          const nextEnd = Number(e.target.value);
                          onUpdateSlide({
                            mediaTransform: {
                              ...slide.mediaTransform,
                              trimStartSec: trimStart,
                              trimEndSec: nextEnd,
                            },
                            durationSeconds: Math.max(1, Math.min(60, Math.round((nextEnd - trimStart) * 10) / 10)),
                          });
                        }}
                        className="w-full accent-[#C8613D]"
                      />
                    </label>
                  </div>

                  {/* Split Clip */}
                  <button
                    type="button"
                    disabled={!canSplit}
                    onClick={() => onSplitVideoSlide?.(splitPoint)}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#C8613D]/50 bg-[#FCEEE8]/70 hover:bg-[#FCEEE8] text-[#B24B29] py-1.5 text-[11px] font-bold disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    <span>Split Clip at {splitPoint.toFixed(1)}s into 2 Slides</span>
                  </button>
                </div>
              );
            })()}

            {/* Filters, Color Adjustments & Frames */}
            {slide.sourceMediaUrl && (
              <div className="rounded-xl border border-[#E6DDD0] bg-white p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[#231C16]">Filters</span>
                  {hasActiveMediaLook(slide.mediaTransform) && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSlide({
                          mediaTransform: {
                            ...slide.mediaTransform,
                            rotation: 0,
                            flipX: false,
                            flipY: false,
                            filterPreset: 'none',
                            framePreset: 'none',
                            adjustments: { ...DEFAULT_MEDIA_ADJUSTMENTS },
                          },
                        })
                      }
                      className="text-[10px] font-semibold text-[#C8613D] hover:underline cursor-pointer"
                    >
                      Reset Looks
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {STORY_FILTER_META.map((preset) => {
                    const active = (slide.mediaTransform.filterPreset || 'none') === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          onUpdateSlide({
                            mediaTransform: { ...slide.mediaTransform, filterPreset: preset.id },
                          })
                        }
                        className={`rounded-lg border p-1 flex flex-col items-center gap-1 transition-all cursor-pointer ${
                          active
                            ? 'border-[#C8613D] bg-[#FCEEE8]/70 ring-1 ring-[#C8613D]/30'
                            : 'border-[#E8E0D4] bg-[#FAF6F0]/60 hover:border-[#C8B7A6]'
                        }`}
                      >
                        <span
                          className="w-full h-5 rounded"
                          style={{ background: preset.swatchGradient }}
                        />
                        <span className="text-[9.5px] font-bold text-[#3D2B1F] truncate w-full text-center">
                          {preset.label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Color Adjustments */}
                <div className="pt-2 border-t border-[#F0E9DC] space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowAdjustments((v) => !v)}
                    className="w-full flex items-center justify-between text-[10.5px] font-bold text-[#3D2B1F] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="w-3 h-3 text-[#C8613D]" />
                      Color Adjustments
                    </span>
                    <span className="text-[10px] text-[#8B7355]">{showAdjustments ? 'Hide' : 'Show'}</span>
                  </button>

                  {showAdjustments && (
                    <div className="space-y-2">
                      {(
                        [
                          { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
                          { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
                          { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
                          { key: 'exposure', label: 'Exposure', min: -100, max: 100 },
                          { key: 'temperature', label: 'Temperature', min: -100, max: 100 },
                          { key: 'sharpness', label: 'Sharpness', min: 0, max: 100 },
                          { key: 'vignette', label: 'Vignette', min: 0, max: 100 },
                        ] as const
                      ).map((ctrl) => {
                        const adj = slide.mediaTransform.adjustments || DEFAULT_MEDIA_ADJUSTMENTS;
                        const val = adj[ctrl.key] ?? 0;
                        return (
                          <label key={ctrl.key} className="block space-y-0.5">
                            <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                              <span>{ctrl.label}</span>
                              <span className="font-mono tabular-nums text-[#231C16]">
                                {val > 0 && ctrl.min < 0 ? `+${val}` : val}
                              </span>
                            </span>
                            <input
                              type="range"
                              min={ctrl.min}
                              max={ctrl.max}
                              step={1}
                              value={val}
                              onChange={(e) => {
                                const nextAdj: StoryMediaAdjustments = {
                                  ...DEFAULT_MEDIA_ADJUSTMENTS,
                                  ...(slide.mediaTransform.adjustments || {}),
                                  [ctrl.key]: Number(e.target.value),
                                };
                                onUpdateSlide({
                                  mediaTransform: { ...slide.mediaTransform, adjustments: nextAdj },
                                });
                              }}
                              className="w-full accent-[#C8613D]"
                            />
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Decorative Frames */}
                <div className="pt-2 border-t border-[#F0E9DC] space-y-1.5">
                  <span className="text-[10.5px] font-bold text-[#3D2B1F]">Frame</span>
                  <div className="grid grid-cols-5 gap-1">
                    {STORY_FRAME_META.map((fr) => {
                      const active = (slide.mediaTransform.framePreset || 'none') === fr.id;
                      return (
                        <button
                          key={fr.id}
                          type="button"
                          onClick={() =>
                            onUpdateSlide({
                              mediaTransform: { ...slide.mediaTransform, framePreset: fr.id },
                            })
                          }
                          className={`py-1.5 px-1 rounded-lg border text-[9.5px] font-bold truncate transition-colors cursor-pointer ${
                            active
                              ? 'border-[#C8613D] bg-[#FCEEE8] text-[#B24B29]'
                              : 'border-[#E8E0D4] bg-[#FAF6F0] text-[#6E5A48] hover:text-[#231C16]'
                          }`}
                        >
                          {fr.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Slide duration & background */}
            <div className="rounded-xl border border-[#E6DDD0] bg-white p-3 space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <label className="text-[10px] font-semibold text-[#6E5A48]">
                  Duration (s)
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={slide.durationSeconds}
                    onChange={(e) =>
                      onUpdateSlide({ durationSeconds: Math.min(60, Math.max(3, Number(e.target.value) || 5)) })
                    }
                    className="mt-1 w-full rounded-lg border border-[#E2D8C8] bg-[#FAF6F0]/50 px-2.5 py-1.5 text-xs font-semibold text-[#231C16] focus:outline-none focus:border-[#C8613D]"
                  />
                </label>
                <label className="text-[10px] font-semibold text-[#6E5A48]">
                  Transition
                  <div className="mt-1">
                    <UnoolSelect
                      value={slide.transition?.type || 'none'}
                      onValueChange={(next) => {
                        const nextType = next as 'none' | 'fade' | 'slide_left' | 'zoom';
                        onUpdateSlide({
                          transition: {
                            type: nextType,
                            durationMs: nextType === 'none' ? 300 : 550,
                          },
                        });
                      }}
                      aria-label="Slide transition"
                      size="xs"
                      searchable={false}
                      options={[
                        { value: 'none', label: 'Cut' },
                        { value: 'fade', label: 'Fade' },
                        { value: 'slide_left', label: 'Slide' },
                        { value: 'zoom', label: 'Zoom' },
                      ]}
                    />
                  </div>
                </label>
              </div>
              {slide.transition?.type && slide.transition.type !== 'none' && (
                <p className="text-[10px] text-[#7A6B60] leading-snug">
                  Entrance transition plays in Animate, Full Preview &amp; exported video.
                </p>
              )}

              <div className="space-y-1.5 pt-1 border-t border-[#F0E9DC]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-[#6E5A48]">Background Color</span>
                  <input
                    type="color"
                    value={slide.backgroundColor}
                    onChange={(e) =>
                      onUpdateSlide({
                        backgroundColor: e.target.value,
                        backgroundTreatment: { mode: 'solid' },
                      })
                    }
                    className="w-8 h-6 rounded-md border border-[#E2D8C8] bg-white p-0.5 cursor-pointer"
                  />
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {QUICK_COLOR_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      title={`Set background ${swatch}`}
                      onClick={() =>
                        onUpdateSlide({
                          backgroundColor: swatch,
                          backgroundTreatment: { mode: 'solid' },
                        })
                      }
                      className={`w-5 h-5 rounded-full border transition-transform hover:scale-110 cursor-pointer ${
                        slide.backgroundColor?.toUpperCase() === swatch
                          ? 'ring-2 ring-[#C8613D] ring-offset-1 border-white'
                          : 'border-[#D5C7B5]'
                      }`}
                      style={{ backgroundColor: swatch }}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Workspace Media Library */}
            {mediaLibrary.filter((m) => m.kind === 'source').length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-[#3D2B1F]">Media Library</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {mediaLibrary
                    .filter((m) => m.kind === 'source')
                    .slice(0, 9)
                    .map((asset) => (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() =>
                          onUpdateSlide({
                            sourceMediaAssetId: asset.id,
                            sourceMediaUrl: asset.url,
                            sourceMediaType: asset.mimeType.startsWith('video/') ? 'video' : 'image',
                            sourceMediaMimeType: asset.mimeType,
                            renderedUrl: null,
                            renderStatus: 'idle',
                          })
                        }
                        className="aspect-[9/12] rounded-lg overflow-hidden border border-[#E5DFD5] hover:border-[#C8613D] cursor-pointer"
                      >
                        {asset.mimeType.startsWith('video/') ? (
                          <video src={asset.url} className="w-full h-full object-cover" muted />
                        ) : (
                          <img src={asset.url} alt={asset.filename} className="w-full h-full object-cover" />
                        )}
                      </button>
                    ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TEXT TAB */}
        {tab === 'text' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => addTextLayer('headline')}
                className="rounded-lg bg-[#231C16] text-white py-2 text-[11px] font-bold hover:bg-black cursor-pointer"
              >
                + Headline
              </button>
              <button
                type="button"
                onClick={() => addTextLayer('body')}
                className="rounded-lg border border-[#DDD2C0] bg-[#FAF7F2] text-[#231C16] py-2 text-[11px] font-bold hover:bg-[#F3EAD9] cursor-pointer"
              >
                + Body
              </button>
              <button
                type="button"
                onClick={() => addTextLayer('cta')}
                className="rounded-lg bg-[#C8613D] text-white py-2 text-[11px] font-bold hover:bg-[#B25332] cursor-pointer"
              >
                + CTA Pill
              </button>
            </div>

            {selectedTextLayer && textDraft ? (
              <div className="rounded-xl border border-[#E5DFD5] bg-white p-2.5 space-y-2.5">
                <textarea
                  value={textDraft.text}
                  onChange={(e) => {
                    setJustApplied(false);
                    setTextDraft({ ...textDraft, text: e.target.value });
                  }}
                  rows={2}
                  maxLength={500}
                  aria-label="Text layer content"
                  className="w-full rounded-lg border border-[#DDD2C0] px-2.5 py-1.5 text-xs text-[#231C16]"
                />

                <div className="grid grid-cols-2 gap-2">
                  <UnoolSelect
                    value={textDraft.fontFamily}
                    aria-label="Font family"
                    onValueChange={(next) =>
                      setTextDraft({ ...textDraft, fontFamily: next as StoryFontFamily })
                    }
                    size="xs"
                    searchPlaceholder="Filter fonts…"
                    options={STORY_FONT_FAMILIES.map((f) => ({ value: f, label: f }))}
                  />
                  <UnoolSelect
                    value={textDraft.textAlign}
                    aria-label="Text alignment"
                    onValueChange={(next) =>
                      setTextDraft({ ...textDraft, textAlign: next as 'left' | 'center' | 'right' })
                    }
                    size="xs"
                    searchable={false}
                    options={[
                      { value: 'left', label: 'Left' },
                      { value: 'center', label: 'Center' },
                      { value: 'right', label: 'Right' },
                    ]}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10px] font-semibold text-[#6E5A48]">
                    Size: {textDraft.fontSize}px
                    <input
                      type="range"
                      min={18}
                      max={160}
                      value={textDraft.fontSize}
                      onChange={(e) =>
                        setTextDraft({ ...textDraft, fontSize: Number(e.target.value) })
                      }
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                  <label className="text-[10px] font-semibold text-[#6E5A48]">
                    Opacity: {Math.round(textDraft.opacity * 100)}%
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={textDraft.opacity}
                      onChange={(e) =>
                        setTextDraft({ ...textDraft, opacity: Number(e.target.value) })
                      }
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                </div>

                {/* Color controls with swatches, hex input & explicit toggles */}
                <div className="space-y-2">
                  <ColorSwatchField
                    label="Text Color"
                    value={textDraft.color}
                    testIdPrefix="text-color"
                    onChange={(hex) => setTextDraft({ ...textDraft, color: hex })}
                  />

                  <ColorSwatchField
                    label="Highlight"
                    value={textDraft.backgroundColor}
                    disabled={!textDraft.highlightEnabled}
                    testIdPrefix="text-highlight"
                    toggle={{
                      enabled: textDraft.highlightEnabled,
                      onToggle: (next) => setTextDraft({ ...textDraft, highlightEnabled: next }),
                    }}
                    onChange={(hex) =>
                      setTextDraft({ ...textDraft, highlightEnabled: true, backgroundColor: hex })
                    }
                  />

                  <ColorSwatchField
                    label="Outline"
                    value={textDraft.strokeColor}
                    disabled={!textDraft.outlineEnabled}
                    testIdPrefix="text-outline"
                    toggle={{
                      enabled: textDraft.outlineEnabled,
                      onToggle: (next) => setTextDraft({ ...textDraft, outlineEnabled: next }),
                    }}
                    onChange={(hex) =>
                      setTextDraft({ ...textDraft, outlineEnabled: true, strokeColor: hex })
                    }
                  />

                  {textDraft.outlineEnabled && (
                    <label className="block text-[10px] font-semibold text-[#6E5A48] px-1">
                      Outline Width: {textDraft.strokeWidth}px
                      <input
                        type="range"
                        min={1}
                        max={16}
                        step={1}
                        aria-label="Outline width"
                        value={textDraft.strokeWidth}
                        onChange={(e) =>
                          setTextDraft({ ...textDraft, strokeWidth: Number(e.target.value) })
                        }
                        className="w-full accent-[#C8613D]"
                      />
                    </label>
                  )}
                </div>

                {/* Animation Controls */}
                <div className="pt-2 border-t border-[#E8E0D4] space-y-2">
                  <span className="text-[10px] font-bold text-[#3D2B1F]">Animation</span>
                  <div className="grid grid-cols-2 gap-2">
                    <UnoolSelect
                      value={textDraft.animationType}
                      aria-label="Animation type"
                      onValueChange={(next) =>
                        setTextDraft({
                          ...textDraft,
                          animationType: next as StoryLayer['animation']['type'],
                        })
                      }
                      size="xs"
                      searchable={false}
                      options={STORY_ANIMATION_TYPES.map((a) => ({
                        value: a,
                        label: a.replace('_', ' '),
                      }))}
                    />
                    <UnoolSelect
                      value={textDraft.animationEasing}
                      aria-label="Animation easing"
                      onValueChange={(next) =>
                        setTextDraft({
                          ...textDraft,
                          animationEasing: next as StoryLayer['animation']['easing'],
                        })
                      }
                      size="xs"
                      searchable={false}
                      options={STORY_ANIMATION_EASINGS.map((es) => ({
                        value: es,
                        label: es.replace('_', ' '),
                      }))}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[10px] font-semibold text-[#6E5A48]">
                      Delay (s)
                      <input
                        type="number"
                        min={0}
                        max={30}
                        step={0.1}
                        value={textDraft.delaySec}
                        onChange={(e) =>
                          setTextDraft({ ...textDraft, delaySec: Math.max(0, Number(e.target.value)) })
                        }
                        className="mt-0.5 w-full rounded border border-[#DDD2C0] px-1.5 py-0.5 text-[11px]"
                      />
                    </label>
                    <label className="text-[10px] font-semibold text-[#6E5A48]">
                      Duration (s)
                      <input
                        type="number"
                        min={0.1}
                        max={10}
                        step={0.1}
                        value={textDraft.durationSec}
                        onChange={(e) =>
                          setTextDraft({ ...textDraft, durationSec: Math.max(0.1, Number(e.target.value)) })
                        }
                        className="mt-0.5 w-full rounded border border-[#DDD2C0] px-1.5 py-0.5 text-[11px]"
                      />
                    </label>
                  </div>
                </div>

                {/* Explicit Apply / Reset CTA */}
                <div className="pt-2 border-t border-[#E8E0D4] flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="apply-text-changes-btn"
                    onClick={handleApplyTextChanges}
                    className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg py-2 px-3 text-xs font-bold transition-colors cursor-pointer ${
                      hasTextChanges
                        ? 'bg-[#C8613D] hover:bg-[#B25332] text-white shadow-sm'
                        : 'bg-[#231C16] hover:bg-black text-white'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{justApplied && !hasTextChanges ? 'Applied' : 'Apply Changes'}</span>
                  </button>
                  {hasTextChanges && (
                    <button
                      type="button"
                      onClick={() => setTextDraft(buildTextDraftFromLayer(selectedTextLayer))}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#DDD2C0] bg-[#FAF7F2] px-2.5 py-2 text-xs font-semibold text-[#3D2B1F] hover:bg-[#F3EAD9] cursor-pointer"
                      title="Revert unapplied edits"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset</span>
                    </button>
                  )}
                </div>
                {hasTextChanges && (
                  <p className="text-[10px] text-[#C8613D] font-medium text-center">
                    Previewing live on mobile screen — click Apply Changes to save or Reset to revert.
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-[#7A6B60] text-center py-3">
                Click a text layer on the canvas to customize font, colors, and animations.
              </p>
            )}
          </div>
        )}

        {/* GRAPHICS / STICKERS TAB */}
        {tab === 'graphics' && (
          <div className="space-y-3">
            {/* Freehand Drawing Brush */}
            {drawingConfig && onChangeDrawingConfig && (
              <div className="rounded-xl border border-[#E6DDD0] bg-white p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#231C16]">
                    <PenTool className="w-3.5 h-3.5 text-[#C8613D]" />
                    Freehand Draw
                  </span>
                  <div className="flex items-center gap-1.5">
                    {slide.layers.some((l) => l.type === 'drawing') && onClearDrawings && (
                      <button
                        type="button"
                        onClick={onClearDrawings}
                        className="text-[10px] font-semibold text-red-600 hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        onChangeDrawingConfig({ ...drawingConfig, active: !drawingConfig.active })
                      }
                      className={`rounded-lg px-2.5 py-1 text-[10.5px] font-bold transition-colors cursor-pointer ${
                        drawingConfig.active
                          ? 'bg-[#C8613D] text-white'
                          : 'bg-[#FAF6F0] border border-[#DDD2C0] text-[#3D2B1F] hover:bg-[#F3EAD9]'
                      }`}
                    >
                      {drawingConfig.active ? 'Done Drawing' : 'Start Drawing'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F4EDE2]">
                  <button
                    type="button"
                    onClick={() =>
                      onChangeDrawingConfig({ ...drawingConfig, brushMode: 'pen', active: true })
                    }
                    className={`inline-flex items-center justify-center gap-1 py-1 rounded-md text-[10px] font-bold cursor-pointer ${
                      drawingConfig.brushMode === 'pen'
                        ? 'bg-white text-[#C8613D] shadow-xs'
                        : 'text-[#6E5A48]'
                    }`}
                  >
                    <PenTool className="w-3 h-3" />
                    Pen
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeDrawingConfig({ ...drawingConfig, brushMode: 'highlighter', active: true })
                    }
                    className={`inline-flex items-center justify-center gap-1 py-1 rounded-md text-[10px] font-bold cursor-pointer ${
                      drawingConfig.brushMode === 'highlighter'
                        ? 'bg-white text-[#C8613D] shadow-xs'
                        : 'text-[#6E5A48]'
                    }`}
                  >
                    <Highlighter className="w-3 h-3" />
                    Highlighter
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {QUICK_COLOR_SWATCHES.map((swatch) => (
                      <button
                        key={swatch}
                        type="button"
                        onClick={() => onChangeDrawingConfig({ ...drawingConfig, color: swatch })}
                        className={`w-5 h-5 rounded-full border cursor-pointer ${
                          drawingConfig.color.toUpperCase() === swatch.toUpperCase()
                            ? 'ring-2 ring-[#C8613D] ring-offset-1 border-[#231C16]'
                            : 'border-[#C8B7A6]'
                        }`}
                        style={{ backgroundColor: swatch }}
                        aria-label={`Brush color ${swatch}`}
                      />
                    ))}
                  </div>
                </div>

                <label className="block space-y-0.5">
                  <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                    <span>Brush Size</span>
                    <span className="font-mono tabular-nums text-[#231C16]">{drawingConfig.strokeWidth}px</span>
                  </span>
                  <input
                    type="range"
                    min={4}
                    max={48}
                    step={2}
                    value={drawingConfig.strokeWidth}
                    onChange={(e) =>
                      onChangeDrawingConfig({ ...drawingConfig, strokeWidth: Number(e.target.value) })
                    }
                    className="w-full accent-[#C8613D]"
                  />
                </label>
              </div>
            )}

            {/* Blur / Pixelate Privacy Region */}
            <div className="rounded-xl border border-[#E6DDD0] bg-white p-3 space-y-2.5">
              <span className="block text-[11px] font-bold text-[#231C16]">Blur / Pixelate Region</span>
              <div className="grid grid-cols-2 gap-1.5">
                {(['blur', 'pixelate'] as const).map((effect) => (
                  <button
                    key={effect}
                    type="button"
                    onClick={() => {
                      const layer: PrivacyLayer = {
                        id: `prv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                        type: 'privacy',
                        effect,
                        intensity: effect === 'pixelate' ? 16 : 18,
                        borderRadius: 24,
                        x: 340,
                        y: 780,
                        width: 400,
                        height: 220,
                        rotation: 0,
                        zIndex: maxZ + 1,
                        opacity: 1,
                        locked: false,
                        visible: true,
                        animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
                      };
                      onAddLayer(layer);
                      onSelectLayer(layer.id);
                    }}
                    className="rounded-lg border border-[#DDD2C0] bg-[#FAF7F2] hover:bg-[#F3EAD9] py-1.5 text-[10.5px] font-bold text-[#3D2B1F] capitalize cursor-pointer"
                  >
                    + {effect} Box
                  </button>
                ))}
              </div>

              {selectedLayer && selectedLayer.type === 'privacy' && (
                <div className="pt-2 border-t border-[#F0E9DC] space-y-2">
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F4EDE2]">
                    {(['blur', 'pixelate'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() =>
                          onUpdateLayer(selectedLayer.id, { effect: mode } as Partial<StoryLayer>, true)
                        }
                        className={`py-1 rounded-md text-[10px] font-bold capitalize cursor-pointer ${
                          selectedLayer.effect === mode
                            ? 'bg-white text-[#C8613D] shadow-xs'
                            : 'text-[#6E5A48]'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                  <label className="block space-y-0.5">
                    <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                      <span>Intensity</span>
                      <span className="font-mono tabular-nums text-[#231C16]">{selectedLayer.intensity}</span>
                    </span>
                    <input
                      type="range"
                      min={4}
                      max={40}
                      step={1}
                      value={selectedLayer.intensity}
                      onChange={(e) =>
                        onUpdateLayer(
                          selectedLayer.id,
                          { intensity: Number(e.target.value) } as Partial<StoryLayer>
                        )
                      }
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                      <span>Corner Radius</span>
                      <span className="font-mono tabular-nums text-[#231C16]">{selectedLayer.borderRadius}px</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      step={4}
                      value={selectedLayer.borderRadius}
                      onChange={(e) =>
                        onUpdateLayer(
                          selectedLayer.id,
                          { borderRadius: Number(e.target.value) } as Partial<StoryLayer>
                        )
                      }
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => onDeleteLayer(selectedLayer.id)}
                    className="w-full rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 py-1 text-[10px] font-bold text-red-700 cursor-pointer"
                  >
                    Remove Privacy Box
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] font-bold text-[#3D2B1F]">Shapes &amp; Arrows</span>
              <div className="grid grid-cols-4 gap-1.5">
                {STORY_SHAPE_TYPES.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => addShapeLayer(st)}
                    className="rounded-lg border border-[#DDD2C0] bg-[#FAF7F2] hover:bg-[#F3EAD9] py-1.5 text-[10px] font-semibold text-[#3D2B1F] capitalize cursor-pointer"
                  >
                    {st.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] font-bold text-[#3D2B1F]">Emoji</span>
              <div className="grid grid-cols-8 gap-1">
                {CURATED_STORY_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() =>
                      onAddLayer({
                        id: `emj-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                        type: 'emoji',
                        emoji,
                        fontSize: 132,
                        x: 440,
                        y: 860,
                        width: 180,
                        height: 180,
                        rotation: 0,
                        zIndex: maxZ + 1,
                        opacity: 1,
                        locked: false,
                        visible: true,
                        animation: { type: 'pop', startTimeSec: 0, durationSec: 0.5, delaySec: 0, easing: 'spring' },
                      })
                    }
                    className="text-lg rounded hover:bg-[#F3EAD9] p-1 cursor-pointer"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>

            {selectedLayer && selectedLayer.type === 'emoji' && (
              <div className="rounded-xl border border-[#E6DDD0] bg-white p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#231C16]">
                    <span className="text-base leading-none">{selectedLayer.emoji}</span>
                    <span>Selected Emoji</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onDeleteLayer(selectedLayer.id)}
                    className="text-[10px] font-semibold text-red-600 hover:underline cursor-pointer"
                  >
                    Remove Emoji
                  </button>
                </div>

                <label className="block space-y-0.5">
                  <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                    <span>Size</span>
                    <span className="font-mono tabular-nums text-[#231C16]">{Math.round(selectedLayer.fontSize)}px</span>
                  </span>
                  <input
                    type="range"
                    min={24}
                    max={460}
                    step={4}
                    value={Math.min(460, Math.max(24, Math.round(selectedLayer.fontSize)))}
                    onChange={(e) => {
                      const fontSize = Number(e.target.value);
                      const boxSize = Math.max(48, Math.round(fontSize / 0.74));
                      onUpdateLayer(
                        selectedLayer.id,
                        { fontSize, width: boxSize, height: boxSize } as Partial<StoryLayer>
                      );
                    }}
                    className="w-full accent-[#C8613D]"
                    aria-label="Emoji size"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-0.5">
                    <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                      <span>Rotation</span>
                      <span className="font-mono tabular-nums text-[#231C16]">{Math.round(selectedLayer.rotation || 0)}°</span>
                    </span>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={selectedLayer.rotation || 0}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, { rotation: Number(e.target.value) })
                      }
                      className="w-full accent-[#C8613D]"
                      aria-label="Emoji rotation"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="flex items-center justify-between text-[10px] font-semibold text-[#6E5A48]">
                      <span>Opacity</span>
                      <span className="font-mono tabular-nums text-[#231C16]">{Math.round((selectedLayer.opacity ?? 1) * 100)}%</span>
                    </span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      value={Math.round((selectedLayer.opacity ?? 1) * 100)}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, { opacity: Number(e.target.value) / 100 })
                      }
                      className="w-full accent-[#C8613D]"
                      aria-label="Emoji opacity"
                    />
                  </label>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-[#3D2B1F]">Unool Visual Stickers</span>
                <button
                  type="button"
                  onClick={() => stickerInputRef.current?.click()}
                  disabled={uploadingSticker}
                  className="text-[10px] font-bold text-[#C8613D] hover:underline cursor-pointer"
                >
                  {uploadingSticker ? 'Uploading…' : '+ Upload PNG/GIF'}
                </button>
              </div>
              <input
                type="text"
                value={stickerSearch}
                onChange={(e) => setStickerSearch(e.target.value)}
                placeholder="Search Unool stickers…"
                className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1 text-[11px]"
              />
              <div className="grid grid-cols-2 gap-1.5">
                {filteredStickers.map((stk) => (
                  <button
                    key={stk.id}
                    type="button"
                    onClick={() =>
                      onAddLayer({
                        id: `stk-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                        type: 'sticker',
                        stickerId: stk.id,
                        label: stk.label,
                        svgMarkup: stk.svgMarkup,
                        animatedPreset: stk.animatedPreset,
                        x: 420,
                        y: 860,
                        width: stk.defaultWidth,
                        height: stk.defaultHeight,
                        rotation: 0,
                        zIndex: maxZ + 1,
                        opacity: 1,
                        locked: false,
                        visible: true,
                        assetMetadata: {
                          source: 'unool_builtin',
                          license: stk.license,
                          attribution: stk.attribution,
                          isNativePlatformSticker: false,
                        },
                        animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
                      })
                    }
                    className="rounded-lg border border-[#E5DFD5] bg-[#231C16]/90 p-2 flex flex-col items-center gap-1 hover:border-[#C8613D] cursor-pointer"
                  >
                    <img
                      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(stk.svgMarkup)}`}
                      alt={stk.label}
                      className="h-9 object-contain"
                    />
                    <span className="text-[9px] text-white/90 truncate w-full text-center">{stk.label}</span>
                  </button>
                ))}
              </div>
              <input
                ref={stickerInputRef}
                type="file"
                accept="image/png,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleStickerUpload(f);
                  e.target.value = '';
                }}
              />
            </div>

            {/* Honest native sticker limitation disclosure */}
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-amber-900">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>Native Interactive Stickers (Unsupported via API)</span>
              </div>
              <p className="text-[10px] text-amber-900/85 leading-snug">
                Visual overlays above flatten into your media. For native interactive stickers, export via Manual Kit and add them in Instagram/Facebook:
              </p>
              <ul className="space-y-0.5 text-[9.5px] text-amber-900/80">
                {NATIVE_STICKER_LIMITATIONS.map((lim) => (
                  <li key={lim.id}>• <strong>{lim.label}:</strong> {lim.description}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {/* AI 3x DESIGN TAB */}
        {tab === 'ai' && (
          <StoryAiDesignsPanel slide={slide} onApplyVariation={onApplyAiVariation} />
        )}

        {/* AUDIO TAB */}
        {tab === 'audio' && (
          <StoryAudioPanel
            slide={slide}
            onUpdateAudio={(audioConfig: StoryAudioConfig | null) =>
              onUpdateSlide({ audioConfig, renderStatus: 'idle', renderedUrl: null, renderedMimeType: null })
            }
            onUploadFile={(f, k) => onUploadFile(f, k)}
          />
        )}

        {/* LAYERS TAB */}
        {tab === 'layers' && (
          <div className="space-y-1.5">
            {slide.layers.length === 0 ? (
              <p className="text-[11px] text-[#7A6B60] text-center py-4">No layers yet. Add text, shapes, or stickers.</p>
            ) : (
              [...slide.layers]
                .sort((a, b) => b.zIndex - a.zIndex)
                .map((layer) => (
                  <div
                    key={layer.id}
                    onClick={() => onSelectLayer(layer.id)}
                    className={`flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-xs cursor-pointer ${
                      layer.id === selectedLayerId
                        ? 'border-[#C8613D] bg-[#FAF7F2]'
                        : 'border-[#E5DFD5] bg-white'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-[#231C16] truncate text-[11px]">
                        {layer.type === 'text'
                          ? layer.text || 'Text'
                          : layer.type === 'emoji'
                            ? `${layer.emoji} Emoji`
                            : layer.type === 'sticker'
                              ? layer.label
                              : layer.type === 'drawing'
                                ? layer.brushMode === 'highlighter'
                                  ? 'Highlighter Stroke'
                                  : 'Freehand Drawing'
                                : layer.type === 'privacy'
                                  ? layer.effect === 'pixelate'
                                    ? 'Pixelate Region'
                                    : 'Blur Region'
                                  : layer.type}
                      </p>
                      <p className="text-[9px] text-[#7A6B60] capitalize">z:{layer.zIndex} · {layer.type}</p>
                    </div>
                    <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                      <button type="button" onClick={() => onReorderLayer(layer.id, 'up')} title="Bring forward" className="p-1 text-[#6E5A48] hover:text-[#231C16] cursor-pointer"><ArrowUp className="w-3 h-3" /></button>
                      <button type="button" onClick={() => onReorderLayer(layer.id, 'down')} title="Send backward" className="p-1 text-[#6E5A48] hover:text-[#231C16] cursor-pointer"><ArrowDown className="w-3 h-3" /></button>
                      <button type="button" onClick={() => onUpdateLayer(layer.id, { visible: !layer.visible })} title="Toggle visibility" className="p-1 text-[#6E5A48] hover:text-[#231C16] cursor-pointer">{layer.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}</button>
                      <button type="button" onClick={() => onUpdateLayer(layer.id, { locked: !layer.locked })} title="Lock/Unlock" className="p-1 text-[#6E5A48] hover:text-[#231C16] cursor-pointer">{layer.locked ? <Lock className="w-3 h-3 text-[#C8613D]" /> : <Unlock className="w-3 h-3" />}</button>
                      <button type="button" onClick={() => onDuplicateLayer(layer.id)} title="Duplicate" className="p-1 text-[#6E5A48] hover:text-[#231C16] cursor-pointer"><Copy className="w-3 h-3" /></button>
                      <button type="button" onClick={() => onDeleteLayer(layer.id)} title="Delete" className="p-1 text-[#6E5A48] hover:text-red-600 cursor-pointer"><Trash2 className="w-3 h-3" /></button>
                    </div>
                  </div>
                ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
