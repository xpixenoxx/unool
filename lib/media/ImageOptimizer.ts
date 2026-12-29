import { loadSharp } from '@/lib/media/sharpLoader';
import type { Platform, PostMedia } from '@/lib/repositories/interfaces/IPostRepository';
import { logger } from '@/lib/logger';
import { uploadToR2 } from '@/lib/storage/r2';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { validateUrlForFetch } from '@/lib/utils/url-validation';

// ---------------------------------------------------------------------------
// Platform Image Specification Registry
// ---------------------------------------------------------------------------
// Every supported platform is listed here. When a new platform is added,
// just drop another entry into PLATFORM_IMAGE_SPECS — the rest of the
// pipeline handles it automatically.
// ---------------------------------------------------------------------------

export interface PlatformImageSpec {
  /** Ideal width / height ratio (e.g. 4/5 = 0.8). `null` = no constraint. */
  targetRatio: number | null;
  /** Minimum allowed width / height ratio (e.g. 0.8 for Instagram 4:5). */
  minRatio?: number;
  /** Maximum allowed width / height ratio (e.g. 1.91 for Instagram 1.91:1). */
  maxRatio?: number;
  /** Minimum width in pixels the platform accepts. */
  minWidth?: number;
  /** Minimum height in pixels the platform accepts. */
  minHeight?: number;
  /** Maximum width in pixels the platform accepts. */
  maxWidth: number;
  /** Maximum height in pixels the platform accepts. */
  maxHeight: number;
  /** Enforce mathematically exact integer ratio (e.g. 4:3 where width * 3 === height * 4). */
  exactRatio?: { wRatio: number; hRatio: number };
  /** Maximum file size in bytes after encoding. */
  maxFileSizeBytes: number;
  /** Preferred output format. */
  format: 'jpeg' | 'png' | 'webp';
  /** Starting quality (1-100). The optimizer will step down if the file is too big. */
  quality: number;
  /** Pad colour when letter-boxing to hit the target ratio. */
  background: { r: number; g: number; b: number; alpha: number };
}

export interface ImageHeaderInfo {
  width: number;
  height: number;
  format: 'jpeg' | 'png' | 'webp' | 'gif' | 'unknown';
}

/**
 * Zero-dependency binary image header parser for Cloudflare Workers & Node.js.
 * Reads width, height, and format from PNG, GIF, WebP (VP8/VP8L/VP8X), and JPEG (SOF0/1/2).
 */
export function inspectImageBuffer(bytes: Uint8Array): ImageHeaderInfo | null {
  if (!bytes || bytes.length < 10) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR width/height at offsets 16..23 (big-endian)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      width: view.getUint32(16, false),
      height: view.getUint32(20, false),
      format: 'png',
    };
  }

  // GIF: "GIF87a" / "GIF89a" + little-endian width/height at offsets 6..9
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      width: view.getUint16(6, true),
      height: view.getUint16(8, true),
      format: 'gif',
    };
  }

  // WebP: "RIFF"...."WEBP"
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height, format: 'webp' };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return { width, height, format: 'webp' };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height, format: 'webp' };
    }
    return null;
  }

  // JPEG: FF D8 ... scan markers for SOF0 (C0), SOF1 (C1), SOF2 (C2)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) {
        break;
      }
      if (offset + 2 > bytes.length) break;
      const segmentLength = view.getUint16(offset, false);
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (offset + 7 > bytes.length) break;
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        return { width, height, format: 'jpeg' };
      }
      offset += segmentLength;
    }
  }

  return null;
}

export function validateInstagramImageBuffer(
  bytes: Uint8Array
): { valid: boolean; info: ImageHeaderInfo | null; reason?: string } {
  const info = inspectImageBuffer(bytes);
  if (!info) {
    return { valid: false, info: null, reason: 'Unreadable or unsupported image format.' };
  }
  if (info.format !== 'jpeg') {
    return {
      valid: false,
      info,
      reason: `Instagram requires JPEG images (received ${info.format.toUpperCase()}).`,
    };
  }
  if (bytes.length > 8 * 1024 * 1024) {
    return { valid: false, info, reason: 'Image exceeds Instagram 8 MB limit.' };
  }
  const ratio = info.width / Math.max(1, info.height);
  if (ratio < 0.8 || ratio > 1.91) {
    return {
      valid: false,
      info,
      reason: `Aspect ratio ${ratio.toFixed(2)} (${info.width}×${info.height}) is outside Instagram's allowed 4:5 (0.80) to 1.91:1 range.`,
    };
  }
  if (info.width < 320) {
    return {
      valid: false,
      info,
      reason: `Image width ${info.width}px is below Instagram's 320px minimum.`,
    };
  }
  return { valid: true, info };
}

/**
 * A sensible baseline used for platforms without strict image requirements.
 * Ensures every image is at least reasonably compressed and capped in size.
 */
const DEFAULT_SPEC: PlatformImageSpec = {
  targetRatio: null,
  maxWidth: 4096,
  maxHeight: 4096,
  maxFileSizeBytes: 10 * 1024 * 1024, // 10 MB
  format: 'jpeg',
  quality: 90,
  background: { r: 255, g: 255, b: 255, alpha: 1 },
};

/**
 * Platform-specific overrides — only list platforms that differ from DEFAULT_SPEC.
 *
 * Any platform NOT listed here automatically inherits DEFAULT_SPEC, so adding
 * a brand-new platform to the `Platform` type requires ZERO changes in this file.
 * You only need to add an entry here if the platform has a specific aspect ratio,
 * a tighter file-size limit, a non-JPEG format, or a non-white background.
 *
 * Sources for constraints:
 *  - Official developer docs / API docs for each platform.
 *  - Where exact numbers aren't published, conservative best-practice values
 *    are used.
 */
const PLATFORM_IMAGE_SPECS: Partial<Record<Platform, PlatformImageSpec>> = {
  // ── Social / Feed ──────────────────────────────────────────────────────
  instagram: {
    targetRatio: null,          // preserve native ratios inside [4:5, 1.91:1]
    minRatio: 4 / 5,            // 0.8 portrait limit
    maxRatio: 1.91,             // 1.91:1 landscape limit
    minWidth: 320,
    maxWidth: 1440,
    maxHeight: 1800,
    maxFileSizeBytes: 8 * 1024 * 1024,
    format: 'jpeg',
    quality: 90,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  facebook: {
    targetRatio: 1 / 1,         // 1:1 square performs best in feed
    maxWidth: 2048,
    maxHeight: 2048,
    maxFileSizeBytes: 10 * 1024 * 1024,
    format: 'jpeg',
    quality: 85,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  threads: {
    targetRatio: 4 / 5,         // same as IG
    maxWidth: 1080,
    maxHeight: 1350,
    maxFileSizeBytes: 8 * 1024 * 1024,
    format: 'jpeg',
    quality: 90,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  linkedin: {
    targetRatio: 1.91 / 1,      // 1.91:1 landscape recommended
    maxWidth: 1200,
    maxHeight: 628,
    maxFileSizeBytes: 10 * 1024 * 1024,
    format: 'jpeg',
    quality: 85,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  x: {
    targetRatio: 16 / 9,        // 16:9 landscape for timeline cards
    maxWidth: 1600,
    maxHeight: 900,
    maxFileSizeBytes: 5 * 1024 * 1024,
    format: 'jpeg',
    quality: 85,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  bluesky: {                    // 1 MB hard limit — needs aggressive compression
    targetRatio: null,
    maxWidth: 2000,
    maxHeight: 2000,
    maxFileSizeBytes: 1 * 1024 * 1024,
    format: 'jpeg',
    quality: 80,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  mastodon: {                   // Safe across Mastodon 3.x & 4.x instances (<= 16.7M px, <= 10 MB)
    targetRatio: null,
    minRatio: 0.4,
    maxRatio: 2.5,
    maxWidth: 4096,
    maxHeight: 4096,
    maxFileSizeBytes: 10 * 1024 * 1024,
    format: 'jpeg',
    quality: 88,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },

  // ── Visual / Creative ──────────────────────────────────────────────────
  pinterest: {
    targetRatio: 2 / 3,         // 2:3 tall pin for best visibility
    maxWidth: 1000,
    maxHeight: 1500,
    maxFileSizeBytes: 20 * 1024 * 1024,
    format: 'jpeg',
    quality: 90,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  dribbble: {
    targetRatio: 4 / 3,         // 800×600 or 1600×1200 "shot" standard (4:3)
    minWidth: 400,
    minHeight: 300,
    maxWidth: 1600,
    maxHeight: 1200,
    exactRatio: { wRatio: 4, hRatio: 3 },
    maxFileSizeBytes: 10 * 1024 * 1024,
    format: 'png',              // designers prefer lossless on Dribbble
    quality: 95,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },
  youtube: {
    targetRatio: 16 / 9,        // standard video thumbnail
    maxWidth: 1280,
    maxHeight: 720,
    maxFileSizeBytes: 2 * 1024 * 1024,
    format: 'jpeg',
    quality: 85,
    background: { r: 0, g: 0, b: 0, alpha: 1 },  // black letterbox
  },

  // ── Streaming (16:9 with black letterbox) ──────────────────────────────
  twitch: {
    targetRatio: 16 / 9,
    maxWidth: 1920,
    maxHeight: 1080,
    maxFileSizeBytes: 10 * 1024 * 1024,
    format: 'jpeg',
    quality: 85,
    background: { r: 0, g: 0, b: 0, alpha: 1 },
  },
  kick: {
    targetRatio: 16 / 9,
    maxWidth: 1920,
    maxHeight: 1080,
    maxFileSizeBytes: 10 * 1024 * 1024,
    format: 'jpeg',
    quality: 85,
    background: { r: 0, g: 0, b: 0, alpha: 1 },
  },

  // ── Blogging ───────────────────────────────────────────────────────────
  hashnode: {
    targetRatio: 16 / 9,        // cover image best practice
    maxWidth: 1600,
    maxHeight: 900,
    maxFileSizeBytes: 10 * 1024 * 1024,
    format: 'jpeg',
    quality: 85,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },

  // ── Newsletters (email-safe width) ─────────────────────────────────────
  listmonk: {
    targetRatio: null,
    maxWidth: 600,               // email clients cap visible width ~600px
    maxHeight: 2000,
    maxFileSizeBytes: 5 * 1024 * 1024,
    format: 'jpeg',
    quality: 80,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },

  // ── Utility ────────────────────────────────────────────────────────────
  manual: {
    targetRatio: null,
    maxWidth: 4096,
    maxHeight: 4096,
    maxFileSizeBytes: 50 * 1024 * 1024,
    format: 'jpeg',
    quality: 90,
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  },

  // ─────────────────────────────────────────────────────────────────────
  // Platforms NOT listed here (telegram, discord, slack, reddit,
  // medium, devto, warpcast, nostr, lemmy, mewe, skool, whop, and
  // any future platform) automatically use DEFAULT_SPEC.
  // ─────────────────────────────────────────────────────────────────────
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Look up the spec for a platform, falling back to sensible defaults. */
export function getImageSpecForPlatform(platform: Platform): PlatformImageSpec {
  return PLATFORM_IMAGE_SPECS[platform] ?? DEFAULT_SPEC;
}

// ---------------------------------------------------------------------------
// Core optimiser — single entry point
// ---------------------------------------------------------------------------

/**
 * Optimise an array of `PostMedia` items for a given platform.
 *
 * The pipeline for each image:
 *  1. Download the original.
 *  2. Resize / letter-box to hit the platform's target aspect ratio (if any).
 *  3. Clamp to the platform's maximum dimensions.
 *  4. Encode in the preferred format, stepping quality down if the file
 *     exceeds the platform's size limit.
 *  5. Upload the result to R2 and return the new URL.
 *
 * Non-image media (video) is passed through untouched.
 */
export async function optimizeMediaForPlatform(
  mediaUrls: PostMedia[],
  platform: Platform
): Promise<PostMedia[]> {
  const spec = getImageSpecForPlatform(platform);
  const optimizedMedia: PostMedia[] = [];

  for (const media of mediaUrls) {
    if (media.type !== 'image') {
      optimizedMedia.push(media);
      continue;
    }

    try {
      // 1. Fetch original image ------------------------------------------------
      let buffer: Buffer;
      if (media.url.startsWith('data:')) {
        const base64Data = media.url.split(',')[1];
        buffer = Buffer.from(base64Data, 'base64');
      } else {
        const ssrfCheck = await validateUrlForFetch(media.url);
        if (!ssrfCheck.allowed) {
          throw new Error(`Blocked unsafe image URL: ${ssrfCheck.reason || 'SSRF validation failed'}`);
        }
        const response = await fetch(media.url, {
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
          throw new Error(`Failed to fetch image: ${response.statusText}`);
        }
        buffer = Buffer.from(await response.arrayBuffer());
      }

      // 2. Read metadata -------------------------------------------------------
      const sharp = await loadSharp();
      if (!sharp) {
        // Native image processing unavailable (e.g. Cloudflare Workers).
        // Inspect binary header first; only attempt cf.image when non-compliant.
        const header = inspectImageBuffer(buffer);
        const ratio = header ? header.width / Math.max(1, header.height) : null;
        const formatOk = !header || header.format === spec.format;
        const ratioOk =
          ratio === null ||
          ((spec.minRatio === undefined || ratio >= spec.minRatio) &&
            (spec.maxRatio === undefined || ratio <= spec.maxRatio) &&
            (spec.targetRatio === null || Math.abs(ratio - spec.targetRatio) < 0.005));
        const boundsOk =
          !header ||
          ((!spec.minWidth || header.width >= spec.minWidth) &&
            (!spec.maxWidth || header.width <= spec.maxWidth) &&
            (!spec.maxHeight || header.height <= spec.maxHeight) &&
            buffer.length <= spec.maxFileSizeBytes);

        if (header && formatOk && ratioOk && boundsOk) {
          optimizedMedia.push(media);
          continue;
        }

        if (!media.url.startsWith('data:') && header) {
          let cfTargetW = header.width;
          let cfTargetH = header.height;
          if (spec.minRatio !== undefined && cfTargetW / Math.max(1, cfTargetH) < spec.minRatio) {
            cfTargetW = Math.ceil(cfTargetH * spec.minRatio);
          } else if (spec.maxRatio !== undefined && cfTargetW / Math.max(1, cfTargetH) > spec.maxRatio) {
            cfTargetH = Math.ceil(cfTargetW / (spec.maxRatio - 0.005));
          } else if (spec.targetRatio !== null) {
            const curR = cfTargetW / Math.max(1, cfTargetH);
            if (curR > spec.targetRatio) {
              cfTargetH = Math.round(cfTargetW / spec.targetRatio);
            } else {
              cfTargetW = Math.round(cfTargetH * spec.targetRatio);
            }
          }
          if (cfTargetW > spec.maxWidth || cfTargetH > spec.maxHeight) {
            const scale = Math.min(spec.maxWidth / cfTargetW, spec.maxHeight / cfTargetH);
            cfTargetW = Math.max(1, Math.round(cfTargetW * scale));
            cfTargetH = Math.max(1, Math.round(cfTargetH * scale));
          }
          if (spec.minWidth && cfTargetW < spec.minWidth) {
            const scale = spec.minWidth / cfTargetW;
            cfTargetW = spec.minWidth;
            cfTargetH = Math.max(1, Math.round(cfTargetH * scale));
          }

          try {
            const runCfImage = async (quality: number) =>
              fetch(media.url, {
                signal: AbortSignal.timeout(15_000),
                cf: {
                  image: {
                    width: cfTargetW,
                    height: cfTargetH,
                    fit: 'pad',
                    background: '#ffffff',
                    format: spec.format,
                    quality,
                  },
                },
              } as RequestInit);

            const isTransformedCompliant = (transformed: Buffer) => {
              const transformedHeader = inspectImageBuffer(transformed);
              const tRatio = transformedHeader
                ? transformedHeader.width / Math.max(1, transformedHeader.height)
                : null;
              return (
                transformedHeader !== null &&
                transformedHeader.format === spec.format &&
                tRatio !== null &&
                (spec.minRatio === undefined || tRatio >= spec.minRatio) &&
                (spec.maxRatio === undefined || tRatio <= spec.maxRatio) &&
                (!spec.maxWidth || transformedHeader.width <= spec.maxWidth) &&
                (!spec.maxHeight || transformedHeader.height <= spec.maxHeight) &&
                transformed.length <= spec.maxFileSizeBytes
              );
            };

            let cfRes = await runCfImage(spec.quality);
            let finalTransformed: Buffer | null = null;
            if (cfRes.ok) {
              const firstBuf = Buffer.from(await cfRes.arrayBuffer());
              if (isTransformedCompliant(firstBuf)) {
                finalTransformed = firstBuf;
              } else if (firstBuf.length > spec.maxFileSizeBytes) {
                const retryQuality = Math.max(55, spec.quality - 25);
                if (retryQuality < spec.quality) {
                  cfRes = await runCfImage(retryQuality);
                  if (cfRes.ok) {
                    const retryBuf = Buffer.from(await cfRes.arrayBuffer());
                    if (isTransformedCompliant(retryBuf)) {
                      finalTransformed = retryBuf;
                    }
                  }
                }
              }
            }

            if (finalTransformed) {
              const mimeType =
                spec.format === 'png'
                  ? 'image/png'
                  : spec.format === 'webp'
                    ? 'image/webp'
                    : 'image/jpeg';
              const ext = spec.format === 'jpeg' ? 'jpg' : spec.format;
              const key = `optimized/${platform}_${crypto.randomUUID()}.${ext}`;
              const uploaded = await uploadToR2({
                bucket: 'post-media',
                key,
                body: finalTransformed,
                contentType: mimeType,
              });
              optimizedMedia.push({ ...media, url: uploaded.url });
              continue;
            }
          } catch (cfErr) {
            logger.warn('ImageOptimizer: Cloudflare cf.image transform unavailable', {
              platform,
              error: cfErr instanceof Error ? cfErr.message : String(cfErr),
            });
          }
        }

        logger.warn('ImageOptimizer: sharp and cf.image unavailable for non-compliant image', {
          platform,
          header,
          sizeBytes: buffer.length,
        });
        optimizedMedia.push(media);
        continue;
      }
      const image = sharp(buffer);
      const metadata = await image.metadata();

      if (!metadata.width || !metadata.height) {
        optimizedMedia.push(media);
        continue;
      }

      let targetWidth = metadata.width;
      let targetHeight = metadata.height;

      // 3. Aspect-ratio adjustment (letter-box / pillar-box) -------------------
      if (spec.exactRatio) {
        // Platform requires mathematically exact integer ratio (e.g. Dribbble 4:3)
        // Standard Dribbble resolutions: 1600x1200 (Retina) or 800x600 (Standard)
        const origW = metadata.width;
        const origH = metadata.height;
        const targetW = (origW <= 800 && origH <= 600) ? 800 : 1600;
        const targetH = Math.round((targetW * spec.exactRatio.hRatio) / spec.exactRatio.wRatio);
        targetWidth = targetW;
        targetHeight = targetH;
      } else if (spec.minRatio !== undefined || spec.maxRatio !== undefined) {
        const currentRatio = targetWidth / targetHeight;
        if (spec.minRatio !== undefined && currentRatio < spec.minRatio) {
          targetWidth = Math.ceil(targetHeight * spec.minRatio);
          logger.info('Padding tall image to platform minimum aspect ratio', {
            platform,
            from: `${metadata.width}×${metadata.height}`,
            to: `${targetWidth}×${targetHeight}`,
            minRatio: spec.minRatio,
          });
        } else if (spec.maxRatio !== undefined && currentRatio > spec.maxRatio) {
          targetHeight = Math.ceil(targetWidth / (spec.maxRatio - 0.005));
          logger.info('Padding wide image to platform maximum aspect ratio', {
            platform,
            from: `${metadata.width}×${metadata.height}`,
            to: `${targetWidth}×${targetHeight}`,
            maxRatio: spec.maxRatio,
          });
        }
      } else if (spec.targetRatio !== null) {
        const currentRatio = targetWidth / targetHeight;

        // Pad to target ratio if difference exceeds 0.5%
        if (Math.abs(currentRatio - spec.targetRatio) >= 0.005) {
          if (currentRatio > spec.targetRatio) {
            // Wider than target → pad height
            targetHeight = Math.round(targetWidth / spec.targetRatio);
          } else {
            // Taller than target → pad width
            targetWidth = Math.round(targetHeight * spec.targetRatio);
          }

          logger.info('Adjusting aspect ratio for platform', {
            platform,
            from: `${metadata.width}×${metadata.height}`,
            to: `${targetWidth}×${targetHeight}`,
            targetRatio: spec.targetRatio,
          });
        }
      }

      // 4. Clamp to maximum & minimum dimensions --------------------------------
      if (targetWidth > spec.maxWidth || targetHeight > spec.maxHeight) {
        const scale = Math.min(
          spec.maxWidth / targetWidth,
          spec.maxHeight / targetHeight
        );
        targetWidth = Math.round(targetWidth * scale);
        targetHeight = Math.round(targetHeight * scale);
      }

      if (spec.minWidth && targetWidth < spec.minWidth) {
        const scale = spec.minWidth / targetWidth;
        targetWidth = spec.minWidth;
        targetHeight = Math.round(targetHeight * scale);
      }
      if (spec.minHeight && targetHeight < spec.minHeight) {
        const scale = spec.minHeight / targetHeight;
        targetHeight = spec.minHeight;
        targetWidth = Math.round(targetWidth * scale);
      }

      // If exact integer ratio is required, ensure width * hRatio === height * wRatio exactly
      if (spec.exactRatio) {
        const { wRatio, hRatio } = spec.exactRatio;
        targetWidth = Math.round(targetWidth / wRatio) * wRatio;
        targetHeight = Math.round((targetWidth / wRatio) * hRatio);
        if (spec.maxWidth && targetWidth > spec.maxWidth) {
          targetWidth = spec.maxWidth;
          targetHeight = Math.round((targetWidth / wRatio) * hRatio);
        }
        if (spec.minWidth && targetWidth < spec.minWidth) {
          targetWidth = spec.minWidth;
          targetHeight = Math.round((targetWidth / wRatio) * hRatio);
        }
      }

      // Skip processing only if dimensions, format, and ratio are already 100% compliant
      const exactRatioMatches = !spec.exactRatio || (metadata.width * spec.exactRatio.hRatio === metadata.height * spec.exactRatio.wRatio);
      const boundsMatch = (!spec.minWidth || metadata.width >= spec.minWidth) &&
                          (!spec.minHeight || metadata.height >= spec.minHeight) &&
                          (!spec.maxWidth || metadata.width <= spec.maxWidth) &&
                          (!spec.maxHeight || metadata.height <= spec.maxHeight);
      const dimensionsUnchanged = targetWidth === metadata.width && targetHeight === metadata.height;
      const ratioUnchanged =
        (spec.targetRatio === null && spec.minRatio === undefined && spec.maxRatio === undefined) ||
        (exactRatioMatches && boundsMatch && dimensionsUnchanged);

      if (dimensionsUnchanged && ratioUnchanged && metadata.format === spec.format) {
        optimizedMedia.push(media);
        continue;
      }

      // 5. Resize / pad --------------------------------------------------------
      let pipeline = sharp(buffer).resize({
        width: targetWidth,
        height: targetHeight,
        fit: 'contain',
        background: spec.background,
      });

      // 6. Encode in preferred format ------------------------------------------
      let quality = spec.quality;
      let outputBuffer: Buffer;

      // Encode once, then step quality down if the file is too large
      const encode = async (q: number): Promise<Buffer> => {
        const p = sharp(buffer).resize({
          width: targetWidth,
          height: targetHeight,
          fit: 'contain',
          background: spec.background,
        });

        switch (spec.format) {
          case 'png':
            return p.png({ quality: q, compressionLevel: 9 }).toBuffer();
          case 'webp':
            return p.webp({ quality: q }).toBuffer();
          case 'jpeg':
          default:
            return p.jpeg({ quality: q }).toBuffer();
        }
      };

      outputBuffer = await encode(quality);

      // Step quality down in increments of 5 until within the size limit
      const MIN_QUALITY = 40;
      while (
        outputBuffer.length > spec.maxFileSizeBytes &&
        quality > MIN_QUALITY
      ) {
        quality -= 5;
        logger.info('Reducing quality to meet size limit', {
          platform,
          quality,
          currentSizeKB: Math.round(outputBuffer.length / 1024),
          limitKB: Math.round(spec.maxFileSizeBytes / 1024),
        });
        outputBuffer = await encode(quality);
      }

      // 7. Upload to R2 / supabaseAdmin Storage with Data URI fallback ---------------
      const mimeType =
        spec.format === 'png'
          ? 'image/png'
          : spec.format === 'webp'
            ? 'image/webp'
            : 'image/jpeg';
      const ext = spec.format === 'jpeg' ? 'jpg' : spec.format;

      const key = `optimized/${platform}_${crypto.randomUUID()}.${ext}`;
      let publicUrl = '';

      try {
        const { uploadToR2 } = await import('@/lib/storage/r2');
        const res = await uploadToR2({
          bucket: 'post-media',
          key,
          body: outputBuffer,
          contentType: mimeType,
        });
        publicUrl = res.url;
      } catch (r2Err) {
        logger.warn('ImageOptimizer: R2 upload failed, attempting supabaseAdmin fallback', { error: r2Err });
        try {
          const { createClient } = await import('@supabase/supabase-js');
          const { config } = await import('@/lib/config/schema');
          if (config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY && !config.SUPABASE_URL.includes('your-project')) {
            
            const { error: supaErr } = await supabaseAdmin.storage.from('post-media').upload(key, outputBuffer, {
              contentType: mimeType,
              upsert: true,
            });
            if (!supaErr) {
              const { data: pubData } = supabaseAdmin.storage.from('post-media').getPublicUrl(key);
              publicUrl = pubData.publicUrl;
            }
          }
        } catch (supaErr) {
          logger.warn('ImageOptimizer: supabaseAdmin fallback upload failed', { error: supaErr });
        }

        // If remote storage is unconfigured or failed, use self-contained Data URI
        // Node.js fetch() natively supports data: URIs, preserving the optimized image buffer
        if (!publicUrl) {
          publicUrl = `data:${mimeType};base64,${outputBuffer.toString('base64')}`;
        }
      }

      optimizedMedia.push({ ...media, url: publicUrl });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Failed to optimize image, falling back to original', {
        error: err,
        platform,
      });
      // Graceful degradation — use the original rather than blocking publish
      optimizedMedia.push(media);
    }
  }

  return optimizedMedia;
}
