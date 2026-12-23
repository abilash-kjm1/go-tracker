'use client';

import { useEffect, useState } from 'react';

/** Set once the app has drawn a screen, so only later ones fade. */
let opened = false;

/**
 * Remounts on every navigation, which is what lets each screen fade in.
 *
 * Not the first one: that arrives already drawn by the server, and starting it
 * from invisible would hide a finished page to make an entrance of it.
 */
export default function Template({ children }: { children: React.ReactNode }) {
  const [fade] = useState(opened);
  useEffect(() => {
    opened = true;
  }, []);
  return <div className={fade ? 'page-in' : undefined}>{children}</div>;
}
