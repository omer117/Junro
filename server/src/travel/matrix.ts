import { createHash } from 'node:crypto';
import type { LatLng, TravelTimeFn } from '@junro/solver';
import type { Db } from '../db/client.js';
import type { TravelMode } from '../db/schema.js';
import type { MapsClient, RoutePoint } from '../google/types.js';
import type { RedisHandle } from '../redis.js';
import { readMatrix, readMatrixFromDb, writeMatrix } from './matrix-cache.js';

/** One Google request takes at most 25 origins and 25 destinations. */
export const MAX_MATRIX_POINTS = 25;

/** Old points are kept (a removed stage may come back) until the cache holds more than this. */
const MAX_STORED_POINTS = 40;

/** Two coordinates within about a metre are the same place. */
const pointKey = (p: LatLng): string => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

/**
 * The format of what is stored. 2: stops are sent to Google as places (see RoutePoint). Times
 * stored without it were asked with bare coordinates; a "no route" among them may be wrong (the
 * middle of a park), so they are not used and are asked again, once.
 */
export const MATRIX_VERSION = 2;

/**
 * What is stored in route_matrix_cache.matrix. Only pairs we have paid for are listed;
 * `null` means Google said there is no route. Seconds, as Google reports them.
 */
interface StoredMatrix {
  version?: number;
  points: string[];
  entries: Array<[origin: number, destination: number, seconds: number | null]>;
}

/**
 * Gives the solver a synchronous travel-time function for one day, paying Google as little
 * as possible.
 *
 * The solver cannot wait for network calls, so all travel times between the day's points
 * are fetched up front and the returned function just looks them up.
 *
 * Money rules:
 * - Every pair is stored per day and travel mode. The same points never cost twice.
 * - Adding one stage asks only for its new row and column, not the whole matrix.
 * - Removing a stage or reordering asks for nothing.
 * - After each Google request the result is saved, so a failure halfway loses nothing that
 *   was already paid for.
 */
export async function loadTravelTimes(args: {
  db: Db;
  /** Optional: a fast copy of the cache. Postgres stays the truth. */
  redis?: RedisHandle | undefined;
  maps: MapsClient;
  dayId: string;
  mode: TravelMode;
  /** Start, every stage, and end. Duplicates (start = end) are merged. */
  points: RoutePoint[];
}): Promise<TravelTimeFn> {
  const { db, redis, maps, dayId, mode } = args;

  const needed = new Map<string, RoutePoint>();
  for (const point of args.points) {
    if (!needed.has(pointKey(point))) needed.set(pointKey(point), point);
  }
  if (needed.size > MAX_MATRIX_POINTS) {
    throw new RangeError(`Too many points: ${needed.size} (the maximum is ${MAX_MATRIX_POINTS})`);
  }
  const neededKeys = [...needed.keys()];
  // One point (start = end, no stages) has nothing to travel between.
  if (neededKeys.length < 2) return () => 0;

  // seconds.get("a|b") is a number (known), Infinity (no route), or undefined (never asked).
  const seconds = new Map<string, number>();
  const known = (from: string, to: string) => from === to || seconds.has(`${from}|${to}`);
  const knowsEverything = () =>
    neededKeys.every((from) => neededKeys.every((to) => known(from, to)));
  const storedPoints = await load(db, redis, dayId, mode, seconds, knowsEverything);

  // Origins we know nothing about get a full row; the rest only miss the destinations that are new.
  const emptyOrigins = neededKeys.filter(
    (from) => !neededKeys.some((to) => to !== from && known(from, to)),
  );
  const requests: Array<{ origins: string[]; destinations: string[] }> = [];
  if (emptyOrigins.length > 0) requests.push({ origins: emptyOrigins, destinations: neededKeys });

  // Everyone else: group origins that miss exactly the same destinations into one request.
  const groups = new Map<string, { origins: string[]; destinations: string[] }>();
  for (const from of neededKeys) {
    if (emptyOrigins.includes(from)) continue;
    const missing = neededKeys.filter((to) => !known(from, to));
    if (missing.length === 0) continue;
    const id = missing.join(';');
    const group = groups.get(id) ?? { origins: [], destinations: missing };
    group.origins.push(from);
    groups.set(id, group);
  }
  requests.push(...groups.values());

  for (const request of requests) {
    const result = await maps.routeMatrix({
      origins: request.origins.map((key) => needed.get(key)!),
      destinations: request.destinations.map((key) => needed.get(key)!),
      mode,
    });
    request.origins.forEach((from, i) =>
      request.destinations.forEach((to, j) => {
        if (from !== to) seconds.set(`${from}|${to}`, result[i]![j]!);
      }),
    );
    await save(db, redis, dayId, mode, seconds, storedPoints, neededKeys);
  }

  return lookup(seconds);
}

/** A travel-time function that reads from the pairs we hold. Unknown pairs are Infinity, never a guess. */
function lookup(seconds: Map<string, number>): TravelTimeFn {
  return (from, to) => {
    const a = pointKey(from);
    const b = pointKey(to);
    if (a === b) return 0;
    const value = seconds.get(`${a}|${b}`);
    return value === undefined ? Infinity : value / 60;
  };
}

/**
 * The same travel times as loadTravelTimes, but from the cache only: it never calls Google.
 * Returns null when any pair is missing (a stop was added, the travel mode changed...), meaning
 * "this needs a fresh solve".
 */
export async function readCachedTravelTimes(args: {
  db: Db;
  redis?: RedisHandle | undefined;
  dayId: string;
  mode: TravelMode;
  points: RoutePoint[];
}): Promise<TravelTimeFn | null> {
  const keys = [...new Set(args.points.map(pointKey))];
  if (keys.length < 2) return () => 0;

  const seconds = new Map<string, number>();
  const knowsEverything = () =>
    keys.every((from) => keys.every((to) => from === to || seconds.has(`${from}|${to}`)));
  // A Redis copy can be behind, so "something is missing" is checked against Postgres inside
  // `load` before we answer "needs a fresh solve".
  await load(args.db, args.redis, args.dayId, args.mode, seconds, knowsEverything);
  return knowsEverything() ? lookup(seconds) : null;
}

/**
 * Fills `into` with the stored pairs. Reads Redis first (a copy), then Postgres.
 *
 * Redis can only ever be BEHIND Postgres (pairs are only added, never changed), so a Redis value
 * is trusted for what it has. If it does not have everything the caller needs (`complete`), the
 * truth is read from Postgres before anyone asks Google: a stale cache must never cost money.
 */
async function load(
  db: Db,
  redis: RedisHandle | undefined,
  dayId: string,
  mode: TravelMode,
  into: Map<string, number>,
  complete: () => boolean,
): Promise<string[]> {
  const found = await readMatrix(db, redis, dayId, mode);
  if (!found) return [];

  let stored = found.matrix as StoredMatrix;
  fill(into, stored);
  if (found.fromRedis && !complete()) {
    const truth = await readMatrixFromDb(db, dayId, mode);
    if (truth) {
      stored = truth as StoredMatrix;
      into.clear();
      fill(into, stored);
    }
  }
  return stored.version === MATRIX_VERSION ? stored.points : [];
}

function fill(into: Map<string, number>, stored: StoredMatrix): void {
  if (stored.version !== MATRIX_VERSION) return;
  for (const [from, to, value] of stored.entries) {
    into.set(`${stored.points[from]}|${stored.points[to]}`, value ?? Infinity);
  }
}

async function save(
  db: Db,
  redis: RedisHandle | undefined,
  dayId: string,
  mode: TravelMode,
  seconds: Map<string, number>,
  previousPoints: string[],
  neededKeys: string[],
): Promise<void> {
  // Keep every point we know, plus the ones needed now. Past the limit, forget the old ones.
  let points = [...new Set([...neededKeys, ...previousPoints])];
  if (points.length > MAX_STORED_POINTS) points = points.slice(0, MAX_STORED_POINTS);
  const index = new Map(points.map((key, i) => [key, i]));

  const entries: StoredMatrix['entries'] = [];
  for (const [pair, value] of seconds) {
    const [from, to] = pair.split('|') as [string, string];
    const i = index.get(from);
    const j = index.get(to);
    if (i !== undefined && j !== undefined) {
      entries.push([i, j, Number.isFinite(value) ? value : null]);
    }
  }

  const matrix: StoredMatrix = { version: MATRIX_VERSION, points, entries };
  const inputHash = createHash('sha256').update(points.slice().sort().join(';')).digest('hex');
  await writeMatrix(db, redis, dayId, mode, inputHash, matrix);
}
