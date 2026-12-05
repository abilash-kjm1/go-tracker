import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { TripScreen } from '@/components/trips/TripScreen';
import { getProvider } from '@/lib/transit/provider';
import type { TripDetail } from '@/lib/transit/types';

export const dynamic = 'force-dynamic';

/**
 * The trip, resolved once per request and shared by the page and its title.
 *
 * `null` means the schedule has no such trip. `undefined` means the lookup
 * itself failed, which is a different thing entirely and must not be read as
 * absence — see the note in TripPage.
 */
const resolveTrip = cache(async (tripId: string): Promise<TripDetail | null | undefined> => {
  const provider = await getProvider();
  try {
    return await provider.getTrip(tripId);
  } catch {
    return undefined;
  }
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tripId: string }>;
}): Promise<Metadata> {
  const { tripId } = await params;
  const trip = await resolveTrip(tripId);
  // The id's tail is the public trip number, and it is the only thing to go
  // on when the lookup failed — but a resolved trip can say where it is going.
  const fallback = `Trip ${tripId.split('-').at(-1) ?? tripId}`;
  if (!trip) return { title: fallback };
  const number = trip.tripNumber ?? tripId.split('-').at(-1);
  const name = [trip.routeName, number].filter(Boolean).join(' ');
  return {
    title: trip.destination ? `${name} to ${trip.destination.replace(/\s+GO$/i, '')}` : name,
  };
}

export default async function TripPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;

  /*
    Answered here rather than left to the client, so a link to a trip that
    does not exist returns 404 instead of 200 with an apology rendered on it.
    A crawler, a share preview and the browser's own history all read the
    status, and /stations already works this way.

    The distinction matters: a thrown lookup is not an absent trip. If GO's
    feed went down, treating the error as absence would 404 every trip on the
    site at once. Only a clean null — the schedule searched and nothing
    matching found — closes the page; a failure falls through and lets
    TripScreen say so and keep retrying.
  */
  const trip = await resolveTrip(tripId);
  if (trip === null) notFound();

  return <TripScreen tripId={tripId} />;
}
