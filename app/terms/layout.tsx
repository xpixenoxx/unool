import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Terms of Service | Unool',
  description:
    'Terms of Service governing Unool, operated by Pixenox Solutions Private Limited.',
};

export default function TermsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
