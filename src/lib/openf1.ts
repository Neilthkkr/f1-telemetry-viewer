// ============================================================
// OpenF1 API client — real Formula 1 telemetry
// Docs: https://openf1.org/  Base: https://api.openf1.org/v1
// ============================================================

const BASE = 'https://api.openf1.org/v1';

export interface Session {
  session_key: number;
  meeting_key: number;
  session_name: string;
  session_type: string;
  country_name: string;
  circuit_short_name: string;
  location: string;
  date_start: string;
  date_end: string;
  year: number;
}

export interface DriverInfo {
  driver_number: number;
  full_name: string;
  name_acronym: string;
  team_name: string;
  team_colour: string; // hex without '#'
  headshot_url?: string;
  country_code?: string;
}

export interface CarData {
  date: string;
  driver_number: number;
  speed: number;
  throttle: number;
  brake: number;
  n_gear: number;
  rpm: number;
  drs: number;
}

export interface Lap {
  driver_number: number;
  lap_number: number;
  lap_duration: number | null;
  duration_sector_1: number | null;
  duration_sector_2: number | null;
  duration_sector_3: number | null;
  st_speed: number | null; // speed trap
  date_start: string | null;
  is_pit_out_lap: boolean;
}

export interface Interval {
  driver_number: number;
  gap_to_leader: number | string | null;
  interval: number | string | null;
  date: string;
}

export interface Position {
  driver_number: number;
  position: number;
  date: string;
}

export interface LocationData {
  date: string;
  driver_number: number;
  x: number;
  y: number;
  z: number;
}

export interface Stint {
  driver_number: number;
  lap_start: number;
  lap_end: number | null;
  stint_number: number;
  compound: string;
  tyre_age_at_start: number | null;
}

// DRS mapping per FastF1 (used by OpenF1)
export function drsLabel(v: number): { on: boolean; text: string } {
  // 0,1,2,3,8 => off/eligible; 10,12,14 => on
  const on = v >= 10;
  if (v === 0) return { on: false, text: 'OFF' };
  if (v === 8) return { on: false, text: 'ELIG' };
  return { on, text: on ? 'OPEN' : 'OFF' };
}

// ------------------------------------------------------------
// Rate-limited request layer
// OpenF1 free tier: 3 req/s and 30 req/min. We serialize all
// requests through a single queue with a minimum spacing, plus
// short-lived caching and 429 backoff, so we never trip limits.
// ------------------------------------------------------------
const MIN_SPACING = 450; // ms between requests (~2.2 req/s, safely under 3)
const CACHE_TTL = 2500; // ms — dedupe identical requests within a tick

let queueTail: Promise<unknown> = Promise.resolve();
let lastFireAt = 0;
let cooldownUntil = 0; // set when a 429 is seen (Retry-After)

const cache = new Map<string, { at: number; data: unknown }>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Notify listeners (UI) when we're throttled by the server
type RateListener = (until: number) => void;
const rateListeners = new Set<RateListener>();
export function onRateLimited(fn: RateListener) {
  rateListeners.add(fn);
  return () => rateListeners.delete(fn);
}

async function rawGet<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  // honor any active cooldown from a previous 429
  const wait = cooldownUntil - Date.now();
  if (wait > 0) await sleep(wait);

  const res = await fetch(`${BASE}${path}`, { signal });

  if (res.status === 429) {
    const retryAfter = Number(res.headers.get('Retry-After')) || 5;
    cooldownUntil = Date.now() + retryAfter * 1000;
    rateListeners.forEach((fn) => fn(cooldownUntil));
    await sleep(retryAfter * 1000);
    return rawGet<T>(path, signal); // retry once after backoff
  }
  if (!res.ok) throw new Error(`OpenF1 ${res.status}: ${path}`);
  return (await res.json()) as T[];
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  // serve fresh cache hits without touching the network
  const cached = cache.get(path);
  if (cached && Date.now() - cached.at < CACHE_TTL) {
    return cached.data as T[];
  }

  // chain onto the global queue so requests are spaced out
  const run = queueTail.then(async () => {
    const gap = Date.now() - lastFireAt;
    if (gap < MIN_SPACING) await sleep(MIN_SPACING - gap);
    lastFireAt = Date.now();
    const data = await rawGet<T>(path, signal);
    cache.set(path, { at: Date.now(), data });
    return data;
  });

  // keep the queue alive even if this request rejects
  queueTail = run.catch(() => {});
  return run;
}

export const OpenF1 = {
  // Recent race sessions for the replay picker (most recent first)
  async recentRaces(years: number[] = [2024, 2025, 2023]): Promise<Session[]> {
    const all: Session[] = [];
    for (const y of years) {
      try {
        const s = await get<Session>(`/sessions?year=${y}&session_name=Race`);
        all.push(...s);
      } catch { /* ignore a failed year */ }
    }
    return all.sort((a, b) => +new Date(b.date_start) - +new Date(a.date_start));
  },

  // The current/most-recent session (live when a session is running)
  async latestSession(): Promise<Session | null> {
    const s = await get<Session>(`/sessions?session_key=latest`);
    return s[0] ?? null;
  },

  // All sessions for a given meeting (race weekend)
  async sessionsByMeeting(meetingKey: number, signal?: AbortSignal): Promise<Session[]> {
    return get<Session>(`/sessions?meeting_key=${meetingKey}`, signal);
  },

  drivers(sessionKey: number, signal?: AbortSignal): Promise<DriverInfo[]> {
    return get<DriverInfo>(`/drivers?session_key=${sessionKey}`, signal);
  },

  carData(
    sessionKey: number,
    driverNumber: number,
    fromISO?: string,
    toISO?: string,
    signal?: AbortSignal
  ): Promise<CarData[]> {
    let q = `/car_data?session_key=${sessionKey}&driver_number=${driverNumber}`;
    if (fromISO) q += `&date>=${fromISO}`;
    if (toISO) q += `&date<${toISO}`;
    return get<CarData>(q, signal);
  },

  laps(sessionKey: number, driverNumber: number, signal?: AbortSignal): Promise<Lap[]> {
    return get<Lap>(`/laps?session_key=${sessionKey}&driver_number=${driverNumber}`, signal);
  },

  intervals(sessionKey: number, signal?: AbortSignal): Promise<Interval[]> {
    return get<Interval>(`/intervals?session_key=${sessionKey}`, signal);
  },

  positions(sessionKey: number, signal?: AbortSignal): Promise<Position[]> {
    return get<Position>(`/position?session_key=${sessionKey}`, signal);
  },

  location(
    sessionKey: number,
    driverNumber: number,
    fromISO?: string,
    toISO?: string,
    signal?: AbortSignal
  ): Promise<LocationData[]> {
    let q = `/location?session_key=${sessionKey}&driver_number=${driverNumber}`;
    if (fromISO) q += `&date>=${fromISO}`;
    if (toISO) q += `&date<${toISO}`;
    return get<LocationData>(q, signal);
  },

  stints(sessionKey: number, signal?: AbortSignal): Promise<Stint[]> {
    return get<Stint>(`/stints?session_key=${sessionKey}`, signal);
  },
};

export const numToVal = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
};
