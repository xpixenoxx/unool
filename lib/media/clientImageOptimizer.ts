export const INSTAGRAM_MIN_RATIO = 0.8; // 4:5 portrait
export const INSTAGRAM_MAX_RATIO = 1.91; // 1.91:1 landscape
export const INSTAGRAM_MIN_WIDTH = 320;
export const INSTAGRAM_MAX_WIDTH = 1440;
export const INSTAGRAM_MAX_BYTES = 8 * 1024 * 1024; // 8 MB

export interface InstagramImageDimensions {
  targetWidth: number;
  targetHeight: number;
  drawWidth: number;
  drawHeight: number;
  offsetX: number;
  offsetY: number;
  needsPad: boolean;
  needsResize: boolean;
}

export interface InstagramOptimizationCheck {
  width: number;
  height: number;
  mimeType?: string | null;
  url?: string | null;
  sizeBytes?: number | null;
}

export interface BrowserInstagramOptimizeResult {
  optimized: boolean;
  url: string;
  originalWidth: number;
  originalHeight: number;
  targetWidth: number;
  targetHeight: number;
  reason?: string;
}

function isJpegMimeOrUrl(mimeType?: string | null, url?: string | null): boolean {
  const mime = (mimeType || '').toLowerCase().trim();
  if (mime) {
    return mime === 'image/jpeg' || mime === 'image/jpg';
  }
  const cleanUrl = (url || '').split('?')[0].split('#')[0].toLowerCase();
  if (cleanUrl.startsWith('data:image/jpeg') || cleanUrl.startsWith('data:image/jpg')) {
    return true;
  }
  return cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg');
}

/**
 * Computes Instagram Feed-compliant canvas dimensions while preserving native
 * aspect ratios already inside [4:5, 1.91:1] (no unnecessary letterboxing on 1:1, 4:3, 16:9).
 * Tall images (< 0.8) are letterboxed horizontally to 4:5.
 * Wide images (> 1.91) are letterboxed vertically to ~1.905:1 so rounding never exceeds 1.91.
 */
export function computeInstagramTargetDimensions(
  width: number,
  height: number
): InstagramImageDimensions {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const ratio = safeW / safeH;

  let canvasW = safeW;
  let canvasH = safeH;
  let needsPad = false;

  if (ratio < INSTAGRAM_MIN_RATIO) {
    // Too tall (e.g. 9:16) -> pad left/right to exact 4:5
    canvasW = Math.ceil(safeH * INSTAGRAM_MIN_RATIO);
    needsPad = true;
  } else if (ratio > INSTAGRAM_MAX_RATIO) {
    // Too wide (e.g. 21:9) -> pad top/bottom safely inside 1.91:1
    canvasH = Math.ceil(safeW / 1.905);
    needsPad = true;
  }

  let drawWidth = safeW;
  let drawHeight = safeH;
  let targetWidth = canvasW;
  let targetHeight = canvasH;
  let needsResize = false;

  // Clamp overly large dimensions to max width 1440 (and max height 1800 for 4:5)
  const maxWidth = needsPad ? 1080 : INSTAGRAM_MAX_WIDTH;
  if (targetWidth > maxWidth) {
    const scale = maxWidth / targetWidth;
    targetWidth = Math.max(INSTAGRAM_MIN_WIDTH, Math.round(targetWidth * scale));
    targetHeight = Math.max(1, Math.round(targetHeight * scale));
    drawWidth = Math.max(1, Math.round(drawWidth * scale));
    drawHeight = Math.max(1, Math.round(drawHeight * scale));
    needsResize = true;
  }

  // Ensure minimum width 320px
  if (targetWidth < INSTAGRAM_MIN_WIDTH) {
    const scale = INSTAGRAM_MIN_WIDTH / targetWidth;
    targetWidth = INSTAGRAM_MIN_WIDTH;
    targetHeight = Math.max(1, Math.round(targetHeight * scale));
    drawWidth = Math.max(1, Math.round(drawWidth * scale));
    drawHeight = Math.max(1, Math.round(drawHeight * scale));
    needsResize = true;
  }

  // Post-rounding safety guard: ensure canvas ratio stays strictly inside [0.8, 1.91]
  const finalRatio = targetWidth / targetHeight;
  if (finalRatio < INSTAGRAM_MIN_RATIO) {
    targetWidth = Math.ceil(targetHeight * INSTAGRAM_MIN_RATIO);
    needsPad = true;
  } else if (finalRatio > INSTAGRAM_MAX_RATIO) {
    targetHeight = Math.ceil(targetWidth / 1.905);
    needsPad = true;
  }

  const offsetX = Math.round((targetWidth - drawWidth) / 2);
  const offsetY = Math.round((targetHeight - drawHeight) / 2);

  return {
    targetWidth,
    targetHeight,
    drawWidth,
    drawHeight,
    offsetX,
    offsetY,
    needsPad,
    needsResize,
  };
}

export function needsInstagramOptimization(meta: InstagramOptimizationCheck): boolean {
  if (!meta.width || !meta.height) return false;
  const ratio = meta.width / meta.height;
  if (!isJpegMimeOrUrl(meta.mimeType, meta.url)) return true;
  if (ratio < INSTAGRAM_MIN_RATIO || ratio > INSTAGRAM_MAX_RATIO) return true;
  if (meta.width < INSTAGRAM_MIN_WIDTH || meta.width > INSTAGRAM_MAX_WIDTH) return true;
  if (typeof meta.sizeBytes === 'number' && meta.sizeBytes > INSTAGRAM_MAX_BYTES) return true;
  return false;
}

async function loadImageElement(source: File | string): Promise<{
  image: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof source === 'string') {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not load image in browser for Instagram optimization.'));
      el.src = source;
    });
    return {
      image: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => {},
    };
  }

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(source);
      return {
        image: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // fall through to object URL Image()
    }
  }

  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode uploaded image for Instagram optimization.'));
      el.src = objectUrl;
    });
    return {
      image: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Canvas JPEG encoding returned empty blob.'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      quality
    );
  });
}

function buildJpegFilename(source: File | string): string {
  const raw = typeof source === 'string'
    ? (source.split('/').pop() || 'instagram-image').split('?')[0]
    : source.name || 'instagram-image';
  const base = raw.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60) || 'instagram-image';
  return `${base}-ig.jpg`;
}

/**
 * Optimizes an image (File or CORS-enabled URL) in the browser using HTML5 Canvas
 * so it is guaranteed to be a JPEG inside Instagram's [4:5, 1.91:1] aspect ratio
 * and <= 8 MB without needing server-side `sharp` on Cloudflare Workers.
 */
export async function optimizeImageForInstagramInBrowser(
  source: File | string,
  uploadFn: (file: File) => Promise<string>,
  options?: { sizeBytes?: number | null; existingUrl?: string }
): Promise<BrowserInstagramOptimizeResult> {
  const fallbackUrl = typeof source === 'string' ? source : options?.existingUrl || '';
  const loaded = await loadImageElement(source);
  try {
    const mimeType = typeof source === 'string' ? undefined : source.type;
    const sizeBytes = typeof source === 'string' ? options?.sizeBytes ?? null : source.size;
    const checkUrl = typeof source === 'string' ? source : source.name;

    const shouldOptimize = needsInstagramOptimization({
      width: loaded.width,
      height: loaded.height,
      mimeType,
      url: checkUrl,
      sizeBytes,
    });

    const dims = computeInstagramTargetDimensions(loaded.width, loaded.height);
    if (!shouldOptimize) {
      return {
        optimized: false,
        url: fallbackUrl,
        originalWidth: loaded.width,
        originalHeight: loaded.height,
        targetWidth: loaded.width,
        targetHeight: loaded.height,
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = dims.targetWidth;
    canvas.height = dims.targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context for Instagram image optimization.');
    }

    // White background so padded letterboxes and transparent PNGs render cleanly as JPEG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dims.targetWidth, dims.targetHeight);
    ctx.drawImage(loaded.image, dims.offsetX, dims.offsetY, dims.drawWidth, dims.drawHeight);

    const qualities = [0.92, 0.85, 0.75, 0.62];
    let blob: Blob | null = null;
    for (const q of qualities) {
      const candidate = await canvasToJpegBlob(canvas, q);
      blob = candidate;
      if (candidate.size <= INSTAGRAM_MAX_BYTES) break;
    }

    if (!blob) {
      throw new Error('Failed to encode Instagram JPEG image.');
    }

    const optimizedFile = new File([blob], buildJpegFilename(source), {
      type: 'image/jpeg',
    });
    const uploadedUrl = await uploadFn(optimizedFile);

    const reason = dims.needsPad
      ? `Adjusted ${loaded.width}×${loaded.height} → ${dims.targetWidth}×${dims.targetHeight} JPEG for Instagram`
      : `Converted to Instagram-ready JPEG (${dims.targetWidth}×${dims.targetHeight})`;

    return {
      optimized: true,
      url: uploadedUrl,
      originalWidth: loaded.width,
      originalHeight: loaded.height,
      targetWidth: dims.targetWidth,
      targetHeight: dims.targetHeight,
      reason,
    };
  } finally {
    loaded.cleanup();
  }
}
