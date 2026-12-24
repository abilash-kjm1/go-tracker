import type { Metadata } from 'next';
import { CommuteScreen } from '@/components/commute/CommuteScreen';
import { getProvider } from '@/lib/transit/provider';
import type { TransitStop } from '@/lib/transit/types';

export const metadata: Metadata = { title: 'My commute' };
export const dynamic = 'force-dynamic';

const withoutLink = ({ url: _url, ...stop }: TransitStop): TransitStop => stop;

export default async function CommutePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const one = (key: string) => (typeof query[key] === 'string' ? query[key] : undefined);
  const from = one('from');
  const to = one('to');
  const time = one('time');
  const draft =
    from && to ? { from, to, time: time && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : undefined } : undefined;

  const provider = await getProvider();
  const stops = await provider.getStations().catch(() => []);
  return <CommuteScreen stops={stops.map(withoutLink)} draft={draft} />;
}
