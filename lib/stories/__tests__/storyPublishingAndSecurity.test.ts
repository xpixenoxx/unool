import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildStoryJobIdempotencyKey,
  computeAggregateStoryStatus,
} from '../storyService';

describe('Story Publishing State Transitions & Idempotency', () => {
  it('computes independent aggregate status across IG and FB destinations', () => {
    expect(
      computeAggregateStoryStatus([
        { destination: 'instagram_story', status: 'published' },
        { destination: 'facebook_story', status: 'published' },
      ])
    ).toBe('published');

    expect(
      computeAggregateStoryStatus([
        { destination: 'instagram_story', status: 'published' },
        { destination: 'facebook_story', status: 'failed' },
      ])
    ).toBe('partially_published');

    expect(
      computeAggregateStoryStatus([
        { destination: 'instagram_story', status: 'failed' },
        { destination: 'facebook_story', status: 'failed' },
      ])
    ).toBe('failed');

    expect(
      computeAggregateStoryStatus([
        { destination: 'instagram_story', status: 'manual_required' },
      ])
    ).toBe('manual_required');
  });

  it('builds deterministic idempotency keys preventing duplicate Stories on retry', () => {
    const k1 = buildStoryJobIdempotencyKey({
      draftId: 'd1',
      slideId: 's1',
      destination: 'instagram_story',
      connectionId: 'c1',
    });
    const k2 = buildStoryJobIdempotencyKey({
      draftId: 'd1',
      slideId: 's1',
      destination: 'instagram_story',
      connectionId: 'c1',
    });
    const kFb = buildStoryJobIdempotencyKey({
      draftId: 'd1',
      slideId: 's1',
      destination: 'facebook_story',
      connectionId: 'c2',
    });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(kFb);

    const kEdited = buildStoryJobIdempotencyKey({
      draftId: 'd1',
      slideId: 's1',
      destination: 'instagram_story',
      connectionId: 'c1',
      mediaFingerprint: 'abc123',
    });
    expect(kEdited).not.toBe(k1);
    expect(kEdited).toContain(':m:abc123');
  });

  it('uses latest job per slide/destination when computing aggregate status', () => {
    expect(
      computeAggregateStoryStatus([
        {
          storySlideId: 's1',
          destination: 'instagram_story',
          status: 'failed',
          updatedAt: '2026-12-21T08:00:00Z',
        },
        {
          storySlideId: 's1',
          destination: 'instagram_story',
          status: 'published',
          updatedAt: '2026-12-21T09:00:00Z',
        },
      ])
    ).toBe('published');
  });
});

describe('SQL Migration RLS & Security Invariants', () => {
  it('enables workspace-scoped RLS and revokes anon access on all Story tables', () => {
    const sqlPath = resolve(
      process.cwd(),
      'supabase/migrations/20261221000001_stories_and_audio_foundation.sql'
    );
    const sql = readFileSync(sqlPath, 'utf8');

    for (const table of ['story_media_assets', 'story_drafts', 'story_slides', 'story_publish_jobs']) {
      expect(sql).toContain(table);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON public.%I FROM PUBLIC, anon');
    expect(sql).toContain('private.is_workspace_member(workspace_id)');
    expect(sql).toContain('WITH CHECK (private.is_workspace_member(workspace_id))');
    expect(sql).toContain("'instagram_audio_api_enabled', false");
    expect(sql).not.toMatch(/access_token/i);
  });
});
