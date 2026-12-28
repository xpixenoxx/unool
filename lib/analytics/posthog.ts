/**
 * Lightweight zero-dependency PostHog funnel telemetry helper.
 * Cleanly no-ops when NEXT_PUBLIC_POSTHOG_KEY is unset.
 */

export type FunnelEventName =
  | 'landing_demo_interacted'
  | 'signup_completed'
  | 'ig_oauth_connected'
  | 'intent_lab_previewed'
  | 'trial_99_started'
  | 'paid_autopay_activated'
  | 'comment_promotional_classified'
  | 'comment_promotional_reply_sent';

function resolvePostHogKey(): string | null {
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

function resolvePostHogHost(): string {
  const raw = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || 'https://us.i.posthog.com';
  return raw.replace(/\/+$/, '');
}

function getClientDistinctId(): string {
  if (typeof window === 'undefined') return 'anonymous';
  try {
    const existing = window.localStorage.getItem('unool_ph_distinct_id');
    if (existing) return existing;
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `anon_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem('unool_ph_distinct_id', created);
    return created;
  } catch {
    return 'anonymous';
  }
}

export function trackFunnelEvent(
  event: FunnelEventName,
  properties: Record<string, string | number | boolean | undefined> = {},
  distinctId?: string
): void {
  const apiKey = resolvePostHogKey();
  if (!apiKey || typeof window === 'undefined') return;

  const payload = JSON.stringify({
    api_key: apiKey,
    event,
    distinct_id: distinctId || getClientDistinctId(),
    properties: {
      ...properties,
      $current_url: window.location.href,
      source: 'unool_web',
    },
    timestamp: new Date().toISOString(),
  });

  const endpoint = `${resolvePostHogHost()}/capture/`;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      if (navigator.sendBeacon(endpoint, blob)) return;
    }
    void fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Non-blocking telemetry
  }
}

export async function trackServerFunnelEvent(
  distinctId: string,
  event: FunnelEventName,
  properties: Record<string, string | number | boolean | undefined> = {}
): Promise<void> {
  const apiKey = resolvePostHogKey();
  if (!apiKey) return;

  try {
    await fetch(`${resolvePostHogHost()}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        event,
        distinct_id: distinctId || 'server_anonymous',
        properties: {
          ...properties,
          source: 'unool_server',
        },
        timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Non-blocking telemetry
  }
}
