import type { Metadata } from 'next';
import { StationsBrowser } from '@/components/stations/StationsBrowser';
import { getProvider } from '@/lib/transit/provider';
import type { TransitStop } from '@/lib/transit/types';

export const metadata: Metadata = { title: 'Stations & stops' };
export const dynamic = 'force-dynamic';

/** 889 links to GO's own site that this list never shows, sent with every visit. */
const withoutLink = ({ url: _url, ...stop }: TransitStop): TransitStop => stop;

export default async function StationsPage() {
  const provider = await getProvider();
  const [stops, routes] = await Promise.all([
    provider.getStations().catch(() => []),
    provider.getRoutes().catch(() => []),
  ]);
  return <StationsBrowser stops={stops.map(withoutLink)} routes={routes} />;
}
