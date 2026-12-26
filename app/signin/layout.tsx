import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Sign In | Unool',
  description: 'Sign in to your Unool workspace.',
  robots: { index: false, follow: true },
};

export default function SignInLayout({ children }: { children: React.ReactNode }) {
  return children;
}
