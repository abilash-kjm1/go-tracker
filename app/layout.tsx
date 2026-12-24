import type { Metadata, Viewport } from 'next';
import { Barlow, Barlow_Semi_Condensed } from 'next/font/google';
import './globals.css';
import { AUTHOR } from '@/components/ui/BuiltBy';
import { AppShell } from '@/components/navigation/AppShell';
import { ServiceWorker } from '@/components/ui/ServiceWorker';
import { THEME_BOOTSTRAP } from '@/lib/client/theme';

// Self-hosted by Next at build time: no request to Google, and no layout shift.
const sans = Barlow({
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-barlow',
  display: 'swap',
});
const display = Barlow_Semi_Condensed({
  subsets: ['latin', 'latin-ext'],
  weight: ['500', '600', '700'],
  variable: '--font-barlow-condensed',
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: 'GO Tracker', template: '%s · GO Tracker' },
  description:
    'Live GO Train and GO Bus departures, delays and vehicle positions. An independent transit tracker.',
  manifest: '/manifest.webmanifest',
  applicationName: 'GO Tracker',
  authors: [{ name: AUTHOR }],
  creator: AUTHOR,
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'GO Tracker' },
  icons: {
    icon: [{ url: '/icons/icon.svg?v=2', type: 'image/svg+xml' }],
    apple: [{ url: '/icons/apple-touch-icon.png?v=2' }],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#eef2f6' },
    { media: '(prefers-color-scheme: dark)', color: '#0a121c' },
  ],
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  maximumScale: 5,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable}`} suppressHydrationWarning>
      <head>
        {/* Applied before first paint so dark mode never flashes white. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body className="antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-[var(--accent)] focus:px-3 focus:py-2 focus:text-[var(--accent-fg)]"
        >
          Skip to content
        </a>
        <AppShell>
          <div id="main">{children}</div>
        </AppShell>
        <ServiceWorker />
      </body>
    </html>
  );
}
