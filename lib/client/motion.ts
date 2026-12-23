import { isStaleFix } from '@/lib/transit/liveness';
import { formatAge } from '@/lib/transit/time';
import type { LiveVehicle } from '@/lib/transit/types';

/**
 * What can honestly be said about whether a vehicle is moving.
 *
 * "Moving" is a claim about now. An old fix cannot support it, and a feed that
 * did not say must not be read as either answer — one screen used to call that
 * "Moving" while the next called it "Stopped", about the same bus.
 */
export function motionLabel(
  vehicle: Pick<LiveVehicle, 'isMoving' | 'updatedAt'>,
  now: number,
): string {
  if (isStaleFix(vehicle.updatedAt, now)) return `Last seen ${formatAge(vehicle.updatedAt, now)}`;
  if (vehicle.isMoving === true) return 'Moving';
  if (vehicle.isMoving === false) return 'Stopped';
  return 'In service';
}
