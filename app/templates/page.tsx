import type { Metadata } from 'next';
import { TEMPLATE_REGISTRY } from '@/components/profile/templates/registry';
import type { TemplateMeta } from '@/components/profile/templates/types';
import { filterEnabledTemplates, getTemplateVisibilityConfig } from '@/lib/profile/templateVisibility';
import { TemplatesGalleryClient } from './TemplatesGalleryClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Profile Templates — Unool | 16 Studio-Grade Creator Profiles',
  description:
    'Browse 16 studio-grade profile templates for creators, founders, agencies, and influencers. Parallax, 3D effects, magnetic hover, animated orbs. Your brand, your personality.',
  keywords: [
    'creator profile templates',
    'link in bio templates',
    'portfolio templates india',
    'instagram bio page design',
    'personal website templates',
    'creator website themes',
    'unool templates',
  ],
  openGraph: {
    title: '16 Studio-Grade Profile Templates — Unool',
    description: 'From The Lone (pure minimalism) to The Creator (full 3D). Pick your persona, launch your profile.',
    type: 'website',
  },
};

export default async function TemplatesPage() {
  const visibility = await getTemplateVisibilityConfig();
  const templates: TemplateMeta[] = filterEnabledTemplates(TEMPLATE_REGISTRY, visibility);
  return <TemplatesGalleryClient templates={templates} />;
}
