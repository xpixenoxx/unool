'use client';

import type {
  StorySlide,
  StoryLayer,
  TextLayer,
  ShapeLayer,
  EmojiLayer,
  StickerLayer,
  ImageOverlayLayer,
  GifLayer,
  DrawingLayer,
  PrivacyLayer,
  StoryAudioConfig,
} from './schemas';
import { buildCssMediaFilter, drawCanvasVignetteAndFrame } from './mediaFilters';
import {
  computeSlideTransitionState,
  getRenderRequirements,
  selectBestVideoRecorderMimeType,
  type IStoryRenderer,
  type RenderedSlideOutput,
} from './renderer';

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load media image: ${url.slice(0, 80)}`));
    img.src = url;
  });
}

function loadSvgAsImage(svgMarkup: string): Promise<HTMLImageElement> {
  const encoded = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  return loadImage(encoded);
}

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.playsInline = true;
    video.preload = 'auto';
    video.muted = true;
    video.onloadedmetadata = () => resolve(video);
    video.onerror = () => reject(new Error(`Could not load source video: ${url.slice(0, 80)}`));
    video.src = url;
  });
}

function easeProgress(t: number, easing: string): number {
  const clamped = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'ease_in':
      return clamped * clamped;
    case 'ease_out':
      return 1 - Math.pow(1 - clamped, 2);
    case 'ease_in_out':
      return clamped < 0.5 ? 2 * clamped * clamped : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
    case 'spring': {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(clamped - 1, 3) + c1 * Math.pow(clamped - 1, 2);
    }
    default:
      return clamped;
  }
}

interface AnimationTransform {
  opacityMultiplier: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  revealRatio: number;
  highlightPulse: number;
}

function computeLayerAnimation(layer: StoryLayer, timeSec: number): AnimationTransform {
  const anim = layer.animation;
  const base: AnimationTransform = {
    opacityMultiplier: 1,
    offsetX: 0,
    offsetY: 0,
    scale: 1,
    revealRatio: 1,
    highlightPulse: 0,
  };

  if (layer.type === 'sticker' && layer.animatedPreset !== 'none') {
    if (layer.animatedPreset === 'pulse') {
      base.scale *= 1 + Math.sin(timeSec * 4) * 0.06;
    } else if (layer.animatedPreset === 'float') {
      base.offsetY += Math.sin(timeSec * 2.5) * 14;
    } else if (layer.animatedPreset === 'bounce') {
      base.offsetY -= Math.abs(Math.sin(timeSec * 4)) * 18;
    } else if (layer.animatedPreset === 'wiggle') {
      base.offsetX += Math.sin(timeSec * 5) * 6;
    }
  }

  if (!anim || anim.type === 'none') return base;

  const activeStart = anim.startTimeSec + anim.delaySec;
  const duration = Math.max(anim.durationSec, 0.1);
  if (timeSec < activeStart) {
    if (anim.type === 'fade_out' || anim.type === 'zoom_out') return base;
    return { ...base, opacityMultiplier: 0, revealRatio: 0 };
  }

  const rawT = Math.min(1, (timeSec - activeStart) / duration);
  const t = easeProgress(rawT, anim.easing);

  switch (anim.type) {
    case 'fade_in':
      base.opacityMultiplier *= rawT;
      break;
    case 'fade_out':
      base.opacityMultiplier *= 1 - rawT;
      break;
    case 'slide_left':
      base.offsetX += (1 - t) * 180;
      base.opacityMultiplier *= Math.min(1, rawT * 1.4);
      break;
    case 'slide_right':
      base.offsetX -= (1 - t) * 180;
      base.opacityMultiplier *= Math.min(1, rawT * 1.4);
      break;
    case 'slide_up':
      base.offsetY += (1 - t) * 160;
      base.opacityMultiplier *= Math.min(1, rawT * 1.4);
      break;
    case 'slide_down':
      base.offsetY -= (1 - t) * 160;
      base.opacityMultiplier *= Math.min(1, rawT * 1.4);
      break;
    case 'zoom_in':
      base.scale *= 0.65 + t * 0.35;
      base.opacityMultiplier *= Math.min(1, rawT * 1.4);
      break;
    case 'zoom_out':
      base.scale *= 1.35 - t * 0.35;
      break;
    case 'pop':
      base.scale *= Math.max(0.1, easeProgress(rawT, 'spring'));
      base.opacityMultiplier *= Math.min(1, rawT * 2);
      break;
    case 'typewriter':
      base.revealRatio = rawT;
      break;
    case 'highlight':
      base.highlightPulse = Math.sin(Math.min(1, rawT) * Math.PI);
      break;
    default:
      break;
  }

  return base;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    const words = para.split(' ');
    let current = words[0] || '';
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function drawBackground(ctx: CanvasRenderingContext2D, slide: StorySlide, w: number, h: number) {
  const treatment = slide.backgroundTreatment;
  if (treatment?.mode === 'gradient' && treatment.gradientFrom && treatment.gradientTo) {
    const angleRad = ((treatment.gradientAngle ?? 160) * Math.PI) / 180;
    const dx = Math.cos(angleRad) * w;
    const dy = Math.sin(angleRad) * h;
    const grad = ctx.createLinearGradient(w / 2 - dx / 2, h / 2 - dy / 2, w / 2 + dx / 2, h / 2 + dy / 2);
    grad.addColorStop(0, treatment.gradientFrom);
    grad.addColorStop(1, treatment.gradientTo);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = slide.backgroundColor || '#14110F';
  }
  ctx.fillRect(0, 0, w, h);
}

function drawMediaElement(
  ctx: CanvasRenderingContext2D,
  media: HTMLImageElement | HTMLVideoElement,
  naturalW: number,
  naturalH: number,
  slide: StorySlide,
  canvasW: number,
  canvasH: number
) {
  if (!naturalW || !naturalH) return;
  const tf = slide.mediaTransform || { fit: 'cover', scale: 1, offsetX: 0, offsetY: 0 };

  let drawW = canvasW;
  let drawH = canvasH;

  if (tf.fit === 'cover') {
    const ratio = Math.max(canvasW / naturalW, canvasH / naturalH);
    drawW = naturalW * ratio;
    drawH = naturalH * ratio;
  } else if (tf.fit === 'contain') {
    const ratio = Math.min(canvasW / naturalW, canvasH / naturalH);
    drawW = naturalW * ratio;
    drawH = naturalH * ratio;
  }

  drawW *= tf.scale || 1;
  drawH *= tf.scale || 1;

  const cssFilter = buildCssMediaFilter(tf);
  ctx.save();
  ctx.translate(canvasW / 2 + (tf.offsetX || 0), canvasH / 2 + (tf.offsetY || 0));
  if (tf.rotation) {
    ctx.rotate((tf.rotation * Math.PI) / 180);
  }
  if (tf.flipX || tf.flipY) {
    ctx.scale(tf.flipX ? -1 : 1, tf.flipY ? -1 : 1);
  }
  ctx.filter = cssFilter !== 'none' ? cssFilter : 'none';
  ctx.drawImage(media, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.filter = 'none';
  ctx.restore();

  drawCanvasVignetteAndFrame(ctx, canvasW, canvasH, tf);
}

function drawShapeLayer(ctx: CanvasRenderingContext2D, layer: ShapeLayer) {
  const hw = layer.width / 2;
  const hh = layer.height / 2;
  ctx.fillStyle = layer.fillColor;

  if (layer.shapeType === 'circle') {
    ctx.beginPath();
    ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
    ctx.fill();
    if (layer.strokeColor && layer.strokeWidth > 0) {
      ctx.strokeStyle = layer.strokeColor;
      ctx.lineWidth = layer.strokeWidth;
      ctx.stroke();
    }
    return;
  }

  if (layer.shapeType === 'pill') {
    drawRoundedRectPath(ctx, -hw, -hh, layer.width, layer.height, Math.min(hw, hh));
    ctx.fill();
    if (layer.strokeColor && layer.strokeWidth > 0) {
      ctx.strokeStyle = layer.strokeColor;
      ctx.lineWidth = layer.strokeWidth;
      ctx.stroke();
    }
    return;
  }

  if (layer.shapeType === 'line') {
    ctx.strokeStyle = layer.fillColor;
    ctx.lineWidth = Math.max(4, layer.height);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-hw, 0);
    ctx.lineTo(hw, 0);
    ctx.stroke();
    return;
  }

  if (layer.shapeType === 'arrow') {
    ctx.strokeStyle = layer.fillColor;
    ctx.lineWidth = Math.max(6, Math.min(18, layer.height * 0.25));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-hw, 0);
    ctx.lineTo(hw - 12, 0);
    ctx.moveTo(hw - 36, -Math.min(28, hh * 0.8));
    ctx.lineTo(hw - 6, 0);
    ctx.lineTo(hw - 36, Math.min(28, hh * 0.8));
    ctx.stroke();
    return;
  }

  if (layer.shapeType === 'triangle') {
    ctx.beginPath();
    ctx.moveTo(0, -hh);
    ctx.lineTo(hw, hh);
    ctx.lineTo(-hw, hh);
    ctx.closePath();
    ctx.fill();
    if (layer.strokeColor && layer.strokeWidth > 0) {
      ctx.strokeStyle = layer.strokeColor;
      ctx.lineWidth = layer.strokeWidth;
      ctx.stroke();
    }
    return;
  }

  if (layer.shapeType === 'star') {
    ctx.beginPath();
    const spikes = 5;
    const outerR = Math.min(hw, hh);
    const innerR = outerR * 0.45;
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const angle = (i * Math.PI) / spikes - Math.PI / 2;
      const px = Math.cos(angle) * r;
      const py = Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    return;
  }

  drawRoundedRectPath(
    ctx,
    -hw,
    -hh,
    layer.width,
    layer.height,
    layer.shapeType === 'rectangle' ? 0 : layer.borderRadius || 24
  );
  ctx.fill();
  if (layer.strokeColor && layer.strokeWidth > 0) {
    ctx.strokeStyle = layer.strokeColor;
    ctx.lineWidth = layer.strokeWidth;
    ctx.stroke();
  }
}

function drawTextLayer(ctx: CanvasRenderingContext2D, layer: TextLayer, anim: AnimationTransform) {
  const s = layer.style;
  const rawText = s.uppercase ? layer.text.toUpperCase() : layer.text;
  const visibleChars = Math.max(0, Math.round(rawText.length * anim.revealRatio));
  const displayText = rawText.slice(0, visibleChars);
  if (!displayText) return;

  const fontWeight = s.fontWeight || 700;
  const fontSize = s.fontSize || 56;
  const fontStyle = s.fontStyle || 'normal';
  ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px "${s.fontFamily}", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = s.textAlign || 'center';

  const pad = s.backgroundPadding ?? (s.backgroundColor ? 20 : 0);
  const maxTextW = Math.max(40, layer.width - pad * 2);
  const lines = wrapTextLines(ctx, displayText, maxTextW);
  const lineH = fontSize * (s.lineHeight || 1.2);
  const totalH = lines.length * lineH;

  if (s.backgroundColor || anim.highlightPulse > 0.05) {
    ctx.save();
    ctx.fillStyle = s.backgroundColor || '#FACC15';
    if (!s.backgroundColor && anim.highlightPulse > 0.05) {
      ctx.globalAlpha *= anim.highlightPulse * 0.45;
    }
    drawRoundedRectPath(
      ctx,
      -layer.width / 2,
      -Math.max(layer.height, totalH + pad * 2) / 2,
      layer.width,
      Math.max(layer.height, totalH + pad * 2),
      s.borderRadius ?? 20
    );
    ctx.fill();
    ctx.restore();
  }

  if (s.shadowColor && (s.shadowBlur ?? 0) > 0) {
    ctx.shadowColor = s.shadowColor;
    ctx.shadowBlur = s.shadowBlur ?? 12;
    ctx.shadowOffsetY = 4;
  }

  const anchorX =
    s.textAlign === 'left'
      ? -layer.width / 2 + pad
      : s.textAlign === 'right'
        ? layer.width / 2 - pad
        : 0;

  let curY = -totalH / 2 + lineH / 2;
  for (const line of lines) {
    if (s.strokeColor && (s.strokeWidth ?? 0) > 0) {
      ctx.strokeStyle = s.strokeColor;
      ctx.lineWidth = (s.strokeWidth ?? 2) * 2;
      ctx.lineJoin = 'round';
      ctx.strokeText(line, anchorX, curY);
    }
    ctx.fillStyle = s.color || '#FFFFFF';
    ctx.fillText(line, anchorX, curY);
    curY += lineH;
  }
}

function drawEmojiLayer(ctx: CanvasRenderingContext2D, layer: EmojiLayer) {
  ctx.font = `${layer.fontSize || 120}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(layer.emoji, 0, 0);
}

async function preloadLayerAssets(layers: StoryLayer[]): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>();
  await Promise.all(
    layers
      .filter((l) => l.visible)
      .map(async (layer) => {
        try {
          if (layer.type === 'sticker') {
            if (layer.svgMarkup) {
              map.set(layer.id, await loadSvgAsImage(layer.svgMarkup));
            } else if (layer.url) {
              map.set(layer.id, await loadImage(layer.url));
            }
          } else if (layer.type === 'image' || layer.type === 'gif') {
            map.set(layer.id, await loadImage(layer.url));
          }
        } catch {
          // Skip unloadable decorative overlay rather than crashing entire export
        }
      })
  );
  return map;
}

function drawDrawingLayer(ctx: CanvasRenderingContext2D, layer: DrawingLayer) {
  if (!layer.points || layer.points.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = layer.strokeColor || '#FFFFFF';
  ctx.lineWidth = Math.max(2, layer.strokeWidth || 12);
  if (layer.brushMode === 'highlighter') {
    ctx.globalAlpha *= 0.42;
  }

  const pts = layer.points.map((p) => ({
    x: (p.x - 0.5) * layer.width,
    y: (p.y - 0.5) * layer.height,
  }));

  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
  ctx.restore();
}

function drawPrivacyLayer(ctx: CanvasRenderingContext2D, layer: PrivacyLayer) {
  const w = Math.max(2, Math.round(layer.width));
  const h = Math.max(2, Math.round(layer.height));
  const sx = Math.max(0, Math.round(layer.x));
  const sy = Math.max(0, Math.round(layer.y));
  const sw = Math.min(ctx.canvas.width - sx, w);
  const sh = Math.min(ctx.canvas.height - sy, h);
  if (sw < 2 || sh < 2) return;

  const offCanvas = document.createElement('canvas');
  offCanvas.width = w;
  offCanvas.height = h;
  const offCtx = offCanvas.getContext('2d');
  if (!offCtx) return;

  if (layer.effect === 'pixelate') {
    const blockSize = Math.max(4, Math.round((layer.intensity || 16) * 1.4));
    const tinyW = Math.max(2, Math.round(w / blockSize));
    const tinyH = Math.max(2, Math.round(h / blockSize));
    const tiny = document.createElement('canvas');
    tiny.width = tinyW;
    tiny.height = tinyH;
    const tinyCtx = tiny.getContext('2d');
    if (tinyCtx) {
      tinyCtx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, tinyW, tinyH);
      offCtx.imageSmoothingEnabled = false;
      offCtx.drawImage(tiny, 0, 0, tinyW, tinyH, 0, 0, w, h);
    }
  } else {
    const pad = Math.max(8, Math.round((layer.intensity || 16) * 1.5));
    const psx = Math.max(0, sx - pad);
    const psy = Math.max(0, sy - pad);
    const psw = Math.min(ctx.canvas.width - psx, sw + pad * 2);
    const psh = Math.min(ctx.canvas.height - psy, sh + pad * 2);
    offCtx.filter = `blur(${Math.max(2, layer.intensity || 16)}px)`;
    offCtx.drawImage(
      ctx.canvas,
      psx,
      psy,
      psw,
      psh,
      psx - sx,
      psy - sy,
      psw,
      psh
    );
    offCtx.filter = 'none';
  }

  ctx.save();
  if (layer.borderRadius > 0) {
    drawRoundedRectPath(ctx, -layer.width / 2, -layer.height / 2, layer.width, layer.height, layer.borderRadius);
    ctx.clip();
  }
  ctx.drawImage(offCanvas, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
  ctx.restore();
}

function drawLayersAtTime(
  ctx: CanvasRenderingContext2D,
  layers: StoryLayer[],
  assetImages: Map<string, HTMLImageElement>,
  timeSec: number
) {
  const ordered = [...layers].filter((l) => l.visible).sort((a, b) => a.zIndex - b.zIndex);
  for (const layer of ordered) {
    const anim = computeLayerAnimation(layer, timeSec);
    const effectiveOpacity = layer.opacity * anim.opacityMultiplier;
    if (effectiveOpacity <= 0.01) continue;

    ctx.save();
    const cx = layer.x + layer.width / 2 + anim.offsetX;
    const cy = layer.y + layer.height / 2 + anim.offsetY;
    ctx.translate(cx, cy);
    ctx.rotate(((layer.rotation || 0) * Math.PI) / 180);
    ctx.scale(anim.scale, anim.scale);
    ctx.globalAlpha = Math.max(0, Math.min(1, effectiveOpacity));

    if (layer.type === 'shape') {
      drawShapeLayer(ctx, layer);
    } else if (layer.type === 'text') {
      drawTextLayer(ctx, layer, anim);
    } else if (layer.type === 'emoji') {
      drawEmojiLayer(ctx, layer);
    } else if (layer.type === 'drawing') {
      drawDrawingLayer(ctx, layer);
    } else if (layer.type === 'privacy') {
      drawPrivacyLayer(ctx, layer);
    } else if (layer.type === 'image' || layer.type === 'sticker' || layer.type === 'gif') {
      const img = assetImages.get(layer.id);
      if (img) {
        const radius =
          layer.type === 'image' ? (layer as ImageOverlayLayer).borderRadius || 0 : 0;
        if (radius > 0) {
          drawRoundedRectPath(ctx, -layer.width / 2, -layer.height / 2, layer.width, layer.height, radius);
          ctx.clip();
        }
        ctx.drawImage(img, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
      }
    }

    ctx.restore();
  }
}

export class ClientCanvasStoryRenderer implements IStoryRenderer {
  readonly name = 'unool-client-canvas-webaudio';

  async renderSlide(
    slide: StorySlide,
    options?: {
      signal?: AbortSignal;
      onProgress?: (percent: number, stage: string) => void;
    }
  ): Promise<RenderedSlideOutput> {
    const req = getRenderRequirements(slide);
    options?.onProgress?.(5, 'Preparing canvas and assets…');

    if (req.outputFormat === 'image') {
      return this.renderImage(slide, req.width, req.height, options?.onProgress);
    }
    return this.renderVideo(slide, req.width, req.height, req.durationSeconds, req.fps, options);
  }

  private async renderImage(
    slide: StorySlide,
    width: number,
    height: number,
    onProgress?: (percent: number, stage: string) => void
  ): Promise<RenderedSlideOutput> {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is not available in this browser.');

    drawBackground(ctx, slide, width, height);

    if (slide.sourceMediaUrl && slide.sourceMediaType === 'image') {
      onProgress?.(30, 'Loading source image…');
      const img = await loadImage(slide.sourceMediaUrl);
      drawMediaElement(ctx, img, img.naturalWidth, img.naturalHeight, slide, width, height);
    }

    onProgress?.(60, 'Rendering editable layers…');
    const assets = await preloadLayerAssets(slide.layers);
    drawLayersAtTime(ctx, slide.layers, assets, 1);

    onProgress?.(90, 'Encoding JPEG output…');
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to export JPEG from canvas.'))),
        'image/jpeg',
        0.92
      );
    });

    onProgress?.(100, 'Ready');
    return {
      blob,
      mimeType: 'image/jpeg',
      width,
      height,
      durationSeconds: slide.durationSeconds || 5,
      outputFormat: 'image',
      metaCompatible: true,
    };
  }

  private async renderVideo(
    slide: StorySlide,
    width: number,
    height: number,
    durationSeconds: number,
    fps: number,
    options?: {
      signal?: AbortSignal;
      onProgress?: (percent: number, stage: string) => void;
    }
  ): Promise<RenderedSlideOutput> {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is not available in this browser.');

    const assets = await preloadLayerAssets(slide.layers);
    let sourceImg: HTMLImageElement | null = null;
    let sourceVideo: HTMLVideoElement | null = null;

    const trimStartSec = Math.max(0, slide.mediaTransform?.trimStartSec || 0);
    const trimEndSec = slide.mediaTransform?.trimEndSec;

    if (slide.sourceMediaUrl && slide.sourceMediaType === 'image') {
      sourceImg = await loadImage(slide.sourceMediaUrl);
    } else if (slide.sourceMediaUrl && slide.sourceMediaType === 'video') {
      sourceVideo = await loadVideo(slide.sourceMediaUrl);
      if (trimStartSec > 0) {
        await new Promise<void>((resolve) => {
          const v = sourceVideo!;
          const timer = setTimeout(resolve, 600);
          v.addEventListener(
            'seeked',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
          v.currentTime = trimStartSec;
        });
      }
    }

    const canvasStream = canvas.captureStream(fps);
    let audioCtx: AudioContext | null = null;
    let stopAudio: (() => void) | null = null;

    if (slide.audioConfig || sourceVideo) {
      try {
        audioCtx = new AudioContext();
        const dest = audioCtx.createMediaStreamDestination();
        const activeSources: AudioScheduledSourceNode[] = [];

        // Original video audio (optional volume)
        if (sourceVideo) {
          const origVol = slide.mediaTransform?.originalVideoVolume ?? slide.audioConfig?.originalVideoVolume ?? 1;
          if (origVol > 0) {
            sourceVideo.muted = false;
            const vidNode = audioCtx.createMediaElementSource(sourceVideo);
            const vidGain = audioCtx.createGain();
            vidGain.gain.value = origVol;
            vidNode.connect(vidGain).connect(dest);
          } else {
            sourceVideo.muted = true;
          }
        }

        const scheduleBufferTrack = async (cfg: {
          url: string;
          trimStartSec?: number;
          trimEndSec?: number;
          startOffsetSec?: number;
          volume: number;
          fadeInSec?: number;
          fadeOutSec?: number;
        }) => {
          const res = await fetch(cfg.url);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const buf = await audioCtx!.decodeAudioData(arr);
          const src = audioCtx!.createBufferSource();
          src.buffer = buf;
          const gain = audioCtx!.createGain();
          const now = audioCtx!.currentTime;
          const offset = Math.max(0, cfg.startOffsetSec || 0);
          const trimStart = Math.max(0, cfg.trimStartSec || 0);
          const clipDur = Math.min(
            durationSeconds - offset,
            (cfg.trimEndSec ?? buf.duration) - trimStart
          );
          if (clipDur <= 0) return;

          const startAt = now + offset;
          const endAt = startAt + clipDur;
          const fadeIn = Math.min(cfg.fadeInSec || 0, clipDur / 2);
          const fadeOut = Math.min(cfg.fadeOutSec || 0, clipDur / 2);

          gain.gain.setValueAtTime(fadeIn > 0 ? 0.001 : cfg.volume, startAt);
          if (fadeIn > 0) {
            gain.gain.linearRampToValueAtTime(cfg.volume, startAt + fadeIn);
          }
          if (fadeOut > 0) {
            gain.gain.setValueAtTime(cfg.volume, Math.max(startAt + fadeIn, endAt - fadeOut));
            gain.gain.linearRampToValueAtTime(0.001, endAt);
          }

          src.connect(gain).connect(dest);
          src.start(startAt, trimStart, clipDur);
          activeSources.push(src);
        };

        if (slide.audioConfig) {
          await scheduleBufferTrack({
            url: slide.audioConfig.url,
            trimStartSec: slide.audioConfig.trimStartSec,
            trimEndSec: slide.audioConfig.trimEndSec,
            startOffsetSec: slide.audioConfig.startOffsetSec,
            volume: slide.audioConfig.musicVolume,
            fadeInSec: slide.audioConfig.fadeInSec,
            fadeOutSec: slide.audioConfig.fadeOutSec,
          });
          if (slide.audioConfig.voiceover?.url) {
            await scheduleBufferTrack({
              url: slide.audioConfig.voiceover.url,
              startOffsetSec: slide.audioConfig.voiceover.startOffsetSec,
              volume: slide.audioConfig.voiceover.volume,
            });
          }
        }

        for (const track of dest.stream.getAudioTracks()) {
          canvasStream.addTrack(track);
        }

        stopAudio = () => {
          for (const s of activeSources) {
            try {
              s.stop();
            } catch {
              // ignore already stopped
            }
          }
          audioCtx?.close().catch(() => {});
        };
      } catch {
        // Proceed with video-only stream if browser blocks audio context
      }
    }

    const recorderChoice = selectBestVideoRecorderMimeType((m) =>
      typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)
    );

    const chunks: BlobPart[] = [];
    const recorder = new MediaRecorder(canvasStream, {
      mimeType: recorderChoice.mimeType,
      videoBitsPerSecond: 4_500_000,
    });

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const finishedPromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorderChoice.mimeType.split(';')[0] }));
      recorder.onerror = () => reject(new Error('MediaRecorder failed during Story rendering.'));
    });

    recorder.start(250);
    if (sourceVideo) {
      await sourceVideo.play().catch(() => {});
    }

    const startedAt = performance.now();
    const durationMs = durationSeconds * 1000;

    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (options?.signal?.aborted) {
          recorder.stop();
          stopAudio?.();
          sourceVideo?.pause();
          reject(new Error('Render cancelled by user.'));
          return;
        }
        const elapsedMs = performance.now() - startedAt;
        const elapsedSec = elapsedMs / 1000;

        const tr = computeSlideTransitionState(slide.transition, elapsedSec);

        // Clean backdrop so fade/slide transitions never leave trails from prior frames
        ctx.fillStyle = '#0B0908';
        ctx.fillRect(0, 0, width, height);

        ctx.save();
        if (tr.active) {
          ctx.globalAlpha = tr.opacity;
          if (tr.translateXPct !== 0) {
            ctx.translate((tr.translateXPct / 100) * width, 0);
          }
          if (tr.scale !== 1) {
            ctx.translate(width / 2, height / 2);
            ctx.scale(tr.scale, tr.scale);
            ctx.translate(-width / 2, -height / 2);
          }
        }
        drawBackground(ctx, slide, width, height);
        if (sourceVideo) {
          drawMediaElement(ctx, sourceVideo, sourceVideo.videoWidth, sourceVideo.videoHeight, slide, width, height);
        } else if (sourceImg) {
          drawMediaElement(ctx, sourceImg, sourceImg.naturalWidth, sourceImg.naturalHeight, slide, width, height);
        }
        drawLayersAtTime(ctx, slide.layers, assets, elapsedSec);
        ctx.restore();

        const pct = Math.min(96, Math.round((elapsedMs / durationMs) * 90) + 5);
        options?.onProgress?.(pct, `Rendering video… ${Math.min(durationSeconds, elapsedSec).toFixed(1)}s / ${durationSeconds}s`);

        if (
          sourceVideo &&
          typeof trimEndSec === 'number' &&
          Number.isFinite(trimEndSec) &&
          sourceVideo.currentTime >= trimEndSec
        ) {
          sourceVideo.pause();
        }

        if (elapsedMs >= durationMs) {
          resolve();
        } else {
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    });

    sourceVideo?.pause();
    recorder.stop();
    stopAudio?.();

    const blob = await finishedPromise;
    options?.onProgress?.(100, 'Ready');

    return {
      blob,
      mimeType: recorderChoice.mimeType.split(';')[0],
      width,
      height,
      durationSeconds,
      outputFormat: 'video',
      metaCompatible: recorderChoice.metaCompatible,
      warning: recorderChoice.metaCompatible
        ? undefined
        : 'Your browser exported WebM video. Meta Story publishing requires MP4/MOV — download this clip for manual posting or render on an MP4-capable browser/service.',
    };
  }
}

/**
 * Real-time audio mix preview player for the Story Audio panel.
 */
export class StoryAudioPreviewPlayer {
  private audioCtx: AudioContext | null = null;
  private activeNodes: AudioBufferSourceNode[] = [];
  private isPlaying = false;

  async play(config: StoryAudioConfig, maxDurationSec: number, onEnded?: () => void) {
    this.stop();
    const ctx = new AudioContext();
    this.audioCtx = ctx;
    this.isPlaying = true;

    const startTrack = async (
      url: string,
      opts: { trimStart: number; trimEnd?: number; offset: number; volume: number; fadeIn: number; fadeOut: number }
    ) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Unable to fetch audio track for preview.');
      const arr = await res.arrayBuffer();
      const buf = await ctx.decodeAudioData(arr);
      if (!this.isPlaying) return;

      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      const now = ctx.currentTime;
      const startAt = now + Math.max(0, opts.offset);
      const trimStart = Math.max(0, opts.trimStart);
      const clipDur = Math.max(
        0.1,
        Math.min(maxDurationSec - opts.offset, (opts.trimEnd ?? buf.duration) - trimStart)
      );
      const endAt = startAt + clipDur;

      const fadeIn = Math.min(opts.fadeIn, clipDur / 2);
      const fadeOut = Math.min(opts.fadeOut, clipDur / 2);
      gain.gain.setValueAtTime(fadeIn > 0 ? 0.001 : opts.volume, startAt);
      if (fadeIn > 0) gain.gain.linearRampToValueAtTime(opts.volume, startAt + fadeIn);
      if (fadeOut > 0) {
        gain.gain.setValueAtTime(opts.volume, Math.max(startAt + fadeIn, endAt - fadeOut));
        gain.gain.linearRampToValueAtTime(0.001, endAt);
      }

      src.connect(gain).connect(ctx.destination);
      src.start(startAt, trimStart, clipDur);
      this.activeNodes.push(src);
      return src;
    };

    const primary = await startTrack(config.url, {
      trimStart: config.trimStartSec || 0,
      trimEnd: config.trimEndSec,
      offset: config.startOffsetSec || 0,
      volume: config.musicVolume,
      fadeIn: config.fadeInSec || 0,
      fadeOut: config.fadeOutSec || 0,
    });

    if (config.voiceover?.url) {
      await startTrack(config.voiceover.url, {
        trimStart: 0,
        offset: config.voiceover.startOffsetSec || 0,
        volume: config.voiceover.volume,
        fadeIn: 0,
        fadeOut: 0,
      }).catch(() => {});
    }

    if (primary) {
      primary.onended = () => {
        if (this.isPlaying) {
          this.stop();
          onEnded?.();
        }
      };
    }
  }

  stop() {
    this.isPlaying = false;
    for (const node of this.activeNodes) {
      try {
        node.stop();
      } catch {
        // ignore
      }
    }
    this.activeNodes = [];
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}

/**
 * Mixes user-uploaded audio (Option A) directly into an existing video file using
 * HTML5 Canvas + Web Audio API + MediaRecorder. Preserves original aspect ratio
 * (capped at 1080p) and reports honestly whether the browser produced MP4 or WebM.
 */
export async function mixAudioIntoVideo(params: {
  videoUrl: string;
  audioConfig: StoryAudioConfig;
  signal?: AbortSignal;
  onProgress?: (percent: number, stage: string) => void;
}): Promise<RenderedSlideOutput> {
  params.onProgress?.(5, 'Loading source video…');
  const video = await loadVideo(params.videoUrl);
  const srcW = video.videoWidth || 1080;
  const srcH = video.videoHeight || 1920;
  const maxDim = 1080;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const width = Math.max(2, Math.round((srcW * scale) / 2) * 2);
  const height = Math.max(2, Math.round((srcH * scale) / 2) * 2);
  const durationSeconds = Math.max(
    1,
    Math.min(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 15, 90)
  );

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is not available in this browser.');

  const canvasStream = canvas.captureStream(30);
  const audioCtx = new AudioContext();
  const dest = audioCtx.createMediaStreamDestination();
  const activeSources: AudioScheduledSourceNode[] = [];

  try {
    const origVol = params.audioConfig.originalVideoVolume ?? 1;
    if (origVol > 0) {
      video.muted = false;
      const vidNode = audioCtx.createMediaElementSource(video);
      const vidGain = audioCtx.createGain();
      vidGain.gain.value = origVol;
      vidNode.connect(vidGain).connect(dest);
    }

    const scheduleTrack = async (cfg: {
      url: string;
      trimStartSec?: number;
      trimEndSec?: number;
      startOffsetSec?: number;
      volume: number;
      fadeInSec?: number;
      fadeOutSec?: number;
    }) => {
      const res = await fetch(cfg.url);
      if (!res.ok) throw new Error('Could not fetch uploaded audio track.');
      const arr = await res.arrayBuffer();
      const buf = await audioCtx.decodeAudioData(arr);
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      const gain = audioCtx.createGain();
      const now = audioCtx.currentTime;
      const offset = Math.max(0, cfg.startOffsetSec || 0);
      const trimStart = Math.max(0, cfg.trimStartSec || 0);
      const clipDur = Math.min(
        durationSeconds - offset,
        (cfg.trimEndSec ?? buf.duration) - trimStart
      );
      if (clipDur <= 0) return;

      const startAt = now + offset;
      const endAt = startAt + clipDur;
      const fadeIn = Math.min(cfg.fadeInSec || 0, clipDur / 2);
      const fadeOut = Math.min(cfg.fadeOutSec || 0, clipDur / 2);

      gain.gain.setValueAtTime(fadeIn > 0 ? 0.001 : cfg.volume, startAt);
      if (fadeIn > 0) gain.gain.linearRampToValueAtTime(cfg.volume, startAt + fadeIn);
      if (fadeOut > 0) {
        gain.gain.setValueAtTime(cfg.volume, Math.max(startAt + fadeIn, endAt - fadeOut));
        gain.gain.linearRampToValueAtTime(0.001, endAt);
      }

      src.connect(gain).connect(dest);
      src.start(startAt, trimStart, clipDur);
      activeSources.push(src);
    };

    params.onProgress?.(15, 'Preparing audio mix…');
    await scheduleTrack({
      url: params.audioConfig.url,
      trimStartSec: params.audioConfig.trimStartSec,
      trimEndSec: params.audioConfig.trimEndSec,
      startOffsetSec: params.audioConfig.startOffsetSec,
      volume: params.audioConfig.musicVolume,
      fadeInSec: params.audioConfig.fadeInSec,
      fadeOutSec: params.audioConfig.fadeOutSec,
    });

    if (params.audioConfig.voiceover?.url) {
      await scheduleTrack({
        url: params.audioConfig.voiceover.url,
        startOffsetSec: params.audioConfig.voiceover.startOffsetSec,
        volume: params.audioConfig.voiceover.volume,
      });
    }

    for (const track of dest.stream.getAudioTracks()) {
      canvasStream.addTrack(track);
    }
  } catch (err) {
    audioCtx.close().catch(() => {});
    throw err instanceof Error ? err : new Error('Failed to decode or mix audio track.');
  }

  const recorderChoice = selectBestVideoRecorderMimeType(
    (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)
  );
  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(canvasStream, {
    mimeType: recorderChoice.mimeType,
    videoBitsPerSecond: 4_500_000,
  });
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  const finishedPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () =>
      resolve(new Blob(chunks, { type: recorderChoice.mimeType.split(';')[0] }));
    recorder.onerror = () => reject(new Error('MediaRecorder failed while mixing audio.'));
  });

  const cleanupAudio = () => {
    for (const s of activeSources) {
      try {
        s.stop();
      } catch {
        // ignore
      }
    }
    audioCtx.close().catch(() => {});
  };

  video.currentTime = 0;
  recorder.start(250);
  await video.play().catch(() => {});

  const startedAt = performance.now();
  const durationMs = durationSeconds * 1000;

  await new Promise<void>((resolve, reject) => {
    const tick = () => {
      if (params.signal?.aborted) {
        recorder.stop();
        video.pause();
        cleanupAudio();
        reject(new Error('Audio mixing cancelled.'));
        return;
      }
      const elapsedMs = performance.now() - startedAt;
      ctx.drawImage(video, 0, 0, width, height);
      const pct = Math.min(96, Math.round((elapsedMs / durationMs) * 80) + 15);
      params.onProgress?.(
        pct,
        `Mixing audio… ${Math.min(durationSeconds, elapsedMs / 1000).toFixed(1)}s / ${durationSeconds.toFixed(1)}s`
      );
      if (elapsedMs >= durationMs || video.ended) {
        resolve();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });

  video.pause();
  recorder.stop();
  cleanupAudio();

  const blob = await finishedPromise;
  params.onProgress?.(100, 'Ready');

  return {
    blob,
    mimeType: recorderChoice.mimeType.split(';')[0],
    width,
    height,
    durationSeconds,
    outputFormat: 'video',
    metaCompatible: recorderChoice.metaCompatible,
    warning: recorderChoice.metaCompatible
      ? undefined
      : 'Your browser exported WebM video. Meta Reels/Stories require MP4 or MOV — re-export on an MP4-capable browser before publishing.',
  };
}

export const clientStoryRenderer = new ClientCanvasStoryRenderer();
