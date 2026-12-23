import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'GO Tracker — live GO Train & GO Bus',
    short_name: 'GO Tracker',
    description:
      'Live GO Train and GO Bus departures, delays and vehicle positions. An independent transit tracker.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#eef2f6',
    theme_color: '#eef2f6',
    categories: ['travel', 'navigation', 'utilities'],
    icons: [
      { src: '/icons/icon.svg?v=2', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/icons/icon-192.png?v=2', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Live map', url: '/map' },
      { name: 'Favourites', url: '/favorites' },
    ],
  };
}
