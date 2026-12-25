'use client';

import { useCallback, useEffect, useState } from 'react';
import { RIDERS, type Rider } from '@/lib/transit/fares';

const KEY = 'gotracker:rider:v1';
const EVENT = 'gotracker:rider';

/** Who is travelling, so a fare is theirs. Asked once and kept on this device. */
export function useRider(): [Rider, (rider: Rider) => void] {
  const [rider, setRider] = useState<Rider>('adult');

  useEffect(() => {
    const read = () => {
      try {
        const saved = localStorage.getItem(KEY);
        if (RIDERS.some((r) => r.id === saved)) setRider(saved as Rider);
      } catch {
        // Storage unavailable: everyone is an adult until they say otherwise.
      }
    };
    read();
    window.addEventListener(EVENT, read);
    return () => window.removeEventListener(EVENT, read);
  }, []);

  const choose = useCallback((next: Rider) => {
    setRider(next);
    try {
      localStorage.setItem(KEY, next);
      window.dispatchEvent(new Event(EVENT));
    } catch {
      // Kept for this visit only.
    }
  }, []);

  return [rider, choose];
}
