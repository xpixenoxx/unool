'use client';

import React, { useEffect, useState } from 'react';
import { ExternalLink, Instagram, X } from 'lucide-react';

export interface FollowReminderPopupProps {
  igUsername: string;
  creatorName?: string | null;
  avatarUrl?: string | null;
  message?: string | null;
  accentColor?: string;
}

const STORAGE_KEY_PREFIX = 'unool_follow_remind_dismissed_v1_';

export function FollowReminderPopup({
  igUsername,
  creatorName,
  avatarUrl,
  message,
  accentColor = '#C8613D',
}: FollowReminderPopupProps) {
  const cleanHandle = igUsername.replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!cleanHandle) return;
    try {
      const dismissed = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${cleanHandle.toLowerCase()}`);
      if (dismissed === '1') return;
    } catch {
      // Ignore storage errors in private browsing modes
    }
    const timer = window.setTimeout(() => setOpen(true), 220);
    return () => window.clearTimeout(timer);
  }, [cleanHandle]);

  const handleClose = () => {
    setOpen(false);
    if (!cleanHandle) return;
    try {
      window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${cleanHandle.toLowerCase()}`, '1');
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!open || !cleanHandle) return null;

  const profileHref = `https://instagram.com/${cleanHandle}`;
  const displayMessage =
    (message || '').trim() ||
    `Enjoying this drop? Follow @${cleanHandle} on Instagram so you never miss the next one!`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="unool-follow-reminder-title"
      data-testid="follow-reminder-popup"
      onClick={handleClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        backgroundColor: 'rgba(20, 15, 11, 0.52)',
        backdropFilter: 'blur(6px)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: 380,
          borderRadius: 22,
          backgroundColor: '#FFFDF9',
          color: '#2C1E16',
          border: '1px solid #E8E0D4',
          boxShadow: '0 24px 60px rgba(20, 15, 11, 0.28)',
          padding: '24px 22px 20px',
          textAlign: 'center',
        }}
      >
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close follow reminder"
          title="Close"
          data-testid="follow-reminder-close-btn"
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            width: 32,
            height: 32,
            borderRadius: 999,
            border: '1px solid #E8E0D4',
            backgroundColor: '#FAF6EE',
            color: '#5D4330',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <X size={15} />
        </button>

        <div
          style={{
            width: 56,
            height: 56,
            margin: '2px auto 12px',
            borderRadius: 999,
            overflow: 'hidden',
            border: '2px solid #E8DFCE',
            backgroundColor: '#FAF6EE',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={creatorName || `@${cleanHandle}`}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <Instagram size={24} color={accentColor} />
          )}
        </div>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11,
            fontWeight: 700,
            color: accentColor,
            backgroundColor: '#FAF6EE',
            border: '1px solid #E8DFCE',
            borderRadius: 999,
            padding: '3px 10px',
            marginBottom: 10,
          }}
        >
          <Instagram size={12} />
          <span>@{cleanHandle}</span>
        </div>

        <h3
          id="unool-follow-reminder-title"
          style={{
            margin: '0 0 8px',
            fontSize: 18,
            fontWeight: 800,
            color: '#2C1E16',
            lineHeight: 1.25,
          }}
        >
          Stay in the loop with @{cleanHandle}
        </h3>

        <p
          style={{
            margin: '0 0 18px',
            fontSize: 13.5,
            lineHeight: 1.55,
            color: '#6E5A47',
          }}
        >
          {displayMessage}
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <a
            href={profileHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleClose}
            data-testid="follow-reminder-cta-link"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              width: '100%',
              padding: '11px 16px',
              borderRadius: 12,
              backgroundColor: '#2C1E16',
              color: '#FFFDF9',
              fontSize: 13.5,
              fontWeight: 700,
              textDecoration: 'none',
            }}
          >
            <Instagram size={15} />
            <span>Follow @{cleanHandle}</span>
            <ExternalLink size={13} />
          </a>

          <button
            type="button"
            onClick={handleClose}
            data-testid="follow-reminder-dismiss-btn"
            style={{
              width: '100%',
              padding: '9px 14px',
              borderRadius: 12,
              border: '1px solid #E8DFCE',
              backgroundColor: 'transparent',
              color: '#6E5A47',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Maybe later
          </button>
        </div>
      </div>
    </div>
  );
}
