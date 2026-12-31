'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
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

  const activeMediaId = selectedMediaId;

  const selectedPost = useMemo(
    () => posts.find((p) => p.id === activeMediaId) || null,
    [posts, activeMediaId]
  );

  const savedRecord = activeMediaId ? contextsByMedia[activeMediaId] : undefined;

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

  const configuredActiveCount = useMemo(
    () =>
      Object.values(contextsByMedia).filter(
        (c) => c.automation_enabled && c.post_context.trim().length > 0
      ).length,
    [contextsByMedia]
  );

  return (
    <div className="un-card" style={{ marginBottom: 22 }}>
      <div className="un-card-header" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="un-card-title">
          <div className="un-card-title-icon" style={{ background: '#FEF3C7', color: '#B45309' }}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M2.5 3.5h11v9h-11v-9z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              <path d="M5 6.5h6M5 9.5h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </div>
          <span>Post-Specific Context Intelligence</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              color: configuredActiveCount > 0 ? '#047857' : '#6E5A47',
              background: configuredActiveCount > 0 ? '#ECFDF5' : '#FAF6EE',
              border: `1px solid ${configuredActiveCount > 0 ? '#A7F3D0' : '#E8DFCE'}`,
              padding: '3px 9px',
              borderRadius: 999,
            }}
          >
            {configuredActiveCount > 0
              ? `${configuredActiveCount} post${configuredActiveCount === 1 ? '' : 's'} with context`
              : 'Optional — enhances AI replies'}
          </span>
          <button
            type="button"
            className="un-btn un-btn-secondary"
            onClick={() => void loadData()}
            disabled={loading}
            title={loading ? 'Refreshing posts…' : 'Refresh Posts'}
            aria-label={loading ? 'Refreshing posts' : 'Refresh Posts'}
            style={{ padding: '6px', minWidth: 30, height: 30, justifyContent: 'center' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {loading ? (
        <div style={{ fontSize: 13, color: '#8B7355', padding: '12px 0' }}>
          Loading Instagram posts and saved contexts…
        </div>
      ) : posts.length === 0 ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            gap: 10,
            padding: '24px 18px',
            borderRadius: 12,
            background: '#FAF6EE',
            border: '1px dashed #E2D5BE',
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 700, color: '#3D2B1F' }}>
            No posts to attach a post context
          </div>
          <p style={{ fontSize: 12.5, color: '#6E5A47', margin: 0, maxWidth: 420, lineHeight: 1.45 }}>
            Publish an Instagram post or Reel first, then come back here to add post-specific context for AI replies.
          </p>
          <Link
            href="/dashboard/studio"
            className="un-btn un-btn-primary"
            style={{
              textDecoration: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              marginTop: 4,
            }}
          >
            Publish a New Post
          </Link>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Post Selector */}
          <div>
            <label className="un-label">Select Instagram Post or Reel</label>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: 10,
                maxHeight: 220,
                overflowY: 'auto',
                padding: 2,
              }}
            >
              {posts.map((post) => {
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
                      gap: 10,
                      textAlign: 'left',
                      padding: 8,
                      borderRadius: 12,
                      border: isSelected ? '1.5px solid #B45309' : '1px solid #E8DFCE',
                      background: isSelected ? '#FFFBEB' : '#FFFEFC',
                      cursor: 'pointer',
                      width: '100%',
                      minWidth: 0,
                    }}
                  >
                    {post.thumbnail_url || post.media_url ? (
                      <img
                        src={post.thumbnail_url || post.media_url}
                        alt={post.caption || 'Instagram post'}
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 8,
                          objectFit: 'cover',
                          flexShrink: 0,
                          background: '#F5EFE2',
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 8,
                          background: '#F5EFE2',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 10,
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
                      <div style={{ marginTop: 3, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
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
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '1px 6px',
                            borderRadius: 999,
                            background: isActive ? '#ECFDF5' : hasDraftText ? '#F1F5F9' : '#F1F5F9',
                            color: isActive ? '#047857' : hasDraftText ? '#475569' : '#64748B',
                          }}
                        >
                          {isActive ? 'Context Active' : hasDraftText ? 'Context Paused' : 'Default AI'}
                        </span>
                        {post.timestamp && (
                          <span style={{ fontSize: 10, color: '#8B7355' }}>
                            {new Date(post.timestamp).toLocaleString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Post Confirmation Banner */}
          {activeMediaId && (
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 12,
                padding: '10px 12px',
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
                    borderRadius: 8,
                    objectFit: 'cover',
                    flexShrink: 0,
                    background: '#EFE7DA',
                  }}
                />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 }}>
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

          {/* Mandatory Post Context Field */}
          <div className="un-field" style={{ position: 'relative', marginBottom: 0 }}>
            <FeatureDiscoveryCallout
              visible={!suppressHint && !loading && posts.length > 0 && postContextHint.visible}
              testId="hint-post-context"
              eyebrow="Make AI Sound Like You"
              message="Add prices, links & FAQs for this post so replies read like you wrote them."
              pointer="bottom-left"
              placement="above-left"
              actionLabel="Write"
              onAction={() => {
                textareaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                textareaRef.current?.focus();
              }}
              onDismiss={postContextHint.dismiss}
            />
            <label
              className="un-label"
              htmlFor="ig-post-context-textarea"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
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
              rows={4}
              maxLength={MAX_POST_CONTEXT_LENGTH}
              placeholder={POST_CONTEXT_PLACEHOLDER}
              value={postContext}
              onChange={(e) => handleContextChange(e.target.value)}
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? 'ig-post-context-error' : undefined}
              style={{
                minHeight: 108,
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

          {/* Per-post Enable Toggle & Save CTA */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
              paddingTop: 10,
              borderTop: '1px solid #EFE7DA',
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 600,
                color: '#3D2B1F',
              }}
            >
              <input
                type="checkbox"
                checked={automationEnabled}
                onChange={(e) => handleToggleEnabled(e.target.checked)}
                style={{ width: 16, height: 16, accentColor: '#047857', cursor: 'pointer' }}
              />
              <span>
                Use this post context when replying to {selectedPost ? 'this post' : 'this media ID'}
              </span>
            </label>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {savedRecord?.updated_at && (
                <span style={{ fontSize: 11, color: '#8B7355' }}>
                  Updated {new Date(savedRecord.updated_at).toLocaleDateString()}
                </span>
              )}
              <button
                type="button"
                className="un-btn un-btn-primary"
                onClick={handleSave}
                disabled={saving || !activeMediaId}
                style={{ minWidth: 150 }}
              >
                {saving ? 'Saving Context…' : 'Save Post Context'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default PostContextPanel;
