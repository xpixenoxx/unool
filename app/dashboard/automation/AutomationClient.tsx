'use client';

import { useState, useEffect, useCallback, useRef, Fragment } from 'react';
import { useRouter } from 'next/navigation';
import { useUserContext } from '@/lib/hooks/use-user-context';
import { useFeatureFlags } from '@/lib/hooks/use-feature-flags';
import { UnoolSelect } from '@/components/ui/unool-select';
import FacebookAutomationClient from './FacebookAutomationClient';
import ThreadsAutomationClient from './ThreadsAutomationClient';
import DiscordStreamsClient from './DiscordStreamsClient';
import BrandMaterialsSection from './BrandMaterialsSection';
import CampaignsAndLeadsPanel from './CampaignsAndLeadsPanel';
import './automation.css';
import { StoryReactionsPanel } from './StoryReactionsPanel';
import { PostContextPanel } from './PostContextPanel';
import { AutomationPostScopeCard } from './AutomationPostScopeCard';
import { CustomCommentTemplatesControl } from './CustomCommentTemplatesControl';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';
import { FeatureDiscoveryCallout, useFeatureHint, useFeatureHintStatus } from './FeatureDiscoveryCallout';
import type { AutomationConfig, CommentLog, FlaggedComment, SimulateResult } from './types';

// ─── Semantic Style Tokens (Light Premium Biscuit & Champagne) ───────────────

const CLASSIFICATION_STYLES: Record<string, { bg: string; text: string; dot: string; border: string; label: string }> = {
  positive: { bg: '#ECFDF5', text: '#047857', dot: '#10B981', border: '#A7F3D0', label: 'Positive / Praise' },
  question: { bg: '#EFF6FF', text: '#1D4ED8', dot: '#3B82F6', border: '#BFDBFE', label: 'Audience Question' },
  link_request: { bg: '#F5F3FF', text: '#6D28D9', dot: '#8B5CF6', border: '#DDD6FE', label: 'Resource / Link Ask' },
  purchase_intent: { bg: '#FEF3C7', text: '#B45309', dot: '#F59E0B', border: '#FDE68A', label: 'High Intent / Buyer' },
  negative: { bg: '#FEF2F2', text: '#B91C1C', dot: '#EF4444', border: '#FECACA', label: 'Negative Sentiment' },
  spam: { bg: '#F1F5F9', text: '#475569', dot: '#94A3B8', border: '#CBD5E1', label: 'Spam / Automated' },
  harmful: { bg: '#FFF1F2', text: '#BE123C', dot: '#F43F5E', border: '#FECDD3', label: 'Harmful / Moderation' },
  unrelated: { bg: '#F8FAFC', text: '#64748B', dot: '#94A3B8', border: '#E2E8F0', label: 'General Conversation' },
  support: { bg: '#FFFBEB', text: '#92400E', dot: '#D97706', border: '#FDE68A', label: 'Support Request' },
};

const LEAD_SCORES: Record<number, { label: string; text: string; bg: string; border: string }> = {
  0: { label: 'Casual Viewer', text: '#64748B', bg: '#F1F5F9', border: '#CBD5E1' },
  1: { label: 'Engaged Prospect', text: '#1D4ED8', bg: '#EFF6FF', border: '#BFDBFE' },
  2: { label: 'Hot Lead', text: '#B45309', bg: '#FEF3C7', border: '#FDE68A' },
  3: { label: 'Ready to Transact', text: '#047857', bg: '#ECFDF5', border: '#A7F3D0' },
};

const COMMENT_PRESETS = [
  { label: 'Resource Link Request', text: 'Where can I get this template? Can you send me the download link?', caption: 'New enterprise workflow template just launched for engineering teams.' },
  { label: 'Commercial Intent', text: 'How much does this cost per seat? I need this implemented by next week!', caption: 'Pricing, packages, and SLA tiers for our automation engine.' },
  { label: 'Genuine Praise', text: 'This system completely transformed our creator workflow. Incredible build!', caption: 'Behind the scenes of how we scaled async publishing.' },
  { label: 'Technical Inquiry', text: 'Does this support Supabase webhooks and multi-account dispatch?', caption: 'Architecture breakdown of our high-concurrency event system.' },
  { label: 'Customer Complaint', text: 'Payment went through but my access key was not delivered. Need help ASAP.', caption: 'Weekly platform changelog and status note.' },
  { label: 'Spam Comment', text: 'Earn $5000 a day using this secret trading bot! Send DM to start.', caption: 'Community announcements and upcoming live sessions.' },
  { label: 'Telugu Script', text: 'ఈ డ్రెస్ చాలా బాగుంది. Price ఎంత?', caption: 'New festive dress collection — price ₹1,499 with free delivery.' },
  { label: 'Romanized Telugu', text: 'Naku ee product price entha?', caption: 'Featured product price ₹999. DM or comment for order link.' },
  { label: 'Hinglish', text: 'Bahut sundar hai! Price kya hai?', caption: 'New festive dress collection — price ₹1,499.' },
];

const DM_PRESETS = [
  { label: 'Pricing & Access', text: 'Hello! Could you share the current pricing tiers and if you offer team onboarding?' },
  { label: 'Story Resource Ask', text: 'Hey! Dropping in from your story—can you send the automation cheatsheet link?' },
  { label: 'Partnership Offer', text: 'Hi team, love the software. Would you be open to an integration partner call?' },
  { label: 'Escalation Issue', text: 'My webhook stopped receiving Instagram events 2 hours ago. Can someone review this?' },
  { label: 'Telugu Native DM', text: 'నాకు ఈ ప్రొడక్ట్ ధర ఎంత?' },
  { label: 'Telugu-English DM', text: 'Ee product delivery ki enni days paduthayi?' },
  { label: 'Hinglish DM', text: 'Mera order abhi tak deliver nahi hua.' },
];

// ─── Custom Stylesheet: Light Luxury Biscuit System ──────────────────────────

import { registerClientCacheReset } from '@/lib/utils/clientCache';

// In-memory module cache for instant (0ms) revisits across sidebar navigation
let memoryAutomationConfig: AutomationConfig | null = null;
let memoryIgConnection: { status: 'connected' | 'not_connected' | 'expired'; username?: string } | null = null;
registerClientCacheReset(() => {
  memoryAutomationConfig = null;
  memoryIgConnection = null;
});

const POPULAR_TIMEZONE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'Asia/Kolkata', label: 'Asia/Kolkata (India — IST, UTC+05:30)' },
  { value: 'UTC', label: 'UTC (Coordinated Universal Time)' },
  { value: 'America/New_York', label: 'America/New_York (US Eastern)' },
  { value: 'America/Chicago', label: 'America/Chicago (US Central)' },
  { value: 'America/Denver', label: 'America/Denver (US Mountain)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (US Pacific)' },
  { value: 'America/Toronto', label: 'America/Toronto (Canada Eastern)' },
  { value: 'America/Sao_Paulo', label: 'America/Sao_Paulo (Brazil)' },
  { value: 'Europe/London', label: 'Europe/London (UK)' },
  { value: 'Europe/Paris', label: 'Europe/Paris (Central Europe)' },
  { value: 'Europe/Berlin', label: 'Europe/Berlin (Germany)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai (UAE, UTC+04:00)' },
  { value: 'Asia/Karachi', label: 'Asia/Karachi (Pakistan, UTC+05:00)' },
  { value: 'Asia/Dhaka', label: 'Asia/Dhaka (Bangladesh, UTC+06:00)' },
  { value: 'Asia/Bangkok', label: 'Asia/Bangkok (Thailand, UTC+07:00)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (Singapore, UTC+08:00)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (Japan, UTC+09:00)' },
  { value: 'Asia/Seoul', label: 'Asia/Seoul (South Korea, UTC+09:00)' },
  { value: 'Australia/Sydney', label: 'Australia/Sydney (Australia Eastern)' },
  { value: 'Pacific/Auckland', label: 'Pacific/Auckland (New Zealand)' },
];

const POPULAR_TIMEZONE_SET = new Set(POPULAR_TIMEZONE_OPTIONS.map((tz) => tz.value));

function getAllOtherIanaTimezones(): string[] {
  try {
    const intlWithSupported = Intl as unknown as {
      supportedValuesOf?: (key: string) => string[];
    };
    const all = intlWithSupported.supportedValuesOf?.('timeZone') || [];
    return all
      .filter((tz) => tz && tz !== 'UTC' && !POPULAR_TIMEZONE_SET.has(tz))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function AutomationClient({
  workspaceId: initialWorkspaceId,
  userId: initialUserId,
}: {
  workspaceId: string | null;
  userId?: string;
}) {
  const userCtx = useUserContext();
  const workspaceId = initialWorkspaceId || userCtx?.workspace?.id || null;
  const userId = initialUserId || userCtx?.user?.id || '';
  const { flags: featureFlags } = useFeatureFlags();
  const router = useRouter();

  useEffect(() => {
    if (!featureFlags.automationEnabled) {
      router.replace('/dashboard');
    }
  }, [featureFlags.automationEnabled, router]);

  const [platform, setPlatform] = useState<'instagram' | 'facebook' | 'threads' | 'discord'>('instagram');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const p = params.get('platform');
      if (p === 'instagram' || p === 'facebook' || p === 'threads' || p === 'discord') {
        setPlatform(p);
      }
      const t = params.get('tab');
      if (t === 'dms') {
        setActiveTab('feed');
        setLedgerType('dms');
      } else if (t === 'leads') {
        setActiveTab('campaigns');
        setCampaignsSubView('leads');
      } else if (t === 'campaigns') {
        setActiveTab('campaigns');
        setCampaignsSubView(params.get('view') === 'leads' ? 'leads' : 'campaigns');
      } else if (t && ['control', 'materials', 'simulator', 'feed', 'inbox', 'stories'].includes(t)) {
        setActiveTab(t as AutomationTabId);
      }
    }
  }, []);

  const handlePlatformChange = (p: 'instagram' | 'facebook' | 'threads' | 'discord') => {
    setPlatform(p);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('platform', p);
      window.history.replaceState({}, '', url.toString());
    }
  };

  type AutomationTabId = 'control' | 'campaigns' | 'materials' | 'simulator' | 'feed' | 'inbox' | 'stories';
  const handleTabChange = (tabId: AutomationTabId) => {
    setActiveTab(tabId);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', tabId);
      if (tabId !== 'campaigns') {
        url.searchParams.delete('view');
      }
      window.history.replaceState({}, '', url.toString());
    }
  };

  const [activeTab, setActiveTab] = useState<AutomationTabId>('control');
  const [campaignsSubView, setCampaignsSubView] = useState<'campaigns' | 'leads'>('campaigns');
  const [engineArea, setEngineArea] = useState<'comments' | 'dms' | 'ai'>('comments');
  const engineTabsRef = useRef<HTMLDivElement | null>(null);
  const commentsSectionRef = useRef<HTMLDivElement | null>(null);
  const dmsSectionRef = useRef<HTMLDivElement | null>(null);
  const aiSectionRef = useRef<HTMLDivElement | null>(null);
  const pendingEngineScrollRef = useRef<'comments' | 'dms' | 'ai' | null>(null);
  const navClickLockUntilRef = useRef(0);
  const [config, setConfig] = useState<AutomationConfig | null>(() => memoryAutomationConfig);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [loading, setLoading] = useState(() => !memoryAutomationConfig);
  const latestConfigRef = useRef<AutomationConfig | null>(memoryAutomationConfig);
  const saveSeqRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [igConnection, setIgConnection] = useState<{ status: 'connected' | 'not_connected' | 'expired'; username?: string } | null>(() => memoryIgConnection);
  const [comments, setComments] = useState<CommentLog[]>([]);
  const [commentStats, setCommentStats] = useState<any>(null);
  const [ledgerType, setLedgerType] = useState<'all' | 'comments' | 'dms'>('all');
  const [ledgerPagination, setLedgerPagination] = useState<{ page: number; limit: number; total: number; totalPages: number } | null>(null);
  const [commentFilter, setCommentFilter] = useState('all');
  const [commentSearch, setCommentSearch] = useState('');
  const [commentPage, setCommentPage] = useState(1);
  const [feedLoading, setFeedLoading] = useState(false);
  const [storyEventCount, setStoryEventCount] = useState<number>(0);
  const [flagged, setFlagged] = useState<FlaggedComment[]>([]);
  const [statusFilter, setStatusFilter] = useState('pending');
  const [flaggedType, setFlaggedType] = useState<'all' | 'collabs' | 'dms' | 'stories' | 'comments'>('all');
  const [flaggedTypeCounts, setFlaggedTypeCounts] = useState<{
    all: number;
    collabs: number;
    dms: number;
    stories: number;
    comments: number;
  }>({
    all: 0,
    collabs: 0,
    dms: 0,
    stories: 0,
    comments: 0,
  });
  const [inboxLoading, setInboxLoading] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [editReplies, setEditReplies] = useState<Record<string, string>>({});
  const [editMode, setEditMode] = useState<Record<string, boolean>>({});
  const [simType, setSimType] = useState<'comment' | 'dm'>('comment');
  const [simComment, setSimComment] = useState('');
  const [simCaption, setSimCaption] = useState('');
  const [simPostContext, setSimPostContext] = useState('');
  const [simDmText, setSimDmText] = useState('');
  const [simResult, setSimResult] = useState<SimulateResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const powerHint = useFeatureHint(workspaceId, 'automation_power', Boolean(config?.enabled));
  const postContextStatus = useFeatureHintStatus(workspaceId, 'post_context');
  const followGateHint = useFeatureHint(workspaceId, 'force_follow_dm', Boolean(config?.requireFollowForDm));
  const dmFaqTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dmFaqHint = useFeatureHint(workspaceId, 'dm_faq', Boolean(config?.dmKnowledgeBase?.trim()));
  const triageHint = useFeatureHint(workspaceId, 'triage_queue', false);
  const intentLabHint = useFeatureHint(workspaceId, 'intent_lab', Boolean(simResult));
  const [syncingWebhook, setSyncingWebhook] = useState(false);
  const [syncingComments, setSyncingComments] = useState(false);
  const [sendingDigest, setSendingDigest] = useState(false);
  const [otherTimezones, setOtherTimezones] = useState<string[]>([]);

  useEffect(() => {
    setOtherTimezones(getAllOtherIanaTimezones());
  }, []);

  const getTimezoneSelectOptions = (selectedTz: string) => {
    const isKnown =
      POPULAR_TIMEZONE_SET.has(selectedTz) || otherTimezones.includes(selectedTz);
    return [
      ...(!isKnown && selectedTz ? [{ value: selectedTz, label: selectedTz }] : []),
      ...POPULAR_TIMEZONE_OPTIONS.map((tz) => ({
        value: tz.value,
        label: tz.label,
        group: 'Popular Timezones',
      })),
      ...otherTimezones.map((tz) => ({
        value: tz,
        label: tz,
        group: 'All Timezones (IANA)',
      })),
    ];
  };
  const [syncDiagnostics, setSyncDiagnostics] = useState<any[] | null>(null);
  const [metaWithheldInfo, setMetaWithheldInfo] = useState<{
    postsWithCommentsCount: number;
    mediaCount: number;
    diagnostics: any[];
  } | null>(null);
  const [showDiagnosticsDetail, setShowDiagnosticsDetail] = useState(false);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const sendDigestNow = async () => {
    if (!workspaceId || sendingDigest) return;
    setSendingDigest(true);
    try {
      const res = await fetch('/api/automation/digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.sent) {
        showToast(`Live 24h digest sent to ${data.recipientEmail}`, 'success');
      } else {
        showToast(data?.error || 'Failed to send digest email', 'error');
      }
    } catch {
      showToast('Network error sending digest email', 'error');
    } finally {
      setSendingDigest(false);
    }
  };

  const syncLiveComments = async () => {
    if (!workspaceId) return;
    setSyncingComments(true);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 55000);
    try {
      const res = await fetch('/api/instagram/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (data.ok) {
        if (data.diagnostics) {
          setSyncDiagnostics(data.diagnostics);
        }
        if (data.metaWithheld || (data.postsWithCommentsCount > 0 && data.totalCommentsExamined === 0)) {
          setMetaWithheldInfo({
            postsWithCommentsCount: data.postsWithCommentsCount,
            mediaCount: data.mediaCount,
            diagnostics: data.diagnostics || [],
          });
          showToast(`Audited ${data.mediaCount} posts (${data.postsWithCommentsCount} with comments). Meta withheld them — see Dev Mode guide below.`, 'error');
        } else {
          setMetaWithheldInfo(null);
          if (data.newCommentsProcessed > 0) {
            showToast(`Synced ${data.newCommentsProcessed} comment${data.newCommentsProcessed > 1 ? 's' : ''} (${data.repliesPosted} auto-replied)!`, 'success');
          } else if (data.totalCommentsExamined > 0) {
            showToast(`Audited ${data.totalCommentsExamined} comments across ${data.mediaCount || 0} posts — all up to date.`, 'success');
          } else if (data.mediaCount === 0) {
            showToast('No Instagram posts found for this account. Ensure account has published posts.', 'error');
          } else {
            showToast(`Audited ${data.mediaCount} post${data.mediaCount > 1 ? 's' : ''}. No comments found on Instagram.`, 'success');
          }
        }
      } else {
        showToast(data.message || data.error || 'Failed to sync comments', 'error');
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        showToast('Instagram sync timed out — refreshing ledger with any synced comments.', 'error');
      } else {
        showToast('Error syncing comments with Instagram', 'error');
      }
    } finally {
      clearTimeout(timeoutId);
      setSyncingComments(false);
      loadComments();
    }
  };

  const syncWebhook = async () => {
    if (!workspaceId) return;
    setSyncingWebhook(true);
    try {
      const res = await fetch('/api/instagram/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        showToast('Meta Graph API webhooks synchronized successfully');
      } else {
        showToast(data.error || 'Failed to sync webhook with Meta API', 'error');
      }
    } catch {
      showToast('Network error connecting to webhook endpoint', 'error');
    } finally {
      setSyncingWebhook(false);
    }
  };

  useEffect(() => {
    fetch('/api/platform/connections', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        const ig = data?.connections?.instagram || data?.instagram;
        if (ig) {
          memoryIgConnection = ig;
          setIgConnection(ig);
        }
      })
      .catch(() => { });
  }, []);

  useEffect(() => {
    if (!workspaceId) { setLoading(false); return; }
    fetch(`/api/instagram/automation?workspaceId=${workspaceId}`)
      .then(r => r.json())
      .then(data => {
        memoryAutomationConfig = data;
        setConfig(data);
        setLoading(false);
      })
      .catch(() => { setLoading(false); showToast('Failed to load automation config', 'error'); });
  }, [workspaceId]);

  const commentSearchRef = useRef(commentSearch);
  commentSearchRef.current = commentSearch;

  const loadComments = useCallback(async () => {
    if (!workspaceId) return;
    setFeedLoading(true);
    try {
      const params = new URLSearchParams({
        workspaceId,
        page: String(commentPage),
        limit: '25',
        classification: commentFilter,
        type: ledgerType,
      });
      const q = commentSearchRef.current.trim();
      if (q) {
        params.set('search', q);
      }
      const res = await fetch(`/api/instagram/comments?${params.toString()}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      setComments(data.comments || []);
      setCommentStats(data.stats || null);
      setLedgerPagination(data.pagination || null);
    } finally {
      setFeedLoading(false);
    }
  }, [workspaceId, commentPage, commentFilter, ledgerType]);

  const loadFlagged = useCallback(async () => {
    if (!workspaceId) return;
    setInboxLoading(true);
    try {
      const res = await fetch(
        `/api/instagram/flagged?workspaceId=${workspaceId}&status=${statusFilter}&type=${flaggedType}&limit=100`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      setFlagged(data.flagged || []);
      setPendingCount(data.statusCounts?.pending || 0);
      if (data.typeCounts) {
        setFlaggedTypeCounts({
          all: data.typeCounts.all || 0,
          collabs: data.typeCounts.collabs || 0,
          dms: data.typeCounts.dms || 0,
          stories: data.typeCounts.stories || 0,
          comments: data.typeCounts.comments || 0,
        });
      }
    } finally {
      setInboxLoading(false);
    }
  }, [workspaceId, statusFilter, flaggedType]);

  const loadCommentsRef = useRef(loadComments);
  const loadFlaggedRef = useRef(loadFlagged);
  loadCommentsRef.current = loadComments;
  loadFlaggedRef.current = loadFlagged;

  useEffect(() => { if (activeTab === 'feed') loadComments(); }, [activeTab, loadComments]);
  useEffect(() => {
    if (activeTab !== 'feed') return;
    const timer = setTimeout(() => {
      loadCommentsRef.current();
    }, 250);
    return () => clearTimeout(timer);
  }, [commentSearch, activeTab]);
  useEffect(() => { if (activeTab === 'inbox') loadFlagged(); }, [activeTab, loadFlagged]);

  useEffect(() => {
    if (!workspaceId) return;
    let channel: any = null;
    (async () => {
      try {
        const { getSupabaseBrowserClient } = await import('@/lib/supabase/browser');
        const supabase = getSupabaseBrowserClient();
        channel = supabase.channel(`signaldm-live-${workspaceId}`)
          .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'instagram_comment_logs', filter: `workspace_id=eq.${workspaceId}` }, () => { loadCommentsRef.current(); })
          .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'instagram_flagged_comments', filter: `workspace_id=eq.${workspaceId}` }, () => { loadFlaggedRef.current(); })
          .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'instagram_dm_logs', filter: `workspace_id=eq.${workspaceId}` }, () => { loadCommentsRef.current(); })
          .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'instagram_flagged_dms', filter: `workspace_id=eq.${workspaceId}` }, () => { loadFlaggedRef.current(); })
          .subscribe((status: string) => { if (status === 'SUBSCRIBED') console.log('[SignalDM] Realtime connected'); });
      } catch (err) {
        console.warn('[SignalDM] Realtime subscription notice', err);
      }
    })();
    return () => {
      if (channel) {
        import('@/lib/supabase/browser').then(({ getSupabaseBrowserClient }) => {
          getSupabaseBrowserClient().removeChannel(channel!);
        }).catch(() => { });
      }
    };
  }, [workspaceId]);

  useEffect(() => {
    latestConfigRef.current = config;
  }, [config]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (savedResetTimerRef.current) clearTimeout(savedResetTimerRef.current);
    };
  }, []);

  const scrollToEngineArea = useCallback((area: 'comments' | 'dms' | 'ai') => {
    setEngineArea(area);
    requestAnimationFrame(() => {
      engineTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, []);

  useEffect(() => {
    if (activeTab !== 'control' || !pendingEngineScrollRef.current) return;
    const area = pendingEngineScrollRef.current;
    pendingEngineScrollRef.current = null;
    const raf = requestAnimationFrame(() => {
      scrollToEngineArea(area);
    });
    return () => cancelAnimationFrame(raf);
  }, [activeTab, config, scrollToEngineArea]);

  const persistConfig = useCallback(
    async (
      nextConfig: AutomationConfig,
      opts?: { silent?: boolean; previousConfig?: AutomationConfig }
    ) => {
      if (!workspaceId) return;
      const seq = ++saveSeqRef.current;
      setSaveStatus('saving');
      if (!opts?.silent) setSaving(true);
      try {
        const res = await fetch('/api/instagram/automation', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, ...nextConfig }),
        });
        if (!res.ok) {
          let errMsg = 'Failed to save configuration';
          try {
            const errBody = await res.json();
            if (errBody?.error) errMsg = String(errBody.error);
          } catch {
            // keep default error message
          }
          if (seq === saveSeqRef.current) {
            if (opts?.previousConfig) {
              setConfig(opts.previousConfig);
              latestConfigRef.current = opts.previousConfig;
              memoryAutomationConfig = opts.previousConfig;
            }
            setSaveStatus('error');
            showToast(errMsg, 'error');
          }
          return;
        }
        if (seq === saveSeqRef.current) {
          memoryAutomationConfig = nextConfig;
          setSaveStatus('saved');
          if (savedResetTimerRef.current) clearTimeout(savedResetTimerRef.current);
          savedResetTimerRef.current = setTimeout(() => {
            setSaveStatus(prev => (prev === 'saved' ? 'idle' : prev));
          }, 2500);
          if (!opts?.silent) showToast('Automation settings saved successfully');
        }
      } catch {
        if (seq === saveSeqRef.current) {
          if (opts?.previousConfig) {
            setConfig(opts.previousConfig);
            latestConfigRef.current = opts.previousConfig;
            memoryAutomationConfig = opts.previousConfig;
          }
          setSaveStatus('error');
          showToast('Network error saving configuration', 'error');
        }
      } finally {
        if (!opts?.silent) setSaving(false);
      }
    },
    [workspaceId]
  );

  const flushPendingSave = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
      if (latestConfigRef.current) {
        void persistConfig(latestConfigRef.current, { silent: true });
      }
    }
  }, [persistConfig]);

  const saveConfig = async () => {
    if (!workspaceId || !latestConfigRef.current) return;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    await persistConfig(latestConfigRef.current, { silent: false });
  };

  const runSimulator = async () => {
    if (!workspaceId) return;
    const inputText = simType === 'comment' ? simComment : simDmText;
    if (!inputText.trim()) return;
    intentLabHint.complete();
    setSimLoading(true);
    setSimResult(null);
    try {
      const res = await fetch('/api/instagram/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          commentText: simType === 'comment' ? simComment : undefined,
          postCaption: simType === 'comment' ? simCaption : undefined,
          postContext: simType === 'comment' ? simPostContext : undefined,
          isDmSimulation: simType === 'dm',
          dmText: simType === 'dm' ? simDmText : undefined,
        }),
      });
      const data = await res.json();
      setSimResult(data);
    } finally {
      setSimLoading(false);
    }
  };

  const flaggedAction = async (id: string, action: 'approve' | 'reject' | 'reply', ownerReply?: string) => {
    if (!workspaceId) return;
    try {
      const res = await fetch(`/api/instagram/flagged/${id}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, action, ownerReply }),
      });
      if (res.ok) {
        triageHint.complete();
        showToast(action === 'reject' ? 'Dismissed item' : 'Response dispatched');
        loadFlagged();
      } else {
        const err = await res.json();
        showToast(err.error || 'Action failed', 'error');
      }
    } catch {
      showToast('Network error', 'error');
    }
  };

  const updateConfig = (
    patch: Partial<AutomationConfig>,
    mode: 'immediate' | 'debounced' | 'local' = 'local'
  ) => {
    const prev = latestConfigRef.current;
    if (!prev) return;
    const next: AutomationConfig = { ...prev, ...patch };
    latestConfigRef.current = next;
    memoryAutomationConfig = next;
    setConfig(next);

    if (mode === 'immediate') {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void persistConfig(next, { silent: true, previousConfig: prev });
    } else if (mode === 'debounced') {
      setSaveStatus('saving');
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (latestConfigRef.current) {
          void persistConfig(latestConfigRef.current, { silent: true });
        }
      }, 700);
    }
  };

  // ─── SVG Icons ──────────────────────────────────────────────────────────────
  const SvgSignal = () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
      <path d="M12 18a6 6 0 100-12 6 6 0 000 12z" stroke="#C4A265" strokeWidth="2" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" stroke="#C4A265" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
  const SvgGrid = () => (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="2" y="2" width="5" height="5" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="9" y="2" width="5" height="5" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="2" y="9" width="5" height="5" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="9" y="9" width="5" height="5" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
  const SvgPlay = () => (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path d="M4 3l9 5-9 5V3z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
  const SvgMessage = () => (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path d="M14 2.5H2A1.5 1.5 0 00.5 4v7A1.5 1.5 0 002 12.5h3v2.5l3.5-2.5H14a1.5 1.5 0 001.5-1.5V4A1.5 1.5 0 0014 2.5z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
  const SvgStar = () => (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path d="M8 1.5l2.2 4.5 4.8.7-3.5 3.4.8 4.9L8 12.7 3.7 15l.8-4.9-3.5-3.4 4.8-.7L8 1.5z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
  const SvgMail = () => (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
      <rect x="1.5" y="3" width="13" height="10" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2 4.5l6 4.5 6-4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
  const SvgRefresh = ({ spinning = false }: { spinning?: boolean }) => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={spinning ? 'animate-spin' : undefined}
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  );
  const SvgCheck = () => (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path d="M2.5 8.5l4 4 7-8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );

  if (!featureFlags.automationEnabled) {
    return null;
  }

  if (!workspaceId && userCtx?.loading) {
    return (
      <>

        <div className="un-root" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
          <div style={{ textAlign: 'center' }}>
            <div className="un-spinner" />
            <p style={{ color: '#8B7355', fontSize: 13, fontWeight: 500 }}>Connecting workspace session...</p>
          </div>
        </div>
      </>
    );
  }

  if (!workspaceId) {
    return (
      <>

        <div className="un-root">
          <div style={{ textAlign: 'center', padding: '90px 20px' }}>
            <div className="un-logo-jewel" style={{ margin: '0 auto 20px', width: 52, height: 52 }}><SvgSignal /></div>
            <h2 className="un-editorial-font" style={{ fontSize: 24, fontWeight: 700, color: '#3D2B1F', marginBottom: 8 }}>Workspace Required</h2>
            <p style={{ color: '#8B7355', fontSize: 13.5, marginBottom: 24, maxWidth: 360, margin: '0 auto 24px' }}>Please select or connect an active workspace to launch SignalDM automation.</p>
            <a href="/dashboard" className="un-btn un-btn-primary">Return to Overview</a>
          </div>
        </div>
      </>
    );
  }

  return (
    <>

      <div className="un-root">

        {/* ── Top Platform Navigation (Instagram vs Facebook vs Threads) ── */}
        <div className="un-platform-bar">
          <div className="un-platform-bar-inner">
            <button
              type="button"
              className={`un-platform-tab ${platform === 'instagram' ? 'active' : ''}`}
              onClick={() => handlePlatformChange('instagram')}
            >
              Instagram
            </button>
            <button
              type="button"
              className={`un-platform-tab ${platform === 'facebook' ? 'active' : ''}`}
              onClick={() => handlePlatformChange('facebook')}
            >
              Facebook
            </button>
            <button
              type="button"
              className={`un-platform-tab ${platform === 'threads' ? 'active' : ''}`}
              onClick={() => handlePlatformChange('threads')}
            >
              Threads
            </button>
            <button
              type="button"
              className={`un-platform-tab ${platform === 'discord' ? 'active' : ''}`}
              onClick={() => handlePlatformChange('discord')}
            >
              Discord
            </button>
          </div>
        </div>

        {platform === 'facebook' ? (
          <FacebookAutomationClient workspaceId={workspaceId} userId={userId} />
        ) : platform === 'threads' ? (
          <ThreadsAutomationClient workspaceId={workspaceId} userId={userId} />
        ) : platform === 'discord' ? (
          <DiscordStreamsClient workspaceId={workspaceId} userId={userId} />
        ) : (
          (loading || !config) ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
              <div style={{ textAlign: 'center' }}>
                <div className="un-spinner" />
                <p style={{ color: '#8B7355', fontSize: 13.5, fontWeight: 600 }}>Calibrating SignalDM Engine...</p>
              </div>
            </div>
          ) : (
            <>

              {/* ── Editorial Header ── */}
              <div className="un-header">
                <div className="un-header-max">
                  <div className="un-top-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                      <div className="un-logo-jewel"><SvgSignal /></div>
                      <div>
                        <div className="un-title un-editorial-font">SignalDM</div>
                        <div className="un-subtitle">Autonomous Instagram Inbound Engagement &amp; Routing Engine</div>
                      </div>
                    </div>

                    {/* Status Jewel & Connection Actions */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      {igConnection?.status === 'connected' ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '6px 14px', borderRadius: 20, background: '#ECFDF5', border: '1px solid #A7F3D0', fontSize: 12.5, fontWeight: 600, color: '#047857' }}>
                            <span className="un-pulse-dot" />
                            <span>@{igConnection.username || 'instagram'}</span>
                          </div>
                          <button
                            type="button"
                            onClick={syncWebhook}
                            disabled={syncingWebhook}
                            title={syncingWebhook ? 'Syncing Webhook...' : 'Sync Webhook'}
                            aria-label={syncingWebhook ? 'Syncing Webhook...' : 'Sync Webhook'}
                            className="un-btn un-btn-secondary"
                            style={{ padding: '7px', minWidth: 32, height: 32, justifyContent: 'center' }}
                          >
                            <svg
                              width="14"
                              height="14"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className={syncingWebhook ? 'animate-spin' : undefined}
                            >
                              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                              <polyline points="21 3 21 9 15 9" />
                            </svg>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* Tab Navigation (Accessible roving tablist) */}
                  <div
                    className="un-tabs-bar"
                    role="tablist"
                    aria-label="SignalDM Workspace Sections"
                    onKeyDown={(e) => {
                      const order: AutomationTabId[] = ['control', 'campaigns', 'materials', 'simulator', 'feed', 'inbox', 'stories'];
                      const idx = order.indexOf(activeTab);
                      if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        handleTabChange(order[(idx + 1) % order.length]);
                      } else if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        handleTabChange(order[(idx - 1 + order.length) % order.length]);
                      } else if (e.key === 'Home') {
                        e.preventDefault();
                        handleTabChange(order[0]);
                      } else if (e.key === 'End') {
                        e.preventDefault();
                        handleTabChange(order[order.length - 1]);
                      }
                    }}
                  >
                    {[
                      { id: 'control' as const, label: 'Engine Controls', icon: <SvgGrid /> },
                      { id: 'campaigns' as const, label: 'Campaigns & Leads', icon: <SvgSignal /> },
                      { id: 'materials' as const, label: 'Brand & Materials' },
                      { id: 'simulator' as const, label: 'Intent Lab', icon: <SvgPlay /> },
                      { id: 'feed' as const, label: 'Dispatch Ledger', icon: <SvgMessage />, badge: commentStats?.total },
                      { id: 'inbox' as const, label: 'Triage Queue', icon: <SvgStar />, badge: pendingCount || undefined },
                      { id: 'stories' as const, label: 'Story Reactions', badge: storyEventCount || undefined },
                    ].map(tab => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        id={`un-tab-${tab.id}`}
                        aria-selected={activeTab === tab.id}
                        tabIndex={activeTab === tab.id ? 0 : -1}
                        className={`un-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
                        onClick={(e) => {
                          handleTabChange(tab.id);
                          e.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
                        }}
                      >
                        {tab.icon}
                        <span>{tab.label}</span>
                        {tab.badge ? <span className="un-tab-badge">{tab.badge}</span> : null}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* ── Main Workspace Body ── */}
              <div className="un-body" role="tabpanel" aria-labelledby={`un-tab-${activeTab}`}>

                {/* ════ TAB 1: ENGINE CONTROLS ════ */}
                {activeTab === 'control' && (
                  <div className="ec-root">
                    {/* Instagram Offline Alert */}
                    {igConnection && igConnection.status !== 'connected' && (
                      <div style={{ background: '#FEF2F2', border: '1.5px solid #FECACA', borderRadius: 16, padding: '14px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
                        <div>
                          <div style={{ color: '#B91C1C', fontWeight: 700, fontSize: 13.5 }}>Instagram Account Not Linked</div>
                          <div style={{ color: '#7F1D1D', fontSize: 12.5, marginTop: 2 }}>Connect an Instagram Professional or Creator account to enable automatic replies.</div>
                        </div>
                        <a href={`/api/auth/platform/connect?platform=instagram&workspaceId=${workspaceId || ''}&userId=${userId || ''}`} className="un-btn un-btn-primary" style={{ fontSize: 12.5 }}>Connect Account</a>
                      </div>
                    )}

                    {/* Master Control Strip */}
                    <div style={{ position: 'relative' }}>
                      <div className="ec-hero">
                        <div className="ec-hero-main">
                          <div className="ec-hero-heading">
                            <span className={`un-hero-status-pill ${config.enabled ? 'un-hero-status-live' : 'un-hero-status-idle'}`}>
                              {config.enabled && <span className="un-pulse-dot" />}
                              {config.enabled ? 'Active' : 'Paused'}
                            </span>
                            <h3 className="ec-hero-title un-editorial-font">
                              Instagram Automation
                            </h3>
                          </div>
                          <p className="ec-hero-sub">
                            {config.enabled
                              ? 'Replying to comments and DMs automatically.'
                              : 'Paused — interactions are logged without auto-replying.'}
                          </p>
                          <div className="ec-pulse-chips">
                            <button
                              type="button"
                              className="ec-pulse-chip"
                              onClick={() => scrollToEngineArea('comments')}
                            >
                              <span className={`ec-pulse-dot ${config.enabled ? 'on' : ''}`} aria-hidden="true" />
                              <span>Comments: {config.customCommentRepliesEnabled ? 'Templates' : 'AI'}</span>
                            </button>
                            <button
                              type="button"
                              className="ec-pulse-chip"
                              onClick={() => scrollToEngineArea('dms')}
                            >
                              <span className={`ec-pulse-dot ${config.dmAutoReplyEnabled ? 'on' : ''}`} aria-hidden="true" />
                              <span>DMs: {config.dmAutoReplyEnabled ? 'On' : 'Off'}</span>
                            </button>
                            <button
                              type="button"
                              className="ec-pulse-chip"
                              onClick={() => scrollToEngineArea('ai')}
                            >
                              <span className="ec-pulse-dot accent" aria-hidden="true" />
                              <span>
                                Voice:{' '}
                                {!config.responseLanguage || config.responseLanguage === 'auto'
                                  ? 'Auto'
                                  : config.responseLanguage.toUpperCase()}
                              </span>
                            </button>
                          </div>
                        </div>

                        <div className="ec-hero-switch-wrap">
                          <span className="ec-hero-switch-label">
                            {config.enabled ? 'Engine On' : 'Engine Off'}
                          </span>
                          <label className="un-master-switch" title={config.enabled ? 'Click to pause automation' : 'Click to activate automation'}>
                            <input
                              type="checkbox"
                              aria-label="Toggle Instagram automation engine"
                              checked={config.enabled}
                              onChange={e => {
                                if (e.target.checked) powerHint.complete();
                                updateConfig({ enabled: e.target.checked }, 'immediate');
                              }}
                            />
                            <div className="un-master-track" />
                            <div className="un-master-thumb">
                              <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                                <path d="M7 1v5M3.5 3.5A5 5 0 1010.5 3.5" stroke={config.enabled ? '#C85A32' : '#A69279'} strokeWidth="2" strokeLinecap="round" />
                              </svg>
                            </div>
                          </label>
                        </div>
                      </div>

                      <FeatureDiscoveryCallout
                        visible={powerHint.visible && !config.enabled}
                        testId="hint-automation-power"
                        icon="bolt"
                        eyebrow="Wake Up Engine"
                        message="Flip the switch to catch comments & DMs automatically while you create."
                        pointer="top-right"
                        placement="below-right"
                        actionLabel="Turn On"
                        onAction={() => {
                          powerHint.complete();
                          updateConfig({ enabled: true }, 'immediate');
                        }}
                        onDismiss={powerHint.dismiss}
                        style={{ top: 'calc(100% - 10px)', right: 20 }}
                      />
                    </div>

                    {/* Post-Level Automation Scope (All Posts vs Selected Posts Only) — Kept Untouched */}
                    {workspaceId && (
                      <AutomationPostScopeCard
                        platform="instagram"
                        workspaceId={workspaceId}
                        postScope={config.postScope}
                        selectedPostIds={config.selectedPostIds}
                        disabled={saving}
                        onChange={({ postScope, selectedPostIds }) =>
                          updateConfig({ postScope, selectedPostIds }, 'immediate')
                        }
                      />
                    )}

                    {/* Post Knowledge Notes Dock */}
                    {workspaceId && (
                      <PostContextPanel
                        workspaceId={workspaceId}
                        onToast={showToast}
                        suppressHint={powerHint.visible && !config.enabled}
                      />
                    )}

                    {/* 3-Tab Segmented Workspace Switcher */}
                    <div
                      ref={engineTabsRef}
                      role="tablist"
                      aria-label="Engine Controls sections"
                      className="ec-tabs-bar"
                    >
                      {(
                        [
                          {
                            id: 'comments',
                            label: 'Comments',
                            badge: config.customCommentRepliesEnabled ? 'Templates' : 'AI',
                            tone: config.customCommentRepliesEnabled ? ('terracotta' as const) : ('neutral' as const),
                            icon: <SvgMessage />,
                          },
                          {
                            id: 'dms',
                            label: 'Direct Messages',
                            badge: config.dmAutoReplyEnabled ? 'On' : 'Off',
                            tone: config.dmAutoReplyEnabled ? ('green' as const) : ('neutral' as const),
                            icon: <SvgMail />,
                          },
                          {
                            id: 'ai',
                            label: 'AI & Voice',
                            badge:
                              !config.responseLanguage || config.responseLanguage === 'auto'
                                ? 'Auto'
                                : config.responseLanguage.toUpperCase(),
                            tone: 'terracotta' as const,
                            icon: (
                              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
                                <path d="M2 8h12M8 2c1.8 2 1.8 10 0 12M8 2c-1.8 2-1.8 10 0 12" stroke="currentColor" strokeWidth="1.3" />
                              </svg>
                            ),
                          },
                        ] as const
                      ).map((tab) => {
                        const isActive = engineArea === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            id={`ec-tab-${tab.id}`}
                            aria-selected={isActive}
                            aria-controls={`engine-area-${tab.id}`}
                            className={`ec-tab ${isActive ? 'active' : ''}`}
                            onClick={() => scrollToEngineArea(tab.id)}
                          >
                            <span className="ec-tab-left">
                              <span style={{ display: 'inline-flex', opacity: isActive ? 1 : 0.72, color: isActive ? '#C85A32' : 'inherit' }}>
                                {tab.icon}
                              </span>
                              <span className="ec-tab-label">{tab.label}</span>
                            </span>
                            <span className={`ec-tab-pill ${tab.tone}`}>{tab.badge}</span>
                          </button>
                        );
                      })}
                    </div>

                    {/* ── PANEL 1: COMMENTS ── */}
                    {engineArea === 'comments' && (
                      <div
                        id="engine-area-comments"
                        ref={commentsSectionRef}
                        role="tabpanel"
                        aria-labelledby="ec-tab-comments"
                        className="ec-bento"
                      >
                        <div className="ec-card">
                          <div className="ec-card-head">
                            <div>
                              <h4 className="ec-card-title un-editorial-font">Comment Rules</h4>
                              <p className="ec-card-sub">Keep public comments clean and engaging.</p>
                            </div>
                          </div>

                          <div className="ec-toggle-list">
                            {[
                              { key: 'flagNegative', label: 'Flag negative comments', desc: 'Hold harsh remarks for your review.' },
                              { key: 'flagSpam', label: 'Block spam & bots', desc: 'Filter suspicious links and promo bots.' },
                              { key: 'threadChainingEnabled', label: 'Keep replies conversational', desc: 'End replies naturally to invite follow-ups.' },
                            ].map(({ key, label, desc }) => (
                              <div className="ec-toggle-row" key={key}>
                                <div style={{ minWidth: 0 }}>
                                  <div className="ec-toggle-name">{label}</div>
                                  <div className="ec-toggle-desc">{desc}</div>
                                </div>
                                <label className="un-capsule-toggle color-gold">
                                  <input
                                    type="checkbox"
                                    checked={!!(config as any)[key]}
                                    onChange={e => updateConfig({ [key]: e.target.checked } as any, 'immediate')}
                                  />
                                  <div className="un-capsule-track" />
                                  <div className="un-capsule-thumb" />
                                </label>
                              </div>
                            ))}
                          </div>

                          <CustomCommentTemplatesControl
                            platform="instagram"
                            enabled={Boolean(config.customCommentRepliesEnabled)}
                            templates={config.customCommentReplyTemplates || []}
                            disabled={saving}
                            onSave={(next) => updateConfig(next, 'immediate')}
                          />
                        </div>

                        <div className="ec-card-tinted">
                          <div className="ec-card-head">
                            <div>
                              <h4 className="ec-card-title un-editorial-font">Reply Pacing</h4>
                              <p className="ec-card-sub">Control speed so replies feel natural.</p>
                            </div>
                          </div>

                          <div className="un-field">
                            <label className="un-label">Max replies per hour</label>
                            <div className="un-slider-container">
                              <input
                                type="range"
                                className="un-slider"
                                min={5}
                                max={60}
                                value={config.maxRepliesPerHour}
                                onChange={e => updateConfig({ maxRepliesPerHour: parseInt(e.target.value, 10) }, 'debounced')}
                                onMouseUp={flushPendingSave}
                                onTouchEnd={flushPendingSave}
                                onBlur={flushPendingSave}
                              />
                              <span className="un-slider-pill">{config.maxRepliesPerHour} / hr</span>
                            </div>
                          </div>

                          <div className="un-field" style={{ marginBottom: 0 }}>
                            <label className="un-label">Reply delay</label>
                            <div className="un-slider-container">
                              <input
                                type="range"
                                className="un-slider"
                                min={5}
                                max={60}
                                value={config.jitterMinSeconds}
                                onChange={e => {
                                  const nextMin = parseInt(e.target.value, 10);
                                  updateConfig(
                                    {
                                      jitterMinSeconds: nextMin,
                                      jitterMaxSeconds: Math.max(nextMin, config.jitterMaxSeconds ?? 120),
                                    },
                                    'debounced'
                                  );
                                }}
                                onMouseUp={flushPendingSave}
                                onTouchEnd={flushPendingSave}
                                onBlur={flushPendingSave}
                              />
                              <span className="un-slider-pill">{config.jitterMinSeconds}s</span>
                              <span style={{ color: '#A69279', fontWeight: 700 }}>–</span>
                              <input
                                type="range"
                                className="un-slider"
                                min={60}
                                max={300}
                                value={config.jitterMaxSeconds}
                                onChange={e => {
                                  const nextMax = parseInt(e.target.value, 10);
                                  updateConfig(
                                    {
                                      jitterMaxSeconds: Math.max(nextMax, config.jitterMinSeconds ?? 5),
                                    },
                                    'debounced'
                                  );
                                }}
                                onMouseUp={flushPendingSave}
                                onTouchEnd={flushPendingSave}
                                onBlur={flushPendingSave}
                              />
                              <span className="un-slider-pill">{config.jitterMaxSeconds}s</span>
                            </div>
                            <p className="ec-helper-note">
                              Adds a random pause before replying so timing feels human.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* ── PANEL 2: DIRECT MESSAGES ── */}
                    {engineArea === 'dms' && (
                      <div
                        id="engine-area-dms"
                        ref={dmsSectionRef}
                        role="tabpanel"
                        aria-labelledby="ec-tab-dms"
                        className="ec-bento"
                      >
                        <div className="ec-card">
                          <div className="ec-card-head">
                            <div>
                              <h4 className="ec-card-title un-editorial-font">DM Controls</h4>
                              <p className="ec-card-sub">Automate inbox replies and grow followers.</p>
                            </div>
                            <span className={`ec-tab-pill ${config.dmAutoReplyEnabled ? 'green' : 'neutral'}`}>
                              {config.dmAutoReplyEnabled ? 'Active' : 'Paused'}
                            </span>
                          </div>

                          <div className="ec-toggle-list">
                            <div className="ec-toggle-row">
                              <div style={{ minWidth: 0 }}>
                                <div className="ec-toggle-name">Auto-reply to DMs</div>
                                <div className="ec-toggle-desc">Answer incoming messages using your FAQs.</div>
                              </div>
                              <label className="un-capsule-toggle color-emerald">
                                <input
                                  type="checkbox"
                                  checked={config.dmAutoReplyEnabled}
                                  onChange={e => updateConfig({ dmAutoReplyEnabled: e.target.checked })}
                                />
                                <div className="un-capsule-track" />
                                <div className="un-capsule-thumb" />
                              </label>
                            </div>

                            <div className="ec-toggle-row">
                              <div style={{ minWidth: 0 }}>
                                <div className="ec-toggle-name">Flag tricky DMs for me</div>
                                <div className="ec-toggle-desc">Send important or sensitive messages to Triage.</div>
                              </div>
                              <label className="un-capsule-toggle color-gold">
                                <input
                                  type="checkbox"
                                  checked={config.dmEscalationEnabled}
                                  onChange={e => updateConfig({ dmEscalationEnabled: e.target.checked })}
                                />
                                <div className="un-capsule-track" />
                                <div className="un-capsule-thumb" />
                              </label>
                            </div>

                            <div className="ec-toggle-row">
                              <div style={{ minWidth: 0 }}>
                                <div className="ec-toggle-name">Transcribe voice notes</div>
                                <div className="ec-toggle-desc">Read Instagram audio DMs before replying.</div>
                              </div>
                              <label className="un-capsule-toggle color-gold">
                                <input
                                  type="checkbox"
                                  checked={Boolean(config.voiceNoteTranscriptionEnabled)}
                                  onChange={e => updateConfig({ voiceNoteTranscriptionEnabled: e.target.checked }, 'immediate')}
                                />
                                <div className="un-capsule-track" />
                                <div className="un-capsule-thumb" />
                              </label>
                            </div>
                          </div>

                          {/* Grouped Mutually Exclusive Follow Growth Controls */}
                          <div className="ec-group-box">
                            <div className="ec-group-label">Follow Growth (pick one)</div>

                            <div style={{ position: 'relative' }}>
                              <FeatureDiscoveryCallout
                                visible={followGateHint.visible && Boolean(config.enabled) && postContextStatus !== null}
                                testId="hint-force-follow-dm"
                                icon="lock"
                                eyebrow="Turn Comments Into Followers"
                                message={'Gate your link behind a live "I\'ve Followed!" check inside DM.'}
                                pointer="bottom-right"
                                placement="above-right"
                                onDismiss={followGateHint.dismiss}
                              />

                              <div className="ec-toggle-row" style={{ paddingTop: 4 }}>
                                <div style={{ minWidth: 0 }}>
                                  <div className="ec-toggle-name">Require follow for links</div>
                                  <div className="ec-toggle-desc">Check they follow before unlocking your link.</div>
                                </div>
                                <label className="un-capsule-toggle color-gold">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(config.requireFollowForDm)}
                                    onChange={e => {
                                      if (e.target.checked) followGateHint.complete();
                                      updateConfig({
                                        requireFollowForDm: e.target.checked,
                                        ...(e.target.checked ? { followReminderEnabled: false } : {}),
                                      });
                                    }}
                                  />
                                  <div className="un-capsule-track" />
                                  <div className="un-capsule-thumb" />
                                </label>
                              </div>
                            </div>

                            {config.requireFollowForDm && (
                              <div className="ec-expand-box">
                                <div className="un-field" style={{ marginBottom: 0 }}>
                                  <label className="un-label" style={{ marginBottom: 4 }}>Follow Prompt</label>
                                  <textarea
                                    className="un-input un-textarea"
                                    style={{ minHeight: 80 }}
                                    placeholder={"Hey @{username}! Before we unlock the good stuff, hit Follow on {author} and tap I've Followed! below."}
                                    value={config.followAskMessage || ''}
                                    onChange={e => updateConfig({ followAskMessage: e.target.value || null })}
                                  />
                                  <div className="ec-token-row">
                                    {['{username}', '{author}', '{brand}'].map(tok => (
                                      <span key={tok} className="ec-token-chip">{tok}</span>
                                    ))}
                                  </div>
                                </div>
                                <div className="un-field" style={{ marginBottom: 0 }}>
                                  <label className="un-label" style={{ marginBottom: 4 }}>Unlocked Message</label>
                                  <textarea
                                    className="un-input un-textarea"
                                    style={{ minHeight: 80 }}
                                    placeholder={"Thanks for the follow, @{username}! Here is your unlocked link:\n\n{link}"}
                                    value={config.followVerifiedMessage || ''}
                                    onChange={e => updateConfig({ followVerifiedMessage: e.target.value || null })}
                                  />
                                  <div className="ec-token-row">
                                    {['{username}', '{author}', '{brand}', '{link}'].map(tok => (
                                      <span key={tok} className="ec-token-chip">{tok}</span>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            )}

                            <div className="ec-toggle-row" style={{ borderBottom: 'none', paddingBottom: 2 }}>
                              <div style={{ minWidth: 0 }}>
                                <div className="ec-toggle-name">Soft follow reminder</div>
                                <div className="ec-toggle-desc">Send the link first, then gently invite them to follow.</div>
                              </div>
                              <label className="un-capsule-toggle color-gold">
                                <input
                                  type="checkbox"
                                  checked={Boolean(config.followReminderEnabled) && !Boolean(config.requireFollowForDm)}
                                  onChange={e => {
                                    updateConfig({
                                      followReminderEnabled: e.target.checked,
                                      ...(e.target.checked ? { requireFollowForDm: false } : {}),
                                    });
                                  }}
                                />
                                <div className="un-capsule-track" />
                                <div className="un-capsule-thumb" />
                              </label>
                            </div>

                            {config.followReminderEnabled && !config.requireFollowForDm && (
                              <div className="ec-expand-box" style={{ marginBottom: 2 }}>
                                <div className="un-field" style={{ marginBottom: 0 }}>
                                  <label className="un-label" style={{ marginBottom: 4 }}>Reminder Message (optional)</label>
                                  <textarea
                                    className="un-input un-textarea"
                                    style={{ minHeight: 74 }}
                                    placeholder={"Hope that helps! Follow @{author} so you don't miss the next drop."}
                                    value={config.followReminderMessage || ''}
                                    onChange={e => updateConfig({ followReminderMessage: e.target.value || null })}
                                  />
                                  <div className="ec-token-row">
                                    {['{username}', '{author}', '{brand}'].map(tok => (
                                      <span key={tok} className="ec-token-chip">{tok}</span>
                                    ))}
                                  </div>
                                  <p className="ec-helper-note" style={{ marginTop: 6, marginBottom: 0 }}>
                                    Shown at most once per 24h in direct DMs, and every time on comment-to-DM links.
                                  </p>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="ec-card-tinted">
                          <div className="ec-card-head">
                            <div>
                              <h4 className="ec-card-title un-editorial-font">DM Pacing &amp; Info</h4>
                              <p className="ec-card-sub">Teach AI how to greet and answer DMs.</p>
                            </div>
                          </div>

                          <div className="un-field">
                            <label className="un-label">Max DMs per hour</label>
                            <div className="un-slider-container">
                              <input
                                type="range"
                                className="un-slider"
                                min={5}
                                max={50}
                                value={config.dmMaxRepliesPerHour}
                                onChange={e => updateConfig({ dmMaxRepliesPerHour: parseInt(e.target.value) })}
                              />
                              <span className="un-slider-pill">{config.dmMaxRepliesPerHour} / hr</span>
                            </div>
                          </div>

                          <div className="un-field">
                            <label className="un-label">Welcome greeting</label>
                            <textarea
                              className="un-input un-textarea"
                              style={{ background: '#FFFFFF', minHeight: 78 }}
                              placeholder="Hello! Thanks for reaching out. How can I help today?"
                              value={config.dmWelcomeMessage || ''}
                              onChange={e => updateConfig({ dmWelcomeMessage: e.target.value || null })}
                            />
                          </div>

                          <div className="un-field" style={{ position: 'relative', marginBottom: 0 }}>
                            <FeatureDiscoveryCallout
                              visible={dmFaqHint.visible && !(powerHint.visible && !config.enabled)}
                              testId="hint-dm-faq"
                              icon="book"
                              eyebrow="Train Your DM Brain"
                              message="Add pricing, refund & offer FAQs so AI answers DMs accurately with zero guessing."
                              pointer="bottom-left"
                              placement="above-left"
                              actionLabel="Write"
                              onAction={() => {
                                dmFaqTextareaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                dmFaqTextareaRef.current?.focus();
                              }}
                              onDismiss={dmFaqHint.dismiss}
                            />
                            <label className="un-label">DM FAQs &amp; Info</label>
                            <textarea
                              ref={dmFaqTextareaRef}
                              className="un-input un-textarea"
                              style={{ minHeight: 118, background: '#FFFFFF' }}
                              placeholder={"Pricing, shipping, or offer facts:\n- Free shipping on orders over ₹999\n- 14-day easy returns"}
                              value={config.dmKnowledgeBase || ''}
                              onChange={e => {
                                if (e.target.value.trim().length > 0) dmFaqHint.complete();
                                updateConfig({ dmKnowledgeBase: e.target.value || null });
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {/* ── PANEL 3: AI & VOICE ── */}
                    {engineArea === 'ai' && (
                      <div
                        id="engine-area-ai"
                        ref={aiSectionRef}
                        role="tabpanel"
                        aria-labelledby="ec-tab-ai"
                        className="ec-bento"
                      >
                        <div className="ec-stack">
                          <div className="ec-card">
                            <div className="ec-card-head">
                              <div>
                                <h4 className="ec-card-title un-editorial-font">Language &amp; Tone</h4>
                                <p className="ec-card-sub">
                                  Auto-matches English &amp; 7 Indian languages in native or Romanized script.
                                </p>
                              </div>
                              <span className="ec-tab-pill terracotta">Natural Voice</span>
                            </div>

                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))',
                                gap: 12,
                              }}
                            >
                              <div className="un-field" style={{ marginBottom: 0 }}>
                                <label className="un-label">Language</label>
                                <UnoolSelect
                                  value={config.responseLanguage || 'auto'}
                                  onValueChange={(next) =>
                                    updateConfig({ responseLanguage: next as AutomationConfig['responseLanguage'] }, 'immediate')
                                  }
                                  aria-label="Response Language"
                                  searchPlaceholder="Filter languages…"
                                  size="md"
                                  options={[
                                    { value: 'auto', label: 'Automatic detection' },
                                    { value: 'en', label: 'English' },
                                    { value: 'te', label: 'Telugu', description: 'తెలుగు / Tenglish' },
                                    { value: 'hi', label: 'Hindi', description: 'हिंदी / Hinglish' },
                                    { value: 'ta', label: 'Tamil', description: 'தமிழ் / Tanglish' },
                                    { value: 'kn', label: 'Kannada', description: 'ಕನ್ನಡ / Kanglish' },
                                    { value: 'ml', label: 'Malayalam', description: 'മലയാളം / Manglish' },
                                    { value: 'bn', label: 'Bengali', description: 'বাংলা / Banglish' },
                                    { value: 'mr', label: 'Marathi', description: 'मराठी' },
                                  ]}
                                />
                              </div>

                              <div className="un-field" style={{ marginBottom: 0 }}>
                                <label className="un-label">Tone</label>
                                <UnoolSelect
                                  value={config.responseStyle || 'natural_code_mixed'}
                                  onValueChange={(next) =>
                                    updateConfig({ responseStyle: next as AutomationConfig['responseStyle'] }, 'immediate')
                                  }
                                  aria-label="Response Style"
                                  searchable={false}
                                  size="md"
                                  options={[
                                    { value: 'natural_code_mixed', label: 'Natural mixed language' },
                                    { value: 'simple_native', label: 'Simple native language' },
                                    { value: 'casual_friendly', label: 'Casual & friendly' },
                                    { value: 'professional', label: 'Professional' },
                                  ]}
                                />
                              </div>

                              <div className="un-field" style={{ marginBottom: 0 }}>
                                <label className="un-label">Script</label>
                                <UnoolSelect
                                  value={config.writingScript || 'match_customer'}
                                  onValueChange={(next) =>
                                    updateConfig({ writingScript: next as AutomationConfig['writingScript'] }, 'immediate')
                                  }
                                  aria-label="Writing Script"
                                  searchable={false}
                                  size="md"
                                  options={[
                                    { value: 'match_customer', label: 'Match customer style' },
                                    { value: 'romanized', label: 'Romanized (English letters)' },
                                    { value: 'native', label: 'Native script' },
                                  ]}
                                />
                              </div>
                            </div>
                          </div>

                          {(config as any)?.usageQuota && (
                            <div
                              role="status"
                              className={`ec-quota-bar ${(config as any).usageQuota.unavailable ? 'warn' : ''}`}
                            >
                              {(config as any).usageQuota.unavailable ? (
                                <span>Monthly AI quota temporarily unavailable — new enquiries route safely to Triage.</span>
                              ) : (
                                <>
                                  <span>
                                    <strong>AI Replies (month):</strong>{' '}
                                    {(config as any).usageQuota.humanAiRepliesUsed ?? 0}
                                    {(config as any).usageQuota.humanAiRepliesLimit != null && (config as any).usageQuota.humanAiRepliesLimit >= 0
                                      ? ` / ${(config as any).usageQuota.humanAiRepliesLimit}`
                                      : ' (unlimited)'}
                                  </span>
                                  <span>
                                    <strong>Voice Notes:</strong>{' '}
                                    {(config as any).usageQuota.voiceNotesUsed ?? 0}
                                    {(config as any).usageQuota.voiceNotesLimit != null && (config as any).usageQuota.voiceNotesLimit >= 0
                                      ? ` / ${(config as any).usageQuota.voiceNotesLimit}`
                                      : ' (unlimited)'}
                                  </span>
                                </>
                              )}
                            </div>
                          )}

                          <div className="ec-card" style={{ padding: '18px 22px' }}>
                            <div className="ec-toggle-row" style={{ borderBottom: 'none', padding: 0 }}>
                              <div style={{ minWidth: 0 }}>
                                <div className="ec-toggle-name">Daily Email Recap</div>
                                <div className="ec-toggle-desc">Morning summary of DMs handled, leads, and clicks.</div>
                              </div>
                              <label className="un-capsule-toggle color-gold">
                                <input
                                  type="checkbox"
                                  checked={Boolean(config.dailyDigestEnabled)}
                                  onChange={e => {
                                    const checked = e.target.checked;
                                    if (checked) {
                                      let detectedTz = config.activeHoursTimezone || 'UTC';
                                      if (!config.activeHoursTimezone || config.activeHoursTimezone === 'UTC') {
                                        try {
                                          const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
                                          if (browserTz) detectedTz = browserTz;
                                        } catch {
                                          // keep UTC fallback
                                        }
                                      }
                                      updateConfig(
                                        { dailyDigestEnabled: true, activeHoursTimezone: detectedTz },
                                        'immediate'
                                      );
                                      return;
                                    }
                                    updateConfig({ dailyDigestEnabled: false }, 'immediate');
                                  }}
                                />
                                <div className="un-capsule-track" />
                                <div className="un-capsule-thumb" />
                              </label>
                            </div>

                            {config.dailyDigestEnabled && (
                              <div
                                className="ec-digest-row"
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: '1fr 1.3fr auto',
                                  gap: 10,
                                  alignItems: 'end',
                                  padding: '12px',
                                  borderRadius: 12,
                                  background: '#FAF7F2',
                                  border: '1px solid #EAE2D6',
                                  marginTop: 14,
                                }}
                              >
                                <div>
                                  <label className="un-label" style={{ marginBottom: 4 }}>Delivery Hour</label>
                                  <UnoolSelect
                                    value={String(config.dailyDigestHour ?? 8)}
                                    onValueChange={(next) =>
                                      updateConfig({ dailyDigestHour: Number(next) }, 'immediate')
                                    }
                                    aria-label="Delivery Hour"
                                    size="md"
                                    options={Array.from({ length: 24 }, (_, hour) => {
                                      const label12 =
                                        hour === 0
                                          ? '12:00 AM'
                                          : hour < 12
                                            ? `${hour}:00 AM`
                                            : hour === 12
                                              ? '12:00 PM'
                                              : `${hour - 12}:00 PM`;
                                      return { value: String(hour), label: label12 };
                                    })}
                                  />
                                </div>
                                <div>
                                  <label className="un-label" style={{ marginBottom: 4 }}>Timezone</label>
                                  <UnoolSelect
                                    value={config.activeHoursTimezone || 'UTC'}
                                    onValueChange={(next) =>
                                      updateConfig(
                                        { activeHoursTimezone: next || 'UTC' },
                                        'immediate'
                                      )
                                    }
                                    aria-label="Timezone (IANA)"
                                    searchPlaceholder="Filter timezones…"
                                    size="md"
                                    options={getTimezoneSelectOptions(config.activeHoursTimezone || 'UTC')}
                                  />
                                </div>
                                <button
                                  type="button"
                                  disabled={sendingDigest || !workspaceId}
                                  onClick={sendDigestNow}
                                  className="ec-save-btn"
                                  style={{ padding: '9px 14px', fontSize: 12 }}
                                >
                                  {sendingDigest ? 'Sending...' : 'Send Now'}
                                </button>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Clean Editorial Upcoming Safeguards Card */}
                        <div className="ec-coming-soon">
                          <div className="ec-coming-head">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                              <div className="ec-coming-icon" aria-hidden="true">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                                  <path
                                    d="M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z"
                                    stroke="currentColor"
                                    strokeWidth="1.8"
                                    strokeLinejoin="round"
                                  />
                                  <circle cx="12" cy="15" r="1.4" fill="currentColor" />
                                </svg>
                              </div>
                              <div>
                                <h4 className="ec-card-title un-editorial-font" style={{ fontSize: 18 }}>
                                  Smart Safeguards
                                </h4>
                                <p className="ec-card-sub" style={{ marginTop: 1 }}>
                                  Extra protection coming soon.
                                </p>
                              </div>
                            </div>
                            <span className="ec-tab-pill terracotta">On its Way</span>
                          </div>

                          <ul className="ec-coming-list">
                            {[
                              'Reply to Triage DMs up to 7 days with Meta HUMAN_AGENT',
                              'AI confidence floor & rapid DM burst batching',
                              'Auto-pause on manual replies & VIP follower alerts',
                              'Schedule replies strictly within active business hours',
                            ].map((point) => (
                              <li key={point} className="ec-coming-item">
                                <span className="ec-coming-bullet" aria-hidden="true" />
                                <span>{point}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    {/* Minimal Save & Sync Bar */}
                    <div className="ec-save-bar">
                      <span
                        aria-live="polite"
                        className="ec-save-status"
                        style={{
                          color:
                            saveStatus === 'error'
                              ? '#DC2626'
                              : saveStatus === 'saved'
                                ? '#047857'
                                : '#6B5641',
                        }}
                      >
                        <span className={`ec-save-dot ${saveStatus}`} aria-hidden="true" />
                        {saveStatus === 'saving' && 'Syncing live...'}
                        {saveStatus === 'saved' && 'All changes live'}
                        {saveStatus === 'error' && 'Sync failed — retry saving'}
                        {saveStatus === 'idle' && 'Changes sync automatically'}
                      </span>
                      <button
                        type="button"
                        className="ec-save-btn"
                        onClick={saveConfig}
                        disabled={saving}
                        style={{ minWidth: 165 }}
                      >
                        {saving ? (
                          <span>Saving Changes...</span>
                        ) : (
                          <>
                            <SvgCheck />
                            <span>Save Automation Rules</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {/* ════ TAB: CAMPAIGNS & LEADS ════ */}
                {activeTab === 'campaigns' && (
                  <CampaignsAndLeadsPanel
                    workspaceId={workspaceId}
                    defaultLinkUrl={config.linkUrl}
                    initialView={campaignsSubView}
                    onViewChange={(view) => {
                      setCampaignsSubView(view);
                      if (typeof window !== 'undefined') {
                        const url = new URL(window.location.href);
                        url.searchParams.set('tab', 'campaigns');
                        url.searchParams.set('view', view);
                        window.history.replaceState({}, '', url.toString());
                      }
                    }}
                    onToast={showToast}
                  />
                )}

                {/* ════ TAB: BRAND & PRODUCT MATERIALS HUB ════ */}
                {activeTab === 'materials' && (
                  <BrandMaterialsSection
                    workspaceId={workspaceId}
                    userId={userId}
                    currentLinkUrl={config.linkUrl}
                    onLinkCreated={(url) => {
                      updateConfig({ linkUrl: url });
                    }}
                  />
                )}

                {/* ════ TAB 2: LIVE SIMULATOR ════ */}
                {activeTab === 'simulator' && (
                  <div>
                    <div style={{ marginBottom: 22 }}>
                      <h2 className="un-editorial-font" style={{ fontSize: 24, fontWeight: 700, color: '#3D2B1F', margin: 0 }}>
                        Intent Laboratory &amp; Sandbox
                      </h2>
                      <p style={{ color: '#8B7355', fontSize: 13.5, margin: '4px 0 0' }}>
                        Simulate incoming audience interactions through your active rules and voice prompt without dispatching anything to Meta.
                      </p>
                    </div>

                    <div className="un-grid-2">
                      {/* Left Bench: Input Form */}
                      <div className="un-card">
                        <div className="un-sim-tabs">
                          <button
                            className={`un-sim-tab ${simType === 'comment' ? 'active' : ''}`}
                            onClick={() => { setSimType('comment'); setSimResult(null); }}
                          >
                            <SvgMessage />
                            <span>Public Comment</span>
                          </button>
                          <button
                            className={`un-sim-tab ${simType === 'dm' ? 'active' : ''}`}
                            onClick={() => { setSimType('dm'); setSimResult(null); }}
                          >
                            <SvgMail />
                            <span>Inbound DM</span>
                          </button>
                        </div>

                        <div style={{ position: 'relative', marginBottom: 16 }}>
                          <FeatureDiscoveryCallout
                            visible={intentLabHint.visible}
                            testId="hint-intent-lab"
                            icon="flask"
                            eyebrow="Rehearse First"
                            message="Test any real comment or DM live — zero posts touched on Instagram."
                            pointer="bottom-left"
                            placement="above-left"
                            onDismiss={intentLabHint.dismiss}
                          />
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>
                            Quick Archetype Scenarios
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {(simType === 'comment' ? COMMENT_PRESETS : DM_PRESETS).map(preset => (
                              <button
                                key={preset.label}
                                type="button"
                                className="un-chip-preset"
                                onClick={() => {
                                  intentLabHint.complete();
                                  if (simType === 'comment') {
                                    setSimComment(preset.text);
                                    if ('caption' in preset && typeof preset.caption === 'string') setSimCaption(preset.caption);
                                  } else {
                                    setSimDmText(preset.text);
                                  }
                                }}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {simType === 'comment' ? (
                          <>
                            <div className="un-field">
                              <label className="un-label">Test Comment Text</label>
                              <textarea
                                className="un-input un-textarea"
                                placeholder="e.g. Could you send the link to this workflow? Need to share with my co-founder."
                                value={simComment}
                                onChange={e => {
                                  if (e.target.value.trim()) intentLabHint.complete();
                                  setSimComment(e.target.value);
                                }}
                              />
                            </div>
                            <div className="un-field">
                              <label className="un-label">Post Caption Context (Optional)</label>
                              <textarea
                                className="un-input un-textarea"
                                placeholder="5 lessons learned scaling async workflows..."
                                value={simCaption}
                                onChange={e => setSimCaption(e.target.value)}
                              />
                            </div>
                            <div className="un-field">
                              <label className="un-label">Post Context * (Test post-specific facts)</label>
                              <textarea
                                className="un-input un-textarea"
                                placeholder="Example: This Reel demonstrates our electric juicer. It supports apples, oranges, and carrots. Priced at ₹3,499."
                                value={simPostContext}
                                onChange={e => setSimPostContext(e.target.value)}
                              />
                            </div>
                          </>
                        ) : (
                          <div className="un-field">
                            <label className="un-label">Inbound Direct Message</label>
                            <textarea
                              className="un-input un-textarea"
                              placeholder="e.g. Hi there! How much does your enterprise coaching tier cost?"
                              value={simDmText}
                              onChange={e => {
                                if (e.target.value.trim()) intentLabHint.complete();
                                setSimDmText(e.target.value);
                              }}
                            />
                          </div>
                        )}

                        <button
                          className="un-btn un-btn-primary"
                          onClick={runSimulator}
                          disabled={simLoading || !(simType === 'comment' ? simComment : simDmText).trim()}
                          style={{ width: '100%', marginTop: 6 }}
                        >
                          {simLoading ? (
                            <span>Classifying Intent &amp; Composing...</span>
                          ) : (
                            <>
                              <SvgPlay />
                              <span>Run Decision Engine</span>
                            </>
                          )}
                        </button>
                      </div>

                      {/* Right Bench: Simulation Diagnostics */}
                      <div>
                        {!simResult && !simLoading && (
                          <div className="un-card" style={{ textAlign: 'center', padding: '64px 24px' }}>
                            <div className="un-logo-jewel" style={{ margin: '0 auto 16px', width: 44, height: 44, opacity: 0.7 }}><SvgPlay /></div>
                            <h4 className="un-editorial-font" style={{ fontSize: 18, fontWeight: 700, color: '#3D2B1F', marginBottom: 6 }}>Ready for Execution</h4>
                            <p style={{ color: '#8B7355', fontSize: 13, maxWidth: 300, margin: '0 auto' }}>
                              Select a preset or enter sample text to evaluate classification certainty, lead score, and draft responses.
                            </p>
                          </div>
                        )}

                        {simLoading && (
                          <div className="un-card" style={{ textAlign: 'center', padding: '64px 24px' }}>
                            <div className="un-spinner" />
                            <p style={{ color: '#3D2B1F', fontSize: 13.5, fontWeight: 600 }}>Analyzing semantic intent...</p>
                          </div>
                        )}

                        {simResult && !simLoading && (
                          <div className="un-result-card">
                            {simResult.blocked ? (
                              <div>
                                <div style={{ color: '#DC2626', fontWeight: 700, fontSize: 14, marginBottom: 6 }}>Interaction Filtered by Safeguards</div>
                                <p style={{ color: '#8B7355', fontSize: 13 }}>{simResult.reason}</p>
                              </div>
                            ) : (
                              <>
                                {/* Classification Jewel & Confidence */}
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
                                  {(() => {
                                    const style = CLASSIFICATION_STYLES[simResult.classification] || CLASSIFICATION_STYLES['unrelated'];
                                    return (
                                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '5px 12px', borderRadius: 20, background: style.bg, border: `1px solid ${style.border}`, color: style.text, fontSize: 12.5, fontWeight: 700 }}>
                                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: style.dot }} />
                                        <span>{style.label}</span>
                                      </span>
                                    );
                                  })()}
                                  <span style={{ fontSize: 12.5, fontWeight: 600, color: '#8B7355' }}>
                                    {Math.round(simResult.confidence * 100)}% Confidence
                                  </span>
                                </div>

                                {/* Confidence Progress Bar */}
                                <div style={{ height: 5, background: '#EFE9DF', borderRadius: 3, overflow: 'hidden', marginBottom: 16 }}>
                                  <div style={{ height: '100%', width: `${Math.round(simResult.confidence * 100)}%`, background: 'linear-gradient(90deg, #C4A265, #059669)', borderRadius: 3 }} />
                                </div>

                                {/* Lead Qualification Pill */}
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 10, background: '#F7F3ED', border: '1px solid #E8E0D4', marginBottom: 16 }}>
                                  <span style={{ fontSize: 12, fontWeight: 700, color: '#8B7355' }}>Lead Classification:</span>
                                  {(() => {
                                    const score = LEAD_SCORES[simResult.leadScore] || LEAD_SCORES[0];
                                    return (
                                      <span style={{ fontSize: 12, fontWeight: 700, color: score.text, background: score.bg, border: `1px solid ${score.border}`, padding: '2px 9px', borderRadius: 14 }}>
                                        {score.label}
                                      </span>
                                    );
                                  })()}
                                </div>

                                {/* Action Badges */}
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                                  <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 14, background: simResult.wouldAutoReply ? '#ECFDF5' : '#F1F5F9', color: simResult.wouldAutoReply ? '#047857' : '#64748B', border: `1px solid ${simResult.wouldAutoReply ? '#A7F3D0' : '#CBD5E1'}` }}>
                                    {simResult.wouldAutoReply ? '✓ Public Reply Triggered' : '— No Public Reply'}
                                  </span>
                                  {simResult.wouldSendDM !== undefined && (
                                    <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 14, background: simResult.wouldSendDM ? '#F5F3FF' : '#F1F5F9', color: simResult.wouldSendDM ? '#6D28D9' : '#64748B', border: `1px solid ${simResult.wouldSendDM ? '#DDD6FE' : '#CBD5E1'}` }}>
                                      {simResult.wouldSendDM ? '✓ Private DM Triggered' : '— No DM Triggered'}
                                    </span>
                                  )}
                                  {simResult.wouldFlag && (
                                    <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 14, background: '#FEF2F2', color: '#B91C1C', border: '1px solid #FECACA' }}>
                                      ⚠ Flagged for Human Review
                                    </span>
                                  )}
                                  {typeof simResult.qualityScore === 'number' && (
                                    <span style={{ fontSize: 11.5, fontWeight: 700, padding: '3px 10px', borderRadius: 14, background: simResult.qualityScore >= 75 ? '#ECFDF5' : simResult.qualityScore >= 55 ? '#FFFBEB' : '#FEF2F2', color: simResult.qualityScore >= 75 ? '#047857' : simResult.qualityScore >= 55 ? '#B45309' : '#B91C1C', border: `1px solid ${simResult.qualityScore >= 75 ? '#A7F3D0' : simResult.qualityScore >= 55 ? '#FDE68A' : '#FECACA'}` }}>
                                      Quality {simResult.qualityScore}/100
                                    </span>
                                  )}
                                  {simResult.matchedCampaign && (
                                    <span style={{ fontSize: 11.5, fontWeight: 700, padding: '3px 10px', borderRadius: 14, background: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE' }}>
                                      Campaign: {simResult.matchedCampaign.name} ({simResult.matchedCampaign.matchType})
                                    </span>
                                  )}
                                  {typeof simResult.adaptiveExemplarsUsed === 'number' && simResult.adaptiveExemplarsUsed > 0 && (
                                    <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 14, background: '#FAF6EE', color: '#8B7355', border: '1px solid #E8DFCE' }}>
                                      Voice-Adapted ({simResult.adaptiveExemplarsUsed} edits)
                                    </span>
                                  )}
                                </div>

                                {simResult.stoppedByQualityGate && (
                                  <div style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 10, background: '#FFF7ED', border: '1px solid #FED7AA', color: '#9A3412', fontSize: 12.5 }}>
                                    <strong>AI Stopped Automatically:</strong> {simResult.stopReason || 'Draft failed quality gate — escalated to Triage instead of sending a generic or risky reply.'}
                                    {Array.isArray(simResult.qualityIssues) && simResult.qualityIssues.length > 0 && (
                                      <div style={{ marginTop: 4, fontSize: 11.5, opacity: 0.9 }}>
                                        Checks flagged: {simResult.qualityIssues.join(' • ')}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Response Previews */}
                                {simResult.suggestedReply && (
                                  <div style={{ marginBottom: 14 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>Generated Public Comment</div>
                                    <div style={{ background: '#FAF7F2', border: '1px solid #E8E0D4', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: '#3D2B1F', lineHeight: 1.6 }}>
                                      {simResult.suggestedReply}
                                    </div>
                                  </div>
                                )}

                                {simResult.suggestedDM && (
                                  <div style={{ marginBottom: 14 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>Generated Private DM</div>
                                    <div style={{ background: '#FAF7F2', border: '1px solid #E8E0D4', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: '#3D2B1F', lineHeight: 1.6 }}>
                                      {simResult.suggestedDM}
                                    </div>
                                  </div>
                                )}

                                {simResult.threadHook && (
                                  <div style={{ marginBottom: 14 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#C4A265', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>Appended Thread Hook</div>
                                    <div style={{ fontSize: 12.5, color: '#8B7355', fontStyle: 'italic' }}>
                                      "{simResult.threadHook}"
                                    </div>
                                  </div>
                                )}

                                {simResult.reasoning && (
                                  <div style={{ borderTop: '1px solid #EFE9DF', paddingTop: 12, marginTop: 14 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>Decision Rationale</div>
                                    <div style={{ fontSize: 12, color: '#8B7355', lineHeight: 1.6 }}>
                                      {simResult.reasoning}
                                    </div>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* ════ TAB 3: UNIFIED DISPATCH LEDGER (COMMENTS + DMs) ════ */}
                {activeTab === 'feed' && (
                  <div>
                    {/* Unified Ledger Header & Channel Switcher */}
                    <div
                      className="un-card"
                      style={{
                        padding: '18px 22px',
                        marginBottom: 18,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 16,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <div className="un-card-title-icon" style={{ background: '#F0FDF4', color: '#16A34A' }}>
                          <SvgMessage />
                        </div>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 15, color: '#3D2B1F' }}>
                            Instagram Dispatch Ledger
                          </div>
                          <div style={{ fontSize: 12.5, color: '#8B7355', marginTop: 2 }}>
                            Real-time audit log of Instagram comments and inbound DMs processed by the autonomous engine.
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        {commentStats && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {typeof commentStats.commentsCount === 'number' && (
                              <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: '#F1F5F9', color: '#334155', border: '1px solid #CBD5E1' }}>
                                {commentStats.commentsCount} comments
                              </span>
                            )}
                            {typeof commentStats.dmsCount === 'number' && (
                              <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE' }}>
                                {commentStats.dmsCount} DMs
                              </span>
                            )}
                            <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: '#F0FDF4', color: '#059669', border: '1px solid #A7F3D0' }}>
                              {commentStats.autoReplied} replied
                            </span>
                            {commentStats.flagged > 0 && (
                              <span style={{ fontSize: 11.5, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: '#FEF2F2', color: '#DC2626', border: '1px solid #FECACA' }}>
                                {commentStats.flagged} flagged
                              </span>
                            )}
                          </div>
                        )}

                        <div
                          role="group"
                          aria-label="Filter Dispatch Ledger by channel"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                            padding: 3,
                            borderRadius: 12,
                            background: '#FAF6EE',
                            border: '1px solid #E8DFCE',
                          }}
                        >
                          {[
                            { id: 'all' as const, label: 'All Activity', count: commentStats?.total },
                            { id: 'comments' as const, label: 'Comments', count: commentStats?.commentsCount },
                            { id: 'dms' as const, label: 'Instagram DMs', count: commentStats?.dmsCount },
                          ].map(ch => {
                            const active = ledgerType === ch.id;
                            return (
                              <button
                                key={ch.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                  setLedgerType(ch.id);
                                  setCommentPage(1);
                                }}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  padding: '6px 12px',
                                  borderRadius: 9,
                                  border: active ? '1px solid #3D2B1F' : '1px solid transparent',
                                  background: active ? '#3D2B1F' : 'transparent',
                                  color: active ? '#FAF6EE' : '#6F5A45',
                                  fontSize: 12,
                                  fontWeight: active ? 700 : 600,
                                  cursor: 'pointer',
                                  whiteSpace: 'nowrap',
                                  transition: 'all 0.15s ease',
                                }}
                              >
                                <span>{ch.label}</span>
                                {typeof ch.count === 'number' && (
                                  <span
                                    style={{
                                      fontSize: 10.5,
                                      fontWeight: 700,
                                      padding: '1px 6px',
                                      borderRadius: 10,
                                      background: active ? 'rgba(250, 246, 238, 0.18)' : '#EFE7D8',
                                      color: active ? '#FAF6EE' : '#5D4330',
                                    }}
                                  >
                                    {ch.count}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {/* Adaptive Stat Tiles */}
                    {commentStats && (
                      ledgerType === 'dms' ? (
                        <div className="un-stat-grid">
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font">{commentStats.dms?.total ?? commentStats.dmsCount ?? 0}</div>
                            <div className="un-stat-label">Inbound Direct Messages</div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#047857' }}>{commentStats.dms?.autoReplied ?? 0}</div>
                            <div className="un-stat-label">Auto-Responded</div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#B45309' }}>{commentStats.dms?.escalated ?? 0}</div>
                            <div className="un-stat-label">Escalated to Owner</div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#1D4ED8' }}>{commentStats.dms?.hotLeads ?? 0}</div>
                            <div className="un-stat-label">High-Value Opportunities</div>
                          </div>
                        </div>
                      ) : ledgerType === 'comments' ? (
                        <div className="un-stat-grid">
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font">{commentStats.comments?.total ?? commentStats.commentsCount ?? 0}</div>
                            <div className="un-stat-label">Total Comments</div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#047857' }}>{commentStats.comments?.autoReplied ?? 0}</div>
                            <div className="un-stat-label">Automated Replies</div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#1D4ED8' }}>{commentStats.comments?.dmsSent ?? 0}</div>
                            <div className="un-stat-label">Comment → DMs Sent</div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#B45309' }}>{commentStats.comments?.flagged ?? 0}</div>
                            <div className="un-stat-label">Human Review Queue</div>
                          </div>
                        </div>
                      ) : (
                        <div className="un-stat-grid">
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font">{commentStats.total}</div>
                            <div className="un-stat-label">Total Audited</div>
                            <div style={{ fontSize: 11, color: '#A69279', marginTop: 3 }}>
                              {commentStats.commentsCount ?? 0} comments · {commentStats.dmsCount ?? 0} DMs
                            </div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#047857' }}>{commentStats.autoReplied}</div>
                            <div className="un-stat-label">Automated Replies</div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#1D4ED8' }}>{commentStats.dmsSent}</div>
                            <div className="un-stat-label">Direct Messages</div>
                            <div style={{ fontSize: 11, color: '#A69279', marginTop: 3 }}>
                              {commentStats.comments?.dmsSent ?? 0} comment-to-DM · {commentStats.dmsCount ?? 0} inbound
                            </div>
                          </div>
                          <div className="un-stat-tile">
                            <div className="un-stat-num un-editorial-font" style={{ color: '#B45309' }}>{commentStats.flagged}</div>
                            <div className="un-stat-label">Review & Escalated</div>
                          </div>
                        </div>
                      )
                    )}

                    {/* DM Standby Notice */}
                    {!config.dmAutoReplyEnabled && ledgerType !== 'comments' && (
                      <div style={{ background: '#FFFBEB', border: '1.5px solid #FDE68A', borderRadius: 16, padding: '16px 20px', marginBottom: 20, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
                        <div>
                          <div style={{ color: '#92400E', fontWeight: 700, fontSize: 13.5 }}>Direct Message Auto-Responder is in Standby</div>
                          <div style={{ color: '#B45309', fontSize: 12.5, marginTop: 2 }}>Enable inbound DM automation in the Engine Controls tab to begin responding automatically.</div>
                        </div>
                        <button
                          type="button"
                          className="un-btn un-btn-primary"
                          onClick={() => {
                            pendingEngineScrollRef.current = 'dms';
                            setEngineArea('dms');
                            handleTabChange('control');
                          }}
                          style={{ fontSize: 12 }}
                        >
                          Open Engine Controls
                        </button>
                      </div>
                    )}

                    {/* Filter Controls & Search */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 18 }}>
                      <div className="un-filter-pills">
                        {['all', 'positive', 'question', 'link_request', 'purchase_intent', 'support', 'negative', 'spam', 'harmful'].map(f => (
                          <button
                            key={f}
                            type="button"
                            className={`un-filter-pill ${commentFilter === f ? 'active' : ''}`}
                            onClick={() => { setCommentFilter(f); setCommentPage(1); }}
                          >
                            {f === 'all' ? 'All Interactions' : CLASSIFICATION_STYLES[f]?.label || f}
                          </button>
                        ))}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="Search comments, DMs, or @user..."
                          value={commentSearch}
                          onChange={e => { setCommentSearch(e.target.value); setCommentPage(1); }}
                          style={{ width: 240, padding: '8px 12px', fontSize: 12.5 }}
                        />
                        <button
                          type="button"
                          className="un-btn un-btn-secondary"
                          onClick={ledgerType === 'dms' ? loadComments : syncLiveComments}
                          disabled={syncingComments || feedLoading}
                          title={
                            ledgerType === 'dms'
                              ? (feedLoading ? 'Refreshing DMs...' : 'Refresh DMs')
                              : (syncingComments ? 'Syncing posts...' : 'Sync & Audit Posts')
                          }
                          aria-label={
                            ledgerType === 'dms'
                              ? (feedLoading ? 'Refreshing DMs' : 'Refresh DMs')
                              : (syncingComments ? 'Syncing posts' : 'Sync & Audit Posts')
                          }
                          style={{ padding: '7px', minWidth: 34, height: 34, justifyContent: 'center' }}
                        >
                          <SvgRefresh spinning={syncingComments || feedLoading} />
                        </button>
                      </div>
                    </div>

                    {/* Meta Development Mode Notice & Tester Action Guide */}
                    {ledgerType !== 'dms' && metaWithheldInfo && (
                      <div style={{
                        background: 'linear-gradient(135deg, #FFFDF7 0%, #FEF9EE 100%)',
                        border: '1.5px solid #E6D2B5',
                        borderRadius: 14,
                        padding: '20px 24px',
                        marginBottom: 20,
                        boxShadow: '0 4px 16px rgba(139, 115, 85, 0.08)',
                      }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '3px 9px',
                                borderRadius: 6,
                                fontSize: 11,
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                letterSpacing: '0.04em',
                                background: '#FEF3C7',
                                color: '#B45309',
                                border: '1px solid #FDE68A',
                              }}>
                                Development Stage Diagnostic
                              </span>
                              <h4 className="un-editorial-font" style={{ fontSize: 17, fontWeight: 700, color: '#3D2B1F', margin: 0 }}>
                                Meta Withheld Comments for {metaWithheldInfo.postsWithCommentsCount} Post{metaWithheldInfo.postsWithCommentsCount > 1 ? 's' : ''}
                              </h4>
                            </div>
                            <p style={{ color: '#786146', fontSize: 13.5, lineHeight: 1.5, margin: 0, maxWidth: 820 }}>
                              Instagram confirmed that <strong>{metaWithheldInfo.postsWithCommentsCount}</strong> of your <strong>{metaWithheldInfo.mediaCount}</strong> audited posts have comments, but Meta&apos;s Graph API returned empty comment arrays (<code style={{ fontSize: 12, background: '#F5ECE0', padding: '1px 5px', borderRadius: 4 }}>data: []</code>). This occurs because your Meta App is in <strong>Development Mode</strong> and the commenting tester account has not accepted their Tester Role at Facebook.
                            </p>
                          </div>

                          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                            <button
                              type="button"
                              onClick={() => setShowDiagnosticsDetail(!showDiagnosticsDetail)}
                              className="un-btn un-btn-secondary"
                              style={{ fontSize: 12, padding: '7px 12px' }}
                            >
                              {showDiagnosticsDetail ? 'Hide Technical Diagnostics' : 'View Diagnostics'}
                            </button>
                            <button
                              type="button"
                              onClick={syncWebhook}
                              disabled={syncingWebhook}
                              title={syncingWebhook ? 'Syncing Webhooks...' : 'Sync Webhooks'}
                              aria-label={syncingWebhook ? 'Syncing Webhooks' : 'Sync Webhooks'}
                              className="un-btn un-btn-secondary"
                              style={{ padding: '7px', minWidth: 32, height: 32, justifyContent: 'center' }}
                            >
                              <SvgRefresh spinning={syncingWebhook} />
                            </button>
                          </div>
                        </div>

                        {/* Step-by-Step Instructions */}
                        <div style={{
                          marginTop: 16,
                          paddingTop: 16,
                          borderTop: '1px solid #EFE4D3',
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                          gap: 14,
                        }}>
                          <div style={{ background: '#FAF6EE', padding: '12px 14px', borderRadius: 8, border: '1px solid #EAE0D0' }}>
                            <div style={{ fontWeight: 700, fontSize: 12, color: '#3D2B1F', marginBottom: 4 }}>
                              1. Add Tester in Meta Portal
                            </div>
                            <div style={{ fontSize: 12, color: '#8B7355', lineHeight: 1.45 }}>
                              In <strong>Meta Developer Portal</strong> &rarr; <em>App Roles &rarr; Roles &rarr; Testers</em>, invite the tester&apos;s Facebook account.
                            </div>
                          </div>

                          <div style={{ background: '#FAF6EE', padding: '12px 14px', borderRadius: 8, border: '1px solid #EAE0D0' }}>
                            <div style={{ fontWeight: 700, fontSize: 12, color: '#3D2B1F', marginBottom: 4 }}>
                              2. Tester Accepts at facebook.com
                            </div>
                            <div style={{ fontSize: 12, color: '#8B7355', lineHeight: 1.45 }}>
                              Tester must visit <strong>facebook.com &rarr; Settings &rarr; Apps and Websites &rarr; Developer Invites</strong> tab and click <em>Accept</em>.
                            </div>
                          </div>

                          <div style={{ background: '#FAF6EE', padding: '12px 14px', borderRadius: 8, border: '1px solid #EAE0D0' }}>
                            <div style={{ fontWeight: 700, fontSize: 12, color: '#3D2B1F', marginBottom: 4 }}>
                              3. Audit Posts Again
                            </div>
                            <div style={{ fontSize: 12, color: '#8B7355', lineHeight: 1.45 }}>
                              Once the role shows an accepted green status in Meta Portal, click <strong>Audit Posts</strong> above to fetch the comments.
                            </div>
                          </div>
                        </div>

                        {/* Technical Diagnostic Details Accordion */}
                        {showDiagnosticsDetail && metaWithheldInfo.diagnostics.length > 0 && (
                          <div style={{
                            marginTop: 16,
                            background: '#2B2118',
                            color: '#E8DCCF',
                            padding: 14,
                            borderRadius: 8,
                            fontSize: 12,
                            fontFamily: 'monospace',
                            maxHeight: 220,
                            overflowY: 'auto',
                          }}>
                            <div style={{ color: '#D4A373', fontWeight: 700, marginBottom: 6 }}>
                              Meta Graph API Diagnostic Traces:
                            </div>
                            {metaWithheldInfo.diagnostics.map((d: any, idx: number) => (
                              <div key={idx} style={{ padding: '4px 0', borderBottom: '1px solid #3F3327' }}>
                                <span style={{ color: d.status === 'ok' ? '#10B981' : d.status === 'meta_empty_data' ? '#F59E0B' : '#EF4444', fontWeight: 600 }}>
                                  [{d.status}]
                                </span>{' '}
                                <span style={{ color: '#E8DCCF' }}>{d.step}</span>: {d.detail || JSON.stringify(d)}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Table Ledger */}
                    {feedLoading ? (
                      <div style={{ textAlign: 'center', padding: '60px 0' }}>
                        <div className="un-spinner" />
                        <p style={{ color: '#8B7355', fontSize: 13 }}>
                          {ledgerType === 'dms' ? 'Loading DM history...' : 'Loading interaction ledger...'}
                        </p>
                      </div>
                    ) : comments.length === 0 ? (
                      <div className="un-card" style={{ textAlign: 'center', padding: '64px 20px' }}>
                        <div className="un-logo-jewel" style={{ margin: '0 auto 16px', width: 44, height: 44, opacity: 0.7 }}>
                          {ledgerType === 'dms' ? <SvgMail /> : <SvgMessage />}
                        </div>
                        <h4 className="un-editorial-font" style={{ fontSize: 18, fontWeight: 700, color: '#3D2B1F', marginBottom: 4 }}>
                          {ledgerType === 'dms'
                            ? 'No Direct Messages Processed'
                            : metaWithheldInfo
                              ? 'Comments Withheld by Meta (Development Mode)'
                              : ledgerType === 'comments'
                                ? 'No Comments Recorded Yet'
                                : 'No Comments or DMs Recorded Yet'}
                        </h4>
                        <p style={{ color: '#8B7355', fontSize: 13, maxWidth: 540, margin: '0 auto' }}>
                          {ledgerType === 'dms'
                            ? 'Inbound Instagram direct messages will be recorded and triaged here in real time.'
                            : metaWithheldInfo
                              ? `Instagram confirmed ${metaWithheldInfo.postsWithCommentsCount} post(s) have comments, but Meta Graph API withheld them in Development Mode. Follow the guide above to accept the tester invite at facebook.com.`
                              : ledgerType === 'comments'
                                ? 'Click Audit Posts to scan recent Instagram media or wait for real-time webhooks.'
                                : 'When audience members comment on your Instagram posts or send you a DM, interactions will appear here in real time.'}
                        </p>
                      </div>
                    ) : (() => {
                      const totalItems = ledgerPagination?.total ?? commentStats?.total ?? 0;
                      const totalPages = ledgerPagination?.totalPages ?? Math.max(1, Math.ceil(totalItems / 25));
                      const filteredRows = comments.filter(c => {
                        if (!commentSearch.trim()) return true;
                        const q = commentSearch.toLowerCase();
                        return (
                          (c.commenter_username && c.commenter_username.toLowerCase().includes(q)) ||
                          (c.sender_id && c.sender_id.toLowerCase().includes(q)) ||
                          (c.comment_text && c.comment_text.toLowerCase().includes(q)) ||
                          (c.message_text && c.message_text.toLowerCase().includes(q)) ||
                          (c.suggested_reply && c.suggested_reply.toLowerCase().includes(q)) ||
                          (c.ai_reply && c.ai_reply.toLowerCase().includes(q))
                        );
                      });

                      return (
                        <>
                          <div className="un-table-card">
                            <table className="un-table">
                              <thead>
                                <tr>
                                  <th>Type</th>
                                  <th>Account</th>
                                  <th>Comment / DM</th>
                                  <th>Classification</th>
                                  <th>Dispatched Reply</th>
                                  <th>Lead Tier</th>
                                  <th>Outcome</th>
                                  <th>Timestamp</th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredRows.map(c => {
                                  const isDm = c.item_type === 'dm';
                                  const style = CLASSIFICATION_STYLES[c.classification] || CLASSIFICATION_STYLES['unrelated'];
                                  const lead = LEAD_SCORES[c.lead_score] || LEAD_SCORES[0];
                                  const dmReply = c.ai_reply || c.suggested_reply || '';
                                  return (
                                    <tr key={`${isDm ? 'dm' : 'cmt'}-${c.id}`}>
                                      <td>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                          <span
                                            style={{
                                              fontSize: 10.5,
                                              fontWeight: 700,
                                              padding: '2px 8px',
                                              borderRadius: 8,
                                              whiteSpace: 'nowrap',
                                              background: isDm ? '#EFF6FF' : '#F1F5F9',
                                              color: isDm ? '#1D4ED8' : '#334155',
                                              border: `1px solid ${isDm ? '#BFDBFE' : '#CBD5E1'}`,
                                            }}
                                          >
                                            {isDm ? 'Instagram DM' : 'Comment'}
                                          </span>
                                          {isDm && c.trigger_surface === 'story_reply' && (
                                            <span
                                              style={{
                                                fontSize: 10,
                                                fontWeight: 700,
                                                background: '#FDF1EC',
                                                color: '#C8613D',
                                                border: '1px solid #F3C9B8',
                                                padding: '1px 6px',
                                                borderRadius: 6,
                                                whiteSpace: 'nowrap',
                                              }}
                                            >
                                              Story
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                      <td>
                                        <span style={{ fontWeight: 700, color: '#3D2B1F', fontSize: 12.5 }}>
                                          @{c.commenter_username || c.sender_id || 'anonymous'}
                                        </span>
                                      </td>
                                      <td style={{ maxWidth: 220, color: '#5D4330', lineHeight: 1.5 }}>
                                        {c.comment_text || c.message_text}
                                      </td>
                                      <td>
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 9px', borderRadius: 14, background: style.bg, border: `1px solid ${style.border}`, color: style.text, fontSize: 11, fontWeight: 700 }}>
                                          <span style={{ width: 5, height: 5, borderRadius: '50%', background: style.dot }} />
                                          <span>{style.label}</span>
                                        </span>
                                      </td>
                                      <td style={{ maxWidth: 220, color: '#8B7355', fontSize: 12 }}>
                                        {isDm ? (
                                          c.auto_replied && dmReply && dmReply !== 'SKIP'
                                            ? dmReply
                                            : (c.escalated || c.flagged_for_review)
                                              ? <span style={{ color: '#B45309', fontStyle: 'italic' }}>Held in Triage</span>
                                              : '—'
                                        ) : c.suggested_reply ? (
                                          c.suggested_reply
                                        ) : c.delivery_status === 'skipped' ? (
                                          <span
                                            title={c.reasoning ? sanitizeTriageRationale(c.reasoning, { channel: 'comment', classification: c.classification }) : ''}
                                            style={{ color: '#B45309', fontStyle: 'italic' }}
                                          >
                                            Skipped — post context missing
                                          </span>
                                        ) : (
                                          '—'
                                        )}
                                      </td>
                                      <td>
                                        <span style={{ fontSize: 11, fontWeight: 700, color: lead.text, background: lead.bg, border: `1px solid ${lead.border}`, padding: '2px 8px', borderRadius: 10 }}>
                                          {lead.label}
                                        </span>
                                      </td>
                                      <td>
                                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                          {isDm ? (
                                            <>
                                              {c.auto_replied && (
                                                <span style={{ fontSize: 10.5, fontWeight: 700, background: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0', padding: '2px 7px', borderRadius: 8 }}>
                                                  Replied
                                                </span>
                                              )}
                                              {(c.escalated || c.flagged_for_review) && (
                                                <span style={{ fontSize: 10.5, fontWeight: 700, background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', padding: '2px 7px', borderRadius: 8 }}>
                                                  Escalated
                                                </span>
                                              )}
                                              {!c.auto_replied && !(c.escalated || c.flagged_for_review) && (
                                                <span style={{ fontSize: 10.5, fontWeight: 600, background: '#F1F5F9', color: '#64748B', border: '1px solid #CBD5E1', padding: '2px 7px', borderRadius: 8 }}>
                                                  Logged
                                                </span>
                                              )}
                                            </>
                                          ) : (
                                            <>
                                              {c.auto_replied && (
                                                <span style={{ fontSize: 10.5, fontWeight: 700, background: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0', padding: '2px 7px', borderRadius: 8 }}>
                                                  Replied
                                                </span>
                                              )}
                                              {c.dm_sent && (
                                                <span style={{ fontSize: 10.5, fontWeight: 700, background: '#F5F3FF', color: '#6D28D9', border: '1px solid #DDD6FE', padding: '2px 7px', borderRadius: 8 }}>
                                                  DM Sent
                                                </span>
                                              )}
                                              {!c.auto_replied && !c.dm_sent && (
                                                <>
                                                  {c.delivery_status === 'queued' && (
                                                    <span style={{ fontSize: 10.5, fontWeight: 600, background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', padding: '2px 7px', borderRadius: 8 }}>
                                                      Queued
                                                    </span>
                                                  )}
                                                  {c.delivery_status === 'processing' && (
                                                    <span style={{ fontSize: 10.5, fontWeight: 600, background: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE', padding: '2px 7px', borderRadius: 8 }}>
                                                      Dispatching
                                                    </span>
                                                  )}
                                                  {(c.delivery_status === 'needs_review' || c.flagged_for_review) && (
                                                    <span style={{ fontSize: 10.5, fontWeight: 600, background: '#FFF7ED', color: '#C2410C', border: '1px solid #FFEDD5', padding: '2px 7px', borderRadius: 8 }}>
                                                      Needs Review
                                                    </span>
                                                  )}
                                                  {c.delivery_status === 'failed' && (
                                                    <span style={{ fontSize: 10.5, fontWeight: 600, background: '#FEF2F2', color: '#B91C1C', border: '1px solid #FECACA', padding: '2px 7px', borderRadius: 8 }}>
                                                      Failed
                                                    </span>
                                                  )}
                                                  {(c.classification === 'harmful' || c.classification === 'spam') && (
                                                    <span style={{ fontSize: 10.5, fontWeight: 600, background: '#F1F5F9', color: '#64748B', border: '1px solid #CBD5E1', padding: '2px 7px', borderRadius: 8 }}>
                                                      Quarantined
                                                    </span>
                                                  )}
                                                  {c.delivery_status === 'skipped' && (
                                                    <span
                                                      title={c.reasoning ? sanitizeTriageRationale(c.reasoning, { channel: 'comment', classification: c.classification }) : ''}
                                                      style={{ fontSize: 10.5, fontWeight: 700, background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', padding: '2px 7px', borderRadius: 8 }}
                                                    >
                                                      Context Missing
                                                    </span>
                                                  )}
                                                  {c.delivery_status !== 'queued' && c.delivery_status !== 'processing' && c.delivery_status !== 'needs_review' && !c.flagged_for_review && c.delivery_status !== 'failed' && c.delivery_status !== 'skipped' && c.classification !== 'harmful' && c.classification !== 'spam' && (
                                                    <span style={{ fontSize: 10.5, fontWeight: 600, background: '#F1F5F9', color: '#64748B', border: '1px solid #CBD5E1', padding: '2px 7px', borderRadius: 8 }}>
                                                      Logged
                                                    </span>
                                                  )}
                                                </>
                                              )}
                                            </>
                                          )}
                                        </div>
                                      </td>
                                      <td style={{ color: '#A69279', fontSize: 11, whiteSpace: 'nowrap' }}>
                                        {new Date(c.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>

                          {totalItems > 25 && (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 16, fontSize: 12.5, color: '#8B7355' }}>
                              <span>Showing page {commentPage} of {totalPages} ({totalItems} total logged)</span>
                              <div style={{ display: 'flex', gap: 8 }}>
                                <button type="button" className="un-btn un-btn-secondary" disabled={commentPage <= 1} onClick={() => setCommentPage(p => Math.max(1, p - 1))} style={{ padding: '6px 14px', fontSize: 12 }}>Previous</button>
                                <button type="button" className="un-btn un-btn-secondary" disabled={commentPage >= totalPages} onClick={() => setCommentPage(p => p + 1)} style={{ padding: '6px 14px', fontSize: 12 }}>Next</button>
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}

                {/* ════ TAB 4: FLAGGED INBOX ════ */}
                {activeTab === 'inbox' && (
                  <div>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
                      <div>
                        <h2 className="un-editorial-font" style={{ fontSize: 24, fontWeight: 700, color: '#3D2B1F', margin: 0 }}>
                          Human Triage Queue
                        </h2>
                        <p style={{ color: '#8B7355', fontSize: 13.5, margin: '4px 0 0' }}>
                          VIP contacts appear first, followed by newest items so active 24h DM windows are never buried.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="un-btn un-btn-secondary"
                        onClick={loadFlagged}
                        title="Refresh Queue"
                        aria-label="Refresh Queue"
                        style={{ padding: '7px', minWidth: 34, height: 34, justifyContent: 'center' }}
                      >
                        <SvgRefresh />
                      </button>
                      <FeatureDiscoveryCallout
                        visible={triageHint.visible}
                        testId="hint-triage-queue"
                        icon="shield"
                        eyebrow="Human Safety Net"
                        message="Unsure drafts & collabs wait here — every edit trains your AI's voice."
                        pointer="top-right"
                        placement="below-right"
                        onDismiss={triageHint.dismiss}
                      />
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        marginBottom: 14,
                        padding: 6,
                        background: '#FAF7F2',
                        border: '1px solid #E8E0D4',
                        borderRadius: 12,
                      }}
                    >
                      {([
                        {
                          id: 'all',
                          label: 'All',
                          count: flaggedTypeCounts.all,
                          activeBg: '#3D2B1F',
                          activeColor: '#FFFFFF',
                          activeBorder: '#3D2B1F',
                          badgeBg: 'rgba(255,255,255,0.2)',
                          badgeColor: '#FFFFFF',
                          idleBadgeBg: '#EDE5DA',
                          idleBadgeColor: '#5D4330',
                        },
                        {
                          id: 'collabs',
                          label: 'Collabs & Promotions',
                          count: flaggedTypeCounts.collabs,
                          activeBg: '#FFFBEB',
                          activeColor: '#B45309',
                          activeBorder: '#FCD34D',
                          badgeBg: '#B45309',
                          badgeColor: '#FFFFFF',
                          idleBadgeBg: '#FFFBEB',
                          idleBadgeColor: '#B45309',
                        },
                        {
                          id: 'dms',
                          label: 'Direct Messages',
                          count: flaggedTypeCounts.dms,
                          activeBg: '#F5F3FF',
                          activeColor: '#6D28D9',
                          activeBorder: '#C4B5FD',
                          badgeBg: '#6D28D9',
                          badgeColor: '#FFFFFF',
                          idleBadgeBg: '#F5F3FF',
                          idleBadgeColor: '#6D28D9',
                        },
                        {
                          id: 'stories',
                          label: 'Story Replies & Reactions',
                          count: flaggedTypeCounts.stories,
                          activeBg: '#FDF2F8',
                          activeColor: '#BE185D',
                          activeBorder: '#F9A8D4',
                          badgeBg: '#BE185D',
                          badgeColor: '#FFFFFF',
                          idleBadgeBg: '#FDF2F8',
                          idleBadgeColor: '#BE185D',
                        },
                        {
                          id: 'comments',
                          label: 'Comments',
                          count: flaggedTypeCounts.comments,
                          activeBg: '#EFF6FF',
                          activeColor: '#1D4ED8',
                          activeBorder: '#93C5FD',
                          badgeBg: '#1D4ED8',
                          badgeColor: '#FFFFFF',
                          idleBadgeBg: '#EFF6FF',
                          idleBadgeColor: '#1D4ED8',
                        },
                      ] as const).map(tab => {
                        const isActive = flaggedType === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              triageHint.complete();
                              setFlaggedType(tab.id);
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: '7px 14px',
                              borderRadius: 9,
                              fontSize: 12.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                              border: `1px solid ${isActive ? tab.activeBorder : 'transparent'}`,
                              background: isActive ? tab.activeBg : 'transparent',
                              color: isActive ? tab.activeColor : '#6B5540',
                              transition: 'all 140ms ease',
                            }}
                          >
                            <span>{tab.label}</span>
                            <span
                              style={{
                                minWidth: 20,
                                textAlign: 'center',
                                padding: '1px 7px',
                                borderRadius: 10,
                                fontSize: 11,
                                fontWeight: 800,
                                background: isActive ? tab.badgeBg : tab.idleBadgeBg,
                                color: isActive ? tab.badgeColor : tab.idleBadgeColor,
                              }}
                            >
                              {tab.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="un-filter-pills" style={{ marginBottom: 18 }}>
                      {['pending', 'approved', 'replied', 'rejected', 'all'].map(s => (
                        <button
                          key={s}
                          className={`un-filter-pill ${statusFilter === s ? 'active' : ''}`}
                          onClick={() => setStatusFilter(s)}
                        >
                          {s.charAt(0).toUpperCase() + s.slice(1)}
                          {s === 'pending' && pendingCount > 0 && (
                            <span style={{ marginLeft: 6, background: '#D97706', color: '#FFF', borderRadius: 10, padding: '1px 6px', fontSize: 10, fontWeight: 800 }}>
                              {pendingCount}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>

                    {inboxLoading ? (
                      <div style={{ textAlign: 'center', padding: '60px 0' }}>
                        <div className="un-spinner" />
                        <p style={{ color: '#8B7355', fontSize: 13 }}>Loading review queue...</p>
                      </div>
                    ) : flagged.length === 0 ? (
                      <div className="un-card" style={{ textAlign: 'center', padding: '64px 20px' }}>
                        <div className="un-logo-jewel" style={{ margin: '0 auto 16px', width: 44, height: 44 }}><SvgCheck /></div>
                        <h4 className="un-editorial-font" style={{ fontSize: 18, fontWeight: 700, color: '#3D2B1F', marginBottom: 4 }}>
                          {flaggedType === 'collabs'
                            ? 'No Collab or Promotion Inquiries'
                            : flaggedType === 'dms'
                              ? 'No Escalated DMs'
                              : flaggedType === 'stories'
                                ? 'No Flagged Story Replies or Reactions'
                                : flaggedType === 'comments'
                                  ? 'No Flagged Comments'
                                  : 'Triage Queue Clear'}
                        </h4>
                        <p style={{ color: '#8B7355', fontSize: 13 }}>
                          {flaggedType === 'collabs'
                            ? `No collaboration or promotion pitches match the "${statusFilter}" filter.`
                            : flaggedType === 'dms'
                              ? `No escalated DMs match the "${statusFilter}" filter.`
                              : flaggedType === 'stories'
                                ? `No flagged Story replies or reactions match the "${statusFilter}" filter.`
                                : flaggedType === 'comments'
                                  ? `No flagged comments match the "${statusFilter}" filter.`
                                  : 'All pending items have been resolved or approved.'}
                        </p>
                      </div>
                    ) : (() => {
                      const renderTriageCard = (item: FlaggedComment) => {
                        const style = CLASSIFICATION_STYLES[item.classification] || CLASSIFICATION_STYLES['unrelated'];
                        const isEdit = editMode[item.id];
                        return (
                          <div key={item.id} className={`un-triage-card ${item.priority === 'high' ? 'priority-high' : ''}`}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, marginBottom: 12 }}>
                              <div style={{ flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                                  <span style={{ fontWeight: 700, color: '#3D2B1F', fontSize: 13 }}>@{item.commenter_username || 'unknown'}</span>
                                  {item.is_vip && (
                                    <span style={{ fontSize: 10.5, background: '#FEF3C7', color: '#92400E', border: '1px solid #F59E0B', borderRadius: 10, padding: '1px 7px', fontWeight: 800 }}>
                                      ★ VIP
                                    </span>
                                  )}
                                  {item.is_collab_promo && (
                                    <span style={{ fontSize: 10.5, background: '#FFFBEB', color: '#B45309', border: '1px solid #FCD34D', borderRadius: 10, padding: '1px 7px', fontWeight: 800 }}>
                                      Collab &amp; Promotion
                                    </span>
                                  )}
                                  <span style={{ fontSize: 11, background: item.item_type === 'story' ? '#FDF2F8' : item.item_type === 'dm' ? '#F5F3FF' : '#EFF6FF', color: item.item_type === 'story' ? '#BE185D' : item.item_type === 'dm' ? '#6D28D9' : '#1D4ED8', border: `1px solid ${item.item_type === 'story' ? '#F9A8D4' : item.item_type === 'dm' ? '#DDD6FE' : '#BFDBFE'}`, borderRadius: 10, padding: '1px 7px', fontWeight: 700 }}>
                                    {item.item_type === 'story'
                                      ? item.story_kind === 'reaction'
                                        ? 'Story Reaction'
                                        : 'Story Reply'
                                      : item.item_type === 'dm'
                                        ? 'Escalated Direct Message'
                                        : 'Flagged Comment'}
                                  </span>
                                  <span style={{ fontSize: 11, background: style.bg, color: style.text, border: `1px solid ${style.border}`, borderRadius: 10, padding: '1px 7px', fontWeight: 700 }}>
                                    {style.label}
                                  </span>
                                  {item.lead_score >= 2 && (
                                    <span style={{ fontSize: 11, background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', borderRadius: 10, padding: '1px 7px', fontWeight: 800 }}>
                                      High Commercial Intent
                                    </span>
                                  )}
                                  {item.priority === 'high' && (
                                    <span style={{ fontSize: 10, background: '#DC2626', color: '#FFF', borderRadius: 6, padding: '2px 6px', fontWeight: 800 }}>
                                      PRIORITY
                                    </span>
                                  )}
                                  {(item.item_type === 'dm' || item.item_type === 'story') && item.window_status && (
                                    <span style={{
                                      fontSize: 10.5,
                                      fontWeight: 700,
                                      borderRadius: 10,
                                      padding: '1px 7px',
                                      background: item.window_status === 'expired' ? '#FEF2F2' : item.window_status === 'expiring_soon' ? '#FFF7ED' : '#ECFDF5',
                                      color: item.window_status === 'expired' ? '#B91C1C' : item.window_status === 'expiring_soon' ? '#C2410C' : '#047857',
                                      border: `1px solid ${item.window_status === 'expired' ? '#FECACA' : item.window_status === 'expiring_soon' ? '#FED7AA' : '#A7F3D0'}`,
                                    }}>
                                      {item.window_status === 'expired'
                                        ? '24h Meta Window Expired'
                                        : item.window_status === 'expiring_soon'
                                          ? `24h Window: ${Math.max(1, Math.round(item.window_hours_left || 1))}h left`
                                          : `24h Window Open (${Math.round(item.window_hours_left || 24)}h)`}
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: 14, color: '#3D2B1F', fontStyle: 'italic', lineHeight: 1.5, marginBottom: 6 }}>
                                  "{item.comment_text}"
                                </div>
                                {item.reasoning && (
                                  <div style={{ fontSize: 12, color: '#8B7355' }}>
                                    Flag Rationale: {sanitizeTriageRationale(item.reasoning, {
                                      channel: item.item_type,
                                      classification: item.classification,
                                    })}
                                  </div>
                                )}
                              </div>
                              <div style={{ fontSize: 11, color: '#A69279', whiteSpace: 'nowrap' }}>
                                {new Date(item.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                              </div>
                            </div>

                            {item.status === 'pending' && (
                              <>
                                {!isEdit && item.suggested_reply && item.suggested_reply !== 'SKIP' && (
                                  <div style={{ marginBottom: 12 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                                      Suggested Draft:
                                    </div>
                                    <div style={{ background: '#FAF7F2', border: '1px solid #E8E0D4', borderRadius: 9, padding: '10px 14px', fontSize: 13, color: '#3D2B1F' }}>
                                      {editReplies[item.id] ?? item.suggested_reply}
                                    </div>
                                  </div>
                                )}

                                {isEdit && (
                                  <div style={{ marginBottom: 12 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                                      {item.suggested_reply && item.suggested_reply !== 'SKIP' ? 'Suggested Draft (Editing):' : 'Your Reply:'}
                                    </div>
                                    <textarea
                                      className="un-input un-textarea"
                                      placeholder="Write your personal reply..."
                                      value={
                                        editReplies[item.id] ??
                                        (item.suggested_reply && item.suggested_reply !== 'SKIP'
                                          ? item.suggested_reply
                                          : '')
                                      }
                                      onChange={e => setEditReplies(prev => ({ ...prev, [item.id]: e.target.value }))}
                                      style={{ minHeight: 70 }}
                                    />
                                  </div>
                                )}

                                {(() => {
                                  const hasSuggestedDraft = Boolean(item.suggested_reply && item.suggested_reply !== 'SKIP');
                                  const originalSuggested = hasSuggestedDraft ? (item.suggested_reply || '').trim() : '';
                                  const currentDraft = (
                                    editReplies[item.id] ?? (hasSuggestedDraft ? item.suggested_reply : '') ?? ''
                                  ).trim();
                                  const isCustomEdited = hasSuggestedDraft ? currentDraft !== originalSuggested : true;
                                  const isDmOrStory = item.item_type === 'dm' || item.item_type === 'story';
                                  const canSend = hasSuggestedDraft || isEdit;

                                  return (
                                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                      {canSend && (
                                        <button
                                          className={`un-btn ${isCustomEdited ? 'un-btn-primary' : 'un-btn-success'}`}
                                          style={{ fontSize: 12, padding: '6px 14px' }}
                                          disabled={!currentDraft}
                                          onClick={() => {
                                            if (!currentDraft) return;
                                            if (hasSuggestedDraft && !isCustomEdited) {
                                              flaggedAction(item.id, 'approve');
                                            } else {
                                              flaggedAction(item.id, 'reply', currentDraft);
                                            }
                                            if (isEdit) {
                                              setEditMode(prev => ({ ...prev, [item.id]: false }));
                                            }
                                          }}
                                        >
                                          {isCustomEdited
                                            ? isDmOrStory
                                              ? 'Send Custom DM'
                                              : 'Send Custom Reply'
                                            : isDmOrStory
                                              ? 'Approve & Send DM'
                                              : 'Approve & Post Reply'}
                                        </button>
                                      )}
                                      <button
                                        className="un-btn un-btn-secondary"
                                        style={{ fontSize: 12, padding: '6px 14px' }}
                                        onClick={() => {
                                          if (isEdit) {
                                            setEditReplies(prev => {
                                              const next = { ...prev };
                                              delete next[item.id];
                                              return next;
                                            });
                                          }
                                          setEditMode(prev => ({ ...prev, [item.id]: !prev[item.id] }));
                                        }}
                                      >
                                        {isEdit
                                          ? 'Cancel'
                                          : hasSuggestedDraft
                                            ? 'Edit Custom Draft'
                                            : 'Write Reply'}
                                      </button>
                                      <button
                                        className="un-btn un-btn-danger"
                                        style={{ fontSize: 12, padding: '6px 14px' }}
                                        onClick={() => flaggedAction(item.id, 'reject')}
                                      >
                                        Dismiss Item
                                      </button>
                                    </div>
                                  );
                                })()}
                              </>
                            )}

                            {item.status !== 'pending' && (
                              <div style={{ fontSize: 12.5, color: '#8B7355', borderTop: '1px solid #F0EBE3', paddingTop: 8, marginTop: 8 }}>
                                Resolution: <strong style={{ textTransform: 'capitalize', color: '#3D2B1F' }}>{item.status}</strong>
                                {item.owner_reply && <div style={{ marginTop: 3 }}>Dispatched reply: "{item.owner_reply}"</div>}
                              </div>
                            )}
                          </div>
                        );
                      };

                      if (flaggedType !== 'all') {
                        return flagged.map(renderTriageCard);
                      }

                      const collabItems = flagged.filter(item => Boolean(item.is_collab_promo));
                      const dmItems = flagged.filter(item => !item.is_collab_promo && item.item_type === 'dm');
                      const storyItems = flagged.filter(item => !item.is_collab_promo && item.item_type === 'story');
                      const commentItems = flagged.filter(item => !item.is_collab_promo && item.item_type !== 'dm' && item.item_type !== 'story');

                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
                          <section>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 8,
                                padding: '10px 14px',
                                marginBottom: 12,
                                borderRadius: 10,
                                background: '#FFFBEB',
                                border: '1px solid #FCD34D',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#B45309' }} />
                                <span style={{ fontSize: 13.5, fontWeight: 800, color: '#B45309' }}>
                                  Collabs &amp; Promotions
                                </span>
                                <span
                                  style={{
                                    background: '#B45309',
                                    color: '#FFFFFF',
                                    borderRadius: 10,
                                    padding: '1px 8px',
                                    fontSize: 11,
                                    fontWeight: 800,
                                  }}
                                >
                                  {collabItems.length}
                                </span>
                              </div>
                              <span style={{ fontSize: 11.5, color: '#92400E', fontWeight: 500 }}>
                                Collaboration, sponsorship &amp; promotion pitches — AI holds these without replying so you can review each @username and message
                              </span>
                            </div>
                            {collabItems.length === 0 ? (
                              <div
                                style={{
                                  padding: '16px 18px',
                                  borderRadius: 10,
                                  border: '1px dashed #FCD34D',
                                  background: '#FFFDF5',
                                  color: '#92400E',
                                  fontSize: 12.5,
                                }}
                              >
                                No collaboration or promotion inquiries in this filter.
                              </div>
                            ) : (
                              collabItems.map(renderTriageCard)
                            )}
                          </section>

                          <section>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 8,
                                padding: '10px 14px',
                                marginBottom: 12,
                                borderRadius: 10,
                                background: '#F5F3FF',
                                border: '1px solid #DDD6FE',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#6D28D9' }} />
                                <span style={{ fontSize: 13.5, fontWeight: 800, color: '#6D28D9' }}>
                                  Direct Messages
                                </span>
                                <span
                                  style={{
                                    background: '#6D28D9',
                                    color: '#FFFFFF',
                                    borderRadius: 10,
                                    padding: '1px 8px',
                                    fontSize: 11,
                                    fontWeight: 800,
                                  }}
                                >
                                  {dmItems.length}
                                </span>
                              </div>
                              <span style={{ fontSize: 11.5, color: '#6D28D9', fontWeight: 500 }}>
                                Reply within Meta&apos;s 24h messaging window
                              </span>
                            </div>
                            {dmItems.length === 0 ? (
                              <div
                                style={{
                                  padding: '16px 18px',
                                  borderRadius: 10,
                                  border: '1px dashed #DDD6FE',
                                  background: '#FCFAFF',
                                  color: '#6D28D9',
                                  fontSize: 12.5,
                                }}
                              >
                                No escalated DMs in this filter.
                              </div>
                            ) : (
                              dmItems.map(renderTriageCard)
                            )}
                          </section>

                          <section>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 8,
                                padding: '10px 14px',
                                marginBottom: 12,
                                borderRadius: 10,
                                background: '#FDF2F8',
                                border: '1px solid #F9A8D4',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#BE185D' }} />
                                <span style={{ fontSize: 13.5, fontWeight: 800, color: '#BE185D' }}>
                                  Story Replies &amp; Reactions
                                </span>
                                <span
                                  style={{
                                    background: '#BE185D',
                                    color: '#FFFFFF',
                                    borderRadius: 10,
                                    padding: '1px 8px',
                                    fontSize: 11,
                                    fontWeight: 800,
                                  }}
                                >
                                  {storyItems.length}
                                </span>
                              </div>
                              <span style={{ fontSize: 11.5, color: '#BE185D', fontWeight: 500 }}>
                                Reply within Meta&apos;s 24h messaging window
                              </span>
                            </div>
                            {storyItems.length === 0 ? (
                              <div
                                style={{
                                  padding: '16px 18px',
                                  borderRadius: 10,
                                  border: '1px dashed #F9A8D4',
                                  background: '#FFF5F8',
                                  color: '#BE185D',
                                  fontSize: 12.5,
                                }}
                              >
                                No flagged Story replies or reactions in this filter.
                              </div>
                            ) : (
                              storyItems.map(renderTriageCard)
                            )}
                          </section>

                          <section>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 8,
                                padding: '10px 14px',
                                marginBottom: 12,
                                borderRadius: 10,
                                background: '#EFF6FF',
                                border: '1px solid #BFDBFE',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#1D4ED8' }} />
                                <span style={{ fontSize: 13.5, fontWeight: 800, color: '#1D4ED8' }}>
                                  Comments
                                </span>
                                <span
                                  style={{
                                    background: '#1D4ED8',
                                    color: '#FFFFFF',
                                    borderRadius: 10,
                                    padding: '1px 8px',
                                    fontSize: 11,
                                    fontWeight: 800,
                                  }}
                                >
                                  {commentItems.length}
                                </span>
                              </div>
                              <span style={{ fontSize: 11.5, color: '#1D4ED8', fontWeight: 500 }}>
                                Public replies posted directly under the Instagram comment
                              </span>
                            </div>
                            {commentItems.length === 0 ? (
                              <div
                                style={{
                                  padding: '16px 18px',
                                  borderRadius: 10,
                                  border: '1px dashed #BFDBFE',
                                  background: '#F8FBFF',
                                  color: '#1D4ED8',
                                  fontSize: 12.5,
                                }}
                              >
                                No flagged comments in this filter.
                              </div>
                            ) : (
                              commentItems.map(renderTriageCard)
                            )}
                          </section>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* ════ TAB 5: STORY REACTIONS & REPLIES ════ */}
                {activeTab === 'stories' && (
                  <StoryReactionsPanel
                    workspaceId={workspaceId}
                    onToast={showToast}
                    onSyncWebhooks={syncWebhook}
                    syncingWebhook={syncingWebhook}
                    onStatsLoaded={setStoryEventCount}
                  />
                )}

              </div>
            </>
          )
        )}

        {/* ── Luxury Slide-In Notification Toast ── */}
        {toast && (
          <div className="un-toast">
            {toast.type === 'error' ? (
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="7" stroke="#EF4444" strokeWidth="2" /><path d="M5 5l6 6M11 5l-6 6" stroke="#EF4444" strokeWidth="2" strokeLinecap="round" /></svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="7" stroke="#10B981" strokeWidth="2" /><path d="M5 8l2.5 2.5 4-4" stroke="#10B981" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            )}
            <span>{toast.message}</span>
          </div>
        )}

      </div>
    </>
  );
}
