import type { LiveVehicle } from './types';

export const isOlder = (a?: { updatedAt: string } | null, b?: { updatedAt: string } | null) =>
  Boolean(a && b && Date.parse(a.updatedAt) < Date.parse(b.updatedAt));

/** Past this a vehicle that has not been listed again is forgotten. */
const FORGET_FIX_MS = 30 * 60_000;

/**
 * Each vehicle at the latest position anyone has been told about it.
 *
 * GO's train feed is served from several copies that are not in step: asked
 * every three seconds it went from 22:36:25 back to 22:36:10 and forward again.
 * Our own server instances each hold one of those for a few seconds more, so
 * the browser applies this too. Drawn as it came, that is a train nudged
 * backwards along the line for fifteen seconds and then forwards again.
 */
export function newestFixes(
  newest: Map<string, LiveVehicle>,
  vehicles: LiveVehicle[],
  now: number,
): LiveVehicle[] {
  const latest = vehicles.map((vehicle) => {
    const known = newest.get(vehicle.id);
    // A report dated in the future is a bad clock, and would never be beaten.
    const credible = known && Date.parse(known.updatedAt) <= now + 60_000;
    if (credible && isOlder(vehicle, known)) return known;
    newest.set(vehicle.id, vehicle);
    return vehicle;
  });
  for (const [id, vehicle] of newest) {
    if (now - Date.parse(vehicle.updatedAt) > FORGET_FIX_MS) newest.delete(id);
  }
  return latest;
}
