'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Info,
  Table2,
  TrendingDown,
  TrendingUp,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import type { EnrichedSignalPost, SignalAudienceGrowthPayload } from '@/lib/analytics/signalEngine';
import { PlatformBrandLogo } from '@/components/dashboard/PlatformLogos';

export function FollowerGrowthChart({
  growth,
  posts,
  onOpenPost,
}: {
  growth: SignalAudienceGrowthPayload;
  posts: EnrichedSignalPost[];
  onOpenPost?: (post: EnrichedSignalPost) => void;
}) {
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const series = useMemo(() => {
    return growth.dailySeries.length <= 45 ? growth.dailySeries : growth.dailySeries.slice(-45);
  }, [growth.dailySeries]);

  const maxMagnitude = useMemo(() => {
    let max = 1;
    for (const d of series) {
      max = Math.max(max, d.gained, d.lost, Math.abs(d.net));
    }
    return max;
  }, [series]);

  const activeDay =
    selectedIdx !== null && series[selectedIdx]
      ? series[selectedIdx]
      : series[series.length - 1] || null;

  const openFirstPost = (postIds: string[]) => {
    if (!onOpenPost || postIds.length === 0) return;
    const found = posts.find((p) => p.id === postIds[0]);
    if (found) onOpenPost(found);
  };

  return (
    <div className="space-y-4">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
            <Users className="w-3.5 h-3.5 text-[#C8613D]" />
            <span>Total Followers</span>
          </div>
          <div className="text-xl font-bold text-[#1A1612] tabular-nums mt-1">
            {growth.totalFollowers.toLocaleString()}
          </div>
          <div className="text-[10px] text-[#78716C] mt-0.5">
            {growth.perPlatform.length} tracked account{growth.perPlatform.length === 1 ? '' : 's'}
          </div>
        </div>

        <div className="bg-white border border-emerald-200 rounded-2xl p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium">
            <UserPlus className="w-3.5 h-3.5" />
            <span>Followers Gained</span>
          </div>
          <div className="text-xl font-bold text-emerald-700 tabular-nums mt-1">
            +{growth.followersGained.toLocaleString()}
          </div>
          <div className="text-[10px] text-emerald-700/80 mt-0.5">In selected window</div>
        </div>

        <div className="bg-white border border-rose-200 rounded-2xl p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] text-rose-700 font-medium">
            <UserMinus className="w-3.5 h-3.5" />
            <span>Followers Lost</span>
          </div>
          <div className="text-xl font-bold text-rose-700 tabular-nums mt-1">
            -{growth.followersLost.toLocaleString()}
          </div>
          <div className="text-[10px] text-rose-700/80 mt-0.5">Unfollows tracked</div>
        </div>

        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-3.5">
          <div className="flex items-center justify-between text-[11px] text-[#78716C]">
            <span>Net Growth</span>
            {growth.netFollowers >= 0 ? (
              <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <TrendingDown className="w-3.5 h-3.5 text-rose-600" />
            )}
          </div>
          <div
            className={`text-xl font-bold tabular-nums mt-1 ${
              growth.netFollowers >= 0 ? 'text-emerald-700' : 'text-rose-700'
            }`}
          >
            {growth.netFollowers >= 0 ? '+' : ''}
            {growth.netFollowers.toLocaleString()}
          </div>
          <div className="text-[10px] text-[#78716C] mt-0.5">
            Prior: {growth.priorNetFollowers >= 0 ? '+' : ''}
            {growth.priorNetFollowers}
          </div>
        </div>

        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-3.5 col-span-2 lg:col-span-1">
          <div className="text-[11px] text-[#78716C]">Profile Views &amp; Taps</div>
          <div className="text-xl font-bold text-[#1A1612] tabular-nums mt-1">
            {growth.profileViews.toLocaleString()}
          </div>
          <div className="text-[10px] text-[#78716C] mt-0.5">
            {growth.websiteClicks.toLocaleString()} bio link taps
          </div>
        </div>
      </div>

      {/* Honest API Threshold & Permission Notices */}
      {(growth.thresholdLimitedAccounts.length > 0 || growth.permissionLimitedAccounts.length > 0) && (
        <div className="space-y-2">
          {growth.thresholdLimitedAccounts.map((acc, i) => (
            <div
              key={`th-${i}`}
              className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900"
            >
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <div>
                <strong className="capitalize">
                  {acc.platform}
                  {acc.accountLabel ? ` (@${acc.accountLabel})` : ''}:
                </strong>{' '}
                {acc.reason}
              </div>
            </div>
          ))}
          {growth.permissionLimitedAccounts.map((acc, i) => (
            <div
              key={`perm-${i}`}
              className="p-3 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4] flex items-start gap-2.5 text-xs text-[#57534E]"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C8613D]" />
              <div>
                <strong className="capitalize text-[#1A1612]">
                  {acc.platform}
                  {acc.accountLabel ? ` (${acc.accountLabel})` : ''}:
                </strong>{' '}
                {acc.reason}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Dual-Bar Gained vs Lost Interactive Chart */}
      <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#1A1612]">
              Followers Gained vs. Lost Over Time
            </h3>
            <p className="text-xs text-[#78716C] mt-0.5">
              Emerald bars show gained, crimson show unfollows · Dots mark days you published — click to inspect the post
            </p>
          </div>
          <button
            type="button"
            onClick={() => setViewMode((m) => (m === 'chart' ? 'table' : 'chart'))}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-xl border border-[#E8E0D4] bg-white text-[#57534E] hover:bg-[#FAF7F2]"
          >
            <Table2 className="w-3.5 h-3.5" />
            <span>{viewMode === 'chart' ? 'Table' : 'Chart'}</span>
          </button>
        </div>

        {!growth.hasSnapshotHistory ? (
          <div className="py-10 text-center space-y-2 bg-[#FAF7F2] rounded-xl border border-dashed border-[#E8E0D4]">
            <Users className="w-7 h-7 text-[#C8613D] mx-auto" />
            <p className="text-sm font-semibold text-[#1A1612]">First follower snapshot pending</p>
            <p className="text-xs text-[#78716C] max-w-md mx-auto">
              Click <strong>Sync Live Metrics</strong> in the header to capture today&apos;s live follower totals and backfill Instagram/Threads history automatically.
            </p>
          </div>
        ) : viewMode === 'chart' ? (
          <>
            {activeDay && (
              <div className="px-3 py-2 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4]/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-semibold text-[#1A1612]">{activeDay.date}</span>
                  <span className="text-emerald-700 font-semibold tabular-nums">+{activeDay.gained} gained</span>
                  <span className="text-rose-700 font-semibold tabular-nums">-{activeDay.lost} lost</span>
                  <span className="text-[#1A1612] font-bold tabular-nums">
                    Net {activeDay.net >= 0 ? '+' : ''}
                    {activeDay.net}
                  </span>
                </div>
                {activeDay.topPostSnippet && (
                  <button
                    type="button"
                    onClick={() => openFirstPost(activeDay.postIds)}
                    className="text-[11px] font-semibold text-[#C8613D] hover:underline truncate max-w-xs"
                  >
                    📌 {activeDay.topPostSnippet}
                  </button>
                )}
              </div>
            )}

            <div className="w-full overflow-x-auto">
              <div
                className="min-w-[520px] flex items-center gap-1 py-2"
                role="list"
                aria-label="Daily followers gained and lost bars"
              >
                {series.map((day, idx) => {
                  const gainPct = day.gained > 0 ? Math.max(8, Math.round((day.gained / maxMagnitude) * 100)) : 0;
                  const lossPct = day.lost > 0 ? Math.max(8, Math.round((day.lost / maxMagnitude) * 100)) : 0;
                  const isSelected = selectedIdx === idx;
                  const hasPost = day.postIds.length > 0;

                  return (
                    <button
                      key={day.date}
                      type="button"
                      onClick={() => {
                        setSelectedIdx(idx);
                        if (hasPost && selectedIdx === idx) {
                          openFirstPost(day.postIds);
                        }
                      }}
                      onFocus={() => setSelectedIdx(idx)}
                      aria-label={`${day.date}: gained ${day.gained}, lost ${day.lost}, net ${day.net}`}
                      className={`flex-1 flex flex-col items-center rounded-lg py-1 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C8613D] ${
                        isSelected ? 'bg-[#FAF7F2]' : 'hover:bg-[#FAF7F2]/60'
                      }`}
                    >
                      {/* Gained (above baseline) */}
                      <div className="h-20 w-full flex items-end justify-center px-0.5">
                        <div
                          className="w-full max-w-[12px] rounded-t bg-emerald-500 transition-all"
                          style={{ height: `${gainPct}%`, minHeight: day.gained > 0 ? '4px' : '0px' }}
                          aria-hidden="true"
                        />
                      </div>
                      {/* Baseline + Post Publish Pin */}
                      <div className="w-full h-[2px] bg-[#E8E0D4] relative flex items-center justify-center">
                        {hasPost && (
                          <span
                            className="w-2 h-2 rounded-full bg-[#C8613D] border border-white shadow-xs"
                            title={`${day.postIds.length} post(s) published`}
                          />
                        )}
                      </div>
                      {/* Lost (below baseline) */}
                      <div className="h-14 w-full flex items-start justify-center px-0.5">
                        <div
                          className="w-full max-w-[12px] rounded-b bg-rose-500 transition-all"
                          style={{ height: `${lossPct}%`, minHeight: day.lost > 0 ? '4px' : '0px' }}
                          aria-hidden="true"
                        />
                      </div>
                      {(idx === 0 || idx === series.length - 1 || idx % 6 === 0) && (
                        <span className="text-[9px] text-[#78716C] mt-1 leading-none">{day.label}</span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-4 mt-2 text-[11px] text-[#78716C]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" /> Gained
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-rose-500" /> Lost
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#C8613D]" /> Published post pin
                </span>
              </div>
            </div>
          </>
        ) : (
          <div className="max-h-72 overflow-auto border border-[#E8E0D4] rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#FAF7F2] text-[#57534E] sticky top-0">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Date</th>
                  <th scope="col" className="px-3 py-2 font-medium text-right">Followers</th>
                  <th scope="col" className="px-3 py-2 font-medium text-right">Gained</th>
                  <th scope="col" className="px-3 py-2 font-medium text-right">Lost</th>
                  <th scope="col" className="px-3 py-2 font-medium text-right">Net</th>
                  <th scope="col" className="px-3 py-2 font-medium text-right">Posts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE3]">
                {[...series].reverse().map((row) => (
                  <tr key={row.date} className="hover:bg-[#FAF7F2]/60">
                    <td className="px-3 py-1.5 font-medium text-[#1A1612]">{row.date}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-[#57534E]">
                      {row.followersCount || '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-emerald-700 font-semibold">
                      +{row.gained}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-rose-700 font-semibold">
                      -{row.lost}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums font-bold text-[#1A1612]">
                      {row.net >= 0 ? `+${row.net}` : row.net}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-[#57534E]">
                      {row.postIds.length}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Per-Platform Audience Breakdown + Post Spike Attribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#1A1612]">Community by Platform</h3>
          {growth.perPlatform.length === 0 ? (
            <p className="text-xs text-[#78716C]">No follower snapshots captured yet.</p>
          ) : (
            <div className="space-y-2">
              {growth.perPlatform.map((p, idx) => (
                <div
                  key={`${p.platform}-${idx}`}
                  className="p-2.5 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4] flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <PlatformBrandLogo platform={p.platform} className="w-4 h-4 shrink-0" />
                    <div className="min-w-0">
                      <div className="font-semibold text-[#1A1612] truncate">
                        {p.label}
                        {p.accountLabel ? ` · ${p.accountLabel}` : ''}
                      </div>
                      <div className="text-[10px] text-[#78716C]">
                        {p.gainLossSource === 'native_api' ? 'Native API breakdown' : 'Daily snapshot delta'}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="font-bold text-[#1A1612]">{p.followersCount.toLocaleString()}</div>
                    <div className="text-[10px]">
                      <span className="text-emerald-700">+{p.gained}</span>
                      {' / '}
                      <span className="text-rose-700">-{p.lost}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#1A1612]">Posts Correlated With Follower Spikes (±24h)</h3>
          {growth.postFollowerSpikes.length === 0 ? (
            <p className="text-xs text-[#78716C]">
              Publish posts alongside daily snapshots to spot which content drove new followers.
            </p>
          ) : (
            <div className="space-y-2">
              {growth.postFollowerSpikes.map((sp) => (
                <button
                  key={sp.postId}
                  type="button"
                  onClick={() => openFirstPost([sp.postId])}
                  className="w-full text-left p-2.5 rounded-xl bg-[#FAF7F2] hover:bg-white border border-[#E8E0D4] hover:border-[#C8613D] transition-colors flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <PlatformBrandLogo platform={sp.platform} className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate font-medium text-[#1A1612]">{sp.snippet}</span>
                  </div>
                  <span
                    className={`font-bold tabular-nums shrink-0 ${
                      sp.netFollowers24h >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {sp.netFollowers24h >= 0 ? '+' : ''}
                    {sp.netFollowers24h}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
