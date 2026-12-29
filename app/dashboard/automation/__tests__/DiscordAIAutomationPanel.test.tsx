import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import DiscordAIAutomationPanel from '../DiscordAIAutomationPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeServerConfig(guildId: string, guildName: string, communityName: string) {
  return {
    guild_id: guildId,
    guild_name: guildName,
    enabled: true,
    operating_mode: 'suggestion',
    confidence_threshold: 0.72,
    low_confidence_behavior: 'clarify',
    human_takeover_minutes: 30,
    community_name: communityName,
    community_category: 'General',
    response_language: 'English',
    communication_style: 'balanced',
    response_length: 'short',
    tone: 'helpful and friendly',
    community_purpose: '',
    allowed_content: '',
    restricted_content: '',
    auto_reply_enabled: true,
    contextual_replies_enabled: true,
    faq_automation_enabled: true,
    moderation_enabled: true,
    conversation_summaries_enabled: true,
    unanswered_detection_enabled: true,
    community_assistant_enabled: true,
    onboarding_enabled: false,
    moderator_assistant_enabled: true,
    unanswered_wait_minutes: 30,
    context_window_messages: 12,
    max_replies_per_hour_server: 30,
    max_replies_per_hour_channel: 12,
    welcome_channel_id: null,
    welcome_message_template: '',
    recommended_channels: [],
    onboarding_links: [],
  };
}

function getCommunityNameInput(container: HTMLElement): HTMLInputElement | null {
  const labels = Array.from(container.querySelectorAll('.un-label'));
  const target = labels.find((el) => el.textContent?.trim() === 'Community Name');
  return (target?.parentElement?.querySelector('input') as HTMLInputElement | null) ?? null;
}

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('DiscordAIAutomationPanel server switching', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('ignores slow late responses from the previous guild and displays the active guild community name', async () => {
    const twihaCfgDeferred = createDeferred<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.includes('/api/discord/ai/config') && input.includes('guildId=guild-twiha')) {
          return twihaCfgDeferred.promise;
        }
        if (input.includes('/api/discord/ai/config') && input.includes('guildId=guild-usha')) {
          return new Response(
            JSON.stringify({
              ok: true,
              serverConfig: makeServerConfig('guild-usha', "Usha's server", "Usha's server"),
              channelConfigs: [],
              optOuts: [],
              health: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true, responses: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-twiha"
          guildName="Twiha's server"
          availableChannels={[]}
        />
      );
    });

    // Switch to Usha's server before Twiha's slow response resolves
    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-usha"
          guildName="Usha's server"
          availableChannels={[]}
        />
      );
    });

    expect(getCommunityNameInput(container)?.value).toBe("Usha's server");

    // Late Twiha response resolves — must be ignored
    await act(async () => {
      twihaCfgDeferred.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            serverConfig: makeServerConfig('guild-twiha', "Twiha's server", "Twiha's server"),
            channelConfigs: [],
            optOuts: [],
            health: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    });

    expect(getCommunityNameInput(container)?.value).toBe("Usha's server");

    await act(async () => {
      root.unmount();
    });
  });

  it('clears the previous guild config and shows error + Retry when the newly selected guild fetch fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.includes('/api/discord/ai/config') && input.includes('guildId=guild-twiha')) {
          return new Response(
            JSON.stringify({
              ok: true,
              serverConfig: makeServerConfig('guild-twiha', "Twiha's server", "Twiha's server"),
              channelConfigs: [],
              optOuts: [],
              health: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (input.includes('/api/discord/ai/config') && input.includes('guildId=guild-usha')) {
          return new Response(
            JSON.stringify({ ok: false, error: 'Guild config unavailable' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true, responses: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-twiha"
          guildName="Twiha's server"
          availableChannels={[]}
        />
      );
    });

    expect(getCommunityNameInput(container)?.value).toBe("Twiha's server");

    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-usha"
          guildName="Usha's server"
          availableChannels={[]}
        />
      );
    });

    expect(getCommunityNameInput(container)).toBeNull();
    expect(container.textContent).toContain('Guild config unavailable');
    expect(container.textContent).toContain('Retry');

    await act(async () => {
      root.unmount();
    });
  });

  it('always renders Pending AI Reply Suggestions card when empty and displays Recent AI Activity logs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.includes('/api/discord/ai/config')) {
          return new Response(
            JSON.stringify({
              ok: true,
              serverConfig: makeServerConfig('guild-usha', "Usha's server", "Usha's server"),
              channelConfigs: [],
              optOuts: [],
              recentLogs: [
                {
                  id: 'log-1',
                  author_username: 'Chetna',
                  message_excerpt: 'hey ,whats up?',
                  processing_status: 'skipped',
                  skip_reason: 'not_a_question_or_automation_eligible',
                  created_at: new Date().toISOString(),
                },
              ],
              health: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true, responses: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-usha"
          guildName="Usha's server"
          availableChannels={[]}
        />
      );
    });

    expect(container.textContent).toContain('Pending AI Reply Suggestions (0)');
    expect(container.textContent).toContain('Refresh');
    expect(container.textContent).toContain('Recent AI Activity (1)');
    expect(container.textContent).toContain('@Chetna');
    expect(container.textContent).toContain('hey ,whats up?');
    expect(container.textContent).toContain('not a question or automation eligible');

    await act(async () => {
      root.unmount();
    });
  });

  it('shows inline Recommended Reply and Approve/Edit/Reject buttons in Recent AI Activity for matching pending response', async () => {
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes('/api/discord/ai/config')) {
        return new Response(
          JSON.stringify({
            ok: true,
            serverConfig: makeServerConfig('guild-usha', "Usha's server", "Usha's server"),
            channelConfigs: [],
            optOuts: [],
            recentLogs: [
              {
                id: 'log-pending',
                discord_message_id: 'msg-123',
                author_username: 'chetna0606',
                detected_intent: 'question',
                message_excerpt: 'What are the rules for this server?',
                processing_status: 'processed',
                selected_action: 'pending',
                created_at: new Date().toISOString(),
              },
            ],
            health: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (input.includes('/api/discord/ai/responses') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            ok: true,
            responses: [
              {
                id: 'resp-123',
                discord_message_id: 'msg-123',
                author_username: 'chetna0606',
                original_message: 'What are the rules for this server?',
                generated_response: 'Be respectful and avoid spam or phishing links.',
                response_type: 'auto_reply',
                confidence: 0.84,
                approval_status: 'pending',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (input.includes('/api/discord/ai/responses') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, status: 'approved_published' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (input.includes('/api/discord/ai/moderation')) {
        return new Response(JSON.stringify({ ok: true, events: [], stats: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-usha"
          guildName="Usha's server"
          availableChannels={[]}
        />
      );
    });

    const activityHeading = Array.from(container.querySelectorAll('div')).find((el) =>
      el.textContent?.trim() === 'Recent AI Activity (1)'
    );
    const activityCard = activityHeading?.parentElement;
    expect(activityCard).toBeTruthy();
    expect(activityCard?.textContent).toContain('Recommended Reply');
    expect(activityCard?.textContent).toContain('Be respectful and avoid spam or phishing links.');
    expect(activityCard?.textContent).toContain('84%');
    expect(activityCard?.textContent).toContain('Approve & Send');
    expect(activityCard?.textContent).toContain('Edit');
    expect(activityCard?.textContent).toContain('Reject');

    const approveBtn = Array.from(activityCard?.querySelectorAll('button') || []).find(
      (b) => b.textContent?.trim() === 'Approve & Send'
    ) as HTMLButtonElement;
    expect(approveBtn).toBeTruthy();

    await act(async () => {
      approveBtn.click();
    });

    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('/api/discord/ai/responses') && init?.method === 'POST'
    );
    expect(postCall).toBeTruthy();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      workspaceId: 'ws-1',
      guildId: 'guild-usha',
      responseId: 'resp-123',
      action: 'approve',
    });

    await act(async () => {
      root.unmount();
    });
  });

  it('renders Approved & Sent status label for approved_published logs in Recent AI Activity', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.includes('/api/discord/ai/config')) {
          return new Response(
            JSON.stringify({
              ok: true,
              serverConfig: makeServerConfig('guild-usha', "Usha's server", "Usha's server"),
              channelConfigs: [],
              optOuts: [],
              recentLogs: [
                {
                  id: 'log-approved',
                  discord_message_id: 'msg-999',
                  author_username: 'chetna0606',
                  detected_intent: 'question',
                  message_excerpt: 'What are the rules for this server?',
                  processing_status: 'processed',
                  selected_action: 'approved_published',
                  created_at: new Date().toISOString(),
                },
              ],
              health: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true, responses: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-usha"
          guildName="Usha's server"
          availableChannels={[]}
        />
      );
    });

    expect(container.textContent).toContain('Approved & Sent');
    await act(async () => {
      root.unmount();
    });
  });

  it('separates moderation_flagged and moderation_auto_deleted into Flagged & Auto-Blocked Review with Unblock & Reply only on flagged items', async () => {
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes('/api/discord/ai/config')) {
        return new Response(
          JSON.stringify({
            ok: true,
            serverConfig: makeServerConfig('guild-usha', "Usha's server", "Usha's server"),
            channelConfigs: [],
            optOuts: [],
            recentLogs: [
              {
                id: 'log-flag',
                discord_message_id: 'msg-flag-1',
                author_username: 'chetna0606',
                detected_intent: 'spam',
                message_excerpt: 'claim your free claude pro here : https://unool.co',
                processing_status: 'processed',
                selected_action: 'moderation_flagged',
                created_at: new Date().toISOString(),
              },
              {
                id: 'log-del',
                discord_message_id: 'msg-del-1',
                author_username: 'chetna0606',
                detected_intent: 'spam',
                message_excerpt: 'Claim your free Discord Nitro here! https://sasa.com',
                processing_status: 'processed',
                selected_action: 'moderation_auto_deleted',
                created_at: new Date().toISOString(),
              },
              {
                id: 'log-ok',
                discord_message_id: 'msg-ok-1',
                author_username: 'chetna0606',
                detected_intent: 'question',
                message_excerpt: 'Can someone explain Python vs Java?',
                processing_status: 'processed',
                selected_action: 'auto_published',
                created_at: new Date().toISOString(),
              },
            ],
            health: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (input.includes('/api/discord/ai/moderation') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            ok: true,
            events: [
              {
                id: 'ev-flag-1',
                channel_id: 'ch-1',
                discord_message_id: 'msg-flag-1',
                author_username: 'chetna0606',
                original_message: 'claim your free claude pro here : https://unool.co',
                violation_category: 'unwanted_self_promotion',
                severity: 'medium',
                matched_rule: 'No promotional links',
                ai_explanation: 'Contains a promotional link requiring review.',
                suggested_action: 'flag_for_review',
                review_status: 'pending',
              },
              {
                id: 'ev-del-1',
                channel_id: 'ch-1',
                discord_message_id: 'msg-del-1',
                author_username: 'chetna0606',
                original_message: 'Claim your free Discord Nitro here! https://sasa.com',
                violation_category: 'scam_attempt',
                severity: 'critical',
                matched_rule: 'No scams or phishing',
                ai_explanation: 'Message matches high-confidence scam/airdrop/phishing language.',
                suggested_action: 'auto_deleted',
                review_status: 'approved_deleted',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (input.includes('/api/discord/ai/moderation') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, deleted: false, replied: true, publishedMessageId: 'r-1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, responses: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <DiscordAIAutomationPanel
          workspaceId="ws-1"
          guildId="guild-usha"
          guildName="Usha's server"
          availableChannels={[{ id: 'ch-1', name: 'general' }]}
        />
      );
    });

    // Recent AI Activity excludes moderation items
    expect(container.textContent).toContain('Recent AI Activity (1)');
    expect(container.textContent).toContain('Can someone explain Python vs Java?');

    // Dedicated review card shows both flagged and auto-deleted items with reasons
    expect(container.textContent).toContain('Flagged & Auto-Blocked Review (2)');
    expect(container.textContent).toContain('Contains a promotional link requiring review.');
    expect(container.textContent).toContain('Message matches high-confidence scam/airdrop/phishing language.');

    // Exactly one Unblock & Reply button (only on the flagged item, NOT on auto-deleted)
    const unblockReplyButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Unblock & Reply'
    );
    expect(unblockReplyButtons).toHaveLength(1);

    await act(async () => {
      (unblockReplyButtons[0] as HTMLButtonElement).click();
    });

    const textarea = container.querySelector('textarea[placeholder*="flagged Discord message"]') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, 'Verified safe — thanks for sharing!');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const sendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Send Reply & Unblock'
    ) as HTMLButtonElement;
    expect(sendBtn).toBeTruthy();

    await act(async () => {
      sendBtn.click();
    });

    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('/api/discord/ai/moderation') && init?.method === 'POST'
    );
    expect(postCall).toBeTruthy();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      workspaceId: 'ws-1',
      guildId: 'guild-usha',
      eventId: 'ev-flag-1',
      action: 'unblock_and_reply',
      replyText: 'Verified safe — thanks for sharing!',
    });

    await act(async () => {
      root.unmount();
    });
  });
});
