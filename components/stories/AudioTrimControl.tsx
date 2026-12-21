'use client';

import React, { useEffect, useState } from 'react';
import { Scissors } from 'lucide-react';

export function formatAudioTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  const secStr = secs.toString().padStart(2, '0');
  return tenths > 0 ? `${mins}:${secStr}.${tenths}` : `${mins}:${secStr}`;
}

export function detectAudioFileDuration(file: File): Promise<number | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const audio = document.createElement('audio');
    audio.preload = 'metadata';

    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      URL.revokeObjectURL(objectUrl);
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), 4000);
    audio.onloadedmetadata = () => {
      const dur = audio.duration;
      finish(Number.isFinite(dur) && dur > 0 ? Math.round(dur * 10) / 10 : null);
    };
    audio.onerror = () => finish(null);
    audio.src = objectUrl;
  });
}

export function detectAudioUrlDuration(url: string): Promise<number | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !url) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    audio.crossOrigin = 'anonymous';

    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), 4000);
    audio.onloadedmetadata = () => {
      const dur = audio.duration;
      finish(Number.isFinite(dur) && dur > 0 ? Math.round(dur * 10) / 10 : null);
    };
    audio.onerror = () => finish(null);
    audio.src = url;
  });
}

export interface AudioTrimControlProps {
  audioUrl?: string;
  durationSec?: number | null;
  trimStartSec: number;
  trimEndSec?: number | null;
  startOffsetSec: number;
  onChange: (next: {
    durationSec?: number;
    trimStartSec: number;
    trimEndSec: number;
    startOffsetSec: number;
  }) => void;
}

const MIN_CLIP_SECONDS = 0.5;

export function AudioTrimControl({
  audioUrl,
  durationSec,
  trimStartSec,
  trimEndSec,
  startOffsetSec,
  onChange,
}: AudioTrimControlProps) {
  const [detectedDuration, setDetectedDuration] = useState<number | null>(
    typeof durationSec === 'number' && durationSec > 0 ? durationSec : null
  );

  useEffect(() => {
    if (typeof durationSec === 'number' && durationSec > 0) {
      setDetectedDuration(durationSec);
      return;
    }
    if (!audioUrl) return;
    let cancelled = false;
    detectAudioUrlDuration(audioUrl).then((dur) => {
      if (!cancelled && dur && dur > 0) {
        setDetectedDuration(dur);
        const safeEnd = trimEndSec && trimEndSec > trimStartSec ? Math.min(dur, trimEndSec) : dur;
        onChange({
          durationSec: dur,
          trimStartSec: Math.min(trimStartSec, Math.max(0, safeEnd - MIN_CLIP_SECONDS)),
          trimEndSec: safeEnd,
          startOffsetSec,
        });
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioUrl, durationSec]);

  const effectiveTotal = Math.max(
    MIN_CLIP_SECONDS,
    detectedDuration ?? (trimEndSec && trimEndSec > 0 ? trimEndSec : Math.max(trimStartSec + 15, 30))
  );
  const clampedStart = Math.max(0, Math.min(trimStartSec || 0, effectiveTotal - MIN_CLIP_SECONDS));
  const rawEnd = typeof trimEndSec === 'number' && trimEndSec > 0 ? trimEndSec : effectiveTotal;
  const clampedEnd = Math.max(clampedStart + MIN_CLIP_SECONDS, Math.min(rawEnd, effectiveTotal));
  const clipLength = Math.max(MIN_CLIP_SECONDS, Math.round((clampedEnd - clampedStart) * 10) / 10);

  const startPct = (clampedStart / effectiveTotal) * 100;
  const widthPct = Math.max(2, ((clampedEnd - clampedStart) / effectiveTotal) * 100);

  const emit = (nextStart: number, nextEnd: number, nextOffset = startOffsetSec) => {
    const s = Math.max(0, Math.min(Math.round(nextStart * 10) / 10, effectiveTotal - MIN_CLIP_SECONDS));
    const e = Math.max(s + MIN_CLIP_SECONDS, Math.min(Math.round(nextEnd * 10) / 10, effectiveTotal));
    onChange({
      ...(detectedDuration ? { durationSec: detectedDuration } : {}),
      trimStartSec: s,
      trimEndSec: e,
      startOffsetSec: Math.max(0, Math.min(60, Math.round(nextOffset * 10) / 10)),
    });
  };

  return (
    <div className="rounded-lg border border-[#E8E0D4] bg-[#FAF7F2]/70 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#3D2B1F]">
          <Scissors className="w-3 h-3 text-[#C8613D]" />
          <span>Trim Audio</span>
        </span>
        <span
          data-testid="audio-trim-summary"
          className="text-[10px] font-semibold text-[#6E5A48] tabular-nums"
        >
          {formatAudioTime(clampedStart)} – {formatAudioTime(clampedEnd)} ({clipLength.toFixed(1)}s)
        </span>
      </div>

      {/* Visual trim range bar */}
      <div className="relative h-5 rounded-md bg-[#E8E0D4] overflow-hidden">
        <div
          className="absolute top-0 bottom-0 bg-[#C8613D]/85 border-x-2 border-[#231C16] rounded-sm transition-all"
          style={{
            left: `${startPct}%`,
            width: `${Math.min(100 - startPct, widthPct)}%`,
          }}
        />
        <div className="absolute inset-0 flex items-center justify-between px-1.5 text-[8.5px] font-bold text-[#231C16]/70 pointer-events-none">
          <span>0:00</span>
          <span>{formatAudioTime(effectiveTotal)}</span>
        </div>
      </div>

      {/* Synchronized Trim Start & Trim End sliders */}
      <div className="grid grid-cols-2 gap-2">
        <label className="text-[10px] font-semibold text-[#6E5A48]">
          <span className="flex items-center justify-between mb-0.5">
            <span>Trim Start (s)</span>
            <span className="tabular-nums text-[#231C16]">{clampedStart.toFixed(1)}s</span>
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(0, effectiveTotal - MIN_CLIP_SECONDS)}
            step={0.1}
            data-testid="audio-trim-start-slider"
            value={clampedStart}
            onChange={(e) => emit(Number(e.target.value), clampedEnd)}
            className="w-full accent-[#C8613D]"
          />
          <input
            type="number"
            min={0}
            max={Math.max(0, effectiveTotal - MIN_CLIP_SECONDS)}
            step={0.1}
            aria-label="Trim Start seconds"
            data-testid="audio-trim-start-input"
            value={clampedStart}
            onChange={(e) => emit(Number(e.target.value) || 0, clampedEnd)}
            className="mt-1 w-full rounded-lg border border-[#DDD2C0] bg-white px-2 py-1 text-xs text-[#231C16]"
          />
        </label>

        <label className="text-[10px] font-semibold text-[#6E5A48]">
          <span className="flex items-center justify-between mb-0.5">
            <span>Trim End (s)</span>
            <span className="tabular-nums text-[#231C16]">{clampedEnd.toFixed(1)}s</span>
          </span>
          <input
            type="range"
            min={MIN_CLIP_SECONDS}
            max={effectiveTotal}
            step={0.1}
            data-testid="audio-trim-end-slider"
            value={clampedEnd}
            onChange={(e) => emit(clampedStart, Number(e.target.value))}
            className="w-full accent-[#C8613D]"
          />
          <input
            type="number"
            min={MIN_CLIP_SECONDS}
            max={effectiveTotal}
            step={0.1}
            aria-label="Trim End seconds"
            data-testid="audio-trim-end-input"
            value={clampedEnd}
            onChange={(e) => emit(clampedStart, Number(e.target.value) || effectiveTotal)}
            className="mt-1 w-full rounded-lg border border-[#DDD2C0] bg-white px-2 py-1 text-xs text-[#231C16]"
          />
        </label>
      </div>

      {/* Start Offset on video/slide timeline */}
      <label className="block text-[10px] font-semibold text-[#6E5A48]">
        Start Offset on slide/video (s)
        <input
          type="number"
          min={0}
          max={60}
          step={0.5}
          aria-label="Start Offset seconds"
          data-testid="audio-start-offset-input"
          value={startOffsetSec}
          onChange={(e) => emit(clampedStart, clampedEnd, Number(e.target.value) || 0)}
          className="mt-0.5 w-full rounded-lg border border-[#DDD2C0] bg-white px-2 py-1 text-xs text-[#231C16]"
        />
      </label>
    </div>
  );
}
