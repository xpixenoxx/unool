import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAuth } from '@/lib/api/withAuth';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { buildR2Key, createR2PresignedUploadUrl, deleteFromR2 } from '@/lib/storage/r2';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const ALLOWED_MIMES_BY_KIND: Record<'source' | 'audio' | 'sticker' | 'rendered', Set<string>> = {
  source: new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm']),
  audio: new Set([
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
    'audio/aac',
    'audio/wav',
    'audio/x-wav',
    'audio/ogg',
  ]),
  sticker: new Set(['image/png', 'image/webp', 'image/gif']),
  rendered: new Set(['image/jpeg', 'image/png', 'video/mp4', 'video/quicktime', 'video/webm']),
};

const MAX_BYTES_BY_KIND: Record<'source' | 'audio' | 'sticker' | 'rendered', number> = {
  source: 100 * 1024 * 1024, // 100 MB
  audio: 25 * 1024 * 1024, // 25 MB
  sticker: 10 * 1024 * 1024, // 10 MB
  rendered: 100 * 1024 * 1024, // 100 MB
};

const UploadRequestSchema = z.object({
  kind: z.enum(['source', 'audio', 'sticker', 'rendered']),
  filename: z.string().min(1).max(200),
  contentType: z.string().min(3).max(120),
  fileSizeBytes: z.number().int().positive().max(100 * 1024 * 1024),
  width: z.number().int().positive().max(8192).optional(),
  height: z.number().int().positive().max(8192).optional(),
  durationSeconds: z.number().positive().max(600).optional(),
  rightsConfirmed: z.boolean().optional(),
  licenseMetadata: z
    .object({
      source: z.enum(['user_upload', 'licensed_catalog']).optional(),
      license: z.string().max(200).optional(),
      attribution: z.string().max(300).optional(),
    })
    .optional(),
});

// GET /api/stories/upload?kind=source|audio|sticker|rendered — workspace media library
export const GET = withAuth(async (req: NextRequest, { workspaceId }) => {
  const kind = req.nextUrl.searchParams.get('kind');
  let query = supabaseAdmin
    .from('story_media_assets')
    .select(
      'id, workspace_id, kind, url, filename, mime_type, file_size_bytes, width, height, duration_seconds, license_metadata, rights_confirmed_at, expires_at, created_at'
    )
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(60);

  if (kind && ['source', 'audio', 'sticker', 'rendered'].includes(kind)) {
    query = query.eq('kind', kind);
  }

  const { data, error } = await query;
  if (error) {
    logger.error('Failed to list story_media_assets', { error });
    return NextResponse.json({ error: 'Failed to load media library' }, { status: 500 });
  }

  const assets = (data || []).map((r: Record<string, any>) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    kind: r.kind,
    url: r.url,
    filename: r.filename,
    mimeType: r.mime_type,
    fileSizeBytes: Number(r.file_size_bytes ?? 0),
    width: r.width ?? null,
    height: r.height ?? null,
    durationSeconds: r.duration_seconds !== null ? Number(r.duration_seconds) : null,
    licenseMetadata: r.license_metadata || {},
    rightsConfirmedAt: r.rights_confirmed_at ?? null,
    expiresAt: r.expires_at ?? null,
    createdAt: r.created_at,
  }));

  return NextResponse.json({ success: true, assets });
});

// POST /api/stories/upload — validate MIME/size server-side, create presigned R2 PUT URL, record asset
export const POST = withAuth(async (req: NextRequest, { userId, workspaceId }) => {
  const roleCheck = await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin', 'editor']);
  if (!roleCheck.allowed) {
    return NextResponse.json({ error: 'Editor permission required to upload media.' }, { status: 403 });
  }

  const rawBody = await req.json().catch(() => null);
  const parsed = UploadRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid upload request', details: parsed.error.issues.slice(0, 4) },
      { status: 400 }
    );
  }

  const { kind, filename, contentType, fileSizeBytes, width, height, durationSeconds, rightsConfirmed, licenseMetadata } =
    parsed.data;

  const baseMime = contentType.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_MIMES_BY_KIND[kind].has(baseMime)) {
    return NextResponse.json(
      { error: `Unsupported file type (${baseMime}) for ${kind} upload.` },
      { status: 400 }
    );
  }

  if (fileSizeBytes > MAX_BYTES_BY_KIND[kind]) {
    const limitMb = Math.round(MAX_BYTES_BY_KIND[kind] / (1024 * 1024));
    return NextResponse.json(
      { error: `File exceeds the ${limitMb} MB limit for ${kind} uploads.` },
      { status: 400 }
    );
  }

  if (kind === 'source' && baseMime.startsWith('video/') && durationSeconds && durationSeconds > 60) {
    return NextResponse.json(
      { error: 'The video is outside the supported Story duration limit (max 60 seconds).' },
      { status: 400 }
    );
  }

  const folder = `stories/${workspaceId}/${kind}`;
  const key = buildR2Key(folder, filename);

  const { signedUrl, publicUrl } = await createR2PresignedUploadUrl({
    bucket: 'post-media',
    key,
    contentType: baseMime,
  });

  // Temporary rendered assets expire after 30 days to keep storage clean
  const expiresAt =
    kind === 'rendered'
      ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const { data: assetRow, error: insertErr } = await supabaseAdmin
    .from('story_media_assets')
    .insert({
      workspace_id: workspaceId,
      created_by: userId,
      kind,
      r2_key: key,
      url: publicUrl,
      filename: filename.slice(0, 200),
      mime_type: baseMime,
      file_size_bytes: fileSizeBytes,
      width: width ?? null,
      height: height ?? null,
      duration_seconds: durationSeconds ?? null,
      license_metadata: licenseMetadata || { source: 'user_upload', isNativePlatformSticker: false },
      rights_confirmed_at: rightsConfirmed ? new Date().toISOString() : null,
      rights_confirmed_by: rightsConfirmed ? userId : null,
      expires_at: expiresAt,
    })
    .select('*')
    .single();

  if (insertErr || !assetRow) {
    logger.error('Failed to record story_media_assets row', { error: insertErr });
    return NextResponse.json({ error: 'Failed to register uploaded asset' }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    signedUrl,
    key,
    url: publicUrl,
    asset: {
      id: assetRow.id,
      workspaceId: assetRow.workspace_id,
      kind: assetRow.kind,
      url: assetRow.url,
      filename: assetRow.filename,
      mimeType: assetRow.mime_type,
      fileSizeBytes: Number(assetRow.file_size_bytes),
      width: assetRow.width ?? null,
      height: assetRow.height ?? null,
      durationSeconds: assetRow.duration_seconds !== null ? Number(assetRow.duration_seconds) : null,
      licenseMetadata: assetRow.license_metadata || {},
      rightsConfirmedAt: assetRow.rights_confirmed_at ?? null,
      expiresAt: assetRow.expires_at ?? null,
      createdAt: assetRow.created_at,
    },
  });
});

// DELETE /api/stories/upload?assetId=xxx
export const DELETE = withAuth(async (req: NextRequest, { userId, workspaceId }) => {
  const roleCheck = await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin', 'editor']);
  if (!roleCheck.allowed) {
    return NextResponse.json({ error: 'Editor permission required' }, { status: 403 });
  }

  const assetId = req.nextUrl.searchParams.get('assetId');
  if (!assetId || !/^[0-9a-f-]{36}$/i.test(assetId)) {
    return NextResponse.json({ error: 'Valid assetId required' }, { status: 400 });
  }

  const { data: asset } = await supabaseAdmin
    .from('story_media_assets')
    .select('id, r2_key, workspace_id')
    .eq('id', assetId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (!asset) {
    return NextResponse.json({ error: 'Asset not found' }, { status: 404 });
  }

  try {
    await deleteFromR2({ bucket: 'post-media', key: String(asset.r2_key) });
  } catch (err) {
    logger.warn('Failed to delete Story asset from R2', {
      assetId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  await supabaseAdmin
    .from('story_media_assets')
    .delete()
    .eq('id', assetId)
    .eq('workspace_id', workspaceId);

  return NextResponse.json({ success: true });
});
