import { describe, it, expect } from 'vitest';
import {
  isPostAllowedByAutomationScope,
  normalizePostScope,
  normalizePostScopeConfig,
  normalizeSelectedPostIds,
} from '../postScope';

describe('automation postScope helpers', () => {
  describe('normalizePostScope & normalizeSelectedPostIds', () => {
    it('defaults unknown scopes to all and accepts selected', () => {
      expect(normalizePostScope(undefined)).toBe('all');
      expect(normalizePostScope('invalid')).toBe('all');
      expect(normalizePostScope('selected')).toBe('selected');
    });

    it('deduplicates, trims, drops invalid/control-char IDs, and caps at 200', () => {
      expect(
        normalizeSelectedPostIds([' post_1 ', 'post_1', '', '   ', 'bad\nid', 123456, null])
      ).toEqual(['post_1', '123456']);

      const many = Array.from({ length: 250 }, (_, i) => `post_${i}`);
      expect(normalizeSelectedPostIds(many)).toHaveLength(200);
    });

    it('reads both snake_case DB rows and camelCase client configs', () => {
      expect(
        normalizePostScopeConfig({
          post_scope: 'selected',
          selected_post_ids: ['ig_1', 'ig_2'],
        })
      ).toEqual({
        postScope: 'selected',
        selectedPostIds: ['ig_1', 'ig_2'],
      });

      expect(
        normalizePostScopeConfig({
          postScope: 'selected',
          selectedPostIds: ['fb_1'],
        })
      ).toEqual({
        postScope: 'selected',
        selectedPostIds: ['fb_1'],
      });
    });
  });

  describe('isPostAllowedByAutomationScope', () => {
    it('allows every post when scope is all (default)', () => {
      expect(isPostAllowedByAutomationScope(null, ['any_post'])).toBe(true);
      expect(isPostAllowedByAutomationScope({ post_scope: 'all', selected_post_ids: [] }, ['ig_999'])).toBe(true);
    });

    it('fails closed when scope is selected and no posts are chosen or candidate is missing', () => {
      expect(
        isPostAllowedByAutomationScope({ post_scope: 'selected', selected_post_ids: [] }, ['ig_1'])
      ).toBe(false);
      expect(
        isPostAllowedByAutomationScope({ post_scope: 'selected', selected_post_ids: ['ig_1'] }, [null, undefined, ''])
      ).toBe(false);
    });

    it('matches Instagram post IDs strictly when scope is selected', () => {
      const cfg = { post_scope: 'selected', selected_post_ids: ['179999000111', '179999000222'] };
      expect(isPostAllowedByAutomationScope(cfg, ['179999000111'])).toBe(true);
      expect(isPostAllowedByAutomationScope(cfg, ['179999000333'])).toBe(false);
    });

    it('matches Facebook compound {pageId}_{postId} and bare {postId} interchangeably', () => {
      const cfgWithCompound = { post_scope: 'selected', selected_post_ids: ['102938475_9988776655'] };
      expect(isPostAllowedByAutomationScope(cfgWithCompound, ['102938475_9988776655'])).toBe(true);
      expect(isPostAllowedByAutomationScope(cfgWithCompound, ['9988776655'])).toBe(true);
      expect(isPostAllowedByAutomationScope(cfgWithCompound, ['102938475_1111222233'])).toBe(false);

      const cfgWithBare = { post_scope: 'selected', selected_post_ids: ['9988776655'] };
      expect(isPostAllowedByAutomationScope(cfgWithBare, ['102938475_9988776655'])).toBe(true);
    });

    it('matches Threads rootPostId or postId when multiple candidates are supplied', () => {
      const cfg = { post_scope: 'selected', selected_post_ids: ['th_root_888111'] };
      expect(isPostAllowedByAutomationScope(cfg, ['th_root_888111', 'th_reply_999'])).toBe(true);
      expect(isPostAllowedByAutomationScope(cfg, ['th_other_777', 'th_root_888111'])).toBe(true);
      expect(isPostAllowedByAutomationScope(cfg, ['th_other_777', 'th_reply_999'])).toBe(false);
    });
  });
});
