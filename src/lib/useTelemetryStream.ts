import { useCallback, useEffect, useRef, useState } from 'react';
import { OpenF1, numToVal, onRateLimited, type CarData, type DriverInfo, type Interval, type Lap, type LocationData, type Stint } from './openf1';

export type Channel = 'speed' | 'throttle' | 'brake' | 'rpm' | 'n_gear' | 'drs';

export interface Sample {
  t: number;
  speed: number;
  throttle: number;
  brake: number;
  rpm: number;
  n_gear: number;
  drs: number;
}

export interface TrackPoint {
  t: number;
  x: number;
  y: number;
  z?: number;
  synthetic?: boolean;
}

export interface DriverStream {
  info: DriverInfo;
  color: string;
  samples: Sample[];
  latest: Sample | null;
  bestLap: number | null;
  lastLap: number | null;
  lapNumber: number | null;
  gapToLeader: number | null;
  trackPosition: TrackPoint | null;
  trackPath: TrackPoint[];
  tyreCompound: string | null;
  tyreAge: number | null;
}

export type Mode = 'live' | 'replay';
export type Status = 'idle' | 'loading' | 'streaming' | 'paused' | 'error' | 'no-live';

const WINDOW = 240;

function toSample(c: CarData): Sample {
  return { t: +new Date(c.date), speed: c.speed, throttle: c.throttle, brake: c.brake, rpm: c.rpm, n_gear: c.n_gear, drs: c.drs };
}

function toTrackPoint(p: LocationData): TrackPoint {
  return { t: +new Date(p.date), x: p.x, y: p.y, z: p.z };
}

interface CachedData {
  carData: Record<number, CarData[]>;
  locationData?: Record<number, LocationData[]>;
  laps: Record<number, Lap[]>;
  intervals: Interval[];
  stints?: Stint[];
  drivers: DriverInfo[];
}

interface Options {
  sessionKey: number | null;
  driverNumbers: number[];
  mode: Mode;
  replaySpeed: number;
  running: boolean;
  cachedData?: CachedData | null;
}

export function useTelemetryStream({
  sessionKey,
  driverNumbers,
  mode,
  replaySpeed,
  running,
  cachedData,
}: Options) {
  const [streams, setStreams] = useState<Record<number, DriverStream>>({});
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState<number | null>(null);
  const [throttledUntil, setThrottledUntil] = useState<number | null>(null);
  const [cachedResetNonce, setCachedResetNonce] = useState(0);
  const [seekTargetMs, setSeekTargetMs] = useState<number | null>(null);
  const runningRef = useRef(running);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  useEffect(() => {
    const off = onRateLimited((until) => {
      setThrottledUntil(until);
      window.setTimeout(() => setThrottledUntil((u) => (u && u <= Date.now() ? null : u)), until - Date.now() + 200);
    });
    return () => { off(); };
  }, []);

  // ─── CACHED REPLAY PATH ───
  const cachedRef = useRef<{ idx: number } | null>(null);
  const cachedInterval = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!cachedData || mode !== 'replay') {
      cachedRef.current = null;
      if (cachedInterval.current) clearInterval(cachedInterval.current);
      return;
    }
    if (driverNumbers.length === 0) return;

    setStatus('loading');

    // Prepare cached arrays once so each replay tick is cheap.
    const perDriver: Record<number, DriverStream> = {};
    const preparedCar: Record<number, Sample[]> = {};
    const preparedLocations: Record<number, TrackPoint[]> = {};
    let globalMinT = Infinity;
    let globalMaxT = 0;

    driverNumbers.forEach((num, idx) => {
      const driver = cachedData.drivers.find((d) => d.driver_number === num) ?? {
        driver_number: num, full_name: `#${num}`, name_acronym: `#${num}`, team_name: '', team_colour: '',
      } as DriverInfo;
      const color = driver.team_colour ? `#${driver.team_colour}` : ['#00E1FF', '#FF3B6B', '#FFD400'][idx % 3];

      const carSamples = (cachedData.carData[num] ?? []).map(toSample).sort((a, b) => a.t - b.t);
      const locationSamples = (cachedData.locationData?.[num] ?? []).map(toTrackPoint).sort((a, b) => a.t - b.t);
      preparedCar[num] = carSamples;
      preparedLocations[num] = locationSamples;
      if (carSamples.length) {
        globalMinT = Math.min(globalMinT, carSamples[0].t);
        globalMaxT = Math.max(globalMaxT, carSamples[carSamples.length - 1].t);
      }

      perDriver[num] = {
        info: driver,
        color,
        samples: [],
        latest: null,
        bestLap: null,
        lastLap: null,
        lapNumber: null,
        gapToLeader: null,
        trackPosition: null,
        trackPath: downsampleTrackPath(locationSamples),
        tyreCompound: null,
        tyreAge: null,
      };
    });

    if (globalMinT === Infinity) {
      setStatus('no-live');
      return;
    }

    setStreams(perDriver);
    const replayStart = globalMinT;
    const replayEnd = globalMaxT;

    cachedRef.current = { idx: 0 };
    setStatus('streaming');

    // Stream from cache at replaySpeed
    // Base: 100ms = 1 tick of real data. At 10×, advance 1s per tick.
    const msPerTick = 200;
    const advancePerTick = msPerTick * replaySpeed;
    let cursorT = clamp(seekTargetMs ?? replayStart, replayStart, replayEnd);
    setClock(cursorT);

    if (cachedInterval.current) clearInterval(cachedInterval.current);

    cachedInterval.current = setInterval(() => {
      if (!runningRef.current) return;
      cursorT += advancePerTick;
      setClock(cursorT);

      if (cursorT >= replayEnd) {
        cursorT = replayEnd;
        // Stop at end
        if (cachedInterval.current) clearInterval(cachedInterval.current);
        return;
      }

      setStreams((prev) => {
        const next = { ...prev };
        Object.entries(next).forEach(([key, s]) => {
          const num = +key;
          const carSamples = preparedCar[num] ?? [];
          const locationSamples = preparedLocations[num] ?? [];
          const visible = carSamples.filter((s2) => s2.t <= cursorT);
          const lastWindow = visible.slice(-WINDOW);
          const locVisible = locationSamples.filter((p) => p.t <= cursorT);
          const latest = visible[visible.length - 1] ?? null;

          const laps = cachedData.laps[num] ?? [];
          const completed = completedLapsAt(laps, cursorT);
          const lapNumber = currentLapNumberAt(laps, cursorT);
          const tyre = tyreAt(cachedData.stints ?? [], num, lapNumber);
          next[num] = {
            ...s,
            samples: lastWindow,
            latest,
            bestLap: bestOf(completed),
            lastLap: lastOf(completed),
            lapNumber,
            gapToLeader: latestGapAt(cachedData.intervals, num, cursorT),
            trackPosition: locVisible[locVisible.length - 1] ?? (latest ? syntheticTrackPoint(num, latest.t, replayStart, replayEnd) : null),
            trackPath: locationSamples.length ? downsampleTrackPath(locationSamples) : syntheticTrackPath(num),
            tyreCompound: tyre.compound,
            tyreAge: tyre.age,
          };
        });
        return next;
      });
    }, msPerTick);

    return () => {
      if (cachedInterval.current) clearInterval(cachedInterval.current);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cachedData?.carData, driverNumbers.join(','), mode, replaySpeed, cachedResetNonce, seekTargetMs]);

  // ─── LIVE / API REPLAY PATH ───
  const cursor = useRef<Record<number, number>>({});
  const locationCursor = useRef<Record<number, number>>({});
  const lapsByDriver = useRef<Record<number, Lap[]>>({});
  const stintsRef = useRef<Stint[]>([]);
  const replayClock = useRef<number | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const tickCount = useRef(0);
  const inFlight = useRef(false);

  const teamColor = (info: DriverInfo, idx: number) => {
    const fallback = ['#00E1FF', '#FF3B6B', '#FFD400', '#7CFF6B', '#B980FF'];
    return info.team_colour ? `#${info.team_colour}` : fallback[idx % fallback.length];
  };

  // Init when session/drivers change (non-cached mode)
  useEffect(() => {
    if (cachedData) return;
    if (!sessionKey || driverNumbers.length === 0) return;
    setStatus('loading');
    setError(null);
    (async () => {
      try {
        const all = await OpenF1.drivers(sessionKey);
        const map: Record<number, DriverInfo> = {};
        all.forEach((d) => (map[d.driver_number] = d));

        const lapMap: Record<number, Lap[]> = {};
        await Promise.all(driverNumbers.map(async (n) => {
          try { lapMap[n] = await OpenF1.laps(sessionKey, n); } catch { lapMap[n] = []; }
        }));
        lapsByDriver.current = lapMap;

        const init: Record<number, DriverStream> = {};
        driverNumbers.forEach((n, i) => {
          const info = map[n] ?? { driver_number: n, full_name: `#${n}`, name_acronym: `#${n}`, team_name: '', team_colour: '' } as DriverInfo;
          init[n] = {
            info,
            color: teamColor(info, i),
            samples: [],
            latest: null,
            bestLap: bestOf(lapMap[n]),
            lastLap: lastOf(lapMap[n]),
            lapNumber: lastLapNumber(lapMap[n]),
            gapToLeader: null,
            trackPosition: null,
            trackPath: syntheticTrackPath(n),
            tyreCompound: null,
            tyreAge: null,
          };
        });
        setStreams(init);
        cursor.current = {};
        locationCursor.current = {};
        replayClock.current = null;
        setClock(null);
        setStatus('streaming');
      } catch (e: any) {
        setError(e?.message ?? 'Failed to load session');
        setStatus('error');
      }
    })();
  }, [sessionKey, driverNumbers.join(','), cachedData]);

  const pushSamples = useCallback((n: number, incoming: Sample[]) => {
    if (incoming.length === 0) return;
    setStreams((prev) => {
      const s = prev[n];
      if (!s) return prev;
      const merged = [...s.samples, ...incoming].slice(-WINDOW);
      const latest = merged[merged.length - 1] ?? s.latest;
      const laps = lapsByDriver.current[n];
      const lapNumber = lastLapNumber(laps);
      const tyre = tyreAt(stintsRef.current, n, lapNumber);
      return {
        ...prev,
        [n]: {
          ...s,
          samples: merged,
          latest,
          bestLap: bestOf(laps),
          lastLap: lastOf(laps),
          lapNumber,
          tyreCompound: tyre.compound,
          tyreAge: tyre.age,
          trackPosition: latest ? syntheticTrackPoint(n, latest.t, latest.t - WINDOW * 300, latest.t + 1) : s.trackPosition,
          trackPath: s.trackPath.length ? s.trackPath : syntheticTrackPath(n),
        },
      };
    });
  }, []);

  const applyIntervals = useCallback((intervals: Interval[]) => {
    const latest: Record<number, number | null> = {};
    intervals.forEach((iv) => { latest[iv.driver_number] = numToVal(iv.gap_to_leader); });
    setStreams((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((k) => {
        const n = +k;
        if (latest[n] !== undefined) next[n] = { ...next[n], gapToLeader: latest[n] };
      });
      return next;
    });
  }, []);

  const pushLocations = useCallback((n: number, incoming: TrackPoint[]) => {
    if (incoming.length === 0) return;
    setStreams((prev) => {
      const s = prev[n];
      if (!s) return prev;
      const base = s.trackPath.filter((p) => !p.synthetic);
      const merged = downsampleTrackPath([...base, ...incoming].sort((a, b) => a.t - b.t));
      return {
        ...prev,
        [n]: {
          ...s,
          trackPath: merged,
          trackPosition: merged[merged.length - 1] ?? s.trackPosition,
        },
      };
    });
  }, []);

  // Live poll
  const pollLive = useCallback(async () => {
    if (!sessionKey) return;
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      let anyData = false;
      for (const n of driverNumbers) {
        const from = cursor.current[n] ? new Date(cursor.current[n] + 1).toISOString() : new Date(Date.now() - 20_000).toISOString();
        const rows = await OpenF1.carData(sessionKey, n, from, undefined, ac.signal);
        if (rows.length) {
          anyData = true;
          const samples = rows.map(toSample).sort((a, b) => a.t - b.t);
          cursor.current[n] = samples[samples.length - 1].t;
          pushSamples(n, samples);
        }
      }
      tickCount.current += 1;
      if (tickCount.current % 5 === 0) {
        for (const n of driverNumbers) {
          try { lapsByDriver.current[n] = await OpenF1.laps(sessionKey, n, ac.signal); } catch { /* */ }
          try {
            const from = locationCursor.current[n]
              ? new Date(locationCursor.current[n] + 1).toISOString()
              : new Date(Date.now() - 20_000).toISOString();
            const rows = await OpenF1.location(sessionKey, n, from, undefined, ac.signal);
            if (rows.length) {
              const points = rows.map(toTrackPoint).sort((a, b) => a.t - b.t);
              locationCursor.current[n] = points[points.length - 1].t;
              pushLocations(n, points);
            }
          } catch { /* optional */ }
        }
        try { stintsRef.current = await OpenF1.stints(sessionKey, ac.signal); } catch { /* optional */ }
        try { applyIntervals(await OpenF1.intervals(sessionKey, ac.signal)); } catch { /* */ }
      }
      if (anyData) { setStatus('streaming'); setClock(Date.now()); }
      else { setStatus('no-live'); }
    } catch (e: any) {
      if (e?.name !== 'AbortError') { setError(e?.message ?? 'Live poll failed'); setStatus('error'); }
    }
  }, [sessionKey, driverNumbers, pushSamples, applyIntervals, pushLocations]);

  // Replay tick (API-based)
  const replayTick = useCallback(async () => {
    if (!sessionKey || replayClock.current === null) return;
    const acStart = replayClock.current;
    const step = 1000 * replaySpeed;
    const acEnd = acStart + step;
    replayClock.current = acEnd;
    setClock(acEnd);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      for (const n of driverNumbers) {
        const rows = await OpenF1.carData(sessionKey, n, new Date(acStart).toISOString(), new Date(acEnd).toISOString(), ac.signal);
        if (rows.length) {
          const samples = rows.map(toSample).sort((a, b) => a.t - b.t);
          pushSamples(n, samples);
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(e?.message ?? 'Replay failed');
    }
  }, [sessionKey, driverNumbers, replaySpeed, pushSamples]);

  // Replay start point
  useEffect(() => {
    if (cachedData || mode !== 'replay' || !sessionKey || status !== 'streaming') return;
    if (replayClock.current !== null) return;
    (async () => {
      const starts: number[] = [];
      await Promise.all(driverNumbers.map(async (n) => {
        try {
          const first = await OpenF1.carData(sessionKey, n);
          if (first.length) starts.push(+new Date(first[0].date));
        } catch { /* */ }
      }));
      if (starts.length) { replayClock.current = Math.min(...starts); setClock(replayClock.current); }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sessionKey, status, driverNumbers.join(','), cachedData]);

  // Loop driver
  useEffect(() => {
    if (cachedData) return; // handled by cached path
    if (tickRef.current) clearInterval(tickRef.current);
    if (!running || !sessionKey || status === 'error' || status === 'idle') return;

    const guarded = (fn: () => Promise<void>) => async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      try { await fn(); } finally { inFlight.current = false; }
    };

    if (mode === 'live') {
      const run = guarded(pollLive);
      run();
      tickRef.current = setInterval(run, 4000);
    } else {
      tickRef.current = setInterval(guarded(replayTick), 1500);
    }
    return () => { if (tickRef.current) clearInterval(tickRef.current); };
  }, [running, mode, sessionKey, status, pollLive, replayTick, cachedData]);

  const resetReplay = useCallback(() => {
    if (cachedData) {
      setSeekTargetMs(null);
      setCachedResetNonce((n) => n + 1);
      return;
    }
    replayClock.current = null;
    cursor.current = {};
    locationCursor.current = {};
    setStreams((prev) => {
      const next: Record<number, DriverStream> = {};
      Object.entries(prev).forEach(([k, v]) => { next[+k] = { ...v, samples: [], latest: null }; });
      return next;
    });
    setClock(null);
  }, [cachedData]);

  const seekToTime = useCallback((timeMs: number) => {
    if (cachedData) {
      setSeekTargetMs(timeMs);
      setCachedResetNonce((n) => n + 1);
      return;
    }
    replayClock.current = timeMs;
    setClock(timeMs);
    cursor.current = {};
    locationCursor.current = {};
    setStreams((prev) => {
      const next: Record<number, DriverStream> = {};
      Object.entries(prev).forEach(([k, v]) => { next[+k] = { ...v, samples: [], latest: null }; });
      return next;
    });
  }, [cachedData]);

  return { streams, status, error, clock, resetReplay, throttledUntil, seekToTime };
}

function downsampleTrackPath(points: TrackPoint[]): TrackPoint[] {
  if (points.length <= 700) return points;
  const step = Math.ceil(points.length / 700);
  return points.filter((_, i) => i % step === 0);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function tyreAt(stints: Stint[], driverNumber: number, lapNumber: number | null): { compound: string | null; age: number | null } {
  if (!lapNumber) return { compound: null, age: null };
  const stint = stints.find((s) => {
    if (s.driver_number !== driverNumber) return false;
    const end = s.lap_end ?? Infinity;
    return lapNumber >= s.lap_start && lapNumber <= end;
  });
  if (!stint) return { compound: null, age: null };
  const startAge = stint.tyre_age_at_start ?? 0;
  return {
    compound: stint.compound,
    age: Math.max(0, startAge + (lapNumber - stint.lap_start)),
  };
}

function syntheticTrackPoint(driverNumber: number, t: number, start: number, end: number): TrackPoint {
  const span = Math.max(1, end - start);
  const progress = (((t - start) / span) + (driverNumber % 10) * 0.006) % 1;
  const angle = progress * Math.PI * 2;
  return {
    t,
    x: 1500 * Math.cos(angle) + 220 * Math.sin(angle * 3),
    y: 900 * Math.sin(angle) + 160 * Math.cos(angle * 2),
    z: 0,
    synthetic: true,
  };
}

function syntheticTrackPath(driverNumber: number): TrackPoint[] {
  return Array.from({ length: 180 }, (_, i) => {
    const t = i;
    return syntheticTrackPoint(driverNumber, t, 0, 180);
  });
}

function completedLapsAt(laps: Lap[], cursorT: number): Lap[] {
  return laps.filter((lap) => {
    if (!lap.date_start || !lap.lap_duration) return false;
    return +new Date(lap.date_start) + lap.lap_duration * 1000 <= cursorT;
  });
}

function currentLapNumberAt(laps: Lap[], cursorT: number): number | null {
  let current: number | null = null;
  for (const lap of laps) {
    if (lap.date_start && +new Date(lap.date_start) <= cursorT) {
      current = lap.lap_number;
    }
  }
  return current;
}

function latestGapAt(intervals: Interval[], driverNumber: number, cursorT: number): number | null {
  let gap: number | null = null;
  for (const interval of intervals) {
    if (interval.driver_number === driverNumber && +new Date(interval.date) <= cursorT) {
      gap = numToVal(interval.gap_to_leader);
    }
  }
  return gap;
}

function bestOf(laps?: Lap[]): number | null {
  if (!laps?.length) return null;
  const vals = laps.map((l) => l.lap_duration).filter((d): d is number => !!d);
  return vals.length ? Math.min(...vals) : null;
}
function lastOf(laps?: Lap[]): number | null {
  if (!laps?.length) return null;
  for (let i = laps.length - 1; i >= 0; i--) if (laps[i].lap_duration) return laps[i].lap_duration!;
  return null;
}
function lastLapNumber(laps?: Lap[]): number | null {
  if (!laps?.length) return null;
  return laps[laps.length - 1].lap_number ?? null;
}
