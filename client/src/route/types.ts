export interface Leg {
  mode: 'walk' | 'transit';
  minutes: number;
}

/** One step of a public transport option: walking, or riding a line. */
export interface TransitStep {
  kind: 'walk' | 'transit';
  minutes: number;
  line?: string;
  vehicle?: string;
  stops?: number;
  headsign?: string;
}

/** One way of making a leg by public transport. */
export interface TransitOption {
  minutes: number;
  walkMinutes: number;
  transfers: number;
  steps: TransitStep[];
}

/** One stretch of time a place is open, in minutes since midnight (may pass 1440). */
export interface TimeWindow {
  open: number;
  close: number;
}

export interface Visit {
  stageId: string;
  /** Minutes since midnight. */
  arrival: number;
  /** When the visit starts: the arrival, or the opening time if you have to wait. */
  serviceStart: number;
  departure: number;
  /** Minutes spent waiting for the place to open. */
  waited: number;
  /** The opening window the visit was planned in (missing when the place has no limit). */
  window?: TimeWindow;
}

export type Violation =
  | { stageId: string; kind: 'closed'; minutesLate: number }
  | { stageId: string; kind: 'window_too_short' }
  | { stageId: string; kind: 'closed_all_day' }
  /** No route goes to the place (or leaves it) in the day's travel mode; it is left out. */
  | { stageId: string; kind: 'unreachable' }
  /** The day ends after the day end time, even with only the stops that must be visited. */
  | { kind: 'past_day_end'; minutesLate: number };

/** A route as the server sends it (from "Find my route", or the saved one). */
export interface RouteResult {
  mode: 'full' | 'minimal' | 'saved';
  /** Stop ids in visiting order. */
  order: string[];
  visits: Visit[];
  /** When you reach the end of the day, in minutes since midnight. */
  endArrival: number;
  violations: Violation[];
  totalLateness: number;
  /** Ids of the stops left out because they did not fit (they are never left out silently). */
  dropped?: string[];
  /** When each stop is open today: its windows, an empty list if closed all day, null for no limit. */
  openToday?: Record<string, TimeWindow[] | null>;
  /** Set when the day was replanned mid-day: where the person was, and the time (minutes). */
  live: { lat: number; lng: number; time: number } | null;
  /**
   * Public transport days: each leg of the route (start to first stop, stop to stop, last stop to
   * end), on foot or by public transport, and how long it takes.
   */
  legs?: Leg[];
  /**
   * Public transport days: false when Google has no public transport for these places (it has
   * none through its API in Japan and South Korea), so every leg is on foot.
   */
  transitAvailable?: boolean;
  /** The encoded line to draw on the map, or null. */
  routeLine: string | null;
  /** Set when only the line failed: the order and times are still good. */
  routeLineError?: string;
}
