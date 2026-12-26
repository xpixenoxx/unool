import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const deletedTables: string[] = [];
const state = vi.hoisted(() => ({
  auth: null as { userId: string; workspaceId: string; isImpersonated?: boolean } | null,
  ownedWorkspaces: [] as Array<{ id: string }>,
  workspaceMembers: [] as Array<{ workspace_id: string; user_id: string; status?: string }>,
  rpcThrows: false,
  authDeleteError: null as { message: string } | null,
}));

vi.mock('@/lib/auth/server', () => ({
  getCurrentAuth: async () => state.auth,
}));

vi.mock('@/lib/billing/subscription', () => ({
  getWorkspaceSubscription: async () => null,
  cancelSubscription: async () => ({}),
}));

vi.mock('@/lib/services/reddit/cleanup', () => ({
  revokeRedditConnectionsForAccountDeletion: async () => ({}),
}));

vi.mock('@/lib/config/schema', () => ({
  config: {},
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        eq: async () => ({
          data: table === 'workspaces' ? state.ownedWorkspaces : [],
          error: null,
        }),
        in: async () => ({
          data: table === 'workspace_members' ? state.workspaceMembers : [],
          error: null,
        }),
      }),
      delete: () => ({
        in: async () => {
          deletedTables.push(table);
          return { error: null };
        },
        eq: async () => {
          deletedTables.push(`${table}:eq`);
          return { error: null };
        },
      }),
    }),
    rpc: async () => {
      if (state.rpcThrows) {
        throw new Error('RPC unavailable');
      }
      return { error: null };
    },
    auth: {
      admin: {
        deleteUser: async () => ({ error: state.authDeleteError }),
      },
    },
  },
}));

import { DELETE } from '../route';

function makeDeleteRequest(body?: unknown, cookies: string[] = []) {
  return new NextRequest('http://localhost:3000/api/user/delete', {
    method: 'DELETE',
    headers: {
      'content-type': 'application/json',
      ...(cookies.length > 0 ? { cookie: cookies.join('; ') } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe('DELETE /api/user/delete — DPDP/GDPR erasure across newer automation tables', () => {
  beforeEach(() => {
    deletedTables.length = 0;
    state.auth = { userId: 'user-owner-1', workspaceId: 'ws-owned-1', isImpersonated: false };
    state.ownedWorkspaces = [{ id: 'ws-owned-1' }];
    state.workspaceMembers = [{ workspace_id: 'ws-owned-1', user_id: 'user-owner-1', status: 'active' }];
    state.rpcThrows = false;
    state.authDeleteError = null;
  });

  it('rejects missing or wrong confirmation with 400', async () => {
    const res1 = await DELETE(makeDeleteRequest({}));
    expect(res1.status).toBe(400);

    const res2 = await DELETE(makeDeleteRequest({ confirmation: 'delete' }));
    expect(res2.status).toBe(400);
    expect(deletedTables).toEqual([]);
  });

  it('blocks deletion with 409 when owned workspace has other active members', async () => {
    state.workspaceMembers = [
      { workspace_id: 'ws-owned-1', user_id: 'user-owner-1', status: 'active' },
      { workspace_id: 'ws-owned-1', user_id: 'user-teammate-2', status: 'active' },
    ];

    const res = await DELETE(makeDeleteRequest({ confirmation: 'DELETE' }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('WORKSPACE_HAS_ACTIVE_MEMBERS');
    expect(deletedTables).toEqual([]);
  });

  it('purges all 5 newer automation tables and dependent child tables in fallback order when RPC throws, then clears cookies', async () => {
    state.rpcThrows = true;

    const res = await DELETE(
      makeDeleteRequest(
        { confirmation: 'DELETE' },
        ['sb-access-token=abc', 'active_workspace_id=ws-owned-1']
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ deleted: true, purgedWorkspaces: 1 });

    const requiredNewTables = [
      'tracked_link_clicks',
      'tracked_links',
      'campaign_coupons',
      'campaign_enrollments',
      'studio_post_automation_rules',
      'automation_webhooks',
      'automation_notification_log',
      'ai_reply_feedback',
      'workspace_contacts',
      'instagram_campaigns',
      'threads_reply_logs',
    ];
    for (const table of requiredNewTables) {
      expect(deletedTables, `Expected ${table} to be purged`).toContain(table);
    }

    expect(deletedTables.indexOf('tracked_link_clicks')).toBeLessThan(
      deletedTables.indexOf('tracked_links')
    );
    expect(deletedTables.indexOf('tracked_links')).toBeLessThan(
      deletedTables.indexOf('campaign_enrollments')
    );
    expect(deletedTables.indexOf('campaign_enrollments')).toBeLessThan(
      deletedTables.indexOf('instagram_campaigns')
    );
    expect(deletedTables.indexOf('campaign_enrollments')).toBeLessThan(
      deletedTables.indexOf('workspace_contacts')
    );
    expect(deletedTables.indexOf('campaign_coupons')).toBeLessThan(
      deletedTables.indexOf('instagram_campaigns')
    );

    const setCookieHeader = res.headers.get('set-cookie') || '';
    expect(setCookieHeader).toContain('sb-access-token=');
    expect(setCookieHeader).toContain('active_workspace_id=');
  });
});
