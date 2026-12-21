import { redirect } from 'next/navigation';
import { getAuthContext } from '@/lib/auth/context';
import { StoryStudioClient } from '@/components/stories/StoryStudioClient';

export const metadata = {
  title: 'Stories Studio — Unool',
  description: 'Design, animate, add audio, and publish Instagram & Facebook Stories.',
};

export default async function StoriesPage({
  searchParams,
}: {
  searchParams?: Promise<{ storyId?: string }>;
}) {
  const auth = await getAuthContext();
  if (!auth?.workspaceId) {
    redirect('/signin?redirect=/dashboard/stories');
  }

  const resolvedParams = searchParams ? await searchParams : undefined;
  const initialStoryId =
    typeof resolvedParams?.storyId === 'string' && resolvedParams.storyId.trim()
      ? resolvedParams.storyId.trim()
      : undefined;

  return <StoryStudioClient workspaceId={auth.workspaceId} initialStoryId={initialStoryId} />;
}
