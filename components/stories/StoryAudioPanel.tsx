'use client';

import React, { useRef, useState } from 'react';
import { Info, Loader2, Music, Pause, Play, Trash2, Upload, Volume2 } from 'lucide-react';
import { toast } from 'sonner';
import type { StoryAudioConfig, StorySlide } from '@/lib/stories/schemas';
import { StoryAudioPreviewPlayer } from '@/lib/stories/clientRenderer';
import { AudioTrimControl, detectAudioFileDuration } from './AudioTrimControl';

interface StoryAudioPanelProps {
  slide: StorySlide;
  onUpdateAudio: (next: StoryAudioConfig | null) => void;
  onUploadFile: (file: File, kind: 'audio') => Promise<{ id: string; url: string; filename: string; mimeType: string; durationSeconds?: number | null }>;
}

export function StoryAudioPanel({ slide, onUpdateAudio, onUploadFile }: StoryAudioPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const voiceRef = useRef<HTMLInputElement | null>(null);
  const playerRef = useRef<StoryAudioPreviewPlayer | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  const audio = slide.audioConfig;

  const handleUploadAudio = async (file: File, isVoiceover = false) => {
    try {
      if (isVoiceover) setUploadingVoice(true);
      else setUploading(true);

      const [uploaded, detectedDur] = await Promise.all([
        onUploadFile(file, 'audio'),
        isVoiceover ? Promise.resolve(null) : detectAudioFileDuration(file),
      ]);
      if (isVoiceover && audio) {
        onUpdateAudio({
          ...audio,
          voiceover: {
            assetId: uploaded.id,
            url: uploaded.url,
            filename: uploaded.filename,
            durationSec: uploaded.durationSeconds ?? undefined,
            startOffsetSec: 0,
            volume: 1,
          },
        });
        toast.success('Voiceover track added!');
      } else {
        const finalDuration = detectedDur ?? uploaded.durationSeconds ?? undefined;
        const defaultEnd = finalDuration
          ? Math.min(finalDuration, Math.max(slide.durationSeconds || 5, 5))
          : slide.durationSeconds || 5;
        onUpdateAudio({
          sourceType: 'user_upload',
          assetId: uploaded.id,
          url: uploaded.url,
          filename: uploaded.filename,
          mimeType: uploaded.mimeType,
          durationSec: finalDuration,
          trimStartSec: 0,
          trimEndSec: defaultEnd,
          startOffsetSec: 0,
          musicVolume: 0.8,
          originalVideoVolume: 1,
          fadeInSec: 0.5,
          fadeOutSec: 0.8,
          rightsConfirmed: false,
        });
        toast.success('Audio uploaded! Trim it, confirm rights, and publish.');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Audio upload failed');
    } finally {
      setUploading(false);
      setUploadingVoice(false);
    }
  };

  const togglePreview = async () => {
    if (!audio) return;
    if (previewing) {
      playerRef.current?.stop();
      setPreviewing(false);
      return;
    }
    try {
      if (!playerRef.current) playerRef.current = new StoryAudioPreviewPlayer();
      setPreviewing(true);
      const trimmedLen = Math.max(
        0.5,
        (audio.trimEndSec ?? audio.durationSec ?? slide.durationSeconds ?? 5) - (audio.trimStartSec || 0)
      );
      await playerRef.current.play(audio, trimmedLen + (audio.startOffsetSec || 0), () => setPreviewing(false));
    } catch (err) {
      setPreviewing(false);
      toast.error(err instanceof Error ? err.message : 'Could not preview audio');
    }
  };

  return (
    <div className="space-y-3">
      {/* Option A info banner */}
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900 flex items-start gap-2">
        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <div>
          <span className="font-bold">Upload Audio</span> mixes your own track directly into the rendered video Story before publishing — works with Instagram-only and Facebook-only accounts with no extra login changes.
        </div>
      </div>

      {!audio ? (
        <div className="rounded-xl border-2 border-dashed border-[#D6C7B4] bg-[#FAF7F2] p-4 text-center space-y-2">
          <Music className="w-6 h-6 text-[#C8613D] mx-auto" />
          <p className="text-xs font-bold text-[#231C16]">Add your own audio</p>
          <p className="text-[11px] text-[#7A6B60]">
            MP3, M4A, AAC, WAV, or OGG (max 25 MB).
            {slide.sourceMediaType !== 'video' &&
              ' Static image slides will be rendered as video with audio embedded.'}
          </p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#C8613D] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#B25332] disabled:opacity-60 cursor-pointer"
          >
            {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            <span>Upload Audio File</span>
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-[#E5DFD5] bg-white p-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[#F5EFE2] flex items-center justify-center shrink-0">
                <Music className="w-4 h-4 text-[#C8613D]" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#231C16] truncate">{audio.filename}</p>
                <p className="text-[10px] text-[#7A6B60]">{audio.mimeType}</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={togglePreview}
                className="p-1.5 rounded-lg bg-[#F5EFE2] text-[#3D2B1F] hover:bg-[#EDE3D2] cursor-pointer"
                title={previewing ? 'Stop preview' : 'Preview audio mix'}
              >
                {previewing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  playerRef.current?.stop();
                  setPreviewing(false);
                  onUpdateAudio(null);
                }}
                className="p-1.5 rounded-lg text-[#7A6B60] hover:text-red-600 hover:bg-red-50 cursor-pointer"
                title="Remove audio"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Trim & Timing */}
          <AudioTrimControl
            audioUrl={audio.url}
            durationSec={audio.durationSec}
            trimStartSec={audio.trimStartSec}
            trimEndSec={audio.trimEndSec}
            startOffsetSec={audio.startOffsetSec}
            onChange={(next) =>
              onUpdateAudio({
                ...audio,
                ...(next.durationSec ? { durationSec: next.durationSec } : {}),
                trimStartSec: next.trimStartSec,
                trimEndSec: next.trimEndSec,
                startOffsetSec: next.startOffsetSec,
              })
            }
          />

          {/* Volume Mix */}
          <div className="space-y-2">
            <label className="block text-[10px] font-semibold text-[#6E5A48]">
              <span className="flex items-center justify-between mb-0.5">
                <span className="inline-flex items-center gap-1"><Volume2 className="w-3 h-3" /> Music Volume</span>
                <span>{Math.round(audio.musicVolume * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={audio.musicVolume}
                onChange={(e) => onUpdateAudio({ ...audio, musicVolume: Number(e.target.value) })}
                className="w-full accent-[#C8613D]"
              />
            </label>

            {slide.sourceMediaType === 'video' && (
              <label className="block text-[10px] font-semibold text-[#6E5A48]">
                <span className="flex items-center justify-between mb-0.5">
                  <span>Original Video Volume</span>
                  <span>{Math.round(audio.originalVideoVolume * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={audio.originalVideoVolume}
                  onChange={(e) => onUpdateAudio({ ...audio, originalVideoVolume: Number(e.target.value) })}
                  className="w-full accent-[#C8613D]"
                />
              </label>
            )}
          </div>

          {/* Fade In / Out */}
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[10px] font-semibold text-[#6E5A48]">
              Fade In (s)
              <input
                type="number"
                min={0}
                max={10}
                step={0.2}
                value={audio.fadeInSec}
                onChange={(e) => onUpdateAudio({ ...audio, fadeInSec: Math.max(0, Number(e.target.value)) })}
                className="mt-1 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
              />
            </label>
            <label className="text-[10px] font-semibold text-[#6E5A48]">
              Fade Out (s)
              <input
                type="number"
                min={0}
                max={10}
                step={0.2}
                value={audio.fadeOutSec}
                onChange={(e) => onUpdateAudio({ ...audio, fadeOutSec: Math.max(0, Number(e.target.value)) })}
                className="mt-1 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
              />
            </label>
          </div>

          {/* Optional Voiceover track */}
          <div className="pt-2 border-t border-[#E8E0D4] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-[#3D2B1F]">Voiceover Track (optional)</span>
              <button
                type="button"
                onClick={() => voiceRef.current?.click()}
                disabled={uploadingVoice}
                className="text-[10px] font-semibold text-[#C8613D] hover:underline cursor-pointer"
              >
                {uploadingVoice ? 'Uploading…' : audio.voiceover ? 'Replace' : '+ Add voiceover'}
              </button>
            </div>
            {audio.voiceover && (
              <div className="flex items-center justify-between rounded-lg bg-[#FAF7F2] px-2 py-1 text-[10px]">
                <span className="truncate">{audio.voiceover.filename || 'Voiceover'}</span>
                <button
                  type="button"
                  onClick={() => onUpdateAudio({ ...audio, voiceover: undefined })}
                  className="text-red-600 font-semibold ml-2 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            )}
          </div>

          {/* Mandatory Copyright / License Rights Confirmation */}
          <label className="flex items-start gap-2 rounded-lg bg-[#FAF7F2] border border-[#E5DFD5] p-2 cursor-pointer">
            <input
              type="checkbox"
              checked={audio.rightsConfirmed}
              onChange={(e) =>
                onUpdateAudio({
                  ...audio,
                  rightsConfirmed: e.target.checked,
                  rightsConfirmedAt: e.target.checked ? new Date().toISOString() : undefined,
                })
              }
              className="mt-0.5 accent-[#C8613D]"
            />
            <span className="text-[10px] text-[#3D2B1F] leading-snug">
              I confirm I own the rights or have an appropriate license to use this audio. Uploaded audio is not automatically copyright-cleared.
            </span>
          </label>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/ogg"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleUploadAudio(f, false);
          e.target.value = '';
        }}
      />
      <input
        ref={voiceRef}
        type="file"
        accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/ogg"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleUploadAudio(f, true);
          e.target.value = '';
        }}
      />
    </div>
  );
}
