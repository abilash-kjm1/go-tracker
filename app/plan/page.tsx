import type { Metadata } from 'next';
import { PlanScreen } from '@/components/plan/PlanScreen';
import { getProvider } from '@/lib/transit/provider';
import type { TransitStop } from '@/lib/transit/types';

export const metadata: Metadata = { title: 'Plan a trip' };
export const dynamic = 'force-dynamic';

/** The links to GO's own site are not used by the planner. */
const withoutLink = ({ url: _url, ...stop }: TransitStop): TransitStop => stop;

export default async function PlanPage() {
  const provider = await getProvider();
  const stops = await provider.getStations().catch(() => []);
  return <PlanScreen stops={stops.map(withoutLink)} />;
}
