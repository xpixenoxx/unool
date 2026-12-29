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
});
