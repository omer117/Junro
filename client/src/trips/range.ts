import { formatDayTitle } from '../lib/dates';
import type { Trip } from './types';

/** The first and last date of a trip, or null for an older trip that has none. */
export function tripRange(trip: Trip | undefined): { first: string; last: string } | null {
  return trip?.startDate && trip.endDate ? { first: trip.startDate, last: trip.endDate } : null;
}

/** True when the dates from `first` to `last` ('YYYY-MM-DD') fall inside the trip. */
export function insideTrip(trip: Trip | undefined, first: string, last: string): boolean {
  const range = tripRange(trip);
  return !range || (first >= range.first && last <= range.last);
}

/** "between Thu, Apr 1 and Sat, Apr 10, the dates of your trip" */
export function tripRangeText(trip: Trip | undefined): string {
  const range = tripRange(trip);
  return range
    ? `between ${formatDayTitle(range.first)} and ${formatDayTitle(range.last)}, the dates of your trip`
    : 'in your trip';
}

/** `2027-04-01` plus some days, in UTC so the time zone never matters. */
export function addDays(date: string, amount: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
}
