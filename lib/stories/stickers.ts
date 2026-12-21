/**
 * Built-in licensed decorative vector stickers & curated emojis.
 *
 * IMPORTANT: These are visual overlays rendered into the exported image/video.
 * They are NOT native Instagram/Facebook interactive stickers and never scrape
 * Instagram's native GIF/sticker library.
 */

export interface BuiltinStickerAsset {
  id: string;
  label: string;
  category: 'callouts' | 'arrows' | 'badges' | 'accents';
  svgMarkup: string;
  defaultWidth: number;
  defaultHeight: number;
  animatedPreset: 'none' | 'pulse' | 'float' | 'bounce' | 'wiggle';
  license: string;
  attribution: string;
  isNativePlatformSticker: false;
}

export const BUILTIN_STORY_STICKERS: BuiltinStickerAsset[] = [
  {
    id: 'unool-badge-new',
    label: 'NEW Pill Badge',
    category: 'badges',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 84"><rect x="4" y="4" width="212" height="76" rx="38" fill="#C8613D"/><text x="110" y="54" text-anchor="middle" fill="#FFFDF9" font-family="Inter,sans-serif" font-size="36" font-weight="800" letter-spacing="4">NEW</text></svg>',
    defaultWidth: 220,
    defaultHeight: 84,
    animatedPreset: 'pulse',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-badge-live',
    label: 'LIVE Indicator',
    category: 'badges',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 80"><rect x="4" y="4" width="212" height="72" rx="18" fill="#1C1611" stroke="#FFFDF9" stroke-width="4"/><circle cx="48" cy="40" r="14" fill="#EF4444"/><text x="132" y="52" text-anchor="middle" fill="#FFFDF9" font-family="Inter,sans-serif" font-size="32" font-weight="800" letter-spacing="3">LIVE</text></svg>',
    defaultWidth: 220,
    defaultHeight: 80,
    animatedPreset: 'pulse',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-badge-limited',
    label: 'Limited Drop',
    category: 'badges',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 80"><rect x="4" y="4" width="312" height="72" rx="36" fill="#F5EFE2" stroke="#3D2B1F" stroke-width="4"/><text x="160" y="51" text-anchor="middle" fill="#3D2B1F" font-family="Inter,sans-serif" font-size="26" font-weight="800" letter-spacing="2">LIMITED DROP</text></svg>',
    defaultWidth: 320,
    defaultHeight: 80,
    animatedPreset: 'none',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-arrow-up',
    label: 'Swipe Arrow Up',
    category: 'arrows',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 140"><path d="M60 122 V28 M24 62 L60 22 L96 62" fill="none" stroke="#FFFFFF" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    defaultWidth: 110,
    defaultHeight: 128,
    animatedPreset: 'bounce',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-arrow-curve',
    label: 'Curved Pointer',
    category: 'arrows',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 120"><path d="M18 96 Q80 16 154 58" fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round"/><path d="M132 30 L162 60 L122 76" fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    defaultWidth: 180,
    defaultHeight: 120,
    animatedPreset: 'float',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-callout-speech',
    label: 'Speech Callout',
    category: 'callouts',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><path d="M36 16 H284 A24 24 0 0 1 308 40 V104 A24 24 0 0 1 284 128 H110 L62 152 L72 128 H36 A24 24 0 0 1 12 104 V40 A24 24 0 0 1 36 16 Z" fill="#FFFDF9" stroke="#3D2B1F" stroke-width="6"/></svg>',
    defaultWidth: 320,
    defaultHeight: 160,
    animatedPreset: 'none',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-callout-starburst',
    label: 'Promo Starburst',
    category: 'callouts',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180"><polygon points="90,6 112,38 150,24 146,64 176,90 146,116 150,156 112,142 90,174 68,142 30,156 34,116 4,90 34,64 30,24 68,38" fill="#E6B85C" stroke="#3D2B1F" stroke-width="5"/></svg>',
    defaultWidth: 180,
    defaultHeight: 180,
    animatedPreset: 'wiggle',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-accent-sparkles',
    label: 'Editorial Sparkles',
    category: 'accents',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><path d="M80 12 L94 66 L148 80 L94 94 L80 148 L66 94 L12 80 L66 66 Z" fill="#F5EFE2"/><path d="M128 18 L133 35 L150 40 L133 45 L128 62 L123 45 L106 40 L123 35 Z" fill="#C8613D"/></svg>',
    defaultWidth: 140,
    defaultHeight: 140,
    animatedPreset: 'float',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-accent-underline',
    label: 'Brush Underline',
    category: 'accents',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 48"><path d="M12 30 Q140 8 270 28 T408 20" fill="none" stroke="#C8613D" stroke-width="14" stroke-linecap="round"/></svg>',
    defaultWidth: 360,
    defaultHeight: 42,
    animatedPreset: 'none',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
  {
    id: 'unool-accent-tape',
    label: 'Editorial Tape',
    category: 'accents',
    svgMarkup:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 64"><rect x="4" y="4" width="252" height="56" rx="4" fill="#F5EFE2" fill-opacity="0.72" stroke="#D4C7B4" stroke-width="2" stroke-dasharray="10 6"/></svg>',
    defaultWidth: 260,
    defaultHeight: 64,
    animatedPreset: 'none',
    license: 'First-party Unool vector (MIT)',
    attribution: 'Unool Design Library',
    isNativePlatformSticker: false,
  },
];

export const CURATED_STORY_EMOJIS = [
  '🔥', '✨', '🚀', '💡', '❤️', '👏', '🎉', '⭐',
  '👀', '👇', '👉', '💯', '✅', '🎯', '📌', '⚡',
  '🫶', '🙌', '🤩', '☕', '📸', '🎬', '🎵', '🛍️',
] as const;

export const NATIVE_STICKER_LIMITATIONS: Array<{
  id: string;
  label: string;
  description: string;
}> = [
  {
    id: 'native_music_sticker',
    label: 'Native Music Sticker',
    description: 'Interactive IG/FB music sticker is unavailable via API. Use Upload Audio or post manually.',
  },
  {
    id: 'poll_sticker',
    label: 'Poll & Quiz Stickers',
    description: 'Meta does not expose interactive poll or quiz stickers through Content Publishing API.',
  },
  {
    id: 'question_sticker',
    label: 'Question Box Sticker',
    description: 'Interactive Q&A boxes must be added inside the native Instagram/Facebook app.',
  },
  {
    id: 'interactive_link_sticker',
    label: 'Interactive Link Sticker',
    description: 'Clickable Story link stickers cannot be created through the publishing API.',
  },
  {
    id: 'location_sticker',
    label: 'Location & Mention Stickers',
    description: 'Rich native interactive location/mention stickers are not supported in Stories API.',
  },
  {
    id: 'ar_filter',
    label: 'AR Filters & IG GIF Search',
    description: 'In-app AR effects and Instagram’s native GIF library are restricted to the mobile app.',
  },
];
