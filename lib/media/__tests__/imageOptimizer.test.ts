import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockLoadSharp, mockUploadToR2, mockValidateUrlForFetch } = vi.hoisted(() => ({
  mockLoadSharp: vi.fn(),
  mockUploadToR2: vi.fn(),
  mockValidateUrlForFetch: vi.fn(),
}));

vi.mock('@/lib/media/sharpLoader', () => ({
  loadSharp: mockLoadSharp,
}));

vi.mock('@/lib/storage/r2', () => ({
  uploadToR2: mockUploadToR2,
}));

vi.mock('@/lib/utils/url-validation', () => ({
  validateUrlForFetch: mockValidateUrlForFetch,
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {},
}));

import {
  computeInstagramTargetDimensions,
  needsInstagramOptimization,
} from '../clientImageOptimizer';
import {
  getImageSpecForPlatform,
  inspectImageBuffer,
  optimizeMediaForPlatform,
  validateInstagramImageBuffer,
} from '../ImageOptimizer';

function makePngBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeGifBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(10);
  buf.write('GIF89a', 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function makeWebpVp8xBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

function makeJpegSof0Buffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(16);
  buf[0] = 0xff;
  buf[1] = 0xd8; // SOI
  buf[2] = 0xff;
  buf[3] = 0xc0; // SOF0
  buf.writeUInt16BE(11, 4); // length
  buf[6] = 8; // precision
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  buf[11] = 3; // components
  return buf;
}

describe('Instagram image optimizer', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockValidateUrlForFetch.mockResolvedValue({ allowed: true });
    mockUploadToR2.mockResolvedValue({ url: 'https://cdn.example.com/optimized/ig.jpg' });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('computeInstagramTargetDimensions', () => {
    it('pads tall 9:16 images horizontally to 4:5 (max 1080x1350)', () => {
      const dims = computeInstagramTargetDimensions(1080, 1920);
      expect(dims.needsPad).toBe(true);
      expect(dims.targetWidth / dims.targetHeight).toBeGreaterThanOrEqual(0.8);
      expect(dims.targetWidth / dims.targetHeight).toBeLessThanOrEqual(1.91);
      expect(dims.targetWidth).toBe(1080);
      expect(dims.targetHeight).toBe(1350);
    });

    it('pads ultra-wide 21:9 images vertically safely inside 1.91:1', () => {
      const dims = computeInstagramTargetDimensions(2520, 1080);
      expect(dims.needsPad).toBe(true);
      expect(dims.targetWidth / dims.targetHeight).toBeGreaterThanOrEqual(0.8);
      expect(dims.targetWidth / dims.targetHeight).toBeLessThanOrEqual(1.91);
      expect(dims.targetWidth).toBe(1080);
    });

    it('preserves native 1:1 and 16:9 aspect ratios without letterboxing', () => {
      const square = computeInstagramTargetDimensions(1080, 1080);
      expect(square.needsPad).toBe(false);
      expect(square.targetWidth).toBe(1080);
      expect(square.targetHeight).toBe(1080);

      const landscape = computeInstagramTargetDimensions(1280, 720);
      expect(landscape.needsPad).toBe(false);
      expect(landscape.targetWidth).toBe(1280);
      expect(landscape.targetHeight).toBe(720);
    });

    it('upscales images narrower than 320px minimum', () => {
      const tiny = computeInstagramTargetDimensions(200, 200);
      expect(tiny.targetWidth).toBe(320);
      expect(tiny.targetHeight).toBe(320);
    });
  });

  describe('needsInstagramOptimization', () => {
    it('flags non-JPEG formats, out-of-range ratios, and tiny widths', () => {
      expect(
        needsInstagramOptimization({ width: 1080, height: 1080, mimeType: 'image/jpeg' })
      ).toBe(false);
      expect(
        needsInstagramOptimization({ width: 1280, height: 720, url: 'https://cdn.example.com/a.jpg' })
      ).toBe(false);
      expect(
        needsInstagramOptimization({ width: 1080, height: 1080, mimeType: 'image/webp' })
      ).toBe(true);
      expect(
        needsInstagramOptimization({ width: 1080, height: 1920, mimeType: 'image/jpeg' })
      ).toBe(true);
      expect(
        needsInstagramOptimization({ width: 200, height: 200, mimeType: 'image/jpeg' })
      ).toBe(true);
    });
  });

  describe('inspectImageBuffer & validateInstagramImageBuffer', () => {
    it('parses PNG, GIF, WebP (VP8X), and JPEG (SOF0) headers', () => {
      expect(inspectImageBuffer(makePngBuffer(1200, 630))).toEqual({
        width: 1200,
        height: 630,
        format: 'png',
      });
      expect(inspectImageBuffer(makeGifBuffer(400, 300))).toEqual({
        width: 400,
        height: 300,
        format: 'gif',
      });
      expect(inspectImageBuffer(makeWebpVp8xBuffer(1080, 1350))).toEqual({
        width: 1080,
        height: 1350,
        format: 'webp',
      });
      expect(inspectImageBuffer(makeJpegSof0Buffer(1080, 1080))).toEqual({
        width: 1080,
        height: 1080,
        format: 'jpeg',
      });
    });

    it('validates Instagram compliance accurately', () => {
      expect(validateInstagramImageBuffer(makeJpegSof0Buffer(1080, 1080)).valid).toBe(true);
      expect(validateInstagramImageBuffer(makePngBuffer(1080, 1080)).valid).toBe(false);
      expect(validateInstagramImageBuffer(makeJpegSof0Buffer(1080, 1920)).valid).toBe(false);
      expect(validateInstagramImageBuffer(makeJpegSof0Buffer(200, 200)).valid).toBe(false);
    });
  });

  describe('optimizeMediaForPlatform on Cloudflare Workers (sharp === null)', () => {
    it('passes through an already-compliant JPEG without calling cf.image', async () => {
      mockLoadSharp.mockResolvedValue(null);
      const jpeg = makeJpegSof0Buffer(1080, 1080);
      const fetchSpy = vi.fn().mockResolvedValue(new Response(new Uint8Array(jpeg), { status: 200 }));
      globalThis.fetch = fetchSpy as any;

      const out = await optimizeMediaForPlatform(
        [{ url: 'https://cdn.example.com/ok.jpg', type: 'image' }],
        'instagram'
      );

      expect(out[0].url).toBe('https://cdn.example.com/ok.jpg');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(mockUploadToR2).not.toHaveBeenCalled();
    });

    it('uses cf.image fallback and uploads to R2 when transforming a non-compliant image', async () => {
      mockLoadSharp.mockResolvedValue(null);
      const tallPng = makePngBuffer(1080, 1920);
      const transformedJpeg = makeJpegSof0Buffer(1080, 1350);

      const fetchSpy = vi.fn().mockImplementation(async (_url: RequestInfo | URL, init?: any) => {
        if (init?.cf?.image) {
          return new Response(new Uint8Array(transformedJpeg), { status: 200 });
        }
        return new Response(new Uint8Array(tallPng), { status: 200 });
      });
      globalThis.fetch = fetchSpy as any;

      const out = await optimizeMediaForPlatform(
        [{ url: 'https://cdn.example.com/tall.png', type: 'image' }],
        'instagram'
      );

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(mockUploadToR2).toHaveBeenCalledTimes(1);
      expect(out[0].url).toBe('https://cdn.example.com/optimized/ig.jpg');
    });

    it('falls back gracefully when cf.image returns unchanged non-compliant bytes', async () => {
      mockLoadSharp.mockResolvedValue(null);
      const tallPng = makePngBuffer(1080, 1920);

      globalThis.fetch = vi.fn().mockImplementation(async () => {
        return new Response(new Uint8Array(tallPng), { status: 200 });
      }) as any;

      const out = await optimizeMediaForPlatform(
        [{ url: 'https://cdn.example.com/tall.png', type: 'image' }],
        'instagram'
      );

      expect(mockUploadToR2).not.toHaveBeenCalled();
      expect(out[0].url).toBe('https://cdn.example.com/tall.png');
    });

    it('returns explicit Mastodon image spec (10 MB, 4096x4096, ratio 0.4..2.5)', () => {
      const spec = getImageSpecForPlatform('mastodon');
      expect(spec.maxFileSizeBytes).toBe(10 * 1024 * 1024);
      expect(spec.maxWidth).toBe(4096);
      expect(spec.maxHeight).toBe(4096);
      expect(spec.minRatio).toBe(0.4);
      expect(spec.maxRatio).toBe(2.5);
      expect(spec.format).toBe('jpeg');
    });

    it('enforces maxHeight and retries cf.image at lower quality when output exceeds maxFileSizeBytes', async () => {
      mockLoadSharp.mockResolvedValue(null);
      // 1000x5000 JPEG passes maxWidth (4096) but exceeds maxHeight (4096) & minRatio (0.4)
      const tallJpeg = makeJpegSof0Buffer(1000, 5000);
      const qualitiesAttempted: number[] = [];

      const fetchSpy = vi.fn().mockImplementation(async (_url: RequestInfo | URL, init?: any) => {
        if (init?.cf?.image) {
          const q = init.cf.image.quality as number;
          qualitiesAttempted.push(q);
          if (qualitiesAttempted.length === 1) {
            // Oversized first pass (> 10 MB)
            const tooBig = Buffer.alloc(10 * 1024 * 1024 + 100);
            makeJpegSof0Buffer(1600, 4000).copy(tooBig, 0);
            return new Response(new Uint8Array(tooBig), { status: 200 });
          }
          // Compact retry pass (< 10 MB)
          return new Response(new Uint8Array(makeJpegSof0Buffer(1600, 4000)), { status: 200 });
        }
        return new Response(new Uint8Array(tallJpeg), { status: 200 });
      });
      globalThis.fetch = fetchSpy as any;
      mockUploadToR2.mockResolvedValue({ url: 'https://cdn.example.com/optimized/mastodon.jpg' });

      const out = await optimizeMediaForPlatform(
        [{ url: 'https://cdn.example.com/tall-mastodon.jpg', type: 'image' }],
        'mastodon'
      );

      expect(qualitiesAttempted).toEqual([88, 63]);
      expect(mockUploadToR2).toHaveBeenCalledTimes(1);
      expect(out[0].url).toBe('https://cdn.example.com/optimized/mastodon.jpg');
    });
  });
});
