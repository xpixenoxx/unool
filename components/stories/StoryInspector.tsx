'use client';

import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  Type,
  Unlock,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  STORY_ANIMATION_EASINGS,
  STORY_ANIMATION_TYPES,
  STORY_FONT_FAMILIES,
  STORY_SHAPE_TYPES,
  type AiDesignVariation,
  type StoryAudioConfig,
  type StoryFontFamily,
  type StoryLayer,
  type StoryMediaAsset,
  type StoryShapeType,
  type StorySlide,
  type TextLayer,
} from '@/lib/stories/schemas';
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
  onUpdateLayer: (id: string, patch: Partial<StoryLayer>) => void;
  onDeleteLayer: (id: string) => void;
  onDuplicateLayer: (id: string) => void;
  onReorderLayer: (id: string, dir: 'up' | 'down' | 'front' | 'back') => void;
  onSelectLayer: (id: string | null) => void;
  onApplyAiVariation: (variation: AiDesignVariation, applyToAll?: boolean) => void;
  onUploadFile: (
    file: File,
    kind: 'source' | 'audio' | 'sticker'
  ) => Promise<{ id: string; url: string; filename: string; mimeType: string; durationSeconds?: number | null }>;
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
  onUploadFile,
}: StoryInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('media');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadingSticker, setUploadingSticker] = useState(false);
  const [stickerSearch, setStickerSearch] = useState('');
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const stickerInputRef = useRef<HTMLInputElement | null>(null);

  const selectedLayer = slide.layers.find((l) => l.id === selectedLayerId) || null;
  const maxZ = slide.layers.reduce((m, l) => Math.max(m, l.zIndex), 0);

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
      animation: { type: 'fade_in', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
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

  const tabs: Array<{ id: InspectorTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'media', label: 'Media', icon: ImageIcon },
    { id: 'text', label: 'Text', icon: Type },
    { id: 'graphics', label: 'Decor', icon: Sparkles },
    { id: 'ai', label: 'AI 3×', icon: Sparkles },
    { id: 'audio', label: 'Audio', icon: Plus },
    { id: 'layers', label: 'Layers', icon: Layers },
  ];

  const filteredStickers = BUILTIN_STORY_STICKERS.filter((s) =>
    stickerSearch.trim() ? s.label.toLowerCase().includes(stickerSearch.toLowerCase()) : true
  );

  return (
    <div className="rounded-2xl border border-[#E5DFD5] bg-[#FFFDF9] overflow-hidden flex flex-col">
      {/* Tab Bar */}
      <div className="grid grid-cols-6 border-b border-[#E5DFD5] bg-[#FAF7F2]">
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
              className={`py-2.5 px-1 text-[10px] font-bold flex flex-col items-center gap-0.5 transition-colors cursor-pointer ${
                active ? 'bg-white text-[#C8613D] border-b-2 border-[#C8613D]' : 'text-[#6E5A48] hover:text-[#231C16]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="p-3.5 max-h-[560px] overflow-y-auto space-y-3">
        {/* MEDIA TAB */}
        {tab === 'media' && (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => mediaInputRef.current?.click()}
              disabled={uploadingMedia}
              className="w-full flex items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-[#D6C7B4] bg-[#FAF7F2] hover:border-[#C8613D] py-3 text-xs font-bold text-[#3D2B1F] cursor-pointer"
            >
              {uploadingMedia ? <Loader2 className="w-4 h-4 animate-spin text-[#C8613D]" /> : <Upload className="w-4 h-4 text-[#C8613D]" />}
              <span>{slide.sourceMediaUrl ? 'Replace Image / Video' : 'Upload Image or Video'}</span>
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
              <div className="rounded-xl border border-[#E5DFD5] bg-white p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-bold text-[#231C16]">
                  <span>Media Framing ({slide.sourceMediaType})</span>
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

                <div className="grid grid-cols-3 gap-1.5">
                  {(['cover', 'contain', 'fill'] as const).map((fit) => (
                    <button
                      key={fit}
                      type="button"
                      onClick={() =>
                        onUpdateSlide({ mediaTransform: { ...slide.mediaTransform, fit } })
                      }
                      className={`py-1 rounded-lg text-[10px] font-semibold border capitalize cursor-pointer ${
                        slide.mediaTransform.fit === fit
                          ? 'bg-[#C8613D] text-white border-[#C8613D]'
                          : 'bg-[#FAF7F2] text-[#3D2B1F] border-[#DDD2C0]'
                      }`}
                    >
                      {fit}
                    </button>
                  ))}
                </div>

                <label className="block text-[10px] font-semibold text-[#6E5A48]">
                  Zoom: {(slide.mediaTransform.scale || 1).toFixed(2)}×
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

                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10px] font-semibold text-[#6E5A48]">
                    Offset X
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
                  <label className="text-[10px] font-semibold text-[#6E5A48]">
                    Offset Y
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
              </div>
            )}

            {/* Slide duration & background */}
            <div className="rounded-xl border border-[#E5DFD5] bg-white p-2.5 space-y-2">
              <div className="grid grid-cols-2 gap-2">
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
                    className="mt-1 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
                  />
                </label>
                <label className="text-[10px] font-semibold text-[#6E5A48]">
                  Transition
                  <select
                    value={slide.transition?.type || 'none'}
                    onChange={(e) =>
                      onUpdateSlide({
                        transition: {
                          type: e.target.value as 'none' | 'fade' | 'slide_left' | 'zoom',
                          durationMs: 300,
                        },
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
                  >
                    <option value="none">Cut</option>
                    <option value="fade">Fade</option>
                    <option value="slide_left">Slide</option>
                    <option value="zoom">Zoom</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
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
                  className="w-8 h-6 rounded border border-[#DDD2C0] cursor-pointer"
                />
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

            {selectedLayer && selectedLayer.type === 'text' ? (
              <div className="rounded-xl border border-[#E5DFD5] bg-white p-2.5 space-y-2.5">
                <textarea
                  value={selectedLayer.text}
                  onChange={(e) => onUpdateLayer(selectedLayer.id, { text: e.target.value } as Partial<StoryLayer>)}
                  rows={2}
                  maxLength={500}
                  className="w-full rounded-lg border border-[#DDD2C0] px-2.5 py-1.5 text-xs text-[#231C16]"
                />

                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={selectedLayer.style.fontFamily}
                    onChange={(e) =>
                      onUpdateLayer(selectedLayer.id, {
                        style: { ...selectedLayer.style, fontFamily: e.target.value as StoryFontFamily },
                      } as Partial<StoryLayer>)
                    }
                    className="rounded-lg border border-[#DDD2C0] px-2 py-1 text-[11px]"
                  >
                    {STORY_FONT_FAMILIES.map((f) => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </select>
                  <select
                    value={selectedLayer.style.textAlign}
                    onChange={(e) =>
                      onUpdateLayer(selectedLayer.id, {
                        style: { ...selectedLayer.style, textAlign: e.target.value as 'left' | 'center' | 'right' },
                      } as Partial<StoryLayer>)
                    }
                    className="rounded-lg border border-[#DDD2C0] px-2 py-1 text-[11px]"
                  >
                    <option value="left">Left</option>
                    <option value="center">Center</option>
                    <option value="right">Right</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10px] font-semibold text-[#6E5A48]">
                    Size: {selectedLayer.style.fontSize}px
                    <input
                      type="range"
                      min={18}
                      max={160}
                      value={selectedLayer.style.fontSize}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, {
                          style: { ...selectedLayer.style, fontSize: Number(e.target.value) },
                        } as Partial<StoryLayer>)
                      }
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                  <label className="text-[10px] font-semibold text-[#6E5A48]">
                    Opacity: {Math.round(selectedLayer.opacity * 100)}%
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={selectedLayer.opacity}
                      onChange={(e) => onUpdateLayer(selectedLayer.id, { opacity: Number(e.target.value) })}
                      className="w-full accent-[#C8613D]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-2 text-[10px] font-semibold text-[#6E5A48]">
                  <label className="flex flex-col gap-0.5">
                    Text Color
                    <input
                      type="color"
                      value={selectedLayer.style.color}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, {
                          style: { ...selectedLayer.style, color: e.target.value },
                        } as Partial<StoryLayer>)
                      }
                      className="w-full h-6 rounded border border-[#DDD2C0]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    Highlight
                    <input
                      type="color"
                      value={selectedLayer.style.backgroundColor || '#14110F'}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, {
                          style: {
                            ...selectedLayer.style,
                            backgroundColor: e.target.value,
                            backgroundPadding: selectedLayer.style.backgroundPadding ?? 18,
                            borderRadius: selectedLayer.style.borderRadius ?? 20,
                          },
                        } as Partial<StoryLayer>)
                      }
                      className="w-full h-6 rounded border border-[#DDD2C0]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    Outline
                    <input
                      type="color"
                      value={selectedLayer.style.strokeColor || '#000000'}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, {
                          style: {
                            ...selectedLayer.style,
                            strokeColor: e.target.value,
                            strokeWidth: selectedLayer.style.strokeWidth || 3,
                          },
                        } as Partial<StoryLayer>)
                      }
                      className="w-full h-6 rounded border border-[#DDD2C0]"
                    />
                  </label>
                </div>

                {/* Animation Controls */}
                <div className="pt-2 border-t border-[#E8E0D4] space-y-2">
                  <span className="text-[10px] font-bold text-[#3D2B1F]">Animation</span>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={selectedLayer.animation.type}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, {
                          animation: { ...selectedLayer.animation, type: e.target.value as StoryLayer['animation']['type'] },
                        })
                      }
                      className="rounded-lg border border-[#DDD2C0] px-2 py-1 text-[11px]"
                    >
                      {STORY_ANIMATION_TYPES.map((a) => (
                        <option key={a} value={a}>{a.replace('_', ' ')}</option>
                      ))}
                    </select>
                    <select
                      value={selectedLayer.animation.easing}
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, {
                          animation: { ...selectedLayer.animation, easing: e.target.value as StoryLayer['animation']['easing'] },
                        })
                      }
                      className="rounded-lg border border-[#DDD2C0] px-2 py-1 text-[11px]"
                    >
                      {STORY_ANIMATION_EASINGS.map((es) => (
                        <option key={es} value={es}>{es.replace('_', ' ')}</option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[10px] font-semibold text-[#6E5A48]">
                      Delay (s)
                      <input
                        type="number"
                        min={0}
                        max={30}
                        step={0.1}
                        value={selectedLayer.animation.delaySec}
                        onChange={(e) =>
                          onUpdateLayer(selectedLayer.id, {
                            animation: { ...selectedLayer.animation, delaySec: Math.max(0, Number(e.target.value)) },
                          })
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
                        value={selectedLayer.animation.durationSec}
                        onChange={(e) =>
                          onUpdateLayer(selectedLayer.id, {
                            animation: { ...selectedLayer.animation, durationSec: Math.max(0.1, Number(e.target.value)) },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-[#DDD2C0] px-1.5 py-0.5 text-[11px]"
                      />
                    </label>
                  </div>
                </div>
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
