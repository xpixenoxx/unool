'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  normalizePostScope,
  normalizeSelectedPostIds,
  type AutomationPostScope,
  type PostScopePlatform,
} from '@/lib/services/automation/postScope';

interface PlatformPostItem {
  id: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
}

export interface AutomationPostScopeCardProps {
  platform: PostScopePlatform;
  workspaceId: string;
  postScope?: AutomationPostScope;
  selectedPostIds?: string[];
  disabled?: boolean;
  onChange: (next: { postScope: AutomationPostScope; selectedPostIds: string[] }) => void;
}

const PLATFORM_META: Record<
  PostScopePlatform,
  { label: string; endpoint: string; accentBg: string; accentColor: string; itemNoun: string }
> = {
  instagram: {
    label: 'Instagram',
    endpoint: '/api/instagram/posts',
    accentBg: '#FDF2F8',
    accentColor: '#DB2777',
    itemNoun: 'comments',
  },
  facebook: {
    label: 'Facebook',
    endpoint: '/api/facebook/posts',
    accentBg: '#EFF6FF',
    accentColor: '#1877F2',
    itemNoun: 'comments',
  },
  threads: {
    label: 'Threads',
    endpoint: '/api/threads/posts',
    accentBg: '#F1F5F9',
    accentColor: '#0F172A',
    itemNoun: 'replies',
  },
};

export function AutomationPostScopeCard({
  platform,
  workspaceId,
  postScope: rawPostScope,
  selectedPostIds: rawSelectedPostIds,
  disabled = false,
  onChange,
}: AutomationPostScopeCardProps) {
  const meta = PLATFORM_META[platform];
  const postScope = normalizePostScope(rawPostScope);
  const selectedPostIds = useMemo(
    () => normalizeSelectedPostIds(rawSelectedPostIds),
    [rawSelectedPostIds]
  );
  const selectedSet = useMemo(() => new Set(selectedPostIds), [selectedPostIds]);

  const [posts, setPosts] = useState<PlatformPostItem[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const loadPosts = useCallback(async () => {
    if (!workspaceId) return;
    setLoadingPosts(true);
    setLoadError(null);
    try {
      const res = await fetch(`${meta.endpoint}?workspaceId=${encodeURIComponent(workspaceId)}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setLoadError(errData.error || `Could not load ${meta.label} posts`);
        return;
      }
      const data = await res.json();
      setPosts(Array.isArray(data?.posts) ? data.posts : []);
      setHasLoaded(true);
    } catch {
      setLoadError(`Network error loading ${meta.label} posts`);
    } finally {
      setLoadingPosts(false);
    }
  }, [meta.endpoint, meta.label, workspaceId]);

  useEffect(() => {
    if (postScope === 'selected' && !hasLoaded && !loadingPosts) {
      void loadPosts();
    }
  }, [postScope, hasLoaded, loadingPosts, loadPosts]);

  const filteredPosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return posts;
    return posts.filter(
      (p) =>
        (p.caption || '').toLowerCase().includes(q) ||
        String(p.id || '').toLowerCase().includes(q) ||
        String(p.media_type || '').toLowerCase().includes(q)
    );
  }, [posts, searchQuery]);

  const handleModeChange = (nextScope: AutomationPostScope) => {
    if (disabled || nextScope === postScope) return;
    onChange({ postScope: nextScope, selectedPostIds });
  };

  const togglePostId = (postId: string) => {
    if (disabled) return;
    const next = selectedSet.has(postId)
      ? selectedPostIds.filter((id) => id !== postId)
      : [...selectedPostIds, postId];
    onChange({ postScope: 'selected', selectedPostIds: normalizeSelectedPostIds(next) });
  };

  const handleSelectAllVisible = () => {
    if (disabled || filteredPosts.length === 0) return;
    const next = normalizeSelectedPostIds([
      ...selectedPostIds,
      ...filteredPosts.map((p) => p.id),
    ]);
    onChange({ postScope: 'selected', selectedPostIds: next });
  };

  const handleClearSelection = () => {
    if (disabled || selectedPostIds.length === 0) return;
    onChange({ postScope: 'selected', selectedPostIds: [] });
  };

  return (
    <div className="un-card" style={{ marginBottom: 20 }}>
      <div className="un-card-header" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="un-card-title">
          <div
            className="un-card-title-icon"
            style={{ background: meta.accentBg, color: meta.accentColor }}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <rect x="2" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.5" />
              <rect x="9" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.5" />
              <rect x="2" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.5" />
              <path d="M9.5 11.5L11 13L14 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div>
            <span>Post Automation Scope</span>
            <div style={{ fontSize: 11.5, fontWeight: 500, color: '#8B7355', marginTop: 1 }}>
              Choose whether AI auto-replies run on all {meta.label} posts or only specific posts you select.
            </div>
          </div>
        </div>
        {postScope === 'selected' && (
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 700,
              padding: '3px 10px',
              borderRadius: 20,
              background: selectedPostIds.length > 0 ? '#ECFDF5' : '#FEF3C7',
              color: selectedPostIds.length > 0 ? '#047857' : '#92400E',
              border: `1px solid ${selectedPostIds.length > 0 ? '#A7F3D0' : '#FDE68A'}`,
            }}
          >
            {selectedPostIds.length} {selectedPostIds.length === 1 ? 'post' : 'posts'} selected
          </span>
        )}
      </div>

      {/* Mode Selector */}
      <div
        role="radiogroup"
        aria-label={`${meta.label} post automation scope`}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 10,
        }}
      >
        <button
          type="button"
          role="radio"
          aria-checked={postScope === 'all'}
          disabled={disabled}
          onClick={() => handleModeChange('all')}
          style={{
            textAlign: 'left',
            padding: '12px 14px',
            borderRadius: 12,
            border: `1.5px solid ${postScope === 'all' ? '#3D2B1F' : '#E8E0D4'}`,
            background: postScope === 'all' ? '#FAF6EE' : '#FFFDF9',
            cursor: disabled ? 'not-allowed' : 'pointer',
            transition: 'all 0.15s ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                border: `2px solid ${postScope === 'all' ? '#3D2B1F' : '#C4B5A0'}`,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {postScope === 'all' && (
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#3D2B1F' }} />
              )}
            </span>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#3D2B1F' }}>All Posts</span>
          </div>
          <p style={{ fontSize: 11.5, color: '#8B7355', margin: '5px 0 0 24px', lineHeight: 1.4 }}>
            Auto-reply to new {meta.itemNoun} across every {meta.label} post (past &amp; upcoming).
          </p>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={postScope === 'selected'}
          disabled={disabled}
          onClick={() => handleModeChange('selected')}
          style={{
            textAlign: 'left',
            padding: '12px 14px',
            borderRadius: 12,
            border: `1.5px solid ${postScope === 'selected' ? '#3D2B1F' : '#E8E0D4'}`,
            background: postScope === 'selected' ? '#FAF6EE' : '#FFFDF9',
            cursor: disabled ? 'not-allowed' : 'pointer',
            transition: 'all 0.15s ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                border: `2px solid ${postScope === 'selected' ? '#3D2B1F' : '#C4B5A0'}`,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {postScope === 'selected' && (
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#3D2B1F' }} />
              )}
            </span>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#3D2B1F' }}>Selected Posts Only</span>
          </div>
          <p style={{ fontSize: 11.5, color: '#8B7355', margin: '5px 0 0 24px', lineHeight: 1.4 }}>
            Only run auto-replies on the specific {meta.label} posts you choose below.
          </p>
        </button>
      </div>

      {/* Post Picker (shown when Selected Posts Only is active) */}
      {postScope === 'selected' && (
        <div
          style={{
            marginTop: 14,
            paddingTop: 14,
            borderTop: '1px solid #F0EBE3',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              marginBottom: 10,
            }}
          >
            <input
              type="text"
              className="un-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${meta.label} posts by caption...`}
              style={{ flex: '1 1 200px', minWidth: 180, fontSize: 12.5, padding: '7px 12px', height: 34 }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="un-btn un-btn-secondary"
                disabled={disabled || filteredPosts.length === 0}
                onClick={handleSelectAllVisible}
                style={{ fontSize: 11.5, padding: '5px 10px' }}
              >
                Select All
              </button>
              <button
                type="button"
                className="un-btn un-btn-secondary"
                disabled={disabled || selectedPostIds.length === 0}
                onClick={handleClearSelection}
                style={{ fontSize: 11.5, padding: '5px 10px' }}
              >
                Clear
              </button>
              <button
                type="button"
                className="un-btn un-btn-secondary"
                onClick={() => void loadPosts()}
                disabled={loadingPosts}
                title={`Refresh ${meta.label} posts`}
                aria-label={`Refresh ${meta.label} posts`}
                style={{
                  width: 32,
                  height: 32,
                  padding: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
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
                  style={loadingPosts ? { animation: 'spin 1s linear infinite' } : undefined}
                >
                  <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                  <path d="M21 3v5h-5" />
                </svg>
              </button>
            </div>
          </div>

          {selectedPostIds.length === 0 && (
            <div
              style={{
                fontSize: 12,
                color: '#92400E',
                background: '#FFFBEB',
                border: '1px solid #FDE68A',
                borderRadius: 10,
                padding: '8px 12px',
                marginBottom: 10,
              }}
            >
              No posts selected yet — {meta.label} {meta.itemNoun} automation will stay paused until you pick at least one post below.
            </div>
          )}

          {loadError && (
            <div
              style={{
                fontSize: 12,
                color: '#B91C1C',
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                borderRadius: 10,
                padding: '8px 12px',
                marginBottom: 10,
              }}
            >
              {loadError}
            </div>
          )}

          {loadingPosts && posts.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '24px 12px', color: '#8B7355', fontSize: 12.5 }}>
              Loading {meta.label} posts...
            </div>
          ) : filteredPosts.length === 0 ? (
            <div
              style={{
                textAlign: 'center',
                padding: '24px 16px',
                borderRadius: 12,
                border: '1px dashed #D5CCA8',
                background: '#FFFDF9',
                color: '#8B7355',
                fontSize: 12.5,
              }}
            >
              {posts.length === 0
                ? `No ${meta.label} posts found yet. Publish a post or click Refresh once connected.`
                : 'No posts match your search.'}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
                gap: 10,
                maxHeight: 300,
                overflowY: 'auto',
                paddingRight: 2,
              }}
            >
              {filteredPosts.map((post) => {
                const isSelected = selectedSet.has(post.id);
                const thumb = post.thumbnail_url || post.media_url;
                const formattedDate = post.timestamp
                  ? new Date(post.timestamp).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                    })
                  : '';

                return (
                  <button
                    key={post.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => togglePostId(post.id)}
                    aria-pressed={isSelected}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: 10,
                      borderRadius: 12,
                      border: `1.5px solid ${isSelected ? '#3D2B1F' : '#E8E0D4'}`,
                      background: isSelected ? '#FAF6EE' : '#FFFFFF',
                      textAlign: 'left',
                      cursor: disabled ? 'not-allowed' : 'pointer',
                      transition: 'all 0.12s ease',
                    }}
                  >
                    <span
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 5,
                        border: `1.5px solid ${isSelected ? '#3D2B1F' : '#C4B5A0'}`,
                        background: isSelected ? '#3D2B1F' : '#FFFFFF',
                        color: '#FFFFFF',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        marginTop: 2,
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      {isSelected ? '✓' : ''}
                    </span>

                    {thumb ? (
                      <img
                        src={thumb}
                        alt=""
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 8,
                          objectFit: 'cover',
                          flexShrink: 0,
                          border: '1px solid #EAE2D6',
                          background: '#F5EFE6',
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 8,
                          flexShrink: 0,
                          background: meta.accentBg,
                          color: meta.accentColor,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 11,
                          fontWeight: 700,
                        }}
                      >
                        POST
                      </div>
                    )}

                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: '#3D2B1F',
                          lineHeight: 1.35,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                          wordBreak: 'break-word',
                        }}
                      >
                        {post.caption?.trim() || `${meta.label} post`}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          marginTop: 4,
                          fontSize: 10.5,
                          color: '#8B7355',
                        }}
                      >
                        {post.media_type && (
                          <span
                            style={{
                              padding: '1px 6px',
                              borderRadius: 6,
                              background: '#F5EFE2',
                              fontWeight: 600,
                            }}
                          >
                            {post.media_type.replace('_ALBUM', '').replace('_POST', '')}
                          </span>
                        )}
                        {formattedDate && <span>{formattedDate}</span>}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
