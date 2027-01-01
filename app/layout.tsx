import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Toaster } from 'sonner';
import { ClientErrorBoundary } from '@/components/ClientErrorBoundary';

const APP_BASE_URL = (() => {
  const raw = (process.env.NEXT_PUBLIC_APP_URL || 'https://unool.co').trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
  } catch {
    // Fallback
  }
  return 'https://unool.co';
})();

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export const metadata: Metadata = {
  metadataBase: new URL(APP_BASE_URL),
  title: 'Unool — Stop Replying "Check DM" Like a Bot | Human AI & Multi-Channel Publishing',
  description:
    'Publish across Instagram, LinkedIn, Threads, Facebook, YouTube, Pinterest & Discord from one studio, and turn comments, Hinglish DMs, and voice notes into real conversations.',
  openGraph: {
    title: 'Unool — Human AI Replies & Multi-Channel Creator Studio',
    description:
      'Stop robotic "Check DM" replies. Publish across core social channels, build your public profile, and convert conversations from one workspace.',
    url: APP_BASE_URL,
    siteName: 'Unool',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Unool — Human AI Replies & Multi-Channel Creator Studio',
    description:
      'Stop robotic "Check DM" replies. Publish across core social channels and convert real conversations from one workspace.',
  },
  icons: {
    icon: '/icon.png',
    apple: '/icon.png',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;1,600&family=Geist+Mono:wght@400;500&family=Geist:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="font-sans antialiased">
        <ClientErrorBoundary>
          {children}
        </ClientErrorBoundary>
        <Toaster
          position="top-center"
          style={{
            '--width': 'min(92vw, 1100px)',
          } as React.CSSProperties}
          toastOptions={{
            className: '!w-full !max-w-[min(92vw,1100px)]',
          }}
        />
      </body>
    </html>
  );
}
