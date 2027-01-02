import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StoryReactionsPanel } from '../StoryReactionsPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('StoryReactionsPanel', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('displays account webhook status, stats, Story events ledger, and syncs on refreshToken increment without per-section refresh buttons', async () => {
    const syncCalls: string[] = [];
    const onToast = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/instagram/stories/activity')) {
          return {
            ok: true,
            json: async () => ({
              stats: {
                total: 2,
                reactions: 1,
                likes: 1,
                replies: 1,
                autoReplied: 2,
                flagged: 0,
                failed: 0,
              },
              accounts: [
                {
                  connectionId: 'c1',
                  username: 'avadika_senakkay',
                  displayName: 'Avadika',
                  platformUserId: 'ig-1',
                  subscribedFields: ['comments', 'messages', 'messaging_reactions'],
                  hasMessages: true,
                  hasReactions: true,
                },
              ],
              activeStories: [
                {
                  id: 'st-1',
                  title: 'Launch Story',
                  status: 'published',
                  reactionsEnabled: true,
                  positiveReactionEmoji: '❤️',
                  autoReplyStoryMessages: true,
                  updatedAt: '2026-12-21T12:00:00Z',
                },
              ],
              events: [
                {
                  id: 'e1',
                  messageId: 'm1',
                  senderId: 's1',
                  senderUsername: 'private_tester',
                  messageText: '❤️',
                  eventType: 'like',
                  classification: 'positive',
                  aiReply: '❤️',
                  autoReplied: true,
                  escalated: false,
                  failed: false,
                  deliveryStatus: 'sent',
                  reasoning: '[Story Reaction] Sent emoji reply ❤️',
                  createdAt: '2026-12-21T12:05:00Z',
                },
                {
                  id: 'e2',
                  messageId: 'm2',
                  senderId: 's2',
                  senderUsername: 'public_tester',
                  messageText: 'Awesome drop!',
                  eventType: 'reply',
                  classification: 'greeting',
                  aiReply: 'Thank you! Really glad you liked it.',
                  autoReplied: true,
                  escalated: false,
                  failed: false,
                  deliveryStatus: 'sent',
                  reasoning: '[Story Reply — "Launch Story"] Positive feedback',
                  createdAt: '2026-12-21T12:06:00Z',
                },
              ],
            }),
          };
        }
        if (url === '/api/instagram/stories/sync' && init?.method === 'POST') {
          syncCalls.push(url);
          return {
            ok: true,
            json: async () => ({
              ok: true,
              accountsChecked: 1,
              conversationsScanned: 5,
              storyEventsFound: 2,
              newEventsProcessed: 1,
              repliesSent: 1,
              flaggedCount: 0,
              failedCount: 0,
              accounts: [{ username: 'avadika_senakkay', apiError: null }],
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <StoryReactionsPanel
          workspaceId="ws-1"
          onToast={onToast}
          refreshToken={0}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="story-stat-total"]')?.textContent).toBe('2');
    expect(container.querySelector('[data-testid="story-stat-reactions"]')?.textContent).toBe('1');
    expect(container.querySelector('[data-testid="story-stat-replies"]')?.textContent).toBe('1');
    expect(container.querySelector('[data-testid="story-webhook-account-c1"]')?.textContent).toContain('reactions: ON');
    expect(container.textContent).toContain('@private_tester');
    expect(container.textContent).toContain('@public_tester');
    expect(container.textContent).toContain('Launch Story');
    expect(container.querySelector('[data-testid="sync-story-reactions-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="resync-story-webhooks-btn"]')).toBeNull();
    expect(syncCalls).toEqual([]);

    // Increment refreshToken (simulating top-header master refresh)
    await act(async () => {
      root.render(
        <StoryReactionsPanel
          workspaceId="ws-1"
          onToast={onToast}
          refreshToken={1}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(syncCalls).toEqual(['/api/instagram/stories/sync']);
    expect(onToast).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
  });

  it('requests filtered activity when filter pills are clicked', async () => {
    const activityUrls: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/instagram/stories/activity')) {
          activityUrls.push(url);
          return {
            ok: true,
            json: async () => ({
              stats: { total: 3, reactions: 1, likes: 1, replies: 1, autoReplied: 2, flagged: 1, failed: 0 },
              accounts: [],
              activeStories: [],
              events: [],
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <StoryReactionsPanel
          workspaceId="ws-1"
          onToast={vi.fn()}
          refreshToken={0}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      (container.querySelector('[data-testid="story-activity-filter-replies"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(activityUrls.some((u) => u.includes('filter=replies'))).toBe(true);

    await act(async () => {
      (container.querySelector('[data-testid="story-activity-filter-flagged"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(activityUrls.some((u) => u.includes('filter=flagged'))).toBe(true);

    act(() => {
      root.unmount();
    });
  });

  it('displays Meta API diagnostics when refreshToken-triggered sync returns account errors', async () => {
    const syncCalls: string[] = [];
    const activityUrls: string[] = [];
    const onToast = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/instagram/stories/activity')) {
          activityUrls.push(url);
          return {
            ok: true,
            json: async () => ({
              stats: { total: 0, reactions: 0, likes: 0, replies: 0, autoReplied: 0, flagged: 0, failed: 0 },
              accounts: [],
              activeStories: [],
              events: [],
            }),
          };
        }
        if (url === '/api/instagram/stories/sync' && init?.method === 'POST') {
          syncCalls.push(url);
          return {
            ok: true,
            json: async () => ({
              ok: true,
              accountsChecked: 1,
              conversationsScanned: 0,
              storyEventsFound: 0,
              newEventsProcessed: 0,
              repliesSent: 0,
              flaggedCount: 0,
              failedCount: 0,
              accounts: [{ username: 'demo_brand', apiError: 'Permissions error (#10)' }],
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <StoryReactionsPanel
          workspaceId="ws-1"
          onToast={onToast}
          refreshToken={2}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Mounting directly with a non-zero refreshToken must NOT trigger a spurious sync
    expect(syncCalls).toEqual([]);
    expect(container.querySelector('.sr-empty')?.textContent).toContain('Use the Refresh icon in the top header');

    const beforeCount = activityUrls.length;
    await act(async () => {
      root.render(
        <StoryReactionsPanel
          workspaceId="ws-1"
          onToast={onToast}
          refreshToken={3}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(syncCalls).toEqual(['/api/instagram/stories/sync']);
    expect(activityUrls.length).toBeGreaterThan(beforeCount);
    expect(activityUrls[activityUrls.length - 1]).toContain('checkWebhooks=true');
    expect(container.querySelector('[data-testid="story-sync-diagnostics"]')?.textContent).toContain(
      'Permissions error (#10)'
    );
    expect(onToast).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
  });
});
