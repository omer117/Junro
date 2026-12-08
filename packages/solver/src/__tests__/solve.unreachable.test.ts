import { describe, expect, it } from 'vitest';
import { findUnreachable, solve } from '../solve.js';
import { lineTravel, loc, stageAt } from './test-utils.js';
import type { SolveInput, Stage, TravelTimeFn } from '../types.js';
import { UnreachableError } from '../validate.js';

/** Line travel, except that nothing goes to or from the points listed (no road there). */
const withoutRoadsTo =
  (...xs: number[]): TravelTimeFn =>
  (from, to, departure) =>
    xs.includes(from.lng) || xs.includes(to.lng) ? Infinity : lineTravel(from, to, departure);

const input = (stages: Stage[], travelTime: TravelTimeFn): SolveInput => ({
  start: loc(0),
  end: loc(0),
  startTime: 540,
  stages,
  travelTime,
});

describe('solve with a stop that cannot be reached', () => {
  it('plans the rest of the day and reports the unreachable stop', () => {
    const result = solve(
      input([stageAt('a', 10, 20), stageAt('park', 50, 60)], withoutRoadsTo(50)),
    );

    expect(result.order).toEqual(['a']);
    expect(result.dropped).toEqual(['park']);
    expect(result.violations).toContainEqual({ stageId: 'park', kind: 'unreachable' });
  });

  it('reports two stops that only reach each other (an island) as unreachable', () => {
    // b and c are connected to each other, but neither to the start, the end or a.
    const island: TravelTimeFn = (from, to, departure) => {
      const onIsland = (x: number) => x === 30 || x === 40;
      return onIsland(from.lng) !== onIsland(to.lng) ? Infinity : lineTravel(from, to, departure);
    };
    const result = solve(
      input([stageAt('a', 10, 20), stageAt('b', 30, 20), stageAt('c', 40, 20)], island),
    );

    expect(result.order).toEqual(['a']);
    expect(result.dropped).toEqual(['b', 'c']);
  });

  it('still fails when the start cannot reach the end at all', () => {
    const stages = [stageAt('a', 10, 20)];
    expect(() => solve(input(stages, () => Infinity))).toThrow(UnreachableError);
  });
});

describe('findUnreachable', () => {
  it('lists nothing when every stop has a road', () => {
    expect(findUnreachable(input([stageAt('a', 10, 20)], lineTravel))).toEqual([]);
  });

  it('lists a stop that can be reached but never left', () => {
    const oneWay: TravelTimeFn = (from, to, departure) =>
      from.lng === 50 ? Infinity : lineTravel(from, to, departure);

    expect(findUnreachable(input([stageAt('a', 10, 20), stageAt('trap', 50, 20)], oneWay))).toEqual(
      ['trap'],
    );
  });
});
