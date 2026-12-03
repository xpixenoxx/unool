import { permanentRedirect } from 'next/navigation';

export default function LinkedInAnalyticsRedirectPage() {
  permanentRedirect('/dashboard/signal?platform=linkedin');
}
