'use client';

import React from 'react';
import { Globe, MapPin, Users } from 'lucide-react';
import type { SignalAudienceGrowthPayload } from '@/lib/analytics/signalEngine';

export function AudienceDemographicsPanel({
  demographics,
  totalFollowers,
}: {
  demographics: SignalAudienceGrowthPayload['demographics'];
  totalFollowers: number;
}) {
  if (!demographics.hasData) {
    const progressPct = Math.min(100, Math.round((totalFollowers / 100) * 100));
    return (
      <section className="bg-white border border-[#E8E0D4] rounded-2xl p-5 sm:p-6 space-y-3">
        <div className="flex items-center gap-2">
          <Users className="w-4 h-4 text-[#C8613D]" />
          <h3 className="text-sm font-semibold text-[#1A1612]">Audience Demographics</h3>
        </div>
        <p className="text-xs text-[#57534E] leading-relaxed">
          {demographics.thresholdReason ||
            'Meta (Instagram & Threads) unlocks age, gender, city, and country breakdowns once an account reaches 100 followers.'}
        </p>
        {totalFollowers < 100 && (
          <div className="space-y-1.5 max-w-md pt-1">
            <div className="flex items-center justify-between text-[11px] font-medium text-[#57534E]">
              <span>Progress to Meta 100-follower unlock</span>
              <span className="tabular-nums font-bold text-[#1A1612]">{totalFollowers} / 100</span>
            </div>
            <div className="h-2 rounded-full bg-[#FAF7F2] border border-[#E8E0D4] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#C8613D] transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
      {/* Age Breakdown */}
      <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
        <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
          <Users className="w-4 h-4 text-[#C8613D]" />
          <span>Age &amp; Gender Split</span>
        </h3>
        {demographics.gender.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pb-1">
            {demographics.gender.map((g) => (
              <span
                key={g.label}
                className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FAF7F2] border border-[#E8E0D4] text-[#1A1612] tabular-nums"
              >
                {g.label}: {g.pct}%
              </span>
            ))}
          </div>
        )}
        <div className="space-y-2">
          {demographics.age.map((row) => (
            <div key={row.bucket} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#1A1612]">{row.bucket}</span>
                <span className="text-[#57534E] tabular-nums">{row.pct}%</span>
              </div>
              <div className="h-2 rounded-full bg-[#FAF7F2] overflow-hidden">
                <div className="h-full rounded-full bg-[#C8613D]" style={{ width: `${Math.max(2, row.pct)}%` }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Top Countries */}
      <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
        <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
          <Globe className="w-4 h-4 text-[#C8613D]" />
          <span>Top Countries</span>
        </h3>
        <div className="space-y-2">
          {demographics.topCountries.length === 0 ? (
            <p className="text-xs text-[#78716C]">No country breakdown returned yet.</p>
          ) : (
            demographics.topCountries.map((c) => (
              <div key={c.name} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#1A1612]">{c.name}</span>
                  <span className="text-[#57534E] tabular-nums">{c.pct}%</span>
                </div>
                <div className="h-2 rounded-full bg-[#FAF7F2] overflow-hidden">
                  <div className="h-full rounded-full bg-[#1A1612]" style={{ width: `${Math.max(2, c.pct)}%` }} />
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Top Cities */}
      <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-3">
        <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
          <MapPin className="w-4 h-4 text-[#C8613D]" />
          <span>Top Cities</span>
        </h3>
        <div className="space-y-2">
          {demographics.topCities.length === 0 ? (
            <p className="text-xs text-[#78716C]">No city breakdown returned yet.</p>
          ) : (
            demographics.topCities.map((c) => (
              <div key={c.name} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#1A1612]">{c.name}</span>
                  <span className="text-[#57534E] tabular-nums">{c.pct}%</span>
                </div>
                <div className="h-2 rounded-full bg-[#FAF7F2] overflow-hidden">
                  <div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.max(2, c.pct)}%` }} />
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
