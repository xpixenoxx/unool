'use client';

import React from 'react';
import { AlertTriangle, CheckCircle2, Download, ExternalLink, Info, RefreshCw } from 'lucide-react';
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
    <div className="rounded-2xl border border-[#E5DFD5] bg-[#FFFDF9] p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#231C16]">Destinations</h3>
          <p className="text-[11px] text-[#7A6B60]">
            Create once, publish independently to Instagram &amp; Facebook Stories.
          </p>
        </div>
        <button
          type="button"
          onClick={onValidate}
          disabled={validating || selectedDestinations.length === 0}
          className="inline-flex items-center gap-1 rounded-lg border border-[#DDD2C0] bg-[#FAF7F2] px-2.5 py-1 text-[11px] font-semibold text-[#3D2B1F] hover:bg-[#F3EAD9] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${validating ? 'animate-spin' : ''}`} />
          <span>Validate</span>
        </button>
      </div>

      <div className="space-y-2">
        {/* Instagram Story */}
        <div
          className={`rounded-xl border p-3 transition-colors ${
            isSelected('instagram_story')
              ? 'border-[#C8613D] bg-[#FAF7F2]'
              : 'border-[#E5DFD5] bg-white'
          }`}
        >
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={isSelected('instagram_story')}
              onChange={() => toggleDestination('instagram_story')}
              className="accent-[#C8613D] w-4 h-4"
            />
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-[#231C16]">Instagram Story</div>
              <div className="text-[10px] text-[#7A6B60]">
                {igAccounts.length > 0
                  ? `${igAccounts.length} connected account(s)`
                  : 'Not connected — connect in Channels'}
              </div>
            </div>
          </label>

          {isSelected('instagram_story') && igAccounts.length > 0 && (
            <select
              value={
                selectedDestinations.find((d) => d.destination === 'instagram_story')
                  ?.platformConnectionId || ''
              }
              onChange={(e) => updateAccount('instagram_story', e.target.value)}
              className="mt-2 w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
            >
              {igAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.username || a.displayName || a.id.slice(0, 6)}
                  {a.accountType ? ` (${a.accountType})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Facebook Story */}
        <div
          className={`rounded-xl border p-3 transition-colors ${
            isSelected('facebook_story')
              ? 'border-[#C8613D] bg-[#FAF7F2]'
              : 'border-[#E5DFD5] bg-white'
          }`}
        >
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={isSelected('facebook_story')}
              onChange={() => toggleDestination('facebook_story')}
              className="accent-[#C8613D] w-4 h-4"
            />
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-[#231C16]">Facebook Page Story</div>
              <div className="text-[10px] text-[#7A6B60]">
                {fbAccounts.length > 0
                  ? `${fbAccounts.length} connected Page account(s)`
                  : 'Not connected — connect in Channels'}
              </div>
            </div>
          </label>

          {isSelected('facebook_story') && fbAccounts.length > 0 && (
            <select
              value={
                selectedDestinations.find((d) => d.destination === 'facebook_story')
                  ?.platformConnectionId || ''
              }
              onChange={(e) => updateAccount('facebook_story', e.target.value)}
              className="mt-2 w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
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
        <div className="space-y-2 pt-2 border-t border-[#E8E0D4]">
          {validationResults.map((res) => (
            <div
              key={res.destination}
              className={`rounded-lg border p-2.5 text-[11px] space-y-1 ${
                res.eligible
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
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
                    className="rounded bg-emerald-700 text-white px-2 py-0.5 text-[10px] font-bold hover:bg-emerald-800 cursor-pointer"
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
      <div className="pt-2 border-t border-[#E8E0D4] flex items-center justify-between gap-2">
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
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#3D2B1F] hover:text-[#C8613D] cursor-pointer"
        >
          <Download className="w-3 h-3" />
          <span>Manual Kit</span>
        </button>
      </div>
    </div>
  );
}
