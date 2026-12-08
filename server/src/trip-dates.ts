import { and, eq, gte, isNotNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from './db/client.js';
import { days, type trips } from './db/schema.js';
import { HttpError } from './errors.js';

type TripRow = typeof trips.$inferSelect;

/** A trip lasts at most this many days (first and last date both count). */
export const MAX_TRIP_DAYS = 366;

/** How many days from `start` to `end`, both counted: 2027-04-01 to 2027-04-03 is 3. */
export function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
}

/** Refuses a range that ends before it starts or is longer than a year (400, on `endDate`). */
export function checkTripRange(startDate: string, endDate: string): void {
  if (endDate < startDate) {
    throw validation('endDate', 'The trip must end on or after the day it starts');
  }
  if (daysBetween(startDate, endDate) > MAX_TRIP_DAYS) {
    throw validation('endDate', 'A trip can last at most a year');
  }
}

/**
 * Refuses dates outside the trip (400, on `path`). 'YYYY-MM-DD' strings compare as dates.
 * An older trip without dates has no limit.
 */
export function checkInsideTrip(trip: TripRow, first: string, last: string, path: string): void {
  if (!trip.startDate || !trip.endDate) return;
  if (first < trip.startDate || last > trip.endDate) {
    throw validation(
      path,
      `Choose a date between ${trip.startDate} and ${trip.endDate}, the dates of the trip`,
    );
  }
}

/** Refuses a day of its own on a date that one of the trip's stays already has (409). */
export async function checkNotInStay(db: Db, tripId: string, date: string): Promise<void> {
  const [taken] = await db
    .select({ id: days.id })
    .from(days)
    .where(and(eq(days.tripId, tripId), isNotNull(days.segmentId), eq(days.date, date)))
    .limit(1);
  if (taken) {
    throw new HttpError(409, 'date_in_stay', 'A stay of this trip already has this date');
  }
}

/** True when some day of the trip (of a stay or of its own) falls between the two dates. */
export async function anyDayBetween(
  db: Db,
  tripId: string,
  first: string,
  last: string,
): Promise<boolean> {
  const [found] = await db
    .select({ id: days.id })
    .from(days)
    .where(and(eq(days.tripId, tripId), gte(days.date, first), lte(days.date, last)))
    .limit(1);
  return Boolean(found);
}

/** True when some day of the trip falls outside the given range. */
export async function anyDayOutside(
  db: Db,
  tripId: string,
  startDate: string,
  endDate: string,
): Promise<boolean> {
  const [found] = await db
    .select({ id: days.id })
    .from(days)
    .where(
      and(
        eq(days.tripId, tripId),
        or(sql`${days.date} < ${startDate}`, sql`${days.date} > ${endDate}`),
      ),
    )
    .limit(1);
  return Boolean(found);
}

function validation(path: string, message: string): HttpError {
  return new HttpError(400, 'validation_error', message, [{ path, message }]);
}
