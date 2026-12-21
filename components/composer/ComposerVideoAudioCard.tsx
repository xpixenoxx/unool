'use client';

import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Music,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import { toast } from 'sonner';
import type { StoryAudioConfig } from '@/lib/stories/schemas';
import { StoryAudioPreviewPlayer, mixAudioIntoVideo } from '@/lib/stories/clientRenderer';

interface ComposerVideoAudioCardProps {
  videoUrl: string;
  onMixedVideoReady: (mixedUrl: string, mimeType: string) => void;
  onRevertVideo?: (originalUrl: string) => void;
}

/**
 * Option A — Upload your own audio and mix it directly into the composer video (Reels,
 * Facebook videos, etc.) before publishing. Works with Instagram-only and Facebook-only
 * accounts with zero OAuth changes.
 */
export function ComposerVideoAudioCard({
  videoUrl,
  onMixedVideoReady,
  onRevertVideo,
}: ComposerVideoAudioCardProps) {
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const voiceInputRef = useRef<HTMLInputElement | null>(null);
  const playerRef = useRef<StoryAudioPreviewPlayer | null>(null);

  const [audio, setAudio] = useState<StoryAudioConfig | null>(null);
  const [originalVideoUrl, setOriginalVideoUrl] = useState<string | null>(null);
  const [mixedWarning, setMixedWarning] = useState<string | null>(null);
  const [isMixed, setIsMixed] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [mixing, setMixing] = useState(false);
  const [progress, setProgress] = useState<{ pct: number; stage: string } | null>(null);

  const uploadToR2 = async (file: File, kind: 'audio' | 'rendered') => {
    const res = await fetch('/api/stories/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        kind,
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        fileSizeBytes: file.size,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.signedUrl || !data.asset) {
      throw new Error(data?.error || `Failed to prepare ${kind} upload`);
    }
    const putRes = await fetch(data.signedUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
    if (!putRes.ok) {
      throw new Error(`Failed to upload ${kind} file to storage.`);
    }
    return data.asset as {
      id: string;
      url: string;
      filename: string;
      mimeType: string;
      durationSeconds?: number | null;
    };
  };

  const handleUploadAudio = async (file: File, isVoiceover = false) => {
    try {
      if (isVoiceover) setUploadingVoice(true);
      else setUploading(true);
      const uploaded = await uploadToR2(file, 'audio');
      if (isVoiceover && audio) {
        setAudio({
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
        setIsMixed(false);
        toast.success('Voiceover track added!');
      } else {
        setAudio({
          sourceType: 'user_upload',
          assetId: uploaded.id,
          url: uploaded.url,
          filename: uploaded.filename,
          mimeType: uploaded.mimeType,
          durationSec: uploaded.durationSeconds ?? undefined,
          trimStartSec: 0,
          trimEndSec: uploaded.durationSeconds ?? undefined,
          startOffsetSec: 0,
          musicVolume: 0.8,
          originalVideoVolume: 1,
          fadeInSec: 0.5,
          fadeOutSec: 0.8,
          rightsConfirmed: false,
        });
        setIsMixed(false);
        setMixedWarning(null);
        toast.success('Audio uploaded! Confirm rights and click Mix Audio into Video.');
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
      await playerRef.current.play(audio, 30, () => setPreviewing(false));
    } catch (err) {
      setPreviewing(false);
      toast.error(err instanceof Error ? err.message : 'Could not preview audio');
    }
  };

  const handleMixAudio = async () => {
    if (!audio) return;
    if (!audio.rightsConfirmed) {
      toast.error('Please confirm you have the rights or license to use this audio first.');
      return;
    }
    const sourceUrl = originalVideoUrl || videoUrl;
    if (!originalVideoUrl) setOriginalVideoUrl(videoUrl);

    setMixing(true);
    setMixedWarning(null);
    setProgress({ pct: 0, stage: 'Starting audio mix…' });
    try {
      const output = await mixAudioIntoVideo({
        videoUrl: sourceUrl,
        audioConfig: audio,
        onProgress: (pct, stage) => setProgress({ pct, stage }),
      });
      if (!output.blob) throw new Error('Audio mixer did not return a video file.');

      const ext = output.mimeType.includes('mp4') ? 'mp4' : 'webm';
      const file = new File([output.blob], `reel-audio-mix-${Date.now()}.${ext}`, {
        type: output.mimeType,
      });
      setProgress({ pct: 97, stage: 'Uploading mixed video…' });
      const uploaded = await uploadToR2(file, 'rendered');

      setIsMixed(true);
      if (output.warning) {
        setMixedWarning(output.warning);
        toast.warning(output.warning);
      } else {
        toast.success('Audio mixed into your video and ready to publish!');
      }
      onMixedVideoReady(uploaded.url, output.mimeType);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to mix audio into video.');
    } finally {
      setMixing(false);
      setProgress(null);
    }
  };

  const handleRevert = () => {
    if (!originalVideoUrl) return;
    onRevertVideo?.(originalVideoUrl);
    setOriginalVideoUrl(null);
    setIsMixed(false);
    setMixedWarning(null);
    toast.info('Reverted to original video');
  };

  return (
    <div className="rounded-xl border border-[#E4D9C8] bg-[#FAF7F2]/80 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Music className="w-3.5 h-3.5 text-[#C8613D]" />
          <span className="text-xs font-bold text-[#3D2B1F]">Upload Audio for Video</span>
        </div>
        <span className="rounded-full bg-[#EFE5D8] px-2 py-0.5 text-[10px] font-bold text-[#6E5A48]">
          Embedded in video
        </span>
      </div>

      {!audio ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[#D6C7B4] bg-white px-3 py-2.5">
          <p className="text-[11px] text-[#6E5A48]">
            Add your own music or voiceover (MP3, M4A, AAC, WAV, OGG · max 25 MB). Works on Instagram &amp; Facebook with no login changes.
          </p>
          <button
            type="button"
            onClick={() => audioInputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#C8613D] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#B25332] disabled:opacity-60 cursor-pointer shrink-0"
          >
            {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
            <span>Upload Audio</span>
          </button>
        </div>
      ) : (
        <div className="rounded-lg border border-[#E5DFD5] bg-white p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-bold text-[#231C16] truncate">{audio.filename}</p>
              <p className="text-[10px] text-[#7A6B60]">{audio.mimeType}</p>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={togglePreview}
                className="p-1.5 rounded-lg bg-[#F5EFE2] text-[#3D2B1F] hover:bg-[#EDE3D2] cursor-pointer"
                title={previewing ? 'Stop preview' : 'Preview audio'}
              >
                {previewing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  playerRef.current?.stop();
                  setPreviewing(false);
                  if (originalVideoUrl) handleRevert();
                  setAudio(null);
                }}
                className="p-1.5 rounded-lg text-[#7A6B60] hover:text-red-600 hover:bg-red-50 cursor-pointer"
                title="Remove audio"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="text-[10px] font-semibold text-[#6E5A48]">
              Trim Start (s)
              <input
                type="number"
                min={0}
                step={0.5}
                value={audio.trimStartSec}
                onChange={(e) => {
                  setIsMixed(false);
                  setAudio({ ...audio, trimStartSec: Math.max(0, Number(e.target.value)) });
                }}
                className="mt-0.5 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
              />
            </label>
            <label className="text-[10px] font-semibold text-[#6E5A48]">
              Start Offset (s)
              <input
                type="number"
                min={0}
                max={60}
                step={0.5}
                value={audio.startOffsetSec}
                onChange={(e) => {
                  setIsMixed(false);
                  setAudio({ ...audio, startOffsetSec: Math.max(0, Number(e.target.value)) });
                }}
                className="mt-0.5 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-[10px] font-semibold text-[#6E5A48]">
              <span className="flex items-center justify-between mb-0.5">
                <span className="inline-flex items-center gap-1"><Volume2 className="w-3 h-3" /> Music</span>
                <span>{Math.round(audio.musicVolume * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={audio.musicVolume}
                onChange={(e) => {
                  setIsMixed(false);
                  setAudio({ ...audio, musicVolume: Number(e.target.value) });
                }}
                className="w-full accent-[#C8613D]"
              />
            </label>
            <label className="block text-[10px] font-semibold text-[#6E5A48]">
              <span className="flex items-center justify-between mb-0.5">
                <span>Original Video</span>
                <span>{Math.round(audio.originalVideoVolume * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={audio.originalVideoVolume}
                onChange={(e) => {
                  setIsMixed(false);
                  setAudio({ ...audio, originalVideoVolume: Number(e.target.value) });
                }}
                className="w-full accent-[#C8613D]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="text-[10px] font-semibold text-[#6E5A48]">
              Fade In (s)
              <input
                type="number"
                min={0}
                max={10}
                step={0.2}
                value={audio.fadeInSec}
                onChange={(e) => {
                  setIsMixed(false);
                  setAudio({ ...audio, fadeInSec: Math.max(0, Number(e.target.value)) });
                }}
                className="mt-0.5 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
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
                onChange={(e) => {
                  setIsMixed(false);
                  setAudio({ ...audio, fadeOutSec: Math.max(0, Number(e.target.value)) });
                }}
                className="mt-0.5 w-full rounded-lg border border-[#DDD2C0] px-2 py-1 text-xs text-[#231C16]"
              />
            </label>
          </div>

          <div className="flex items-center justify-between text-[10px] pt-1 border-t border-[#E8E0D4]">
            <span className="font-bold text-[#3D2B1F]">Voiceover (optional)</span>
            <button
              type="button"
              onClick={() => voiceInputRef.current?.click()}
              disabled={uploadingVoice}
              className="font-semibold text-[#C8613D] hover:underline cursor-pointer"
            >
              {uploadingVoice ? 'Uploading…' : audio.voiceover ? `Replace (${audio.voiceover.filename})` : '+ Add voiceover'}
            </button>
          </div>

          <label className="flex items-start gap-2 rounded-lg bg-[#FAF7F2] border border-[#E5DFD5] p-2 cursor-pointer">
            <input
              type="checkbox"
              checked={audio.rightsConfirmed}
              onChange={(e) =>
                setAudio({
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

          {progress && (
            <div className="space-y-1">
              <div className="flex justify-between text-[10px] font-semibold text-[#6E5A48]">
                <span>{progress.stage}</span>
                <span>{progress.pct}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#EDE5D8] overflow-hidden">
                <div className="h-full bg-[#C8613D] transition-all" style={{ width: `${progress.pct}%` }} />
              </div>
            </div>
          )}

          {mixedWarning && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[10px] text-amber-900 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{mixedWarning}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {isMixed ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Audio mixed into video
              </span>
            ) : (
              <span className="text-[10px] text-[#7A6B60]">Mix audio before publishing</span>
            )}
            <div className="flex items-center gap-1.5">
              {originalVideoUrl && (
                <button
                  type="button"
                  onClick={handleRevert}
                  disabled={mixing}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#DDD2C0] px-2.5 py-1.5 text-[10px] font-semibold text-[#3D2B1F] hover:bg-[#F3ECE2] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Revert</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleMixAudio}
                disabled={mixing || !audio.rightsConfirmed}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#231C16] hover:bg-black px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50 cursor-pointer"
              >
                {mixing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                <span>{mixing ? 'Mixing…' : isMixed ? 'Re-mix Audio' : 'Mix Audio into Video'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <input
        ref={audioInputRef}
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
        ref={voiceInputRef}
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
