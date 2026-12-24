'use client';

import { useEffect } from 'react';
import { syncCommutes } from '@/lib/client/commutes';
import { watchDeviceRegistration } from '@/lib/client/pushDevice';

/**
 * Registers the PWA service worker once the page is idle, and keeps this
 * phone's push registration true for as long as the app is open.
 *
 * The second part is the habit borrowed from Settle. A browser may renew a
 * push address at any time, and a server record pointing at the old one looks
 * exactly like a working one right up until the morning it fails to tell
 * somebody their platform. Re-saving on every open, and again whenever the
 * app comes back to the foreground, corrects that within one use of the app
 * instead of never.
 */
export function ServiceWorker() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production') return;
    const register = () => {
      /*
       * The build id in the script URL is load-bearing, not decoration. The
       * worker's own bytes do not change between deploys, so without it the
       * browser keeps the worker a visitor installed the first time they came
       * and a new deploy never reaches them; and the worker reads the id back
       * off this URL to name the cache holding this build's documents, so a
       * deploy cannot leave somebody being served HTML that names chunks which
       * have since moved. See public/sw.js.
       */
      const build = process.env.NEXT_PUBLIC_BUILD_ID || 'unversioned';
      navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(build)}`).catch(() => {
        // Registration failures are non-fatal — the app still works online.
      });
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    return watchDeviceRegistration(() => void syncCommutes());
  }, []);

  return null;
}
