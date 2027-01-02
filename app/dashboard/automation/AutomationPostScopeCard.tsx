'use client';

import React, { useState, useEffect, useCallback, useMemo, useId, useRef } from 'react';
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
  refreshToken?: number;
  hideRefreshButton?: boolean;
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
  refreshToken = 0,
  hideRefreshButton = false,
  onChange,
}: AutomationPostScopeCardProps) {
  const pickerRegionId = useId();
  const meta = PLATFORM_META[platform];
  const postScope = normalizePostScope(rawPostScope);
  const selectedPostIds = useMemo(
    () => normalizeSelectedPostIds(rawSelectedPostIds),
    [rawSelectedPostIds]
  );

  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [draftSelectedIds, setDraftSelectedIds] = useState<string[]>(selectedPostIds);
  const [showSelectedOnlyFilter, setShowSelectedOnlyFilter] = useState(false);
  const [posts, setPosts] = useState<PlatformPostItem[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const lastRefreshTokenRef = useRef<number>(refreshToken);

  // Keep draft selection synced with persisted props whenever the picker is closed
  useEffect(() => {
    if (!isPickerOpen) {
      setDraftSelectedIds(selectedPostIds);
    }
  }, [isPickerOpen, selectedPostIds]);

  const draftSelectedSet = useMemo(() => new Set(draftSelectedIds), [draftSelectedIds]);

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
    if (isPickerOpen && !hasLoaded && !loadingPosts) {
      void loadPosts();
    }
  }, [isPickerOpen, hasLoaded, loadingPosts, loadPosts]);

  useEffect(() => {
    if (refreshToken <= lastRefreshTokenRef.current) return;
    lastRefreshTokenRef.current = refreshToken;
    if (isPickerOpen) {
      void loadPosts();
    } else {
      setHasLoaded(false);
    }
  }, [refreshToken, isPickerOpen, loadPosts]);

  // Reset selected-only filter if draft selection becomes empty
  useEffect(() => {
    if (draftSelectedIds.length === 0 && showSelectedOnlyFilter) {
      setShowSelectedOnlyFilter(false);
    }
  }, [draftSelectedIds.length, showSelectedOnlyFilter]);

  const filteredPosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return posts.filter((p) => {
      if (showSelectedOnlyFilter && !draftSelectedSet.has(p.id)) {
        return false;
      }
      if (!q) return true;
      return (
        (p.caption || '').toLowerCase().includes(q) ||
        String(p.id || '').toLowerCase().includes(q) ||
        String(p.media_type || '').toLowerCase().includes(q)
      );
    });
  }, [posts, searchQuery, showSelectedOnlyFilter, draftSelectedSet]);

  const handleOpenPicker = () => {
    if (disabled) return;
    setDraftSelectedIds(selectedPostIds);
    setIsPickerOpen(true);
  };

  const handleCancelPicker = () => {
    setDraftSelectedIds(selectedPostIds);
    setShowSelectedOnlyFilter(false);
    setIsPickerOpen(false);
  };

  const handleTogglePicker = () => {
    if (isPickerOpen) {
      handleCancelPicker();
    } else {
      handleOpenPicker();
    }
  };

  const togglePostId = (postId: string) => {
    if (disabled) return;
    setDraftSelectedIds((prev) =>
      prev.includes(postId)
        ? prev.filter((id) => id !== postId)
        : normalizeSelectedPostIds([...prev, postId])
    );
  };

  const handleSelectAllVisible = () => {
    if (disabled || filteredPosts.length === 0) return;
    setDraftSelectedIds((prev) =>
      normalizeSelectedPostIds([...prev, ...filteredPosts.map((p) => p.id)])
    );
  };

  const handleClearSelection = () => {
    if (disabled || draftSelectedIds.length === 0) return;
    setDraftSelectedIds([]);
  };

  const handleApplySelected = () => {
    if (disabled || draftSelectedIds.length === 0) return;
    const normalized = normalizeSelectedPostIds(draftSelectedIds);
    onChange({ postScope: 'selected', selectedPostIds: normalized });
    setShowSelectedOnlyFilter(false);
    setIsPickerOpen(false);
  };

  const handleApplyAllPosts = () => {
    if (disabled) return;
    onChange({ postScope: 'all', selectedPostIds });
    setShowSelectedOnlyFilter(false);
    setIsPickerOpen(false);
  };

  const iconPalette =
    postScope === 'all'
      ? { bg: meta.accentBg, color: meta.accentColor }
      : selectedPostIds.length > 0
        ? { bg: '#ECFDF5', color: '#047857' }
        : { bg: '#FEF3C7', color: '#B45309' };

  const draftCountLabel = `${draftSelectedIds.length} ${draftSelectedIds.length === 1 ? 'post' : 'posts'}`;
  const selectedCountLabel = `${selectedPostIds.length} selected ${meta.label} ${selectedPostIds.length === 1 ? 'post' : 'posts'}`;

  return (
    <div
      style={{
        marginBottom: 18,
        borderRadius: 14,
        border: '1px solid #E8E0D4',
        background: '#FFFDF9',
        boxShadow: '0 1px 2px rgba(61, 43, 31, 0.04)',
        overflow: 'hidden',
      }}
    >
      {/* Compact Info Banner Row */}
      <div
        style={{
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            minWidth: 0,
            flex: '1 1 260px',
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 28,
              height: 28,
              borderRadius: '50%',
              background: iconPalette.bg,
              color: iconPalette.color,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <line x1="12" y1="11" x2="12" y2="16" />
              <circle cx="12" cy="7.5" r="0.8" fill="currentColor" stroke="none" />
            </svg>
          </span>

          <div
            style={{
              fontSize: 13,
              lineHeight: 1.45,
              color: '#3D2B1F',
              fontWeight: 500,
              minWidth: 0,
            }}
          >
            {postScope === 'all' ? (
              <>
                <span>Currently automation is applied to all {meta.label} posts. </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={handleTogglePicker}
                  style={{
                    color: meta.accentColor,
                    fontWeight: 600,
                    textDecoration: 'underline',
                    textUnderlineOffset: 2,
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    fontSize: 'inherit',
                    fontFamily: 'inherit',
                  }}
                >
                  Click here to select only specific posts
                </button>
              </>
            ) : selectedPostIds.length > 0 ? (
              <>
                <span>Currently automation is applied only to </span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '1px 8px',
                    borderRadius: 999,
                    background: '#ECFDF5',
                    color: '#047857',
                    border: '1px solid #A7F3D0',
                    fontSize: 12,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {selectedCountLabel}
                </span>
                <span>.</span>
              </>
            ) : (
              <span>
                No {meta.label} posts selected yet — {meta.itemNoun} automation is paused.
              </span>
            )}
          </div>
        </div>

        {/* Right-side compact controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {postScope === 'selected' && !isPickerOpen && (
            <button
              type="button"
              disabled={disabled}
              onClick={handleApplyAllPosts}
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: '#6B5A45',
                background: '#F5EFE2',
                border: '1px solid #E5DCCB',
                borderRadius: 999,
                padding: '5px 12px',
                cursor: disabled ? 'not-allowed' : 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Apply to all posts
            </button>
          )}

          <button
            type="button"
            disabled={disabled}
            aria-expanded={isPickerOpen}
            aria-controls={pickerRegionId}
            onClick={handleTogglePicker}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 12,
              fontWeight: 600,
              color: isPickerOpen ? '#3D2B1F' : '#4A3728',
              background: isPickerOpen ? '#F0E8DA' : '#FAF6EE',
              border: `1px solid ${isPickerOpen ? '#D5C7AE' : '#E5DCCB'}`,
              borderRadius: 999,
              padding: '5px 12px',
              cursor: disabled ? 'not-allowed' : 'pointer',
              whiteSpace: 'nowrap',
              transition: 'all 0.15s ease',
            }}
          >
            <span>
              {isPickerOpen
                ? 'Close'
                : postScope === 'selected' && selectedPostIds.length > 0
                  ? 'Change posts'
                  : 'Select posts'}
            </span>
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{
                transform: isPickerOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 0.15s ease',
              }}
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>
      </div>

      {/* Collapsible On-Demand Post Picker */}
      {isPickerOpen && (
        <div
          id={pickerRegionId}
          role="region"
          aria-label={`Select specific ${meta.label} posts for automation`}
          style={{
            borderTop: '1px solid #F0EBE3',
            background: '#FCF9F3',
            padding: '14px 16px',
          }}
        >
          {/* Toolbar */}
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
            <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 180 }}>
              <input
                type="text"
                className="un-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search ${meta.label} posts by caption...`}
                style={{
                  width: '100%',
                  fontSize: 12.5,
                  padding: searchQuery ? '7px 30px 7px 12px' : '7px 12px',
                  height: 34,
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: 8,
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
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {draftSelectedIds.length > 0 && (
                <div
                  role="group"
                  aria-label="Filter posts"
                  style={{
                    display: 'inline-flex',
                    padding: 2,
                    borderRadius: 999,
                    background: '#EFE8DA',
                    border: '1px solid #E2D8C6',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setShowSelectedOnlyFilter(false)}
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      padding: '3px 10px',
                      borderRadius: 999,
                      border: 'none',
                      cursor: 'pointer',
                      background: !showSelectedOnlyFilter ? '#FFFDF9' : 'transparent',
                      color: !showSelectedOnlyFilter ? '#3D2B1F' : '#6B5A45',
                    }}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSelectedOnlyFilter(true)}
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      padding: '3px 10px',
                      borderRadius: 999,
                      border: 'none',
                      cursor: 'pointer',
                      background: showSelectedOnlyFilter ? '#FFFDF9' : 'transparent',
                      color: showSelectedOnlyFilter ? '#3D2B1F' : '#6B5A45',
                    }}
                  >
                    Selected ({draftSelectedIds.length})
                  </button>
                </div>
              )}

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
                disabled={disabled || draftSelectedIds.length === 0}
                onClick={handleClearSelection}
                style={{ fontSize: 11.5, padding: '5px 10px' }}
              >
                Clear
              </button>
              {!hideRefreshButton && (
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
              )}
            </div>
          </div>

          {postScope === 'all' && draftSelectedIds.length === 0 && (
            <div
              style={{
                fontSize: 12,
                color: '#6B5A45',
                background: '#F5EFE2',
                border: '1px solid #E5DCCB',
                borderRadius: 10,
                padding: '8px 12px',
                marginBottom: 10,
              }}
            >
              Pick one or more posts below, then click Apply. Your automation stays active on all posts until you apply.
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
                : showSelectedOnlyFilter
                  ? 'No selected posts match your current search.'
                  : 'No posts match your search.'}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(225px, 1fr))',
                gap: 10,
                maxHeight: 280,
                overflowY: 'auto',
                paddingRight: 2,
              }}
            >
              {filteredPosts.map((post) => {
                const isSelected = draftSelectedSet.has(post.id);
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

          {/* Footer Actions */}
          <div
            style={{
              marginTop: 12,
              paddingTop: 12,
              borderTop: '1px solid #ECE5D9',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 600, color: '#6B5A45' }}>
              {draftSelectedIds.length > 0
                ? `${draftCountLabel} selected`
                : 'Select at least 1 post to apply'}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {postScope === 'selected' && (
                <button
                  type="button"
                  className="un-btn un-btn-secondary"
                  disabled={disabled}
                  onClick={handleApplyAllPosts}
                  style={{ fontSize: 12, padding: '6px 12px' }}
                >
                  Apply to all posts
                </button>
              )}
              <button
                type="button"
                className="un-btn un-btn-secondary"
                onClick={handleCancelPicker}
                style={{ fontSize: 12, padding: '6px 12px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={disabled || draftSelectedIds.length === 0}
                onClick={handleApplySelected}
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  padding: '7px 14px',
                  borderRadius: 10,
                  border: 'none',
                  background: disabled || draftSelectedIds.length === 0 ? '#D5CBB8' : '#3D2B1F',
                  color: '#FFFDF9',
                  cursor: disabled || draftSelectedIds.length === 0 ? 'not-allowed' : 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                {draftSelectedIds.length > 0 ? `Apply to ${draftCountLabel}` : 'Apply selection'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
