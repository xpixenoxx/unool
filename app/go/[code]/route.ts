import { NextRequest, NextResponse } from 'next/server';
import {
  isLinkPreviewBotUserAgent,
  isValidRedirectUrl,
  resolveAndRecordTrackedClick,
} from '@/lib/services/automation/trackedLinks';
import {
  loadWorkspaceFollowReminderConfig,
  sanitizeInstagramHandle,
} from '@/lib/services/automation/followReminder';

export const dynamic = 'force-dynamic';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isUnoolBrandMaterialsDestination(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    // Subdomain Brand Materials page (e.g. https://creator.unool.co/slug) or /u/creator/slug
    if (host.endsWith('.unool.co') && host !== 'www.unool.co' && path.length > 1) {
      return true;
    }
    if (/^\/u\/[^/]+\/[^/]+/.test(path)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function buildSoftFollowReminderHtml(params: {
  destinationUrl: string;
  igUsername: string;
  message: string;
}): string {
  const cleanHandle = sanitizeInstagramHandle(params.igUsername);
  const safeDestAttr = escapeHtml(params.destinationUrl);
  const safeHandle = escapeHtml(cleanHandle);
  const safeMessage = escapeHtml(params.message);
  const safeProfileUrl = escapeHtml(`https://instagram.com/${cleanHandle}`);
  const jsDest = JSON.stringify(params.destinationUrl).replace(/</g, '\\u003c');
  let displayHost = params.destinationUrl;
  try {
    displayHost = new URL(params.destinationUrl).hostname.replace(/^www\./, '');
  } catch {
    // Keep fallback
  }
  const safeHost = escapeHtml(displayHost);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Opening your link — @${safeHandle}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #FAF7F2;
      color: #2C1E16;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .dest-card {
      width: 100%;
      max-width: 420px;
      background: #FFFDF9;
      border: 1px solid #E8E0D4;
      border-radius: 20px;
      padding: 24px;
      text-align: center;
      box-shadow: 0 12px 32px rgba(44, 30, 22, 0.08);
    }
    .dest-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      margin-top: 14px;
      padding: 11px 18px;
      border-radius: 12px;
      background: #2C1E16;
      color: #FFFDF9;
      font-size: 13.5px;
      font-weight: 700;
      text-decoration: none;
    }
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 50;
      background: rgba(20, 15, 11, 0.54);
      backdrop-filter: blur(6px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .modal {
      position: relative;
      width: 100%;
      max-width: 380px;
      background: #FFFDF9;
      border: 1px solid #E8E0D4;
      border-radius: 22px;
      padding: 26px 22px 20px;
      text-align: center;
      box-shadow: 0 24px 60px rgba(20, 15, 11, 0.28);
    }
    .close-btn {
      position: absolute;
      top: 12px;
      right: 12px;
      width: 32px;
      height: 32px;
      border-radius: 999px;
      border: 1px solid #E8E0D4;
      background: #FAF6EE;
      color: #5D4330;
      font-size: 16px;
      line-height: 1;
      cursor: pointer;
    }
    .pill {
      display: inline-block;
      font-size: 11.5px;
      font-weight: 700;
      color: #C8613D;
      background: #FAF6EE;
      border: 1px solid #E8DFCE;
      border-radius: 999px;
      padding: 4px 11px;
      margin-bottom: 10px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 18px;
      font-weight: 800;
      color: #2C1E16;
    }
    p {
      margin: 0 0 18px;
      font-size: 13.5px;
      line-height: 1.55;
      color: #6E5A47;
    }
    .actions {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .btn-primary {
      display: block;
      width: 100%;
      padding: 11px 16px;
      border-radius: 12px;
      background: #2C1E16;
      color: #FFFDF9;
      font-size: 13.5px;
      font-weight: 700;
      text-decoration: none;
    }
    .btn-secondary {
      display: block;
      width: 100%;
      padding: 10px 16px;
      border-radius: 12px;
      border: 1px solid #E8DFCE;
      background: #FFFDF9;
      color: #5D4330;
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="dest-card">
    <div style="font-size:13px;color:#6E5A47;">Your requested link is ready</div>
    <div style="font-size:15px;font-weight:700;margin-top:4px;word-break:break-all;">${safeHost}</div>
    <a class="dest-link" href="${safeDestAttr}">Open Link &rarr;</a>
  </div>

  <div class="backdrop" id="follow-backdrop" role="dialog" aria-modal="true" aria-labelledby="follow-title">
    <div class="modal" id="follow-modal">
      <button type="button" class="close-btn" id="close-x" aria-label="Close and continue to link">&times;</button>
      <div class="pill">@${safeHandle}</div>
      <h1 id="follow-title">Quick reminder before you go</h1>
      <p>${safeMessage}</p>
      <div class="actions">
        <a class="btn-primary" href="${safeProfileUrl}" target="_blank" rel="noopener noreferrer" id="follow-cta">Follow @${safeHandle}</a>
        <a class="btn-secondary" href="${safeDestAttr}" id="continue-link">Close &amp; Open Link &rarr;</a>
      </div>
    </div>
  </div>

  <script>
    (function () {
      var dest = ${jsDest};
      var go = function () { window.location.replace(dest); };
      var closeX = document.getElementById('close-x');
      var backdrop = document.getElementById('follow-backdrop');
      var modal = document.getElementById('follow-modal');
      if (closeX) closeX.addEventListener('click', go);
      if (backdrop) backdrop.addEventListener('click', function (e) { if (e.target === backdrop) go(); });
      if (modal) modal.addEventListener('click', function (e) { e.stopPropagation(); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') go(); });
    })();
  </script>
</body>
</html>`;
}

/**
 * GET /go/[code]
 * Public tracked redirect endpoint for SignalDM links.
 * Records click telemetry, boosts contact Intent Score, cancels pending 3h nudges,
 * and issues a 302 redirect (or displays a dismissible Soft Follow Reminder popup
 * for external links when the creator has enabled Soft Follow Reminder).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ code: string }> }
) {
  const { code } = await params;
  const userAgent = request.headers.get('user-agent');
  const { destinationUrl, workspaceId } = await resolveAndRecordTrackedClick(code, {
    userAgent,
    referer: request.headers.get('referer'),
  });

  if (!destinationUrl || !isValidRedirectUrl(destinationUrl)) {
    return NextResponse.redirect(new URL('/', request.url), { status: 302 });
  }

  // If Soft Follow Reminder is active and destination is an external URL (not a Unool
  // Brand & Materials page which already renders its own dismissible popup), show a
  // lightweight non-blocking popup that opens the link immediately on Close.
  if (
    workspaceId &&
    !isLinkPreviewBotUserAgent(userAgent) &&
    !isUnoolBrandMaterialsDestination(destinationUrl)
  ) {
    const reminder = await loadWorkspaceFollowReminderConfig(workspaceId);
    if (reminder.enabled && reminder.igUsername) {
      const html = buildSoftFollowReminderHtml({
        destinationUrl,
        igUsername: reminder.igUsername,
        message:
          reminder.message ||
          `Enjoying this drop? Follow @${reminder.igUsername} on Instagram so you never miss the next one!`,
      });
      return new NextResponse(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
        },
      });
    }
  }

  return NextResponse.redirect(destinationUrl, {
    status: 302,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  });
}
