import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';

/**
 * LexicalEntropyGuard — prevents the AI from generating
 * near-identical replies that would trigger Meta's anti-spam.
 *
 * Tracks the last 50 reply openings per workspace and thread, providing
 * them as context to the AI prompt so it can vary its output.
 *
 * Thread-specific anti-duplication ensures that comments under the same
 * post/reel never receive repetitive-sounding replies.
 *
 * Uses DB-backed storage for persistence across serverless invocations.
 * Falls back to an in-memory cache for performance during burst processing.
 */
export class LexicalEntropyGuard {
  private supabase = supabaseAdmin;

  // In-memory cache:
  // Key: workspaceId (for workspace-wide) or `${workspaceId}:${mediaId}` (for thread-specific)
  private cache: Map<string, string[]> = new Map();

  private parseWorkspaceKey(key: string): {
    table:
      | 'instagram_comment_logs'
      | 'facebook_comment_logs'
      | 'threads_reply_logs'
      | 'facebook_dm_logs'
      | 'instagram_dm_logs';
    replyColumn: 'suggested_reply' | 'ai_reply';
    postColumn: 'media_id' | 'post_id' | null;
    workspaceId: string;
  } {
    if (key.startsWith('fb-dm:')) {
      return {
        table: 'facebook_dm_logs',
        replyColumn: 'ai_reply',
        postColumn: null,
        workspaceId: key.slice(6),
      };
    }
    if (key.startsWith('ig-dm:')) {
      return {
        table: 'instagram_dm_logs',
        replyColumn: 'ai_reply',
        postColumn: null,
        workspaceId: key.slice(6),
      };
    }
    if (key.startsWith('fb:')) {
      return {
        table: 'facebook_comment_logs',
        replyColumn: 'suggested_reply',
        postColumn: 'post_id',
        workspaceId: key.slice(3),
      };
    }
    if (key.startsWith('threads:')) {
      return {
        table: 'threads_reply_logs',
        replyColumn: 'suggested_reply',
        postColumn: 'post_id',
        workspaceId: key.slice(8),
      };
    }
    return {
      table: 'instagram_comment_logs',
      replyColumn: 'suggested_reply',
      postColumn: 'media_id',
      workspaceId: key,
    };
  }

  /**
   * Get the last N reply texts for a workspace (and optionally a specific media thread).
   * Thread replies are prioritized first so the AI avoids repeating patterns in the exact same post.
   */
  async getRecentReplies(workspaceId: string, limit = 20, mediaId?: string): Promise<string[]> {
    const { table, replyColumn, postColumn, workspaceId: cleanWorkspaceId } = this.parseWorkspaceKey(workspaceId);
    const threadKey = mediaId?.trim() && postColumn ? `${workspaceId}:${mediaId.trim()}` : null;

    // Check thread-specific cache first if mediaId was passed
    if (threadKey) {
      const cachedThread = this.cache.get(threadKey);
      if (cachedThread && cachedThread.length > 0) {
        return cachedThread.slice(-limit);
      }
    } else {
      // Check workspace cache
      const cachedWorkspace = this.cache.get(workspaceId);
      if (cachedWorkspace && cachedWorkspace.length > 0) {
        return cachedWorkspace.slice(-limit);
      }
    }

    try {
      if (mediaId?.trim() && postColumn) {
        const cleanMediaId = mediaId.trim();

        // 1. Fetch thread-specific replies for this media/post
        const { data: threadData } = await this.supabase
          .from(table)
          .select(replyColumn)
          .eq('workspace_id', cleanWorkspaceId)
          .eq(postColumn, cleanMediaId)
          .eq('auto_replied', true)
          .not(replyColumn, 'is', null)
          .order('created_at', { ascending: false })
          .limit(limit);

        const threadReplies = (threadData || [])
          .map((r: Record<string, string | null>) => r[replyColumn])
          .filter((r): r is string => !!r && r !== 'SKIP');

        // 2. Fetch recent workspace replies to fill any remaining slots
        const workspaceLimit = Math.max(5, Math.floor(limit / 2));
        const { data: wsData } = await this.supabase
          .from(table)
          .select(replyColumn)
          .eq('workspace_id', cleanWorkspaceId)
          .eq('auto_replied', true)
          .not(replyColumn, 'is', null)
          .order('created_at', { ascending: false })
          .limit(workspaceLimit);

        const wsReplies = (wsData || [])
          .map((r: Record<string, string | null>) => r[replyColumn])
          .filter((r): r is string => !!r && r !== 'SKIP');

        // Merge: thread replies first, then unique workspace replies
        const combined = [...threadReplies];
        for (const r of wsReplies) {
          if (!combined.includes(r) && combined.length < limit) {
            combined.push(r);
          }
        }

        if (threadKey) {
          this.cache.set(threadKey, combined);
        }
        if (wsReplies.length > 0) {
          this.cache.set(workspaceId, wsReplies);
        }

        return combined;
      }

      // Workspace-wide fetch (fallback when no mediaId or for DM logs)
      const { data } = await this.supabase
        .from(table)
        .select(replyColumn)
        .eq('workspace_id', cleanWorkspaceId)
        .eq('auto_replied', true)
        .not(replyColumn, 'is', null)
        .order('created_at', { ascending: false })
        .limit(limit);

      const replies = (data || [])
        .map((r: Record<string, string | null>) => r[replyColumn])
        .filter((r): r is string => !!r && r !== 'SKIP');

      this.cache.set(workspaceId, replies);
      return replies;
    } catch (error) {
      logger.debug('LexicalEntropyGuard: could not fetch recent replies', { error, workspaceId, mediaId });
      return [];
    }
  }

  /**
   * Record a new reply for future anti-duplication tracking.
   * Updates both the workspace cache and thread-specific cache if mediaId is provided.
   */
  recordReply(workspaceId: string, reply: string, mediaId?: string): void {
    // Record into workspace-wide cache
    const wsList = this.cache.get(workspaceId) || [];
    wsList.push(reply);
    if (wsList.length > 50) wsList.shift();
    this.cache.set(workspaceId, wsList);

    // If mediaId is provided, also record into thread-specific cache
    if (mediaId?.trim()) {
      const threadKey = `${workspaceId}:${mediaId.trim()}`;
      const threadList = this.cache.get(threadKey) || [];
      threadList.push(reply);
      if (threadList.length > 50) threadList.shift();
      this.cache.set(threadKey, threadList);
    }
  }

  /**
   * Check if a reply is too similar to recent replies.
   * Returns true if the reply should be rejected for being too repetitive.
   *
   * When `options.isFactualAnswer` is true, shared verified facts (store address,
   * phone number, email, prices from `allowedSharedFactsText`) and URLs do not
   * trigger false-positive repetition blocks — only near-identical full replies
   * (Jaccard >= 0.85 or exact normalized match) are rejected.
   */
  isTooSimilar(
    reply: string,
    recentReplies: string[],
    options?: { allowedSharedFactsText?: string; isFactualAnswer?: boolean }
  ): boolean {
    if (recentReplies.length === 0) return false;

    if (options?.isFactualAnswer) {
      const stripFacts = (text: string): string => {
        const cleaned = text.replace(/https?:\/\/\S+/g, ' ').replace(/\s*→\s*/g, ' ');
        const factTokens = new Set(this.tokenize(options.allowedSharedFactsText || ''));
        if (factTokens.size === 0) return cleaned;
        return this.tokenize(cleaned)
          .filter((tok) => !factTokens.has(tok))
          .join(' ');
      };

      const fullNormReply = this.tokenize(reply).join(' ');
      const replyNoFactsTokens = this.tokenize(stripFacts(reply));
      for (const recent of recentReplies) {
        const fullNormRecent = this.tokenize(recent).join(' ');
        if (fullNormReply && fullNormReply === fullNormRecent) {
          return true;
        }
        const recentNoFactsTokens = this.tokenize(stripFacts(recent));
        if (replyNoFactsTokens.length === 0 || recentNoFactsTokens.length === 0) {
          continue;
        }
        if (this.jaccardSimilarity(reply, recent) >= 0.85) {
          return true;
        }
      }
      return false;
    }

    const replyOpening = this.getOpening(reply);
    const replyWords = this.tokenize(reply);

    for (const recent of recentReplies) {
      const recentOpening = this.getOpening(recent);

      // Check if openings match (same first 2 Unicode words)
      if (replyOpening === recentOpening && replyOpening.length > 0) {
        return true;
      }

      // Check if any consecutive 3-word phrase repeats verbatim
      if (this.hasSharedPhrase(reply, recent, 3)) {
        return true;
      }

      // Check Jaccard similarity of word sets (stricter for short replies)
      const recentWords = this.tokenize(recent);
      const threshold = replyWords.length <= 7 && recentWords.length <= 7 ? 0.5 : 0.58;
      if (this.jaccardSimilarity(reply, recent) >= threshold) {
        return true;
      }
    }

    return false;
  }

  /**
   * Unicode-aware word tokenizer that works across Latin and all Indic/non-ASCII scripts
   * (Telugu, Devanagari, Tamil, Kannada, Malayalam, Bengali, Marathi, etc.).
   */
  private tokenize(text: string): string[] {
    return (text || '')
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/@[\w.]+/g, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
  }

  /**
   * Checks whether two replies share any consecutive N-word phrase containing
   * at least one meaningful word (length >= 3).
   */
  private hasSharedPhrase(a: string, b: string, ngramSize = 3): boolean {
    const wordsA = this.tokenize(a);
    const wordsB = this.tokenize(b);
    if (wordsA.length < ngramSize || wordsB.length < ngramSize) return false;

    const ngramsA = new Set<string>();
    for (let i = 0; i <= wordsA.length - ngramSize; i += 1) {
      const slice = wordsA.slice(i, i + ngramSize);
      if (slice.some((w) => w.length >= 3)) {
        ngramsA.add(slice.join(' '));
      }
    }
    if (ngramsA.size === 0) return false;

    for (let i = 0; i <= wordsB.length - ngramSize; i += 1) {
      const phrase = wordsB.slice(i, i + ngramSize).join(' ');
      if (ngramsA.has(phrase)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get the opening words of a reply (Unicode-normalized).
   */
  private getOpening(text: string): string {
    return this.tokenize(text).slice(0, 2).join(' ').trim();
  }

  /**
   * Jaccard similarity between two texts (Unicode word-level).
   * Returns 0–1 where 1 = identical word sets.
   */
  private jaccardSimilarity(a: string, b: string): number {
    const wordsA = new Set(this.tokenize(a));
    const wordsB = new Set(this.tokenize(b));

    if (wordsA.size === 0 && wordsB.size === 0) return 1;
    if (wordsA.size === 0 || wordsB.size === 0) return 0;

    let intersection = 0;
    for (const word of wordsA) {
      if (wordsB.has(word)) intersection++;
    }

    const union = wordsA.size + wordsB.size - intersection;
    return union === 0 ? 0 : intersection / union;
  }
}

// Singleton
export const lexicalEntropyGuard = new LexicalEntropyGuard();
