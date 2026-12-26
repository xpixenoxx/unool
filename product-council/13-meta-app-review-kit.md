# 13 — Meta App Review Submission Kit (Draft — Do NOT Submit Without Founder Approval)

> **Status:** Draft preparation kit only. Zero submissions, uploads, or portal changes performed by the agent.  
> **Historical Portal State (Dec 18, 2026 screenshot — verify live in Meta Developer Portal before submitting):**  
> - **Approved:** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`, `pages_read_user_content`, `pages_manage_posts`, `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `threads_manage_insights`, `threads_manage_replies`.  
> - **NOT Approved (Action Required):** **`instagram_business_manage_messages`**, **`pages_manage_engagement`**.  
> - **Unconfirmed / Pending (Verify in Portal First):** `instagram_business_manage_comments` (cropped out of Dec 18 screenshot), `pages_read_engagement` (cropped out of Dec 18 screenshot), `read_insights` (earlier pending screenshot), `threads_delete` (earlier pending screenshot).

---

## 1. Permission-Specific Justifications (Copy-Ready Drafts — Verify Against Live Portal)

### A. `instagram_business_manage_messages` (Instagram Login — `graph.instagram.com`)
- **Use Case:** User-authorized comment-to-DM private replies and conversational DM replies for creators, educators, small businesses, and brand teams who connect their own Instagram Business/Creator account to Unool via OAuth.
- **Exact Behavior in Code (`app/api/webhooks/instagram/route.ts`, `app/api/webhooks/qstash/instagram-outbound/route.ts`, `lib/services/automation/aiReplyQuality.ts`):**
  1. When an audience member leaves a comment on a connected account's public post/reel (or sends an inbound DM), Meta delivers a signed webhook event verified via HMAC-SHA256 before JSON parsing.
  2. Unool drafts a contextual, natural reply grounded strictly in the account owner's configured facts (`allowedFactsText` / Brand Materials / Knowledge Base). Unverified pricing, promo codes, stock, COD, or shipping claims are blocked and routed to the human review inbox.
  3. Unool sends at most one private reply within Meta's messaging window, respects hourly velocity caps, honors `"STOP"` / opt-out immediately, and never sends unsolicited bulk blasts.
- **Why Standard/Basic Permissions Are Insufficient:** `instagram_business_basic` and `instagram_business_content_publish` cannot read inbound DMs or send private replies / direct messages initiated by a user's comment or message.
- **Data Handling & Deletion:** Stored scoped to the owner's `workspace_id`, never sold or shared with advertisers, disconnected immediately via **Settings → Channels → Disconnect**, and purged via **Settings → Account → Delete** (`DELETE /api/user/delete`) plus Meta's deauthorize/data-deletion callbacks (`/api/webhooks/meta/deauthorize`, `/api/webhooks/meta/data-deletion`).

### B. `pages_manage_engagement` (Facebook Login — `graph.facebook.com`)
- **Use Case:** Allow connected Facebook Page administrators to view and respond to public comments on posts published to their own Facebook Page from Unool's unified inbox and automation workflow.
- **Exact Behavior in Code (`app/api/webhooks/qstash/facebook-outbound/route.ts`):** Replies are limited strictly to user-authorized Page posts/comments, follow configured escalation and quality gates, and stop immediately when automation is disabled or the Page is disconnected.
- **Why Needed Alongside `pages_manage_posts`:** `pages_manage_posts` permits publishing posts, not replying to or moderating comments on those posts.

### C. Verify Live Before Resubmitting (Already Pending or Cropped Out of Dec 18 Screenshot)
- **`instagram_business_manage_comments`:** Needed to read public Instagram comments and post contextual public replies when a connected account enables comment automation.
- **`pages_read_engagement`:** Needed to read engagement metrics/comments on connected Facebook Pages inside Signal Analytics.
- **`read_insights`:** Needed for Facebook Page-level insights inside Signal Analytics (confirm if superseded by `pages_read_engagement` + current Graph API version).
- **`threads_delete`:** Needed only to allow account owners to delete their own published Threads posts from Unool's post inspector. *(If not critical for initial launch, keep remote Threads delete disabled rather than delaying core IG review.)*

---

## 2. Screencast Recording Instructions (One Continuous Uncut Video per Flow)

> **Recording Requirements:** 1080p desktop browser, English UI labels visible, no secrets/tokens/personal data exposed, narrate or add crisp captions describing each step.

### Video 1 — `instagram_business_manage_messages` (Target: 2:30–3:30)
1. **0:00–0:20 (Login & App Identity):** Open `https://unool.co/signin`, sign in with the dedicated Meta Reviewer/Test account, and show **Settings → Channels**.
2. **0:20–0:55 (Explicit OAuth Consent):** Click **Connect Instagram** → show the real Instagram Business Login consent screen clearly displaying Unool's app name, icon, and requested `instagram_business_manage_messages` permission → click **Allow**.
3. **0:55–1:20 (Fact-Grounded Setup):** Open **Dashboard → Automation**, show Brand Facts/Knowledge Base configured with exact sample facts (e.g., `"Workshop fee is ₹500"`), `autoStopOnLowQuality` enabled (default ON), and monthly quota meter visible.
4. **1:20–1:55 (Live Comment → Private Reply DM):** From a second test Instagram account, comment on a public test post/reel (e.g., `"How much is the workshop?"` or `"Can you share the link?"`). Show the webhook arriving in Unool's Automation log and the recipient receiving the **one private reply DM** inside Instagram within 24h.
5. **1:55–2:20 (Safety Gate & Human Review):** Send a question whose answer is NOT in Brand Facts (e.g., `"Do you offer free next-day delivery?"`). Show Unool **withholding** an ungrounded promise and placing it in the human review queue instead of fabricating an answer.
6. **2:20–2:40 (Recipient Opt-Out):** From the recipient Instagram account, reply `"STOP"`. Show Unool respecting opt-out and ceasing automated replies to that user.
7. **2:40–3:15 (Disconnect, Privacy & Deletion):** Return to **Settings → Channels → Disconnect** (removing the IG connection), then open **Settings → Account → Delete Account** (stop before deleting the reviewer account or use a separate disposable account!) and show `/privacy`, `/terms`, and Meta data-deletion callback documentation.

### Video 2 — `pages_manage_engagement` (Target: 1:45–2:30)
1. **0:00–0:35:** Sign in → **Settings → Channels → Connect Facebook Page** showing consent screen with `pages_manage_engagement` and Page selection.
2. **0:35–1:15:** From a second test account, post a comment on a test post owned by that Facebook Page.
3. **1:15–1:50:** Show the comment appearing in Unool, reply via Unool (or enabled automation), and switch back to Facebook to confirm the reply appears publicly under the Page identity.
4. **1:50–2:15:** Show **Disconnect** in Settings and open `/privacy`.

---

## 3. Meta Reviewer Test Steps & Placeholder Credentials (Founder Fills Before Submitting)

> **Never commit real passwords or tokens into Git.** Enter real disposable test credentials directly inside the Meta App Review portal form only.

- **Test App URL:** `https://unool.co` *(Deploy clean `council/2026-12-26-audit-and-fixes` build FIRST so reviewer sees `15` adapters, NOT drifted `All 27` / ghost tiles!)*
- **Reviewer Login Email:** `<FOUNDER_TO_PROVIDE_DISPOSABLE_EMAIL>`
- **Reviewer Login Password:** `<FOUNDER_TO_PROVIDE_IN_META_PORTAL_ONLY>`
- **Connected Test IG Business Handle:** `<FOUNDER_TO_PROVIDE_TEST_IG_HANDLE>`
- **Connected Test FB Page Name:** `<FOUNDER_TO_PROVIDE_TEST_FB_PAGE>`
- **Privacy Policy URL:** `https://unool.co/privacy`
- **Terms of Service URL:** `https://unool.co/terms`
- **Data Deletion Callback URL:** `https://unool.co/api/webhooks/meta/data-deletion`
- **Deauthorize Callback URL:** `https://unool.co/api/webhooks/meta/deauthorize`

### Pre-Submission Checklist (Founder Confirms Every Box)
- [ ] Clean RC branch deployed to `https://unool.co` (`Broadcast Network` shows `15` adapters, zero ghost tiles).
- [ ] `instagram_business_manage_comments` and `pages_read_engagement` statuses verified live in Meta Developer Portal.
- [ ] Test Instagram account is Business/Creator (not personal) and linked in App Roles → Testers; test reel is NOT age-restricted.
- [ ] Both screencasts show uncut OAuth consent, real end-to-end delivery, opt-out (`"STOP"`), disconnect, and privacy/deletion URLs.
- [ ] All callback URLs return valid signed responses on `https://unool.co`.
