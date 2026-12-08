import type { Airport } from '../airports/types';

export type TravelMode = 'walking' | 'driving' | 'transit';

export interface Trip {
  id: string;
  name: string;
  /** 'YYYY-MM-DD'. Every day and stay of the trip falls between them. Null for an older trip. */
  startDate?: string | null;
  endDate?: string | null;
  createdAt: string;
  /** Where the trip starts and ends, when the person has said. */
  origin?: Airport | null;
  destination?: Airport | null;
}

export interface Day {
  id: string;
  tripId: string;
  /** The stay this day belongs to, or null/missing for a standalone day. */
  segmentId?: string | null;
  /** 'YYYY-MM-DD' */
  date: string;
  start: { lat: number; lng: number };
  end: { lat: number; lng: number };
  /** Minutes since midnight. */
  startTime: number;
  travelMode: TravelMode;
  stageCount: number;
}
