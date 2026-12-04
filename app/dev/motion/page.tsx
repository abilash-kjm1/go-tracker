import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { MotionLab } from '@/components/dev/MotionLab';
import { config } from '@/lib/transit/config';

export const metadata: Metadata = { title: 'Motion', robots: { index: false } };
// Without this the gate is evaluated once at build time, which bakes the
// 404 into a static page and no env var can open it afterwards.
export const dynamic = 'force-dynamic';

export default function MotionPage() {
  // Dev-only, like /dev/transit and /dev/card-styles: a design aid, not a
  // product page.
  if (!config.devPageEnabled) notFound();
  return <MotionLab />;
}
