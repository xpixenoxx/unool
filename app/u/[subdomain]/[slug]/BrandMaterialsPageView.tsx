'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Download,
  FileText,
  Image as ImageIcon,
  File,
  Globe,
  Check,
  Copy,
  BadgeCheck,
  AlignLeft,
  X,
  ZoomIn,
} from 'lucide-react';
import { normalizeTemplateId } from '@/lib/profile/templateNormalization';
import {
  normalizeHex,
  pickReadableText,
  solveAccessibleAccent,
} from '@/lib/profile/contrast';
import {
  sanitizeBrandMaterialCtaUrl,
  sanitizeBrandMaterialUrl,
} from '@/lib/profile/brandMaterialsAccess';
import { cleanDisplayUrl } from '@/lib/profile/templateActions';
import {
  RecentActivitySection,
  type RecentActivityData,
} from '@/components/profile/RecentActivitySection';
import { VARIANT_CONFIGS, type VariantKey } from '@/components/profile/templates/activityVariants';
import {
  StackDeck,
  type StackDeckCardItem,
} from '@/components/profile/templates/persona/the-stack/StackDeck';
import { FollowReminderPopup } from '@/components/automation/FollowReminderPopup';

export interface MaterialItem {
  id: string;
  type: 'image' | 'pdf' | 'doc' | 'website' | 'text' | 'page';
  title: string;
  description?: string;
  content?: string;
  url?: string;
  thumbnailUrl?: string;
  category?: string;
  size?: string;
  order?: number;
}

export interface LivePostContext {
  id?: string;
  content: string;
  publishedAt: string | null;
  platforms: Array<{
    platform: string;
    url: string;
    adaptedContent?: string;
  }>;
}

export interface BrandMaterialsPageData {
  id?: string;
  slug?: string;
  title: string;
  tagline?: string | null;
  description?: string | null;
  primary_cta_label?: string | null;
  primary_cta_url?: string | null;
  materials: MaterialItem[];
  linked_posts?: any[];
  theme?: {
    accentColor?: string;
    template?: string;
    linked_posts?: any[];
  };
  is_published?: boolean;
}

export interface CreatorProfile {
  name?: string;
  subdomain: string;
  avatarUrl?: string | null;
  headline?: string | null;
  role?: string | null;
  company?: string | null;
  bio?: string | null;
  location?: string | null;
}

interface Props {
  subdomain: string;
  slug?: string;
  pageData: BrandMaterialsPageData;
  profile?: CreatorProfile | null;
  appUrl?: string;
  liveTemplate?: string;
  profileAccentColor?: string | null;
  profileColorMode?: 'light' | 'dark' | null;
  livePost?: LivePostContext | RecentActivityData | null;
  searchParams?: { [key: string]: string | string[] | undefined };
  followReminder?: {
    enabled: boolean;
    igUsername: string | null;
    message: string | null;
  } | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// COPY & URL SANITIZATION HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const GENERIC_TAGLINES = new Set([
  'exclusive lookbooks, downloads & resources for this post',
  'exclusive resources & materials for this post',
  'official materials, catalogues, lookbooks & resources',
  'official lookbook, links & high-res resources for this drop',
]);

export function cleanDisplayTitle(rawTitle?: string | null, fallback = 'Shared Resources'): string {
  const cleaned = String(rawTitle || '')
    .replace(/\s*[•|—–-]\s*materials\s*$/i, '')
    .replace(/\.{3,}\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || fallback;
}

export function cleanDisplayTagline(rawTagline?: string | null): string | null {
  const trimmed = String(rawTagline || '').trim();
  if (!trimmed) return null;
  const unquoted = trimmed.replace(/^["“]+|["”]+$/g, '').trim();
  if (!unquoted) return null;
  if (GENERIC_TAGLINES.has(unquoted.toLowerCase())) return null;
  return unquoted;
}

function getFriendlyTypeLabel(type: MaterialItem['type']): string {
  switch (type) {
    case 'image':
      return 'Image';
    case 'pdf':
      return 'PDF Guide';
    case 'doc':
      return 'Document';
    case 'text':
      return 'Notes & Guide';
    case 'website':
      return 'Website Link';
    case 'page':
      return 'Resource Page';
    default:
      return 'Resource';
  }
}

function getPrimaryActionLabel(type: MaterialItem['type']): string {
  switch (type) {
    case 'pdf':
      return 'Download PDF';
    case 'doc':
      return 'View Document';
    case 'image':
      return 'Open Full Image';
    case 'page':
      return 'Open Page';
    case 'website':
    default:
      return 'Open Link';
  }
}

function safeMaterialUrl(url?: string | null): string {
  if (!url) return '';
  return sanitizeBrandMaterialUrl(url);
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPLETE 24-TEMPLATE DESIGN SYSTEM
// Matches every canonical template ID in lib/profile/templateNormalization.ts
// ─────────────────────────────────────────────────────────────────────────────

export interface TemplateThemeSpec {
  id: string;
  name: string;
  tagline: string;
  isDark: boolean;
  layout?: 'stack' | 'standard';
  googleFonts: string;
  fontFamily: string;
  fontSerif?: string;
  fontMono?: string;
  pageBg: string;
  pageTextColor: string;
  accentColor: string;
  ambientGlow?: string;
  containerBg: string;
  containerBorder: string;
  containerRadius: string;
  containerShadow: string;
  previewCardBg: string;
  previewCardBorder: string;
  previewCardRadius: string;
  previewCardShadow?: string;
  btnPrimaryBg: string;
  btnPrimaryText: string;
  btnPrimaryHoverBg: string;
  btnPrimaryRadius: string;
  btnPrimaryShadow?: string;
  itemCardBg: string;
  itemCardBorder: string;
  itemCardHoverBorder: string;
  badgeBg: string;
  badgeText: string;
  profileCardBg: string;
  profileCardBorder: string;
  mutedTextColor: string;
  dividerBorder: string;
}

export const SHOWCASE_THEMES: Record<string, TemplateThemeSpec> = {
  // 01 — INDIVIDUAL
  'lover': {
    id: 'lover',
    name: 'The Lover',
    tagline: 'Romantic, emotional & expressive',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,600;0,700;1,400&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    fontSerif: "'Playfair Display', Georgia, serif",
    pageBg: '#FAF5F0',
    pageTextColor: '#26160F',
    accentColor: '#CF5628',
    containerBg: '#FFFDF9',
    containerBorder: '1.5px solid rgba(42, 23, 16, 0.12)',
    containerRadius: '32px',
    containerShadow: '0 16px 40px rgba(42, 23, 16, 0.08)',
    previewCardBg: '#FAF5F0',
    previewCardBorder: '1px solid rgba(207, 86, 40, 0.18)',
    previewCardRadius: '24px',
    previewCardShadow: '0 6px 20px rgba(42, 23, 16, 0.05)',
    btnPrimaryBg: '#CF5628',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#B34115',
    btnPrimaryRadius: '9999px',
    itemCardBg: '#FFFDF9',
    itemCardBorder: '1px solid rgba(42, 23, 16, 0.12)',
    itemCardHoverBorder: '#CF5628',
    badgeBg: '#F5E6DC',
    badgeText: '#9C360F',
    profileCardBg: '#FAF5F0',
    profileCardBorder: '1px solid rgba(42, 23, 16, 0.12)',
    mutedTextColor: 'rgba(38, 22, 15, 0.72)',
    dividerBorder: 'rgba(42, 23, 16, 0.12)',
  },
  'lone': {
    id: 'lone',
    name: 'The Lone',
    tagline: 'Quiet, cinematic solitude',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    pageBg: '#08090C',
    pageTextColor: '#F4EFE7',
    accentColor: '#3B82F6',
    ambientGlow: 'radial-gradient(ellipse at center, rgba(59, 130, 246, 0.18) 0%, rgba(18, 61, 255, 0.08) 50%, transparent 80%)',
    containerBg: 'rgba(13, 14, 18, 0.94)',
    containerBorder: '1px solid rgba(255, 255, 255, 0.09)',
    containerRadius: '32px',
    containerShadow: '0 25px 60px rgba(0, 0, 0, 0.7)',
    previewCardBg: 'rgba(255, 255, 255, 0.04)',
    previewCardBorder: '1px solid rgba(255, 255, 255, 0.1)',
    previewCardRadius: '24px',
    btnPrimaryBg: '#F4EFE7',
    btnPrimaryText: '#08090C',
    btnPrimaryHoverBg: '#FFFFFF',
    btnPrimaryRadius: '9999px',
    itemCardBg: 'rgba(255, 255, 255, 0.035)',
    itemCardBorder: '1px solid rgba(255, 255, 255, 0.08)',
    itemCardHoverBorder: '#3B82F6',
    badgeBg: 'rgba(59, 130, 246, 0.16)',
    badgeText: '#93C5FD',
    profileCardBg: 'rgba(255, 255, 255, 0.04)',
    profileCardBorder: '1px solid rgba(255, 255, 255, 0.1)',
    mutedTextColor: 'rgba(244, 239, 231, 0.68)',
    dividerBorder: 'rgba(255, 255, 255, 0.1)',
  },
  'energy': {
    id: 'energy',
    name: 'The Energy',
    tagline: 'Discipline, ambition & growth',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    pageBg: '#0C0C0E',
    pageTextColor: '#FAFAFA',
    accentColor: '#F59E0B',
    ambientGlow: 'radial-gradient(ellipse at center, rgba(245, 158, 11, 0.14) 0%, transparent 70%)',
    containerBg: '#141417',
    containerBorder: '2px solid #27272A',
    containerRadius: '20px',
    containerShadow: '0 20px 50px rgba(0, 0, 0, 0.8)',
    previewCardBg: '#1A1A1E',
    previewCardBorder: '1.5px solid #33333A',
    previewCardRadius: '16px',
    btnPrimaryBg: '#F59E0B',
    btnPrimaryText: '#0C0C0E',
    btnPrimaryHoverBg: '#D97706',
    btnPrimaryRadius: '8px',
    itemCardBg: '#18181B',
    itemCardBorder: '1px solid #2A2A2E',
    itemCardHoverBorder: '#F59E0B',
    badgeBg: 'rgba(245, 158, 11, 0.14)',
    badgeText: '#FCD34D',
    profileCardBg: '#18181B',
    profileCardBorder: '1.5px solid #27272A',
    mutedTextColor: '#A1A1AA',
    dividerBorder: '#27272A',
  },

  // 02 — STARTUP
  'rebellion': {
    id: 'rebellion',
    name: 'The Rebellion',
    tagline: 'Disruptive, anti-corporate & bold',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&display=swap');",
    fontFamily: "'Space Grotesk', -apple-system, sans-serif",
    fontMono: 'monospace',
    pageBg: '#0B0609',
    pageTextColor: '#FAF5ED',
    accentColor: '#D4AF72',
    containerBg: '#151013',
    containerBorder: '1.5px solid rgba(212, 175, 114, 0.35)',
    containerRadius: '20px',
    containerShadow: '0 20px 50px rgba(0, 0, 0, 0.7)',
    previewCardBg: '#1E171B',
    previewCardBorder: '1px solid rgba(250, 245, 237, 0.14)',
    previewCardRadius: '14px',
    btnPrimaryBg: '#D4AF72',
    btnPrimaryText: '#0B0609',
    btnPrimaryHoverBg: '#C49B59',
    btnPrimaryRadius: '8px',
    itemCardBg: '#1B1418',
    itemCardBorder: '1px solid rgba(250, 245, 237, 0.12)',
    itemCardHoverBorder: '#D4AF72',
    badgeBg: 'rgba(212, 175, 114, 0.16)',
    badgeText: '#F0D5A3',
    profileCardBg: '#181215',
    profileCardBorder: '1px solid rgba(212, 175, 114, 0.25)',
    mutedTextColor: '#C4B8B0',
    dividerBorder: 'rgba(250, 245, 237, 0.12)',
  },
  'vision': {
    id: 'vision',
    name: 'The Vision',
    tagline: 'Futuristic intelligence & technology',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    fontSerif: "'Space Grotesk', sans-serif",
    pageBg: '#050814',
    pageTextColor: '#F8FAFC',
    accentColor: '#38BDF8',
    ambientGlow: 'radial-gradient(ellipse at center, rgba(56, 189, 248, 0.2) 0%, rgba(14, 165, 233, 0.08) 50%, transparent 80%)',
    containerBg: 'rgba(15, 23, 42, 0.9)',
    containerBorder: '1px solid rgba(56, 189, 248, 0.25)',
    containerRadius: '28px',
    containerShadow: '0 20px 60px rgba(0, 0, 0, 0.7)',
    previewCardBg: 'rgba(30, 41, 59, 0.65)',
    previewCardBorder: '1px solid rgba(56, 189, 248, 0.2)',
    previewCardRadius: '20px',
    btnPrimaryBg: '#38BDF8',
    btnPrimaryText: '#050814',
    btnPrimaryHoverBg: '#0EA5E9',
    btnPrimaryRadius: '9999px',
    itemCardBg: 'rgba(30, 41, 59, 0.5)',
    itemCardBorder: '1px solid rgba(56, 189, 248, 0.16)',
    itemCardHoverBorder: '#38BDF8',
    badgeBg: 'rgba(56, 189, 248, 0.16)',
    badgeText: '#7DD3FC',
    profileCardBg: 'rgba(15, 23, 42, 0.85)',
    profileCardBorder: '1px solid rgba(56, 189, 248, 0.22)',
    mutedTextColor: '#94A3B8',
    dividerBorder: 'rgba(56, 189, 248, 0.16)',
  },
  'human': {
    id: 'human',
    name: 'The Human',
    tagline: 'Warm, community-driven & optimistic',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    pageBg: '#F4EDDC',
    pageTextColor: '#181A18',
    accentColor: '#123040',
    containerBg: '#FFFDF7',
    containerBorder: '1.5px solid rgba(24, 26, 24, 0.12)',
    containerRadius: '30px',
    containerShadow: '0 10px 35px rgba(24, 26, 24, 0.06)',
    previewCardBg: '#F4EDDC',
    previewCardBorder: '1px solid rgba(24, 26, 24, 0.12)',
    previewCardRadius: '22px',
    btnPrimaryBg: '#123040',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#1D465C',
    btnPrimaryRadius: '9999px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid rgba(24, 26, 24, 0.12)',
    itemCardHoverBorder: '#123040',
    badgeBg: 'rgba(18, 48, 64, 0.1)',
    badgeText: '#123040',
    profileCardBg: '#F4EDDC',
    profileCardBorder: '1px solid rgba(24, 26, 24, 0.12)',
    mutedTextColor: '#4E524E',
    dividerBorder: 'rgba(24, 26, 24, 0.12)',
  },

  // 03 — AGENCY
  'the-studio': {
    id: 'the-studio',
    name: 'The Studio',
    tagline: 'High-end creative & editorial design',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,500;0,600;0,700;1,400&family=Inter:wght@400;500;600&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    fontSerif: "'Playfair Display', Georgia, serif",
    pageBg: '#06100E',
    pageTextColor: '#F5EFE2',
    accentColor: '#E6C875',
    ambientGlow: 'radial-gradient(ellipse at center, rgba(230, 200, 117, 0.14) 0%, transparent 70%)',
    containerBg: '#0C1B18',
    containerBorder: '1px solid rgba(230, 200, 117, 0.22)',
    containerRadius: '26px',
    containerShadow: '0 20px 60px rgba(0, 0, 0, 0.65)',
    previewCardBg: 'rgba(245, 239, 226, 0.04)',
    previewCardBorder: '1px solid rgba(230, 200, 117, 0.18)',
    previewCardRadius: '20px',
    btnPrimaryBg: '#E6C875',
    btnPrimaryText: '#06100E',
    btnPrimaryHoverBg: '#D4B45E',
    btnPrimaryRadius: '9999px',
    itemCardBg: 'rgba(245, 239, 226, 0.04)',
    itemCardBorder: '1px solid rgba(230, 200, 117, 0.14)',
    itemCardHoverBorder: '#E6C875',
    badgeBg: 'rgba(230, 200, 117, 0.14)',
    badgeText: '#F0D998',
    profileCardBg: 'rgba(245, 239, 226, 0.04)',
    profileCardBorder: '1px solid rgba(230, 200, 117, 0.2)',
    mutedTextColor: '#C2BEB2',
    dividerBorder: 'rgba(230, 200, 117, 0.18)',
  },
  'the-machine': {
    id: 'the-machine',
    name: 'The Machine',
    tagline: 'Fast, data-driven & performance focused',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Inter:wght@400;500;600;700&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    fontMono: "'JetBrains Mono', monospace",
    pageBg: '#F0F9FF',
    pageTextColor: '#111827',
    accentColor: '#0D9488',
    containerBg: '#FFFFFF',
    containerBorder: '1px solid #CBD5E1',
    containerRadius: '18px',
    containerShadow: '0 10px 30px rgba(15, 23, 42, 0.06)',
    previewCardBg: '#F8FAFC',
    previewCardBorder: '1px solid #CBD5E1',
    previewCardRadius: '14px',
    btnPrimaryBg: '#0D9488',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#0F766E',
    btnPrimaryRadius: '8px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid #CBD5E1',
    itemCardHoverBorder: '#0D9488',
    badgeBg: 'rgba(13, 148, 136, 0.12)',
    badgeText: '#0F766E',
    profileCardBg: '#F8FAFC',
    profileCardBorder: '1px solid #CBD5E1',
    mutedTextColor: '#475569',
    dividerBorder: '#E2E8F0',
  },
  'the-club': {
    id: 'the-club',
    name: 'The Club',
    tagline: 'Trend-focused culture & creators',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    pageBg: '#050507',
    pageTextColor: '#F7F7F8',
    accentColor: '#E8FF00',
    ambientGlow: 'radial-gradient(ellipse at center, rgba(232, 255, 0, 0.12) 0%, transparent 70%)',
    containerBg: '#0E0E12',
    containerBorder: '1px solid rgba(232, 255, 0, 0.25)',
    containerRadius: '28px',
    containerShadow: '0 20px 60px rgba(0, 0, 0, 0.85)',
    previewCardBg: '#16161C',
    previewCardBorder: '1px solid rgba(255, 255, 255, 0.1)',
    previewCardRadius: '20px',
    btnPrimaryBg: '#E8FF00',
    btnPrimaryText: '#050507',
    btnPrimaryHoverBg: '#D2E600',
    btnPrimaryRadius: '9999px',
    itemCardBg: '#141419',
    itemCardBorder: '1px solid rgba(255, 255, 255, 0.1)',
    itemCardHoverBorder: '#E8FF00',
    badgeBg: 'rgba(232, 255, 0, 0.14)',
    badgeText: '#E8FF00',
    profileCardBg: '#121217',
    profileCardBorder: '1px solid rgba(232, 255, 0, 0.2)',
    mutedTextColor: '#A1A1AA',
    dividerBorder: 'rgba(255, 255, 255, 0.1)',
  },

  // 04 — ENTREPRENEUR
  'the-builder': {
    id: 'the-builder',
    name: 'The Builder',
    tagline: 'Focused, disciplined & productive',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    pageBg: '#E8EEF2',
    pageTextColor: '#141B19',
    accentColor: '#1D6B68',
    containerBg: '#FFFFFF',
    containerBorder: '1px solid #CBD5E1',
    containerRadius: '20px',
    containerShadow: '0 10px 30px rgba(20, 27, 25, 0.06)',
    previewCardBg: '#F4F7F9',
    previewCardBorder: '1px solid #CBD5E1',
    previewCardRadius: '14px',
    btnPrimaryBg: '#1D6B68',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#165452',
    btnPrimaryRadius: '10px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid #CBD5E1',
    itemCardHoverBorder: '#1D6B68',
    badgeBg: 'rgba(29, 107, 104, 0.12)',
    badgeText: '#165452',
    profileCardBg: '#F4F7F9',
    profileCardBorder: '1px solid #CBD5E1',
    mutedTextColor: '#475569',
    dividerBorder: '#E2E8F0',
  },
  'the-visionary': {
    id: 'the-visionary',
    name: 'The Visionary',
    tagline: 'Inspirational, executive & premium',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,600;0,700;1,400&family=Inter:wght@400;500;600&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    fontSerif: "'Playfair Display', Georgia, serif",
    pageBg: '#0B0B10',
    pageTextColor: '#F6F4EF',
    accentColor: '#B89B5E',
    ambientGlow: 'radial-gradient(ellipse at center, rgba(184, 155, 94, 0.18) 0%, transparent 75%)',
    containerBg: '#13131A',
    containerBorder: '1px solid rgba(184, 155, 94, 0.32)',
    containerRadius: '30px',
    containerShadow: '0 25px 60px rgba(0, 0, 0, 0.8)',
    previewCardBg: 'rgba(246, 244, 239, 0.04)',
    previewCardBorder: '1px solid rgba(184, 155, 94, 0.22)',
    previewCardRadius: '20px',
    btnPrimaryBg: '#B89B5E',
    btnPrimaryText: '#0B0B10',
    btnPrimaryHoverBg: '#A4874C',
    btnPrimaryRadius: '9999px',
    itemCardBg: 'rgba(246, 244, 239, 0.035)',
    itemCardBorder: '1px solid rgba(184, 155, 94, 0.18)',
    itemCardHoverBorder: '#B89B5E',
    badgeBg: 'rgba(184, 155, 94, 0.16)',
    badgeText: '#E5CFA0',
    profileCardBg: 'rgba(246, 244, 239, 0.04)',
    profileCardBorder: '1px solid rgba(184, 155, 94, 0.25)',
    mutedTextColor: '#C4C0B8',
    dividerBorder: 'rgba(184, 155, 94, 0.2)',
  },
  'the-hustler': {
    id: 'the-hustler',
    name: 'The Hustler',
    tagline: 'Energetic, fast-moving & bold',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    pageBg: '#07130E',
    pageTextColor: '#ECFDF5',
    accentColor: '#10B981',
    containerBg: '#0D2118',
    containerBorder: '1px solid rgba(16, 185, 129, 0.25)',
    containerRadius: '24px',
    containerShadow: '0 20px 50px rgba(0, 0, 0, 0.75)',
    previewCardBg: '#122B20',
    previewCardBorder: '1px solid rgba(16, 185, 129, 0.22)',
    previewCardRadius: '16px',
    btnPrimaryBg: '#10B981',
    btnPrimaryText: '#07130E',
    btnPrimaryHoverBg: '#059669',
    btnPrimaryRadius: '10px',
    itemCardBg: '#11271D',
    itemCardBorder: '1px solid rgba(16, 185, 129, 0.18)',
    itemCardHoverBorder: '#10B981',
    badgeBg: 'rgba(16, 185, 129, 0.16)',
    badgeText: '#6EE7B7',
    profileCardBg: '#10251B',
    profileCardBorder: '1px solid rgba(16, 185, 129, 0.22)',
    mutedTextColor: '#A7F3D0',
    dividerBorder: 'rgba(16, 185, 129, 0.18)',
  },

  // 05 — INFLUENCER
  'the-aesthete': {
    id: 'the-aesthete',
    name: 'The Aesthete',
    tagline: 'Elegant, curated & luxury magazine',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,500;0,600;0,700;1,400&family=Plus+Jakarta+Sans:wght@400;500;600&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    fontSerif: "'Playfair Display', Georgia, serif",
    pageBg: '#FAF7FF',
    pageTextColor: '#1F1635',
    accentColor: '#7C3AED',
    containerBg: '#FFFFFF',
    containerBorder: '1px solid #E9E0F8',
    containerRadius: '32px',
    containerShadow: '0 12px 40px rgba(31, 22, 53, 0.06)',
    previewCardBg: '#F6F1FE',
    previewCardBorder: '1px solid #E4D7FA',
    previewCardRadius: '24px',
    btnPrimaryBg: '#1F1635',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#372959',
    btnPrimaryRadius: '9999px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid #E9E0F8',
    itemCardHoverBorder: '#7C3AED',
    badgeBg: 'rgba(124, 58, 237, 0.1)',
    badgeText: '#6D28D9',
    profileCardBg: '#F6F1FE',
    profileCardBorder: '1px solid #E4D7FA',
    mutedTextColor: '#5B5074',
    dividerBorder: '#E9E0F8',
  },
  'the-creator': {
    id: 'the-creator',
    name: 'The Creator',
    tagline: 'Vibrant, motion-inspired video creator',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@600;700;800&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    pageBg: '#0A0A0D',
    pageTextColor: '#FAFAFA',
    accentColor: '#EC4899',
    ambientGlow: 'radial-gradient(ellipse at center, rgba(236, 72, 153, 0.18) 0%, transparent 75%)',
    containerBg: '#131319',
    containerBorder: '1px solid rgba(236, 72, 153, 0.28)',
    containerRadius: '28px',
    containerShadow: '0 20px 60px rgba(0, 0, 0, 0.75)',
    previewCardBg: '#1B1B24',
    previewCardBorder: '1px solid rgba(236, 72, 153, 0.2)',
    previewCardRadius: '20px',
    btnPrimaryBg: '#EC4899',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#DB2777',
    btnPrimaryRadius: '9999px',
    itemCardBg: '#181820',
    itemCardBorder: '1px solid rgba(236, 72, 153, 0.16)',
    itemCardHoverBorder: '#EC4899',
    badgeBg: 'rgba(236, 72, 153, 0.16)',
    badgeText: '#F9A8D4',
    profileCardBg: '#181820',
    profileCardBorder: '1px solid rgba(236, 72, 153, 0.22)',
    mutedTextColor: '#A1A1AA',
    dividerBorder: 'rgba(255, 255, 255, 0.1)',
  },
  'the-voice': {
    id: 'the-voice',
    name: 'The Voice',
    tagline: 'Opinion leader & storyteller',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,600;0,700;1,400&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
    fontSerif: "'Playfair Display', Georgia, serif",
    pageBg: '#FFFDF7',
    pageTextColor: '#1C1917',
    accentColor: '#EA580C',
    containerBg: '#FFFFFF',
    containerBorder: '1px solid #E7E5E4',
    containerRadius: '28px',
    containerShadow: '0 12px 40px rgba(28, 25, 23, 0.06)',
    previewCardBg: '#FAF7F0',
    previewCardBorder: '1px solid #E7E5E4',
    previewCardRadius: '22px',
    btnPrimaryBg: '#EA580C',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#C2410C',
    btnPrimaryRadius: '9999px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid #E7E5E4',
    itemCardHoverBorder: '#1C1917',
    badgeBg: 'rgba(234, 88, 12, 0.1)',
    badgeText: '#C2410C',
    profileCardBg: '#FAF7F0',
    profileCardBorder: '1px solid #E7E5E4',
    mutedTextColor: '#57534E',
    dividerBorder: '#E7E5E4',
  },

  // 06 — THE 9 SIGNATURE TEMPLATES
  'the-stack': {
    id: 'the-stack',
    name: 'The Stack',
    tagline: 'Dimensional stacked dossier cards',
    isDark: false,
    layout: 'stack',
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400..800;1,9..40,400&display=swap');",
    fontFamily: "'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    pageBg: '#F4F0E8',
    pageTextColor: '#171714',
    accentColor: '#C4693F',
    containerBg: '#ECE6D8',
    containerBorder: '1px solid rgba(23, 23, 20, 0.08)',
    containerRadius: '26px',
    containerShadow: '0 14px 40px rgba(42, 42, 39, 0.14), 0 2px 10px rgba(0, 0, 0, 0.05)',
    previewCardBg: '#C4693F',
    previewCardBorder: 'none',
    previewCardRadius: '26px',
    previewCardShadow: '0 14px 40px rgba(42, 42, 39, 0.14), 0 2px 10px rgba(0, 0, 0, 0.05)',
    btnPrimaryBg: '#171714',
    btnPrimaryText: '#ECE6D8',
    btnPrimaryHoverBg: '#2A2A27',
    btnPrimaryRadius: '14px',
    itemCardBg: 'rgba(255, 255, 255, 0.34)',
    itemCardBorder: '1px solid rgba(23, 23, 20, 0.1)',
    itemCardHoverBorder: '#171714',
    badgeBg: 'rgba(23, 23, 20, 0.12)',
    badgeText: '#171714',
    profileCardBg: '#2A2A27',
    profileCardBorder: 'none',
    mutedTextColor: 'rgba(23, 23, 20, 0.72)',
    dividerBorder: 'rgba(23, 23, 20, 0.14)',
  },
  'the-bookshelf': {
    id: 'the-bookshelf',
    name: 'The Bookshelf',
    tagline: 'Archival literary library',
    isDark: true,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,500;0,700;1,400&family=Inter:wght@400;500;600&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    fontSerif: "'Iowan Old Style', 'Playfair Display', Georgia, serif",
    pageBg: '#14110F',
    pageTextColor: '#F4EAD7',
    accentColor: '#D9B86C',
    containerBg: '#23180F',
    containerBorder: '2px solid #B8975A',
    containerRadius: '18px',
    containerShadow: '0 24px 60px rgba(0, 0, 0, 0.75)',
    previewCardBg: '#1B130C',
    previewCardBorder: '1px solid rgba(217, 184, 108, 0.35)',
    previewCardRadius: '14px',
    btnPrimaryBg: '#D9B86C',
    btnPrimaryText: '#14110F',
    btnPrimaryHoverBg: '#C7A455',
    btnPrimaryRadius: '8px',
    itemCardBg: '#1B130C',
    itemCardBorder: '1px solid rgba(217, 184, 108, 0.25)',
    itemCardHoverBorder: '#D9B86C',
    badgeBg: 'rgba(217, 184, 108, 0.18)',
    badgeText: '#F4DFAA',
    profileCardBg: '#1B130C',
    profileCardBorder: '1px solid rgba(217, 184, 108, 0.35)',
    mutedTextColor: '#E0D2B8',
    dividerBorder: 'rgba(217, 184, 108, 0.25)',
  },
  'the-cube': {
    id: 'the-cube',
    name: 'The Cube',
    tagline: 'Kinetic spatial computing card',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'DM Sans', -apple-system, sans-serif",
    pageBg: '#F2EFE6',
    pageTextColor: '#1C1C1A',
    accentColor: '#2C5AA0',
    containerBg: '#FFFFFF',
    containerBorder: '1.5px solid rgba(28, 28, 26, 0.14)',
    containerRadius: '24px',
    containerShadow: '0 20px 50px rgba(28, 28, 26, 0.1)',
    previewCardBg: '#F8F6F0',
    previewCardBorder: '1px solid rgba(44, 90, 160, 0.22)',
    previewCardRadius: '18px',
    btnPrimaryBg: '#2C5AA0',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#21457D',
    btnPrimaryRadius: '12px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid rgba(28, 28, 26, 0.12)',
    itemCardHoverBorder: '#2C5AA0',
    badgeBg: 'rgba(44, 90, 160, 0.12)',
    badgeText: '#21457D',
    profileCardBg: '#F8F6F0',
    profileCardBorder: '1px solid rgba(28, 28, 26, 0.12)',
    mutedTextColor: '#52524E',
    dividerBorder: 'rgba(28, 28, 26, 0.12)',
  },
  'the-monolith': {
    id: 'the-monolith',
    name: 'The Monolith',
    tagline: 'Architectural monolithic slabs',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'DM Sans', -apple-system, sans-serif",
    pageBg: '#ECE8DE',
    pageTextColor: '#1A1A17',
    accentColor: '#1D3B2F',
    containerBg: '#F7F4EC',
    containerBorder: '1px solid rgba(26, 26, 23, 0.14)',
    containerRadius: '18px',
    containerShadow: '0 18px 45px rgba(26, 26, 23, 0.08)',
    previewCardBg: '#ECE8DE',
    previewCardBorder: '1px solid rgba(29, 59, 47, 0.2)',
    previewCardRadius: '14px',
    btnPrimaryBg: '#1D3B2F',
    btnPrimaryText: '#F7F4EC',
    btnPrimaryHoverBg: '#142A21',
    btnPrimaryRadius: '10px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid rgba(26, 26, 23, 0.12)',
    itemCardHoverBorder: '#1D3B2F',
    badgeBg: 'rgba(29, 59, 47, 0.12)',
    badgeText: '#1D3B2F',
    profileCardBg: '#1D3B2F',
    profileCardBorder: 'none',
    mutedTextColor: '#4A4A44',
    dividerBorder: 'rgba(26, 26, 23, 0.14)',
  },
  'the-metro': {
    id: 'the-metro',
    name: 'The Metro',
    tagline: 'Transit route map aesthetic',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'DM Sans', -apple-system, sans-serif",
    fontMono: 'monospace',
    pageBg: '#F4F1EA',
    pageTextColor: '#1C1B19',
    accentColor: '#E5452B',
    containerBg: '#FFFFFF',
    containerBorder: '2px solid #1C1B19',
    containerRadius: '18px',
    containerShadow: '0 10px 0 rgba(28, 27, 25, 0.08)',
    previewCardBg: '#FAF8F4',
    previewCardBorder: '1.5px solid #1C1B19',
    previewCardRadius: '14px',
    btnPrimaryBg: '#E5452B',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#C7341C',
    btnPrimaryRadius: '10px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1.5px solid #D6D1C6',
    itemCardHoverBorder: '#E5452B',
    badgeBg: 'rgba(229, 69, 43, 0.12)',
    badgeText: '#B83019',
    profileCardBg: '#FAF8F4',
    profileCardBorder: '1.5px solid #1C1B19',
    mutedTextColor: '#524F49',
    dividerBorder: 'rgba(28, 27, 25, 0.14)',
  },
  'the-noren': {
    id: 'the-noren',
    name: 'The Noren',
    tagline: 'Dyed indigo & ivory paper dossier',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,500;0,700;1,400&family=DM+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'DM Sans', -apple-system, sans-serif",
    fontSerif: "'Playfair Display', Georgia, serif",
    pageBg: '#123432',
    pageTextColor: '#112220',
    accentColor: '#E0734F',
    containerBg: '#F3EFE6',
    containerBorder: '1px solid rgba(17, 34, 32, 0.16)',
    containerRadius: '20px',
    containerShadow: '0 24px 60px rgba(0, 0, 0, 0.45)',
    previewCardBg: '#FAF8F2',
    previewCardBorder: '1px solid rgba(17, 34, 32, 0.14)',
    previewCardRadius: '14px',
    btnPrimaryBg: '#123432',
    btnPrimaryText: '#F3EFE6',
    btnPrimaryHoverBg: '#1D4D4A',
    btnPrimaryRadius: '10px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid rgba(17, 34, 32, 0.14)',
    itemCardHoverBorder: '#E0734F',
    badgeBg: 'rgba(224, 115, 79, 0.15)',
    badgeText: '#9E3E20',
    profileCardBg: '#EAE4D6',
    profileCardBorder: '1px solid rgba(17, 34, 32, 0.14)',
    mutedTextColor: '#3E524F',
    dividerBorder: 'rgba(17, 34, 32, 0.14)',
  },
  'the-desktop': {
    id: 'the-desktop',
    name: 'The Desktop',
    tagline: 'Retro 90s OS workstation',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600;700&display=swap');",
    fontFamily: "'IBM Plex Mono', monospace",
    fontMono: "'IBM Plex Mono', monospace",
    pageBg: '#4F8F8A',
    pageTextColor: '#111111',
    accentColor: '#1D2D5C',
    containerBg: '#D8D2C2',
    containerBorder: '2px solid #111111',
    containerRadius: '4px',
    containerShadow: '6px 6px 0 rgba(17, 17, 17, 0.45)',
    previewCardBg: '#FFFFFF',
    previewCardBorder: '2px solid #111111',
    previewCardRadius: '4px',
    btnPrimaryBg: '#1D2D5C',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#142044',
    btnPrimaryRadius: '4px',
    itemCardBg: '#EFEBE0',
    itemCardBorder: '2px solid #111111',
    itemCardHoverBorder: '#1D2D5C',
    badgeBg: 'rgba(29, 45, 92, 0.14)',
    badgeText: '#1D2D5C',
    profileCardBg: '#EFEBE0',
    profileCardBorder: '2px solid #111111',
    mutedTextColor: '#3D3B36',
    dividerBorder: '#9A9486',
  },
  'the-calendar': {
    id: 'the-calendar',
    name: 'The Calendar',
    tagline: 'Daily tear-off pad aesthetic',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap');",
    fontFamily: "'DM Sans', -apple-system, sans-serif",
    pageBg: '#2D3A35',
    pageTextColor: '#1A1A18',
    accentColor: '#D94A38',
    containerBg: '#FBF7EE',
    containerBorder: '1px solid rgba(26, 26, 24, 0.16)',
    containerRadius: '18px',
    containerShadow: '0 24px 60px rgba(0, 0, 0, 0.42)',
    previewCardBg: '#FFFFFF',
    previewCardBorder: '1px solid rgba(26, 26, 24, 0.12)',
    previewCardRadius: '14px',
    btnPrimaryBg: '#D94A38',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#B83929',
    btnPrimaryRadius: '10px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid rgba(26, 26, 24, 0.12)',
    itemCardHoverBorder: '#D94A38',
    badgeBg: 'rgba(217, 74, 56, 0.12)',
    badgeText: '#A83223',
    profileCardBg: '#F2ECE0',
    profileCardBorder: '1px solid rgba(26, 26, 24, 0.12)',
    mutedTextColor: '#52504A',
    dividerBorder: 'rgba(26, 26, 24, 0.14)',
  },
  'the-bento': {
    id: 'the-bento',
    name: 'The Bento',
    tagline: 'Modular asymmetric bento grid',
    isDark: false,
    googleFonts: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');",
    fontFamily: "'Inter', -apple-system, sans-serif",
    pageBg: '#F4F4F5',
    pageTextColor: '#09090B',
    accentColor: '#4F46E5',
    containerBg: '#FFFFFF',
    containerBorder: '1px solid #E4E4E7',
    containerRadius: '28px',
    containerShadow: '0 10px 35px rgba(9, 9, 11, 0.05)',
    previewCardBg: '#FAFAFA',
    previewCardBorder: '1px solid #E4E4E7',
    previewCardRadius: '22px',
    btnPrimaryBg: '#4F46E5',
    btnPrimaryText: '#FFFFFF',
    btnPrimaryHoverBg: '#4338CA',
    btnPrimaryRadius: '14px',
    itemCardBg: '#FFFFFF',
    itemCardBorder: '1px solid #E4E4E7',
    itemCardHoverBorder: '#4F46E5',
    badgeBg: 'rgba(79, 70, 229, 0.12)',
    badgeText: '#4338CA',
    profileCardBg: '#FAFAFA',
    profileCardBorder: '1px solid #E4E4E7',
    mutedTextColor: '#52525B',
    dividerBorder: '#E4E4E7',
  },
};

export function resolveShowcaseTheme(
  rawId?: string | null,
  profileAccentColor?: string | null,
  colorMode?: 'light' | 'dark' | null
): TemplateThemeSpec {
  const canonicalId = normalizeTemplateId(rawId);
  const base = SHOWCASE_THEMES[canonicalId] || SHOWCASE_THEMES['lone'];

  const hasCustomAccent = Boolean(profileAccentColor && profileAccentColor.trim());
  const normalizedCustomAccent = hasCustomAccent ? normalizeHex(profileAccentColor, '') : '';
  const validAccent = /^#[0-9A-F]{6}$/.test(normalizedCustomAccent) ? normalizedCustomAccent : '';

  let spec: TemplateThemeSpec = { ...base };

  // Support explicit dark mode for The Bento
  if (canonicalId === 'the-bento' && colorMode === 'dark') {
    spec = {
      ...spec,
      isDark: true,
      pageBg: '#09090B',
      pageTextColor: '#FAFAFA',
      containerBg: '#18181B',
      containerBorder: '1px solid rgba(255, 255, 255, 0.12)',
      previewCardBg: '#27272A',
      previewCardBorder: '1px solid rgba(255, 255, 255, 0.12)',
      itemCardBg: '#1F1F23',
      itemCardBorder: '1px solid rgba(255, 255, 255, 0.12)',
      profileCardBg: '#202024',
      profileCardBorder: '1px solid rgba(255, 255, 255, 0.12)',
      mutedTextColor: '#CBD5E1',
      dividerBorder: 'rgba(255, 255, 255, 0.12)',
    };
  }

  if (validAccent) {
    if (canonicalId === 'the-stack') {
      spec = {
        ...spec,
        accentColor: validAccent,
        previewCardBg: validAccent,
      };
    } else {
      const surfaceBg = spec.containerBg.startsWith('#') ? spec.containerBg : spec.pageBg;
      const accessible = solveAccessibleAccent(validAccent, surfaceBg, 4.5, spec.accentColor);
      spec = {
        ...spec,
        accentColor: accessible,
        btnPrimaryBg: validAccent,
        btnPrimaryText: pickReadableText(validAccent),
        btnPrimaryHoverBg: validAccent,
        itemCardHoverBorder: accessible,
        badgeText: accessible,
      };
    }
  }

  return spec;
}

function resolveActivityVariant(templateId: string): VariantKey {
  if (templateId in VARIANT_CONFIGS) {
    return templateId as VariantKey;
  }
  return 'default';
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPONENT: BRAND MATERIALS PAGE VIEW
// ─────────────────────────────────────────────────────────────────────────────

export default function BrandMaterialsPageView({
  subdomain,
  slug,
  pageData,
  profile,
  liveTemplate,
  profileAccentColor,
  profileColorMode,
  livePost,
  searchParams,
  followReminder,
}: Props) {
  const [copiedContent, setCopiedContent] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<MaterialItem | null>(null);
  const [avatarError, setAvatarError] = useState(false);
  const [profileUrl, setProfileUrl] = useState(`/u/${subdomain}`);

  // Avoid hydration mismatch while resolving clean root link on custom subdomains
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hostname.endsWith('.unool.co')) {
      setProfileUrl('/');
    } else {
      setProfileUrl(`/u/${subdomain}`);
    }
  }, [subdomain]);

  // Close image lightbox on Escape
  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage]);

  const avatarSrc = profile?.avatarUrl ? sanitizeBrandMaterialUrl(profile.avatarUrl) : '';
  const displayName = profile?.name || `@${subdomain}`;
  const displaySubtitle = profile?.role || profile?.headline || '';

  // Template precedence: explicit ?template= preview param -> live profile template -> saved non-auto template -> 'lone'
  const templateOverrideParam = searchParams?.template ? String(searchParams.template).trim() : null;
  const savedPageTemplate =
    pageData.theme?.template && pageData.theme.template.trim().toLowerCase() !== 'auto'
      ? pageData.theme.template
      : undefined;
  const activeTemplateId = normalizeTemplateId(
    templateOverrideParam || liveTemplate || savedPageTemplate || 'lone'
  );
  const theme = useMemo(
    () => resolveShowcaseTheme(activeTemplateId, profileAccentColor, profileColorMode),
    [activeTemplateId, profileAccentColor, profileColorMode]
  );

  const materials = useMemo(() => {
    return (pageData.materials || []).map((m) => ({
      ...m,
      url: safeMaterialUrl(m.url),
      thumbnailUrl: m.thumbnailUrl ? safeMaterialUrl(m.thumbnailUrl) : undefined,
    }));
  }, [pageData.materials]);

  // Query parameter match for initial active material
  const rawTargetQuery =
    searchParams?.item || searchParams?.file || searchParams?.product || searchParams?.material || '';
  const targetSlug = String(rawTargetQuery).trim();

  const initialMaterialId = useMemo(() => {
    if (materials.length === 0) return '';
    if (!targetSlug) return materials[0].id;
    const qLower = targetSlug.toLowerCase();
    const match = materials.find((m) => {
      const slugTitle = (m.title || '').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      return (
        m.id.toLowerCase() === qLower ||
        slugTitle === qLower ||
        slugTitle.includes(qLower) ||
        qLower.includes(slugTitle) ||
        (m.title || '').toLowerCase().includes(qLower)
      );
    });
    return (match || materials[0]).id;
  }, [materials, targetSlug]);

  const [selectedMaterialId, setSelectedMaterialId] = useState<string>(initialMaterialId);

  useEffect(() => {
    if (initialMaterialId) {
      setSelectedMaterialId(initialMaterialId);
    }
  }, [initialMaterialId]);

  const selectedMaterial = useMemo(() => {
    if (materials.length === 0) return null;
    return materials.find((m) => m.id === selectedMaterialId) || materials[0];
  }, [materials, selectedMaterialId]);

  const otherMaterials = useMemo(() => {
    if (!selectedMaterial) return [];
    return materials.filter((m) => m.id !== selectedMaterial.id);
  }, [materials, selectedMaterial]);

  const cleanedTitle = cleanDisplayTitle(
    pageData.title,
    selectedMaterial?.title || `${displayName} Resources`
  );
  const cleanedTagline = cleanDisplayTagline(pageData.tagline);
  const sanitizedPrimaryCtaUrl = sanitizeBrandMaterialCtaUrl(pageData.primary_cta_url);
  const showSeparatePrimaryCta =
    Boolean(sanitizedPrimaryCtaUrl) &&
    sanitizedPrimaryCtaUrl !== selectedMaterial?.url &&
    !materials.some((m) => m.url && m.url === sanitizedPrimaryCtaUrl);

  const copyTextContent = (text: string) => {
    if (typeof window !== 'undefined' && text && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
      setCopiedContent(true);
      setTimeout(() => setCopiedContent(false), 2000);
    }
  };

  const getMaterialIcon = (type: MaterialItem['type'], color: string) => {
    switch (type) {
      case 'image':
        return <ImageIcon className="w-5 h-5" style={{ color }} />;
      case 'text':
        return <AlignLeft className="w-5 h-5" style={{ color }} />;
      case 'pdf':
        return <FileText className="w-5 h-5" style={{ color }} />;
      case 'doc':
        return <File className="w-5 h-5" style={{ color }} />;
      case 'website':
      case 'page':
      default:
        return <Globe className="w-5 h-5" style={{ color }} />;
    }
  };

  const followReminderModal =
    followReminder?.enabled && followReminder.igUsername ? (
      <FollowReminderPopup
        igUsername={followReminder.igUsername}
        creatorName={displayName}
        avatarUrl={avatarSrc}
        message={followReminder.message}
        accentColor={theme.accentColor}
      />
    ) : null;

  const lightboxModal = lightboxImage && lightboxImage.url ? (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={lightboxImage.title}
      onClick={() => setLightboxImage(null)}
    >
      <button
        type="button"
        onClick={() => setLightboxImage(null)}
        aria-label="Close image preview"
        className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors"
      >
        <X className="w-5 h-5" />
      </button>
      <div
        className="max-w-5xl max-h-[90vh] flex flex-col items-center gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <img
          src={lightboxImage.url}
          alt={lightboxImage.title}
          className="max-w-full max-h-[82vh] rounded-xl object-contain shadow-2xl"
        />
        <p className="text-sm font-medium text-white/90 text-center">{lightboxImage.title}</p>
      </div>
    </div>
  ) : null;

  // ───────────────────────────────────────────────────────────────────────────
  // SIGNATURE LAYOUT: THE STACK
  // Matches components/profile/templates/persona/the-stack/index.tsx
  // ───────────────────────────────────────────────────────────────────────────
  if (activeTemplateId === 'the-stack') {
    const stackAccentBg = theme.accentColor || '#C4693F';
    const stackAccentInk = pickReadableText(stackAccentBg);
    const isAccentDark = stackAccentInk === '#FFFFFF';
    const stackLinkSurface = isAccentDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.34)';
    const stackLinkBorder = isAccentDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(23, 23, 20, 0.14)';

    const stackExtraCss = `
      ${theme.googleFonts}
      .stack-bm-btn {
        border: 1px solid rgba(236, 230, 216, 0.35);
        border-radius: 14px;
        color: #ECE6D8;
        background: rgba(255, 255, 255, 0.05);
        transition: background 0.18s ease, color 0.18s ease, border-color 0.18s ease;
      }
      .stack-bm-btn:hover {
        background: #ECE6D8;
        color: #171714;
        border-color: #ECE6D8;
      }
    `;

    const stackCards: StackDeckCardItem[] = [
      {
        id: 'identity',
        title: cleanedTitle,
        inkHex: '#171714',
        className: 'stack-bm-card',
        style: { backgroundColor: '#ECE6D8', color: '#171714' },
        ariaLabel: 'Creator Identity',
        content: (
          <div className="flex flex-col flex-1 gap-5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <Link href={profileUrl} className="flex items-center gap-3 min-w-0 group no-underline text-inherit">
                <div className="w-12 h-12 rounded-2xl overflow-hidden bg-white shrink-0 border border-black/10 flex items-center justify-center shadow-sm">
                  {avatarSrc && !avatarError ? (
                    <img
                      src={avatarSrc}
                      alt={displayName}
                      className="w-full h-full object-cover"
                      onError={() => setAvatarError(true)}
                    />
                  ) : (
                    <span className="text-sm font-bold uppercase text-[#171714]">
                      {displayName.charAt(0).toUpperCase()}
                    </span>
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-bold text-sm sm:text-base text-[#171714] truncate">
                    <span className="truncate">{displayName}</span>
                    <BadgeCheck className="w-4 h-4 shrink-0 text-[#171714]" />
                  </div>
                  {displaySubtitle && (
                    <div className="text-xs text-[#171714]/70 truncate">{displaySubtitle}</div>
                  )}
                </div>
              </Link>

              <Link
                href={profileUrl}
                className="text-xs font-semibold px-3 py-1.5 rounded-full bg-black/5 hover:bg-black/10 text-[#171714] transition-colors shrink-0 no-underline"
              >
                @{subdomain}
              </Link>
            </div>

            <div className="mt-4 pt-5 border-t border-black/10 my-auto space-y-3">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-[1.15] text-[#171714]">
                {cleanedTitle}
              </h1>
              {cleanedTagline && (
                <p className="text-sm sm:text-base leading-relaxed text-[#171714]/80">
                  {cleanedTagline}
                </p>
              )}
              {pageData.description && (
                <p className="text-sm leading-relaxed text-[#171714]/75 whitespace-pre-line">
                  {pageData.description}
                </p>
              )}
            </div>
          </div>
        ),
      },
      {
        id: 'resources',
        title: 'Resources & Links',
        inkHex: stackAccentInk,
        className: 'stack-bm-card',
        style: { backgroundColor: stackAccentBg, color: stackAccentInk },
        isDarkScrollbar: isAccentDark,
        ariaLabel: 'Resources and Links',
        content: (
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2
                className="text-[11px] font-bold uppercase tracking-[0.25em] opacity-90 m-0"
                style={{ color: stackAccentInk }}
              >
                Resources &amp; Links
              </h2>
              {materials.length > 1 && (
                <span className="text-[11px] font-semibold opacity-80">
                  {materials.length} items
                </span>
              )}
            </div>

            {selectedMaterial ? (
              <div className="flex flex-col gap-3">
                {/* Image preview */}
                {selectedMaterial.type === 'image' && selectedMaterial.url && (
                  <div
                    className="rounded-[20px] p-4 sm:p-5 flex flex-col gap-4"
                    style={{
                      backgroundColor: stackLinkSurface,
                      border: `1px solid ${stackLinkBorder}`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setLightboxImage(selectedMaterial)}
                      className="relative group w-full rounded-2xl overflow-hidden bg-black/10 flex items-center justify-center cursor-zoom-in border-0 p-0"
                      aria-label={`Zoom ${selectedMaterial.title}`}
                    >
                      <img
                        src={selectedMaterial.url}
                        alt={selectedMaterial.title}
                        className="w-full max-h-[420px] object-contain mx-auto"
                      />
                      <span className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-[#171714]/85 text-[#ECE6D8] opacity-90 group-hover:opacity-100 transition-opacity">
                        <ZoomIn className="w-3.5 h-3.5" />
                        <span>View Larger</span>
                      </span>
                    </button>
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div className="min-w-0">
                        <h3 className="text-lg font-bold leading-snug m-0" style={{ color: stackAccentInk }}>
                          {selectedMaterial.title}
                        </h3>
                        <div className="text-xs opacity-85 mt-0.5 flex items-center gap-2 flex-wrap">
                          <span>{getFriendlyTypeLabel(selectedMaterial.type)}</span>
                          {selectedMaterial.size && <span>• {selectedMaterial.size}</span>}
                          {selectedMaterial.category && <span>• {selectedMaterial.category}</span>}
                        </div>
                        {selectedMaterial.description && (
                          <p className="text-xs sm:text-sm opacity-85 mt-1.5 m-0">
                            {selectedMaterial.description}
                          </p>
                        )}
                      </div>
                      <a
                        href={selectedMaterial.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-[#171714] text-[#ECE6D8] hover:bg-[#2A2A27] transition-colors shrink-0 no-underline"
                      >
                        <span>{getPrimaryActionLabel(selectedMaterial.type)}</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                )}

                {/* Text note / guide preview */}
                {selectedMaterial.type === 'text' && (
                  <div
                    className="rounded-[20px] p-5 sm:p-6 flex flex-col gap-4"
                    style={{
                      backgroundColor: '#FFFDF9',
                      color: '#171714',
                      border: '1px solid rgba(23, 23, 20, 0.12)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="min-w-0">
                        <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#171714]/60 mb-1">
                          {getFriendlyTypeLabel(selectedMaterial.type)}
                        </div>
                        <h3 className="text-lg sm:text-xl font-bold text-[#171714] m-0">
                          {selectedMaterial.title}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          copyTextContent(selectedMaterial.content || selectedMaterial.description || '')
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#171714] text-[#ECE6D8] hover:bg-[#2A2A27] transition-colors shrink-0 cursor-pointer"
                      >
                        {copiedContent ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedContent ? 'Copied' : 'Copy Text'}</span>
                      </button>
                    </div>
                    <div className="text-sm sm:text-[15px] leading-relaxed whitespace-pre-wrap text-[#171714]/90 select-text">
                      {selectedMaterial.content || selectedMaterial.description}
                    </div>
                  </div>
                )}

                {/* Website / PDF / Doc / Page primary tactile card */}
                {selectedMaterial.type !== 'image' && selectedMaterial.type !== 'text' && (
                  <div
                    className="rounded-[20px] p-5 sm:p-6 flex flex-col gap-4"
                    style={{
                      backgroundColor: stackLinkSurface,
                      border: `1px solid ${stackLinkBorder}`,
                    }}
                  >
                    <div className="flex items-start gap-4">
                      <div className="w-12 h-12 rounded-[14px] bg-[#171714] text-[#ECE6D8] flex items-center justify-center shrink-0">
                        {getMaterialIcon(selectedMaterial.type, '#ECE6D8')}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <span
                            className="text-[10px] font-bold uppercase tracking-[0.14em] px-2 py-0.5 rounded-md"
                            style={{
                              backgroundColor: isAccentDark
                                ? 'rgba(255,255,255,0.18)'
                                : 'rgba(23,23,20,0.12)',
                              color: stackAccentInk,
                            }}
                          >
                            {getFriendlyTypeLabel(selectedMaterial.type)}
                          </span>
                          {selectedMaterial.size && (
                            <span className="text-[11px] font-medium opacity-80">
                              {selectedMaterial.size}
                            </span>
                          )}
                          {selectedMaterial.category && (
                            <span className="text-[11px] font-medium opacity-80">
                              {selectedMaterial.category}
                            </span>
                          )}
                        </div>
                        <h3 className="text-xl sm:text-2xl font-bold tracking-tight leading-snug m-0 break-words" style={{ color: stackAccentInk }}>
                          {selectedMaterial.title}
                        </h3>
                        {selectedMaterial.url && (
                          <p className="text-xs font-medium opacity-85 mt-1 m-0 break-all">
                            {selectedMaterial.type === 'website' || selectedMaterial.type === 'page'
                              ? cleanDisplayUrl(selectedMaterial.url)
                              : selectedMaterial.title}
                          </p>
                        )}
                        {selectedMaterial.description && (
                          <p className="text-sm leading-relaxed opacity-90 mt-2 m-0">
                            {selectedMaterial.description}
                          </p>
                        )}
                      </div>
                    </div>

                    {selectedMaterial.url && (
                      <a
                        href={selectedMaterial.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-[14px] text-sm font-bold bg-[#171714] text-[#ECE6D8] hover:bg-[#2A2A27] transition-all no-underline shadow-sm"
                      >
                        {selectedMaterial.type === 'pdf' || selectedMaterial.type === 'doc' ? (
                          <Download className="w-4 h-4" />
                        ) : (
                          <ExternalLink className="w-4 h-4" />
                        )}
                        <span>{getPrimaryActionLabel(selectedMaterial.type)}</span>
                      </a>
                    )}
                  </div>
                )}

                {/* Other resources inside the same Stack card */}
                {otherMaterials.length > 0 && (
                  <div className="flex flex-col gap-2 pt-1">
                    {otherMaterials.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelectedMaterialId(item.id)}
                        className="w-full text-left rounded-[16px] p-3.5 flex items-center gap-3.5 transition-all cursor-pointer border-0"
                        style={{
                          backgroundColor: stackLinkSurface,
                          color: stackAccentInk,
                          border: `1px solid ${stackLinkBorder}`,
                        }}
                      >
                        <div className="w-10 h-10 rounded-xl bg-[#171714] text-[#ECE6D8] flex items-center justify-center shrink-0">
                          {getMaterialIcon(item.type, '#ECE6D8')}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-sm truncate">{item.title}</div>
                          <div className="text-[11px] opacity-80 truncate">
                            {getFriendlyTypeLabel(item.type)}
                            {item.type === 'website' && item.url
                              ? ` · ${cleanDisplayUrl(item.url)}`
                              : item.size
                                ? ` · ${item.size}`
                                : ''}
                          </div>
                        </div>
                        <span className="text-[10px] font-bold uppercase tracking-[0.12em] px-2.5 py-1 rounded-lg bg-black/10 shrink-0">
                          View
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Secondary page-level CTA if distinct from materials */}
                {showSeparatePrimaryCta && sanitizedPrimaryCtaUrl && (
                  <a
                    href={sanitizedPrimaryCtaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full rounded-[16px] p-3.5 flex items-center justify-between gap-3 transition-all no-underline"
                    style={{
                      backgroundColor: stackLinkSurface,
                      color: stackAccentInk,
                      border: `1px solid ${stackLinkBorder}`,
                    }}
                  >
                    <span className="font-bold text-sm truncate">
                      {pageData.primary_cta_label || 'Visit Official Link'}
                    </span>
                    <ExternalLink className="w-4 h-4 shrink-0" />
                  </a>
                )}
              </div>
            ) : (
              <div
                className="p-8 text-center rounded-[20px] text-sm font-medium opacity-85"
                style={{
                  backgroundColor: stackLinkSurface,
                  border: `1px dashed ${stackLinkBorder}`,
                }}
              >
                No resources published for this post yet.
              </div>
            )}
          </div>
        ),
      },
    ];

    if (livePost) {
      stackCards.push({
        id: 'live-post',
        title: 'Live Post',
        inkHex: '#171714',
        className: 'stack-bm-card',
        style: { backgroundColor: '#8C9A73', color: '#171714' },
        ariaLabel: 'Live Post',
        content: (
          <div className="flex flex-col gap-3">
            <h2 className="text-[11px] font-bold uppercase tracking-[0.25em] text-[#171714]/90 m-0">
              Live Post
            </h2>
            <RecentActivitySection
              activity={livePost}
              variant="the-stack"
              isDark={false}
              accentColor="#171714"
            />
          </div>
        ),
      });
    }

    stackCards.push({
      id: 'creator',
      title: 'Creator Profile',
      inkHex: '#ECE6D8',
      className: 'stack-bm-card',
      style: { backgroundColor: '#2A2A27', color: '#ECE6D8' },
      isDarkScrollbar: true,
      ariaLabel: 'Creator Profile',
      content: (
        <div className="flex flex-col flex-1 gap-5">
          <h2 className="text-[11px] font-bold uppercase tracking-[0.25em] text-[#ECE6D8]/80 m-0">
            Creator Profile
          </h2>

          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl overflow-hidden bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              {avatarSrc && !avatarError ? (
                <img
                  src={avatarSrc}
                  alt={displayName}
                  className="w-full h-full object-cover"
                  onError={() => setAvatarError(true)}
                />
              ) : (
                <span className="text-sm font-bold uppercase text-[#ECE6D8]">
                  {displayName.charAt(0).toUpperCase()}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 font-bold text-base text-[#ECE6D8]">
                <span className="truncate">{displayName}</span>
                <BadgeCheck className="w-4 h-4 shrink-0 text-[#ECE6D8]" />
              </div>
              {displaySubtitle && (
                <p className="text-xs text-[#ECE6D8]/75 mt-0.5 m-0">{displaySubtitle}</p>
              )}
              {profile?.bio && (
                <p className="text-xs sm:text-sm text-[#ECE6D8]/75 mt-2 m-0 line-clamp-2 leading-relaxed">
                  {profile.bio}
                </p>
              )}
            </div>
          </div>

          <Link
            href={profileUrl}
            className="stack-bm-btn w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold no-underline"
          >
            <span>Visit Full Profile</span>
            <ArrowRight className="w-4 h-4" />
          </Link>

          <footer className="mt-auto pt-4 border-t border-[#ECE6D8]/15 text-xs text-[#ECE6D8]/70 flex items-center justify-between gap-3">
            <span>&copy; {new Date().getFullYear()} {displayName}</span>
            <Link
              href={profileUrl}
              className="text-[#ECE6D8]/80 hover:text-[#ECE6D8] underline underline-offset-4 transition-colors"
            >
              @{subdomain}
            </Link>
          </footer>
        </div>
      ),
    });

    return (
      <StackDeck
        cards={stackCards}
        disabled={Boolean(lightboxImage)}
        wrapClassName="w-full min-h-screen antialiased"
        wrapStyle={{
          backgroundColor: '#F4F0E8',
          color: '#171714',
          fontFamily: theme.fontFamily,
        }}
        extraCss={stackExtraCss}
      >
        {lightboxModal}
        {followReminderModal}
      </StackDeck>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // STANDARD THEMED LAYOUT (ALL OTHER 23 TEMPLATES)
  // ───────────────────────────────────────────────────────────────────────────
  const activityVariant = resolveActivityVariant(activeTemplateId);

  return (
    <div
      className="w-full min-h-screen antialiased flex flex-col items-center justify-start p-4 sm:p-6 md:p-10 lg:p-12 relative overflow-x-hidden"
      style={{
        backgroundColor: theme.pageBg,
        color: theme.pageTextColor,
        fontFamily: theme.fontFamily,
      }}
    >
      <style
        dangerouslySetInnerHTML={{
          __html: `
            ${theme.googleFonts}
            .showcase-font-serif {
              font-family: ${theme.fontSerif || theme.fontFamily};
            }
            .showcase-btn-primary {
              background: ${theme.btnPrimaryBg};
              color: ${theme.btnPrimaryText};
              border-radius: ${theme.btnPrimaryRadius};
              transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
            }
            .showcase-btn-primary:hover {
              opacity: 0.92;
              transform: translateY(-1px);
            }
          `,
        }}
      />

      {theme.ambientGlow && (
        <div
          className="pointer-events-none fixed top-[-100px] left-1/2 -translate-x-1/2 w-[900px] h-[550px] blur-[140px] opacity-35 rounded-full"
          style={{ background: theme.ambientGlow }}
        />
      )}

      <div
        className="w-full max-w-[760px] relative z-10 overflow-hidden flex flex-col gap-7 py-7 md:py-11 px-5 sm:px-8 md:px-11 transition-all duration-300"
        style={{
          backgroundColor: theme.containerBg,
          border: theme.containerBorder,
          borderRadius: theme.containerRadius,
          boxShadow: theme.containerShadow,
        }}
      >
        {/* ── CREATOR IDENTITY BAR ── */}
        <div
          className="flex items-center justify-between gap-3 pb-5 flex-wrap"
          style={{ borderBottom: `1px solid ${theme.dividerBorder}` }}
        >
          <Link href={profileUrl} className="flex items-center gap-3 min-w-0 no-underline text-inherit">
            <div
              className="w-11 h-11 rounded-full overflow-hidden flex items-center justify-center shrink-0"
              style={{
                backgroundColor: theme.isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.06)',
                border: `1px solid ${theme.dividerBorder}`,
              }}
            >
              {avatarSrc && !avatarError ? (
                <img
                  src={avatarSrc}
                  alt={displayName}
                  className="w-full h-full object-cover"
                  onError={() => setAvatarError(true)}
                />
              ) : (
                <span className="text-sm font-bold uppercase" style={{ color: theme.pageTextColor }}>
                  {displayName.charAt(0).toUpperCase()}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="font-bold text-sm sm:text-base flex items-center gap-1.5" style={{ color: theme.pageTextColor }}>
                <span className="truncate">{displayName}</span>
                <BadgeCheck className="w-4 h-4 shrink-0" style={{ color: theme.accentColor }} />
              </div>
              {displaySubtitle && (
                <div className="text-xs truncate" style={{ color: theme.mutedTextColor }}>
                  {displaySubtitle}
                </div>
              )}
            </div>
          </Link>

          <Link
            href={profileUrl}
            className="text-xs font-semibold px-3.5 py-1.5 rounded-full transition-opacity hover:opacity-80 no-underline"
            style={{
              backgroundColor: theme.badgeBg,
              color: theme.badgeText,
            }}
          >
            @{subdomain}
          </Link>
        </div>

        {/* ── HERO HEADER ── */}
        <section className="flex flex-col items-start gap-2.5">
          <h1
            className="showcase-font-serif text-3xl sm:text-4xl font-bold tracking-tight leading-[1.15] m-0"
            style={{ color: theme.pageTextColor }}
          >
            {cleanedTitle}
          </h1>

          {cleanedTagline && (
            <p className="text-base sm:text-lg leading-relaxed m-0" style={{ color: theme.mutedTextColor }}>
              {cleanedTagline}
            </p>
          )}

          {pageData.description && (
            <p className="text-sm leading-relaxed m-0 whitespace-pre-line" style={{ color: theme.mutedTextColor }}>
              {pageData.description}
            </p>
          )}
        </section>

        {/* ── PRIMARY RESOURCE CARD ── */}
        {selectedMaterial ? (
          <section
            className="p-6 sm:p-7 relative overflow-hidden"
            style={{
              background: theme.previewCardBg,
              border: theme.previewCardBorder,
              borderRadius: theme.previewCardRadius,
              boxShadow: theme.previewCardShadow || 'none',
            }}
          >
            {selectedMaterial.type === 'image' && selectedMaterial.url && (
              <div className="flex flex-col gap-5">
                <button
                  type="button"
                  onClick={() => setLightboxImage(selectedMaterial)}
                  className="relative group w-full rounded-2xl overflow-hidden flex items-center justify-center cursor-zoom-in border-0 p-0"
                  style={{
                    backgroundColor: theme.isDark ? '#000000' : 'rgba(0, 0, 0, 0.04)',
                    border: theme.previewCardBorder,
                  }}
                  aria-label={`Zoom ${selectedMaterial.title}`}
                >
                  <img
                    src={selectedMaterial.url}
                    alt={selectedMaterial.title}
                    className="w-full max-h-[520px] object-contain mx-auto"
                  />
                  <span className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-black/75 text-white opacity-90 group-hover:opacity-100 transition-opacity">
                    <ZoomIn className="w-3.5 h-3.5" />
                    <span>View Larger</span>
                  </span>
                </button>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h2 className="showcase-font-serif text-xl sm:text-2xl font-bold m-0" style={{ color: theme.pageTextColor }}>
                      {selectedMaterial.title}
                    </h2>
                    <div className="flex items-center gap-2 flex-wrap text-xs mt-1.5" style={{ color: theme.mutedTextColor }}>
                      <span
                        className="font-bold uppercase tracking-wider px-2 py-0.5 rounded text-[10px]"
                        style={{ backgroundColor: theme.badgeBg, color: theme.badgeText }}
                      >
                        {getFriendlyTypeLabel(selectedMaterial.type)}
                      </span>
                      {selectedMaterial.size && <span>• {selectedMaterial.size}</span>}
                      {selectedMaterial.category && <span>• {selectedMaterial.category}</span>}
                    </div>
                    {selectedMaterial.description && (
                      <p className="text-sm mt-2 m-0" style={{ color: theme.mutedTextColor }}>
                        {selectedMaterial.description}
                      </p>
                    )}
                  </div>
                  <a
                    href={selectedMaterial.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="showcase-btn-primary inline-flex items-center justify-center gap-2 px-6 py-2.5 text-xs font-bold shrink-0 no-underline"
                  >
                    <span>{getPrimaryActionLabel(selectedMaterial.type)}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            )}

            {selectedMaterial.type === 'text' && (
              <div className="flex flex-col gap-4">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div
                      className="text-[11px] font-bold tracking-wider uppercase mb-1 flex items-center gap-1.5"
                      style={{ color: theme.accentColor }}
                    >
                      <AlignLeft size={13} />
                      <span>{getFriendlyTypeLabel(selectedMaterial.type)}</span>
                    </div>
                    <h2 className="showcase-font-serif text-xl sm:text-2xl font-bold m-0" style={{ color: theme.pageTextColor }}>
                      {selectedMaterial.title}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      copyTextContent(selectedMaterial.content || selectedMaterial.description || '')
                    }
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: theme.isDark ? 'rgba(255, 255, 255, 0.1)' : '#FFFFFF',
                      border: `1px solid ${theme.dividerBorder}`,
                      color: theme.pageTextColor,
                    }}
                  >
                    {copiedContent ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedContent ? 'Copied' : 'Copy Text'}</span>
                  </button>
                </div>
                <div
                  className="text-sm sm:text-base leading-relaxed whitespace-pre-wrap select-text"
                  style={{ color: theme.pageTextColor }}
                >
                  {selectedMaterial.content || selectedMaterial.description}
                </div>
              </div>
            )}

            {selectedMaterial.type !== 'image' && selectedMaterial.type !== 'text' && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
                <div className="flex items-start gap-4 min-w-0">
                  <div
                    className="w-14 h-14 rounded-2xl flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: theme.isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.05)',
                    }}
                  >
                    {getMaterialIcon(selectedMaterial.type, theme.accentColor)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span
                        className="font-bold uppercase tracking-wider px-2 py-0.5 rounded text-[10px]"
                        style={{ backgroundColor: theme.badgeBg, color: theme.badgeText }}
                      >
                        {getFriendlyTypeLabel(selectedMaterial.type)}
                      </span>
                      {selectedMaterial.size && (
                        <span className="text-xs" style={{ color: theme.mutedTextColor }}>
                          {selectedMaterial.size}
                        </span>
                      )}
                      {selectedMaterial.category && (
                        <span className="text-xs" style={{ color: theme.mutedTextColor }}>
                          {selectedMaterial.category}
                        </span>
                      )}
                    </div>
                    <h2
                      className="showcase-font-serif text-xl sm:text-2xl font-bold m-0 break-words"
                      style={{ color: theme.pageTextColor }}
                    >
                      {selectedMaterial.title}
                    </h2>
                    {selectedMaterial.url && (selectedMaterial.type === 'website' || selectedMaterial.type === 'page') && (
                      <p className="text-xs mt-1 m-0 break-all" style={{ color: theme.mutedTextColor }}>
                        {cleanDisplayUrl(selectedMaterial.url)}
                      </p>
                    )}
                    {selectedMaterial.description && (
                      <p className="text-sm mt-2 m-0" style={{ color: theme.mutedTextColor }}>
                        {selectedMaterial.description}
                      </p>
                    )}
                  </div>
                </div>

                {selectedMaterial.url && (
                  <a
                    href={selectedMaterial.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="showcase-btn-primary inline-flex items-center justify-center gap-2 px-6 py-3 text-xs sm:text-sm font-bold shrink-0 no-underline shadow-sm"
                  >
                    {selectedMaterial.type === 'pdf' || selectedMaterial.type === 'doc' ? (
                      <Download size={15} />
                    ) : (
                      <ExternalLink size={15} />
                    )}
                    <span>{getPrimaryActionLabel(selectedMaterial.type)}</span>
                  </a>
                )}
              </div>
            )}
          </section>
        ) : (
          <div
            className="p-10 text-center rounded-2xl text-sm"
            style={{
              backgroundColor: theme.isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(0, 0, 0, 0.02)',
              border: `1px dashed ${theme.dividerBorder}`,
              color: theme.mutedTextColor,
            }}
          >
            No resources published for this post yet.
          </div>
        )}

        {/* ── IN-PAGE RESOURCE SWITCHER ── */}
        {otherMaterials.length > 0 && (
          <section className="flex flex-col gap-3">
            <h3
              className="text-xs font-bold uppercase tracking-[0.18em] m-0"
              style={{ color: theme.mutedTextColor }}
            >
              More Resources
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {otherMaterials.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedMaterialId(item.id)}
                  className="p-4 rounded-2xl text-left transition-all flex items-center gap-3 cursor-pointer"
                  style={{
                    backgroundColor: theme.itemCardBg,
                    border: theme.itemCardBorder,
                    color: theme.pageTextColor,
                  }}
                >
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: theme.isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.05)',
                    }}
                  >
                    {getMaterialIcon(item.type, theme.accentColor)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-sm truncate">{item.title}</div>
                    <div className="text-[11px] truncate" style={{ color: theme.mutedTextColor }}>
                      {getFriendlyTypeLabel(item.type)}
                      {item.size ? ` • ${item.size}` : ''}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {showSeparatePrimaryCta && sanitizedPrimaryCtaUrl && (
          <a
            href={sanitizedPrimaryCtaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="showcase-btn-primary w-full inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-bold no-underline"
          >
            <span>{pageData.primary_cta_label || 'Visit Official Link'}</span>
            <ExternalLink className="w-4 h-4" />
          </a>
        )}

        {/* ── LIVE POST SECTION ── */}
        {livePost && (
          <section className="flex flex-col gap-2" aria-label="Live Post">
            <RecentActivitySection
              activity={livePost}
              variant={activityVariant}
              isDark={theme.isDark}
              accentColor={theme.accentColor}
            />
          </section>
        )}

        {/* ── CREATOR PROFILE CALLOUT ── */}
        <div
          className="p-5 sm:p-6 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-4"
          style={{
            backgroundColor: theme.profileCardBg,
            border: theme.profileCardBorder,
          }}
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className="w-11 h-11 rounded-full overflow-hidden flex items-center justify-center shrink-0"
              style={{
                backgroundColor: theme.isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.06)',
                border: `1px solid ${theme.dividerBorder}`,
              }}
            >
              {avatarSrc && !avatarError ? (
                <img
                  src={avatarSrc}
                  alt={displayName}
                  className="w-full h-full object-cover"
                  onError={() => setAvatarError(true)}
                />
              ) : (
                <span className="text-sm font-bold uppercase" style={{ color: theme.pageTextColor }}>
                  {displayName.charAt(0).toUpperCase()}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="font-bold text-sm sm:text-base flex items-center gap-1.5" style={{ color: theme.pageTextColor }}>
                <span className="truncate">{displayName}</span>
                <BadgeCheck className="w-4 h-4 shrink-0" style={{ color: theme.accentColor }} />
              </div>
              <div className="text-xs mt-0.5 truncate" style={{ color: theme.mutedTextColor }}>
                {displaySubtitle || 'View full profile, links & latest updates'}
              </div>
            </div>
          </div>

          <Link
            href={profileUrl}
            className="showcase-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold shrink-0 no-underline"
          >
            <span>Visit Full Profile</span>
            <ArrowLeft className="w-3.5 h-3.5 rotate-180" />
          </Link>
        </div>

        {/* ── MINIMAL FOOTER (NO SHARE OPTIONS) ── */}
        <footer
          className="pt-5 flex items-center justify-between gap-4 text-xs"
          style={{
            borderTop: `1px solid ${theme.dividerBorder}`,
            color: theme.mutedTextColor,
          }}
        >
          <span>&copy; {new Date().getFullYear()} {displayName}</span>
          <Link
            href={profileUrl}
            className="font-semibold underline underline-offset-4"
            style={{ color: theme.pageTextColor }}
          >
            @{subdomain}
          </Link>
        </footer>
      </div>

      {lightboxModal}
      {followReminderModal}
    </div>
  );
}
