import { redirect } from 'next/navigation';
import { getAuthContext } from '@/lib/auth/context';
import { StoryStudioClient } from '@/components/stories/StoryStudioClient';

export const metadata = {
  title: 'Stories Studio — Unool',
  description: 'Design, animate, add audio, and publish Instagram & Facebook Stories.',
};

export default async function StoriesPage() {
  const auth = await getAuthContext();
  if (!auth?.workspaceId) {
    redirect('/signin?redirect=/dashboard/stories');
  }

  return <StoryStudioClient workspaceId={auth.workspaceId} />;
}
