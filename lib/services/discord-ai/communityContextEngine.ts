import { createHash } from 'crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { validateUrlForFetch } from '@/lib/utils/url-validation';
import { discordAdapter } from '@/lib/platforms/DiscordAdapter';
import { logger } from '@/lib/logger';
import {
  type ContextCitation,
  type DiscordAIConfig,
  type DiscordChannelAIConfig,
  type RetrievedCommunityContext,
} from './types';
import { detectPromptInjection, sanitizeUntrustedText } from './safetyLayer';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her',
  'was', 'one', 'our', 'out', 'has', 'have', 'been', 'will', 'your', 'from',
  'they', 'what', 'when', 'where', 'which', 'who', 'whom', 'why', 'how',
  'this', 'that', 'with', 'about', 'into', 'does', 'did', 'would', 'could',
  'should', 'please', 'help', 'any', 'some', 'there', 'here', 'just', 'like',
  'we', 'me', 'us', 'my', 'it', 'is', 'am', 'be', 'do', 'to', 'of', 'in', 'on',
  'at', 'by', 'an', 'as', 'or', 'if', 'so', 'no', 'up', 'tell', 'know',
  'hey', 'hi', 'hello', 'guys', 'everyone', 'anyone', 'someone', 'thanks',
  'thank', 'really', 'actually',
]);

export function defaultDiscordAIConfig(workspaceId: string, guildId: string, guildName?: string | null): DiscordAIConfig {
  return {
    workspace_id: workspaceId,
    guild_id: guildId,
    guild_name: guildName || null,
    enabled: false,
    operating_mode: 'suggestion',
    confidence_threshold: 0.72,
    community_name: guildName || '',
    community_purpose: '',
    community_category: 'General',
    community_description: '',
    tone: 'helpful and friendly',
    communication_style: 'balanced',
    response_language: 'English',
    response_length: 'short',
    use_emojis: false,
    allowed_content: '',
    restricted_content: '',
    promotion_policy: '',
    spam_policy: '',
    moderation_instructions: '',
    auto_reply_enabled: true,
    contextual_replies_enabled: true,
    faq_automation_enabled: true,
    moderation_enabled: true,
    conversation_summaries_enabled: true,
    unanswered_detection_enabled: true,
    community_assistant_enabled: true,
    onboarding_enabled: false,
    moderator_assistant_enabled: true,
    low_confidence_behavior: 'clarify',
    support_channel_id: null,
    auto_delete_high_severity: false,
    human_takeover_minutes: 30,
    unanswered_wait_minutes: 30,
    context_window_messages: 12,
    max_replies_per_hour_server: 30,
    max_replies_per_hour_channel: 12,
    welcome_channel_id: null,
    welcome_message_template: '',
    recommended_channels: [],
    onboarding_links: [],
    ai_model: null,
  };
}

export function resolveEffectiveCommunityName(params: {
  savedCommunityName?: string | null;
  savedGuildName?: string | null;
  currentGuildName?: string | null;
  otherGuildNames?: string[];
}): { communityName: string; healed: boolean } {
  const saved = (params.savedCommunityName || '').trim();
  const savedGuild = (params.savedGuildName || '').trim();
  const currentGuild = (params.currentGuildName || '').trim();

  if (!saved) {
    return { communityName: currentGuild, healed: Boolean(currentGuild) };
  }

  if (currentGuild) {
    if (
      savedGuild &&
      savedGuild.toLowerCase() !== currentGuild.toLowerCase() &&
      saved.toLowerCase() === savedGuild.toLowerCase()
    ) {
      return { communityName: currentGuild, healed: true };
    }

    const matchesOtherGuild = (params.otherGuildNames || []).some(
      (other) =>
        other.trim().toLowerCase() === saved.toLowerCase() &&
        other.trim().toLowerCase() !== currentGuild.toLowerCase()
    );
    if (matchesOtherGuild) {
      return { communityName: currentGuild, healed: true };
    }
  }

  return { communityName: saved, healed: false };
}

export async function getOrDefaultServerConfig(
  workspaceId: string,
  guildId: string,
  guildName?: string | null,
  options?: { otherGuildNames?: string[] }
): Promise<DiscordAIConfig> {
  const { data } = await supabaseAdmin
    .from('discord_ai_configs')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('guild_id', guildId)
    .maybeSingle();

  if (!data) {
    return defaultDiscordAIConfig(workspaceId, guildId, guildName);
  }

  const { communityName, healed } = resolveEffectiveCommunityName({
    savedCommunityName: data.community_name,
    savedGuildName: data.guild_name,
    currentGuildName: guildName,
    otherGuildNames: options?.otherGuildNames,
  });
  const nextGuildName = guildName?.trim() || data.guild_name || null;

  if (
    data.id &&
    (healed || (guildName?.trim() && guildName.trim() !== (data.guild_name || '').trim()))
  ) {
    void Promise.resolve(
      supabaseAdmin
        .from('discord_ai_configs')
        .update({
          community_name: communityName,
          guild_name: nextGuildName,
          updated_at: new Date().toISOString(),
        })
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
    ).catch(() => {});
  }

  return {
    ...defaultDiscordAIConfig(workspaceId, guildId, guildName),
    ...data,
    community_name: communityName,
    guild_name: nextGuildName,
    confidence_threshold: Number(data.confidence_threshold ?? 0.72),
    recommended_channels: Array.isArray(data.recommended_channels) ? data.recommended_channels : [],
    onboarding_links: Array.isArray(data.onboarding_links) ? data.onboarding_links : [],
  };
}

export async function upsertServerConfig(
  workspaceId: string,
  guildId: string,
  updates: Partial<DiscordAIConfig>
): Promise<DiscordAIConfig> {
  const payload = {
    ...updates,
    workspace_id: workspaceId,
    guild_id: guildId,
    updated_at: new Date().toISOString(),
  };
  delete (payload as Partial<DiscordAIConfig>).id;
  delete (payload as Partial<DiscordAIConfig>).created_at;

  const { data, error } = await supabaseAdmin
    .from('discord_ai_configs')
    .upsert(payload, { onConflict: 'workspace_id,guild_id' })
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to save Discord AI config: ${error.message}`);
  }
  return {
    ...defaultDiscordAIConfig(workspaceId, guildId),
    ...data,
    confidence_threshold: Number(data.confidence_threshold ?? 0.72),
  };
}

export async function listChannelConfigs(
  workspaceId: string,
  guildId: string
): Promise<DiscordChannelAIConfig[]> {
  const { data } = await supabaseAdmin
    .from('discord_channel_ai_configs')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('guild_id', guildId)
    .order('channel_name', { ascending: true });

  return (data || []).map((row: any) => ({
    ...row,
    enabled_features: row.enabled_features || {},
    authorized_context_sources: Array.isArray(row.authorized_context_sources)
      ? row.authorized_context_sources
      : ['messages', 'pins', 'faqs', 'knowledge'],
  }));
}

export async function upsertChannelConfig(
  workspaceId: string,
  guildId: string,
  channelId: string,
  updates: Partial<DiscordChannelAIConfig>
): Promise<DiscordChannelAIConfig> {
  const payload = {
    ...updates,
    workspace_id: workspaceId,
    guild_id: guildId,
    channel_id: channelId,
    updated_at: new Date().toISOString(),
  };
  delete (payload as Partial<DiscordChannelAIConfig>).id;

  const { data, error } = await supabaseAdmin
    .from('discord_channel_ai_configs')
    .upsert(payload, { onConflict: 'workspace_id,guild_id,channel_id' })
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to save Discord channel AI config: ${error.message}`);
  }
  return data as DiscordChannelAIConfig;
}

export function tokenizeForSearch(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export function computeLexicalScore(queryTokens: string[], docText: string, extraKeywords: string[] = []): number {
  if (queryTokens.length === 0) return 0;
  const docTokens = new Set(tokenizeForSearch(docText));
  const keywordSet = new Set(extraKeywords.map((k) => k.toLowerCase().trim()).filter(Boolean));
  let matched = 0;
  let exactDomainMatches = 0;
  for (const qt of queryTokens) {
    if (keywordSet.has(qt)) {
      matched += 1.35;
      if (qt.length >= 4) exactDomainMatches += 1;
    } else if (docTokens.has(qt)) {
      matched += 1;
      if (qt.length >= 4) exactDomainMatches += 1;
    } else {
      for (const dt of docTokens) {
        if (dt.length >= 4 && qt.length >= 4 && (dt.startsWith(qt.slice(0, 4)) || qt.startsWith(dt.slice(0, 4)))) {
          matched += 0.55;
          break;
        }
      }
    }
  }
  if (matched === 0) return 0;
  const rawScore = matched / Math.max(1, queryTokens.length);
  const boosted =
    exactDomainMatches >= 1
      ? Math.max(rawScore, exactDomainMatches >= 2 ? 0.75 : 0.55)
      : rawScore;
  return Math.max(0, Math.min(1, Math.round(boosted * 1000) / 1000));
}

export function chunkText(rawText: string, maxChars = 900, overlapChars = 120): string[] {
  const cleaned = String(rawText || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const paragraphs = cleaned.split(/\n\n+/);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    if ((current + '\n\n' + trimmed).length <= maxChars) {
      current = current ? `${current}\n\n${trimmed}` : trimmed;
    } else {
      if (current) {
        chunks.push(current);
        const tail = overlapChars > 0 ? current.slice(-overlapChars) : '';
        current = tail ? `${tail}\n${trimmed}` : trimmed;
      } else {
        current = trimmed;
      }
      while (current.length > maxChars) {
        chunks.push(current.slice(0, maxChars));
        current = current.slice(Math.max(1, maxChars - overlapChars));
      }
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

export function stripHtmlToText(html: string): string {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|br|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function fetchPublicKnowledgeUrl(
  targetUrl: string,
  options: {
    maxRedirects?: number;
    timeoutMs?: number;
    validateUrl?: typeof validateUrlForFetch;
    fetchFn?: typeof fetch;
  } = {}
): Promise<{ finalUrl: string; contentType: string; rawBody: string }> {
  const {
    maxRedirects = 5,
    timeoutMs = 10_000,
    validateUrl = validateUrlForFetch,
    fetchFn = fetch,
  } = options;

  let currentUrl = targetUrl.trim();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validation = await validateUrl(currentUrl);
    if (!validation.allowed) {
      throw new Error(`Blocked URL (${validation.reason || 'unsafe target'})`);
    }

    // Cloudflare Workers rejects `redirect: 'error'` without the `fetch_redirect_error`
    // compatibility flag; manual redirects also let us re-validate every hop against SSRF.
    const res = await fetchFn(currentUrl, {
      headers: {
        'User-Agent': 'UnoolDiscordKnowledgeIndexer/1.0',
        Accept: 'text/html, text/plain, application/xhtml+xml;q=0.9, */*;q=0.8',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`Redirect (${res.status}) missing Location header`);
      }
      if (hop === maxRedirects) {
        throw new Error('Too many redirects while fetching URL');
      }
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new Error('Invalid redirect URL');
      }
      continue;
    }

    if (!res.ok) {
      throw new Error(`Failed to fetch URL (HTTP ${res.status})`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawBody = await res.text();
    return { finalUrl: currentUrl, contentType, rawBody };
  }

  throw new Error('Too many redirects while fetching URL');
}

export async function indexKnowledgeSource(sourceId: string, workspaceId: string, guildId: string): Promise<{
  ok: boolean;
  chunkCount: number;
  error?: string;
}> {
  const { data: source, error: fetchErr } = await supabaseAdmin
    .from('discord_knowledge_sources')
    .select('*')
    .eq('id', sourceId)
    .eq('workspace_id', workspaceId)
    .eq('guild_id', guildId)
    .maybeSingle();

  if (fetchErr || !source) {
    return { ok: false, chunkCount: 0, error: 'Knowledge source not found in this server.' };
  }

  await supabaseAdmin
    .from('discord_knowledge_sources')
    .update({ status: 'indexing', last_error: null, updated_at: new Date().toISOString() })
    .eq('id', sourceId)
    .eq('workspace_id', workspaceId);

  try {
    let content = '';
    if (source.source_type === 'url') {
      const targetUrl = String(source.source_url || '').trim();
      const { contentType, rawBody } = await fetchPublicKnowledgeUrl(targetUrl);
      if (rawBody.length > 500_000) {
        content = rawBody.slice(0, 500_000);
      } else {
        content = rawBody;
      }
      if (contentType.includes('html') || /<html|<body/i.test(content)) {
        content = stripHtmlToText(content);
      }
    } else if (source.source_type === 'pinned_messages') {
      if (!source.channel_id) {
        throw new Error('Channel ID is required for pinned message indexing.');
      }
      // Verify channel is explicitly authorized for context
      const { data: chCfg } = await supabaseAdmin
        .from('discord_channel_ai_configs')
        .select('context_authorized')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .eq('channel_id', source.channel_id)
        .maybeSingle();
      if (!chCfg?.context_authorized) {
        throw new Error('Channel is not marked as context-authorized.');
      }
      const pins = await discordAdapter.fetchChannelPins(source.channel_id, guildId);
      if (!pins.ok) {
        throw new Error(pins.error || 'Failed to fetch pinned messages.');
      }
      content = pins.messages
        .filter((m) => m.content && m.content.trim())
        .map((m) => `[${m.author.displayName}] ${m.content}${m.jumpUrl ? ` (${m.jumpUrl})` : ''}`)
        .join('\n\n');
      if (!content) {
        content = '';
      }
    } else {
      content = String(source.raw_content || '').trim();
    }

    const sanitized = content.slice(0, 120_000);
    const contentHash = createHash('sha256').update(sanitized).digest('hex');
    const chunks = chunkText(sanitized);

    // Replace existing chunks atomically (scoped by workspace_id + guild_id + source_id)
    await supabaseAdmin
      .from('discord_knowledge_chunks')
      .delete()
      .eq('source_id', sourceId)
      .eq('workspace_id', workspaceId)
      .eq('guild_id', guildId);

    if (chunks.length > 0) {
      const rows = chunks.slice(0, 80).map((chunk, idx) => ({
        source_id: sourceId,
        workspace_id: workspaceId,
        guild_id: guildId,
        channel_id: source.channel_id || null,
        chunk_index: idx,
        content: sanitizeUntrustedText(chunk, 1200),
        token_estimate: Math.ceil(chunk.length / 4),
        metadata: {
          title: source.title,
          source_type: source.source_type,
          source_url: source.source_url || null,
          prompt_injection_warning: detectPromptInjection(chunk).detected,
        },
      }));
      const { error: insErr } = await supabaseAdmin
        .from('discord_knowledge_chunks')
        .insert(rows);
      if (insErr) throw new Error(insErr.message);
    }

    await supabaseAdmin
      .from('discord_knowledge_sources')
      .update({
        status: 'indexed',
        content_hash: contentHash,
        chunk_count: Math.min(chunks.length, 80),
        last_error: null,
        last_indexed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', sourceId)
      .eq('workspace_id', workspaceId);

    return { ok: true, chunkCount: Math.min(chunks.length, 80) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('Discord knowledge indexing failed', { sourceId, workspaceId, guildId, error: message });
    await supabaseAdmin
      .from('discord_knowledge_sources')
      .update({
        status: 'failed',
        last_error: message.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq('id', sourceId)
      .eq('workspace_id', workspaceId);
    return { ok: false, chunkCount: 0, error: message };
  }
}

export async function retrieveCommunityContext(params: {
  workspaceId: string;
  guildId: string;
  channelId: string;
  query: string;
  serverConfig: DiscordAIConfig;
  channelConfig?: DiscordChannelAIConfig | null;
  recentMessages?: Array<{
    id: string;
    channelId: string;
    author: { id: string; displayName: string; isBot: boolean };
    content: string;
    timestamp: string;
    jumpUrl: string | null;
  }>;
  authorizedChannelIds?: Set<string>;
}): Promise<RetrievedCommunityContext> {
  const queryTokens = tokenizeForSearch(params.query);
  const sourcesAllowed = new Set(
    params.channelConfig?.authorized_context_sources || ['messages', 'pins', 'faqs', 'knowledge']
  );

  const citations: ContextCitation[] = [];
  let topFaqScore = 0;
  let topKnowledgeScore = 0;

  // 1. Authorized FAQs (strictly scoped by workspace_id + guild_id)
  if (sourcesAllowed.has('faqs')) {
    const { data: faqs } = await supabaseAdmin
      .from('discord_faqs')
      .select('id, question, answer, keywords, source_url, category')
      .eq('workspace_id', params.workspaceId)
      .eq('guild_id', params.guildId)
      .eq('enabled', true)
      .limit(100);

    for (const faq of faqs || []) {
      const score = computeLexicalScore(
        queryTokens,
        `${faq.question} ${faq.answer} ${faq.category || ''}`,
        Array.isArray(faq.keywords) ? faq.keywords : []
      );
      if (score >= 0.28) {
        topFaqScore = Math.max(topFaqScore, score);
        citations.push({
          sourceType: 'faq',
          id: String(faq.id),
          title: String(faq.question),
          snippet: sanitizeUntrustedText(String(faq.answer), 500),
          url: faq.source_url || null,
          score,
        });
      }
    }
  }

  // 2. Authorized Knowledge Chunks (strictly scoped by workspace_id + guild_id + authorized channels)
  if (sourcesAllowed.has('knowledge') || sourcesAllowed.has('pins')) {
    let q = supabaseAdmin
      .from('discord_knowledge_chunks')
      .select('id, source_id, channel_id, chunk_index, content, metadata')
      .eq('workspace_id', params.workspaceId)
      .eq('guild_id', params.guildId)
      .limit(150);

    const tsQuery = queryTokens.slice(0, 6).join(' | ');
    if (tsQuery) {
      q = q.textSearch('search_vector', tsQuery, { type: 'websearch', config: 'english' });
    }

    let { data: chunks } = await q;
    if (!chunks || chunks.length === 0) {
      // Fallback recent chunks scoped to tenant+guild for lexical ranking (e.g. non-English / partial stems)
      const fallback = await supabaseAdmin
        .from('discord_knowledge_chunks')
        .select('id, source_id, channel_id, chunk_index, content, metadata')
        .eq('workspace_id', params.workspaceId)
        .eq('guild_id', params.guildId)
        .limit(80);
      chunks = fallback.data;
    }

    const matchedKnowledgeIds = new Set<string>();
    let knowledgeMatchCount = 0;

    for (const chunk of chunks || []) {
      const meta = (chunk.metadata || {}) as Record<string, any>;
      const isPin = meta.source_type === 'pinned_messages';
      if (isPin && !sourcesAllowed.has('pins')) continue;
      if (!isPin && !sourcesAllowed.has('knowledge')) continue;
      if (
        chunk.channel_id &&
        params.authorizedChannelIds &&
        !params.authorizedChannelIds.has(String(chunk.channel_id))
      ) {
        continue;
      }

      const titleText = String(meta.title || '');
      const score = computeLexicalScore(queryTokens, `${titleText} ${String(chunk.content || '')}`);
      if (score >= 0.25) {
        const idStr = String(chunk.id);
        matchedKnowledgeIds.add(idStr);
        if (!isPin) knowledgeMatchCount += 1;
        topKnowledgeScore = Math.max(topKnowledgeScore, score);
        citations.push({
          sourceType: isPin ? 'pin' : 'knowledge',
          id: idStr,
          title: titleText || (isPin ? 'Pinned Message' : 'Knowledge Base'),
          snippet: sanitizeUntrustedText(String(chunk.content || ''), 500),
          url: typeof meta.source_url === 'string' ? meta.source_url : null,
          score,
        });
      }
    }

    // If lexical matches on admin knowledge are sparse (e.g. typos or broad overview questions like
    // "who are we?" / "company name?"), include up to 2 homepage/overview chunks (chunk_index === 0).
    if (sourcesAllowed.has('knowledge') && knowledgeMatchCount < 2) {
      let overviewCandidates = (chunks || []).filter((c: any) => {
        const meta = (c.metadata || {}) as Record<string, any>;
        return Number(c.chunk_index) === 0 && meta.source_type !== 'pinned_messages';
      });
      if (overviewCandidates.length === 0) {
        const overviewRes = await supabaseAdmin
          .from('discord_knowledge_chunks')
          .select('id, source_id, channel_id, chunk_index, content, metadata')
          .eq('workspace_id', params.workspaceId)
          .eq('guild_id', params.guildId)
          .eq('chunk_index', 0)
          .limit(4);
        overviewCandidates = (overviewRes.data || []).filter((c: any) => {
          const meta = (c.metadata || {}) as Record<string, any>;
          return meta.source_type !== 'pinned_messages';
        });
      }

      let addedOverview = 0;
      for (const chunk of overviewCandidates) {
        if (addedOverview >= 2) break;
        const idStr = String(chunk.id);
        if (matchedKnowledgeIds.has(idStr)) continue;
        if (
          chunk.channel_id &&
          params.authorizedChannelIds &&
          !params.authorizedChannelIds.has(String(chunk.channel_id))
        ) {
          continue;
        }
        const meta = (chunk.metadata || {}) as Record<string, any>;
        matchedKnowledgeIds.add(idStr);
        addedOverview += 1;
        topKnowledgeScore = Math.max(topKnowledgeScore, 0.45);
        citations.push({
          sourceType: 'knowledge',
          id: idStr,
          title: String(meta.title || 'Knowledge Base'),
          snippet: sanitizeUntrustedText(String(chunk.content || ''), 500),
          url: typeof meta.source_url === 'string' ? meta.source_url : null,
          score: 0.45,
        });
      }
    }
  }

  // 3. Recent conversation window (only if authorized)
  const windowSize = Math.max(3, Math.min(40, params.serverConfig.context_window_messages || 12));
  const recentConversation =
    sourcesAllowed.has('messages') && params.recentMessages
      ? params.recentMessages.slice(-windowSize).map((m) => ({
          id: m.id,
          authorId: m.author.id,
          authorName: m.author.displayName,
          isBot: m.author.isBot,
          content: sanitizeUntrustedText(m.content, 500),
          timestamp: m.timestamp,
          jumpUrl: m.jumpUrl,
        }))
      : [];

  // Rank citations and cap to keep prompt lean & cost-efficient
  citations.sort((a, b) => b.score - a.score);
  const topCitations = citations.slice(0, 6);
  const maxRetrievalScore = Math.max(
    topFaqScore,
    topKnowledgeScore,
    topCitations[0]?.score || 0
  );

  const citationLines = topCitations.map(
    (c, i) =>
      `[${i + 1}] (${c.sourceType.toUpperCase()} | score=${c.score.toFixed(2)} | id=${c.id}) ${c.title}: ${c.snippet}${
        c.url ? ` (Source: ${c.url})` : ''
      }`
  );
  const convLines = recentConversation.map(
    (m) => `[${m.isBot ? 'BOT' : 'MEMBER'}:${m.authorName}] ${m.content}`
  );

  const formattedContext = [
    citationLines.length > 0 ? `VERIFIED SOURCES:\n${citationLines.join('\n')}` : 'VERIFIED SOURCES: None matched.',
    convLines.length > 0 ? `RECENT CONVERSATION:\n${convLines.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    citations: topCitations,
    recentConversation,
    topFaqScore,
    topKnowledgeScore,
    maxRetrievalScore,
    formattedContext,
  };
}
