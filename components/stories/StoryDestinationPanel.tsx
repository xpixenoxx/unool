'use client';

import React from 'react';
import { AlertTriangle, CheckCircle2, Download, ExternalLink, Globe, Info, Instagram, RefreshCw } from 'lucide-react';
import type { SelectedDestination, StoryDestination } from '@/lib/stories/schemas';
import type { DestinationValidationResult } from '@/lib/stories/capabilities';

export interface StoryMetaAccount {
  id: string;
  platform: string;
  username?: string;
  displayName?: string;
  status: string;
  authMethod?: string;
  accountType?: string;
  pageId?: string;
  pageName?: string;
  scopes?: string[];
}

interface StoryDestinationPanelProps {
  accounts: StoryMetaAccount[];
  selectedDestinations: SelectedDestination[];
  onChangeDestinations: (next: SelectedDestination[]) => void;
  validationResults: DestinationValidationResult[];
  validating: boolean;
  onValidate: () => void;
  onPublishValidOnly?: (destination: StoryDestination) => void;
  onOpenManualKit: () => void;
}

function formatAccountType(raw?: string): string {
  if (!raw) return '';
  const upper = raw.toUpperCase();
  if (upper === 'MEDIA_CREATOR' || upper === 'CREATOR') return 'Creator';
  if (upper === 'BUSINESS') return 'Business';
  if (upper === 'PERSONAL') return 'Personal';
  return raw.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export function StoryDestinationPanel({
  accounts,
  selectedDestinations,
  onChangeDestinations,
  validationResults,
  validating,
  onValidate,
  onPublishValidOnly,
  onOpenManualKit,
}: StoryDestinationPanelProps) {
  const igAccounts = accounts.filter((a) => a.platform === 'instagram' && a.status === 'connected');
  const fbAccounts = accounts.filter((a) => a.platform === 'facebook' && a.status === 'connected');

  const isSelected = (dest: StoryDestination) =>
    selectedDestinations.some((d) => d.destination === dest);

  const toggleDestination = (dest: StoryDestination) => {
    if (isSelected(dest)) {
      onChangeDestinations(selectedDestinations.filter((d) => d.destination !== dest));
    } else {
      const pool = dest === 'instagram_story' ? igAccounts : fbAccounts;
      const acct = pool[0];
      onChangeDestinations([
        ...selectedDestinations,
        {
          destination: dest,
          platformConnectionId: acct?.id ?? null,
          accountLabel:
            dest === 'instagram_story'
              ? acct?.username
                ? `@${acct.username}`
                : 'Instagram'
              : acct?.pageName || acct?.displayName || 'Facebook Page',
          pageId: acct?.pageId,
        },
      ]);
    }
  };

  const updateAccount = (dest: StoryDestination, connectionId: string) => {
    const pool = dest === 'instagram_story' ? igAccounts : fbAccounts;
    const acct = pool.find((a) => a.id === connectionId);
    onChangeDestinations(
      selectedDestinations.map((d) =>
        d.destination === dest
          ? {
              ...d,
              platformConnectionId: connectionId,
              accountLabel:
                dest === 'instagram_story'
                  ? acct?.username
                    ? `@${acct.username}`
                    : 'Instagram'
                  : acct?.pageName || acct?.displayName || 'Facebook Page',
              pageId: acct?.pageId,
            }
          : d
      )
    );
  };

  const getValidation = (dest: StoryDestination) =>
    validationResults.find((v) => v.destination === dest);

  const eligibleCount = validationResults.filter((v) => v.eligible).length;
  const ineligibleCount = validationResults.filter((v) => !v.eligible).length;

  return (
    <div className="rounded-2xl border border-[#E6DDD0] bg-[#FFFDF9] p-4 space-y-3.5 shadow-[0_2px_10px_rgba(35,28,22,0.03)]">
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="block text-[9px] font-bold uppercase tracking-wider text-[#9A8C7E]">
            Publishing
          </span>
          <h3 className="text-sm font-bold text-[#231C16] leading-tight">Destinations</h3>
          <p className="text-[11px] text-[#7A6B60] mt-0.5 leading-snug">
            Create once, publish independently to Instagram &amp; Facebook Stories.
          </p>
        </div>
        <button
          type="button"
          onClick={onValidate}
          disabled={validating || selectedDestinations.length === 0}
          className="inline-flex items-center gap-1 rounded-xl border border-[#E2D8C8] bg-[#FAF6F0] px-2.5 py-1.5 text-[11px] font-semibold text-[#3D2B1F] hover:bg-[#F1E8DA] disabled:opacity-45 transition-colors cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${validating ? 'animate-spin' : ''}`} />
          <span>Validate</span>
        </button>
      </div>

      <div className="space-y-2.5">
        {/* Instagram Story */}
        <div
          className={`rounded-xl border p-3 transition-all ${
            isSelected('instagram_story')
              ? 'border-[#C8613D] bg-gradient-to-br from-[#FFF9F6] to-[#FAF3ED] shadow-xs'
              : 'border-[#E6DDD0] bg-white hover:border-[#D5C7B5]'
          }`}
        >
          <label className="flex items-center gap-2.5 cursor-pointer select-none">
            <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white flex items-center justify-center shrink-0 shadow-xs">
              <Instagram className="w-4 h-4" />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-[#231C16]">Instagram Story</div>
              <div className="text-[10px] text-[#7A6B60] truncate">
                {igAccounts.length > 0
                  ? `${igAccounts.length} connected account${igAccounts.length === 1 ? '' : 's'}`
                  : 'Not connected — connect in Channels'}
              </div>
            </div>
            <span className="relative inline-flex items-center shrink-0">
              <input
                type="checkbox"
                checked={isSelected('instagram_story')}
                onChange={() => toggleDestination('instagram_story')}
                className="sr-only peer"
                aria-label="Toggle Instagram Story destination"
              />
              <span className="w-8 h-4.5 h-[18px] rounded-full bg-[#DDD2C0] peer-checked:bg-[#C8613D] transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:w-[14px] after:h-[14px] after:rounded-full after:bg-white after:shadow-xs after:transition-transform peer-checked:after:translate-x-[14px]" />
            </span>
          </label>

          {isSelected('instagram_story') && igAccounts.length > 0 && (
            <select
              value={
                selectedDestinations.find((d) => d.destination === 'instagram_story')
                  ?.platformConnectionId || ''
              }
              onChange={(e) => updateAccount('instagram_story', e.target.value)}
              className="mt-2.5 w-full rounded-lg border border-[#E2D8C8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#231C16] focus:outline-none focus:border-[#C8613D] cursor-pointer"
            >
              {igAccounts.map((a) => {
                const roleLabel = formatAccountType(a.accountType);
                return (
                  <option key={a.id} value={a.id}>
                    @{a.username || a.displayName || a.id.slice(0, 6)}
                    {roleLabel ? ` · ${roleLabel}` : ''}
                  </option>
                );
              })}
            </select>
          )}
        </div>

        {/* Facebook Story */}
        <div
          className={`rounded-xl border p-3 transition-all ${
            isSelected('facebook_story')
              ? 'border-[#C8613D] bg-gradient-to-br from-[#FFF9F6] to-[#FAF3ED] shadow-xs'
              : 'border-[#E6DDD0] bg-white hover:border-[#D5C7B5]'
          }`}
        >
          <label className="flex items-center gap-2.5 cursor-pointer select-none">
            <span className="w-8 h-8 rounded-xl bg-[#1877F2] text-white flex items-center justify-center shrink-0 shadow-xs">
              <Globe className="w-4 h-4" />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-[#231C16]">Facebook Page Story</div>
              <div className="text-[10px] text-[#7A6B60] truncate">
                {fbAccounts.length > 0
                  ? `${fbAccounts.length} connected Page${fbAccounts.length === 1 ? '' : 's'}`
                  : 'Not connected — connect in Channels'}
              </div>
            </div>
            <span className="relative inline-flex items-center shrink-0">
              <input
                type="checkbox"
                checked={isSelected('facebook_story')}
                onChange={() => toggleDestination('facebook_story')}
                className="sr-only peer"
                aria-label="Toggle Facebook Page Story destination"
              />
              <span className="w-8 h-[18px] rounded-full bg-[#DDD2C0] peer-checked:bg-[#C8613D] transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:w-[14px] after:h-[14px] after:rounded-full after:bg-white after:shadow-xs after:transition-transform peer-checked:after:translate-x-[14px]" />
            </span>
          </label>

          {isSelected('facebook_story') && fbAccounts.length > 0 && (
            <select
              value={
                selectedDestinations.find((d) => d.destination === 'facebook_story')
                  ?.platformConnectionId || ''
              }
              onChange={(e) => updateAccount('facebook_story', e.target.value)}
              className="mt-2.5 w-full rounded-lg border border-[#E2D8C8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#231C16] focus:outline-none focus:border-[#C8613D] cursor-pointer"
            >
              {fbAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.pageName || a.displayName || a.username || 'Facebook Page'}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Independent Validation Results */}
      {validationResults.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-[#ECE4D8]">
          {validationResults.map((res) => (
            <div
              key={res.destination}
              className={`rounded-xl border p-2.5 text-[11px] space-y-1 ${
                res.eligible
                  ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
                  : 'bg-red-50/80 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className="inline-flex items-center gap-1">
                  {res.eligible ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                  )}
                  {res.destination === 'instagram_story' ? 'Instagram Story' : 'Facebook Story'}
                </span>
                {res.eligible && ineligibleCount > 0 && eligibleCount > 0 && onPublishValidOnly && (
                  <button
                    type="button"
                    onClick={() => onPublishValidOnly(res.destination)}
                    className="rounded-lg bg-emerald-700 text-white px-2 py-0.5 text-[10px] font-bold hover:bg-emerald-800 cursor-pointer"
                  >
                    Publish here only
                  </button>
                )}
              </div>
              {res.issues.map((i, idx) => (
                <p key={idx} className="text-[10px] leading-snug">
                  • {i.message}
                </p>
              ))}
              {res.warnings.map((w, idx) => (
                <p key={`w-${idx}`} className="text-[10px] text-amber-800 leading-snug flex items-start gap-1">
                  <Info className="w-3 h-3 shrink-0 mt-0.5" />
                  <span>{w.message}</span>
                </p>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Manual publishing fallback */}
      <div className="pt-2.5 border-t border-[#ECE4D8] flex items-center justify-between gap-2">
        <a
          href="/dashboard/channels"
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C8613D] hover:underline"
        >
          <span>Manage channels</span>
          <ExternalLink className="w-3 h-3" />
        </a>
        <button
          type="button"
          onClick={onOpenManualKit}
          className="inline-flex items-center gap-1 rounded-lg bg-[#FAF6F0] border border-[#E6DDD0] px-2.5 py-1 text-[11px] font-semibold text-[#3D2B1F] hover:border-[#C8613D]/50 hover:text-[#C8613D] transition-colors cursor-pointer"
        >
          <Download className="w-3 h-3" />
          <span>Manual Kit</span>
        </button>
      </div>
    </div>
  );
}
