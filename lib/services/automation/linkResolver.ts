import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { getEdgeKv } from '@/lib/cloudflare/edgeBindings';

const RESERVED_UNOOL_SUBDOMAINS = new Set([
  'www',
  'app',
  'api',
  'cname',
  'mail',
  'cdn',
  'docs',
  'status',
]);

const UNOOL_SUBDOMAIN_IN_URL_REGEX = /\.unool\.co(?:$|[/?#])/i;
const UNOOL_SUBDOMAIN_URL_IN_TEXT_REGEX =
  /\b(https?:\/\/)([a-z0-9-]+)\.unool\.co(?=$|[/?#\s.,;!)\]"'])/gi;

export interface BrandMaterialsFunnelConfig {
  capture_email?: boolean;
  capture_phone?: boolean;
  capture_prompt?: string | null;
  send_email_delivery?: boolean;
  email_subject?: string | null;
  email_body?: string | null;
  require_follow?: boolean;
  nudge_enabled?: boolean;
  nudge_delay_minutes?: number;
  nudge_text?: string | null;
}

export interface ResolvedPostAttachedResource {
  url: string;
  slug?: string;
  title?: string;
  funnel?: BrandMaterialsFunnelConfig | null;
}

export interface ResolveCreatorLinkOptions {
  configuredLinkUrl?: string | null;
  brandUsername?: string | null;
  mediaId?: string | null;
  userId?: string | null;
  /**
   * When true (comment auto-DM flows), ONLY returns a resource explicitly attached
   * to `mediaId` (`brand_materials_pages.theme.linked_posts`). Never falls back to
   * a global `link_url`, latest unrelated page, or root subdomain.
   */
  strictPostAttached?: boolean;
}

/**
 * Builds a creator's canonical UNOOL subdomain/slug URL.
 * Mirrors the routing rules in `middleware.ts` and `app/api/brand-materials/route.ts`.
 */
export function buildSubdomainDeliveryUrl(subdomain: string, slug?: string | null): string {
  const cleanSub = subdomain.trim().toLowerCase().replace(/^@/, '');
  const cleanSlug = slug?.trim().replace(/^\/+/, '');
  if (cleanSlug && cleanSlug !== 'showcase') {
    return `https://${cleanSub}.unool.co/${cleanSlug}`;
  }
  return `https://${cleanSub}.unool.co/`;
}

/**
 * Builds a creator's canonical promotional UNOOL subdomain URL (`https://{subdomain}.unool.co`).
 * Rejects reserved, malformed, or empty subdomains and never returns `https://unool.co`.
 */
export function buildPromotionalSubdomainUrl(subdomain: string): string | undefined {
  const clean = isSafeDnsSubdomainLabel(subdomain);
  if (!clean || RESERVED_UNOOL_SUBDOMAINS.has(clean)) {
    return undefined;
  }
  return `https://${clean}.unool.co`;
}

/**
 * Validates that a URL is strictly a canonical `https://{subdomain}.unool.co` root URL
 * with a single safe, non-reserved DNS label and no credentials, query, hash, or sub-path spoofing.
 */
export function isValidUnoolSubdomainUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port) return false;
    if (parsed.search || parsed.hash) return false;
    if (parsed.pathname !== '' && parsed.pathname !== '/') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.unool.co')) return false;
    const label = host.slice(0, -'.unool.co'.length);
    if (!label || label.includes('.')) return false;
    const safeLabel = isSafeDnsSubdomainLabel(label);
    if (!safeLabel || RESERVED_UNOOL_SUBDOMAINS.has(safeLabel)) return false;
    return true;
  } catch {
    return false;
  }
}

export interface ResolveWorkspaceSubdomainOptions {
  /**
   * Optional connected social account owner user_id (e.g. `connection.user_id`).
   * NEVER pass a logged-in admin session `user.id` here.
   */
  ownerUserId?: string | null;
}

/**
 * Dynamically resolves a workspace's personalized Unool subdomain URL (`https://{subdomain}.unool.co`).
 * Always queries `profiles` by `workspace_id` first, falling back to `options.ownerUserId`
 * only when the workspace lookup finds no active subdomain.
 * Returns `undefined` if no valid non-reserved subdomain exists — never falls back to `https://unool.co`.
 */
export async function resolveWorkspaceSubdomainUrl(
  workspaceId: string,
  options: ResolveWorkspaceSubdomainOptions = {}
): Promise<string | undefined> {
  if (!workspaceId || !workspaceId.trim()) return undefined;
  const subdomain = await fetchWorkspaceSubdomain(workspaceId.trim(), options.ownerUserId);
  if (!subdomain) return undefined;
  return buildPromotionalSubdomainUrl(subdomain);
}

async function fetchWorkspaceSubdomain(
  workspaceId: string,
  userId?: string | null
): Promise<string | null> {
  try {
    const { data: rows } = await supabaseAdmin
      .from('profiles')
      .select('subdomain, deleted_at')
      .eq('workspace_id', workspaceId)
      .limit(5);

    if (Array.isArray(rows)) {
      const active = rows.find(
        (r: any) => !r?.deleted_at && typeof r?.subdomain === 'string' && r.subdomain.trim().length > 0
      );
      if (active?.subdomain) {
        return String(active.subdomain).trim().toLowerCase();
      }
    }
  } catch (err) {
    logger.debug('profiles lookup by workspace_id failed during link resolution', { workspaceId, err });
  }

  if (userId) {
    try {
      const { data: userRows } = await supabaseAdmin
        .from('profiles')
        .select('subdomain, deleted_at')
        .eq('user_id', userId)
        .limit(5);

      if (Array.isArray(userRows)) {
        const active = userRows.find(
          (r: any) => !r?.deleted_at && typeof r?.subdomain === 'string' && r.subdomain.trim().length > 0
        );
        if (active?.subdomain) {
          return String(active.subdomain).trim().toLowerCase();
        }
      }
    } catch (err) {
      logger.debug('profiles lookup by user_id failed during link resolution', { userId, err });
    }
  }

  return null;
}

async function fetchPublishedBrandPages(workspaceId: string): Promise<Array<Record<string, any>>> {
  try {
    const { data: pages } = await supabaseAdmin
      .from('brand_materials_pages')
      .select('slug, title, primary_cta_url, theme, is_published, updated_at')
      .eq('workspace_id', workspaceId)
      .eq('is_published', true)
      .order('updated_at', { ascending: false })
      .limit(100);

    return Array.isArray(pages) ? pages : [];
  } catch (err) {
    logger.debug('brand_materials_pages lookup failed during link resolution', { workspaceId, err });
    return [];
  }
}

function isSafeDnsSubdomainLabel(candidate?: string | null): string | null {
  if (!candidate) return null;
  const normalized = candidate.trim().toLowerCase().replace(/^@/, '');
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(normalized) ? normalized : null;
}

/**
 * Rewrites a URL whose hostname is a creator's stale `*.unool.co` subdomain
 * to the workspace's active subdomain. Reserved hostnames (`www`, `app`, `api`,
 * etc.) and external URLs are left untouched.
 */
export function rewriteStaleUnoolSubdomainUrl(
  rawUrl: string,
  activeSubdomain?: string | null
): string {
  const cleanActive = isSafeDnsSubdomainLabel(activeSubdomain);
  if (!cleanActive || !rawUrl) return rawUrl;

  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.unool.co')) return rawUrl;
    const currentLabel = host.slice(0, -'.unool.co'.length);
    if (
      !currentLabel ||
      currentLabel.includes('.') ||
      RESERVED_UNOOL_SUBDOMAINS.has(currentLabel) ||
      currentLabel === cleanActive
    ) {
      return rawUrl;
    }
    parsed.hostname = `${cleanActive}.unool.co`;
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Rewrites any embedded stale `https://<old>.unool.co` links in a message/template
 * string to the workspace's active subdomain. Reserved and external URLs are untouched.
 */
export function rewriteStaleUnoolSubdomainsInText(
  text: string,
  activeSubdomain?: string | null
): string {
  const cleanActive = isSafeDnsSubdomainLabel(activeSubdomain);
  if (!cleanActive || !text || !/\.unool\.co/i.test(text)) return text;

  return text.replace(
    UNOOL_SUBDOMAIN_URL_IN_TEXT_REGEX,
    (fullMatch, protocol: string, label: string) => {
      const lowerLabel = label.toLowerCase();
      if (RESERVED_UNOOL_SUBDOMAINS.has(lowerLabel) || lowerLabel === cleanActive) {
        return fullMatch;
      }
      return `${protocol}${cleanActive}.unool.co`;
    }
  );
}

/**
 * Fetches the workspace's active subdomain (only when `rawUrl` targets `*.unool.co`)
 * and rewrites any stale creator subdomain to the active one.
 */
export async function rewriteWorkspaceUnoolSubdomainUrl(
  workspaceId: string,
  rawUrl: string,
  userId?: string | null
): Promise<string> {
  if (!rawUrl || !UNOOL_SUBDOMAIN_IN_URL_REGEX.test(rawUrl)) return rawUrl;
  const activeSub = await fetchWorkspaceSubdomain(workspaceId, userId);
  return rewriteStaleUnoolSubdomainUrl(rawUrl, activeSub);
}

/**
 * Fetches the workspace's active subdomain (only when `text` contains `.unool.co`)
 * and rewrites any stale creator subdomain URLs embedded in the text.
 */
export async function rewriteWorkspaceUnoolSubdomainsInText(
  workspaceId: string,
  text: string,
  userId?: string | null
): Promise<string> {
  if (!text || !/\.unool\.co/i.test(text)) return text;
  const activeSub = await fetchWorkspaceSubdomain(workspaceId, userId);
  return rewriteStaleUnoolSubdomainsInText(text, activeSub);
}

/**
 * Best-effort proactive sync that updates stored `https://<previous>.unool.co` URLs
 * across automation configs, campaigns, and tracked links when a creator changes
 * their subdomain.
 */
export async function syncWorkspaceSubdomainUrls(
  workspaceId: string,
  previousSubdomain?: string | null,
  nextSubdomain?: string | null
): Promise<void> {
  const prev = isSafeDnsSubdomainLabel(previousSubdomain);
  const next = isSafeDnsSubdomainLabel(nextSubdomain);
  if (!workspaceId || !prev || !next || prev === next || RESERVED_UNOOL_SUBDOMAINS.has(prev)) {
    return;
  }

  const hostPattern = new RegExp(
    `(https?://)${prev}\\.unool\\.co(?=$|[/?#\\s.,;!)\\]"'])`,
    'gi'
  );
  const replacePrev = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    hostPattern.lastIndex = 0;
    if (!hostPattern.test(value)) return null;
    hostPattern.lastIndex = 0;
    return value.replace(hostPattern, `https://${next}.unool.co`);
  };

  // 1. instagram_automation_config
  try {
    const { data: rows } = await supabaseAdmin
      .from('instagram_automation_config')
      .select('id, link_url, dm_template, dm_welcome_message, dm_knowledge_base, follow_verified_message')
      .eq('workspace_id', workspaceId)
      .limit(10);

    if (Array.isArray(rows)) {
      for (const row of rows as Array<Record<string, any>>) {
        const patch: Record<string, string> = {};
        for (const col of [
          'link_url',
          'dm_template',
          'dm_welcome_message',
          'dm_knowledge_base',
          'follow_verified_message',
        ]) {
          const updated = replacePrev(row[col]);
          if (updated !== null) patch[col] = updated;
        }
        if (Object.keys(patch).length > 0 && row.id) {
          await supabaseAdmin.from('instagram_automation_config').update(patch).eq('id', row.id);
        }
      }
    }
  } catch (err) {
    logger.debug('syncWorkspaceSubdomainUrls: instagram_automation_config skipped', { workspaceId, err });
  }

  // 2. instagram_campaigns
  try {
    const { data: rows } = await supabaseAdmin
      .from('instagram_campaigns')
      .select('id, dm_cta_url, ab_variant_b_cta_url, dm_message, follow_up_message')
      .eq('workspace_id', workspaceId)
      .limit(100);

    if (Array.isArray(rows)) {
      for (const row of rows as Array<Record<string, any>>) {
        const patch: Record<string, string> = {};
        for (const col of ['dm_cta_url', 'ab_variant_b_cta_url', 'dm_message', 'follow_up_message']) {
          const updated = replacePrev(row[col]);
          if (updated !== null) patch[col] = updated;
        }
        if (Object.keys(patch).length > 0 && row.id) {
          await supabaseAdmin.from('instagram_campaigns').update(patch).eq('id', row.id);
        }
      }
    }
  } catch (err) {
    logger.debug('syncWorkspaceSubdomainUrls: instagram_campaigns skipped', { workspaceId, err });
  }

  // 3. tracked_links (+ Edge KV invalidation)
  try {
    const { data: rows } = await supabaseAdmin
      .from('tracked_links')
      .select('id, code, destination_url')
      .eq('workspace_id', workspaceId)
      .limit(200);

    if (Array.isArray(rows)) {
      const kv = await getEdgeKv().catch(() => null);
      for (const row of rows as Array<Record<string, any>>) {
        const updatedDest = replacePrev(row.destination_url);
        if (updatedDest !== null && row.id) {
          await supabaseAdmin
            .from('tracked_links')
            .update({ destination_url: updatedDest })
            .eq('id', row.id);
          if (kv && typeof row.code === 'string' && row.code) {
            await kv.delete(`go:${row.code}`).catch(() => {});
          }
        }
      }
    }
  } catch (err) {
    logger.debug('syncWorkspaceSubdomainUrls: tracked_links skipped', { workspaceId, err });
  }

  // 4. facebook_automation_config & threads_automation_config
  for (const table of ['facebook_automation_config', 'threads_automation_config'] as const) {
    try {
      const { data: rows } = await supabaseAdmin
        .from(table)
        .select('id, link_url')
        .eq('workspace_id', workspaceId)
        .limit(10);

      if (Array.isArray(rows)) {
        for (const row of rows as Array<Record<string, any>>) {
          const updated = replacePrev(row.link_url);
          if (updated !== null && row.id) {
            await supabaseAdmin.from(table).update({ link_url: updated }).eq('id', row.id);
          }
        }
      }
    } catch (err) {
      logger.debug(`syncWorkspaceSubdomainUrls: ${table} skipped`, { workspaceId, err });
    }
  }
}

function normalizeBrandMaterialsFunnel(raw: unknown): BrandMaterialsFunnelConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, any>;
  const captureEmail = Boolean(f.capture_email);
  const capturePhone = Boolean(f.capture_phone);
  const sendEmailDelivery = Boolean(f.send_email_delivery);
  const requireFollow = Boolean(f.require_follow);
  const nudgeEnabled = Boolean(f.nudge_enabled);
  const capturePrompt = typeof f.capture_prompt === 'string' && f.capture_prompt.trim()
    ? f.capture_prompt.trim()
    : null;
  if (!captureEmail && !capturePhone && !sendEmailDelivery && !requireFollow && !nudgeEnabled && !capturePrompt) {
    return null;
  }
  return {
    capture_email: captureEmail,
    capture_phone: capturePhone,
    capture_prompt: capturePrompt,
    send_email_delivery: sendEmailDelivery,
    email_subject: typeof f.email_subject === 'string' && f.email_subject.trim() ? f.email_subject.trim() : null,
    email_body: typeof f.email_body === 'string' && f.email_body.trim() ? f.email_body.trim() : null,
    require_follow: requireFollow,
    nudge_enabled: nudgeEnabled,
    nudge_delay_minutes:
      typeof f.nudge_delay_minutes === 'number' && Number.isFinite(f.nudge_delay_minutes) && f.nudge_delay_minutes > 0
        ? Math.round(f.nudge_delay_minutes)
        : 180,
    nudge_text: typeof f.nudge_text === 'string' && f.nudge_text.trim() ? f.nudge_text.trim() : null,
  };
}

/**
 * Resolves the published Brand & Materials page explicitly attached to `mediaId`,
 * including its optional funnel/lead-capture configuration (`theme.funnel`).
 * Returns `null` when no published page is linked to this post.
 */
export async function resolvePostAttachedResource(
  workspaceId: string,
  options: ResolveCreatorLinkOptions = {}
): Promise<ResolvedPostAttachedResource | null> {
  const { brandUsername, mediaId, userId } = options;
  if (!workspaceId || !mediaId) return null;

  const pages = await fetchPublishedBrandPages(workspaceId);
  const countLinked = (p: any): number => {
    const l = p?.theme?.linked_posts || p?.linked_posts || [];
    return Array.isArray(l) ? l.length : 0;
  };
  const matches = pages.filter((p) => {
    const linked = p?.theme?.linked_posts || p?.linked_posts || [];
    if (!Array.isArray(linked)) return false;
    return linked.some((lp: any) => {
      if (typeof lp === 'string') {
        const trimmed = lp.trim();
        return trimmed.length > 0 && (trimmed === mediaId || mediaId.includes(trimmed));
      }
      return (
        lp?.id === mediaId ||
        (typeof lp?.permalink === 'string' && lp.permalink.trim().length > 0 && lp.permalink.includes(mediaId))
      );
    });
  });
  const matched =
    matches.length > 1
      ? [...matches].sort((a, b) => countLinked(a) - countLinked(b))[0]
      : matches[0];

  if (!matched) return null;

  const sub = (await fetchWorkspaceSubdomain(workspaceId, userId)) || isSafeDnsSubdomainLabel(brandUsername);
  const url = sub
    ? buildSubdomainDeliveryUrl(sub, matched.slug)
    : typeof matched.primary_cta_url === 'string' && matched.primary_cta_url.trim()
      ? matched.primary_cta_url.trim()
      : '';

  if (!url) return null;

  return {
    url,
    slug: typeof matched.slug === 'string' ? matched.slug : undefined,
    title: typeof matched.title === 'string' ? matched.title : undefined,
    funnel: normalizeBrandMaterialsFunnel(matched.theme?.funnel),
  };
}

/**
 * Resolves the creator's delivery link for comments and DMs (including Follow-to-Unlock).
 *
 * Precedence:
 * 1. Published `brand_materials_pages` explicitly linked to `mediaId` (post-specific resource)
 * 2. Creator's configured `link_url` in `instagram_automation_config`
 * 3. Creator's UNOOL `profiles.subdomain` + latest published `brand_materials_pages.slug`
 * 4. Creator's UNOOL `profiles.subdomain` root (`https://{subdomain}.unool.co/`)
 *
 * Never falls back to the bare `https://unool.co` platform root.
 */
export async function resolveCreatorDeliveryLink(
  workspaceId: string,
  options: ResolveCreatorLinkOptions = {}
): Promise<string | undefined> {
  const { configuredLinkUrl, brandUsername, mediaId, userId, strictPostAttached } = options;

  if (strictPostAttached && !mediaId) {
    return undefined;
  }

  let cachedSubdomain: string | null | undefined;
  const getSubdomain = async () => {
    if (cachedSubdomain === undefined) {
      cachedSubdomain = await fetchWorkspaceSubdomain(workspaceId, userId);
    }
    return cachedSubdomain;
  };

  let cachedPages: Array<Record<string, any>> | undefined;
  const getPages = async () => {
    if (cachedPages === undefined) {
      cachedPages = await fetchPublishedBrandPages(workspaceId);
    }
    return cachedPages;
  };

  // 1. Post-linked brand materials page takes priority when mediaId matches
  if (mediaId) {
    const pages = await getPages();
    const countLinked = (p: any): number => {
      const l = p?.theme?.linked_posts || p?.linked_posts || [];
      return Array.isArray(l) ? l.length : 0;
    };
    const matches = pages.filter((p) => {
      const linked = p?.theme?.linked_posts || p?.linked_posts || [];
      if (!Array.isArray(linked)) return false;
      return linked.some((lp: any) => {
        if (typeof lp === 'string') {
          const trimmed = lp.trim();
          return trimmed.length > 0 && (trimmed === mediaId || mediaId.includes(trimmed));
        }
        return (
          lp?.id === mediaId ||
          (typeof lp?.permalink === 'string' && lp.permalink.trim().length > 0 && lp.permalink.includes(mediaId))
        );
      });
    });
    // When several pages link the same post (e.g. "Link all posts"), prefer the page dedicated to
    // the fewest posts (most specific to THIS post); ties keep newest-first order.
    const matched = matches.length > 1
      ? [...matches].sort((a, b) => countLinked(a) - countLinked(b))[0]
      : matches[0];

    if (matched) {
      const sub = (await getSubdomain()) || isSafeDnsSubdomainLabel(brandUsername);
      if (sub) {
        return buildSubdomainDeliveryUrl(sub, matched.slug);
      }
      if (typeof matched.primary_cta_url === 'string' && matched.primary_cta_url.trim()) {
        return matched.primary_cta_url.trim();
      }
    }
  }

  // Strict post-attached mode: NEVER fall back to global link_url, latest page, or root subdomain
  if (strictPostAttached) {
    return undefined;
  }

  // 2. Explicit configured link_url in automation settings (canonicalize stale *.unool.co subdomains)
  if (typeof configuredLinkUrl === 'string' && configuredLinkUrl.trim().length > 0) {
    const trimmed = configuredLinkUrl.trim();
    if (UNOOL_SUBDOMAIN_IN_URL_REGEX.test(trimmed)) {
      const activeSub = await getSubdomain();
      return rewriteStaleUnoolSubdomainUrl(trimmed, activeSub);
    }
    return trimmed;
  }

  // 3 & 4. Automatic fallback to creator's claimed UNOOL subdomain + latest published page slug
  const [subdomain, pages] = await Promise.all([getSubdomain(), getPages()]);
  if (subdomain) {
    const latestPage = pages[0];
    if (latestPage?.slug) {
      return buildSubdomainDeliveryUrl(subdomain, latestPage.slug);
    }
    return buildSubdomainDeliveryUrl(subdomain);
  }

  // Last resort: published page's external CTA URL if no UNOOL subdomain exists yet
  const latestWithCta = pages.find((p) => typeof p?.primary_cta_url === 'string' && p.primary_cta_url.trim());
  if (latestWithCta?.primary_cta_url) {
    return String(latestWithCta.primary_cta_url).trim();
  }

  return undefined;
}

export const BRAND_MATERIALS_AUTO_LINK_PLATFORMS = new Set([
  'instagram',
  'facebook',
  'threads',
] as const);

/**
 * Returns true when a platform supports post-publish Brand & Materials auto-linking
 * into `brand_materials_pages.theme.linked_posts`.
 */
export function supportsBrandMaterialsAutoLink(platform?: string | null): boolean {
  return platform === 'instagram' || platform === 'facebook' || platform === 'threads';
}

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === '42883' || err.code === 'PGRST202') return true;
  const msg = (err.message || '').toLowerCase();
  return msg.includes('does not exist') || msg.includes('could not find the function');
}

/**
 * Links a newly published Instagram/Facebook/Threads mediaId to a specific `brand_materials_pages`
 * row (deduplicated inside `theme.linked_posts`) so future comment/DM link lookups on that
 * post deterministically return that post's own Brand Materials page instead of a global fallback.
 *
 * Uses the row-locking `append_brand_materials_linked_post` RPC when available to eliminate
 * parallel publish race conditions, falling back to an optimistic-concurrency (`updated_at`)
 * retry loop in unmigrated environments.
 */
export async function linkPublishedMediaToBrandMaterialsPage(params: {
  workspaceId: string;
  slug: string;
  mediaId: string;
}): Promise<boolean> {
  const cleanSlug = (params.slug || '')
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9-_]/g, '');
  const cleanMediaId = (params.mediaId || '').trim();
  if (!params.workspaceId || !cleanSlug || !cleanMediaId) {
    return false;
  }

  try {
    if (typeof (supabaseAdmin as any).rpc === 'function') {
      const { data: rpcData, error: rpcErr } = await (supabaseAdmin as any).rpc(
        'append_brand_materials_linked_post',
        {
          p_workspace_id: params.workspaceId,
          p_slug: cleanSlug,
          p_media_id: cleanMediaId,
        }
      );

      if (!rpcErr) {
        return Boolean(rpcData);
      }

      if (isMissingRpcError(rpcErr)) {
        logger.debug('append_brand_materials_linked_post RPC unavailable; using CAS fallback', {
          workspaceId: params.workspaceId,
          slug: cleanSlug,
          mediaId: cleanMediaId,
          code: rpcErr.code,
        });
      } else {
        logger.warn('append_brand_materials_linked_post RPC failed; using CAS fallback', {
          workspaceId: params.workspaceId,
          slug: cleanSlug,
          mediaId: cleanMediaId,
          code: rpcErr.code,
          error: rpcErr.message,
        });
      }
    }

    const MAX_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const { data: page, error: fetchErr } = await supabaseAdmin
        .from('brand_materials_pages')
        .select('id, theme, updated_at')
        .eq('workspace_id', params.workspaceId)
        .eq('slug', cleanSlug)
        .maybeSingle();

      if (fetchErr || !page?.id) {
        return false;
      }

      const theme = (page.theme && typeof page.theme === 'object' ? page.theme : {}) as Record<
        string,
        any
      >;
      const existingLinked = Array.isArray(theme.linked_posts) ? theme.linked_posts : [];
      const alreadyLinked = existingLinked.some((lp: any) =>
        typeof lp === 'string' ? lp.trim() === cleanMediaId : lp?.id === cleanMediaId
      );
      if (alreadyLinked) {
        return true;
      }

      const nextUpdatedAt = new Date().toISOString();
      const hasUpdatedAtCas = typeof page.updated_at === 'string' && page.updated_at.length > 0;

      let updateQuery: any = supabaseAdmin
        .from('brand_materials_pages')
        .update({
          theme: { ...theme, linked_posts: [cleanMediaId, ...existingLinked] },
          updated_at: nextUpdatedAt,
        })
        .eq('id', page.id)
        .eq('workspace_id', params.workspaceId);

      if (hasUpdatedAtCas) {
        updateQuery = updateQuery.eq('updated_at', page.updated_at);
      }

      const updateResult =
        hasUpdatedAtCas && typeof updateQuery.select === 'function'
          ? await updateQuery.select('id')
          : await updateQuery;

      const updateErr = updateResult?.error;
      if (updateErr) {
        logger.warn('Failed to link published mediaId to brand materials page', {
          workspaceId: params.workspaceId,
          slug: cleanSlug,
          mediaId: cleanMediaId,
          error: updateErr.message,
        });
        return false;
      }

      if (hasUpdatedAtCas && Array.isArray(updateResult?.data) && updateResult.data.length === 0) {
        if (attempt < MAX_ATTEMPTS) {
          logger.debug('Brand materials CAS conflict detected; retrying', {
            workspaceId: params.workspaceId,
            slug: cleanSlug,
            mediaId: cleanMediaId,
            attempt,
          });
          continue;
        }
        logger.warn('Brand materials CAS retry budget exhausted', {
          workspaceId: params.workspaceId,
          slug: cleanSlug,
          mediaId: cleanMediaId,
        });
        return false;
      }

      return true;
    }

    return false;
  } catch (err) {
    logger.warn('linkPublishedMediaToBrandMaterialsPage threw', {
      workspaceId: params.workspaceId,
      slug: cleanSlug,
      mediaId: cleanMediaId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Checks whether a commenter has already been auto-DM'd a post-attached resource
 * on the same post (`mediaId` / `post_id`) so thread-continuity follow-up replies
 * never spam the same resource link twice.
 */
export async function hasCommenterReceivedPostResourceDm(params: {
  workspaceId: string;
  platform: 'instagram' | 'facebook';
  mediaId?: string | null;
  commenterId?: string | null;
  commenterUsername?: string | null;
}): Promise<boolean> {
  const workspaceId = (params.workspaceId || '').trim();
  const mediaId = (params.mediaId || '').trim();
  const commenterId = (params.commenterId || '').trim();
  const commenterUsername = (params.commenterUsername || '').trim();

  if (!workspaceId || !mediaId) return false;

  try {
    if (params.platform === 'instagram') {
      if (!commenterUsername) return false;
      const { data } = await supabaseAdmin
        .from('instagram_comment_logs')
        .select('dm_sent')
        .eq('workspace_id', workspaceId)
        .eq('media_id', mediaId)
        .eq('commenter_username', commenterUsername)
        .eq('dm_sent', true)
        .limit(5);
      return Array.isArray(data) && data.some((r: any) => r?.dm_sent === true);
    }

    if (!commenterId && !commenterUsername) return false;
    let query = supabaseAdmin
      .from('facebook_comment_logs')
      .select('dm_sent')
      .eq('workspace_id', workspaceId)
      .eq('post_id', mediaId)
      .eq('dm_sent', true);
    if (commenterId) {
      query = query.eq('commenter_id', commenterId);
    } else {
      query = query.eq('commenter_name', commenterUsername);
    }
    const { data } = await query.limit(5);
    return Array.isArray(data) && data.some((r: any) => r?.dm_sent === true);
  } catch (err) {
    logger.debug('hasCommenterReceivedPostResourceDm lookup failed (non-fatal)', {
      platform: params.platform,
      workspaceId,
      mediaId,
      err,
    });
    return false;
  }
}

const POST_RESOURCE_DM_TEMPLATES = [
  (who: string, url: string) => `Hey ${who}! Dropped the resource from this post right here for you: ${url}`,
  (who: string, url: string) => `Sending over the link from that post so you have it handy, ${who}: ${url}`,
  (who: string, url: string) => `Here's the resource attached to this post — hope it helps! ${url}`,
  (who: string, url: string) => `Got you, ${who}! Here's everything from the post: ${url}`,
];

/**
 * Formats a warm, varied DM message delivering a post-attached resource URL.
 */
export function buildPostResourceDmMessage(params: {
  url: string;
  commenterUsername?: string | null;
  suggestedDM?: string | null;
  seed?: string;
}): string {
  const url = (params.url || '').trim();
  const suggested = (params.suggestedDM || '').trim();
  if (suggested && suggested !== 'SKIP') {
    if (url && suggested.toLowerCase().includes(url.toLowerCase())) {
      return suggested;
    }
    return url ? `${suggested} ${url}` : suggested;
  }

  const rawName = (params.commenterUsername || '').trim().replace(/^@/, '');
  const who = rawName ? `@${rawName}` : 'there';
  const seed = params.seed || url || who;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return POST_RESOURCE_DM_TEMPLATES[hash % POST_RESOURCE_DM_TEMPLATES.length](who, url);
}
