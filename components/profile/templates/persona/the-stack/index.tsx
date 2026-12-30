'use client';

import React, { useMemo, useCallback, useState, useRef, useEffect } from 'react';
import type { TemplateProps, ProfileLink } from '@/components/profile/templates/types';
import { SocialIcon } from '@/components/profile/SocialBrandIcons';
import { RecentActivitySection } from '@/components/profile/RecentActivitySection';
import { OpenToBadges } from '@/components/profile/OpenToBadges';
import { ProfileTemplateShell, useProfileShell } from '@/components/profile/ProfileTemplateShell';
import { getActionVerb, cleanDisplayUrl, downloadProfileVCard } from '@/lib/profile/templateActions';
import { normalizeHex, pickReadableText } from '@/lib/profile/contrast';
import { Phone, Mail, MessageCircle, Download, MapPin } from 'lucide-react';
import { StackDeck, type StackDeckCardItem } from './StackDeck';

function StackTemplateInner({
  profile,
  accentColor,
  isPreview = false,
  onLinkClick,
}: TemplateProps) {
  const { normalized, openContact } = useProfileShell();
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 2600);
  }, []);

  const name = normalized.name;
  const role = normalized.role || normalized.headline;
  const bio = normalized.bio;
  const location = normalized.location;
  const avatarUrl = normalized.avatarUrl;
  const email = normalized.showEmail ? normalized.email : '';
  const phone = (profile as any)?.phone || '';
  const links: ProfileLink[] = normalized.links;
  const proofs = normalized.proofs;

  const hasHighlightsCard =
    proofs.length > 0 || Boolean(normalized.sectionVisibility.recentActivity && normalized.recentActivity);

  // Sanitize phone for direct WhatsApp / Tel
  const numericPhone = useMemo(() => {
    return (phone || '').replace(/[^\d+]/g, '');
  }, [phone]);

  const cleanWaNumber = useMemo(() => {
    return (phone || '').replace(/[^\d]/g, '');
  }, [phone]);

  // Accent customization: tint card 2 if user has custom accent (ignore CSS var fallbacks)
  const customAccentColor =
    accentColor && accentColor.startsWith('#') ? accentColor : normalized.accentColor;
  const c2BgColor = normalizeHex(customAccentColor, '#c4693f');
  const c2TextColor = pickReadableText(c2BgColor);

  // Handle direct vCard contact generation
  const handleSaveContact = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    try {
      downloadProfileVCard({
        name,
        role,
        email,
        phone: numericPhone,
        location,
        bio,
        subdomain: profile?.subdomain,
        website: typeof window !== 'undefined' ? window.location.href : undefined,
      });
      showToast('Contact card downloaded');
    } catch (err) {
      console.error('vCard generation error:', err);
      showToast('Could not save contact');
    }
  }, [name, role, email, numericPhone, location, bio, profile?.subdomain, showToast]);

  // Social handles extraction
  const socialEntries = useMemo(() => {
    const handles = profile?.socialHandles || {};
    const entries: Array<{ platform: string; url: string; label: string }> = [];

    Object.entries(handles).forEach(([key, val]) => {
      if (!val || typeof val !== 'string') return;
      const cleanVal = val.trim();
      let targetUrl = cleanVal;
      if (!cleanVal.startsWith('http://') && !cleanVal.startsWith('https://')) {
        if (key === 'twitter' || key === 'x') targetUrl = `https://x.com/${cleanVal.replace(/^@/, '')}`;
        else if (key === 'instagram') targetUrl = `https://instagram.com/${cleanVal.replace(/^@/, '')}`;
        else if (key === 'linkedin') targetUrl = `https://linkedin.com/in/${cleanVal.replace(/^@/, '')}`;
        else if (key === 'github') targetUrl = `https://github.com/${cleanVal.replace(/^@/, '')}`;
        else if (key === 'youtube') targetUrl = `https://youtube.com/@${cleanVal.replace(/^@/, '')}`;
        else targetUrl = `https://${cleanVal}`;
      }
      entries.push({
        platform: key,
        url: targetUrl,
        label: key.charAt(0).toUpperCase() + key.slice(1),
      });
    });

    return entries;
  }, [profile?.socialHandles]);

  const cards = useMemo<StackDeckCardItem[]>(() => {
    const list: StackDeckCardItem[] = [
      {
        id: 'identity',
        title: 'Identity',
        inkHex: '#171714',
        className: 'sc-1',
        ariaLabel: 'Profile Identity',
        content: (
          <>
            <div className="stack-portrait">
              {avatarUrl ? (
                <img src={avatarUrl} alt={name} loading="eager" />
              ) : (
                <div className="stack-portrait-placeholder">
                  {name ? name.slice(0, 2).toUpperCase() : 'PORTFOLIO'}
                </div>
              )}
            </div>

            <h1>{name}</h1>

            <div className="stack-role">
              <span>{role}</span>
              {location && (
                <span className="inline-flex items-center gap-1 opacity-70 text-sm ml-1">
                  <MapPin size={13} className="shrink-0" />
                  {location}
                </span>
              )}
            </div>

            {bio && <p className="stack-bio">{bio}</p>}

            {/* Open To Intent Badges (if available) */}
            {normalized.sectionVisibility.openTo && normalized.openTo.length > 0 && (
              <div className="mt-4 pt-3 border-t border-black/10">
                <OpenToBadges intents={normalized.openTo} accentColor="#171714" variant="light" />
              </div>
            )}
          </>
        ),
      },
      {
        id: 'links',
        title: 'Links & Channels',
        inkHex: c2TextColor,
        className: 'sc-2',
        ariaLabel: 'Curated Links',
        content: (
          <>
            <h2 className="stack-section-title">Links & Channels</h2>

            <div className="stack-links-container">
              {links && links.length > 0 ? (
                links.map((link, idx) => {
                  const verb = getActionVerb(link.url, link.label);
                  const displayUrl = cleanDisplayUrl(link.url);

                  return (
                    <a
                      key={link.id || idx}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="stack-link-row"
                      onClick={() => onLinkClick?.(link)}
                      title={`Open ${link.label}`}
                    >
                      <div className="stack-icon-box">
                        <SocialIcon label={link.label} url={link.url} icon={link.icon || undefined} className="w-5 h-5 fill-current" />
                      </div>
                      <div className="stack-link-meta">
                        <strong>{link.label}</strong>
                        <small>{displayUrl}</small>
                      </div>
                      <em className="stack-action-verb">{verb}</em>
                    </a>
                  );
                })
              ) : (
                <div className="p-4 text-center opacity-70 text-sm">
                  No active links currently published.
                </div>
              )}
            </div>
          </>
        ),
      },
    ];

    if (hasHighlightsCard) {
      list.push({
        id: 'highlights',
        title: 'Highlights & Milestones',
        inkHex: '#171714',
        className: 'sc-3',
        ariaLabel: 'Highlights and Milestones',
        content: (
          <>
            <h2 className="stack-section-title">Highlights & Milestones</h2>

            {proofs.length > 0 && (
              <ul className="stack-service-list">
                {proofs.map((proof, idx) => (
                  <li key={proof.id || idx} className="stack-service-row">
                    <b>{proof.label}</b>
                    <span>{proof.value}</span>
                  </li>
                ))}
              </ul>
            )}

            {/* Seamless Native Recent Activity Embedding */}
            {normalized.sectionVisibility.recentActivity && normalized.recentActivity && (
              <div className="mt-5 pt-4 border-t border-black/15">
                <RecentActivitySection
                  activity={normalized.recentActivity}
                  variant="stack"
                  isDark={false}
                  accentColor="#171714"
                  autoScroll={!isPreview && Boolean(normalized.raw.autoScroll)}
                />
              </div>
            )}
          </>
        ),
      });
    }

    list.push({
      id: 'contact',
      title: 'Initiate Contact',
      inkHex: '#ECE6D8',
      className: 'sc-4',
      ariaLabel: 'Contact and Actions',
      isDarkScrollbar: true,
      content: (
        <>
          <h2 className="stack-section-title" style={{ color: 'rgba(236, 230, 216, 0.9)' }}>
            Initiate Contact
          </h2>

          <nav className="stack-action-dock">
            {normalized.sectionVisibility.contact && normalized.hasContactChannel && (
              <button
                type="button"
                className="stack-action-btn"
                onClick={openContact}
              >
                <Mail size={15} aria-hidden="true" />
                <span>Connect</span>
              </button>
            )}

            {numericPhone && (
              <a href={`tel:${numericPhone}`} className="stack-action-btn" title="Call directly">
                <Phone size={15} aria-hidden="true" />
                <span>Call</span>
              </a>
            )}

            {email && (
              <a href={`mailto:${email}`} className="stack-action-btn" title="Send email">
                <Mail size={15} aria-hidden="true" />
                <span>Email</span>
              </a>
            )}

            {cleanWaNumber && (
              <a
                href={`https://wa.me/${cleanWaNumber}`}
                target="_blank"
                rel="noopener noreferrer"
                className="stack-action-btn"
                title="Chat on WhatsApp"
                onClick={() => onLinkClick?.({ id: 'whatsapp', label: 'WhatsApp', url: `https://wa.me/${cleanWaNumber}`, icon: null, clicks: 0, order: 0, isVisible: true })}
              >
                <MessageCircle size={15} aria-hidden="true" />
                <span>WhatsApp</span>
              </a>
            )}

            {/* Save Contact (vCard) */}
            <button
              type="button"
              className="stack-action-btn"
              onClick={handleSaveContact}
              title="Download vCard contact file"
            >
              <Download size={15} aria-hidden="true" />
              <span>Save Contact</span>
            </button>
          </nav>

          {/* Social Links Row */}
          {socialEntries.length > 0 && (
            <div className="stack-social-matrix">
              {socialEntries.map((soc) => (
                <a
                  key={soc.platform}
                  href={soc.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="stack-social-link"
                  onClick={() => onLinkClick?.({ id: `soc-${soc.platform}`, label: soc.label, url: soc.url, icon: null, clicks: 0, order: 0, isVisible: true })}
                >
                  <SocialIcon label={soc.label} url={soc.url} className="w-3.5 h-3.5 fill-current" />
                  <span>{soc.label}</span>
                </a>
              ))}
            </div>
          )}

          <footer className="mt-auto pt-6 text-[12px] text-[#ece6d8]/85 flex items-center justify-between">
            <p>&copy; {new Date().getFullYear()} {name}</p>
          </footer>
        </>
      ),
    });

    return list;
  }, [
    avatarUrl,
    bio,
    c2TextColor,
    cleanWaNumber,
    email,
    handleSaveContact,
    hasHighlightsCard,
    isPreview,
    links,
    location,
    name,
    normalized.hasContactChannel,
    normalized.openTo,
    normalized.raw.autoScroll,
    normalized.recentActivity,
    normalized.sectionVisibility.contact,
    normalized.sectionVisibility.openTo,
    normalized.sectionVisibility.recentActivity,
    numericPhone,
    onLinkClick,
    openContact,
    proofs,
    role,
    socialEntries,
  ]);

  const extraCss = `
    .stack-wrap {
      --c1-bg: #ece6d8;
      --c2-bg: ${c2BgColor};
      --c2-text: ${c2TextColor};
      --c3-bg: #8c9a73;
      --c4-bg: #2a2a27;
    }

    .sc-1 {
      background: var(--c1-bg);
      color: var(--stack-text-dark);
    }

    .sc-2 {
      background: var(--c2-bg);
      color: var(--c2-text);
    }

    .sc-3 {
      background: var(--c3-bg);
      color: var(--stack-text-dark);
    }

    .sc-4 {
      background: var(--c4-bg);
      color: var(--stack-text-light);
    }

    @media (max-width: 640px) {
      .stack-portrait {
        width: clamp(128px, 22dvh, 168px) !important;
        margin-bottom: 12px !important;
        border-radius: 18px !important;
      }
    }

    /* Typography & Micro-labels Proportioned to Fit Screen Vertically */
    .stack-card h1 {
      font-size: clamp(1.75rem, 4.5vw, 2.3rem);
      line-height: 1.1;
      letter-spacing: -0.03em;
      font-weight: 700;
      margin-bottom: 4px;
    }

    .stack-card .stack-role {
      font-size: 0.95rem;
      font-weight: 500;
      opacity: 0.88;
      margin-bottom: 8px;
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .stack-card .stack-bio {
      font-size: 0.88rem;
      line-height: 1.5;
      opacity: 0.9;
      max-width: 520px;
    }

    .stack-section-title {
      font-size: 11px;
      letter-spacing: 0.25em;
      text-transform: uppercase;
      margin-bottom: 14px;
      font-weight: 700;
      opacity: 0.88;
    }

    /* Card 1 Hero Portrait - Full-bleed rounded square without white letterboxing */
    .stack-portrait {
      width: clamp(156px, 28dvh, 224px);
      aspect-ratio: 1 / 1;
      margin: 0 auto 16px;
      border-radius: 22px;
      background: #dfd8c8;
      overflow: hidden;
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 24px rgba(23, 23, 20, 0.1), inset 0 1px 2px rgba(255, 255, 255, 0.45);
    }

    .stack-portrait img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center 20%;
      padding: 0;
      display: block;
    }

    .stack-portrait-placeholder {
      font-size: 12px;
      letter-spacing: 0.2em;
      text-transform: uppercase;
      color: #6a6458;
      font-weight: 700;
    }

    /* Card 2 Links Grid */
    .stack-link-row {
      display: grid;
      grid-template-columns: auto 1fr auto;
      gap: 14px;
      align-items: center;
      background: rgba(255, 255, 255, 0.32);
      border-radius: 16px;
      padding: 13px 16px;
      margin-bottom: 9px;
      transition: background 0.18s ease, color 0.18s ease, transform 0.18s ease;
      text-decoration: none;
      color: inherit;
    }

    .stack-link-row:hover {
      background: #171714;
      color: #ece6d8;
      transform: translateY(-1px);
    }

    .stack-icon-box {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      background: #171714;
      color: #ece6d8;
      display: grid;
      place-items: center;
      flex-shrink: 0;
      transition: background 0.18s ease, color 0.18s ease;
    }

    .stack-link-row:hover .stack-icon-box {
      background: #ece6d8;
      color: #171714;
    }

    .stack-link-meta {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .stack-link-meta strong {
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.01em;
      line-height: 1.25;
    }

    .stack-link-meta small {
      font-size: 12px;
      opacity: 0.9;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      margin-top: 2px;
    }

    .stack-action-verb {
      font-style: normal;
      font-size: 11px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      font-weight: 700;
      opacity: 0.85;
      padding: 4px 8px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.06);
    }

    .stack-link-row:hover .stack-action-verb {
      background: rgba(255, 255, 255, 0.15);
    }

    /* Card 3 Services & Proof Ledger */
    .stack-service-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }

    .stack-service-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      padding: 13px 0;
      border-bottom: 1px solid rgba(0, 0, 0, 0.15);
      font-size: 16px;
    }

    .stack-service-row:last-child {
      border-bottom: none;
    }

    .stack-service-row b {
      font-weight: 600;
    }

    .stack-service-row span {
      font-size: 14px;
      font-weight: 600;
      opacity: 0.85;
      letter-spacing: -0.01em;
    }

    /* Card 4 Action Dock */
    .stack-action-dock {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 24px;
    }

    .stack-action-btn {
      border: 1px solid rgba(236, 230, 216, 0.35);
      border-radius: 14px;
      padding: 15px 12px;
      text-align: center;
      font-weight: 600;
      font-size: 14px;
      color: #ece6d8;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      text-decoration: none;
      transition: background 0.18s ease, color 0.18s ease, border-color 0.18s ease;
      background: rgba(255, 255, 255, 0.04);
      cursor: pointer;
    }

    .stack-action-btn:hover {
      background: #ece6d8;
      color: #171714;
      border-color: #ece6d8;
    }

    /* Social Links Matrix */
    .stack-social-matrix {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 18px;
      margin-top: 20px;
      padding-top: 18px;
      border-top: 1px solid rgba(236, 230, 216, 0.15);
    }

    .stack-social-link {
      font-size: 13px;
      color: #ece6d8;
      opacity: 0.75;
      text-decoration: none;
      transition: opacity 0.18s ease;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .stack-social-link:hover {
      opacity: 1;
      text-decoration: underline;
    }

    /* Toast Feedback */
    .stack-toast {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      background: #171714;
      color: #ece6d8;
      border: 1px solid rgba(255, 255, 255, 0.2);
      padding: 10px 18px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      box-shadow: 0 10px 25px rgba(0,0,0,0.5);
      z-index: 100;
      animation: stackFadeIn 0.2s ease;
    }

    @keyframes stackFadeIn {
      from { opacity: 0; transform: translate(-50%, 10px); }
      to { opacity: 1; transform: translate(-50%, 0); }
    }
  `;

  return (
    <StackDeck cards={cards} isPreview={isPreview} extraCss={extraCss}>
      {toastMessage && (
        <div className="stack-toast" role="status">
          {toastMessage}
        </div>
      )}
    </StackDeck>
  );
}

export function StackTemplate(props: TemplateProps) {
  return (
    <ProfileTemplateShell
      profile={props.profile}
      surfaceHex="#ece6d8"
      defaultAccent="#c4693f"
      isPreview={props.isPreview}
    >
      <StackTemplateInner {...props} />
    </ProfileTemplateShell>
  );
}

export default StackTemplate;
