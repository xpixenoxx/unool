'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  BrainCircuit,
  Flame,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Send,
  Sparkles,
  TrendingDown,
  TrendingUp,
  UserMinus,
  UserPlus,
  Zap,
} from 'lucide-react';
import type { EnrichedSignalPost, SignalAnalyticsPayload } from '@/lib/analytics/signalEngine';
import type { AskSignalAnswer, ExploreInsightsAnalysis } from '@/lib/analytics/exploreInsights';
import { PlatformBrandLogo } from '@/components/dashboard/PlatformLogos';
import { ConfidenceBadge } from '@/components/analytics/SignalCharts';

interface ExplorePayload extends ExploreInsightsAnalysis {
  cached?: boolean;
  source?: 'ai' | 'deterministic';
  generatedAt?: string;
}

interface QaTurn {
  question: string;
  answer: AskSignalAnswer;
  source: 'ai' | 'deterministic';
}

const STARTER_PROMPTS = [
  'Which posts drove the most followers & DMs?',
  'Why did my engagement change vs last period?',
  'What recurring pattern should I repeat this week?',
  'When is my highest-leverage slot to post?',
];

export function ExploreInsightsPanel({
  analytics,
  queryString,
  onOpenPost,
}: {
  analytics: SignalAnalyticsPayload;
  queryString: string;
  onOpenPost?: (post: EnrichedSignalPost) => void;
}) {
  const [data, setData] = useState<ExplorePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaHistory, setQaHistory] = useState<QaTurn[]>([]);

  const fetchInsights = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/signal/explore-insights?${queryString}${forceRefresh ? '&refresh=1' : ''}`,
          { credentials: 'include', cache: 'no-store' }
        );
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setError(body.error || `Failed to load AI insights (${res.status})`);
          return;
        }
        const json = (await res.json()) as ExplorePayload;
        setData(json);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Network error loading insights');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [queryString]
  );

  useEffect(() => {
    fetchInsights(false);
  }, [fetchInsights]);

  const handleAsk = async (promptText?: string) => {
    const q = (promptText ?? question).trim();
    if (q.length < 3 || asking) return;
    setAsking(true);
    setQaError(null);
    if (!promptText) setQuestion('');

    try {
      const res = await fetch('/api/signal/explore-insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          question: q,
          range: analytics.meta.effectiveRange,
          tz: analytics.meta.timezone,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setQaError(body.error || 'Could not answer right now.');
        return;
      }
      setQaHistory((prev) => [
        { question: q, answer: body as AskSignalAnswer, source: body.source || 'deterministic' },
        ...prev.slice(0, 4),
      ]);
    } catch {
      setQaError('Network error while asking Signal.');
    } finally {
      setAsking(false);
    }
  };

  const openPostById = (postId: string | null) => {
    if (!postId || !onOpenPost) return;
    const found = analytics.posts.find((p) => p.id === postId);
    if (found) onOpenPost(found);
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-36 rounded-2xl bg-[#EFE9DF]/70 animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-28 rounded-2xl bg-[#EFE9DF]/60 animate-pulse" />
          ))}
        </div>
        <div className="h-52 rounded-2xl bg-[#EFE9DF]/50 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Executive AI Briefing Hero */}
      <section className="relative overflow-hidden bg-[#1A1612] text-[#FAF9F6] rounded-2xl p-5 sm:p-6 border border-[#2F2821]">
        <div
          className="absolute -right-12 -top-12 w-52 h-52 rounded-full bg-[#C8613D]/25 blur-3xl pointer-events-none"
          aria-hidden="true"
        />
        <div className="relative flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="space-y-2 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#C8613D]/20 text-[#F7B69B] border border-[#C8613D]/40">
                <Sparkles className="w-3 h-3" />
                <span>Explore Insights</span>
              </span>
              <span className="text-[11px] text-[#C7BEB2]">
                {data?.source === 'ai' ? 'AI-Synthesized · Fact-Grounded' : 'Deterministic Engine'}
                {data?.cached ? ' · Cached' : ' · Live'}
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight leading-snug">
              {data?.headline || 'Analyzing your workspace performance…'}
            </h2>
            <p className="text-xs sm:text-sm text-[#DDD4C8] leading-relaxed">
              {data?.executiveSummary || error || 'Sync your social channels to unlock AI performance diagnosis.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => fetchInsights(true)}
            disabled={refreshing}
            className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold text-white transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing…' : 'Regenerate'}</span>
          </button>
        </div>

        {/* Follower Forensics Strip */}
        {data?.followerForensics && (
          <div className="relative mt-5 pt-4 border-t border-white/10 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <div className="md:col-span-5 flex items-center gap-2.5">
              <div className="px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-400/25 flex-1">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-emerald-300">
                  <UserPlus className="w-3 h-3" /> Gained
                </div>
                <div className="text-base font-bold text-white tabular-nums mt-0.5">
                  +{data.followerForensics.gained}
                </div>
              </div>
              <div className="px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-400/25 flex-1">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-rose-300">
                  <UserMinus className="w-3 h-3" /> Lost
                </div>
                <div className="text-base font-bold text-white tabular-nums mt-0.5">
                  -{data.followerForensics.lost}
                </div>
              </div>
              <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/15 flex-1">
                <div className="text-[10px] uppercase tracking-wide text-[#C7BEB2]">Net</div>
                <div
                  className={`text-base font-bold tabular-nums mt-0.5 ${
                    data.followerForensics.net >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {data.followerForensics.net >= 0 ? '+' : ''}
                  {data.followerForensics.net}
                </div>
              </div>
            </div>
            <div className="md:col-span-7 text-xs text-[#DDD4C8] space-y-1">
              <p>
                <strong className="text-white">Growth driver:</strong> {data.followerForensics.topGrowthDriver}
              </p>
              <p className="text-[#C7BEB2]">
                <strong className="text-[#F7B69B]">Churn watch:</strong> {data.followerForensics.churnWatch}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Interactive "Ask Signal" Live Analyst */}
      <section className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
              <MessageSquareText className="w-4 h-4 text-[#C8613D]" />
              <span>Ask Signal — Interactive Analyst</span>
            </h3>
            <p className="text-xs text-[#78716C]">
              Ask anything about your real posts, follower spikes, DM funnels, or best posting windows
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {STARTER_PROMPTS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => handleAsk(chip)}
              disabled={asking}
              className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-[#FAF7F2] border border-[#E8E0D4] text-[#57534E] hover:border-[#C8613D] hover:text-[#1A1612] transition-colors disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleAsk();
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="e.g. Which Reels drove the most saves and DMs in the last 30 days?"
            aria-label="Ask Signal a question about your analytics"
            className="flex-1 text-xs bg-[#FAF7F2] border border-[#E8E0D4] rounded-xl px-3.5 py-2.5 text-[#1A1612] focus:outline-none focus:ring-2 focus:ring-[#C8613D]"
          />
          <button
            type="submit"
            disabled={asking || question.trim().length < 3}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-[#332C25] disabled:opacity-50"
          >
            {asking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>Ask</span>
          </button>
        </form>

        {qaError && (
          <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            {qaError}
          </p>
        )}

        {qaHistory.length > 0 && (
          <div className="space-y-3 pt-1">
            {qaHistory.map((turn, idx) => (
              <div
                key={`${turn.question}-${idx}`}
                className="p-3.5 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4] space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[#1A1612]">&ldquo;{turn.question}&rdquo;</p>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white border border-[#E8E0D4] text-[#78716C] shrink-0">
                    {turn.source === 'ai' ? 'AI Grounded' : 'Rule Grounded'}
                  </span>
                </div>
                <p className="text-xs text-[#3D352E] leading-relaxed">{turn.answer.answer}</p>
                {turn.answer.citations.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {turn.answer.citations.map((c, ci) =>
                      c.postId ? (
                        <button
                          key={ci}
                          type="button"
                          onClick={() => openPostById(c.postId)}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-lg bg-white border border-[#E8E0D4] hover:border-[#C8613D] text-[#1A1612]"
                        >
                          <span className="text-[#78716C]">{c.label}:</span>
                          <strong className="tabular-nums">{c.value}</strong>
                        </button>
                      ) : (
                        <span
                          key={ci}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-lg bg-white border border-[#E8E0D4] text-[#1A1612]"
                        >
                          <span className="text-[#78716C]">{c.label}:</span>
                          <strong className="tabular-nums">{c.value}</strong>
                        </span>
                      )
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {turn.answer.suggestedActions.map((a, ai) => (
                    <Link
                      key={ai}
                      href={a.href}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C8613D] hover:underline"
                    >
                      <span>{a.label}</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </Link>
                  ))}
                  {turn.answer.followUpPrompts.slice(0, 2).map((fp) => (
                    <button
                      key={fp}
                      type="button"
                      onClick={() => handleAsk(fp)}
                      className="text-[11px] text-[#57534E] hover:text-[#1A1612] underline decoration-dotted"
                    >
                      {fp}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Period-over-Period Changes */}
      {data && data.periodChanges.length > 0 && (
        <section className="space-y-2.5">
          <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
            <BrainCircuit className="w-4 h-4 text-[#C8613D]" />
            <span>Changes vs. Previous Period</span>
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {data.periodChanges.map((ch, idx) => (
              <div key={idx} className="bg-white border border-[#E8E0D4] rounded-2xl p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#1A1612]">{ch.metric}</span>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full tabular-nums ${
                      ch.direction === 'up'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : ch.direction === 'down'
                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                        : 'bg-[#FAF7F2] text-[#78716C] border border-[#E8E0D4]'
                    }`}
                  >
                    {ch.direction === 'up' ? (
                      <TrendingUp className="w-3 h-3" />
                    ) : ch.direction === 'down' ? (
                      <TrendingDown className="w-3 h-3" />
                    ) : null}
                    {ch.deltaLabel}
                  </span>
                </div>
                <p className="text-xs text-[#57534E] leading-relaxed">{ch.rootCause}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Top Performing Posts + Recurring Patterns */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
              <Flame className="w-4 h-4 text-[#C8613D]" />
              <span>Which Posts Performed Best</span>
            </h3>
            <span className="text-[11px] text-[#78716C]">Click to inspect or remix</span>
          </div>
          {!data || data.topWinners.length === 0 ? (
            <p className="text-xs text-[#78716C] py-4">
              Sync or publish posts to see AI breakdown of your top performers.
            </p>
          ) : (
            <div className="space-y-2.5">
              {data.topWinners.map((w, idx) => (
                <div
                  key={`${w.postId}-${idx}`}
                  className="p-3.5 rounded-xl bg-[#FAF7F2]/80 border border-[#E8E0D4] space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-[#1A1612] text-white shrink-0">
                        #{idx + 1}
                      </span>
                      <PlatformBrandLogo platform={w.platform} className="w-4 h-4 shrink-0" />
                      <span className="text-xs font-semibold text-[#1A1612] truncate">{w.title}</span>
                    </div>
                    <span className="text-[11px] font-semibold text-[#C8613D] shrink-0 tabular-nums">
                      {w.metricHighlight}
                    </span>
                  </div>
                  <p className="text-xs text-[#57534E] leading-relaxed">{w.whyItWon}</p>
                  <div className="flex flex-wrap items-center gap-3 pt-0.5">
                    {analytics.posts.some((p) => p.id === w.postId) && onOpenPost && (
                      <button
                        type="button"
                        onClick={() => openPostById(w.postId)}
                        className="text-[11px] font-semibold text-[#1A1612] hover:text-[#C8613D]"
                      >
                        Inspect Post →
                      </button>
                    )}
                    <Link
                      href={`/dashboard/studio?mode=ai&seed=${encodeURIComponent(w.remixPrompt.slice(0, 140))}`}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C8613D] hover:underline"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Remix in Studio</span>
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
            <Zap className="w-4 h-4 text-[#C8613D]" />
            <span>Recurring Patterns</span>
          </h3>
          {!data || data.recurringPatterns.length === 0 ? (
            <p className="text-xs text-[#78716C] py-4">
              Publish at least 2–3 posts to surface winning Hook × Format × Timing combinations.
            </p>
          ) : (
            <div className="space-y-2.5">
              {data.recurringPatterns.map((rp, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-xl bg-[#FAF7F2]/80 border border-[#E8E0D4] space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-semibold text-[#1A1612]">{rp.title}</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0 tabular-nums">
                      {rp.liftLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#57534E] leading-relaxed">{rp.evidence}</p>
                  <ConfidenceBadge
                    confidence={rp.confidence}
                    n={rp.confidence === 'established' ? 10 : rp.confidence === 'directional' ? 3 : 1}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Next Best Actions */}
      {data && data.nextBestActions.length > 0 && (
        <section className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#1A1612]">1-Click Next Best Actions</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {data.nextBestActions.map((act, idx) => (
              <Link
                key={idx}
                href={act.href}
                className="group p-3.5 rounded-xl bg-[#FAF7F2] hover:bg-white border border-[#E8E0D4] hover:border-[#C8613D] transition-colors flex flex-col justify-between gap-2"
              >
                <div className="space-y-1">
                  <span
                    className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                      act.priority === 'high'
                        ? 'bg-[#C8613D]/15 text-[#C8613D]'
                        : 'bg-white text-[#78716C] border border-[#E8E0D4]'
                    }`}
                  >
                    {act.priority} priority
                  </span>
                  <div className="text-xs font-semibold text-[#1A1612] leading-snug">{act.title}</div>
                  <p className="text-[11px] text-[#57534E] leading-snug">{act.rationale}</p>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C8613D] group-hover:translate-x-0.5 transition-transform">
                  <span>{act.ctaLabel}</span>
                  <ArrowRight className="w-3 h-3" />
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
