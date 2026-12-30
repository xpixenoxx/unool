import { logger } from '@/lib/logger';
import {
  buildPostResourceDmMessage,
  type ResolvedPostAttachedResource,
} from '@/lib/services/automation/linkResolver';
import {
  getContactAutomationStatus,
  sendLeadDeliveryEmail,
  upsertWorkspaceContact,
} from '@/lib/services/automation/leadCapture';
import { createTrackedLink } from '@/lib/services/automation/trackedLinks';

export interface PreparePostResourceDmDeliveryParams {
  workspaceId: string;
  platform: 'instagram' | 'facebook';
  connectionId?: string | null;
  brandUsername?: string | null;
  mediaId?: string | null;
  commentId: string;
  commenterId?: string | null;
  commenterUsername?: string | null;
  resource: ResolvedPostAttachedResource;
  suggestedDM?: string | null;
}

export interface PreparePostResourceDmDeliveryResult {
  mode: 'lead_capture_prompt' | 'direct_delivery';
  dmText: string;
  trackedUrl: string;
}

const DEFAULT_EMAIL_CAPTURE_PROMPT =
  'Drop your best email below and I will send your permanent copy right away 👇';
const DEFAULT_PHONE_CAPTURE_PROMPT =
  'Drop your WhatsApp / phone number below and I will send the resource right over 👇';

/**
 * Prepares the outbound DM for a post-attached Brand & Materials resource.
 * If the Brand & Materials page enables Email/Phone capture and the commenter
 * hasn't shared it yet, persists `lead_capture_state` on `workspace_contacts`
 * and returns the capture prompt. Otherwise returns the direct resource DM.
 */
export async function preparePostResourceDmDelivery(
  params: PreparePostResourceDmDeliveryParams
): Promise<PreparePostResourceDmDeliveryResult> {
  const {
    workspaceId,
    platform,
    connectionId,
    brandUsername,
    commentId,
    commenterId,
    commenterUsername,
    resource,
    suggestedDM,
  } = params;

  const funnel = resource.funnel || null;
  const wantsCapture = Boolean(funnel?.capture_email || funnel?.capture_phone);
  const directDmText = buildPostResourceDmMessage({
    url: resource.url,
    commenterUsername,
    suggestedDM,
    seed: commentId,
  });

  if (!wantsCapture || !commenterId) {
    return { mode: 'direct_delivery', dmText: directDmText, trackedUrl: resource.url };
  }

  let existingContact = null;
  try {
    const status = await getContactAutomationStatus(workspaceId, commenterId, platform);
    existingContact = status.contact;
  } catch (err) {
    logger.debug('preparePostResourceDmDelivery: contact lookup failed (non-fatal)', {
      workspaceId,
      platform,
      commenterId,
      err,
    });
  }

  const needsEmail = Boolean(funnel?.capture_email && !existingContact?.email);
  const needsPhone = Boolean(!needsEmail && funnel?.capture_phone && !existingContact?.phone);

  // If the contact already shared their email/phone, deliver immediately (and email a copy if configured)
  if (!needsEmail && !needsPhone) {
    if (funnel?.send_email_delivery && existingContact?.email) {
      void sendLeadDeliveryEmail({
        toEmail: existingContact.email,
        recipientName: existingContact.full_name || commenterUsername,
        brandName: brandUsername ? `@${brandUsername.replace(/^@/, '')}` : 'Unool Creator',
        subject: funnel.email_subject || (resource.title ? `${resource.title} — Your Link` : null),
        body: funnel.email_body || null,
        resourceUrl: resource.url,
      });
    }
    return { mode: 'direct_delivery', dmText: directDmText, trackedUrl: resource.url };
  }

  // Wrap URL in /go/[code] for CTR tracking & optional nudge cancellation (best-effort)
  let trackedUrl = resource.url;
  try {
    const tracked = await createTrackedLink({
      workspaceId,
      destinationUrl: resource.url,
      contactId: existingContact?.id || null,
    });
    if (tracked?.shortUrl) {
      trackedUrl = tracked.shortUrl;
    }
  } catch {
    trackedUrl = resource.url;
  }

  const deliveryMessage = buildPostResourceDmMessage({
    url: trackedUrl,
    commenterUsername,
    suggestedDM,
    seed: commentId,
  });

  const awaiting: 'email' | 'phone' = needsEmail ? 'email' : 'phone';
  const promptText =
    funnel?.capture_prompt?.trim() ||
    (awaiting === 'email' ? DEFAULT_EMAIL_CAPTURE_PROMPT : DEFAULT_PHONE_CAPTURE_PROMPT);

  await upsertWorkspaceContact({
    workspaceId,
    platform,
    platformUserId: commenterId,
    username: commenterUsername || undefined,
    incrementComments: true,
    leadCaptureState: {
      campaignId: `brand_materials:${resource.slug || 'post'}`,
      awaiting,
      deliveryMessage,
      ctaUrl: trackedUrl,
      sendEmailDelivery: Boolean(funnel?.send_email_delivery),
      emailSubject: funnel?.email_subject || (resource.title ? `${resource.title} — Your Link` : null),
      emailBody: funnel?.email_body || null,
      attempts: 0,
      startedAt: new Date().toISOString(),
      nudgeEnabled: Boolean(funnel?.nudge_enabled),
      nudgeDelayMinutes: funnel?.nudge_delay_minutes || 180,
      nudgeText: funnel?.nudge_text || null,
      connectionId: connectionId || null,
      brandUsername: brandUsername || null,
    },
  });

  return {
    mode: 'lead_capture_prompt',
    dmText: promptText,
    trackedUrl,
  };
}
