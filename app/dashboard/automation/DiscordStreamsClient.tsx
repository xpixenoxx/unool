'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import type { DiscordStreamMessage } from '@/lib/platforms/DiscordAdapter';
import DiscordAIAutomationPanel from './DiscordAIAutomationPanel';
import DiscordModerationPanel from './DiscordModerationPanel';
import { UnoolSelect } from '@/components/ui/unool-select';
import DiscordIntelligencePanel from './DiscordIntelligencePanel';
import DiscordKnowledgeBasePanel from './DiscordKnowledgeBasePanel';

interface DiscordConnection {
  id: string;
  platform: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
  status: string;
  guildId?: string;
  guildName?: string;
  channelId?: string;
  channelName?: string;
  channelType?: number;
  channelUrl?: string;
}

interface ManagedServerChannel {
  id: string;
  name: string;
  type: number;
  kind: 'text' | 'announcement' | 'voice';
  position: number;
  parentId: string | null;
  canPin: boolean;
  connected: boolean;
  connectionId: string | null;
}

interface ManagedServer {
  guildId: string;
  guildName: string;
  avatarUrl: string | null;
  connectedCount: number;
  channels: ManagedServerChannel[];
  error: string | null;
  missingPermissions: boolean;
  missingBotToken: boolean;
}

interface StreamState {
  loading: boolean;
  loadingMore: boolean;
  messages: DiscordStreamMessage[];
  channelType: number | null;
  error: string | null;
  missingPermissions: boolean;
  missingBotToken: boolean;
  hasMore: boolean;
  fetchedAt: string | null;
  search: string;
  filter: 'all' | 'pinned' | 'media';
  draft: string;
  replyTo: DiscordStreamMessage | null;
  sending: boolean;
  sendError: string | null;
  sendMissingPermissions: boolean;
}

const DEFAULT_STREAM_STATE: StreamState = {
  loading: false,
  loadingMore: false,
  messages: [],
  channelType: null,
  error: null,
  missingPermissions: false,
  missingBotToken: false,
  hasMore: false,
  fetchedAt: null,
  search: '',
  filter: 'all',
  draft: '',
  replyTo: null,
  sending: false,
  sendError: null,
  sendMissingPermissions: false,
};

const PAGE_LIMIT = 30;
const AUTO_REFRESH_MS = 15_000;
const QUICK_EMOJIS = ['👍', '❤️', '🔥', '🎉', '😂', '👀', '🙏', '✅'];

function formatRelativeTime(iso: string): string {
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(diffSec) || diffSec < 0) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function getChannelLabel(conn: DiscordConnection): string {
  const prefix = conn.channelType === 2 ? '🔊 ' : conn.channelType === 5 ? '📢 ' : '#';
  if (conn.channelName) {
    const clean = conn.channelName.replace(/^#+/, '');
    return conn.channelType === 2 || conn.channelType === 5 ? `${prefix}${clean}` : `#${clean}`;
  }
  if (conn.username) return conn.username;
  if (conn.channelId) return `#${conn.channelId.slice(-4)}`;
  return 'Discord channel';
}

function getSystemMessageText(msg: DiscordStreamMessage): string | null {
  if (msg.type === 0 || msg.type === 19) return null;
  if (msg.type === 6) {
    return `📌 ${msg.author.displayName} pinned a message to this channel`;
  }
  if (msg.type === 7) {
    return `👋 ${msg.author.displayName} joined the server`;
  }
  if (msg.type === 8 || msg.type === 9 || msg.type === 10 || msg.type === 11) {
    return `🚀 ${msg.author.displayName} boosted the server`;
  }
  return msg.content || `System event from ${msg.author.displayName}`;
}

function isStandardMessage(msg: DiscordStreamMessage): boolean {
  return msg.type === 0 || msg.type === 19;
}

function getServerLabel(conn: DiscordConnection): string {
  return conn.guildName?.trim() || 'Discord Server';
}

function hexColor(num: number | null): string | undefined {
  if (typeof num !== 'number' || !Number.isFinite(num)) return undefined;
  return `#${num.toString(16).padStart(6, '0')}`;
}

export default function DiscordStreamsClient({
  workspaceId,
}: {
  workspaceId: string;
  userId?: string;
}) {
  const [connections, setConnections] = useState<DiscordConnection[]>([]);
  const [connectionsLoading, setConnectionsLoading] = useState(true);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const [serverFilter, setServerFilter] = useState<string>('all');
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [streams, setStreams] = useState<Record<string, StreamState>>({});
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [emojiPickerKey, setEmojiPickerKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [managerOpen, setManagerOpen] = useState(false);
  const [managedServers, setManagedServers] = useState<ManagedServer[]>([]);
  const [managerLoading, setManagerLoading] = useState(false);
  const [managerError, setManagerError] = useState<string | null>(null);
  const [managerBusyKey, setManagerBusyKey] = useState<string | null>(null);
  const [confirmRemoveConnId, setConfirmRemoveConnId] = useState<string | null>(null);
  const [discordTab, setDiscordTab] = useState<'streams' | 'ai' | 'moderation' | 'intelligence' | 'knowledge'>('streams');
  const [aiSelectedGuildId, setAiSelectedGuildId] = useState<string>('');
  const openIdsRef = useRef<string[]>([]);
  const replyInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  const guildOptions = useMemo(() => {
    const map = new Map<string, { guildId: string; guildName: string; channels: Array<{ id: string; name: string }> }>();
    for (const c of connections) {
      if (!c.guildId) continue;
      const entry = map.get(c.guildId) || {
        guildId: c.guildId,
        guildName: c.guildName || `Server ${c.guildId.slice(-4)}`,
        channels: [],
      };
      if (c.channelId && !entry.channels.some((ch) => ch.id === c.channelId)) {
        entry.channels.push({
          id: c.channelId,
          name: (c.channelName || c.channelId.slice(-4)).replace(/^#+/, ''),
        });
      }
      map.set(c.guildId, entry);
    }
    return Array.from(map.values());
  }, [connections]);

  const activeAiGuild = useMemo(() => {
    return guildOptions.find((g) => g.guildId === aiSelectedGuildId) || guildOptions[0] || null;
  }, [guildOptions, aiSelectedGuildId]);

  useEffect(() => {
    openIdsRef.current = openIds;
  }, [openIds]);

  const buildConnectUrl = useCallback(
    (reconnectConnectionId?: string) => {
      const returnUrl = '/dashboard/automation?platform=discord';
      const qs = new URLSearchParams({
        platform: 'discord',
        workspaceId,
        returnUrl,
      });
      if (reconnectConnectionId) {
        qs.set('reconnectConnectionId', reconnectConnectionId);
      } else {
        qs.set('addAccount', 'true');
      }
      return `/api/auth/platform/connect?${qs.toString()}`;
    },
    [workspaceId]
  );

  const loadConnections = useCallback(async () => {
    if (!workspaceId) return;
    setConnectionsLoading(true);
    setConnectionsError(null);
    try {
      const res = await fetch(
        `/api/platform/connections?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: 'no-store' }
      );
      if (!res.ok) {
        throw new Error(`Failed to load Discord connections (${res.status})`);
      }
      const data = await res.json();
      const allAccounts: DiscordConnection[] = Array.isArray(data?.accounts)
        ? data.accounts
        : Array.isArray(data?.connections?.discord?.accounts)
          ? data.connections.discord.accounts
          : [];
      const discordConns = allAccounts.filter(
        (acc) => acc.platform?.toLowerCase() === 'discord' && acc.status !== 'not_connected'
      );
      setConnections(discordConns);
      setOpenIds((prev) => {
        const validPrev = prev.filter((id) => discordConns.some((c) => c.id === id));
        if (validPrev.length > 0) return validPrev;
        return discordConns.slice(0, 3).map((c) => c.id);
      });
    } catch (err) {
      setConnectionsError(err instanceof Error ? err.message : 'Failed to load Discord connections');
    } finally {
      setConnectionsLoading(false);
    }
  }, [workspaceId]);

  const loadManagedServers = useCallback(async () => {
    if (!workspaceId) return;
    setManagerLoading(true);
    setManagerError(null);
    try {
      const res = await fetch(
        `/api/discord/servers?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      if (!data?.ok) {
        setManagerError(data?.error || 'Failed to load Discord servers.');
        return;
      }
      setManagedServers(Array.isArray(data.servers) ? data.servers : []);
    } catch (err) {
      setManagerError(err instanceof Error ? err.message : 'Network error loading Discord servers.');
    } finally {
      setManagerLoading(false);
    }
  }, [workspaceId]);

  const handleToggleManager = () => {
    const next = !managerOpen;
    setManagerOpen(next);
    if (next) {
      void loadManagedServers();
    }
  };

  const handleAddManagedChannel = async (guildId: string, channelId: string) => {
    if (!workspaceId || managerBusyKey) return;
    setManagerBusyKey(`add:${guildId}:${channelId}`);
    setManagerError(null);
    try {
      const res = await fetch('/api/discord/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, guildId, channelId }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setManagerError(data?.error || 'Failed to add channel.');
        return;
      }
      const addedId: string | undefined = data?.connection?.id;
      await Promise.all([loadConnections(), loadManagedServers()]);
      if (addedId) {
        setOpenIds((prev) => (prev.includes(addedId) ? prev : [...prev, addedId]));
      }
    } catch (err) {
      setManagerError(err instanceof Error ? err.message : 'Network error adding channel.');
    } finally {
      setManagerBusyKey(null);
    }
  };

  const handleRemoveManagedChannel = async (connectionId: string) => {
    if (!workspaceId || managerBusyKey) return;
    setManagerBusyKey(`del:${connectionId}`);
    setManagerError(null);
    try {
      const qs = new URLSearchParams({ workspaceId, connectionId });
      const res = await fetch(`/api/discord/servers?${qs.toString()}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!data?.ok) {
        setManagerError(data?.error || 'Failed to remove channel.');
        return;
      }
      setConfirmRemoveConnId(null);
      setOpenIds((prev) => prev.filter((id) => id !== connectionId));
      await Promise.all([loadConnections(), loadManagedServers()]);
    } catch (err) {
      setManagerError(err instanceof Error ? err.message : 'Network error removing channel.');
    } finally {
      setManagerBusyKey(null);
    }
  };

  const handleOpenManagedChannel = (connectionId: string) => {
    setOpenIds((prev) => (prev.includes(connectionId) ? prev : [...prev, connectionId]));
    setServerFilter('all');
    setManagerOpen(false);
  };

  const fetchStream = useCallback(
    async (connectionId: string, opts?: { before?: string; silent?: boolean }) => {
      if (!workspaceId || !connectionId) return;
      const isLoadMore = Boolean(opts?.before);

      setStreams((prev) => {
        const existing = prev[connectionId] || DEFAULT_STREAM_STATE;
        return {
          ...prev,
          [connectionId]: {
            ...existing,
            loading: !isLoadMore && !opts?.silent,
            loadingMore: isLoadMore,
            error: isLoadMore ? existing.error : null,
          },
        };
      });

      try {
        const qs = new URLSearchParams({
          workspaceId,
          connectionId,
          limit: String(PAGE_LIMIT),
        });
        if (opts?.before) qs.set('before', opts.before);

        const res = await fetch(`/api/discord/messages?${qs.toString()}`, { cache: 'no-store' });
        const data = await res.json();

        if (!data?.ok) {
          setStreams((prev) => {
            const existing = prev[connectionId] || DEFAULT_STREAM_STATE;
            return {
              ...prev,
              [connectionId]: {
                ...existing,
                loading: false,
                loadingMore: false,
                error: data?.error || 'Failed to load channel messages.',
                missingPermissions: Boolean(data?.missingPermissions),
                missingBotToken: Boolean(data?.missingBotToken),
              },
            };
          });
          return;
        }

        const incoming: DiscordStreamMessage[] = Array.isArray(data.messages) ? data.messages : [];
        setStreams((prev) => {
          const existing = prev[connectionId] || DEFAULT_STREAM_STATE;
          let merged = incoming;
          if (isLoadMore) {
            const seen = new Set(existing.messages.map((m) => m.id));
            merged = [...existing.messages, ...incoming.filter((m) => !seen.has(m.id))];
          }
          return {
            ...prev,
            [connectionId]: {
              ...existing,
              loading: false,
              loadingMore: false,
              messages: merged,
              channelType: typeof data.channelType === 'number' ? data.channelType : existing.channelType,
              error: null,
              missingPermissions: false,
              missingBotToken: false,
              hasMore: isLoadMore ? incoming.length >= PAGE_LIMIT : incoming.length >= PAGE_LIMIT,
              fetchedAt: data.fetchedAt || new Date().toISOString(),
            },
          };
        });
      } catch (err) {
        setStreams((prev) => {
          const existing = prev[connectionId] || DEFAULT_STREAM_STATE;
          return {
            ...prev,
            [connectionId]: {
              ...existing,
              loading: false,
              loadingMore: false,
              error: err instanceof Error ? err.message : 'Network error loading Discord stream.',
            },
          };
        });
      }
    },
    [workspaceId]
  );

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  // Initial fetch whenever a stream is opened
  useEffect(() => {
    for (const id of openIds) {
      if (!streams[id]) {
        void fetchStream(id);
      }
    }
  }, [openIds, streams, fetchStream]);

  // Auto-refresh every 15s (pauses when tab is hidden)
  useEffect(() => {
    if (!autoRefresh || openIds.length === 0) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      for (const id of openIdsRef.current) {
        void fetchStream(id, { silent: true });
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, openIds.length, fetchStream]);

  const servers = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of connections) {
      const label = getServerLabel(c);
      if (!map.has(label)) map.set(label, label);
    }
    return Array.from(map.values());
  }, [connections]);

  const visibleConnections = useMemo(
    () =>
      serverFilter === 'all'
        ? connections
        : connections.filter((c) => getServerLabel(c) === serverFilter),
    [connections, serverFilter]
  );

  const openConnections = useMemo(
    () => visibleConnections.filter((c) => openIds.includes(c.id)),
    [visibleConnections, openIds]
  );

  const toggleStream = (id: string) => {
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const refreshAll = () => {
    for (const id of openIds) {
      void fetchStream(id);
    }
  };

  const updateStreamField = (
    id: string,
    patch: Partial<
      Pick<
        StreamState,
        'search' | 'filter' | 'draft' | 'replyTo' | 'sendError' | 'sendMissingPermissions'
      >
    >
  ) => {
    setStreams((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || DEFAULT_STREAM_STATE), ...patch },
    }));
  };

  const handleStartReply = (connectionId: string, message: DiscordStreamMessage) => {
    updateStreamField(connectionId, { replyTo: message, sendError: null, sendMissingPermissions: false });
    window.setTimeout(() => {
      replyInputRefs.current[connectionId]?.focus();
    }, 0);
  };

  const handleSendMessage = async (connectionId: string) => {
    const current = streams[connectionId] || DEFAULT_STREAM_STATE;
    const content = current.draft.trim();
    if (!content || current.sending || !workspaceId) return;

    setStreams((prev) => ({
      ...prev,
      [connectionId]: {
        ...(prev[connectionId] || DEFAULT_STREAM_STATE),
        sending: true,
        sendError: null,
        sendMissingPermissions: false,
      },
    }));

    try {
      const res = await fetch('/api/discord/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          connectionId,
          content,
          ...(current.replyTo ? { replyToMessageId: current.replyTo.id } : {}),
        }),
      });
      const data = await res.json();

      if (!data?.ok) {
        setStreams((prev) => ({
          ...prev,
          [connectionId]: {
            ...(prev[connectionId] || DEFAULT_STREAM_STATE),
            sending: false,
            sendError: data?.error || 'Failed to send message.',
            sendMissingPermissions: Boolean(data?.missingPermissions),
          },
        }));
        return;
      }

      const created: DiscordStreamMessage | undefined = data.message;
      setStreams((prev) => {
        const existing = prev[connectionId] || DEFAULT_STREAM_STATE;
        const nextMessages = created
          ? [created, ...existing.messages.filter((m) => m.id !== created.id)]
          : existing.messages;
        return {
          ...prev,
          [connectionId]: {
            ...existing,
            messages: nextMessages,
            draft: '',
            replyTo: null,
            sending: false,
            sendError: null,
            sendMissingPermissions: false,
            fetchedAt: new Date().toISOString(),
          },
        };
      });
    } catch (err) {
      setStreams((prev) => ({
        ...prev,
        [connectionId]: {
          ...(prev[connectionId] || DEFAULT_STREAM_STATE),
          sending: false,
          sendError: err instanceof Error ? err.message : 'Network error sending message.',
          sendMissingPermissions: false,
        },
      }));
    }
  };

  const handleMessageAction = async (
    connectionId: string,
    messageId: string,
    action: 'pin' | 'unpin' | 'delete' | 'react' | 'unreact',
    emoji?: string
  ) => {
    if (!workspaceId) return;
    const actionKey = `${connectionId}:${messageId}:${action}${emoji ? `:${emoji}` : ''}`;
    if (busyActionKey) return;
    setBusyActionKey(actionKey);
    updateStreamField(connectionId, { sendError: null, sendMissingPermissions: false });

    try {
      const res = await fetch('/api/discord/messages/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          connectionId,
          messageId,
          action,
          ...(emoji ? { emoji } : {}),
        }),
      });
      const data = await res.json();

      if (!data?.ok) {
        updateStreamField(connectionId, {
          sendError: data?.error || `Failed to ${action} message.`,
          sendMissingPermissions: Boolean(data?.missingPermissions),
        });
        return;
      }

      if (action === 'delete') {
        setConfirmDeleteKey(null);
      }
      if (action === 'react' || action === 'unreact') {
        setEmojiPickerKey(null);
      }

      setStreams((prev) => {
        const existing = prev[connectionId] || DEFAULT_STREAM_STATE;
        let nextMessages = existing.messages;
        let nextReplyTo = existing.replyTo;

        if (action === 'pin' || action === 'unpin') {
          nextMessages = existing.messages.map((m) =>
            m.id === messageId ? { ...m, pinned: action === 'pin' } : m
          );
        } else if (action === 'delete') {
          nextMessages = existing.messages.filter((m) => m.id !== messageId);
          if (nextReplyTo?.id === messageId) nextReplyTo = null;
        } else if ((action === 'react' || action === 'unreact') && emoji) {
          nextMessages = existing.messages.map((m) => {
            if (m.id !== messageId) return m;
            const matchIdx = m.reactions.findIndex((rx) => {
              const rxKey = rx.id ? `${rx.name}:${rx.id}` : rx.name || rx.emoji;
              return rxKey === emoji;
            });
            if (action === 'react') {
              if (matchIdx >= 0) {
                const updated = [...m.reactions];
                const cur = updated[matchIdx];
                updated[matchIdx] = { ...cur, me: true, count: cur.me ? cur.count : cur.count + 1 };
                return { ...m, reactions: updated };
              }
              return {
                ...m,
                reactions: [...m.reactions, { emoji, name: emoji, id: null, count: 1, me: true }],
              };
            }
            if (matchIdx >= 0) {
              const cur = m.reactions[matchIdx];
              const nextCount = cur.me ? Math.max(0, cur.count - 1) : cur.count;
              const updated =
                nextCount === 0
                  ? m.reactions.filter((_, idx) => idx !== matchIdx)
                  : m.reactions.map((rx, idx) =>
                      idx === matchIdx ? { ...rx, me: false, count: nextCount } : rx
                    );
              return { ...m, reactions: updated };
            }
            return m;
          });
        }

        return {
          ...prev,
          [connectionId]: {
            ...existing,
            messages: nextMessages,
            replyTo: nextReplyTo,
          },
        };
      });
    } catch (err) {
      updateStreamField(connectionId, {
        sendError: err instanceof Error ? err.message : `Network error performing ${action}.`,
        sendMissingPermissions: false,
      });
    } finally {
      setBusyActionKey(null);
    }
  };

  if (connectionsLoading) {
    return (
      <div style={{ textAlign: 'center', padding: '90px 0' }}>
        <div className="un-spinner" />
        <p style={{ color: '#8B7355', fontSize: 13.5, fontWeight: 600 }}>Loading Discord Streams...</p>
      </div>
    );
  }

  return (
    <div style={{ padding: '0 0 60px' }}>
      {/* ── Editorial Header ── */}
      <div className="un-header" style={{ borderBottom: '1px solid #EBE5D8', background: '#FFFDF9' }}>
        <div className="un-header-max">
          <div className="un-top-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <div
                className="un-logo-jewel"
                style={{ background: 'linear-gradient(135deg, #5865F2, #4752C4)', color: '#FFF' }}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.292a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.06.06 0 0 0-.031-.028ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z" />
                </svg>
              </div>
              <div>
                <div className="un-title un-editorial-font">Discord Streams</div>
                <div className="un-subtitle">Monitor live Discord channels across all your servers in one view</div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 20,
                  background: '#EEF2FF',
                  border: '1px solid #C7D2FE',
                  fontSize: 12,
                  fontWeight: 600,
                  color: '#4338CA',
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: connections.length > 0 ? '#10B981' : '#94A3B8',
                  }}
                />
                {connections.length} {connections.length === 1 ? 'Channel' : 'Channels'}
              </span>

              <button
                type="button"
                onClick={() => setAutoRefresh((v) => !v)}
                className="un-btn un-btn-secondary"
                title={autoRefresh ? 'Auto-Refresh: 15s (click to turn off)' : 'Auto-Refresh: Off (click to enable 15s)'}
                aria-label={autoRefresh ? 'Auto-Refresh: 15s' : 'Auto-Refresh: Off'}
                style={{
                  padding: '6px 10px',
                  fontSize: 12,
                  gap: 5,
                  background: autoRefresh ? '#ECFDF5' : undefined,
                  borderColor: autoRefresh ? '#A7F3D0' : undefined,
                  color: autoRefresh ? '#047857' : undefined,
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{autoRefresh ? '15s' : 'Off'}</span>
              </button>

              <button
                type="button"
                onClick={refreshAll}
                disabled={openIds.length === 0}
                className="un-btn un-btn-secondary"
                title="Refresh All"
                aria-label="Refresh All"
                style={{ padding: '7px', minWidth: 32, height: 32, justifyContent: 'center' }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={handleToggleManager}
                className="un-btn un-btn-secondary"
                style={{
                  padding: '6px 12px',
                  fontSize: 12,
                  background: managerOpen ? '#EEF2FF' : undefined,
                  borderColor: managerOpen ? '#818CF8' : undefined,
                  color: managerOpen ? '#3730A3' : undefined,
                }}
              >
                {managerOpen ? 'Hide Server Manager' : 'Manage Servers & Channels'}
              </button>

              <a
                href={buildConnectUrl()}
                className="un-btn un-btn-primary"
                style={{ padding: '6px 14px', fontSize: 12, textDecoration: 'none' }}
              >
                + Connect Server / Channel
              </a>
            </div>
          </div>

          {/* ── Discord AI Sub-Navigation Tabs ── */}
          {connections.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', paddingTop: 12 }}>
              {(
                [
                  { id: 'streams', label: 'Live Streams' },
                  { id: 'ai', label: 'AI Automation' },
                  { id: 'moderation', label: 'AI Moderation' },
                  { id: 'intelligence', label: 'Community Intelligence' },
                  { id: 'knowledge', label: 'Knowledge Base' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDiscordTab(tab.id)}
                  className="un-btn un-btn-secondary"
                  style={{
                    padding: '6px 12px',
                    fontSize: 12,
                    fontWeight: 700,
                    background: discordTab === tab.id ? '#5865F2' : '#FFFDF9',
                    color: discordTab === tab.id ? '#FFFFFF' : '#6B5744',
                    borderColor: discordTab === tab.id ? '#5865F2' : '#E8DFD0',
                  }}
                >
                  {tab.label}
                </button>
              ))}
              {discordTab !== 'streams' && guildOptions.length > 1 && (
                <UnoolSelect
                  value={activeAiGuild?.guildId || ''}
                  onValueChange={setAiSelectedGuildId}
                  aria-label="Select Discord server"
                  variant="pill"
                  size="sm"
                  align="end"
                  className="ml-auto"
                  options={guildOptions.map((g) => ({ value: g.guildId, label: g.guildName }))}
                />
              )}
            </div>
          )}

          {/* ── Server Filter & Channel Column Toggles ── */}
          {discordTab === 'streams' && connections.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 12 }}>
              {servers.length > 1 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.06em', marginRight: 4 }}>
                    Servers:
                  </span>
                  <button
                    type="button"
                    onClick={() => setServerFilter('all')}
                    className="un-btn un-btn-secondary"
                    style={{
                      padding: '4px 10px',
                      fontSize: 11.5,
                      background: serverFilter === 'all' ? '#3D2B1F' : '#FFFDF9',
                      color: serverFilter === 'all' ? '#FFFDF9' : '#6B5744',
                      borderColor: serverFilter === 'all' ? '#3D2B1F' : '#E8DFD0',
                    }}
                  >
                    All Servers ({connections.length})
                  </button>
                  {servers.map((srv) => (
                    <button
                      key={srv}
                      type="button"
                      onClick={() => setServerFilter(srv)}
                      className="un-btn un-btn-secondary"
                      style={{
                        padding: '4px 10px',
                        fontSize: 11.5,
                        background: serverFilter === srv ? '#3D2B1F' : '#FFFDF9',
                        color: serverFilter === srv ? '#FFFDF9' : '#6B5744',
                        borderColor: serverFilter === srv ? '#3D2B1F' : '#E8DFD0',
                      }}
                    >
                      {srv}
                    </button>
                  ))}
                </div>
              )}

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', textTransform: 'uppercase', letterSpacing: '0.06em', marginRight: 4 }}>
                  Streams:
                </span>
                {visibleConnections.map((conn) => {
                  const isOpen = openIds.includes(conn.id);
                  return (
                    <button
                      key={conn.id}
                      type="button"
                      onClick={() => toggleStream(conn.id)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 16,
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        border: `1px solid ${isOpen ? '#5865F2' : '#E8DFD0'}`,
                        background: isOpen ? '#EEF2FF' : '#FFFDF9',
                        color: isOpen ? '#3730A3' : '#7C6855',
                      }}
                    >
                      {isOpen ? '✓ ' : '+ '}
                      {getChannelLabel(conn)}
                      {servers.length > 1 ? ` · ${getServerLabel(conn)}` : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Body ── */}
      <div style={{ maxWidth: 1440, margin: '24px auto 0', padding: '0 24px' }}>
        {discordTab !== 'streams' ? (
          activeAiGuild ? (
            discordTab === 'ai' ? (
              <DiscordAIAutomationPanel
                key={activeAiGuild.guildId}
                workspaceId={workspaceId}
                guildId={activeAiGuild.guildId}
                guildName={activeAiGuild.guildName}
                availableChannels={activeAiGuild.channels}
              />
            ) : discordTab === 'moderation' ? (
              <DiscordModerationPanel
                key={activeAiGuild.guildId}
                workspaceId={workspaceId}
                guildId={activeAiGuild.guildId}
                availableChannels={activeAiGuild.channels}
              />
            ) : discordTab === 'intelligence' ? (
              <DiscordIntelligencePanel
                key={activeAiGuild.guildId}
                workspaceId={workspaceId}
                guildId={activeAiGuild.guildId}
                availableChannels={activeAiGuild.channels}
              />
            ) : (
              <DiscordKnowledgeBasePanel
                key={activeAiGuild.guildId}
                workspaceId={workspaceId}
                guildId={activeAiGuild.guildId}
                availableChannels={activeAiGuild.channels}
              />
            )
          ) : (
            <div className="un-card" style={{ padding: 32, textAlign: 'center', color: '#8B7355' }}>
              Connect a Discord server first to configure Discord AI.
            </div>
          )
        ) : (
        <>
        {managerOpen && (
          <section
            className="un-card"
            style={{
              marginBottom: 20,
              padding: 16,
              background: '#FFFDF9',
              border: '1px solid #E8DFD0',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                marginBottom: 12,
                paddingBottom: 10,
                borderBottom: '1px solid #F0EAE0',
              }}
            >
              <div>
                <h3 className="un-editorial-font" style={{ fontSize: 18, color: '#3D2B1F', margin: 0 }}>
                  Manage Discord Servers &amp; Channels
                </h3>
                <p style={{ fontSize: 12, color: '#8B7355', margin: '2px 0 0' }}>
                  Add or remove channels across your connected servers. Pinning is supported on lowercase Text &amp; Announcement channels (not Voice channels).
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => void loadManagedServers()}
                  disabled={managerLoading}
                  className="un-btn un-btn-secondary"
                  title={managerLoading ? 'Refreshing list...' : 'Refresh List'}
                  aria-label={managerLoading ? 'Refreshing list' : 'Refresh List'}
                  style={{ padding: '6px', minWidth: 30, height: 30, justifyContent: 'center' }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${managerLoading ? 'animate-spin' : ''}`} />
                </button>
                <a
                  href={buildConnectUrl()}
                  className="un-btn un-btn-primary"
                  style={{ padding: '5px 12px', fontSize: 11.5, textDecoration: 'none' }}
                >
                  + Connect Another Server
                </a>
              </div>
            </div>

            {managerError && (
              <div
                style={{
                  padding: '8px 12px',
                  marginBottom: 12,
                  borderRadius: 8,
                  border: '1px solid #FECACA',
                  background: '#FEF2F2',
                  color: '#B91C1C',
                  fontSize: 12,
                }}
              >
                {managerError}
              </div>
            )}

            {managerLoading && managedServers.length === 0 ? (
              <div style={{ padding: '24px 0', textAlign: 'center', fontSize: 12.5, color: '#8B7355' }}>
                Loading servers and channels...
              </div>
            ) : managedServers.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', fontSize: 12.5, color: '#8B7355' }}>
                No connected Discord servers found yet. Click &ldquo;+ Connect Another Server&rdquo; above to add one.
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
                {managedServers.map((srv) => (
                  <div
                    key={srv.guildId}
                    style={{
                      borderRadius: 10,
                      border: '1px solid #EBE5D8',
                      background: '#FAF6EE',
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      {srv.avatarUrl ? (
                        <img
                          src={srv.avatarUrl}
                          alt={srv.guildName}
                          width={32}
                          height={32}
                          style={{ borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}
                        />
                      ) : (
                        <div
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            background: '#5865F2',
                            color: '#FFF',
                            fontWeight: 800,
                            fontSize: 13,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          {srv.guildName.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 700, fontSize: 13.5, color: '#3D2B1F', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {srv.guildName}
                        </div>
                        <div style={{ fontSize: 11, color: '#8B7355' }}>
                          {srv.connectedCount} connected · {srv.channels.length} total channels
                        </div>
                      </div>
                    </div>

                    {srv.error && (
                      <div
                        style={{
                          padding: '6px 9px',
                          borderRadius: 7,
                          border: `1px solid ${srv.missingPermissions ? '#FDE68A' : '#FECACA'}`,
                          background: srv.missingPermissions ? '#FFFBEB' : '#FEF2F2',
                          color: srv.missingPermissions ? '#92400E' : '#B91C1C',
                          fontSize: 11.5,
                        }}
                      >
                        {srv.error}
                        {srv.missingPermissions && (
                          <>
                            {' '}
                            <a
                              href={buildConnectUrl()}
                              style={{ fontWeight: 700, color: '#92400E', textDecoration: 'underline' }}
                            >
                              Reconnect Discord
                            </a>
                          </>
                        )}
                      </div>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 260, overflowY: 'auto' }}>
                      {srv.channels.map((ch) => {
                        const icon = ch.kind === 'voice' ? '🔊' : ch.kind === 'announcement' ? '📢' : '#';
                        const isAdding = managerBusyKey === `add:${srv.guildId}:${ch.id}`;
                        const isRemoving = Boolean(ch.connectionId && managerBusyKey === `del:${ch.connectionId}`);
                        const isConfirmingRemove = Boolean(ch.connectionId && confirmRemoveConnId === ch.connectionId);

                        return (
                          <div
                            key={ch.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              padding: '6px 9px',
                              borderRadius: 8,
                              background: ch.connected ? '#FFFFFF' : '#FFFDF9',
                              border: `1px solid ${ch.connected ? '#C7D2FE' : '#EFE8DC'}`,
                            }}
                          >
                            <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
                              <span style={{ fontSize: ch.kind === 'text' ? 13 : 12, color: ch.kind === 'text' ? '#8B7355' : undefined, fontWeight: 700 }}>
                                {icon}
                              </span>
                              <span style={{ fontSize: 12.5, fontWeight: ch.connected ? 700 : 500, color: '#3D2B1F', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {ch.name}
                              </span>
                              {ch.kind === 'voice' && (
                                <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1px 5px', borderRadius: 6, background: '#F5EFE6', color: '#8B7355', flexShrink: 0 }}>
                                  Voice
                                </span>
                              )}
                              {ch.kind === 'announcement' && (
                                <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1px 5px', borderRadius: 6, background: '#EEF2FF', color: '#4338CA', flexShrink: 0 }}>
                                  News
                                </span>
                              )}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                              {ch.connected && ch.connectionId ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenManagedChannel(ch.connectionId!)}
                                    style={{
                                      background: '#EEF2FF',
                                      color: '#3730A3',
                                      border: '1px solid #C7D2FE',
                                      borderRadius: 6,
                                      padding: '2px 8px',
                                      fontSize: 11,
                                      fontWeight: 600,
                                      cursor: 'pointer',
                                    }}
                                  >
                                    Open Stream
                                  </button>
                                  {isConfirmingRemove ? (
                                    <>
                                      <button
                                        type="button"
                                        disabled={Boolean(managerBusyKey)}
                                        onClick={() => void handleRemoveManagedChannel(ch.connectionId!)}
                                        style={{
                                          background: '#DC2626',
                                          color: '#FFF',
                                          border: 'none',
                                          borderRadius: 6,
                                          padding: '2px 7px',
                                          fontSize: 10.5,
                                          fontWeight: 700,
                                          cursor: managerBusyKey ? 'wait' : 'pointer',
                                        }}
                                      >
                                        {isRemoving ? '...' : 'Confirm'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmRemoveConnId(null)}
                                        style={{
                                          background: '#F5EFE6',
                                          color: '#6B5744',
                                          border: 'none',
                                          borderRadius: 6,
                                          padding: '2px 6px',
                                          fontSize: 10.5,
                                          fontWeight: 600,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRemoveConnId(ch.connectionId!)}
                                      style={{
                                        background: 'none',
                                        color: '#B91C1C',
                                        border: '1px solid #FECACA',
                                        borderRadius: 6,
                                        padding: '2px 7px',
                                        fontSize: 11,
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                      }}
                                    >
                                      Remove
                                    </button>
                                  )}
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={Boolean(managerBusyKey)}
                                  onClick={() => void handleAddManagedChannel(srv.guildId, ch.id)}
                                  style={{
                                    background: '#FFFDF9',
                                    color: '#3D2B1F',
                                    border: '1px solid #E8DFD0',
                                    borderRadius: 6,
                                    padding: '2px 8px',
                                    fontSize: 11,
                                    fontWeight: 600,
                                    cursor: managerBusyKey ? 'wait' : 'pointer',
                                  }}
                                >
                                  {isAdding ? 'Adding...' : '+ Add Channel'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {connectionsError && (
          <div className="un-card" style={{ borderColor: '#FECACA', background: '#FEF2F2', color: '#B91C1C', padding: 14, marginBottom: 16, fontSize: 13 }}>
            {connectionsError}
          </div>
        )}

        {connections.length === 0 ? (
          <div className="un-card" style={{ textAlign: 'center', padding: '64px 24px' }}>
            <h3 className="un-editorial-font" style={{ fontSize: 22, color: '#3D2B1F', marginBottom: 8 }}>
              No Discord channels connected yet
            </h3>
            <p style={{ color: '#8B7355', fontSize: 13.5, maxWidth: 440, margin: '0 auto 22px' }}>
              Connect your Discord server and pick a channel to monitor live messages, pinned announcements, attachments, and reactions right inside Unool.
            </p>
            <a
              href={buildConnectUrl()}
              className="un-btn un-btn-primary"
              style={{ textDecoration: 'none', padding: '10px 20px' }}
            >
              Connect Discord Server
            </a>
          </div>
        ) : openConnections.length === 0 ? (
          <div className="un-card" style={{ textAlign: 'center', padding: '48px 24px' }}>
            <p style={{ color: '#8B7355', fontSize: 14 }}>
              Select one or more channel chips above to open live Discord stream columns.
            </p>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              gap: 16,
              overflowX: 'auto',
              paddingBottom: 16,
              alignItems: 'flex-start',
            }}
          >
            {openConnections.map((conn) => {
              const st = streams[conn.id] || DEFAULT_STREAM_STATE;
              const effectiveChannelType = st.channelType ?? conn.channelType ?? null;
              const isVoiceChannel = effectiveChannelType === 2;
              const effectiveConn: DiscordConnection =
                effectiveChannelType !== null && conn.channelType !== effectiveChannelType
                  ? { ...conn, channelType: effectiveChannelType }
                  : conn;
              const q = st.search.trim().toLowerCase();
              const filteredMessages = st.messages.filter((m) => {
                if (st.filter === 'pinned' && !m.pinned) return false;
                if (st.filter === 'media' && m.attachments.length === 0 && m.embeds.length === 0) return false;
                if (q) {
                  const hay = `${m.content} ${m.author.displayName} ${m.author.username}`.toLowerCase();
                  if (!hay.includes(q)) return false;
                }
                return true;
              });
              const oldestId = st.messages.length > 0 ? st.messages[st.messages.length - 1].id : undefined;

              return (
                <section
                  key={conn.id}
                  className="un-card"
                  style={{
                    flex: '1 0 360px',
                    maxWidth: openConnections.length === 1 ? 820 : 460,
                    minWidth: 340,
                    display: 'flex',
                    flexDirection: 'column',
                    maxHeight: 'calc(100vh - 240px)',
                    padding: 0,
                    overflow: 'hidden',
                    background: '#FFFDF9',
                  }}
                >
                  {/* Column Header */}
                  <div
                    style={{
                      padding: '12px 14px',
                      borderBottom: '1px solid #EBE5D8',
                      background: '#FAF6EE',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 700, fontSize: 14, color: '#3D2B1F', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {getChannelLabel(effectiveConn)}
                        </span>
                        {isVoiceChannel && (
                          <span
                            title="Discord does not allow pinning messages in Voice channels"
                            style={{ fontSize: 9.5, fontWeight: 700, background: '#F5EFE6', color: '#8B7355', border: '1px solid #E8DFD0', padding: '1px 6px', borderRadius: 8, flexShrink: 0 }}
                          >
                            🔊 Voice
                          </span>
                        )}
                        <span style={{ fontSize: 10.5, fontWeight: 700, background: '#EEF2FF', color: '#4338CA', border: '1px solid #C7D2FE', padding: '1px 6px', borderRadius: 10 }}>
                          {filteredMessages.length}
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#8B7355', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {getServerLabel(conn)}
                        {st.fetchedAt ? ` · Updated ${formatRelativeTime(st.fetchedAt)}` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => void fetchStream(conn.id)}
                        disabled={st.loading}
                        className="un-btn un-btn-secondary"
                        style={{ padding: '5px', minWidth: 26, height: 26, justifyContent: 'center' }}
                        title="Refresh channel"
                        aria-label="Refresh channel"
                      >
                        <RefreshCw className={`h-3 w-3 ${st.loading ? 'animate-spin' : ''}`} />
                      </button>
                      {conn.channelUrl && (
                        <a
                          href={conn.channelUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="un-btn un-btn-secondary"
                          style={{ padding: '4px 8px', fontSize: 11, textDecoration: 'none' }}
                          title="Open in Discord"
                        >
                          ↗
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Filter Bar */}
                  <div
                    style={{
                      padding: '8px 12px',
                      borderBottom: '1px solid #F0EAE0',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      background: '#FFFDF9',
                    }}
                  >
                    <input
                      type="text"
                      value={st.search}
                      onChange={(e) => updateStreamField(conn.id, { search: e.target.value })}
                      placeholder="Search messages or authors..."
                      style={{
                        width: '100%',
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid #E8DFD0',
                        fontSize: 12,
                        color: '#3D2B1F',
                        background: '#FDFBF7',
                        outline: 'none',
                      }}
                    />
                    <div style={{ display: 'flex', gap: 5 }}>
                      {(['all', 'pinned', 'media'] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => updateStreamField(conn.id, { filter: f })}
                          style={{
                            padding: '2px 9px',
                            borderRadius: 12,
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textTransform: 'capitalize',
                            border: `1px solid ${st.filter === f ? '#3D2B1F' : '#E8DFD0'}`,
                            background: st.filter === f ? '#3D2B1F' : '#FFFDF9',
                            color: st.filter === f ? '#FFFDF9' : '#7C6855',
                          }}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Messages Feed */}
                  <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {st.error && (
                      <div
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          border: `1px solid ${st.missingPermissions ? '#FDE68A' : '#FECACA'}`,
                          background: st.missingPermissions ? '#FFFBEB' : '#FEF2F2',
                          color: st.missingPermissions ? '#92400E' : '#B91C1C',
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ fontWeight: 700, marginBottom: 4 }}>
                          {st.missingPermissions
                            ? 'Updated Discord Permissions Needed'
                            : st.missingBotToken
                              ? 'Discord Bot Token Not Configured'
                              : 'Could Not Load Messages'}
                        </div>
                        <div style={{ marginBottom: st.missingPermissions ? 10 : 0 }}>{st.error}</div>
                        {st.missingPermissions && (
                          <a
                            href={buildConnectUrl(conn.id)}
                            className="un-btn un-btn-primary"
                            style={{ padding: '5px 12px', fontSize: 11.5, textDecoration: 'none', display: 'inline-block' }}
                          >
                            Reconnect Discord
                          </a>
                        )}
                      </div>
                    )}

                    {st.loading && st.messages.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '32px 0', color: '#8B7355', fontSize: 12.5 }}>
                        Loading messages...
                      </div>
                    ) : !st.error && filteredMessages.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '32px 12px', color: '#A69279', fontSize: 12.5 }}>
                        {st.messages.length === 0
                          ? 'No messages in this channel yet.'
                          : 'No messages match your filter.'}
                      </div>
                    ) : (
                      filteredMessages.map((msg) => (
                        <article
                          key={msg.id}
                          style={{
                            padding: 10,
                            borderRadius: 10,
                            border: '1px solid #EFE8DC',
                            background: msg.pinned ? '#FFFDF2' : '#FFFFFF',
                          }}
                        >
                          {/* Referenced reply preview */}
                          {msg.referencedMessage && (
                            <div
                              style={{
                                fontSize: 11,
                                color: '#7C6855',
                                borderLeft: '2px solid #C7D2FE',
                                paddingLeft: 8,
                                marginBottom: 6,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              Replying to <strong>{msg.referencedMessage.authorName}</strong>:{' '}
                              {msg.referencedMessage.content || '(attachment/embed)'}
                            </div>
                          )}

                          {/* Author Header */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                            <img
                              src={msg.author.avatarUrl}
                              alt={msg.author.displayName}
                              width={28}
                              height={28}
                              style={{ borderRadius: '50%', flexShrink: 0, objectFit: 'cover' }}
                            />
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 700, fontSize: 12.5, color: '#3D2B1F' }}>
                                  {msg.author.displayName}
                                </span>
                                {msg.author.isBot && (
                                  <span style={{ fontSize: 9.5, fontWeight: 800, background: '#5865F2', color: '#FFF', padding: '1px 5px', borderRadius: 4 }}>
                                    APP
                                  </span>
                                )}
                                {msg.pinned && (
                                  <span style={{ fontSize: 9.5, fontWeight: 700, background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', padding: '1px 5px', borderRadius: 6 }}>
                                    Pinned
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: 10.5, color: '#A69279' }}>
                                {formatRelativeTime(msg.timestamp)}
                                {msg.editedTimestamp ? ' (edited)' : ''}
                              </div>
                            </div>
                            {msg.jumpUrl && (
                              <a
                                href={msg.jumpUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ fontSize: 11, color: '#5865F2', textDecoration: 'none', flexShrink: 0 }}
                                title="Jump to message in Discord"
                              >
                                ↗
                              </a>
                            )}
                          </div>

                          {/* Content or clean system message label */}
                          {(() => {
                            const sysText = getSystemMessageText(msg);
                            if (sysText) {
                              return (
                                <div style={{ fontSize: 12, fontStyle: 'italic', color: '#7C6855', marginTop: 4 }}>
                                  {sysText}
                                </div>
                              );
                            }
                            return msg.content ? (
                              <div style={{ fontSize: 12.5, color: '#3D2B1F', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.45, marginTop: 4 }}>
                                {msg.content}
                              </div>
                            ) : null;
                          })()}

                          {/* Attachments */}
                          {msg.attachments.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                              {msg.attachments.map((att) =>
                                att.kind === 'image' ? (
                                  <a key={att.id || att.url} href={att.url} target="_blank" rel="noopener noreferrer">
                                    <img
                                      src={att.url}
                                      alt={att.filename}
                                      style={{ maxWidth: '100%', maxHeight: 220, borderRadius: 8, border: '1px solid #EFE8DC', display: 'block' }}
                                    />
                                  </a>
                                ) : att.kind === 'video' ? (
                                  <video
                                    key={att.id || att.url}
                                    src={att.url}
                                    controls
                                    style={{ maxWidth: '100%', maxHeight: 220, borderRadius: 8, border: '1px solid #EFE8DC' }}
                                  />
                                ) : (
                                  <a
                                    key={att.id || att.url}
                                    href={att.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ fontSize: 11.5, color: '#4338CA', textDecoration: 'underline' }}
                                  >
                                    📎 {att.filename}
                                  </a>
                                )
                              )}
                            </div>
                          )}

                          {/* Embeds */}
                          {msg.embeds.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                              {msg.embeds.map((em, idx) => (
                                <div
                                  key={idx}
                                  style={{
                                    padding: '8px 10px',
                                    borderRadius: 6,
                                    background: '#FAF6EE',
                                    borderLeft: `3px solid ${hexColor(em.color) || '#5865F2'}`,
                                    fontSize: 11.5,
                                  }}
                                >
                                  {em.title && (
                                    <div style={{ fontWeight: 700, color: '#3D2B1F', marginBottom: 2 }}>
                                      {em.url ? (
                                        <a href={em.url} target="_blank" rel="noopener noreferrer" style={{ color: '#4338CA', textDecoration: 'none' }}>
                                          {em.title}
                                        </a>
                                      ) : (
                                        em.title
                                      )}
                                    </div>
                                  )}
                                  {em.description && (
                                    <div style={{ color: '#6B5744', whiteSpace: 'pre-wrap' }}>{em.description}</div>
                                  )}
                                  {em.imageUrl && (
                                    <img src={em.imageUrl} alt={em.title || 'Embed'} style={{ maxWidth: '100%', maxHeight: 160, borderRadius: 6, marginTop: 6 }} />
                                  )}
                                  {em.footerText && (
                                    <div style={{ fontSize: 10, color: '#A69279', marginTop: 4 }}>{em.footerText}</div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Reactions (clickable to toggle) */}
                          {msg.reactions.length > 0 && (
                            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 8 }}>
                              {msg.reactions.map((rx, idx) => {
                                const rxApiEmoji = rx.id ? `${rx.name}:${rx.id}` : rx.name || rx.emoji;
                                return (
                                  <button
                                    key={`${rxApiEmoji}-${idx}`}
                                    type="button"
                                    disabled={Boolean(busyActionKey)}
                                    onClick={() =>
                                      void handleMessageAction(
                                        conn.id,
                                        msg.id,
                                        rx.me ? 'unreact' : 'react',
                                        rxApiEmoji
                                      )
                                    }
                                    title={rx.me ? 'Remove your reaction' : 'Add this reaction'}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4,
                                      padding: '2px 7px',
                                      borderRadius: 10,
                                      fontSize: 11,
                                      fontWeight: 600,
                                      background: rx.me ? '#EEF2FF' : '#FAF6EE',
                                      border: `1px solid ${rx.me ? '#818CF8' : '#E8DFD0'}`,
                                      color: '#3D2B1F',
                                      cursor: busyActionKey ? 'wait' : 'pointer',
                                    }}
                                  >
                                    <span>{rx.emoji}</span>
                                    <span>{rx.count}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* Message Actions */}
                          {(() => {
                            const msgKey = `${conn.id}:${msg.id}`;
                            const isPickerOpen = emojiPickerKey === msgKey;
                            const isConfirmingDelete = confirmDeleteKey === msgKey;
                            const isMsgBusy = Boolean(busyActionKey?.startsWith(`${msgKey}:`));
                            const canReplyAndPin = isStandardMessage(msg);
                            return (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8, paddingTop: 6, borderTop: '1px solid #F5EFE6' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  {canReplyAndPin && (
                                    <button
                                      type="button"
                                      onClick={() => handleStartReply(conn.id, msg)}
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        padding: '2px 6px',
                                        borderRadius: 6,
                                        fontSize: 11,
                                        fontWeight: 600,
                                        color: '#4338CA',
                                        cursor: 'pointer',
                                      }}
                                    >
                                      ↩ Reply
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    disabled={isMsgBusy}
                                    onClick={() => setEmojiPickerKey(isPickerOpen ? null : msgKey)}
                                    style={{
                                      background: isPickerOpen ? '#EEF2FF' : 'none',
                                      border: 'none',
                                      padding: '2px 6px',
                                      borderRadius: 6,
                                      fontSize: 11,
                                      fontWeight: 600,
                                      color: '#6B5744',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    😊 React
                                  </button>

                                  {canReplyAndPin && !isVoiceChannel && (
                                    <button
                                      type="button"
                                      disabled={Boolean(busyActionKey)}
                                      onClick={() =>
                                        void handleMessageAction(
                                          conn.id,
                                          msg.id,
                                          msg.pinned ? 'unpin' : 'pin'
                                        )
                                      }
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        padding: '2px 6px',
                                        borderRadius: 6,
                                        fontSize: 11,
                                        fontWeight: 600,
                                        color: msg.pinned ? '#B45309' : '#6B5744',
                                        cursor: busyActionKey ? 'wait' : 'pointer',
                                      }}
                                    >
                                      {msg.pinned ? '📌 Unpin' : '📌 Pin'}
                                    </button>
                                  )}

                                  {isConfirmingDelete ? (
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
                                      <button
                                        type="button"
                                        disabled={Boolean(busyActionKey)}
                                        onClick={() => void handleMessageAction(conn.id, msg.id, 'delete')}
                                        style={{
                                          background: '#DC2626',
                                          color: '#FFF',
                                          border: 'none',
                                          padding: '2px 7px',
                                          borderRadius: 6,
                                          fontSize: 10.5,
                                          fontWeight: 700,
                                          cursor: busyActionKey ? 'wait' : 'pointer',
                                        }}
                                      >
                                        Confirm
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteKey(null)}
                                        style={{
                                          background: '#F5EFE6',
                                          color: '#6B5744',
                                          border: 'none',
                                          padding: '2px 7px',
                                          borderRadius: 6,
                                          fontSize: 10.5,
                                          fontWeight: 600,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        Cancel
                                      </button>
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteKey(msgKey)}
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        padding: '2px 6px',
                                        borderRadius: 6,
                                        fontSize: 11,
                                        fontWeight: 600,
                                        color: '#B91C1C',
                                        cursor: 'pointer',
                                        marginLeft: 'auto',
                                      }}
                                    >
                                      Delete
                                    </button>
                                  )}
                                </div>

                                {isPickerOpen && (
                                  <div
                                    style={{
                                      display: 'flex',
                                      gap: 4,
                                      flexWrap: 'wrap',
                                      padding: '5px 6px',
                                      borderRadius: 8,
                                      background: '#FAF6EE',
                                      border: '1px solid #E8DFD0',
                                    }}
                                  >
                                    {QUICK_EMOJIS.map((em) => {
                                      const existingRx = msg.reactions.find((r) => (r.name || r.emoji) === em);
                                      return (
                                        <button
                                          key={em}
                                          type="button"
                                          disabled={Boolean(busyActionKey)}
                                          onClick={() =>
                                            void handleMessageAction(
                                              conn.id,
                                              msg.id,
                                              existingRx?.me ? 'unreact' : 'react',
                                              em
                                            )
                                          }
                                          style={{
                                            width: 28,
                                            height: 28,
                                            borderRadius: 6,
                                            border: `1px solid ${existingRx?.me ? '#818CF8' : 'transparent'}`,
                                            background: existingRx?.me ? '#EEF2FF' : '#FFFDF9',
                                            cursor: busyActionKey ? 'wait' : 'pointer',
                                            fontSize: 14,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                          }}
                                        >
                                          {em}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </article>
                      ))
                    )}

                    {/* Pagination */}
                    {st.hasMore && oldestId && !st.error && (
                      <button
                        type="button"
                        onClick={() => void fetchStream(conn.id, { before: oldestId })}
                        disabled={st.loadingMore}
                        className="un-btn un-btn-secondary"
                        style={{ width: '100%', fontSize: 12, padding: '7px 12px', marginTop: 4 }}
                      >
                        {st.loadingMore ? 'Loading older messages...' : 'Load Older Messages'}
                      </button>
                    )}
                  </div>

                  {/* Sticky Composer Footer */}
                  <div
                    style={{
                      padding: '10px 12px',
                      borderTop: '1px solid #EBE5D8',
                      background: '#FAF6EE',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    {st.replyTo && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '5px 8px',
                          borderRadius: 6,
                          background: '#EEF2FF',
                          borderLeft: '3px solid #5865F2',
                          fontSize: 11,
                          color: '#3730A3',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          Replying to <strong>{st.replyTo.author.displayName}</strong>:{' '}
                          {st.replyTo.content || '(attachment/embed)'}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateStreamField(conn.id, { replyTo: null })}
                          aria-label="Cancel reply"
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#4338CA',
                            fontWeight: 700,
                            cursor: 'pointer',
                            fontSize: 12,
                            padding: '0 4px',
                            flexShrink: 0,
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    )}

                    {st.sendError && (
                      <div
                        style={{
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: `1px solid ${st.sendMissingPermissions ? '#FDE68A' : '#FECACA'}`,
                          background: st.sendMissingPermissions ? '#FFFBEB' : '#FEF2F2',
                          color: st.sendMissingPermissions ? '#92400E' : '#B91C1C',
                          fontSize: 11.5,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>{st.sendError}</span>
                        {st.sendMissingPermissions && (
                          <a
                            href={buildConnectUrl(conn.id)}
                            style={{ fontWeight: 700, color: '#92400E', textDecoration: 'underline' }}
                          >
                            Reconnect Discord
                          </a>
                        )}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                      <textarea
                        ref={(el) => {
                          replyInputRefs.current[conn.id] = el;
                        }}
                        rows={1}
                        maxLength={2000}
                        value={st.draft}
                        onChange={(e) => updateStreamField(conn.id, { draft: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void handleSendMessage(conn.id);
                          }
                        }}
                        placeholder={
                          st.replyTo
                            ? `Reply to ${st.replyTo.author.displayName}...`
                            : `Message ${getChannelLabel(effectiveConn)}...`
                        }
                        disabled={st.sending}
                        style={{
                          flex: 1,
                          resize: 'none',
                          minHeight: 34,
                          maxHeight: 96,
                          padding: '7px 10px',
                          borderRadius: 8,
                          border: '1px solid #E8DFD0',
                          fontSize: 12.5,
                          color: '#3D2B1F',
                          background: '#FFFDF9',
                          outline: 'none',
                          fontFamily: 'inherit',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => void handleSendMessage(conn.id)}
                        disabled={st.sending || !st.draft.trim()}
                        className="un-btn un-btn-primary"
                        style={{ padding: '7px 12px', fontSize: 12, flexShrink: 0 }}
                      >
                        {st.sending ? '...' : st.replyTo ? 'Reply' : 'Send'}
                      </button>
                    </div>
                    {st.draft.length > 1500 && (
                      <div style={{ fontSize: 10.5, color: st.draft.length >= 1950 ? '#B91C1C' : '#8B7355', textAlign: 'right' }}>
                        {st.draft.length} / 2000
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
}
