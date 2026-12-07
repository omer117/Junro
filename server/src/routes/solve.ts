import {
  InvalidInputError,
  UnreachableError,
  evaluateOrder,
  findUnreachable,
  insertStage,
  solve,
  type SolveInput,
  type SolveResult,
} from '@junro/solver';
import { eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/require-auth.js';
import type { Db } from '../db/client.js';
import { days, stages } from '../db/schema.js';
import { HttpError } from '../errors.js';
import { GoogleNotConfiguredError } from '../google/errors.js';
import type { MapsClient } from '../google/types.js';
import type { RateLimiter } from '../rate-limit.js';
import { loadDayProblem, openTodayOf, remainingOf } from '../travel/day-problem.js';
import { departureInstant } from '../travel/departure.js';
import type { RedisHandle } from '../redis.js';
import { legsOf, loadHybridTimes, type HybridTimes } from '../travel/hybrid.js';
import { loadTravelTimes } from '../travel/matrix.js';
import { loadRouteLine, loadTransitRouteLine } from '../travel/route-line.js';
import { validateBody } from '../validate.js';
import { uuidParam } from './helpers.js';
import { requireOwnedDay } from './ownership.js';

const latLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

const solveBody = z
  .object({
    mode: z.enum(['full', 'minimal']),
    /** Where the user is now, and the time (minutes since midnight). Both or neither. */
    from: latLng.optional(),
    now: z.number().int().min(0).max(2880).optional(),
  })
  .refine((body) => (body.from === undefined) === (body.now === undefined), {
    message: 'Send both from and now, or neither',
  });

export interface SolveRouterDeps {
  db: Db;
  /** Optional Redis copy of the matrix cache. */
  redis?: RedisHandle | undefined;
  /** Already wrapped by the usage guard. Undefined when no API key is configured. */
  maps: MapsClient | undefined;
  limiter: RateLimiter;
}

/**
 * POST /days/:id/solve
 *   full     recalculate the best order from scratch.
 *   minimal  keep the order the user has; new stages go where they add the least time and
 *            removed stages are skipped. Without a saved order it falls back to full.
 */
export function solveRouter({ db, redis, maps, limiter }: SolveRouterDeps): Router {
  const router = Router();
  router.use('/days/:dayId/solve', requireAuth);

  router.post('/days/:dayId/solve', validateBody(solveBody), async (req, res) => {
    const userId = req.user!.id;
    const day = await requireOwnedDay(db, userId, uuidParam(req.params.dayId));
    const { mode: requested, from, now } = req.body as z.infer<typeof solveBody>;

    if (!maps) throw new GoogleNotConfiguredError();
    if (!(await limiter.allow(userId))) {
      throw new HttpError(429, 'rate_limited', 'Too many route calculations. Wait a moment.');
    }

    const problem = await loadDayProblem(db, userId, day);

    // Mid-day: stages that are done are not planned again. If the user says where they are and
    // what time it is, the route starts there and then; the end point stays the day's end point.
    const live = from !== undefined && now !== undefined ? { ...from, time: now } : null;
    const remaining = remainingOf(problem, day, live);
    const { start, end, startTime, doneIds, savedIds, endTime } = remaining;

    // A full calculation thinks again about every stop that is not done, the dropped ones too
    // (the day may have got longer, a stop may now be a must). "Keep my order" only fits new
    // stops into the route: a dropped stop stays dropped.
    const mode = requested === 'minimal' && savedIds.length > 0 ? 'minimal' : 'full';
    const solverStages = mode === 'full' ? remaining.candidateStages : remaining.solverStages;

    // All travel times for the day, fetched (or read from the cache) before solving.
    // Public transport days walk where it is close and ride where it is far (see hybrid.ts).
    const points = [start, end, ...solverStages.map((s) => s.location)];
    const isTransit = day.travelMode === 'transit';
    const departureTime = isTransit
      ? departureInstant({ date: day.date, minutes: startTime, at: start, now: new Date() })
      : null;
    let hybrid: HybridTimes | null = null;
    let travelTime: SolveInput['travelTime'];
    if (departureTime) {
      hybrid = await loadHybridTimes({ db, redis, maps, dayId: day.id, points, departureTime });
      travelTime = hybrid.travelTime;
    } else {
      travelTime = await loadTravelTimes({
        db,
        redis,
        maps,
        dayId: day.id,
        mode: day.travelMode,
        points,
      });
    }
    const input: SolveInput = {
      start,
      end,
      startTime,
      stages: solverStages,
      travelTime,
      ...(endTime !== undefined ? { endTime } : {}),
    };

    let result: SolveResult;
    try {
      result = mode === 'full' ? solve(input) : minimalChange(input, savedIds);
    } catch (error) {
      if (error instanceof UnreachableError) {
        throw new HttpError(422, 'unreachable', 'Some stages cannot be reached from each other.');
      }
      if (error instanceof InvalidInputError || error instanceof RangeError) {
        throw new HttpError(409, 'cannot_solve', error.message);
      }
      throw error;
    }

    // Save the order, then draw the line. A failing line must not throw the order away.
    // Done stages keep the front of the order, in the order they had; the new order follows.
    const toSave = [...doneIds, ...result.order];
    await db.transaction(async (tx) => {
      for (const [position, stageId] of toSave.entries()) {
        await tx.update(stages).set({ position }).where(eq(stages.id, stageId));
      }
      // Stops left out have no place in the route; they are remembered, so a reload shows them.
      // "Keep my order" does not change who is dropped, except a stop it cannot reach at all.
      for (const stage of solverStages) {
        const left = result.dropped.includes(stage.id);
        if (mode === 'minimal' && !left) continue;
        await tx
          .update(stages)
          .set({ dropped: left, ...(left ? { position: null } : {}) })
          .where(eq(stages.id, stage.id));
      }
      // Remember where the day was replanned from (or forget it), so the saved route matches.
      await tx
        .update(days)
        .set({ liveFrom: live, transitDeparture: departureTime })
        .where(eq(days.id, day.id));
    });

    const byId = new Map(solverStages.map((s) => [s.id, s]));
    let routeLine: string | null = null;
    let routeLineError: string | undefined;
    const route = [start, ...result.order.map((id) => byId.get(id)!.location), end];
    const legs = hybrid ? legsOf(route, hybrid) : null;
    try {
      routeLine =
        hybrid && departureTime
          ? await loadTransitRouteLine({
              db,
              maps,
              dayId: day.id,
              route,
              legModes: legs!.map((leg) => leg.mode),
              departureTime,
            })
          : await loadRouteLine({ db, maps, dayId: day.id, mode: day.travelMode, route });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      routeLineError = error.code;
    }

    res.json({
      mode,
      order: result.order,
      visits: result.visits,
      endArrival: result.endArrival,
      violations: result.violations,
      totalLateness: result.totalLateness,
      dropped: mode === 'full' ? result.dropped : [...remaining.droppedIds, ...result.dropped],
      openToday: openTodayOf(problem.solverStages),
      live,
      ...(legs ? { legs } : {}),
      ...(hybrid ? { transitAvailable: hybrid.transitAvailable } : {}),
      routeLine,
      ...(routeLineError ? { routeLineError } : {}),
    });
  });

  return router;
}

/**
 * Keeps the saved order (`savedIds`). Stages that are not in it yet are new: each one goes
 * where it adds the least time. Stages that were removed are simply not there any more.
 * A stage no road reaches is left out and flagged, like in a full solve.
 */
function minimalChange(input: SolveInput, savedIds: string[]): SolveResult {
  const unreachable = new Set(findUnreachable(input));
  const byId = new Map(input.stages.map((s) => [s.id, s]));
  const kept = savedIds.filter((id) => !unreachable.has(id));
  const placed = kept.map((id) => byId.get(id)!);
  const added = input.stages.filter((s) => !savedIds.includes(s.id) && !unreachable.has(s.id));

  let order = kept;
  for (const stage of added) {
    order = insertStage({ ...input, stages: [...placed] }, order, stage).order;
    placed.push(stage);
  }
  const result = evaluateOrder({ ...input, stages: placed }, order);
  return {
    ...result,
    violations: [
      ...result.violations,
      ...[...unreachable].map((stageId) => ({ stageId, kind: 'unreachable' as const })),
    ],
    dropped: [...unreachable],
  };
}
