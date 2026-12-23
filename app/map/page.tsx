import type { Metadata } from 'next';
import { MapView } from '@/components/map/MapView';
import { getProvider } from '@/lib/transit/provider';
import type { TransitStop } from '@/lib/transit/types';

export const metadata: Metadata = { title: 'Live map' };
export const dynamic = 'force-dynamic';

/** The links to GO's own site are not used on the map. */
const withoutLink = ({ url: _url, ...stop }: TransitStop): TransitStop => stop;

export default async function MapPage() {
  const provider = await getProvider();
  // Static data is rendered on the server so the map has stations immediately.
  const [stops, routes] = await Promise.all([
    provider.getStations().catch(() => []),
    provider.getRoutes().catch(() => []),
  ]);

  return <MapView stops={stops.map(withoutLink)} routes={routes} />;
}
