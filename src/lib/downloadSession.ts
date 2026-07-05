// ============================================================
// Per-session downloader — downloads one F1 session's complete
// telemetry and stores it in the IndexedDB cache.
// Uses the global rate-limited queue from openf1.ts.
// ============================================================

import { OpenF1, type DriverInfo, type Session } from './openf1';
import { saveSession, type CachedSession } from './cache';

export type DownloadPhase =
  | 'drivers'
  | 'car_telemetry'
  | 'location'
  | 'laps'
  | 'stints'
  | 'intervals'
  | 'saving';

export type DownloadProgress = {
  phase: DownloadPhase;
  phaseLabel: string;
  done: number;
  total: number;
  overallDone: number;
  overallTotal: number;
  sampleCount: number;
  etaSeconds: number;
};

const PHASE_LABELS: Record<DownloadPhase, string> = {
  drivers: 'Loading driver roster…',
  car_telemetry: 'Downloading telemetry samples…',
  location: 'Downloading track positions…',
  laps: 'Fetching lap times…',
  stints: 'Fetching tyre stints…',
  intervals: 'Fetching gaps & intervals…',
  saving: 'Saving to local cache…',
};

const PHASE_WEIGHTS: Record<DownloadPhase, number> = {
  drivers: 2,
  car_telemetry: 70,
  location: 15,
  laps: 7,
  stints: 1,
  intervals: 3,
  saving: 2,
};

export async function downloadSession(
  session: Session,
  onProgress?: (p: DownloadProgress) => void
): Promise<CachedSession> {
  const emit = (
    phase: DownloadPhase,
    done: number,
    total: number,
    overallDone: number,
    overallTotal: number,
    samples: number,
    eta: number
  ) => {
    onProgress?.({
      phase,
      phaseLabel: PHASE_LABELS[phase],
      done,
      total,
      overallDone,
      overallTotal,
      sampleCount: samples,
      etaSeconds: Math.round(eta),
    });
  };

  let totalSamples = 0;
  const startTime = Date.now();

  // Phase 1: Drivers (1 request)
  emit('drivers', 0, 1, 0, 100, totalSamples, 10);
  const drivers: DriverInfo[] = await OpenF1.drivers(session.session_key);
  const driverNums = drivers.map((d) => d.driver_number);
  emit('drivers', 1, 1, PHASE_WEIGHTS.drivers, 100, totalSamples, 8);

  // Phase 2: Car telemetry — sequential per driver
  const carData: Record<number, any[]> = {};
  let d = 0;
  for (const num of driverNums) {
    const rows = await OpenF1.carData(session.session_key, num);
    rows.sort((a, b) => +new Date(a.date) - +new Date(b.date));
    carData[num] = rows;
    totalSamples += rows.length;
    d++;
    const overallPct =
      PHASE_WEIGHTS.drivers + (PHASE_WEIGHTS.car_telemetry * d) / driverNums.length;
    const elapsed = (Date.now() - startTime) / 1000;
    const rate = d / elapsed;
    const remaining = (driverNums.length - d) / rate;
    emit('car_telemetry', d, driverNums.length, overallPct, 100, totalSamples, remaining);
  }

  // Phase 3: Track location — sequential per driver
  const locationData: Record<number, any[]> = {};
  let p = 0;
  for (const num of driverNums) {
    try {
      const rows = await OpenF1.location(session.session_key, num);
      rows.sort((a, b) => +new Date(a.date) - +new Date(b.date));
      locationData[num] = rows;
      totalSamples += rows.length;
    } catch {
      locationData[num] = [];
    }
    p++;
    const overallPct =
      PHASE_WEIGHTS.drivers +
      PHASE_WEIGHTS.car_telemetry +
      (PHASE_WEIGHTS.location * p) / driverNums.length;
    const elapsed = (Date.now() - startTime) / 1000;
    const rate = (driverNums.length + p) / elapsed;
    const remaining = (driverNums.length - p) / rate;
    emit('location', p, driverNums.length, overallPct, 100, totalSamples, remaining);
  }

  // Phase 4: Laps — sequential per driver
  const laps: Record<number, any[]> = {};
  let l = 0;
  for (const num of driverNums) {
    try {
      laps[num] = await OpenF1.laps(session.session_key, num);
    } catch {
      laps[num] = [];
    }
    l++;
    const overallPct =
      PHASE_WEIGHTS.drivers +
      PHASE_WEIGHTS.car_telemetry +
      PHASE_WEIGHTS.location +
      (PHASE_WEIGHTS.laps * l) / driverNums.length;
    emit('laps', l, driverNums.length, overallPct, 100, totalSamples, 3);
  }

  // Phase 5: Tyre stints (1 request)
  let stints: any[] = [];
  emit('stints', 0, 1, PHASE_WEIGHTS.drivers + PHASE_WEIGHTS.car_telemetry + PHASE_WEIGHTS.location + PHASE_WEIGHTS.laps, 100, totalSamples, 1);
  try {
    stints = await OpenF1.stints(session.session_key);
  } catch {
    stints = [];
  }

  // Phase 6: Intervals (1 request)
  let intervals: any[] = [];
  emit('intervals', 0, 1, PHASE_WEIGHTS.drivers + PHASE_WEIGHTS.car_telemetry + PHASE_WEIGHTS.location + PHASE_WEIGHTS.laps + PHASE_WEIGHTS.stints, 100, totalSamples, 1);
  try {
    intervals = await OpenF1.intervals(session.session_key);
  } catch {
    intervals = [];
  }

  // Phase 5: Save to IndexedDB
  emit('saving', 0, 1, 98, 100, totalSamples, 0);

  const cached: CachedSession = {
    sessionKey: session.session_key,
    meetingKey: session.meeting_key,
    location: session.country_name,
    year: session.year,
    sessionName: session.session_name,
    sessionType: session.session_type,
    dateStart: session.date_start,
    drivers,
    carData,
    locationData,
    laps,
    intervals,
    stints,
    sampleCount: totalSamples,
    cachedAt: Date.now(),
  };

  await saveSession(cached);
  emit('saving', 1, 1, 100, 100, totalSamples, 0);

  return cached;
}

/** Download all sessions of a meeting sequentially */
export async function downloadAllMeetingSessions(
  sessions: Session[],
  onProgress?: (p: DownloadProgress & { sessionIndex: number; sessionName: string }) => void
): Promise<CachedSession[]> {
  const results: CachedSession[] = [];
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const cached = await downloadSession(s, (p) =>
      onProgress?.({ ...p, sessionIndex: i, sessionName: s.session_name })
    );
    results.push(cached);
  }
  return results;
}
