'use client';

import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, ExternalLink, Loader2, Pin, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { YouTubeExecutionState, YouTubeTaskState } from '@/lib/platforms/youtube/options';

interface YouTubePublishStatusCardProps {
  postVariantId: string;
  initialExecution: YouTubeExecutionState;
  onUpdated?: (next: YouTubeExecutionState) => void;
}

function StatusBadge({ status }: { status: YouTubeTaskState | YouTubeExecutionState['processing']['status'] }) {
  if (status === 'completed' || status === 'succeeded') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
        <CheckCircle2 className="w-3 h-3" />
        Completed
      </span>
    );
  }
  if (status === 'failed' || status === 'terminated') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-50 border border-red-200 px-2 py-0.5 text-[10px] font-bold text-red-800">
        <AlertCircle className="w-3 h-3" />
        Failed
      </span>
    );
  }
  if (status === 'skipped') {
    return (
      <span className="inline-flex items-center rounded-full bg-[#F3EDE4] px-2 py-0.5 text-[10px] font-semibold text-[#7A6B60]">
        Skipped
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
      <Clock className="w-3 h-3" />
      {status === 'processing' ? 'Processing' : 'Pending'}
    </span>
  );
}

export function YouTubePublishStatusCard({
  postVariantId,
  initialExecution,
  onUpdated,
}: YouTubePublishStatusCardProps) {
  const [exec, setExec] = useState<YouTubeExecutionState>(initialExecution);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const runAction = async (
    action: 'refresh_processing' | 'retry_thumbnail' | 'retry_playlists' | 'retry_first_comment'
  ) => {
    setBusyAction(action);
    try {
      const res = await fetch('/api/youtube/post-actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ postVariantId, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Could not update YouTube task');
      }
      if (data.execution) {
        setExec(data.execution);
        onUpdated?.(data.execution);
      }
      toast.success('YouTube task status updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="rounded-2xl border border-[#E4D9C8] bg-[#FFFDF9] p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-bold text-[#231C16]">YouTube Publishing Status</h4>
        {exec.videoUrl && (
          <a
            href={exec.videoUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-bold text-[#CC0000] hover:underline"
          >
            <span>Open on YouTube</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>

      <div className="divide-y divide-[#EFE8DC] text-[11px]">
        <div className="flex items-center justify-between py-1.5">
          <span className="font-medium text-[#3D2B1F]">Video Upload</span>
          <StatusBadge status={exec.upload.status} />
        </div>

        <div className="flex items-center justify-between py-1.5 gap-2">
          <div className="min-w-0">
            <span className="font-medium text-[#3D2B1F]">Video Processing</span>
            {exec.processing.failureReason && (
              <p className="text-[10px] text-red-700">{exec.processing.failureReason}</p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <StatusBadge status={exec.processing.status} />
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runAction('refresh_processing')}
              className="rounded border border-[#DDD2C0] bg-white px-2 py-0.5 text-[10px] font-semibold hover:bg-[#FAF6F0] cursor-pointer"
            >
              {busyAction === 'refresh_processing' ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
            </button>
          </div>
        </div>

        {exec.thumbnail.status !== 'skipped' && (
          <div className="flex items-center justify-between py-1.5 gap-2">
            <div className="min-w-0">
              <span className="font-medium text-[#3D2B1F]">Custom Thumbnail</span>
              {exec.thumbnail.error && <p className="text-[10px] text-red-700">{exec.thumbnail.error}</p>}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StatusBadge status={exec.thumbnail.status} />
              {(exec.thumbnail.status === 'failed' || exec.thumbnail.status === 'pending') && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runAction('retry_thumbnail')}
                  className="rounded bg-[#231C16] px-2 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                >
                  {busyAction === 'retry_thumbnail' ? 'Retrying…' : 'Retry'}
                </button>
              )}
            </div>
          </div>
        )}

        {exec.playlists.status !== 'skipped' && (
          <div className="flex items-center justify-between py-1.5 gap-2">
            <div className="min-w-0">
              <span className="font-medium text-[#3D2B1F]">
                Playlists ({exec.playlists.items.filter((i) => i.status === 'completed').length}/
                {exec.playlists.items.length})
              </span>
              {exec.playlists.error && <p className="text-[10px] text-red-700">{exec.playlists.error}</p>}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StatusBadge status={exec.playlists.status} />
              {exec.playlists.status === 'failed' && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runAction('retry_playlists')}
                  className="rounded bg-[#231C16] px-2 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                >
                  {busyAction === 'retry_playlists' ? 'Retrying…' : 'Retry'}
                </button>
              )}
            </div>
          </div>
        )}

        {exec.firstComment.status !== 'skipped' && (() => {
          const pinUrl =
            exec.videoUrl && exec.firstComment.commentId && exec.videoUrl.includes('watch?v=')
              ? `${exec.videoUrl}${exec.videoUrl.includes('?') ? '&' : '?'}lc=${encodeURIComponent(exec.firstComment.commentId)}`
              : exec.videoUrl;
          return (
            <div className="flex items-center justify-between py-1.5 gap-2">
              <div className="min-w-0">
                <span className="font-medium text-[#3D2B1F]">First Comment</span>
                {exec.firstComment.status === 'completed' && (
                  <p className="text-[10px] text-[#8A6D4B]">
                    Pinning requires YouTube&apos;s native menu (⋮ → Pin).
                  </p>
                )}
                {exec.firstComment.error && <p className="text-[10px] text-red-700">{exec.firstComment.error}</p>}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <StatusBadge status={exec.firstComment.status} />
                {exec.firstComment.status === 'completed' && pinUrl && (
                  <a
                    href={pinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="youtube-open-to-pin-link"
                    className="inline-flex items-center gap-1 rounded bg-[#231C16] px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-[#3D2B1F]"
                  >
                    <Pin className="w-2.5 h-2.5" />
                    <span>Open on YouTube to Pin</span>
                  </a>
                )}
                {exec.firstComment.status === 'failed' && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => runAction('retry_first_comment')}
                    className="rounded bg-[#231C16] px-2 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                  >
                    {busyAction === 'retry_first_comment' ? 'Retrying…' : 'Retry'}
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
