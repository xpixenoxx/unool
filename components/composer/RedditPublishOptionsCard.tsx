'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Lock,
  MessageSquare,
  ShieldAlert,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import type { RedditPublishOptions } from '@/lib/platforms/reddit/options';
import {
  DEFAULT_SYNTHETIC_REDDIT_QUESTIONS,
  evaluateMockRedditQuestion,
  type CommentDraftEvaluation,
} from '@/lib/platforms/reddit/commentDraftDemo';

interface RedditPublishOptionsCardProps {
  value: RedditPublishOptions;
  onChange: (next: RedditPublishOptions) => void;
  username?: string | null;
  hasAttachedMedia?: boolean;
  defaultContext?: string;
}

export function RedditPublishOptionsCard({
  value,
  onChange,
  username,
  hasAttachedMedia = false,
  defaultContext = '',
}: RedditPublishOptionsCardProps) {
  const [mockDemoEnabled, setMockDemoEnabled] = useState(false);
  const [savedPostContext, setSavedPostContext] = useState('');
  const [selectedPresetId, setSelectedPresetId] = useState(
    DEFAULT_SYNTHETIC_REDDIT_QUESTIONS[0].id
  );
  const [mockAuthorHandle, setMockAuthorHandle] = useState(
    DEFAULT_SYNTHETIC_REDDIT_QUESTIONS[0].authorHandle
  );
  const [mockQuestion, setMockQuestion] = useState(
    DEFAULT_SYNTHETIC_REDDIT_QUESTIONS[0].question
  );
  const [evaluation, setEvaluation] = useState<CommentDraftEvaluation | null>(null);

  const cleanUsername = (username || '').replace(/^\/?u\//i, '').trim() || 'your_reddit_username';
  const titleValue = value.title || '';

  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const preset = DEFAULT_SYNTHETIC_REDDIT_QUESTIONS.find((q) => q.id === presetId);
    if (preset) {
      setMockAuthorHandle(preset.authorHandle);
      setMockQuestion(preset.question);
      setEvaluation(null);
    }
  };

  const handleEvaluateMock = () => {
    const result = evaluateMockRedditQuestion({
      enabled: mockDemoEnabled,
      postContext: savedPostContext,
      question: mockQuestion,
      authorHandle: mockAuthorHandle,
    });
    setEvaluation(result);
  };

  return (
    <div className="rounded-xl border border-[#E4D9C8] dark:border-[#382F27] bg-white/80 dark:bg-[#1E1915]/80 p-3.5 space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#FF4500]/15 text-[#FF4500] text-xs font-bold">
            r/
          </span>
          <div>
            <p className="text-xs font-semibold text-[#3D2B1F] dark:text-[#F5EFE6]">
              Reddit Profile Text Post
            </p>
            <p className="text-[11px] text-[#6E5A48] dark:text-[#B8A896]">
              Destination: <span className="font-mono">u/{cleanUsername}</span> · Text-only
            </p>
          </div>
        </div>
        <Badge
          variant="outline"
          className="text-[10px] border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
        >
          Profile Self Post Active
        </Badge>
      </div>

      {/* Media disabled warning */}
      {hasAttachedMedia && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-50/80 dark:bg-amber-950/30 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            Reddit image and video uploads are currently disabled because Reddit does not publish a
            documented external commercial Data API upload endpoint for organic posts. Remove
            attached media before publishing to Reddit.
          </span>
        </div>
      )}

      {/* Profile Post Options */}
      <div className="space-y-2">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label
              htmlFor="reddit-post-title"
              className="text-[11px] font-medium text-[#3D2B1F] dark:text-[#F5EFE6]"
            >
              Optional Post Title
            </label>
            <span className="text-[10px] tabular-nums text-[#8A7560]">
              {titleValue.length}/300
            </span>
          </div>
          <Input
            id="reddit-post-title"
            value={titleValue}
            maxLength={300}
            onChange={(e) => onChange({ ...value, targetType: 'profile', title: e.target.value })}
            placeholder="Defaults to the first line of your post (max 300 chars)"
            className="h-8 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-0.5">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5C4A39] dark:text-[#D1C2B2] cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(value.spoiler)}
              onChange={(e) => onChange({ ...value, spoiler: e.target.checked })}
              className="rounded border-[#C8BBA9]"
            />
            Mark as Spoiler
          </label>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5C4A39] dark:text-[#D1C2B2] cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(value.nsfw)}
              onChange={(e) => onChange({ ...value, nsfw: e.target.checked })}
              className="rounded border-[#C8BBA9]"
            />
            Mark as NSFW (18+)
          </label>
        </div>
      </div>

      {/* Disabled / Pending Commercial Approval Capabilities */}
      <div className="rounded-lg border border-dashed border-[#D8CBB8] dark:border-[#3F352C] bg-[#FAF6F0] dark:bg-[#171310] p-2.5 space-y-1.5">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-[#7A6652] dark:text-[#B8A896] flex items-center gap-1.5">
          <Lock className="h-3 w-3" />
          Disabled Capabilities (No Ungranted Access Used)
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="outline" className="text-[10px] text-[#6E5A48] dark:text-[#B8A896]">
            Subreddit selection: Pending commercial approval
          </Badge>
          <Badge variant="outline" className="text-[10px] text-[#6E5A48] dark:text-[#B8A896]">
            Image / video upload: Unsupported on external Data API
          </Badge>
          <Badge variant="outline" className="text-[10px] text-[#6E5A48] dark:text-[#B8A896]">
            Repost (crosspost): Pending approval (single-target only, no bulk/auto)
          </Badge>
        </div>
      </div>

      {/* Opt-In Per-Post Draft-Only Mock Public-Comment Workflow */}
      <div className="rounded-lg border border-[#E4D9C8] dark:border-[#382F27] bg-[#FBF9F6] dark:bg-[#181411] p-2.5 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <FlaskConical className="h-3.5 w-3.5 mt-0.5 text-[#C84B31] flex-shrink-0" />
            <div>
              <p className="text-[11px] font-semibold text-[#3D2B1F] dark:text-[#F5EFE6]">
                Opt-in Draft-Only Mock Public-Comment Demo
              </p>
              <p className="text-[10px] text-[#6E5A48] dark:text-[#B8A896]">
                Local simulation only. Zero live Reddit reads/replies, zero auto-send, zero private
                messages, and zero external AI providers.
              </p>
            </div>
          </div>
          <label className="inline-flex items-center gap-1.5 text-[10px] font-medium text-[#3D2B1F] dark:text-[#F5EFE6] cursor-pointer flex-shrink-0">
            <input
              type="checkbox"
              checked={mockDemoEnabled}
              onChange={(e) => {
                setMockDemoEnabled(e.target.checked);
                setEvaluation(null);
              }}
              className="rounded border-[#C8BBA9]"
            />
            Enable
          </label>
        </div>

        {mockDemoEnabled && (
          <div className="space-y-2.5 pt-2 border-t border-[#E4D9C8]/70 dark:border-[#382F27]">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="reddit-saved-context"
                  className="text-[10px] font-medium text-[#3D2B1F] dark:text-[#F5EFE6]"
                >
                  Saved Post Context (only source used for reply drafts)
                </label>
                {defaultContext.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedPostContext(defaultContext.trim());
                      setEvaluation(null);
                    }}
                    className="text-[10px] text-[#C84B31] hover:underline cursor-pointer"
                  >
                    Copy from post draft
                  </button>
                )}
              </div>
              <Textarea
                id="reddit-saved-context"
                rows={3}
                value={savedPostContext}
                onChange={(e) => {
                  setSavedPostContext(e.target.value);
                  setEvaluation(null);
                }}
                placeholder="Paste verified facts from this post (e.g., 'This tool supports Windows desktop export and offline CSV downloads.')."
                className="text-xs resize-none"
              />
            </div>

            <div className="space-y-1.5">
              <p className="text-[10px] font-medium text-[#3D2B1F] dark:text-[#F5EFE6]">
                Synthetic Incoming Public Question
              </p>
              <div className="flex flex-wrap gap-1.5">
                {DEFAULT_SYNTHETIC_REDDIT_QUESTIONS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPreset(preset.id)}
                    className={`px-2 py-1 rounded-md text-[10px] border transition-colors cursor-pointer ${
                      selectedPresetId === preset.id
                        ? 'bg-[#3D2B1F] text-white border-[#3D2B1F] dark:bg-[#C4A265] dark:text-[#16120F]'
                        : 'bg-white dark:bg-[#241E1A] text-[#5C4A39] dark:text-[#D1C2B2] border-[#D8CBB8] dark:border-[#3F352C]'
                    }`}
                  >
                    {preset.category === 'grounded'
                      ? 'Grounded example'
                      : preset.category === 'missing_info'
                        ? 'Missing info example'
                        : 'Unclear example'}
                  </button>
                ))}
              </div>
              <Input
                value={mockQuestion}
                onChange={(e) => {
                  setMockQuestion(e.target.value);
                  setEvaluation(null);
                }}
                placeholder="Enter a synthetic public question to test grounding..."
                className="h-8 text-xs"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-[#7A6652] dark:text-[#A89786]">
                Live Reddit comment workflows remain disabled pending written Reddit approval.
              </span>
              <Button
                type="button"
                size="sm"
                onClick={handleEvaluateMock}
                className="h-7 text-[11px] gap-1"
              >
                <MessageSquare className="h-3 w-3" />
                Evaluate Mock Question
              </Button>
            </div>

            {evaluation && (
              <div
                className={`rounded-lg border p-2.5 space-y-1.5 text-[11px] ${
                  evaluation.status === 'draft_ready'
                    ? 'border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-950 dark:text-emerald-100'
                    : 'border-amber-500/40 bg-amber-50/80 dark:bg-amber-950/30 text-amber-950 dark:text-amber-100'
                }`}
              >
                {evaluation.status === 'draft_ready' && evaluation.draftReply ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        Reviewable Reply Draft (Grounded Locally)
                      </span>
                      <Badge variant="outline" className="text-[9px]">
                        Not auto-sent · Manual review only
                      </Badge>
                    </div>
                    <p className="rounded bg-white/80 dark:bg-black/25 p-2 text-xs leading-relaxed border border-emerald-500/20">
                      {evaluation.draftReply}
                    </p>
                    <p className="text-[10px] opacity-80">
                      Matched context: &ldquo;{evaluation.matchedContextExcerpts.join(' ')}&rdquo;
                    </p>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold flex items-center gap-1.5">
                        <ShieldAlert className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                        {evaluation.humanReviewNotification?.title || 'Human review required'}
                      </span>
                      <Badge variant="outline" className="text-[9px] font-mono">
                        {evaluation.humanReviewNotification?.reasonCode || 'UNSUPPORTED_ANSWER'}
                      </Badge>
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      {evaluation.humanReviewNotification?.message}
                    </p>
                    <p className="text-[10px] opacity-75">
                      Draft reply suppressed (<code>null</code>) — no answer was invented.
                    </p>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
