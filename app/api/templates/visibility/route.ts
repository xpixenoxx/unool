import { NextResponse } from 'next/server';
import { getTemplateVisibilityConfig } from '@/lib/profile/templateVisibility';

export const dynamic = 'force-dynamic';

// GET /api/templates/visibility — returns currently enabled template IDs and global fallback template
export async function GET() {
  const config = await getTemplateVisibilityConfig();
  return NextResponse.json(
    {
      enabledTemplateIds: config.enabledTemplateIds,
      fallbackTemplateId: config.fallbackTemplateId,
    },
    {
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    }
  );
}
