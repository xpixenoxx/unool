import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { decryptToken } from '@/lib/crypto/encryption';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export interface PublishedThreadsPost {
  id: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
  source: 'threads_live' | 'unool_published';
}

/**
 * GET /api/threads/posts?workspaceId=xxx
 * Retrieves published Threads posts for a workspace:
 * 1. Queries Threads Graph API (/v1.0/me/threads) for published posts on the connected Threads account
 * 2. Augments with any platform_posts published from Unool (strictly scoped to workspaceId)
 */
export async function GET(request: NextRequest) {
  try {
    const workspaceId = request.nextUrl.searchParams.get('workspaceId');
    if (!workspaceId) {
      return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });
    }

    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;
    const isCronAuthorized = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);

    if (!isCronAuthorized) {
      let authorized = false;
      try {
        const userClient = await createSupabaseServerClient();
        const { data: { user } } = await userClient.auth.getUser();
        if (user) {
          const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
          if (!hasAccess) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
          }
          authorized = true;
        }
      } catch {
        authorized = false;
      }
      if (!authorized) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
    }

    const { data: connections } = await supabaseAdmin
      .from('platform_connections')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('platform', 'threads')
      .eq('status', 'connected')
      .order('updated_at', { ascending: false })
      .limit(1);

    const connection = connections && connections.length > 0 ? connections[0] : null;
    let threadsLivePosts: PublishedThreadsPost[] = [];
    let isConnected = false;
    const username = connection?.username || '';

    if (connection && connection.access_token_encrypted) {
      isConnected = true;
      try {
        const accessToken = await decryptToken(connection.access_token_encrypted);
        const fields = 'id,text,media_type,media_url,thumbnail_url,permalink,timestamp';
        const res = await fetch(
          `https://graph.threads.net/v1.0/me/threads?fields=${encodeURIComponent(fields)}&limit=50`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(12_000),
          }
        );

        if (res.ok) {
          const json = await res.json();
          const items = Array.isArray(json?.data) ? json.data : [];
          threadsLivePosts = items
            .filter((p: any) => p && p.id)
            .map((p: any) => ({
              id: String(p.id),
              caption: typeof p.text === 'string' ? p.text : '',
              media_type: String(p.media_type || 'TEXT_POST').toUpperCase(),
              media_url: typeof p.media_url === 'string' ? p.media_url : undefined,
              thumbnail_url:
                typeof p.thumbnail_url === 'string'
                  ? p.thumbnail_url
                  : typeof p.media_url === 'string'
                    ? p.media_url
                    : undefined,
              permalink:
                typeof p.permalink === 'string'
                  ? p.permalink
                  : username
                    ? `https://www.threads.com/@${encodeURIComponent(username.replace(/^@/, ''))}`
                    : 'https://www.threads.com',
              timestamp: typeof p.timestamp === 'string' ? p.timestamp : undefined,
              source: 'threads_live' as const,
            }));
        }
      } catch (err) {
        logger.warn('Failed to fetch live Threads posts from Graph API', {
          error: err instanceof Error ? err.message : String(err),
          workspaceId,
        });
      }
    }

    let unoolPosts: PublishedThreadsPost[] = [];
    try {
      const { data: dbPosts } = await supabaseAdmin
        .from('platform_posts')
        .select(`
          id,
          platform_post_id,
          platform_url,
          created_at,
          post_variants!inner (
            platform,
            adapted_content,
            media_urls,
            posts!inner (
              workspace_id
            )
          )
        `)
        .eq('post_variants.platform', 'threads')
        .eq('post_variants.posts.workspace_id', workspaceId)
        .order('created_at', { ascending: false })
        .limit(30);

      if (dbPosts && dbPosts.length > 0) {
        unoolPosts = dbPosts.map((p: any) => {
          const variant = Array.isArray(p.post_variants) ? p.post_variants[0] : p.post_variants;
          const mediaUrls = Array.isArray(variant?.media_urls) ? variant.media_urls : [];
          const firstMedia = mediaUrls[0];
          const firstUrl = typeof firstMedia === 'string' ? firstMedia : firstMedia?.url;
          return {
            id: String(p.platform_post_id || p.id),
            caption: variant?.adapted_content || '',
            media_type: firstUrl ? 'IMAGE' : 'TEXT_POST',
            media_url: firstUrl,
            thumbnail_url: firstUrl,
            permalink: p.platform_url || undefined,
            timestamp: p.created_at,
            source: 'unool_published' as const,
          };
        });
      }
    } catch (dbErr) {
      logger.debug('Threads platform_posts lookup skipped', {
        workspaceId,
        error: dbErr instanceof Error ? dbErr.message : String(dbErr),
      });
    }

    const seenIds = new Set<string>();
    const posts: PublishedThreadsPost[] = [];
    for (const p of [...threadsLivePosts, ...unoolPosts]) {
      if (!p.id || seenIds.has(p.id)) continue;
      seenIds.add(p.id);
      posts.push(p);
    }

    return NextResponse.json({
      posts,
      connected: isConnected,
      username,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/threads/posts error', { error: err });
    return NextResponse.json({ error: 'Failed to load Threads posts' }, { status: 500 });
  }
}
