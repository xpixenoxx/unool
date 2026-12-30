import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { validateUrlForFetch } from '@/lib/utils/url-validation';
import { verifyGuildBelongsToWorkspace } from '@/lib/services/discord-ai/guildAccess';
import { indexKnowledgeSource } from '@/lib/services/discord-ai/communityContextEngine';
import {
  extractDocumentText,
  MAX_KNOWLEDGE_FILE_BYTES,
} from '@/lib/services/discord-ai/documentExtractor';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

// GET /api/discord/ai/knowledge?workspaceId=...&guildId=...
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const workspaceId = (request.nextUrl.searchParams.get('workspaceId') || '').trim();
    const guildId = (request.nextUrl.searchParams.get('guildId') || '').trim();
    if (!workspaceId || !guildId) {
      return NextResponse.json({ ok: false, error: 'workspaceId and guildId are required' }, { status: 400, headers: NO_STORE });
    }

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    const [faqsRes, sourcesRes] = await Promise.all([
      supabaseAdmin
        .from('discord_faqs')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('discord_knowledge_sources')
        .select('id, workspace_id, guild_id, title, source_type, source_url, channel_id, status, chunk_count, last_error, last_indexed_at, created_at, updated_at')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .order('created_at', { ascending: false }),
    ]);

    return NextResponse.json(
      { ok: true, faqs: faqsRes.data || [], sources: sourcesRes.data || [] },
      { status: 200, headers: NO_STORE }
    );
  } catch (err) {
    logger.error('GET /api/discord/ai/knowledge error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/discord/ai/knowledge
// kind: 'faq' | 'source' | 'reindex'
export async function POST(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const contentType = (request.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const workspaceId = String(form.get('workspaceId') || '').trim();
      const guildId = String(form.get('guildId') || '').trim();
      const rawTitle = String(form.get('title') || '').trim().slice(0, 160);
      const uploaded = form.get('file');

      if (!workspaceId || !guildId || !(uploaded instanceof File)) {
        return NextResponse.json(
          { ok: false, error: 'workspaceId, guildId, and file are required' },
          { status: 400, headers: NO_STORE }
        );
      }

      const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
      if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

      const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
      if (!guildCheck.allowed) {
        return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
      }

      if (uploaded.size > MAX_KNOWLEDGE_FILE_BYTES) {
        return NextResponse.json(
          { ok: false, error: 'File exceeds the 5 MB limit. Please upload a smaller document.' },
          { status: 400, headers: NO_STORE }
        );
      }

      const bytes = new Uint8Array(await uploaded.arrayBuffer());
      const extracted = await extractDocumentText({
        fileName: uploaded.name,
        mimeType: uploaded.type,
        bytes,
      });
      if (!extracted.ok) {
        return NextResponse.json({ ok: false, error: extracted.error }, { status: 400, headers: NO_STORE });
      }

      const defaultTitle = uploaded.name
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .slice(0, 160);
      const title = rawTitle || defaultTitle || 'Uploaded Document';

      const { data: created, error } = await supabaseAdmin
        .from('discord_knowledge_sources')
        .insert({
          workspace_id: workspaceId,
          guild_id: guildId,
          title,
          source_type: 'document',
          source_url: null,
          channel_id: null,
          raw_content: extracted.text,
          status: 'pending',
        })
        .select('*')
        .single();
      if (error || !created) {
        return NextResponse.json({ ok: false, error: error?.message || 'Failed to save document' }, { status: 500, headers: NO_STORE });
      }

      const idxRes = await indexKnowledgeSource(String(created.id), workspaceId, guildId);
      const { data: updated } = await supabaseAdmin
        .from('discord_knowledge_sources')
        .select('id, workspace_id, guild_id, title, source_type, source_url, channel_id, status, chunk_count, last_error, last_indexed_at, created_at, updated_at')
        .eq('id', created.id)
        .eq('workspace_id', workspaceId)
        .single();

      return NextResponse.json(
        {
          ok: idxRes.ok,
          source: updated || created,
          indexResult: idxRes,
          extractedFormat: extracted.format,
          ...(idxRes.ok ? {} : { error: idxRes.error }),
        },
        { status: idxRes.ok ? 201 : 200, headers: NO_STORE }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId.trim() : '';
    const guildId = typeof body?.guildId === 'string' ? body.guildId.trim() : '';
    const kind = typeof body?.kind === 'string' ? body.kind.trim() : '';
    if (!workspaceId || !guildId || !kind) {
      return NextResponse.json({ ok: false, error: 'workspaceId, guildId, and kind are required' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    if (kind === 'faq') {
      const question = typeof body?.question === 'string' ? body.question.trim().slice(0, 400) : '';
      const answer = typeof body?.answer === 'string' ? body.answer.trim().slice(0, 2000) : '';
      const category = typeof body?.category === 'string' && body.category.trim() ? body.category.trim().slice(0, 60) : 'General';
      const sourceUrl = typeof body?.sourceUrl === 'string' && body.sourceUrl.trim() ? body.sourceUrl.trim().slice(0, 500) : null;
      const keywords = Array.isArray(body?.keywords)
        ? body.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 15)
        : typeof body?.keywords === 'string'
          ? body.keywords.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 15)
          : [];

      if (!question || !answer) {
        return NextResponse.json({ ok: false, error: 'FAQ question and answer are required' }, { status: 400, headers: NO_STORE });
      }
      const { data, error } = await supabaseAdmin
        .from('discord_faqs')
        .insert({
          workspace_id: workspaceId,
          guild_id: guildId,
          question,
          answer,
          category,
          keywords,
          source_url: sourceUrl,
          enabled: true,
          verified: true,
        })
        .select('*')
        .single();
      if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: NO_STORE });
      return NextResponse.json({ ok: true, faq: data }, { status: 201, headers: NO_STORE });
    }

    if (kind === 'source') {
      const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 160) : '';
      const sourceType = String(body?.sourceType || 'document');
      if (!title || !['url', 'document', 'faq_doc', 'guide', 'pinned_messages'].includes(sourceType)) {
        return NextResponse.json({ ok: false, error: 'Valid title and sourceType are required' }, { status: 400, headers: NO_STORE });
      }
      const sourceUrl = typeof body?.sourceUrl === 'string' && body.sourceUrl.trim() ? body.sourceUrl.trim() : null;
      const channelId = typeof body?.channelId === 'string' && body.channelId.trim() ? body.channelId.trim() : null;
      const rawContent = typeof body?.rawContent === 'string' ? body.rawContent.slice(0, 120_000) : null;

      if (sourceType === 'url') {
        if (!sourceUrl) return NextResponse.json({ ok: false, error: 'sourceUrl is required for URL sources' }, { status: 400, headers: NO_STORE });
        const check = await validateUrlForFetch(sourceUrl);
        if (!check.allowed) {
          return NextResponse.json({ ok: false, error: `Unsafe or blocked URL: ${check.reason}` }, { status: 400, headers: NO_STORE });
        }
      }
      if (sourceType === 'pinned_messages' && !channelId) {
        return NextResponse.json({ ok: false, error: 'channelId is required for pinned messages sync' }, { status: 400, headers: NO_STORE });
      }
      if ((sourceType === 'document' || sourceType === 'faq_doc' || sourceType === 'guide') && !rawContent?.trim()) {
        return NextResponse.json({ ok: false, error: 'Document content is required' }, { status: 400, headers: NO_STORE });
      }

      const { data: created, error } = await supabaseAdmin
        .from('discord_knowledge_sources')
        .insert({
          workspace_id: workspaceId,
          guild_id: guildId,
          title,
          source_type: sourceType,
          source_url: sourceUrl,
          channel_id: channelId,
          raw_content: rawContent,
          status: 'pending',
        })
        .select('*')
        .single();
      if (error || !created) {
        return NextResponse.json({ ok: false, error: error?.message || 'Failed to save source' }, { status: 500, headers: NO_STORE });
      }

      const idxRes = await indexKnowledgeSource(String(created.id), workspaceId, guildId);
      const { data: updated } = await supabaseAdmin
        .from('discord_knowledge_sources')
        .select('id, workspace_id, guild_id, title, source_type, source_url, channel_id, status, chunk_count, last_error, last_indexed_at, created_at, updated_at')
        .eq('id', created.id)
        .eq('workspace_id', workspaceId)
        .single();

      return NextResponse.json(
        { ok: idxRes.ok, source: updated || created, indexResult: idxRes, ...(idxRes.ok ? {} : { error: idxRes.error }) },
        { status: idxRes.ok ? 201 : 200, headers: NO_STORE }
      );
    }

    if (kind === 'reindex') {
      const sourceId = typeof body?.sourceId === 'string' ? body.sourceId.trim() : '';
      if (!sourceId) return NextResponse.json({ ok: false, error: 'sourceId required' }, { status: 400, headers: NO_STORE });
      const idxRes = await indexKnowledgeSource(sourceId, workspaceId, guildId);
      return NextResponse.json(idxRes, { status: idxRes.ok ? 200 : 400, headers: NO_STORE });
    }

    return NextResponse.json({ ok: false, error: 'Unsupported kind' }, { status: 400, headers: NO_STORE });
  } catch (err) {
    logger.error('POST /api/discord/ai/knowledge error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// PUT /api/discord/ai/knowledge  (Update/toggle FAQ)
export async function PUT(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId.trim() : '';
    const guildId = typeof body?.guildId === 'string' ? body.guildId.trim() : '';
    const faqId = typeof body?.faqId === 'string' ? body.faqId.trim() : '';
    if (!workspaceId || !guildId || !faqId) {
      return NextResponse.json({ ok: false, error: 'workspaceId, guildId, and faqId are required' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof body?.question === 'string') patch.question = body.question.trim().slice(0, 400);
    if (typeof body?.answer === 'string') patch.answer = body.answer.trim().slice(0, 2000);
    if (typeof body?.category === 'string') patch.category = body.category.trim().slice(0, 60);
    if (typeof body?.sourceUrl === 'string') patch.source_url = body.sourceUrl.trim().slice(0, 500) || null;
    if (typeof body?.enabled === 'boolean') patch.enabled = body.enabled;
    if (Array.isArray(body?.keywords)) patch.keywords = body.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 15);

    const { data, error } = await supabaseAdmin
      .from('discord_faqs')
      .update(patch)
      .eq('id', faqId)
      .eq('workspace_id', workspaceId)
      .eq('guild_id', guildId)
      .select('*')
      .maybeSingle();

    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: NO_STORE });
    if (!data) return NextResponse.json({ ok: false, error: 'FAQ not found' }, { status: 404, headers: NO_STORE });
    return NextResponse.json({ ok: true, faq: data }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logger.error('PUT /api/discord/ai/knowledge error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// DELETE /api/discord/ai/knowledge?workspaceId=...&guildId=...&kind=faq|source&id=...
export async function DELETE(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const p = request.nextUrl.searchParams;
    const workspaceId = (p.get('workspaceId') || '').trim();
    const guildId = (p.get('guildId') || '').trim();
    const kind = (p.get('kind') || '').trim();
    const id = (p.get('id') || '').trim();
    if (!workspaceId || !guildId || !kind || !id) {
      return NextResponse.json({ ok: false, error: 'workspaceId, guildId, kind, and id are required' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    const table = kind === 'faq' ? 'discord_faqs' : kind === 'source' ? 'discord_knowledge_sources' : null;
    if (!table) return NextResponse.json({ ok: false, error: 'Invalid kind' }, { status: 400, headers: NO_STORE });

    await supabaseAdmin
      .from(table)
      .delete()
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .eq('guild_id', guildId);

    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logger.error('DELETE /api/discord/ai/knowledge error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}
