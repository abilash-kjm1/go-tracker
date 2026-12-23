'use client';

import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';

const KEY = 'gotracker:theme';

/**
 * The attribute always holds the theme in force, never "system", so the
 * stylesheet has one dark theme to describe instead of two copies of it.
 */
export function applyTheme(pref: ThemePreference) {
  document.documentElement.setAttribute('data-theme', resolvedTheme(pref));
}

export function resolvedTheme(pref: ThemePreference): 'light' | 'dark' {
  if (pref !== 'system') return pref;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>('system');
  const [resolved, setResolved] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    let pref: ThemePreference = 'system';
    try {
      const stored = localStorage.getItem(KEY) as ThemePreference | null;
      if (stored === 'light' || stored === 'dark' || stored === 'system') pref = stored;
    } catch {
      // ignore
    }
    setPreference(pref);
    setResolved(resolvedTheme(pref));

  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolved(resolvedTheme(preference));
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [preference]);

  const update = useCallback((pref: ThemePreference) => {
    setPreference(pref);
    applyTheme(pref);
    setResolved(resolvedTheme(pref));
    try {
      localStorage.setItem(KEY, pref);
    } catch {
      // ignore
    }
  }, []);

  return { preference, resolved, setPreference: update };
}

/**
 * Inlined in <head> so the first paint already has the right colours, and
 * left listening so a phone that goes dark at sunset takes the app with it.
 */
export const THEME_BOOTSTRAP = `(function(){var d=document.documentElement,m=window.matchMedia('(prefers-color-scheme: dark)');function a(){var t=null;try{t=localStorage.getItem('${KEY}')}catch(e){}d.setAttribute('data-theme',t==='dark'||t==='light'?t:m.matches?'dark':'light')}a();try{m.addEventListener('change',a)}catch(e){}})();`;
