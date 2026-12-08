import { Check, CircleAlert, ExternalLink, Footprints, TrainFront } from 'lucide-react';
import { Fragment } from 'react';
import { formatClock } from '../lib/dates';
import { formatDuration } from '../lib/duration';
import { googleMapsDirectionsUrl, type DirectionsPoint } from '../lib/mapsLink';
import { describeRoute, openTodayText, stopNotes, type DayFacts } from './describe';
import { LegWays } from './LegWays';
import type { RouteResult } from './types';

/**
 * The route in plain words, then the day as a timeline with a note under any stop with a problem.
 * Stops already visited are listed first as done; the others can be marked done with one press.
 */
export function RouteSummary({
  route,
  day,
  stopNames,
  dayId,
  stopPlaces,
  doneStops = [],
  onToggleDone,
  droppedStops = [],
  onMakeMust,
  selectedId = null,
  onSelect,
}: {
  route: RouteResult;
  day: DayFacts & {
    startName: string | null;
    /** Where the day starts and ends, for the links to Google Maps. */
    start?: DirectionsPoint;
    end?: DirectionsPoint;
  };
  stopNames: Map<string, string>;
  /** Where each stop is (and Google's id for it), for the links to Google Maps. */
  stopPlaces?: Map<string, DirectionsPoint>;
  /** Public transport days: the day, so the other ways of a leg can be asked for. */
  dayId?: string;
  /** Stops already visited, in the order they were done. */
  doneStops?: Array<{ id: string; name: string }>;
  onToggleDone?: (stageId: string, done: boolean) => void;
  /** Stops left out because they did not fit (or no road reaches them). */
  droppedStops?: Array<{ id: string; name: string }>;
  /** Makes a left-out stop a must and calculates the day again. */
  onMakeMust?: (stageId: string) => void;
  /** The stop chosen on the map (or here). */
  selectedId?: string | null;
  /** Choosing a stop here shows it on the map. */
  onSelect?: (stageId: string | null) => void;
}) {
  // After a replan mid-day the route starts where the person was, at that time.
  const startTime = route.live ? route.live.time : day.startTime;
  const startName = route.live ? 'Your location' : (day.startName ?? 'Start');
  const { headline, detail } = describeRoute({ ...day, startTime }, route);
  const pastDayEnd = route.violations.find((v) => v.kind === 'past_day_end');
  // Left-out stops that no road reaches: making them a must would not help, so say what would.
  const unreachable = new Set(
    route.violations.flatMap((v) => (v.kind === 'unreachable' ? [v.stageId] : [])),
  );
  const how = { walking: 'on foot', driving: 'by car', transit: 'by public transport or on foot' }[
    day.travelMode
  ];

  // The leg after each place of the route (start, every stop in order): how you get to the next.
  const names = [
    startName,
    ...route.visits.map((visit) => stopNames.get(visit.stageId) ?? 'Stop'),
    day.endName ?? 'End',
  ];
  const legAfter = (index: number) => {
    const leg = route.legs?.[index];
    if (!leg) return null;
    const Icon = leg.mode === 'walk' ? Footprints : TrainFront;
    // The place each end of this leg is at, for the link to Google Maps. When the day was
    // replanned from where you are, the route starts at your location.
    const from =
      index === 0
        ? route.live
          ? { lat: route.live.lat, lng: route.live.lng }
          : day.start
        : stopPlaces?.get(route.visits[index - 1]!.stageId);
    const to =
      index === route.visits.length ? day.end : stopPlaces?.get(route.visits[index]!.stageId);
    // Where Google has no public transport data through its API, Google Maps itself still does.
    const how = leg.mode === 'transit' || route.transitAvailable === false ? 'transit' : 'walking';
    // The leg starts when you leave the place before it.
    const at = index === 0 ? startTime : route.visits[index - 1]!.departure;
    return (
      <li className="timeline__leg">
        <Icon size={16} aria-hidden="true" />
        <span>{`${leg.mode === 'walk' ? 'Walk' : 'Transit'} · ${formatDuration(leg.minutes)}`}</span>
        {from && to && (
          <a
            className="timeline__maps-link"
            href={googleMapsDirectionsUrl({ from, to, mode: how })}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${names[index]!} to ${names[index + 1]!} in Google Maps`}
          >
            <ExternalLink size={14} aria-hidden="true" />
            Open in Google Maps
          </a>
        )}
        {leg.mode === 'transit' && dayId && (
          <LegWays
            dayId={dayId}
            index={index}
            at={Math.round(at)}
            from={names[index]!}
            to={names[index + 1]!}
          />
        )}
      </li>
    );
  };

  // Stops already visited. They happened before the plan below: after the start of the day, or,
  // when the day was replanned from where you are, before "Your location".
  const doneRows = doneStops.map((stop) => (
    <li key={stop.id} className="timeline__row timeline__row--done">
      <span className="timeline__dot timeline__dot--done" aria-hidden="true">
        <Check size={12} />
      </span>
      <span className="timeline__name">{stop.name}</span>
      <span className="timeline__time">Done</span>
      {onToggleDone && (
        <button
          type="button"
          className="timeline__toggle"
          aria-label={`Undo done for ${stop.name}`}
          onClick={() => onToggleDone(stop.id, false)}
        >
          Undo
        </button>
      )}
    </li>
  ));

  return (
    <section className="route-summary" aria-label="Your route">
      <h2>{headline}</h2>
      <p className="route-summary__detail">{detail}</p>
      {pastDayEnd && pastDayEnd.kind === 'past_day_end' && (
        <p className="route-summary__note route-summary__note--warn">
          <CircleAlert size={16} aria-hidden="true" />
          The day ends {formatDuration(pastDayEnd.minutesLate)} after the time you wanted the day to
          end.
        </p>
      )}
      {route.transitAvailable === false && (
        <p role="status" className="route-summary__note">
          Public transport is not available for these places, so every leg is on foot. Google does
          not provide it in some countries, such as Japan and South Korea.
        </p>
      )}
      {route.routeLineError && (
        <p role="status" className="route-summary__note">
          The order is ready, but the line could not be drawn right now.
        </p>
      )}

      <ol aria-label="Timeline" className="timeline">
        {route.live && doneRows}
        <li className="timeline__row timeline__row--end">
          <span className="timeline__dot timeline__dot--hollow" aria-hidden="true" />
          <span className="timeline__name">{startName}</span>
          <span className="timeline__time">{formatClock(startTime)}</span>
        </li>
        {!route.live && doneRows}
        {legAfter(0)}
        {route.visits.map((visit, visitIndex) => {
          const windows = route.openToday?.[visit.stageId];
          const notes = stopNotes(visit, route.violations, windows);
          const openText = openTodayText(windows);
          const name = stopNames.get(visit.stageId) ?? 'Stop';
          return (
            <Fragment key={visit.stageId}>
              <li
                className={notes.length > 0 ? 'timeline__row timeline__row--warn' : 'timeline__row'}
                aria-current={selectedId === visit.stageId ? 'true' : undefined}
              >
                <span className="timeline__dot" aria-hidden="true" />
                {onSelect ? (
                  <button
                    type="button"
                    className="timeline__name timeline__select"
                    aria-pressed={selectedId === visit.stageId}
                    onClick={() => onSelect(selectedId === visit.stageId ? null : visit.stageId)}
                  >
                    {name}
                  </button>
                ) : (
                  <span className="timeline__name">{name}</span>
                )}
                <span className="timeline__time">{formatClock(visit.arrival)}</span>
                {onToggleDone && (
                  <button
                    type="button"
                    className="timeline__toggle"
                    aria-label={`Mark ${name} as done`}
                    onClick={() => onToggleDone(visit.stageId, true)}
                  >
                    Done
                  </button>
                )}
                {openText && <p className="timeline__open">{openText}</p>}
                {notes.map((note) => (
                  <p key={note} className="timeline__note">
                    <CircleAlert size={16} aria-hidden="true" />
                    {note}
                  </p>
                ))}
              </li>
              {legAfter(visitIndex + 1)}
            </Fragment>
          );
        })}
        <li className="timeline__row timeline__row--end">
          <span className="timeline__dot timeline__dot--hollow" aria-hidden="true" />
          <span className="timeline__name">{day.endName ?? 'End'}</span>
          <span className="timeline__time">{formatClock(route.endArrival)}</span>
        </li>
      </ol>
      {droppedStops.length > 0 && (
        <section className="dropped-stops" aria-labelledby="dropped-heading">
          <h3 id="dropped-heading">Didn&apos;t fit today</h3>
          <p>Left out to keep the rest on time.</p>
          <ul>
            {droppedStops.map((stop) => (
              <li key={stop.id}>
                <span>{stop.name}</span>
                {unreachable.has(stop.id) ? (
                  <p className="route-summary__note route-summary__note--warn">
                    <CircleAlert size={16} aria-hidden="true" />
                    No route reaches it {how}. Add its entrance or parking as a stop instead.
                  </p>
                ) : (
                  onMakeMust && (
                    <button
                      type="button"
                      className="timeline__toggle"
                      aria-label={`Make ${stop.name} a must`}
                      onClick={() => onMakeMust(stop.id)}
                    >
                      Make it a must
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
