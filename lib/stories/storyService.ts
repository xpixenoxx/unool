import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { logger } from '@/lib/logger';
import { queueService } from '@/lib/services/QueueService';
import { deleteFromR2 } from '@/lib/storage/r2';
import { refreshPlatformConnectionToken } from '@/lib/services/automation/tokenRefresh';
import {
  STORY_LAYER_SCHEMA_VERSION,
  StoryEngagementConfigSchema,
  createDefaultStoryEngagementConfig,
  createEmptyStorySlide,
  validateLayerDocument,
  type SelectedDestination,
  type StoryDestination,
  type StoryDraftStatus,
  type StoryEngagementConfig,
  type StoryJobStatus,
  type StorySlide,
} from './schemas';
import {
  validateFacebookStoryDestination,
  validateInstagramStoryDestination,
  type ConnectionCapabilityInput,
  type DestinationValidationResult,
} from './capabilities';
import { instagramStoryAdapter, StoryAdapterError } from './adapters/instagramStoryAdapter';
import { facebookStoryAdapter } from './adapters/facebookStoryAdapter';
import { sanitizeMetaError } from './metaErrors';

export interface StoryDraftRecord {
  id: string;
  workspaceId: string;
  profileId: string | null;
  createdBy: string | null;
  title: string;
  status: StoryDraftStatus;
  selectedDestinations: SelectedDestination[];
  brandStyle: Record<string, unknown>;
  engagementConfig: StoryEngagementConfig;
  sourcePostId: string | null;
  scheduledAt: string | null;
  qstashMessageId: string | null;
  isTemplate: boolean;
  templateName: string | null;
  createdAt: string;
  updatedAt: string;
  slides: StorySlide[];
  publishJobs: StoryPublishJobRecord[];
}

export interface StoryPublishJobRecord {
  id: string;
  workspaceId: string;
  storyDraftId: string;
  storySlideId: string;
  destination: StoryDestination;
  platformConnectionId: string | null;
  status: StoryJobStatus;
  idempotencyKey: string;
  scheduledAt: string | null;
  attemptCount: number;
  platformMediaId: string | null;
  platformPermalink: string | null;
  responseMetadata: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapSlideRow(row: Record<string, any>): StorySlide {
  return {
    id: String(row.id),
    storyDraftId: row.story_draft_id ? String(row.story_draft_id) : undefined,
    orderIndex: Number(row.order_index ?? 0),
    sourceMediaAssetId: row.source_media_asset_id ?? null,
    sourceMediaUrl: row.source_media_url ?? null,
    sourceMediaType: (row.source_media_type as 'image' | 'video' | 'none') || 'none',
    sourceMediaMimeType: null,
    sourceMediaSizeBytes: null,
    canvasWidth: Number(row.canvas_width ?? 1080),
    canvasHeight: Number(row.canvas_height ?? 1920),
    aspectRatio: String(row.aspect_ratio || '9:16'),
    backgroundColor: String(row.background_color || '#14110F'),
    backgroundTreatment: (row.background_treatment as StorySlide['backgroundTreatment']) || { mode: 'solid' },
    mediaTransform: (row.media_transform as StorySlide['mediaTransform']) || {
      fit: 'cover',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      trimStartSec: 0,
      originalVideoVolume: 1,
    },
    durationSeconds: Number(row.duration_seconds ?? 5),
    transition: (row.transition as StorySlide['transition']) || { type: 'none', durationMs: 300 },
    schemaVersion: STORY_LAYER_SCHEMA_VERSION,
    layers: Array.isArray(row.layers) ? (row.layers as StorySlide['layers']) : [],
    audioConfig: (row.audio_config as StorySlide['audioConfig']) ?? null,
    renderedAssetId: row.rendered_asset_id ?? null,
    renderedUrl: row.rendered_url ?? null,
    renderedMimeType: row.rendered_mime_type ?? null,
    renderStatus: (row.render_status as StorySlide['renderStatus']) || 'idle',
    renderError: row.render_error ?? null,
  };
}

function mapJobRow(row: Record<string, any>): StoryPublishJobRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    storyDraftId: String(row.story_draft_id),
    storySlideId: String(row.story_slide_id),
    destination: row.destination as StoryDestination,
    platformConnectionId: row.platform_connection_id ?? null,
    status: row.status as StoryJobStatus,
    idempotencyKey: String(row.idempotency_key),
    scheduledAt: row.scheduled_at ?? null,
    attemptCount: Number(row.attempt_count ?? 0),
    platformMediaId: row.platform_media_id ?? null,
    platformPermalink: row.platform_permalink ?? null,
    responseMetadata:
      row.response_metadata && typeof row.response_metadata === 'object'
        ? (row.response_metadata as Record<string, unknown>)
        : {},
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
    publishedAt: row.published_at ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function parseEngagementConfig(raw: unknown): StoryEngagementConfig {
  const parsed = StoryEngagementConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : createDefaultStoryEngagementConfig();
}

function isMissingEngagementConfigColumnError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42703') return true;
  const msg = String(error.message || '').toLowerCase();
  return msg.includes('engagement_config') && (msg.includes('does not exist') || msg.includes('schema cache'));
}

function mapDraftRow(
  row: Record<string, any>,
  slides: StorySlide[] = [],
  publishJobs: StoryPublishJobRecord[] = []
): StoryDraftRecord {
  const brandStyle = (row.brand_style as Record<string, unknown>) || {};
  const rawEngagement =
    row.engagement_config && typeof row.engagement_config === 'object' && Object.keys(row.engagement_config).length > 0
      ? row.engagement_config
      : brandStyle.engagementConfig;

  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    profileId: row.profile_id ?? null,
    createdBy: row.created_by ?? null,
    title: String(row.title || 'Untitled Story'),
    status: (row.status as StoryDraftStatus) || 'draft',
    selectedDestinations: Array.isArray(row.selected_destinations)
      ? (row.selected_destinations as SelectedDestination[])
      : [],
    brandStyle,
    engagementConfig: parseEngagementConfig(rawEngagement),
    sourcePostId: row.source_post_id ?? null,
    scheduledAt: row.scheduled_at ?? null,
    qstashMessageId: row.qstash_message_id ?? null,
    isTemplate: Boolean(row.is_template),
    templateName: row.template_name ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    slides,
    publishJobs,
  };
}

/**
 * Pure helper computing aggregate draft status from per-destination/per-slide job outcomes.
 */
export function computeAggregateStoryStatus(
  jobs: Array<{
    status: StoryJobStatus;
    destination: StoryDestination;
    storySlideId?: string;
    updatedAt?: string;
    createdAt?: string;
  }>
): StoryDraftStatus {
  if (jobs.length === 0) return 'draft';

  // Use the latest job per (storySlideId, destination) so historical attempts
  // from edited slides or expired stories don't corrupt current status.
  const latestMap = new Map<string, (typeof jobs)[number]>();
  for (const job of jobs) {
    const key = `${job.storySlideId || 'slide'}:${job.destination}`;
    const prev = latestMap.get(key);
    if (!prev) {
      latestMap.set(key, job);
      continue;
    }
    const prevTs = Date.parse(prev.updatedAt || prev.createdAt || '') || 0;
    const curTs = Date.parse(job.updatedAt || job.createdAt || '') || 0;
    if (curTs >= prevTs) {
      latestMap.set(key, job);
    }
  }

  const activeJobs = [...latestMap.values()].filter((j) => j.status !== 'cancelled');
  if (activeJobs.length === 0) return 'draft';

  const publishedCount = activeJobs.filter((j) => j.status === 'published').length;
  const failedCount = activeJobs.filter((j) => j.status === 'failed').length;
  const manualCount = activeJobs.filter((j) => j.status === 'manual_required').length;
  const pendingCount = activeJobs.filter(
    (j) => j.status === 'pending' || j.status === 'queued' || j.status === 'publishing'
  ).length;

  if (pendingCount > 0) return 'publishing';
  if (publishedCount === activeJobs.length) return 'published';
  if (publishedCount > 0 && (failedCount > 0 || manualCount > 0)) return 'partially_published';
  if (manualCount === activeJobs.length) return 'manual_required';
  return 'failed';
}

const STORY_DUPLICATE_GUARD_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function shortMediaFingerprint(url: string): string {
  let hash = 2166136261;
  for (let i = 0; i < url.length; i++) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function buildStoryJobIdempotencyKey(params: {
  draftId: string;
  slideId: string;
  destination: StoryDestination;
  connectionId: string | null;
  mediaFingerprint?: string;
}): string {
  const base = `story:${params.draftId}:slide:${params.slideId}:dest:${params.destination}:${params.connectionId || 'default'}`;
  return params.mediaFingerprint ? `${base}:m:${params.mediaFingerprint}` : base;
}

export async function listStoryDrafts(
  workspaceId: string,
  options?: { templatesOnly?: boolean }
): Promise<StoryDraftRecord[]> {
  let query = supabaseAdmin
    .from('story_drafts')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('updated_at', { ascending: false });

  if (options?.templatesOnly) {
    query = query.eq('is_template', true);
  }

  const { data: drafts, error } = await query;
  if (error) throw new Error(`Failed to list story drafts: ${error.message}`);
  if (!drafts || drafts.length === 0) return [];

  const draftIds = drafts.map((d: Record<string, any>) => String(d.id));
  const [{ data: slides }, { data: jobs }] = await Promise.all([
    supabaseAdmin
      .from('story_slides')
      .select('*')
      .eq('workspace_id', workspaceId)
      .in('story_draft_id', draftIds)
      .order('order_index', { ascending: true }),
    supabaseAdmin
      .from('story_publish_jobs')
      .select('*')
      .eq('workspace_id', workspaceId)
      .in('story_draft_id', draftIds)
      .order('created_at', { ascending: false }),
  ]);

  const slidesByDraft = new Map<string, StorySlide[]>();
  for (const s of (slides || []) as Record<string, any>[]) {
    const key = String(s.story_draft_id);
    const list = slidesByDraft.get(key) || [];
    list.push(mapSlideRow(s));
    slidesByDraft.set(key, list);
  }

  const jobsByDraft = new Map<string, StoryPublishJobRecord[]>();
  for (const j of (jobs || []) as Record<string, any>[]) {
    const key = String(j.story_draft_id);
    const list = jobsByDraft.get(key) || [];
    list.push(mapJobRow(j));
    jobsByDraft.set(key, list);
  }

  return drafts.map((d: Record<string, any>) =>
    mapDraftRow(d, slidesByDraft.get(String(d.id)) || [], jobsByDraft.get(String(d.id)) || [])
  );
}

export async function getStoryDraftById(
  workspaceId: string,
  draftId: string
): Promise<StoryDraftRecord | null> {
  const { data: draft, error } = await supabaseAdmin
    .from('story_drafts')
    .select('*')
    .eq('id', draftId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error) throw new Error(`Failed to load story draft: ${error.message}`);
  if (!draft) return null;

  const [{ data: slides }, { data: jobs }] = await Promise.all([
    supabaseAdmin
      .from('story_slides')
      .select('*')
      .eq('story_draft_id', draftId)
      .eq('workspace_id', workspaceId)
      .order('order_index', { ascending: true }),
    supabaseAdmin
      .from('story_publish_jobs')
      .select('*')
      .eq('story_draft_id', draftId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: true }),
  ]);

  return mapDraftRow(
    draft,
    ((slides || []) as Record<string, any>[]).map(mapSlideRow),
    ((jobs || []) as Record<string, any>[]).map(mapJobRow)
  );
}

export async function createStoryDraft(params: {
  workspaceId: string;
  userId: string;
  title?: string;
  selectedDestinations?: SelectedDestination[];
  brandStyle?: Record<string, unknown>;
  engagementConfig?: StoryEngagementConfig;
  sourcePostId?: string | null;
  slides?: StorySlide[];
  isTemplate?: boolean;
  templateName?: string | null;
}): Promise<StoryDraftRecord> {
  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('workspace_id', params.workspaceId)
    .is('deleted_at', null)
    .limit(1)
    .maybeSingle();

  const normalizedEngagement = parseEngagementConfig(params.engagementConfig);
  const baseInsertPayload = {
    workspace_id: params.workspaceId,
    profile_id: profile?.id ?? null,
    created_by: params.userId,
    title: (params.title || 'Untitled Story').slice(0, 160),
    status: 'draft',
    selected_destinations: params.selectedDestinations || [],
    brand_style: params.brandStyle || {},
    source_post_id: params.sourcePostId || null,
    is_template: Boolean(params.isTemplate),
    template_name: params.templateName || null,
  };

  let { data: draft, error } = await supabaseAdmin
    .from('story_drafts')
    .insert({ ...baseInsertPayload, engagement_config: normalizedEngagement })
    .select('*')
    .single();

  if (error && isMissingEngagementConfigColumnError(error)) {
    const fallbackRes = await supabaseAdmin
      .from('story_drafts')
      .insert({
        ...baseInsertPayload,
        brand_style: {
          ...(params.brandStyle || {}),
          engagementConfig: normalizedEngagement,
        },
      })
      .select('*')
      .single();
    draft = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error || !draft) {
    throw new Error(`Failed to create story draft: ${error?.message || 'unknown'}`);
  }

  const initialSlides =
    params.slides && params.slides.length > 0 ? params.slides : [createEmptyStorySlide(0)];

  const slideRows = initialSlides.map((s, idx) => ({
    story_draft_id: draft.id,
    workspace_id: params.workspaceId,
    order_index: idx,
    source_media_asset_id: s.sourceMediaAssetId || null,
    source_media_url: s.sourceMediaUrl || null,
    source_media_type: s.sourceMediaType || 'none',
    canvas_width: s.canvasWidth || 1080,
    canvas_height: s.canvasHeight || 1920,
    aspect_ratio: s.aspectRatio || '9:16',
    background_color: s.backgroundColor || '#1E1814',
    background_treatment: s.backgroundTreatment || { mode: 'solid' },
    media_transform: s.mediaTransform || { fit: 'cover', scale: 1, offsetX: 0, offsetY: 0 },
    duration_seconds: Math.min(Math.max(s.durationSeconds || 5, 1), 60),
    transition: s.transition || { type: 'none', durationMs: 300 },
    schema_version: STORY_LAYER_SCHEMA_VERSION,
    layers: s.layers || [],
    audio_config: s.audioConfig || null,
    rendered_asset_id: s.renderedAssetId || null,
    rendered_url: s.renderedUrl || null,
    rendered_mime_type: s.renderedMimeType || null,
    render_status: s.renderStatus || 'idle',
    render_error: s.renderError || null,
  }));

  const { data: insertedSlides, error: slidesErr } = await supabaseAdmin
    .from('story_slides')
    .insert(slideRows)
    .select('*');

  if (slidesErr) {
    throw new Error(`Failed to create initial story slides: ${slidesErr.message}`);
  }

  return mapDraftRow(
    draft,
    ((insertedSlides || []) as Record<string, any>[]).map(mapSlideRow),
    []
  );
}

export async function updateStoryDraft(params: {
  workspaceId: string;
  draftId: string;
  title?: string;
  selectedDestinations?: SelectedDestination[];
  brandStyle?: Record<string, unknown>;
  engagementConfig?: StoryEngagementConfig;
  isTemplate?: boolean;
  templateName?: string | null;
  slides?: StorySlide[];
}): Promise<StoryDraftRecord> {
  const existing = await getStoryDraftById(params.workspaceId, params.draftId);
  if (!existing) throw new Error('Story draft not found');

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof params.title === 'string') updates.title = params.title.slice(0, 160);
  if (Array.isArray(params.selectedDestinations)) updates.selected_destinations = params.selectedDestinations;
  if (params.brandStyle && typeof params.brandStyle === 'object') updates.brand_style = params.brandStyle;
  if (params.engagementConfig) {
    updates.engagement_config = parseEngagementConfig(params.engagementConfig);
  }
  if (typeof params.isTemplate === 'boolean') updates.is_template = params.isTemplate;
  if (params.templateName !== undefined) updates.template_name = params.templateName;

  let { error: updErr } = await supabaseAdmin
    .from('story_drafts')
    .update(updates)
    .eq('id', params.draftId)
    .eq('workspace_id', params.workspaceId);

  if (updErr && params.engagementConfig && isMissingEngagementConfigColumnError(updErr)) {
    const fallbackUpdates: Record<string, unknown> = { ...updates };
    delete fallbackUpdates.engagement_config;
    fallbackUpdates.brand_style = {
      ...(existing.brandStyle || {}),
      ...(params.brandStyle && typeof params.brandStyle === 'object' ? params.brandStyle : {}),
      engagementConfig: parseEngagementConfig(params.engagementConfig),
    };
    const retryRes = await supabaseAdmin
      .from('story_drafts')
      .update(fallbackUpdates)
      .eq('id', params.draftId)
      .eq('workspace_id', params.workspaceId);
    updErr = retryRes.error;
  }

  if (updErr) throw new Error(`Failed to update story draft: ${updErr.message}`);

  if (Array.isArray(params.slides)) {
    // Validate each slide's layer document before persisting
    for (let i = 0; i < params.slides.length; i++) {
      const check = validateLayerDocument(params.slides[i].layers);
      if (!check.valid) {
        throw new Error(`Invalid layer data on slide ${i + 1}: ${check.errors[0]}`);
      }
    }

    const existingIds = new Set(existing.slides.map((s) => s.id));
    const incomingIds = new Set<string>();

    for (let idx = 0; idx < params.slides.length; idx++) {
      const s = params.slides[idx];
      const isExisting = existingIds.has(s.id);
      const slidePayload = {
        story_draft_id: params.draftId,
        workspace_id: params.workspaceId,
        order_index: idx,
        source_media_asset_id: s.sourceMediaAssetId || null,
        source_media_url: s.sourceMediaUrl || null,
        source_media_type: s.sourceMediaType || 'none',
        canvas_width: s.canvasWidth || 1080,
        canvas_height: s.canvasHeight || 1920,
        aspect_ratio: s.aspectRatio || '9:16',
        background_color: s.backgroundColor || '#1E1814',
        background_treatment: s.backgroundTreatment || { mode: 'solid' },
        media_transform: s.mediaTransform || { fit: 'cover', scale: 1, offsetX: 0, offsetY: 0 },
        duration_seconds: Math.min(Math.max(s.durationSeconds || 5, 1), 60),
        transition: s.transition || { type: 'none', durationMs: 300 },
        schema_version: STORY_LAYER_SCHEMA_VERSION,
        layers: s.layers || [],
        audio_config: s.audioConfig || null,
        rendered_asset_id: s.renderedAssetId || null,
        rendered_url: s.renderedUrl || null,
        rendered_mime_type: s.renderedMimeType || null,
        render_status: s.renderStatus || 'idle',
        render_error: s.renderError || null,
        updated_at: new Date().toISOString(),
      };

      if (isExisting) {
        incomingIds.add(s.id);
        await supabaseAdmin
          .from('story_slides')
          .update(slidePayload)
          .eq('id', s.id)
          .eq('story_draft_id', params.draftId)
          .eq('workspace_id', params.workspaceId);
      } else {
        const { data: inserted } = await supabaseAdmin
          .from('story_slides')
          .insert(slidePayload)
          .select('id')
          .single();
        if (inserted?.id) incomingIds.add(String(inserted.id));
      }
    }

    const removedIds = [...existingIds].filter((id) => !incomingIds.has(id));
    if (removedIds.length > 0) {
      await supabaseAdmin
        .from('story_slides')
        .delete()
        .eq('story_draft_id', params.draftId)
        .eq('workspace_id', params.workspaceId)
        .in('id', removedIds);
    }
  }

  return (await getStoryDraftById(params.workspaceId, params.draftId))!;
}

export async function createStoryDraftFromPost(
  workspaceId: string,
  userId: string,
  postId: string
): Promise<StoryDraftRecord> {
  const { data: post } = await supabaseAdmin
    .from('posts')
    .select('id, content, workspace_id, post_variants(media_urls, adapted_content)')
    .eq('id', postId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (!post) throw new Error('Post not found in this workspace');

  const variants = Array.isArray((post as Record<string, any>).post_variants)
    ? ((post as Record<string, any>).post_variants as Array<Record<string, any>>)
    : [];

  const firstMediaObj = variants
    .flatMap((v) => (Array.isArray(v.media_urls) ? v.media_urls : []))
    .find((m: any) => (typeof m === 'string' && m.length > 0) || (m && typeof m.url === 'string'));

  const mediaUrl =
    typeof firstMediaObj === 'string'
      ? firstMediaObj
      : firstMediaObj?.url
        ? String(firstMediaObj.url)
        : null;
  const mediaType: 'image' | 'video' | 'none' = !mediaUrl
    ? 'none'
    : firstMediaObj?.type === 'video' || /\.(mp4|mov|webm)(\?|$)/i.test(mediaUrl)
      ? 'video'
      : 'image';

  const rawText = String(post.content || variants[0]?.adapted_content || '').trim();
  const headline = rawText.split('\n')[0]?.slice(0, 90) || 'New update';
  const body = rawText.length > headline.length ? rawText.slice(headline.length).trim().slice(0, 180) : '';

  const slide = createEmptyStorySlide(0);
  slide.sourceMediaUrl = mediaUrl;
  slide.sourceMediaType = mediaType;
  slide.layers = [
    {
      id: `layer-post-h-${Date.now()}`,
      type: 'text',
      role: 'headline',
      text: headline,
      x: 90,
      y: mediaUrl ? 1160 : 680,
      width: 900,
      height: 220,
      rotation: 0,
      zIndex: 2,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: 'Playfair Display',
        fontSize: 64,
        fontWeight: 700,
        fontStyle: 'normal',
        color: '#FFFFFF',
        textAlign: 'center',
        lineHeight: 1.15,
        letterSpacing: 0,
        backgroundColor: mediaUrl ? '#14110FBB' : undefined,
        backgroundPadding: 24,
        borderRadius: 28,
      },
      animation: { type: 'fade_in', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
    },
    ...(body
      ? [
          {
            id: `layer-post-b-${Date.now()}`,
            type: 'text' as const,
            role: 'body' as const,
            text: body,
            x: 110,
            y: mediaUrl ? 1400 : 940,
            width: 860,
            height: 180,
            rotation: 0,
            zIndex: 3,
            opacity: 0.95,
            locked: false,
            visible: true,
            style: {
              fontFamily: 'Inter' as const,
              fontSize: 36,
              fontWeight: 500 as const,
              fontStyle: 'normal' as const,
              color: '#F5EFE2',
              textAlign: 'center' as const,
              lineHeight: 1.3,
              letterSpacing: 0,
              shadowColor: '#000000',
              shadowBlur: 12,
            },
            animation: {
              type: 'fade_in' as const,
              startTimeSec: 0,
              durationSec: 0.6,
              delaySec: 0.2,
              easing: 'ease_out' as const,
            },
          },
        ]
      : []),
  ];

  return createStoryDraft({
    workspaceId,
    userId,
    title: `Story from post: ${headline.slice(0, 48)}`,
    sourcePostId: postId,
    slides: [slide],
  });
}

async function loadWorkspaceMetaConnections(workspaceId: string): Promise<Map<string, Record<string, any>>> {
  const { data } = await supabaseAdmin
    .from('platform_connections')
    .select('*')
    .eq('workspace_id', workspaceId)
    .in('platform', ['instagram', 'facebook']);

  const map = new Map<string, Record<string, any>>();
  for (const row of (data || []) as Record<string, any>[]) {
    map.set(String(row.id), row);
  }
  return map;
}

function toCapabilityInput(row: Record<string, any>): ConnectionCapabilityInput {
  return {
    id: String(row.id),
    platform: String(row.platform),
    status: String(row.status),
    platformUserId: row.platform_user_id ?? null,
    username: row.username ?? null,
    displayName: row.display_name ?? null,
    expiresAt: row.expires_at ?? null,
    scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : [],
    metadata: (row.metadata as Record<string, unknown>) || {},
    hasRefreshToken: Boolean(row.refresh_token_encrypted),
  };
}

function resolveConnectionForDestination(
  connectionsMap: Map<string, Record<string, any>>,
  dest: SelectedDestination
): Record<string, any> | null {
  if (dest.platformConnectionId) {
    const exact = connectionsMap.get(dest.platformConnectionId);
    if (exact) return exact;
  }
  const targetPlatform = dest.destination === 'instagram_story' ? 'instagram' : 'facebook';
  for (const row of connectionsMap.values()) {
    if (row.platform === targetPlatform && row.status === 'connected') {
      return row;
    }
  }
  return null;
}

export async function validateStoryDraftDestinations(
  workspaceId: string,
  draftId: string
): Promise<DestinationValidationResult[]> {
  const draft = await getStoryDraftById(workspaceId, draftId);
  if (!draft) throw new Error('Story draft not found');
  if (draft.selectedDestinations.length === 0) return [];

  const connectionsMap = await loadWorkspaceMetaConnections(workspaceId);
  const results: DestinationValidationResult[] = [];

  for (const dest of draft.selectedDestinations) {
    const connRow = resolveConnectionForDestination(connectionsMap, dest);
    const cap = connRow ? toCapabilityInput(connRow) : null;
    if (dest.destination === 'instagram_story') {
      results.push(validateInstagramStoryDestination(cap, draft.slides));
    } else {
      results.push(validateFacebookStoryDestination(cap, draft.slides));
    }
  }

  return results;
}

export async function publishStoryDraft(params: {
  workspaceId: string;
  draftId: string;
  destinationFilter?: StoryDestination[];
}): Promise<{
  status: StoryDraftStatus;
  jobs: StoryPublishJobRecord[];
  hasTransientFailure: boolean;
}> {
  const draft = await getStoryDraftById(params.workspaceId, params.draftId);
  if (!draft) throw new Error('Story draft not found');

  const selected =
    params.destinationFilter && params.destinationFilter.length > 0
      ? draft.selectedDestinations.filter((d) => params.destinationFilter!.includes(d.destination))
      : draft.selectedDestinations;

  if (selected.length === 0) {
    throw new Error('Select at least one destination (Instagram Story or Facebook Story).');
  }

  await supabaseAdmin
    .from('story_drafts')
    .update({ status: 'publishing', updated_at: new Date().toISOString() })
    .eq('id', draft.id)
    .eq('workspace_id', params.workspaceId);

  const connectionsMap = await loadWorkspaceMetaConnections(params.workspaceId);
  let hasTransientFailure = false;

  for (const dest of selected) {
    const connRow = resolveConnectionForDestination(connectionsMap, dest);
    const cap = connRow ? toCapabilityInput(connRow) : null;
    const validation =
      dest.destination === 'instagram_story'
        ? validateInstagramStoryDestination(cap, draft.slides)
        : validateFacebookStoryDestination(cap, draft.slides);

    const connectionId = connRow ? String(connRow.id) : null;
    let accessToken: string | null = null;

    if (validation.eligible && connRow) {
      try {
        accessToken = await decryptToken(String(connRow.access_token_encrypted));
      } catch {
        validation.eligible = false;
        validation.issues.push({
          code: 'TOKEN_EXPIRED',
          message: 'Failed to decrypt access token. Please reconnect your Meta account in Channels.',
        });
      }
    }

    for (const slide of draft.slides) {
      const mediaUrl = slide.renderedUrl || slide.sourceMediaUrl || '';
      const mediaMime = slide.renderedMimeType || slide.sourceMediaMimeType || '';
      const mediaType: 'image' | 'video' =
        mediaMime.startsWith('video/') || /\.(mp4|mov|m4v|webm)(\?|$)/i.test(mediaUrl)
          ? 'video'
          : 'image';

      const baseIdempotencyKey = buildStoryJobIdempotencyKey({
        draftId: draft.id,
        slideId: slide.id,
        destination: dest.destination,
        connectionId,
      });

      // Check existing job to avoid accidental double-click/retry duplicates,
      // while allowing intentional re-publishes when media changed or >15m elapsed.
      const { data: existingJob } = await supabaseAdmin
        .from('story_publish_jobs')
        .select('*')
        .eq('idempotency_key', baseIdempotencyKey)
        .maybeSingle();

      const existingMeta =
        existingJob?.response_metadata && typeof existingJob.response_metadata === 'object'
          ? (existingJob.response_metadata as Record<string, unknown>)
          : {};
      const existingPublishedMs = existingJob?.published_at
        ? Date.parse(String(existingJob.published_at))
        : 0;
      const isRecentSameMediaPublish =
        existingJob?.status === 'published' &&
        existingMeta.mediaUrl === mediaUrl &&
        existingPublishedMs > 0 &&
        Date.now() - existingPublishedMs < STORY_DUPLICATE_GUARD_WINDOW_MS;

      if (isRecentSameMediaPublish) {
        logger.info('Skipping duplicate Story publish within 15m window (idempotent)', {
          draftId: draft.id,
          slideId: slide.id,
          destination: dest.destination,
        });
        continue;
      }

      const idempotencyKey =
        existingJob?.status === 'published'
          ? buildStoryJobIdempotencyKey({
              draftId: draft.id,
              slideId: slide.id,
              destination: dest.destination,
              connectionId,
              mediaFingerprint: `${shortMediaFingerprint(mediaUrl)}-${Date.now().toString(36)}`,
            })
          : baseIdempotencyKey;

      const baseJobRow = {
        workspace_id: params.workspaceId,
        story_draft_id: draft.id,
        story_slide_id: slide.id,
        destination: dest.destination,
        platform_connection_id: connectionId,
        idempotency_key: idempotencyKey,
        updated_at: new Date().toISOString(),
      };

      if (!validation.eligible || !accessToken || !connRow) {
        const firstIssue = validation.issues[0];
        const status: StoryJobStatus =
          firstIssue?.code === 'NATIVE_STICKER_UNSUPPORTED' ? 'manual_required' : 'failed';
        await supabaseAdmin.from('story_publish_jobs').upsert(
          {
            ...baseJobRow,
            status,
            attempt_count: Number(existingJob?.attempt_count ?? 0) + 1,
            error_code: firstIssue?.code || 'VALIDATION_FAILED',
            error_message: firstIssue?.message || 'Destination validation failed.',
          },
          { onConflict: 'idempotency_key' }
        );
        continue;
      }

      await supabaseAdmin.from('story_publish_jobs').upsert(
        {
          ...baseJobRow,
          status: 'publishing',
          attempt_count: Number(existingJob?.attempt_count ?? 0) + 1,
          error_code: null,
          error_message: null,
        },
        { onConflict: 'idempotency_key' }
      );

      const attemptOnce = async (token: string) => {
        if (dest.destination === 'instagram_story') {
          const authMethod =
            typeof connRow.metadata?.auth_method === 'string'
              ? connRow.metadata.auth_method
              : undefined;
          return instagramStoryAdapter.publishStory({
            accessToken: token,
            igUserId: connRow.platform_user_id ? String(connRow.platform_user_id) : undefined,
            authMethod,
            mediaUrl,
            mediaType,
          });
        }
        const pageId =
          dest.pageId ||
          (typeof connRow.metadata?.page_id === 'string' ? connRow.metadata.page_id : undefined);
        return facebookStoryAdapter.publishStory({
          accessToken: token,
          pageId,
          mediaUrl,
          mediaType,
        });
      };

      try {
        const res = await attemptOnce(accessToken);
        await supabaseAdmin
          .from('story_publish_jobs')
          .update({
            status: 'published',
            platform_media_id: res.platformMediaId,
            platform_permalink: 'permalink' in res ? res.permalink ?? null : null,
            response_metadata: res.responseMetadata,
            error_code: null,
            error_message: null,
            published_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('idempotency_key', idempotencyKey);
      } catch (pubErr) {
        let sanitized =
          pubErr instanceof StoryAdapterError
            ? pubErr.sanitized
            : sanitizeMetaError(pubErr, { destination: dest.destination });

        // One-shot token refresh retry when expired
        if (sanitized.code === 'TOKEN_EXPIRED' && connRow.refresh_token_encrypted) {
          const refreshOutcome = await refreshPlatformConnectionToken(connRow, {
            failureStatus: 'error',
            sendExpiryAlert: false,
          });
          if (refreshOutcome.ok && refreshOutcome.accessTokenEncrypted) {
            try {
              const refreshedToken = await decryptToken(refreshOutcome.accessTokenEncrypted);
              const retryRes = await attemptOnce(refreshedToken);
              await supabaseAdmin
                .from('story_publish_jobs')
                .update({
                  status: 'published',
                  platform_media_id: retryRes.platformMediaId,
                  platform_permalink: 'permalink' in retryRes ? retryRes.permalink ?? null : null,
                  response_metadata: retryRes.responseMetadata,
                  error_code: null,
                  error_message: null,
                  published_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                })
                .eq('idempotency_key', idempotencyKey);
              continue;
            } catch (retryErr) {
              sanitized =
                retryErr instanceof StoryAdapterError
                  ? retryErr.sanitized
                  : sanitizeMetaError(retryErr, { destination: dest.destination });
            }
          }
        }

        if (sanitized.retryable) hasTransientFailure = true;

        await supabaseAdmin
          .from('story_publish_jobs')
          .update({
            status: 'failed',
            error_code: sanitized.code,
            error_message: sanitized.message,
            updated_at: new Date().toISOString(),
          })
          .eq('idempotency_key', idempotencyKey);
      }
    }
  }

  // Recompute aggregate status across all jobs for this draft
  const { data: allJobs } = await supabaseAdmin
    .from('story_publish_jobs')
    .select('*')
    .eq('story_draft_id', draft.id)
    .eq('workspace_id', params.workspaceId);

  const mappedJobs = ((allJobs || []) as Record<string, any>[]).map(mapJobRow);
  const aggregateStatus = computeAggregateStoryStatus(mappedJobs);

  await supabaseAdmin
    .from('story_drafts')
    .update({ status: aggregateStatus, updated_at: new Date().toISOString() })
    .eq('id', draft.id)
    .eq('workspace_id', params.workspaceId);

  return {
    status: aggregateStatus,
    jobs: mappedJobs,
    hasTransientFailure,
  };
}

export async function scheduleStoryDraft(params: {
  workspaceId: string;
  draftId: string;
  scheduledAt: Date;
  destinationFilter?: StoryDestination[];
}): Promise<{ draft: StoryDraftRecord; qstashMessageId: string | null }> {
  if (params.scheduledAt.getTime() <= Date.now()) {
    throw new Error('Scheduled time must be in the future.');
  }

  const validations = await validateStoryDraftDestinations(params.workspaceId, params.draftId);
  const filteredValidations =
    params.destinationFilter && params.destinationFilter.length > 0
      ? validations.filter((v) => params.destinationFilter!.includes(v.destination))
      : validations;

  if (filteredValidations.length === 0) {
    throw new Error('Select at least one destination before scheduling.');
  }

  const eligible = filteredValidations.filter((v) => v.eligible);
  if (eligible.length === 0) {
    const firstErr = filteredValidations[0]?.issues[0]?.message || 'No selected destinations are eligible.';
    throw new Error(firstErr);
  }

  const existing = await getStoryDraftById(params.workspaceId, params.draftId);
  if (!existing) throw new Error('Story draft not found');

  // Cancel any prior QStash message on reschedule
  if (existing.qstashMessageId) {
    await queueService.cancelScheduledTask(existing.qstashMessageId).catch(() => {});
  }

  let qstashMessageId: string | null = null;
  if (queueService.isAvailable()) {
    qstashMessageId = await queueService.enqueueStoryPublishTask({
      storyDraftId: params.draftId,
      workspaceId: params.workspaceId,
      scheduledAt: params.scheduledAt,
      destinationFilter: eligible.map((v) => v.destination),
    });
  }

  await supabaseAdmin
    .from('story_drafts')
    .update({
      status: 'scheduled',
      scheduled_at: params.scheduledAt.toISOString(),
      qstash_message_id: qstashMessageId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', params.draftId)
    .eq('workspace_id', params.workspaceId);

  const updated = (await getStoryDraftById(params.workspaceId, params.draftId))!;
  return { draft: updated, qstashMessageId };
}

export async function processDueScheduledStories(workspaceId?: string): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
}> {
  let query = supabaseAdmin
    .from('story_drafts')
    .select('id, workspace_id')
    .eq('status', 'scheduled')
    .lte('scheduled_at', new Date().toISOString())
    .limit(20);

  if (workspaceId) {
    query = query.eq('workspace_id', workspaceId);
  }

  const { data: dueDrafts, error } = await query;
  if (error || !dueDrafts || dueDrafts.length === 0) {
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  let succeeded = 0;
  let failed = 0;
  for (const row of dueDrafts as Array<{ id: string; workspace_id: string }>) {
    try {
      const outcome = await publishStoryDraft({
        workspaceId: row.workspace_id,
        draftId: row.id,
      });
      if (outcome.status === 'published' || outcome.status === 'partially_published') {
        succeeded++;
      } else {
        failed++;
      }
    } catch (err) {
      failed++;
      logger.error('processDueScheduledStories failed for draft', {
        draftId: row.id,
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }

  return { processed: dueDrafts.length, succeeded, failed };
}

export async function cleanupExpiredRenderAssets(): Promise<{ deleted: number }> {
  const { data: expired } = await supabaseAdmin
    .from('story_media_assets')
    .select('id, r2_key')
    .eq('kind', 'rendered')
    .not('expires_at', 'is', null)
    .lte('expires_at', new Date().toISOString())
    .limit(100);

  if (!expired || expired.length === 0) return { deleted: 0 };

  let deleted = 0;
  for (const asset of expired as Array<{ id: string; r2_key: string }>) {
    try {
      await deleteFromR2({ bucket: 'post-media', key: asset.r2_key });
    } catch (r2Err) {
      logger.warn('Failed to delete expired Story render from R2', {
        assetId: asset.id,
        error: r2Err instanceof Error ? r2Err.message : String(r2Err),
      });
    }
    const { error } = await supabaseAdmin.from('story_media_assets').delete().eq('id', asset.id);
    if (!error) deleted++;
  }
  return { deleted };
}
