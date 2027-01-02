import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TriageQueuePanel, type ClassificationStyle, type TriageCategory } from '../TriageQueuePanel';
import type { FlaggedComment } from '../types';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const CLASSIFICATION_STYLES: Record<string, ClassificationStyle> = {
  purchase_intent: { bg: '#FEF3C7', text: '#B45309', dot: '#F59E0B', border: '#FDE68A', label: 'High Intent / Buyer' },
  question: { bg: '#EFF6FF', text: '#1D4ED8', dot: '#3B82F6', border: '#BFDBFE', label: 'Audience Question' },
  unrelated: { bg: '#F8FAFC', text: '#64748B', dot: '#94A3B8', border: '#E2E8F0', label: 'General Conversation' },
};

const sampleItems: FlaggedComment[] = [
  {
    id: 'dm-1',
    item_type: 'dm',
    comment_id: 'c-dm-1',
    comment_text: 'Can we order 50 custom units for our flagship launch?',
    commenter_username: 'maya_designs',
    classification: 'purchase_intent',
    suggested_reply: 'Hi Maya! Would love to help with a custom order of 50 units.',
    reasoning: 'High-value wholesale inquiry from VIP contact.',
    status: 'pending',
    lead_score: 3,
    priority: 'high',
    is_vip: true,
    created_at: '2026-12-21T12:00:00Z',
    window_status: 'open',
    window_hours_left: 18,
  },
  {
    id: 'st-1',
    item_type: 'story',
    story_kind: 'reply',
    comment_id: 'c-st-1',
    comment_text: 'Love the ceramic mug in your story!',
    commenter_username: 'alex_travels',
    classification: 'question',
    suggested_reply: 'Thank you! That mug is linked in our highlights.',
    reasoning: 'Story mention reviewed manually.',
    status: 'replied',
    lead_score: 1,
    priority: 'normal',
    owner_reply: 'Thank you Alex! Sent the studio link to your inbox.',
    created_at: '2026-12-21T10:00:00Z',
  },
];

describe('TriageQueuePanel', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('groups only non-empty categories in All view and shows empty categories in compact summary footer', async () => {
    const onFlaggedTypeChange = vi.fn();
    const onStatusFilterChange = vi.fn();
    const triageHint = { visible: false, dismiss: vi.fn(), complete: vi.fn() };

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <TriageQueuePanel
          flagged={sampleItems}
          statusFilter="pending"
          onStatusFilterChange={onStatusFilterChange}
          flaggedType="all"
          onFlaggedTypeChange={onFlaggedTypeChange}
          flaggedTypeCounts={{ all: 2, collabs: 0, dms: 1, stories: 1, comments: 0 }}
          pendingCount={1}
          inboxLoading={false}
          editReplies={{}}
          setEditReplies={vi.fn()}
          editMode={{}}
          setEditMode={vi.fn()}
          onAction={vi.fn()}
          triageHint={triageHint}
          classificationStyles={CLASSIFICATION_STYLES}
        />
      );
    });

    expect(container.querySelector('button[aria-label="Refresh Queue"]')).toBeNull();

    const sectionTitles = Array.from(container.querySelectorAll('.tq-section-title')).map((el) => el.textContent);
    expect(sectionTitles).toEqual(['Direct Messages', 'Story Replies & Reactions']);

    const emptySummary = container.querySelector('[data-testid="triage-empty-summary"]')?.textContent || '';
    expect(emptySummary).toContain('Collabs & Promotions (0)');
    expect(emptySummary).toContain('Comments (0)');

    // Channel tab switch
    await act(async () => {
      (container.querySelector('[data-testid="triage-type-dms"]') as HTMLButtonElement).click();
    });
    expect(onFlaggedTypeChange).toHaveBeenCalledWith('dms');
    expect(triageHint.complete).toHaveBeenCalledTimes(1);

    // Status filter switch
    await act(async () => {
      (container.querySelector('[data-testid="triage-status-replied"]') as HTMLButtonElement).click();
    });
    expect(onStatusFilterChange).toHaveBeenCalledWith('replied');

    act(() => {
      root.unmount();
    });
  });

  it('supports approving, editing custom reply, dismissing pending DM, and shows resolved state', async () => {
    const onAction = vi.fn();

    function StatefulHarness() {
      const [editReplies, setEditReplies] = useState<Record<string, string>>({});
      const [editMode, setEditMode] = useState<Record<string, boolean>>({});
      const [flaggedType, setFlaggedType] = useState<TriageCategory>('all');
      return (
        <TriageQueuePanel
          flagged={sampleItems}
          statusFilter="all"
          onStatusFilterChange={vi.fn()}
          flaggedType={flaggedType}
          onFlaggedTypeChange={setFlaggedType}
          flaggedTypeCounts={{ all: 2, collabs: 0, dms: 1, stories: 1, comments: 0 }}
          pendingCount={1}
          inboxLoading={false}
          editReplies={editReplies}
          setEditReplies={setEditReplies}
          editMode={editMode}
          setEditMode={setEditMode}
          onAction={onAction}
          triageHint={{ visible: false, dismiss: vi.fn(), complete: vi.fn() }}
          classificationStyles={CLASSIFICATION_STYLES}
        />
      );
    }

    const root = createRoot(container);
    await act(async () => {
      root.render(<StatefulHarness />);
    });

    const dmCard = container.querySelector('[data-testid="triage-card-dm-1"]')!;
    expect(dmCard.textContent).toContain('VIP');
    expect(dmCard.textContent).toContain('24h Window Open (18h)');
    expect(dmCard.textContent).toContain('High-value wholesale inquiry from VIP contact.');
    expect(dmCard.textContent).toContain('Hi Maya! Would love to help');

    // Approve suggested draft
    const approveBtn = Array.from(dmCard.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Approve & Send DM')
    )!;
    await act(async () => {
      approveBtn.click();
    });
    expect(onAction).toHaveBeenCalledWith('dm-1', 'approve');

    // Edit draft & send custom DM
    const editBtn = Array.from(dmCard.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Edit Draft')
    )!;
    await act(async () => {
      editBtn.click();
    });

    const textarea = dmCard.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'Hey Maya, sending our wholesale lookbook now!');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const sendCustomBtn = Array.from(dmCard.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Send Custom DM')
    )!;
    await act(async () => {
      sendCustomBtn.click();
    });
    expect(onAction).toHaveBeenCalledWith(
      'dm-1',
      'reply',
      'Hey Maya, sending our wholesale lookbook now!'
    );

    // Dismiss
    const dismissBtn = Array.from(dmCard.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Dismiss')
    )!;
    await act(async () => {
      dismissBtn.click();
    });
    expect(onAction).toHaveBeenCalledWith('dm-1', 'reject');

    // Non-pending resolution card
    const storyCard = container.querySelector('[data-testid="triage-card-st-1"]')!;
    expect(storyCard.textContent).toContain('Resolution:');
    expect(storyCard.textContent).toContain('replied');
    expect(storyCard.textContent).toContain('Thank you Alex! Sent the studio link to your inbox.');

    act(() => {
      root.unmount();
    });
  });
});
