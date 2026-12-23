/**
 * A line's permanent id.
 *
 * GO prefixes every route id with the dates of the timetable it belongs to
 * ("11260127-LW"), so the same line changes its name several times a year,
 * and for the weeks around a changeover the feed holds both. Kept as they
 * came, that listed every line twice, and quietly disconnected anyone who had
 * starred or followed one: the id they saved stopped matching anything.
 *
 * scripts/build-gtfs.mjs drops the prefix when it writes the snapshot. This is
 * for the ids already out there, in saved favourites, alerts and old links.
 */
export const stableRouteId = (id: string): string => id.replace(/^\d{8}-/, '');
