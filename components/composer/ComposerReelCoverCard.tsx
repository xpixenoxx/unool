'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Film,
  ImagePlus,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import type { VideoCoverOptions } from '@/lib/platforms/adapter';

export interface ComposerReelCoverCardProps {
  videoUrl: string;
  value?: VideoCoverOptions;
  onChange: (next: VideoCoverOptions | undefined) => void;
  targetPlatforms: Array<'instagram' | 'facebook'>;
}

const MAX_COVER_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB Meta limit

function formatTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toFixed(1).padStart(4, '0')}`;
}

async function convertImageToJpeg(file: File): Promise<File> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 1080;
        canvas.height = img.naturalHeight || 1920;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas not supported');
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob) {
              reject(new Error('Could not convert cover image to JPEG'));
              return;
            }
            const baseName = file.name.replace(/\.[^.]+$/, '') || 'reel-cover';
            resolve(new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' }));
          },
          'image/jpeg',
          0.92
        );
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load selected image'));
    };
    img.src = objectUrl;
  });
}

export function ComposerReelCoverCard({
  videoUrl,
  value,
  onChange,
  targetPlatforms,
}: ComposerReelCoverCardProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [tab, setTab] = useState<'custom' | 'frame'>(value?.mode === 'frame' ? 'frame' : 'custom');
  const [uploading, setUploading] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [duration, setDuration] = useState(0);
  const [frameTime, setFrameTime] = useState(
    typeof value?.thumbOffsetMs === 'number' ? value.thumbOffsetMs / 1000 : 0
  );
  const [corsBlockedNote, setCorsBlockedNote] = useState(false);

  useEffect(() => {
    setCorsBlockedNote(false);
  }, [videoUrl]);

  const hasInstagram = targetPlatforms.includes('instagram');
  const hasFacebook = targetPlatforms.includes('facebook');

  const uploadCoverFile = async (file: File): Promise<string> => {
    const res = await fetch('/api/composer/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        filename: file.name,
        contentType: file.type || 'image/jpeg',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.signedUrl || !data.url) {
      throw new Error(data?.error || 'Failed to prepare cover upload');
    }

    const putRes = await fetch(data.signedUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'image/jpeg' },
      body: file,
    });
    if (!putRes.ok) {
      throw new Error('Failed to upload cover image to storage');
    }

    return String(data.url);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowed.includes(file.type.toLowerCase())) {
      toast.error('Please upload a JPEG, PNG, or WebP cover image.');
      return;
    }
    if (file.size > MAX_COVER_SIZE_BYTES) {
      toast.error('Cover image must be 8 MB or smaller.');
      return;
    }

    setUploading(true);
    try {
      // Meta Instagram Reels `cover_url` expects JPEG — convert WebP transparently.
      const readyFile = file.type.toLowerCase() === 'image/webp'
        ? await convertImageToJpeg(file)
        : file;
      const publicUrl = await uploadCoverFile(readyFile);
      setCorsBlockedNote(false);
      onChange({
        mode: 'custom',
        coverImageUrl: publicUrl,
      });
      toast.success('Cover page uploaded!');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cover upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleUseFrame = async () => {
    const offsetMs = Math.max(0, Math.round(frameTime * 1000));
    setCapturing(true);
    setCorsBlockedNote(false);

    let uploadedFrameUrl: string | undefined;
    try {
      const video = videoRef.current;
      if (video && video.videoWidth > 0 && video.videoHeight > 0) {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9)
          );
          if (blob) {
            const frameFile = new File([blob], `reel-frame-${offsetMs}.jpg`, {
              type: 'image/jpeg',
            });
            uploadedFrameUrl = await uploadCoverFile(frameFile);
          }
        }
      }
    } catch {
      // Canvas capture may fail if remote storage lacks CORS headers — still keep thumbOffsetMs for IG.
      setCorsBlockedNote(true);
    }

    onChange({
      mode: 'frame',
      thumbOffsetMs: offsetMs,
      ...(uploadedFrameUrl ? { coverImageUrl: uploadedFrameUrl } : {}),
    });

    toast.success(
      uploadedFrameUrl
        ? `Using video frame at ${formatTimestamp(frameTime)} as cover`
        : `Saved frame offset ${formatTimestamp(frameTime)} for Instagram Reel`
    );
    setCapturing(false);
  };

  return (
    <div className="rounded-2xl border border-[#EADBBD] bg-[#FFFDF9] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <ImagePlus className="w-4 h-4 text-[#C8613D]" />
            <h4 className="text-xs font-bold text-[#231C16]">
              Reel / Video Cover Page
            </h4>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {hasInstagram && (
              <span className="inline-flex items-center rounded-full bg-pink-50 border border-pink-200 px-2 py-0.5 text-[10px] font-semibold text-pink-800">
                Instagram Reel
              </span>
            )}
            {hasFacebook && (
              <span className="inline-flex items-center rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 text-[10px] font-semibold text-blue-800">
                Facebook Video
              </span>
            )}
          </div>
        </div>

        {value && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            Remove Cover
          </button>
        )}
      </div>

      {/* Mode Tabs */}
      <div className="inline-flex rounded-xl border border-[#E5DFD5] bg-[#FAF6F0] p-0.5">
        <button
          type="button"
          onClick={() => setTab('custom')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
            tab === 'custom'
              ? 'bg-white text-[#231C16] shadow-2xs'
              : 'text-[#6E5A48] hover:text-[#231C16]'
          }`}
        >
          <Upload className="w-3.5 h-3.5" />
          Upload Image
        </button>
        <button
          type="button"
          onClick={() => setTab('frame')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
            tab === 'frame'
              ? 'bg-white text-[#231C16] shadow-2xs'
              : 'text-[#6E5A48] hover:text-[#231C16]'
          }`}
        >
          <Film className="w-3.5 h-3.5" />
          Pick Frame from Video
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-4 items-start">
        <div className="flex-1 min-w-0 w-full space-y-2.5">
          {tab === 'custom' ? (
            <div className="space-y-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileChange}
                className="hidden"
                aria-label="Upload Reel cover image"
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#D3C3AA] bg-white px-4 py-5 text-xs text-[#5C4B3E] hover:border-[#C8613D] hover:bg-[#FCF8F3] transition cursor-pointer disabled:opacity-60"
              >
                {uploading ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin text-[#C8613D]" />
                    <span className="font-semibold">Uploading cover image…</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-5 h-5 text-[#C8613D]" />
                    <span className="font-semibold text-[#231C16]">
                      Click to upload custom cover image
                    </span>
                    <span className="text-[10px] text-[#7A6B60]">
                      9:16 vertical JPEG, PNG, or WebP (max 8 MB). WebP converts to JPEG automatically.
                    </span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <video
                ref={videoRef}
                src={videoUrl}
                crossOrigin="anonymous"
                muted
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const vid = e.currentTarget;
                  if (Number.isFinite(vid.duration) && vid.duration > 0) {
                    setDuration(vid.duration);
                    if (frameTime > vid.duration) setFrameTime(0);
                  }
                }}
                onSeeked={(e) => {
                  setFrameTime(e.currentTarget.currentTime);
                }}
                className="w-full max-h-44 rounded-xl bg-black object-contain"
              />
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={0}
                  max={duration > 0 ? duration : 10}
                  step={0.1}
                  value={frameTime}
                  aria-label="Select video cover frame timestamp"
                  onChange={(e) => {
                    const nextTime = Number(e.target.value);
                    setFrameTime(nextTime);
                    if (videoRef.current) {
                      videoRef.current.currentTime = nextTime;
                    }
                  }}
                  className="flex-1 accent-[#C8613D] cursor-pointer"
                />
                <span className="text-[11px] font-mono font-semibold text-[#3D2B1F] w-12 text-right">
                  {formatTimestamp(frameTime)}
                </span>
              </div>
              <button
                type="button"
                disabled={capturing}
                onClick={handleUseFrame}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#231C16] text-white px-3.5 py-2 text-xs font-semibold hover:bg-black transition cursor-pointer disabled:opacity-60"
              >
                {capturing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Film className="w-3.5 h-3.5" />
                )}
                Use This Frame
              </button>
              {corsBlockedNote && hasFacebook && (
                <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                  Frame timestamp saved for Instagram Reels. Browser CORS blocked frame capture, so upload a custom image above if you also want a custom Facebook cover thumbnail.
                </p>
              )}
            </div>
          )}

          <p className="text-[10px] text-[#7A6B60] leading-snug">
            Shown on your Instagram profile grid, Reels tab, and Facebook feed before the video plays. Instagram uses <code className="text-[10px]">cover_url</code> or <code className="text-[10px]">thumb_offset</code>; Facebook applies your cover via the Video Thumbnails API after processing.
          </p>
        </div>

        {/* Active Cover Preview */}
        {value && (
          <div className="shrink-0 w-24 space-y-1">
            <div className="relative aspect-[9/16] w-24 rounded-xl overflow-hidden border border-[#C8613D]/50 bg-[#14110F] flex items-center justify-center">
              {value.coverImageUrl ? (
                <>
                  <img
                    src={value.coverImageUrl}
                    alt="Selected Reel cover preview"
                    className="w-full h-full object-cover"
                  />
                  {/* Subtle center 1:1 grid safe-area indicator */}
                  <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 aspect-square border border-dashed border-white/75" />
                </>
              ) : (
                <div className="p-2 text-center text-[10px] text-white/90">
                  Frame at {formatTimestamp((value.thumbOffsetMs ?? 0) / 1000)}
                </div>
              )}
              <span className="absolute bottom-1 left-1 right-1 rounded bg-black/65 px-1 py-0.5 text-center text-[8px] font-semibold text-white">
                {value.coverImageUrl ? '1:1 grid safe' : 'IG offset'}
              </span>
            </div>
            <p className="text-[10px] text-emerald-700 font-semibold flex items-center justify-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              {value.mode === 'frame' ? 'Frame set' : 'Cover set'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
