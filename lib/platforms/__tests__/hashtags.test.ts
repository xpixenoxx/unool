import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  extractInlineHashtags,
  mergeHashtagsIntoContent,
  mergeHashtagsIntoYouTubeTags,
  normalizeHashtags,
} from '../hashtags';
import { DevtoAdapter } from '../DevtoAdapter';
import { HashnodeAdapter } from '../HashnodeAdapter';

describe('hashtags helper', () => {
  describe('normalizeHashtags', () => {
    it('normalizes tags with/without #, splits comma/space lists, and preserves user tags like #marketing/#viral/#growth', () => {
      expect(
        normalizeHashtags(['marketing', '#Viral, growth', '##Launch!', '  SaaS  ', '#MARKETING'])
      ).toEqual(['#marketing', '#Viral', '#growth', '#Launch', '#SaaS']);
    });

    it('preserves Unicode letters and numbers while dropping pure digits, empty, and overlong tokens', () => {
      expect(
        normalizeHashtags(['#తెలుగు', '#café', '#2026', '12345', '', '###', `#${'a'.repeat(61)}`])
      ).toEqual(['#తెలుగు', '#café']);
    });

    it('supports includeHash: false and maxCount', () => {
      expect(
        normalizeHashtags(['#One', '#Two', '#Three'], { includeHash: false, maxCount: 2 })
      ).toEqual(['One', 'Two']);
    });
  });

  describe('extractInlineHashtags', () => {
    it('extracts inline Unicode hashtags and ignores URL fragments', () => {
      const tags = extractInlineHashtags(
        'Read https://unool.co/post#section and check #BuildInPublic (#CreatorEconomy) #తెలుగు'
      );
      expect(tags.has('section')).toBe(false);
      expect(tags.has('buildinpublic')).toBe(true);
      expect(tags.has('creatoreconomy')).toBe(true);
      expect(tags.has('తెలుగు')).toBe(true);
    });
  });

  describe('mergeHashtagsIntoContent', () => {
    it('appends missing hashtags to Instagram and Facebook captions separated by a blank line', () => {
      const ig = mergeHashtagsIntoContent('New reel is live!', ['reels', '#creator'], {
        platform: 'instagram',
        hasMedia: true,
      });
      expect(ig.content).toBe('New reel is live!\n\n#reels #creator');
      expect(ig.appendedHashtags).toEqual(['#reels', '#creator']);

      const fb = mergeHashtagsIntoContent('Community update', ['#update', 'marketing'], {
        platform: 'facebook',
      });
      expect(fb.content).toBe('Community update\n\n#update #marketing');
    });

    it('deduplicates against inline hashtags and Instagram autoFirstComment', () => {
      const res = mergeHashtagsIntoContent(
        'Launching today #BuildInPublic\nhttps://unool.co/docs#install',
        ['#buildinpublic', '#install', '#firstcommenttag', '#saas'],
        {
          platform: 'instagram',
          excludeTexts: ['More details #firstcommenttag'],
        }
      );
      expect(res.content).toBe(
        'Launching today #BuildInPublic\nhttps://unool.co/docs#install\n\n#install #saas'
      );
      expect(res.appendedHashtags).toEqual(['#install', '#saas']);
    });

    it('enforces Instagram 30-hashtag cap including existing inline tags', () => {
      const inline = Array.from({ length: 28 }, (_, i) => `#t${i}`).join(' ');
      const extra = ['#extra1', '#extra2', '#extra3', '#extra4'];
      const res = mergeHashtagsIntoContent(inline, extra, {
        platform: 'instagram',
        hasMedia: true,
      });
      expect(res.appendedHashtags).toEqual(['#extra1', '#extra2']);
    });

    it('enforces X 280-char limit with space fallback and never truncates mid-hashtag', () => {
      const baseSpace = 'a'.repeat(274); // 274 + 2 + 5 = 281 (>280), so 274 + 1 + 5 = 280 uses space
      const resSpace = mergeHashtagsIntoContent(baseSpace, ['#news', '#longer'], { platform: 'x' });
      expect(resSpace.content).toBe(`${baseSpace} #news`);
      expect(resSpace.content.length).toBeLessThanOrEqual(280);

      const baseFull = 'a'.repeat(279);
      const resFull = mergeHashtagsIntoContent(baseFull, ['#news'], { platform: 'x' });
      expect(resFull.content).toBe(baseFull);
      expect(resFull.appendedHashtags).toEqual([]);
    });

    it('respects strict limits across Bluesky, Threads, Mastodon, Pinterest, Telegram, Discord, and Reddit', () => {
      expect(
        mergeHashtagsIntoContent('a'.repeat(290), ['#bsky', '#toolongtag'], { platform: 'bluesky' })
          .content
      ).toBe(`${'a'.repeat(290)}\n\n#bsky`);

      expect(
        mergeHashtagsIntoContent('a'.repeat(492), ['#thrd', '#second'], { platform: 'threads' })
          .content
      ).toBe(`${'a'.repeat(492)}\n\n#thrd`);

      expect(
        mergeHashtagsIntoContent('a'.repeat(492), ['#msto', '#second'], { platform: 'mastodon' })
          .content
      ).toBe(`${'a'.repeat(492)}\n\n#msto`);

      expect(
        mergeHashtagsIntoContent('Title line\nBody', ['#pin', '#design'], { platform: 'pinterest' })
          .content
      ).toBe('Title line\nBody\n\n#pin #design');

      const tgMedia = mergeHashtagsIntoContent('a'.repeat(1015), ['#tg1', '#tg2extra'], {
        platform: 'telegram',
        hasMedia: true,
      });
      expect(tgMedia.content).toBe(`${'a'.repeat(1015)}\n\n#tg1`);

      const tgText = mergeHashtagsIntoContent('a'.repeat(1015), ['#tg1', '#tg2extra'], {
        platform: 'telegram',
        hasMedia: false,
      });
      expect(tgText.content).toBe(`${'a'.repeat(1015)}\n\n#tg1 #tg2extra`);

      expect(
        mergeHashtagsIntoContent('a'.repeat(1992), ['#disc', '#more'], { platform: 'discord' })
          .content
      ).toBe(`${'a'.repeat(1992)}\n\n#disc`);

      expect(
        mergeHashtagsIntoContent('Discussion post', ['#feedback'], { platform: 'reddit' }).content
      ).toBe('Discussion post\n\n#feedback');
    });

    it('does not pollute Dev.to or Hashnode Markdown body with footer hashtags', () => {
      const devto = mergeHashtagsIntoContent('# My Article\n\nBody text', ['#webdev', '#ts'], {
        platform: 'devto',
      });
      expect(devto.content).toBe('# My Article\n\nBody text');
      expect(devto.appendedHashtags).toEqual([]);
      expect(devto.normalizedHashtags).toEqual(['#webdev', '#ts']);

      const hashnode = mergeHashtagsIntoContent('# My Article\n\nBody text', ['#nextjs'], {
        platform: 'hashnode',
      });
      expect(hashnode.content).toBe('# My Article\n\nBody text');
      expect(hashnode.appendedHashtags).toEqual([]);
      expect(hashnode.normalizedHashtags).toEqual(['#nextjs']);
    });
  });

  describe('mergeHashtagsIntoYouTubeTags', () => {
    it('deduplicates case-insensitively and stops before exceeding 500 chars using quoted-comma counting', () => {
      const existing = ['hello world', 'AI'];
      const longTag = 'x'.repeat(480);
      const merged = mergeHashtagsIntoYouTubeTags(existing, ['#ai', '#shorts', `#${longTag}`]);
      expect(merged).toEqual(['hello world', 'AI', 'shorts']);
    });
  });

  describe('DevtoAdapter & HashnodeAdapter native tag consumption', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('sends input.hashtags as native Dev.to article tags even when body has no inline #tags', async () => {
      let sentBody: any = null;
      globalThis.fetch = vi.fn().mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        sentBody = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ id: 42, url: 'https://dev.to/user/post', published_at: new Date().toISOString() }),
          { status: 201 }
        );
      }) as any;

      const adapter = new DevtoAdapter();
      await adapter.publish('devto_key', {
        content: '# Shipping Fast\n\nNo inline hashtags here.',
        hashtags: ['#TypeScript', '#NextJS', '#Cloudflare', '#SaaS', '#Overflow'],
      });

      expect(sentBody.article.tags).toEqual(['typescript', 'nextjs', 'cloudflare', 'saas']);
    });

    it('sends input.hashtags as native Hashnode tags even when body has no inline #tags', async () => {
      let sentVars: any = null;
      globalThis.fetch = vi.fn().mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body));
        sentVars = parsed.variables;
        return new Response(
          JSON.stringify({
            data: {
              publishPost: {
                post: {
                  id: 'hn_1',
                  title: 'Shipping Fast',
                  slug: 'shipping-fast',
                  url: 'https://blog.example.com/shipping-fast',
                  publishedAt: new Date().toISOString(),
                },
              },
            },
          }),
          { status: 200 }
        );
      }) as any;

      const adapter = new HashnodeAdapter();
      await adapter.publish(
        JSON.stringify({ personalAccessToken: 'hn_tok', publicationId: 'pub_1' }),
        {
          content: '# Shipping Fast\n\nNo inline hashtags here.',
          hashtags: ['#TypeScript', '#AI', '#DevOps', '#SaaS', '#NextJS', '#Extra'],
        }
      );

      expect(sentVars.input.tags).toEqual([
        { name: 'TypeScript', slug: 'typescript' },
        { name: 'AI', slug: 'ai' },
        { name: 'DevOps', slug: 'devops' },
        { name: 'SaaS', slug: 'saas' },
        { name: 'NextJS', slug: 'nextjs' },
      ]);
    });
  });
});
