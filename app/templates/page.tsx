import type { Metadata } from 'next';
import { TEMPLATE_REGISTRY } from '@/components/profile/templates/registry';
import type { TemplateMeta } from '@/components/profile/templates/types';
import { filterEnabledTemplates, getTemplateVisibilityConfig } from '@/lib/profile/templateVisibility';
import { TemplatesGalleryClient } from './TemplatesGalleryClient';

export const dynamic = 'force-dynamic';
const TEMPLATE_COUNT = TEMPLATE_REGISTRY.length;

export const metadata: Metadata = {
  title: `Profile Templates — Unool | ${TEMPLATE_COUNT} Studio-Grade Creator Profiles`,
  description: `Browse ${TEMPLATE_COUNT} studio-grade profile templates for creators, founders, agencies, and influencers. Responsive layouts, clean links, and fast public pages.`,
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
    title: `${TEMPLATE_COUNT} Studio-Grade Profile Templates — Unool`,
    description:
      'From The Lone (pure minimalism) to The Creator (full 3D). Pick your persona, launch your profile.',
    type: 'website',
  },
};

export default async function TemplatesPage() {
  const visibility = await getTemplateVisibilityConfig();
  const templates: TemplateMeta[] = filterEnabledTemplates(TEMPLATE_REGISTRY, visibility);
  return <TemplatesGalleryClient templates={templates} />;
}
