'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, X } from 'lucide-react';
import { registerClientCacheReset } from '@/lib/utils/clientCache';
import {
  MAX_POST_CONTEXT_LENGTH,
  POST_CONTEXT_DESCRIPTION,
  POST_CONTEXT_LABEL,
  POST_CONTEXT_PLACEHOLDER,
  validatePostContextForAutomation,
  type PostAutomationContextRecord,
} from '@/lib/services/automation/postContextShared';
import { FeatureDiscoveryCallout, useFeatureHint } from './FeatureDiscoveryCallout';

interface InstagramPostItem {
  id: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
  comments_count?: number;
}

interface DraftState {
  postContext: string;
  automationEnabled: boolean;
}

type PostFilterMode = 'all' | 'trained' | 'default';

const QUICK_INSERT_CHIPS: ReadonlyArray<{ label: string; snippet: string }> = [
  {
    label: '+ Price & COD',
    snippet: 'Price: ₹___ (inclusive of GST).\nShipping: Free across India / ₹___.\nCOD: Available / Prepaid only.',
  },
  {
    label: '+ Product Details',
    snippet: 'Material / Specs: ___.\nAvailable Sizes / Variants: ___.\nCare / Warranty: ___.',
  },
  {
    label: '+ FAQ & Offer',
    snippet: 'Offer / Discount: ___ (valid until ___).\nDelivery Time: ___ business days.\nHow to Order: ___.',
  },
];

// Preserves unsaved drafts when switching tabs inside Automation (cleared on logout/account switch)
const draftsByWorkspaceAndMedia = new Map<string, DraftState>();
registerClientCacheReset(() => {
  draftsByWorkspaceAndMedia.clear();
});

function draftKey(workspaceId: string, mediaId: string): string {
  return `${workspaceId}:${mediaId}`;
}

interface PostContextPanelProps {
  workspaceId: string;
  onToast: (message: string, type?: 'success' | 'error') => void;
  suppressHint?: boolean;
}

export function PostContextPanel({ workspaceId, onToast, suppressHint = false }: PostContextPanelProps) {
  const [posts, setPosts] = useState<InstagramPostItem[]>([]);
  const [contextsByMedia, setContextsByMedia] = useState<Record<string, PostAutomationContextRecord>>({});
  const [selectedMediaId, setSelectedMediaId] = useState<string>('');
  const [postContext, setPostContext] = useState<string>('');
  const [automationEnabled, setAutomationEnabled] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);

  // Studio Drawer state
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterMode, setFilterMode] = useState<PostFilterMode>('all');

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const postContextHint = useFeatureHint(
    workspaceId,
    'post_context',
    !loading && Object.keys(contextsByMedia).length > 0
  );

  const hydrateEditorForMedia = useCallback(
    (mediaId: string, map: Record<string, PostAutomationContextRecord>) => {
      if (!mediaId) {
        setPostContext('');
        setAutomationEnabled(false);
        setValidationError(null);
        return;
      }
      const key = draftKey(workspaceId, mediaId);
      const draft = draftsByWorkspaceAndMedia.get(key);
      if (draft) {
        setPostContext(draft.postContext);
        setAutomationEnabled(draft.automationEnabled);
        setValidationError(null);
        return;
      }
      const existing = map[mediaId];
      setPostContext(existing?.post_context || '');
      setAutomationEnabled(Boolean(existing?.automation_enabled));
      setValidationError(null);
    },
    [workspaceId]
  );

  const loadData = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const [postsRes, ctxRes] = await Promise.all([
        fetch(`/api/instagram/posts?workspaceId=${encodeURIComponent(workspaceId)}`, {
          cache: 'no-store',
        }),
        fetch(`/api/instagram/post-contexts?workspaceId=${encodeURIComponent(workspaceId)}`, {
          cache: 'no-store',
        }),
      ]);

      let loadedPosts: InstagramPostItem[] = [];
      if (postsRes.ok) {
        const pData = await postsRes.json();
        loadedPosts = Array.isArray(pData?.posts) ? pData.posts : [];
      }

      const map: Record<string, PostAutomationContextRecord> = {};
      if (ctxRes.ok) {
        const cData = await ctxRes.json();
        const rows: PostAutomationContextRecord[] = Array.isArray(cData?.contexts) ? cData.contexts : [];
        for (const row of rows) {
          if (row?.platform_media_id) {
            map[row.platform_media_id] = row;
          }
        }
      }

      setPosts(loadedPosts);
      setContextsByMedia(map);

      if (loadedPosts.length > 0) {
        const hasSelected = loadedPosts.some((p) => p.id === selectedMediaId);
        const initialMediaId = hasSelected ? selectedMediaId : loadedPosts[0].id;
        setSelectedMediaId(initialMediaId);
        hydrateEditorForMedia(initialMediaId, map);
      } else {
        setSelectedMediaId('');
        hydrateEditorForMedia('', map);
      }
    } catch {
      onToast('Failed to load post contexts', 'error');
    } finally {
      setLoading(false);
    }
  }, [workspaceId, selectedMediaId, hydrateEditorForMedia, onToast]);

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  // Close drawer cleanly on Escape key
  useEffect(() => {
    if (!isDrawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDrawerOpen]);

  const activeMediaId = selectedMediaId;

  const selectedPost = useMemo(
    () => posts.find((p) => p.id === activeMediaId) || null,
    [posts, activeMediaId]
  );

  const savedRecord = activeMediaId ? contextsByMedia[activeMediaId] : undefined;

  const isPostTrained = useCallback(
    (mediaId: string) => {
      const ctx = contextsByMedia[mediaId];
      return Boolean(ctx?.automation_enabled && ctx?.post_context?.trim());
    },
    [contextsByMedia]
  );

  const configuredActiveCount = useMemo(
    () =>
      Object.values(contextsByMedia).filter(
        (c) => c.automation_enabled && c.post_context.trim().length > 0
      ).length,
    [contextsByMedia]
  );

  const defaultAiCount = useMemo(
    () => posts.filter((p) => !isPostTrained(p.id)).length,
    [posts, isPostTrained]
  );

  // Overlapping filmstrip shows up to 4 posts (trained posts surfaced first)
  const filmstripPosts = useMemo(() => {
    const trained: InstagramPostItem[] = [];
    const untrained: InstagramPostItem[] = [];
    for (const p of posts) {
      if (isPostTrained(p.id)) {
        trained.push(p);
      } else {
        untrained.push(p);
      }
    }
    return [...trained, ...untrained].slice(0, 4);
  }, [posts, isPostTrained]);

  const filteredPosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return posts.filter((p) => {
      const trained = isPostTrained(p.id);
      if (filterMode === 'trained' && !trained) return false;
      if (filterMode === 'default' && trained) return false;
      if (!q) return true;
      return (
        (p.caption || '').toLowerCase().includes(q) ||
        String(p.id || '').toLowerCase().includes(q) ||
        String(p.media_type || '').toLowerCase().includes(q)
      );
    });
  }, [posts, searchQuery, filterMode, isPostTrained]);

  const focusContextError = useCallback((message: string) => {
    setValidationError(message);
    requestAnimationFrame(() => {
      textareaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      textareaRef.current?.focus();
    });
  }, []);

  const handleSelectPost = (mediaId: string) => {
    setSelectedMediaId(mediaId);
    hydrateEditorForMedia(mediaId, contextsByMedia);
  };

  const openDrawerForPost = (mediaId?: string, focusTextarea = false) => {
    if (mediaId) {
      setSelectedMediaId(mediaId);
      hydrateEditorForMedia(mediaId, contextsByMedia);
    } else if (!selectedMediaId && posts.length > 0) {
      setSelectedMediaId(posts[0].id);
      hydrateEditorForMedia(posts[0].id, contextsByMedia);
    }
    setIsDrawerOpen(true);
    if (focusTextarea) {
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 20);
    }
  };

  const handleContextChange = (value: string) => {
    const trimmed = value.trim();
    let nextEnabled = automationEnabled;
    if (trimmed.length === 0) {
      nextEnabled = false;
    } else if (!automationEnabled && !savedRecord?.post_context?.trim()) {
      nextEnabled = true;
    }
    setPostContext(value);
    setAutomationEnabled(nextEnabled);
    if (activeMediaId) {
      draftsByWorkspaceAndMedia.set(draftKey(workspaceId, activeMediaId), {
        postContext: value,
        automationEnabled: nextEnabled,
      });
    }
    if (validationError && trimmed.length > 0) {
      setValidationError(null);
    }
    if (trimmed.length > 0) {
      postContextHint.complete();
    }
  };

  const handleQuickInsert = (snippet: string) => {
    const base = postContext.trimEnd();
    const combined = base ? `${base}\n\n${snippet}` : snippet;
    handleContextChange(combined.slice(0, MAX_POST_CONTEXT_LENGTH));
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const handleToggleEnabled = (nextEnabled: boolean) => {
    if (nextEnabled) {
      const check = validatePostContextForAutomation(postContext, true);
      if (!check.valid) {
        focusContextError(check.error);
        return; // Do NOT activate automation
      }
    }
    setValidationError(null);
    setAutomationEnabled(nextEnabled);
    if (activeMediaId) {
      draftsByWorkspaceAndMedia.set(draftKey(workspaceId, activeMediaId), {
        postContext,
        automationEnabled: nextEnabled,
      });
    }
  };

  const handleSave = async () => {
    if (!activeMediaId) {
      onToast('Please select an Instagram post or Reel first.', 'error');
      return;
    }

    const check = validatePostContextForAutomation(postContext, automationEnabled);
    if (!check.valid) {
      focusContextError(check.error);
      return; // Do NOT silently submit empty context
    }

    setSaving(true);
    setValidationError(null);
    try {
      const res = await fetch('/api/instagram/post-contexts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          platformMediaId: activeMediaId,
          postContext: check.trimmedContext,
          automationEnabled,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data?.code === 'POST_CONTEXT_REQUIRED' && typeof data?.error === 'string') {
          focusContextError(data.error);
        } else {
          onToast(data?.error || 'Failed to save post context', 'error');
        }
        return;
      }

      const saved = data.context as PostAutomationContextRecord;
      setContextsByMedia((prev) => ({
        ...prev,
        [saved.platform_media_id]: saved,
      }));
      draftsByWorkspaceAndMedia.delete(draftKey(workspaceId, saved.platform_media_id));
      setPostContext(saved.post_context);
      setAutomationEnabled(saved.automation_enabled);
      setSelectedMediaId(saved.platform_media_id);
      if (saved.post_context?.trim()) {
        postContextHint.complete();
      }
      onToast(
        saved.automation_enabled && saved.post_context
          ? 'Post context saved — AI will refer to it when replying to this post.'
          : !saved.post_context
            ? 'Post context cleared — this post will use default comment automation.'
            : 'Post context saved (paused — this post will use default comment automation).'
      );
    } catch {
      onToast('Network error while saving post context', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {/* ── Post Knowledge Notes Dock (default view inside Engine Controls) ── */}
      <div
        style={{
          position: 'relative',
          marginBottom: 20,
          padding: '16px 18px',
          borderRadius: 16,
          border: '1px solid #E5D7BF',
          borderLeft: '4px solid #C88A3B',
          background: 'linear-gradient(135deg, #FFFDF9 0%, #FAF3E6 100%)',
          boxShadow: '0 2px 10px rgba(61, 43, 31, 0.05)',
          overflow: 'visible',
        }}
      >
        <FeatureDiscoveryCallout
          visible={!suppressHint && !loading && !isDrawerOpen && posts.length > 0 && postContextHint.visible}
          testId="hint-post-context"
          eyebrow="Make AI Sound Like You"
          message="Add prices, links & FAQs for this post so replies read like you wrote them."
          pointer="bottom-left"
          placement="above-left"
          actionLabel="Write"
          onAction={() => openDrawerForPost(undefined, true)}
          onDismiss={postContextHint.dismiss}
        />

        {loading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: '#8B7355' }}>
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 10,
                background: '#FEF3C7',
                color: '#B45309',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M2.5 3.5h11v9h-11v-9z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                <path d="M5 6.5h6M5 9.5h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </span>
            <span>Loading Instagram posts and saved contexts…</span>
          </div>
        ) : posts.length === 0 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0, flex: '1 1 240px' }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: '#FEF3C7',
                  color: '#B45309',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path d="M2.5 3.5h11v9h-11v-9z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                  <path d="M5 6.5h6M5 9.5h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: '#3D2B1F' }}>
                  No posts to attach a post context
                </div>
                <div style={{ fontSize: 12, color: '#6E5A47', marginTop: 1 }}>
                  Publish an Instagram post or Reel first, then return here to train AI replies per post.
                </div>
              </div>
            </div>
            <Link
              href="/dashboard/studio"
              className="un-btn un-btn-primary"
              style={{ textDecoration: 'none', whiteSpace: 'nowrap', fontSize: 12.5, padding: '7px 14px' }}
            >
              Publish a New Post
            </Link>
          </div>
        ) : (
          <div>
            {/* Top Header Row */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              {/* Left: Medallion Icon + Title + Status Pill + Subtitle */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: '1 1 260px' }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 11,
                    background: 'linear-gradient(135deg, #FEF3C7 0%, #FDE68A 100%)',
                    border: '1px solid #F3D58D',
                    color: '#92400E',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    boxShadow: '0 1px 4px rgba(180, 83, 9, 0.12)',
                  }}
                >
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                    <path d="M4 4.5h8.5L15 7v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                    <path d="M6.5 9.5h6M6.5 12.5h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    <path d="M15.5 2.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6.6-1.4z" fill="currentColor" />
                  </svg>
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', letterSpacing: '-0.01em' }}>
                      Post Knowledge Notes
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: configuredActiveCount > 0 ? '#047857' : '#6E5A47',
                        background: configuredActiveCount > 0 ? '#ECFDF5' : '#F5EFE2',
                        border: `1px solid ${configuredActiveCount > 0 ? '#A7F3D0' : '#E5D7BF'}`,
                        padding: '2px 9px',
                        borderRadius: 999,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {configuredActiveCount > 0
                        ? `${configuredActiveCount} post${configuredActiveCount === 1 ? '' : 's'} trained`
                        : 'Optional'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: '#5D4A3A', marginTop: 3, lineHeight: 1.4 }}>
                    Tell AI the exact price, link, or FAQ for any post so replies stay accurate — other posts use their caption automatically.
                  </div>
                </div>
              </div>

              {/* Right: Refresh + Open Studio Drawer CTA */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <button
                  type="button"
                  className="un-btn un-btn-secondary"
                  onClick={() => void loadData()}
                  disabled={loading}
                  title="Refresh Posts"
                  aria-label="Refresh Posts"
                  style={{ padding: 6, minWidth: 34, height: 34, justifyContent: 'center', background: '#FFFDF9' }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={isDrawerOpen}
                  onClick={() => openDrawerForPost()}
                  style={{
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: '#FFFDF9',
                    background: '#3D2B1F',
                    border: 'none',
                    borderRadius: 10,
                    padding: '9px 15px',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    boxShadow: '0 2px 6px rgba(61, 43, 31, 0.16)',
                  }}
                >
                  <span>{configuredActiveCount > 0 ? 'Manage Contexts →' : 'Add Post Notes →'}</span>
                </button>
              </div>
            </div>

            {/* Interactive Post Note Cards Preview Strip */}
            <div
              aria-label="Quick-open post context"
              style={{
                marginTop: 14,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
                gap: 10,
              }}
            >
              {filmstripPosts.map((post) => {
                const trained = isPostTrained(post.id);
                const thumb = post.thumbnail_url || post.media_url;
                const title = post.caption?.trim() || `Media ${post.id.slice(-6)}`;
                const noteSnippet = contextsByMedia[post.id]?.post_context?.trim() || '';
                return (
                  <button
                    key={post.id}
                    type="button"
                    onClick={() => openDrawerForPost(post.id)}
                    title={`${trained ? 'Trained: ' : 'Edit context: '}${title}`}
                    aria-label={`Open context for ${title}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      textAlign: 'left',
                      width: '100%',
                      minWidth: 0,
                      padding: '10px 11px',
                      borderRadius: 12,
                      border: trained ? '1px solid #B7E4CE' : '1px dashed #DFD2BC',
                      background: trained ? '#FFFFFF' : 'rgba(255, 253, 249, 0.85)',
                      boxShadow: trained ? '0 1px 4px rgba(4, 120, 87, 0.06)' : 'none',
                      cursor: 'pointer',
                      transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
                    }}
                  >
                    {thumb ? (
                      <img
                        src={thumb}
                        alt=""
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 9,
                          objectFit: 'cover',
                          display: 'block',
                          flexShrink: 0,
                          background: '#F5EFE2',
                        }}
                      />
                    ) : (
                      <span
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 9,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 10,
                          fontWeight: 800,
                          color: '#6E5A47',
                          background: '#F5EFE2',
                          flexShrink: 0,
                        }}
                      >
                        {post.media_type === 'VIDEO' ? 'REEL' : 'POST'}
                      </span>
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 700,
                            color: '#3D2B1F',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            flex: 1,
                          }}
                        >
                          {title}
                        </span>
                        {trained && (
                          <span
                            aria-hidden="true"
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: '50%',
                              background: '#10B981',
                              flexShrink: 0,
                            }}
                          />
                        )}
                      </div>
                      <div
                        style={{
                          marginTop: 2,
                          fontSize: 11.5,
                          fontWeight: trained ? 500 : 600,
                          color: trained ? '#047857' : '#8B6F4E',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {trained ? noteSnippet : '+ Add price, offer or FAQ'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Compact Coverage Footer Bar */}
            <div
              style={{
                marginTop: 12,
                paddingTop: 10,
                borderTop: '1px solid #EFE5D3',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div
                  aria-hidden="true"
                  style={{
                    width: 80,
                    height: 5,
                    borderRadius: 999,
                    background: '#EAE0CE',
                    overflow: 'hidden',
                    flexShrink: 0,
                  }}
                >
                  <div
                    style={{
                      width: `${posts.length > 0 ? Math.min(100, Math.round((configuredActiveCount / posts.length) * 100)) : 0}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: '#10B981',
                      transition: 'width 0.2s ease',
                    }}
                  />
                </div>
                <span style={{ fontSize: 12, color: '#5D4A3A', fontWeight: 500 }}>
                  <strong style={{ color: '#3D2B1F' }}>{configuredActiveCount}</strong> with custom notes ·{' '}
                  <strong style={{ color: '#3D2B1F' }}>{defaultAiCount}</strong> using post caption
                </span>
              </div>

              {posts.length > 4 && (
                <button
                  type="button"
                  onClick={() => openDrawerForPost()}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    fontSize: 12,
                    fontWeight: 700,
                    color: '#92400E',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Browse all {posts.length} posts →
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── Split-Pane Slide-Over Context Studio Drawer ── */}
      {isDrawerOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 90,
            display: 'flex',
            justifyContent: 'flex-end',
          }}
        >
          {/* Dimmed backdrop */}
          <div
            aria-hidden="true"
            onClick={() => setIsDrawerOpen(false)}
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(38, 26, 18, 0.38)',
              backdropFilter: 'blur(3px)',
            }}
          />

          {/* Right Slide-Over Panel */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Post-Specific Context Studio"
            style={{
              position: 'relative',
              zIndex: 1,
              width: 'min(880px, 96vw)',
              height: '100%',
              background: '#FFFDF9',
              borderLeft: '1px solid #E8DFCE',
              boxShadow: '-12px 0 40px rgba(38, 26, 18, 0.16)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            {/* Drawer Header */}
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid #EFE7DA',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
                background: '#FAF6EE',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    background: '#FEF3C7',
                    color: '#B45309',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M2.5 3.5h11v9h-11v-9z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                    <path d="M5 6.5h6M5 9.5h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </span>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#3D2B1F' }}>
                      Post Knowledge Studio
                    </h3>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: configuredActiveCount > 0 ? '#ECFDF5' : '#EFE7DA',
                        color: configuredActiveCount > 0 ? '#047857' : '#6B5A45',
                        border: `1px solid ${configuredActiveCount > 0 ? '#A7F3D0' : '#E2D5BE'}`,
                      }}
                    >
                      {configuredActiveCount} of {posts.length} trained
                    </span>
                  </div>
                  <p style={{ margin: '2px 0 0', fontSize: 11.5, color: '#6E5A47' }}>
                    Pick a post on the left and add the exact prices, links, or FAQs AI should use in replies.
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="un-btn un-btn-secondary"
                  onClick={() => void loadData()}
                  disabled={loading}
                  title="Refresh Posts"
                  aria-label="Refresh Posts"
                  style={{ padding: 6, minWidth: 32, height: 32, justifyContent: 'center' }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsDrawerOpen(false)}
                  aria-label="Close post context studio"
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: '1px solid #E5DCCB',
                    background: '#FFFDF9',
                    color: '#3D2B1F',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Responsive Split-Pane Body */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: 'flex',
                flexWrap: 'wrap',
                overflow: 'hidden',
              }}
            >
              {/* Left Rail: Searchable Post Navigator */}
              <div
                style={{
                  flex: '0 0 280px',
                  maxWidth: '100%',
                  minHeight: 200,
                  maxHeight: '100%',
                  borderRight: '1px solid #EFE7DA',
                  background: '#FCF9F3',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                }}
              >
                <div style={{ padding: '12px 12px 10px', borderBottom: '1px solid #EFE7DA' }}>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="text"
                      className="un-input"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search posts or Reels..."
                      style={{
                        width: '100%',
                        fontSize: 12.5,
                        padding: searchQuery ? '7px 28px 7px 10px' : '7px 10px',
                        height: 34,
                        background: '#FFFFFF',
                      }}
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => setSearchQuery('')}
                        style={{
                          position: 'absolute',
                          right: 7,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          width: 18,
                          height: 18,
                          borderRadius: '50%',
                          border: 'none',
                          background: '#E8E0D4',
                          color: '#3D2B1F',
                          fontSize: 12,
                          lineHeight: 1,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: 0,
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>

                  {/* Filter Pills */}
                  <div
                    role="group"
                    aria-label="Filter posts by context status"
                    style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 8, flexWrap: 'wrap' }}
                  >
                    {(
                      [
                        { id: 'all', label: `All (${posts.length})` },
                        { id: 'trained', label: `Trained (${configuredActiveCount})` },
                        { id: 'default', label: `Default AI (${defaultAiCount})` },
                      ] as const
                    ).map((tab) => {
                      const active = filterMode === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setFilterMode(tab.id)}
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: '3px 9px',
                            borderRadius: 999,
                            border: `1px solid ${active ? '#3D2B1F' : '#E5DCCB'}`,
                            background: active ? '#3D2B1F' : '#FFFDF9',
                            color: active ? '#FFFDF9' : '#6B5A45',
                            cursor: 'pointer',
                          }}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Scrollable Post List */}
                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  {filteredPosts.length === 0 ? (
                    <div
                      style={{
                        textAlign: 'center',
                        padding: '22px 12px',
                        fontSize: 12,
                        color: '#8B7355',
                      }}
                    >
                      No posts match this filter.
                    </div>
                  ) : (
                    filteredPosts.map((post) => {
                      const isSelected = activeMediaId === post.id;
                      const ctx = contextsByMedia[post.id];
                      const isActive = Boolean(ctx?.automation_enabled && ctx?.post_context?.trim());
                      const hasDraftText = Boolean(ctx?.post_context?.trim());
                      return (
                        <button
                          key={post.id}
                          type="button"
                          onClick={() => handleSelectPost(post.id)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            textAlign: 'left',
                            padding: 8,
                            borderRadius: 11,
                            border: isSelected ? '1.5px solid #B45309' : '1px solid #EAE2D6',
                            background: isSelected ? '#FFFBEB' : '#FFFFFF',
                            cursor: 'pointer',
                            width: '100%',
                            minWidth: 0,
                          }}
                        >
                          {post.thumbnail_url || post.media_url ? (
                            <img
                              src={post.thumbnail_url || post.media_url}
                              alt=""
                              style={{
                                width: 40,
                                height: 40,
                                borderRadius: 8,
                                objectFit: 'cover',
                                flexShrink: 0,
                                background: '#F5EFE2',
                              }}
                            />
                          ) : (
                            <div
                              style={{
                                width: 40,
                                height: 40,
                                borderRadius: 8,
                                background: '#F5EFE2',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 9.5,
                                fontWeight: 700,
                                color: '#8B7355',
                                flexShrink: 0,
                              }}
                            >
                              {post.media_type === 'VIDEO' ? 'REEL' : 'POST'}
                            </div>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div
                              style={{
                                fontSize: 12,
                                fontWeight: 600,
                                color: '#3D2B1F',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {post.caption?.trim() || `Media ${post.id.slice(-6)}`}
                            </div>
                            <div
                              style={{
                                marginTop: 3,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 5,
                                flexWrap: 'wrap',
                              }}
                            >
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  background: '#F5EFE2',
                                  color: '#6E5A47',
                                }}
                              >
                                {post.media_type === 'VIDEO' ? 'REEL' : 'POST'}
                              </span>
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: isActive ? '#ECFDF5' : '#F1F5F9',
                                  color: isActive ? '#047857' : hasDraftText ? '#475569' : '#64748B',
                                }}
                              >
                                {isActive ? 'Active' : hasDraftText ? 'Paused' : 'Default AI'}
                              </span>
                              {post.timestamp && (
                                <span style={{ fontSize: 9.5, color: '#8B7355' }}>
                                  {new Date(post.timestamp).toLocaleDateString(undefined, {
                                    month: 'short',
                                    day: 'numeric',
                                  })}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right Pane: Focused Context Editor */}
              <div
                style={{
                  flex: '1 1 360px',
                  minWidth: 0,
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  {/* Selected Post Header Card */}
                  {activeMediaId && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 12,
                        background: '#FAF6EE',
                        border: '1px solid #E8DFCE',
                      }}
                    >
                      {(selectedPost?.thumbnail_url || selectedPost?.media_url) && (
                        <img
                          src={selectedPost.thumbnail_url || selectedPost.media_url}
                          alt={selectedPost.caption || 'Selected Instagram post'}
                          style={{
                            width: 48,
                            height: 48,
                            borderRadius: 9,
                            objectFit: 'cover',
                            flexShrink: 0,
                            background: '#EFE7DA',
                          }}
                        />
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                            marginBottom: 4,
                          }}
                        >
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 800,
                              textTransform: 'uppercase',
                              letterSpacing: '0.04em',
                              color: '#B45309',
                            }}
                          >
                            Configuring Post
                          </span>
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 4,
                              background: '#EFE7DA',
                              color: '#5D4330',
                            }}
                          >
                            {selectedPost?.media_type === 'VIDEO' ? 'REEL' : 'POST'}
                          </span>
                          {selectedPost?.timestamp && (
                            <span style={{ fontSize: 11, color: '#8B7355' }}>
                              {new Date(selectedPost.timestamp).toLocaleString(undefined, {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          )}
                          <span style={{ fontSize: 10.5, color: '#8B7355', fontFamily: 'monospace' }}>
                            ID: {activeMediaId}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: '#3D2B1F',
                            lineHeight: 1.4,
                            wordBreak: 'break-word',
                            display: '-webkit-box',
                            WebkitLineClamp: 3,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {selectedPost?.caption?.trim() || `Media ${activeMediaId}`}
                        </div>
                      </div>
                      {selectedPost?.permalink && (
                        <a
                          href={selectedPost.permalink}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            fontSize: 11.5,
                            fontWeight: 700,
                            color: '#B45309',
                            textDecoration: 'none',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                          }}
                        >
                          View on Instagram ↗
                        </a>
                      )}
                    </div>
                  )}

                  {/* Quick-Insert Starter Chips */}
                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: '#8B7355',
                        marginBottom: 6,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                      }}
                    >
                      Quick-Insert Templates
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {QUICK_INSERT_CHIPS.map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() => handleQuickInsert(chip.snippet)}
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            padding: '5px 10px',
                            borderRadius: 999,
                            border: '1px solid #E2D5BE',
                            background: '#FAF6EE',
                            color: '#4A3728',
                            cursor: 'pointer',
                          }}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Context Textarea */}
                  <div className="un-field" style={{ marginBottom: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
                    <label
                      className="un-label"
                      htmlFor="ig-post-context-textarea"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span>{POST_CONTEXT_LABEL}</span>
                      <span style={{ fontSize: 11, fontWeight: 500, color: '#8B7355' }}>
                        {postContext.length} / {MAX_POST_CONTEXT_LENGTH}
                      </span>
                    </label>
                    <p style={{ fontSize: 12, color: '#6E5A47', margin: '0 0 8px', lineHeight: 1.45 }}>
                      {POST_CONTEXT_DESCRIPTION}
                    </p>
                    <textarea
                      ref={textareaRef}
                      id="ig-post-context-textarea"
                      className="un-input un-textarea"
                      rows={7}
                      maxLength={MAX_POST_CONTEXT_LENGTH}
                      placeholder={POST_CONTEXT_PLACEHOLDER}
                      value={postContext}
                      onChange={(e) => handleContextChange(e.target.value)}
                      aria-invalid={Boolean(validationError)}
                      aria-describedby={validationError ? 'ig-post-context-error' : undefined}
                      style={{
                        minHeight: 165,
                        flex: 1,
                        background: '#FFFFFF',
                        border: validationError ? '1.5px solid #DC2626' : undefined,
                        boxShadow: validationError ? '0 0 0 3px rgba(220, 38, 38, 0.12)' : undefined,
                      }}
                    />
                    {validationError && (
                      <p
                        id="ig-post-context-error"
                        role="alert"
                        style={{
                          margin: '6px 0 0',
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: '#DC2626',
                        }}
                      >
                        {validationError}
                      </p>
                    )}
                  </div>
                </div>

                {/* Sticky Bottom Action Bar */}
                <div
                  style={{
                    padding: '12px 18px',
                    borderTop: '1px solid #EFE7DA',
                    background: '#FAF6EE',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        cursor: 'pointer',
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: '#3D2B1F',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={automationEnabled}
                        onChange={(e) => handleToggleEnabled(e.target.checked)}
                        style={{ width: 15, height: 15, accentColor: '#047857', cursor: 'pointer' }}
                      />
                      <span>Use this context when replying</span>
                    </label>
                    {savedRecord?.updated_at && (
                      <span style={{ fontSize: 10.5, color: '#8B7355', marginLeft: 23 }}>
                        Last updated {new Date(savedRecord.updated_at).toLocaleDateString()}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {postContext.trim().length > 0 && (
                      <button
                        type="button"
                        className="un-btn un-btn-secondary"
                        onClick={() => handleContextChange('')}
                        disabled={saving}
                        style={{ fontSize: 12, padding: '6px 12px' }}
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      className="un-btn un-btn-secondary"
                      onClick={() => setIsDrawerOpen(false)}
                      style={{ fontSize: 12, padding: '6px 12px' }}
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      className="un-btn un-btn-primary"
                      onClick={handleSave}
                      disabled={saving || !activeMediaId}
                      style={{ minWidth: 145, fontSize: 12.5 }}
                    >
                      {saving ? 'Saving Context…' : 'Save Post Context'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default PostContextPanel;
