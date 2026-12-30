import { z } from 'zod';
import { GroqProvider } from '@/lib/ai/providers/GroqProvider';
import { config } from '@/lib/config/schema';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { ContentHumanizer } from '@/lib/ai/engines/ContentHumanizer';
import { logger } from '@/lib/logger';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import {
  buildMultilingualPromptBlock,
  deriveConversationLanguageContext,
  normalizeMultilingualPreferences,
  type MultilingualResponseStyle,
  type MultilingualWritingScript,
  type SupportedResponseLanguage,
} from '@/lib/services/automation/multilingualEngine';
import { isPersonalCreatorQuestion } from '@/lib/services/automation/commentIntentEngine';
import { detectUngroundedPersonalClaim } from '@/lib/services/automation/aiReplyQuality';
import { lexicalEntropyGuard } from '@/lib/services/automation/lexical';
import {
  StoryEngagementConfigSchema,
  createDefaultStoryEngagementConfig,
  type StoryEngagementConfig,
  type StoryLayer,
  type StorySlide,
} from './schemas';
import type { DmEvent, InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';

export type StoryEmojiSentiment = 'positive' | 'negative' | 'ambiguous';

export interface StoryEmojiClassification {
  isEmojiOnly: boolean;
  sentiment: StoryEmojiSentiment | null;
  emojis: string[];
  reasoning: string;
}

export interface ResolvedStoryContext {
  foundInUnool: boolean;
  storyPublishJobId?: string;
  storyDraftId?: string;
  storySlideId?: string;
  storyMediaId?: string;
  storyTitle: string;
  storyContentSummary: string;
  mediaType?: string;
  caption?: string;
  engagementConfig: StoryEngagementConfig;
}

export type StoryReplySentiment =
  | 'positive'
  | 'question'
  | 'neutral'
  | 'negative'
  | 'spam'
  | 'harmful';

export interface StoryReplyClassification {
  sentiment: StoryReplySentiment;
  intent: string;
  confidence: number;
  suggestedReply: string;
  shouldAutoReply: boolean;
  shouldFlagForTriage: boolean;
  leadScore: number;
  reasoning: string;
  usedClichéFallback?: boolean;
  usedDeterministicNegativeGuard?: boolean;
}

const storyReplyClassificationSchema = z.object({
  sentiment: z.preprocess((raw) => {
    if (typeof raw !== 'string') return raw;
    const norm = raw.trim().toLowerCase();
    if (['positive', 'question', 'neutral', 'negative', 'spam', 'harmful'].includes(norm)) {
      return norm;
    }
    if (['compliment', 'praise', 'appreciation', 'happy', 'excited', 'love', 'greeting'].includes(norm)) {
      return 'positive';
    }
    if (['inquiry', 'ask', 'curious', 'query'].includes(norm)) {
      return 'question';
    }
    if (['complaint', 'critical', 'criticism', 'angry', 'upset', 'dissatisfied'].includes(norm)) {
      return 'negative';
    }
    if (['abuse', 'abusive', 'harassment', 'toxic', 'threat'].includes(norm)) {
      return 'harmful';
    }
    return norm;
  }, z.enum(['positive', 'question', 'neutral', 'negative', 'spam', 'harmful'])),
  intent: z.string().min(1).max(200).default('story_response'),
  confidence: z.number().min(0).max(1).default(0.8),
  suggestedReply: z.string().max(600).default(''),
  shouldAutoReply: z.boolean().default(true),
  shouldFlagForTriage: z.boolean().default(false),
  info_found_in_context: z.boolean().nullable().optional(),
  requires_human_review: z.boolean().optional(),
  leadScore: z.number().int().min(0).max(3).default(0),
  reasoning: z.string().max(300).default(''),
});

// Normalized emoji sets (variation selectors \uFE0E/\uFE0F & skin tones stripped before lookup)
const POSITIVE_EMOJI_KEYS = new Set(
  [
    '❤️', '❤', '♥️', '♥', '🔥', '😍', '🥰', '🤩', '🙌', '👏', '😂', '🤣',
    '😊', '😄', '😁', '😃', '🥳', '💯', '✨', '🫶', '👍', '👌', '😮', '😲',
    '🤯', '💪', '🎉', '🎊', '💖', '💗', '💓', '💕', '💞', '💘', '💝', '🧡',
    '💛', '💚', '💙', '💜', '🤍', '🤎', '🖤', '🥹', '😋', '😎', '👑', '🚀',
    '⭐', '🌟', '🙏', '💐', '🌹', '🥂', '☺️', '☺', '😘', '😚', '🤗', '😇',
    '😌', '😻', '🫶', '🤝', '✌️', '✌', '🤞', '🫰', '👌', '🫡', '🥇', '🏆',
    '💎', '🌈', '☀️', '☀', '💫', '⚡', '🫶',
  ].map(normalizeEmojiToken)
);

const NEGATIVE_EMOJI_KEYS = new Set(
  [
    '😡', '😠', '🤬', '👎', '🤮', '🤢', '💩', '😒', '🙄', '😤', '💔', '😢',
    '😭', '😞', '😟', '😔', '😣', '😖', '😫', '😩', '🤡', '❌', '🚫', '🖕',
    '😑', '😐', '😬', '😓', '😰', '😨', '😱', '🥵', '🥶', '😠', '💀', '🥀',
    '😒', '😾', '😣', '🙁', '☹️', '☹', '😦', '😧', '😥', '😪', '😖', '💢',
  ].map(normalizeEmojiToken)
);

const FORBIDDEN_GENERIC_DM_CLICHES: RegExp[] = [
  /what['’]?s\s+catching\s+your\s+eye/i,
  /what\s+is\s+catching\s+your\s+eye/i,
  /how\s+can\s+i\s+help\s+you\s+today/i,
  /what\s+are\s+you\s+working\s+on(?:\s+these\s+days)?/i,
  /what\s+brought\s+you\s+here/i,
  /thank\s+you\s+for\s+reaching\s+out/i,
  /i['’]?m\s+here\s+to\s+assist\s+you/i,
];

const DETERMINISTIC_NEGATIVE_PATTERNS: RegExp[] = [
  /\b(worst|terrible|horrible|awful|pathetic|garbage|trash|disgusting|scam|scammer|fraud|fake|liar|rip[- ]?off|hate\s+this|hate\s+you|waste\s+of\s+time|waste\s+of\s+money|unfollow|blocking|reported|cringe|stupid|idiot|useless|disappointed|disappointing|sucks|bs|bullshit|never\s+buying|refund|angry|furious)\b/i,
];

const DETERMINISTIC_HARMFUL_PATTERNS: RegExp[] = [
  /\b(kill\s+yourself|kys|die\s+already|go\s+die|threat|i['’]?ll\s+hurt\s+you)\b/i,
];

function normalizeEmojiToken(token: string): string {
  return token
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '')
    .replace(/\u200D/g, '')
    .trim();
}

/**
 * Splits a string into user-perceived grapheme clusters when Intl.Segmenter is available,
 * falling back to Unicode code-point splitting.
 */
function splitGraphemes(input: string): string[] {
  const cleaned = input.trim();
  if (!cleaned) return [];
  if (typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function') {
    const segmenter = new (Intl as any).Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(cleaned), (s: any) => String(s.segment)).filter(
      (g) => g.trim().length > 0
    );
  }
  return Array.from(cleaned).filter((g) => g.trim().length > 0);
}

/**
 * Detects whether an inbound Story reply message is an emoji-only Story reaction
 * (e.g. "🔥", "❤️", "😍😍", "😡") and classifies its sentiment.
 * Any message containing letters, digits, or prose words returns `isEmojiOnly: false`.
 */
export function classifyStoryEmojiReaction(rawText: string): StoryEmojiClassification {
  let text = (rawText || '').trim();
  if (!text) {
    return {
      isEmojiOnly: false,
      sentiment: null,
      emojis: [],
      reasoning: 'Empty message text',
    };
  }

  // Handle Meta's localized Story quick-reaction wrapper strings before rejecting alphanumeric text.
  const reactedMatch = text.match(/^(?:you\s+)?reacted\s+(.+?)\s+to\s+(?:your|their|a)\s+story[.!]?$/i);
  if (reactedMatch?.[1]) {
    text = reactedMatch[1].trim();
  } else if (/^(?:you\s+)?liked\s+(?:your|their|a)\s+story[.!]?$/i.test(text)) {
    return {
      isEmojiOnly: true,
      sentiment: 'positive',
      emojis: ['❤️'],
      reasoning: 'Positive Story like reaction detected',
    };
  }

  // Reject any text containing letters or numbers (note: '#' / '*' / '0'-'9' keycaps handled below)
  if (/[\p{L}\p{N}]/u.test(text)) {
    return {
      isEmojiOnly: false,
      sentiment: null,
      emojis: [],
      reasoning: 'Contains alphanumeric text (Story message, not emoji-only reaction)',
    };
  }

  const tokens = splitGraphemes(text);
  if (tokens.length === 0) {
    return {
      isEmojiOnly: false,
      sentiment: null,
      emojis: [],
      reasoning: 'No emoji tokens found',
    };
  }

  // Reject pure punctuation (e.g. "???", "...", "!!!")
  const hasAnyEmojiLike = tokens.some(
    (t) =>
      /\p{Extended_Pictographic}/u.test(t) ||
      POSITIVE_EMOJI_KEYS.has(normalizeEmojiToken(t)) ||
      NEGATIVE_EMOJI_KEYS.has(normalizeEmojiToken(t))
  );
  if (!hasAnyEmojiLike) {
    return {
      isEmojiOnly: false,
      sentiment: null,
      emojis: [],
      reasoning: 'Punctuation only, not an emoji reaction',
    };
  }

  // Strip standalone punctuation tokens between emojis
  const emojiTokens = tokens.filter(
    (t) =>
      /\p{Extended_Pictographic}/u.test(t) ||
      POSITIVE_EMOJI_KEYS.has(normalizeEmojiToken(t)) ||
      NEGATIVE_EMOJI_KEYS.has(normalizeEmojiToken(t))
  );

  // If someone sends a whole paragraph of 10+ distinct emoji symbols, treat as ambiguous
  const hasNegative = emojiTokens.some((t) => NEGATIVE_EMOJI_KEYS.has(normalizeEmojiToken(t)));
  if (hasNegative) {
    return {
      isEmojiOnly: true,
      sentiment: 'negative',
      emojis: emojiTokens,
      reasoning: `Negative emoji reaction detected: ${emojiTokens.join(' ')}`,
    };
  }

  const allPositive = emojiTokens.every((t) => POSITIVE_EMOJI_KEYS.has(normalizeEmojiToken(t)));
  if (allPositive) {
    return {
      isEmojiOnly: true,
      sentiment: 'positive',
      emojis: emojiTokens,
      reasoning: `Positive emoji reaction detected: ${emojiTokens.join(' ')}`,
    };
  }

  return {
    isEmojiOnly: true,
    sentiment: 'ambiguous',
    emojis: emojiTokens,
    reasoning: `Unclassified/ambiguous emoji reaction: ${emojiTokens.join(' ')}`,
  };
}

const LIKE_EMOJI_KEYS = new Set(
  ['❤️', '❤', '♥️', '♥', '💕', '💖', '💗', '💓', '💞', '💘', '❤️‍🔥', '🫶', '👍'].map(
    normalizeEmojiToken
  )
);

/**
 * Identifies heart / like reactions on a Story (including localized Instagram "Liked your story" labels).
 */
export function isStoryLikeReaction(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw) return false;
  if (/\bliked\s+your\s+story\b/i.test(raw)) return true;
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.some((tok) => LIKE_EMOJI_KEYS.has(normalizeEmojiToken(tok)));
}

export interface StoredStoryWebhookEvent {
  id: string;
  type: 'like' | 'reaction' | 'reply';
  senderUsername: string | null;
  text: string;
  sentiment: string | null;
  outcome: string | null;
  aiReply: string | null;
  timestamp: string;
}

export interface StoredStoryWebhookEngagement {
  likes: number;
  reactions: number;
  positiveReactions: number;
  negativeReactions: number;
  replies: number;
  aiRepliesSent: number;
  flaggedCount: number;
  lastEventAt: string | null;
  seenMessageIds: string[];
  recentEvents: StoredStoryWebhookEvent[];
}

/**
 * Persists per-Story webhook engagement metrics (likes, reactions, replies, AI replies, flags)
 * directly on `story_publish_jobs.response_metadata.webhookEngagement` with messageId deduplication.
 * Non-blocking: never breaks live DM/reaction automation if analytics persistence fails.
 */
export async function recordStoryWebhookEngagement(params: {
  supabaseClient: any;
  storyPublishJobId?: string;
  messageId: string;
  eventType: 'reaction' | 'reply';
  senderUsername: string | null;
  text: string;
  sentiment: string | null;
  outcome: string;
  aiReply?: string | null;
  aiReplied?: boolean;
  flagged?: boolean;
}): Promise<void> {
  const {
    supabaseClient,
    storyPublishJobId,
    messageId,
    eventType,
    senderUsername,
    text,
    sentiment,
    outcome,
    aiReply = null,
    aiReplied = false,
    flagged = false,
  } = params;
  if (!supabaseClient || !storyPublishJobId || !messageId) return;

  try {
    const { data: jobRow, error: readErr } = await supabaseClient
      .from('story_publish_jobs')
      .select('response_metadata')
      .eq('id', storyPublishJobId)
      .maybeSingle();

    if (readErr || !jobRow) return;

    const existingMeta =
      jobRow.response_metadata && typeof jobRow.response_metadata === 'object'
        ? (jobRow.response_metadata as Record<string, unknown>)
        : {};
    const prevRaw =
      existingMeta.webhookEngagement && typeof existingMeta.webhookEngagement === 'object'
        ? (existingMeta.webhookEngagement as Partial<StoredStoryWebhookEngagement>)
        : {};

    const seenIds = Array.isArray(prevRaw.seenMessageIds)
      ? prevRaw.seenMessageIds.filter((x): x is string => typeof x === 'string')
      : [];
    const recentEvents = Array.isArray(prevRaw.recentEvents)
      ? (prevRaw.recentEvents as StoredStoryWebhookEvent[])
      : [];

    if (seenIds.includes(messageId) || recentEvents.some((e) => e.id === messageId)) {
      return;
    }

    const isLike = eventType === 'reaction' && isStoryLikeReaction(text);
    const resolvedEventType: StoredStoryWebhookEvent['type'] = isLike ? 'like' : eventType;
    const nowIso = new Date().toISOString();

    const nextEngagement: StoredStoryWebhookEngagement = {
      likes: Number(prevRaw.likes ?? 0) + (isLike ? 1 : 0),
      reactions: Number(prevRaw.reactions ?? 0) + (eventType === 'reaction' ? 1 : 0),
      positiveReactions:
        Number(prevRaw.positiveReactions ?? 0) +
        (eventType === 'reaction' && sentiment === 'positive' ? 1 : 0),
      negativeReactions:
        Number(prevRaw.negativeReactions ?? 0) +
        (eventType === 'reaction' && sentiment === 'negative' ? 1 : 0),
      replies: Number(prevRaw.replies ?? 0) + (eventType === 'reply' ? 1 : 0),
      aiRepliesSent: Number(prevRaw.aiRepliesSent ?? 0) + (aiReplied ? 1 : 0),
      flaggedCount: Number(prevRaw.flaggedCount ?? 0) + (flagged ? 1 : 0),
      lastEventAt: nowIso,
      seenMessageIds: [messageId, ...seenIds].slice(0, 200),
      recentEvents: [
        {
          id: messageId,
          type: resolvedEventType,
          senderUsername: senderUsername || null,
          text: (text || '').slice(0, 240),
          sentiment,
          outcome,
          aiReply: aiReply ? aiReply.slice(0, 240) : null,
          timestamp: nowIso,
        },
        ...recentEvents,
      ].slice(0, 25),
    };

    await supabaseClient
      .from('story_publish_jobs')
      .update({
        response_metadata: {
          ...existingMeta,
          webhookEngagement: nextEngagement,
        },
      })
      .eq('id', storyPublishJobId);
  } catch (err) {
    logger.warn('Failed to record Story webhook engagement (non-blocking)', {
      storyPublishJobId,
      messageId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Extracts readable context from a Story draft's title, slide text layers, media types,
 * and optional creator-provided Story context note.
 */
export function extractStoryTextSummary(
  title: string | null | undefined,
  slides: Array<Partial<StorySlide> & { layers?: unknown }>,
  engagementConfig?: StoryEngagementConfig
): string {
  const parts: string[] = [];
  const cleanTitle = (title || '').trim();
  if (cleanTitle && cleanTitle.toLowerCase() !== 'untitled story') {
    parts.push(`Title: ${cleanTitle}`);
  }

  const extraContext = engagementConfig?.storyContextSummary?.trim();
  if (extraContext) {
    parts.push(`Creator Story note: ${extraContext}`);
  }

  const orderedSlides = [...(slides || [])].sort(
    (a, b) => Number(a.orderIndex ?? 0) - Number(b.orderIndex ?? 0)
  );

  for (let idx = 0; idx < orderedSlides.length; idx++) {
    const slide = orderedSlides[idx];
    const rawLayers = Array.isArray(slide.layers) ? (slide.layers as Array<Partial<StoryLayer>>) : [];
    const textLayers = rawLayers
      .filter((l): l is any => Boolean(l && l.type === 'text' && l.visible !== false && typeof (l as any).text === 'string' && (l as any).text.trim()))
      .sort((a, b) => Number(a.zIndex ?? 0) - Number(b.zIndex ?? 0));

    if (textLayers.length > 0) {
      const rendered = textLayers
        .map((l) => (l.role ? `[${l.role}] ${String(l.text).trim()}` : String(l.text).trim()))
        .join(' | ');
      parts.push(`Slide ${idx + 1}: ${rendered}`);
    } else if (slide.sourceMediaType && slide.sourceMediaType !== 'none') {
      parts.push(`Slide ${idx + 1}: (${slide.sourceMediaType} story)`);
    }
  }

  if (parts.length === 0) {
    return cleanTitle || 'Instagram Story (no text overlays available)';
  }

  return parts.join('\n').slice(0, 1200);
}

function parseEngagementConfigSafe(raw: unknown): StoryEngagementConfig {
  const parsed = StoryEngagementConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : createDefaultStoryEngagementConfig();
}

/**
 * Resolves the Story's content and creator-configured reaction/reply settings by matching
 * Meta's `reply_to.story.id` against `story_publish_jobs.platform_media_id`.
 * Falls back cleanly to a best-effort Graph API caption fetch when the Story was posted
 * natively outside Unool.
 */
export async function resolveStoryContextForReply(params: {
  supabaseClient: any;
  workspaceId: string;
  storyMediaId?: string;
  storyUrl?: string;
  accessToken?: string;
}): Promise<ResolvedStoryContext> {
  const defaultConfig = createDefaultStoryEngagementConfig();
  const { supabaseClient, workspaceId, storyMediaId, storyUrl, accessToken } = params;

  if (storyMediaId && supabaseClient) {
    try {
      const { data: job } = await supabaseClient
        .from('story_publish_jobs')
        .select('id, story_draft_id, story_slide_id, destination, platform_media_id')
        .eq('workspace_id', workspaceId)
        .eq('destination', 'instagram_story')
        .eq('platform_media_id', storyMediaId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (job?.story_draft_id) {
        const [{ data: draft }, { data: slides }] = await Promise.all([
          supabaseClient
            .from('story_drafts')
            .select('*')
            .eq('id', job.story_draft_id)
            .eq('workspace_id', workspaceId)
            .maybeSingle(),
          supabaseClient
            .from('story_slides')
            .select('*')
            .eq('story_draft_id', job.story_draft_id)
            .eq('workspace_id', workspaceId)
            .order('order_index', { ascending: true }),
        ]);

        if (draft) {
          const brandStyle = (draft.brand_style as Record<string, unknown>) || {};
          const rawEngagement =
            draft.engagement_config &&
            typeof draft.engagement_config === 'object' &&
            Object.keys(draft.engagement_config).length > 0
              ? draft.engagement_config
              : brandStyle.engagementConfig;

          const engagementConfig = parseEngagementConfigSafe(rawEngagement);
          const allSlides = Array.isArray(slides) ? slides : [];
          const matchedSlide = allSlides.find((s: any) => String(s.id) === String(job.story_slide_id));
          const slidesForContext = matchedSlide ? [matchedSlide] : allSlides;
          const mappedSlides = slidesForContext.map((s: any) => ({
            orderIndex: Number(s.order_index ?? 0),
            sourceMediaType: (s.source_media_type as 'image' | 'video' | 'none') || 'none',
            layers: Array.isArray(s.layers) ? s.layers : [],
          }));
          const title = String(draft.title || 'Instagram Story');
          const summary = extractStoryTextSummary(title, mappedSlides, engagementConfig);

          return {
            foundInUnool: true,
            storyPublishJobId: String(job.id),
            storyDraftId: String(draft.id),
            storySlideId: job.story_slide_id ? String(job.story_slide_id) : undefined,
            storyMediaId,
            storyTitle: title,
            storyContentSummary: summary,
            mediaType: mappedSlides[0]?.sourceMediaType,
            engagementConfig,
          };
        }
      }
    } catch (err) {
      logger.warn('Failed to lookup Story context in Unool DB — falling back', {
        workspaceId,
        storyMediaId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Fallback: best-effort metadata fetch for natively posted IG Stories
  let fetchedCaption: string | undefined;
  let fetchedMediaType: string | undefined;
  if (storyMediaId && accessToken) {
    try {
      const apiHost = resolveInstagramApiHost(accessToken);
      const apiVersion = API_VERSIONS.instagram;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      try {
        const res = await fetch(
          `${apiHost}/${apiVersion}/${encodeURIComponent(storyMediaId)}?fields=caption,media_type&access_token=${encodeURIComponent(accessToken)}`,
          { signal: controller.signal }
        );
        if (res.ok) {
          const data = (await res.json()) as { caption?: string; media_type?: string };
          if (typeof data.caption === 'string' && data.caption.trim()) {
            fetchedCaption = data.caption.trim().slice(0, 500);
          }
          if (typeof data.media_type === 'string') {
            fetchedMediaType = data.media_type;
          }
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      // Stories expire after 24h or lack fields — ignore cleanly
    }
  }

  const fallbackSummary = fetchedCaption
    ? `Story caption: ${fetchedCaption}`
    : fetchedMediaType
      ? `Native Instagram Story (${fetchedMediaType})`
      : storyUrl
        ? 'Native Instagram Story (media attached; no text caption returned by Meta)'
        : 'Instagram Story (posted outside Unool or expired)';

  return {
    foundInUnool: false,
    storyMediaId,
    storyTitle: fetchedCaption ? fetchedCaption.slice(0, 80) : 'Instagram Story',
    storyContentSummary: fallbackSummary,
    mediaType: fetchedMediaType,
    caption: fetchedCaption,
    engagementConfig: defaultConfig,
  };
}

function containsGenericDmCliché(text: string): boolean {
  return FORBIDDEN_GENERIC_DM_CLICHES.some((re) => re.test(text));
}

function buildStoryGroundedFallbackReply(storyContext: ResolvedStoryContext, userMessage: string): string {
  const title = storyContext.storyTitle?.trim();
  const hasRealTitle = Boolean(title && title.toLowerCase() !== 'instagram story' && title.toLowerCase() !== 'untitled story');
  const trimmedMsg = (userMessage || '').trim();
  if (hasRealTitle) {
    return `So glad you liked our "${title}" story! Appreciate you taking a second to react 😊`;
  }
  if (/^(excellent|amazing|awesome|great|love|fire|super|nice|brilliant|fantastic)/i.test(trimmedMsg)) {
    return 'So glad this story resonated with you! Thanks a ton for the love 😊';
  }
  return 'Thanks for replying to our story! Really appreciate you checking it out 😊';
}

function isDeterministicallyHarmful(text: string): boolean {
  return DETERMINISTIC_HARMFUL_PATTERNS.some((re) => re.test(text));
}

function isDeterministicallyNegative(text: string): boolean {
  return DETERMINISTIC_NEGATIVE_PATTERNS.some((re) => re.test(text));
}

/**
 * Classifies an end-user's text message sent from an Instagram Story ("Send message")
 * and crafts a Story-context-aware reply using a tone distinct from generic DM automation.
 * Negative/harmful messages are ALWAYS flagged for the Triage Queue with auto-reply disabled.
 */
export async function classifyAndReplyStoryMessage(params: {
  groqApiKey: string;
  dmEvent: DmEvent;
  storyContext: ResolvedStoryContext;
  brandUsername?: string;
  brandPersona?: string;
  customInstructions?: string;
  dmKnowledgeBase?: string;
  creatorVoiceContext?: string;
  responseLanguage?: SupportedResponseLanguage;
  responseStyle?: MultilingualResponseStyle;
  writingScript?: MultilingualWritingScript;
  recentReplies?: string[];
}): Promise<StoryReplyClassification> {
  const {
    groqApiKey,
    dmEvent,
    storyContext,
    brandUsername,
    brandPersona,
    customInstructions,
    dmKnowledgeBase,
    creatorVoiceContext,
    responseLanguage,
    responseStyle,
    writingScript,
    recentReplies = [],
  } = params;

  const inboundText = (dmEvent.text || '').trim();

  // Safety-first deterministic check for obviously harmful / hostile Story messages
  if (isDeterministicallyHarmful(inboundText)) {
    return {
      sentiment: 'harmful',
      intent: 'abusive_or_harmful_story_reply',
      confidence: 0.99,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: 0,
      reasoning: `Harmful language detected in Story reply on "${storyContext.storyTitle}" — flagged for human review`,
      usedDeterministicNegativeGuard: true,
    };
  }

  if (isDeterministicallyNegative(inboundText)) {
    return {
      sentiment: 'negative',
      intent: 'negative_feedback_on_story',
      confidence: 0.92,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: 1,
      reasoning: `Negative sentiment detected in Story reply on "${storyContext.storyTitle}" — flagged for human review`,
      usedDeterministicNegativeGuard: true,
    };
  }

  // Pre-LLM deterministic guard: never improvise personal creator details when no Story context / Knowledge Repository is available
  if (
    isPersonalCreatorQuestion(inboundText) &&
    !storyContext.foundInUnool &&
    !customInstructions?.trim() &&
    !creatorVoiceContext?.trim() &&
    !dmKnowledgeBase?.trim()
  ) {
    return {
      sentiment: 'question',
      intent: 'personal_creator_question',
      confidence: 0.95,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: 0,
      reasoning:
        'Personal question about the creator not covered in Story context or Knowledge Repository — flagged for human review',
    };
  }

  if (!groqApiKey) {
    return {
      sentiment: 'neutral',
      intent: 'story_reply_unclassified',
      confidence: 0,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: 0,
      reasoning: 'GROQ_API_KEY not configured — queued Story reply for human review',
    };
  }

  const brandLabel = brandUsername ? `@${brandUsername.replace(/^@/, '')}` : 'the creator';
  const toneNote = storyContext.engagementConfig.replyToneNote?.trim();
  const multilingualPrefs = normalizeMultilingualPreferences({
    responseLanguage,
    responseStyle,
    writingScript,
  });
  const storyLangCtx = deriveConversationLanguageContext(inboundText, [], multilingualPrefs);
  const storyMultilingualBlock = buildMultilingualPromptBlock(storyLangCtx, 'dm', multilingualPrefs);
  const recentRepliesBlock =
    recentReplies.length > 0
      ? `\nRecent replies (do NOT repeat wording, openings, or questions):\n${recentReplies
          .slice(0, 10)
          .map((r, i) => `  ${i + 1}. "${r}"`)
          .join('\n')}\n`
      : '';

  const prompt = `You are replying as ${brandLabel} to an Instagram follower who tapped "Send message" directly on one of your Instagram Stories.

THIS IS A STORY REPLY — NOT A COLD DM OR SALES FUNNEL.

═══════════════════════════════════════════════════════════
STORY CONTENT YOU MUST READ & REFERENCE
═══════════════════════════════════════════════════════════
${storyContext.storyContentSummary}

═══════════════════════════════════════════════════════════
VIEWER'S MESSAGE ON THIS STORY
═══════════════════════════════════════════════════════════
From: @${dmEvent.senderUsername || dmEvent.senderId}
Message: "${inboundText}"

${brandPersona ? `Creator Persona: ${brandPersona}\n` : ''}${toneNote ? `Story-Specific Tone Note: ${toneNote}\n` : ''}${dmKnowledgeBase?.trim() ? `DM Knowledge Repository:\n${dmKnowledgeBase.trim()}\n` : ''}${customInstructions ? `Brand Guidelines: ${customInstructions}\n` : ''}${creatorVoiceContext ? `${creatorVoiceContext}\n` : ''}${storyMultilingualBlock}${recentRepliesBlock}
═══════════════════════════════════════════════════════════
STRICT TONE & INTENT RULES
═══════════════════════════════════════════════════════════
1. Understand BOTH the Story content above AND the viewer's exact message/intent.
2. Reply in a warm, natural, appreciative Story-native tone — like a real creator replying to someone who just watched their Story (1–2 short sentences, max 1 natural emoji). Make every reply unique and interactive — never repeat phrasing or openings from recent replies above.
3. If the viewer praises the Story (e.g. "Excellent", "Love this", "So cool"), appreciate it warmly AND connect your reply directly to what this Story is about.
4. NEVER use generic DM automation / sales-funnel phrases. FORBIDDEN phrases:
   - "Good to hear from you"
   - "Great to hear from you"
   - "What's on your mind?"
   - "What's catching your eye?"
   - "What are you working on?"
   - "How can I help you today?"
   - "What brought you here?"
   - "Thank you for reaching out"
   - Do NOT pitch products or ask qualification questions unless the viewer explicitly asks for details, pricing, or a link.
5. NEGATIVE / CRITICAL / COMPLAINT MESSAGES:
   - If the message is negative, disappointed, rude, critical, sarcastic-negative, complaining, or angry:
     set sentiment="negative", shouldAutoReply=false, shouldFlagForTriage=true, suggestedReply="".
6. SPAM / HARMFUL MESSAGES:
   - Spam/bot/crypto scam → sentiment="spam", shouldAutoReply=false, shouldFlagForTriage=false, suggestedReply="".
   - Abuse/harassment/threat → sentiment="harmful", shouldAutoReply=false, shouldFlagForTriage=true, suggestedReply="".
7. If they ask a genuine question about the Story OR a personal question about the creator (whereabouts, studio, city, birthplace, daily activity, age, personal life): NEVER fabricate or improvise personal details or unverified business facts. Answer ONLY using the Story content, DM Knowledge Repository, and guidelines provided above (and set "info_found_in_context": true). If the requested detail is NOT explicitly present above, set "info_found_in_context": false, "requires_human_review": true, "shouldAutoReply": false, "shouldFlagForTriage": true, "suggestedReply": "".

OUTPUT FORMAT — Return ONLY valid JSON:
{
  "sentiment": "positive|question|neutral|negative|spam|harmful",
  "intent": "short snake_case or phrase describing viewer intent",
  "confidence": 0.0-1.0,
  "info_found_in_context": true,
  "requires_human_review": false,
  "suggestedReply": "1-2 sentence Story-contextual reply (empty string when shouldAutoReply is false)",
  "shouldAutoReply": true/false,
  "shouldFlagForTriage": true/false,
  "leadScore": 0-3,
  "reasoning": "1-sentence explanation referencing the Story context and intent"
}`;

  const groq = new GroqProvider(groqApiKey, config.AI_GROQ_MODEL || 'openai/gpt-oss-120b');
  const isOpenAiKey = Boolean(groqApiKey && groqApiKey.startsWith('sk-') && !groqApiKey.startsWith('gsk_'));
  const aiRes = await groq.generateObject(prompt, storyReplyClassificationSchema, {
    temperature: 0.85,
    maxTokens: 2000,
    skipCache: true,
    ...(!isOpenAiKey && inboundText.length <= 120 ? { model: 'openai/gpt-oss-20b' } : {}),
  });

  if (!aiRes.ok) {
    logger.warn('Story reply AI classification failed — flagging for human review', {
      messageId: dmEvent.messageId,
      error: aiRes.error?.message,
    });
    return {
      sentiment: 'neutral',
      intent: 'ai_error',
      confidence: 0,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: 0,
      reasoning: `Story reply AI classification failed: ${aiRes.error?.message || 'unknown error'}`,
    };
  }

  const parsed = aiRes.value;

  // Enforce triage-only policy for negative, harmful, or spam Story replies
  if (parsed.sentiment === 'negative' || parsed.sentiment === 'harmful') {
    return {
      sentiment: parsed.sentiment,
      intent: parsed.intent,
      confidence: parsed.confidence,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: parsed.leadScore,
      reasoning: parsed.reasoning || `Negative Story reply on "${storyContext.storyTitle}" — flagged for human review`,
    };
  }

  if (parsed.sentiment === 'spam') {
    return {
      sentiment: 'spam',
      intent: parsed.intent,
      confidence: parsed.confidence,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: false,
      leadScore: 0,
      reasoning: parsed.reasoning || 'Spam Story reply suppressed',
    };
  }

  if (parsed.info_found_in_context === false || parsed.requires_human_review === true) {
    return {
      sentiment: parsed.sentiment === 'question' ? 'question' : 'neutral',
      intent: parsed.intent,
      confidence: parsed.confidence,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: parsed.leadScore,
      reasoning:
        parsed.reasoning ||
        `Requested detail not covered in Story context or Knowledge Repository on "${storyContext.storyTitle}" — flagged for human review`,
    };
  }

  if (isPersonalCreatorQuestion(inboundText) && parsed.info_found_in_context !== true) {
    return {
      sentiment: 'question',
      intent: parsed.intent || 'personal_creator_question',
      confidence: parsed.confidence,
      suggestedReply: '',
      shouldAutoReply: false,
      shouldFlagForTriage: true,
      leadScore: parsed.leadScore,
      reasoning:
        'Personal question about the creator not explicitly covered in Story context or Knowledge Repository — flagged for human review',
    };
  }

  let reply = (parsed.suggestedReply || '').trim();
  let usedClichéFallback = false;

  if (parsed.shouldAutoReply && reply) {
    const storyAllowedFacts = [
      storyContext.storyContentSummary,
      dmKnowledgeBase,
      customInstructions,
      creatorVoiceContext,
    ]
      .filter(Boolean)
      .join('\n');
    const ungroundedClaim = detectUngroundedPersonalClaim(reply, storyAllowedFacts);
    if (ungroundedClaim) {
      return {
        sentiment: parsed.sentiment === 'question' ? 'question' : 'neutral',
        intent: parsed.intent,
        confidence: parsed.confidence,
        suggestedReply: '',
        shouldAutoReply: false,
        shouldFlagForTriage: true,
        leadScore: parsed.leadScore,
        reasoning: `${parsed.reasoning ? `${parsed.reasoning} ` : ''}[Grounding Guard: ${ungroundedClaim}]`,
      };
    }

    if (containsGenericDmCliché(reply)) {
      reply = buildStoryGroundedFallbackReply(storyContext, inboundText);
      usedClichéFallback = true;
    }
    try {
      const humanized = ContentHumanizer.humanize(reply, 'instagram');
      reply = humanized.humanized || reply;
    } catch {
      // keep raw
    }
    reply = ContentGuard.sanitizeOutput(reply);
  }

  return {
    sentiment: parsed.sentiment,
    intent: parsed.intent,
    confidence: parsed.confidence,
    suggestedReply: parsed.shouldAutoReply ? reply : '',
    shouldAutoReply: Boolean(parsed.shouldAutoReply && reply),
    shouldFlagForTriage: Boolean(parsed.shouldFlagForTriage),
    leadScore: parsed.leadScore,
    reasoning: parsed.reasoning,
    usedClichéFallback,
  };
}

export interface ProcessStoryReplyResult {
  handled: boolean;
  outcome:
    | 'positive_reaction_sent'
    | 'negative_reaction_flagged'
    | 'reaction_disabled'
    | 'reaction_failed'
    | 'ambiguous_reaction_skipped'
    | 'story_reply_sent'
    | 'negative_message_flagged'
    | 'story_reply_flagged'
    | 'story_reply_disabled'
    | 'story_reply_spam_skipped'
    | 'story_reply_send_failed';
  storyContext: ResolvedStoryContext;
  reactionMode?: 'native_reaction' | 'emoji_dm_reply';
  reactionSent?: string;
  replySent?: string;
  error?: string;
  retryable?: boolean;
}

/**
 * Unified handler for inbound Instagram `story_reply` webhook events (both quick-emoji
 * reactions and "Send message" text replies). Shared by the synchronous webhook fallback
 * and the durable QStash outbound worker so behavior is identical on both paths.
 */
export async function processStoryReplyInbound(params: {
  supabaseClient: any;
  workspaceId: string;
  igUserId: string;
  accessToken: string;
  automation: InstagramCommentAutomation;
  dmEvent: DmEvent;
  groqApiKey: string;
  brandUsername?: string;
  brandPersona?: string;
  customInstructions?: string;
  dmKnowledgeBase?: string;
  creatorVoiceContext?: string;
  responseLanguage?: SupportedResponseLanguage;
  responseStyle?: MultilingualResponseStyle;
  writingScript?: MultilingualWritingScript;
  triggerSurface?: 'story_reply' | 'dm_keyword';
  reactionOnlyNoDmFallback?: boolean;
  onReplySent?: () => Promise<void>;
}): Promise<ProcessStoryReplyResult> {
  const {
    supabaseClient,
    workspaceId,
    igUserId,
    accessToken,
    automation,
    dmEvent,
    groqApiKey,
    brandUsername,
    brandPersona,
    customInstructions,
    dmKnowledgeBase,
    creatorVoiceContext,
    responseLanguage,
    responseStyle,
    writingScript,
    triggerSurface = 'story_reply',
    reactionOnlyNoDmFallback = false,
    onReplySent,
  } = params;

  const storyContext = await resolveStoryContextForReply({
    supabaseClient,
    workspaceId,
    storyMediaId: dmEvent.storyId,
    storyUrl: dmEvent.storyUrl,
    accessToken,
  });

  const emojiClass = classifyStoryEmojiReaction(dmEvent.text);
  const storyLabel = `"${storyContext.storyTitle}"`;

  // ── Branch A: Emoji-only Story reaction ─────────────────────────────────────
  if (emojiClass.isEmojiOnly) {
    if (emojiClass.sentiment === 'negative') {
      const reason = `[Story Reaction] Negative emoji reaction (${emojiClass.emojis.join(' ')}) on Story ${storyLabel} — flagged for human review`;
      await supabaseClient.from('instagram_dm_logs').upsert(
        {
          workspace_id: workspaceId,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'negative',
          confidence: 0.95,
          ai_reply: 'SKIP',
          auto_replied: false,
          escalated: true,
          delivery_status: 'needs_review',
          lead_score: 1,
          trigger_surface: triggerSurface,
          reasoning: reason,
        },
        { onConflict: 'message_id', ignoreDuplicates: false }
      );

      if (storyContext.engagementConfig.flagNegativeReactions !== false) {
        await supabaseClient.from('instagram_flagged_dms').upsert(
          {
            workspace_id: workspaceId,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: dmEvent.senderUsername,
            message_text: dmEvent.text,
            classification: 'negative',
            ai_suggested_reply: null,
            lead_score: 1,
            reasoning: reason,
            status: 'pending',
          },
          { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
        );
      }

      await recordStoryWebhookEngagement({
        supabaseClient,
        storyPublishJobId: storyContext.storyPublishJobId,
        messageId: dmEvent.messageId,
        eventType: 'reaction',
        senderUsername: dmEvent.senderUsername || null,
        text: dmEvent.text,
        sentiment: 'negative',
        outcome: 'negative_reaction_flagged',
        flagged: true,
      });

      return { handled: true, outcome: 'negative_reaction_flagged', storyContext };
    }

    if (emojiClass.sentiment === 'positive') {
      if (!storyContext.engagementConfig.enabled) {
        await supabaseClient.from('instagram_dm_logs').upsert(
          {
            workspace_id: workspaceId,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: dmEvent.senderUsername,
            message_text: dmEvent.text,
            classification: 'positive',
            confidence: 0.95,
            ai_reply: 'SKIP',
            auto_replied: false,
            escalated: false,
            lead_score: 0,
            trigger_surface: triggerSurface,
            reasoning: `[Story Reaction] Auto-reaction disabled for Story ${storyLabel}`,
          },
          { onConflict: 'message_id', ignoreDuplicates: false }
        );
        await recordStoryWebhookEngagement({
          supabaseClient,
          storyPublishJobId: storyContext.storyPublishJobId,
          messageId: dmEvent.messageId,
          eventType: 'reaction',
          senderUsername: dmEvent.senderUsername || null,
          text: dmEvent.text,
          sentiment: 'positive',
          outcome: 'reaction_disabled',
        });
        return { handled: true, outcome: 'reaction_disabled', storyContext };
      }

      const targetEmoji = storyContext.engagementConfig.positiveReactionEmoji || '❤️';
      const reactRes = await automation.sendMessageReaction(
        accessToken,
        igUserId,
        dmEvent.senderId,
        dmEvent.messageId,
        targetEmoji,
        { allowDmFallback: !reactionOnlyNoDmFallback }
      );

      if (reactRes.ok) {
        const reason =
          reactRes.mode === 'native_reaction'
            ? `[Story Reaction] Auto-reacted with native ${reactRes.reactionSent} (love) to positive reaction on Story ${storyLabel}`
            : `[Story Reaction] Sent configured emoji reply ${reactRes.reactionSent} to positive reaction on Story ${storyLabel}`;

        await supabaseClient.from('instagram_dm_logs').upsert(
          {
            workspace_id: workspaceId,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: dmEvent.senderUsername,
            message_text: dmEvent.text,
            classification: 'positive',
            confidence: 0.95,
            ai_reply: reactRes.reactionSent,
            auto_replied: true,
            escalated: false,
            delivery_status: 'sent',
            reply_sent_at: new Date().toISOString(),
            lead_score: 0,
            trigger_surface: triggerSurface,
            reasoning: reason,
          },
          { onConflict: 'message_id', ignoreDuplicates: false }
        );

        await recordStoryWebhookEngagement({
          supabaseClient,
          storyPublishJobId: storyContext.storyPublishJobId,
          messageId: dmEvent.messageId,
          eventType: 'reaction',
          senderUsername: dmEvent.senderUsername || null,
          text: dmEvent.text,
          sentiment: 'positive',
          outcome: 'positive_reaction_sent',
          aiReply: reactRes.reactionSent,
          aiReplied: true,
        });

        if (onReplySent) await onReplySent();
        return {
          handled: true,
          outcome: 'positive_reaction_sent',
          storyContext,
          reactionMode: reactRes.mode,
          reactionSent: reactRes.reactionSent,
        };
      }

      // For standalone DM emoji reactions with DM text fallback disabled, skip cleanly
      // without flagging as an error or sending any text message.
      if (reactionOnlyNoDmFallback) {
        const skipReason = `[Emoji Reaction] Native reaction unavailable — skipped text DM reply`;
        await supabaseClient.from('instagram_dm_logs').upsert(
          {
            workspace_id: workspaceId,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: dmEvent.senderUsername,
            message_text: dmEvent.text,
            classification: 'positive',
            confidence: 0.95,
            ai_reply: 'SKIP',
            auto_replied: false,
            escalated: false,
            delivery_status: 'logged',
            lead_score: 0,
            trigger_surface: triggerSurface,
            reasoning: skipReason,
          },
          { onConflict: 'message_id', ignoreDuplicates: false }
        );
        return {
          handled: true,
          outcome: 'ambiguous_reaction_skipped',
          storyContext,
          reactionMode: reactRes.mode,
        };
      }

      const failReason = `[Story Reaction] Failed to deliver ${targetEmoji} (${reactRes.mode}) on Story ${storyLabel}: ${reactRes.error || 'Meta API error'}`;
      await supabaseClient.from('instagram_dm_logs').upsert(
        {
          workspace_id: workspaceId,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'positive',
          confidence: 0.95,
          ai_reply: '',
          auto_replied: false,
          escalated: true,
          delivery_status: 'needs_review',
          lead_score: 0,
          trigger_surface: triggerSurface,
          reasoning: failReason,
        },
        { onConflict: 'message_id', ignoreDuplicates: false }
      );
      await supabaseClient.from('instagram_flagged_dms').upsert(
        {
          workspace_id: workspaceId,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'positive',
          ai_suggested_reply: targetEmoji,
          lead_score: 0,
          reasoning: failReason,
          status: 'pending',
        },
        { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
      );

      await recordStoryWebhookEngagement({
        supabaseClient,
        storyPublishJobId: storyContext.storyPublishJobId,
        messageId: dmEvent.messageId,
        eventType: 'reaction',
        senderUsername: dmEvent.senderUsername || null,
        text: dmEvent.text,
        sentiment: 'positive',
        outcome: 'reaction_failed',
        flagged: true,
      });

      return {
        handled: true,
        outcome: 'reaction_failed',
        storyContext,
        reactionMode: reactRes.mode,
        error: reactRes.error,
        retryable: false,
      };
    }

    // Ambiguous emoji — do not send a wrong auto-reaction; route Story reactions to Triage Queue for human review
    const shouldFlagAmbiguousStory = triggerSurface === 'story_reply' && !reactionOnlyNoDmFallback;
    const ambiguousReason = shouldFlagAmbiguousStory
      ? `[Story Reaction] ${emojiClass.reasoning} on Story ${storyLabel} — flagged for human review`
      : `[Story Reaction] ${emojiClass.reasoning} on Story ${storyLabel} — skipped auto-reaction`;

    await supabaseClient.from('instagram_dm_logs').upsert(
      {
        workspace_id: workspaceId,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'unrelated',
        confidence: 0.5,
        ai_reply: 'SKIP',
        auto_replied: false,
        escalated: shouldFlagAmbiguousStory,
        ...(shouldFlagAmbiguousStory ? { delivery_status: 'needs_review' } : {}),
        lead_score: 0,
        trigger_surface: triggerSurface,
        reasoning: ambiguousReason,
      },
      { onConflict: 'message_id', ignoreDuplicates: false }
    );

    if (shouldFlagAmbiguousStory) {
      await supabaseClient.from('instagram_flagged_dms').upsert(
        {
          workspace_id: workspaceId,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'unrelated',
          ai_suggested_reply: null,
          lead_score: 0,
          reasoning: ambiguousReason,
          status: 'pending',
        },
        { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
      );
    }

    await recordStoryWebhookEngagement({
      supabaseClient,
      storyPublishJobId: storyContext.storyPublishJobId,
      messageId: dmEvent.messageId,
      eventType: 'reaction',
      senderUsername: dmEvent.senderUsername || null,
      text: dmEvent.text,
      sentiment: 'ambiguous',
      outcome: 'ambiguous_reaction_skipped',
      ...(shouldFlagAmbiguousStory ? { flagged: true } : {}),
    });
    return { handled: true, outcome: 'ambiguous_reaction_skipped', storyContext };
  }

  // ── Branch B: Story "Send message" text reply ───────────────────────────────
  if (storyContext.engagementConfig.autoReplyStoryMessages === false) {
    const reason = `[Story Reply — ${storyLabel}] AI Story auto-reply disabled — queued for human review`;
    await supabaseClient.from('instagram_dm_logs').upsert(
      {
        workspace_id: workspaceId,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'unrelated',
        confidence: 1,
        ai_reply: 'SKIP',
        auto_replied: false,
        escalated: true,
        delivery_status: 'needs_review',
        lead_score: 0,
        trigger_surface: 'story_reply',
        reasoning: reason,
      },
      { onConflict: 'message_id', ignoreDuplicates: false }
    );
    await supabaseClient.from('instagram_flagged_dms').upsert(
      {
        workspace_id: workspaceId,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'unrelated',
        ai_suggested_reply: null,
        lead_score: 0,
        reasoning: reason,
        status: 'pending',
      },
      { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
    );
    await recordStoryWebhookEngagement({
      supabaseClient,
      storyPublishJobId: storyContext.storyPublishJobId,
      messageId: dmEvent.messageId,
      eventType: 'reply',
      senderUsername: dmEvent.senderUsername || null,
      text: dmEvent.text,
      sentiment: 'neutral',
      outcome: 'story_reply_disabled',
      flagged: true,
    });
    return { handled: true, outcome: 'story_reply_disabled', storyContext };
  }

  let recentStoryDmReplies: string[] = [];
  if (workspaceId && typeof lexicalEntropyGuard?.getRecentReplies === 'function') {
    try {
      recentStoryDmReplies = await lexicalEntropyGuard.getRecentReplies(`ig-dm:${workspaceId}`, 10);
    } catch {
      recentStoryDmReplies = [];
    }
  }

  const classified = await classifyAndReplyStoryMessage({
    groqApiKey,
    dmEvent,
    storyContext,
    brandUsername,
    brandPersona,
    customInstructions,
    dmKnowledgeBase,
    creatorVoiceContext,
    responseLanguage,
    responseStyle,
    writingScript,
    recentReplies: recentStoryDmReplies,
  });

  if (classified.sentiment === 'spam') {
    await supabaseClient.from('instagram_dm_logs').upsert(
      {
        workspace_id: workspaceId,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'spam',
        confidence: classified.confidence,
        ai_reply: 'SKIP',
        auto_replied: false,
        escalated: false,
        delivery_status: 'sent',
        lead_score: 0,
        trigger_surface: 'story_reply',
        reasoning: `[Story Reply — ${storyLabel}] ${classified.reasoning}`,
      },
      { onConflict: 'message_id', ignoreDuplicates: false }
    );
    return { handled: true, outcome: 'story_reply_spam_skipped', storyContext };
  }

  const isNegativeOrHarmful =
    classified.sentiment === 'negative' || classified.sentiment === 'harmful';

  if (isNegativeOrHarmful || classified.shouldFlagForTriage || !classified.shouldAutoReply || !classified.suggestedReply) {
    const flagClassification =
      classified.sentiment === 'harmful'
        ? 'harmful'
        : classified.sentiment === 'negative'
          ? 'negative'
          : classified.sentiment === 'question'
            ? 'question'
            : 'unrelated';
    const triageReason = `[Story Reply — ${storyLabel}] ${classified.reasoning || 'Flagged for human review'}`;

    await supabaseClient.from('instagram_dm_logs').upsert(
      {
        workspace_id: workspaceId,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: flagClassification,
        confidence: classified.confidence,
        ai_reply: 'SKIP',
        auto_replied: false,
        escalated: true,
        delivery_status: 'needs_review',
        lead_score: classified.leadScore,
        trigger_surface: 'story_reply',
        reasoning: triageReason,
      },
      { onConflict: 'message_id', ignoreDuplicates: false }
    );

    if (!isNegativeOrHarmful || storyContext.engagementConfig.flagNegativeMessages !== false) {
      await supabaseClient.from('instagram_flagged_dms').upsert(
        {
          workspace_id: workspaceId,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: flagClassification,
          ai_suggested_reply: null,
          lead_score: classified.leadScore,
          reasoning: triageReason,
          status: 'pending',
        },
        { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
      );
    }

    await recordStoryWebhookEngagement({
      supabaseClient,
      storyPublishJobId: storyContext.storyPublishJobId,
      messageId: dmEvent.messageId,
      eventType: 'reply',
      senderUsername: dmEvent.senderUsername || null,
      text: dmEvent.text,
      sentiment: classified.sentiment,
      outcome: isNegativeOrHarmful ? 'negative_message_flagged' : 'story_reply_flagged',
      flagged: true,
    });

    return {
      handled: true,
      outcome: isNegativeOrHarmful ? 'negative_message_flagged' : 'story_reply_flagged',
      storyContext,
    };
  }

  const sendRes = await automation.sendPrivateMessage(
    accessToken,
    igUserId,
    dmEvent.senderId,
    classified.suggestedReply
  );

  if (!sendRes) {
    const failReason = `[Story Reply — ${storyLabel}] ${classified.reasoning} (Send failed — check messaging window and permissions)`;
    await supabaseClient.from('instagram_dm_logs').upsert(
      {
        workspace_id: workspaceId,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: classified.sentiment === 'positive' ? 'greeting' : classified.sentiment,
        confidence: classified.confidence,
        ai_reply: classified.suggestedReply,
        auto_replied: false,
        escalated: true,
        delivery_status: 'needs_review',
        lead_score: classified.leadScore,
        trigger_surface: 'story_reply',
        reasoning: failReason,
      },
      { onConflict: 'message_id', ignoreDuplicates: false }
    );
    await supabaseClient.from('instagram_flagged_dms').upsert(
      {
        workspace_id: workspaceId,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: classified.sentiment === 'positive' ? 'greeting' : classified.sentiment,
        ai_suggested_reply: classified.suggestedReply,
        lead_score: classified.leadScore,
        reasoning: failReason,
        status: 'pending',
      },
      { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
    );
    await recordStoryWebhookEngagement({
      supabaseClient,
      storyPublishJobId: storyContext.storyPublishJobId,
      messageId: dmEvent.messageId,
      eventType: 'reply',
      senderUsername: dmEvent.senderUsername || null,
      text: dmEvent.text,
      sentiment: classified.sentiment,
      outcome: 'story_reply_send_failed',
      aiReply: classified.suggestedReply,
      flagged: true,
    });
    return {
      handled: true,
      outcome: 'story_reply_send_failed',
      storyContext,
      error: 'Meta API rejected Story reply DM send',
      retryable: true,
    };
  }

  const sentReason = `[Story Reply — ${storyLabel}] ${classified.reasoning}`;
  await supabaseClient.from('instagram_dm_logs').upsert(
    {
      workspace_id: workspaceId,
      message_id: dmEvent.messageId,
      sender_id: dmEvent.senderId,
      sender_username: dmEvent.senderUsername,
      message_text: dmEvent.text,
      classification: classified.sentiment === 'positive' ? 'greeting' : classified.sentiment,
      confidence: classified.confidence,
      ai_reply: classified.suggestedReply,
      auto_replied: true,
      escalated: false,
      delivery_status: 'sent',
      reply_sent_at: new Date().toISOString(),
      lead_score: classified.leadScore,
      trigger_surface: 'story_reply',
      reasoning: sentReason,
    },
    { onConflict: 'message_id', ignoreDuplicates: false }
  );

  await recordStoryWebhookEngagement({
    supabaseClient,
    storyPublishJobId: storyContext.storyPublishJobId,
    messageId: dmEvent.messageId,
    eventType: 'reply',
    senderUsername: dmEvent.senderUsername || null,
    text: dmEvent.text,
    sentiment: classified.sentiment,
    outcome: 'story_reply_sent',
    aiReply: classified.suggestedReply,
    aiReplied: true,
  });

  if (onReplySent) await onReplySent();
  return {
    handled: true,
    outcome: 'story_reply_sent',
    storyContext,
    replySent: classified.suggestedReply,
  };
}
