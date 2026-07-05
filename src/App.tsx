import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, Radio, Play, Pause, RotateCcw, Rewind,
  Gauge, Users, ChevronDown, Zap,
  Signal, History, Download, HardDrive, X,
  Trash2, Clock, ChevronUp, AlertTriangle,
  ArrowLeft, CheckCircle2, Loader2, Database,
} from 'lucide-react';
import { OpenF1, drsLabel, type DriverInfo, type Session } from './lib/openf1';
import { useTelemetryStream, type Channel, type DriverStream, type Mode, type TrackPoint } from './lib/useTelemetryStream';
import {
  downloadSession,
  type DownloadProgress as DLProgress,
} from './lib/downloadSession';
import {
  loadSession,
  removeSession,
  clearAllCached,
  listCachedSessions,
  formatSize,
  type CachedSession,
  type SessionMeta,
} from './lib/cache';
import ChannelChart from './components/ChannelChart';
import LapVsMode from './components/LapVsMode';

const CHANNELS: { id: Channel; label: string; step?: boolean }[] = [
  { id: 'speed', label: 'Speed' },
  { id: 'throttle', label: 'Throttle' },
  { id: 'brake', label: 'Brake' },
  { id: 'rpm', label: 'RPM' },
  { id: 'n_gear', label: 'Gear', step: true },
  { id: 'drs', label: 'DRS', step: true },
];

const SESSION_ORDER = ['Practice 1', 'Practice 2', 'Practice 3', 'Sprint Qualifying', 'Sprint', 'Qualifying', 'Race'];

function sessionIcon(name: string) {
  if (name === 'Race') return '🏁';
  if (name.includes('Qualifying')) return '⏱️';
  if (name.includes('Sprint')) return '💨';
  return '🔧';
}

function fmtLap(sec: number | null): string {
  if (sec == null) return '—:—.——';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec % 1) * 1000);
  return `${m}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}

function pickDefaultDrivers(drivers: DriverInfo[], limit = 3): number[] {
  const preferred = ['VER', 'HAM', 'LEC', 'NOR', 'PIA', 'RUS', 'SAI'];
  const picked: number[] = [];
  preferred.forEach((code) => {
    const driver = drivers.find((d) => d.name_acronym === code);
    if (driver && picked.length < limit && !picked.includes(driver.driver_number)) {
      picked.push(driver.driver_number);
    }
  });
  drivers.forEach((driver) => {
    if (picked.length < limit && !picked.includes(driver.driver_number)) {
      picked.push(driver.driver_number);
    }
  });
  return picked;
}

// ============================================================
// MAIN APP
// ============================================================
export default function App() {
  const [mode, setMode] = useState<Mode>('replay');
  const [running, setRunning] = useState(true);
  const [replaySpeed, setReplaySpeed] = useState(10);

  const [weekends, setWeekends] = useState<Session[]>([]);
  const [roster, setRoster] = useState<DriverInfo[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);

  // Weekends → Sessions selection model
  const [expandedMeeting, setExpandedMeeting] = useState<number | null>(null);
  const [activeSession, setActiveSession] = useState<Session | null>(null);
  const [meetingSessions, setMeetingSessions] = useState<Record<number, Session[]>>({});
  const [meetingsLoading, setMeetingsLoading] = useState<Set<number>>(new Set());
  const [cachedSessions, setCachedSessions] = useState<SessionMeta[]>([]);
  const [cachedSet, setCachedSet] = useState<Set<number>>(new Set());

  // Active cache data
  const [activeCache, setActiveCache] = useState<CachedSession | null>(null);

  // Download state
  const [downloadProgress, setDownloadProgress] = useState<DLProgress & { sessionName?: string } | null>(null);

  // Picker visibility
  const [showPicker, setShowPicker] = useState(true);
  const [showCacheManager, setShowCacheManager] = useState(false);
  const [viewMode, setViewMode] = useState<'stream' | 'lapVs'>('stream');
  const [skipMinutes, setSkipMinutes] = useState(0);
  const [skipSeconds, setSkipSeconds] = useState(0);
  const [skipLap, setSkipLap] = useState(1);

  // Lazy-load all sessions for a meeting when expanded
  const handleToggleMeeting = useCallback(
    (m: number | null) => {
      setExpandedMeeting((prev) => {
        if (prev === m) return null;
        if (m !== null && !meetingSessions[m] && !meetingsLoading.has(m)) {
          setMeetingsLoading((p) => new Set(p).add(m));
          OpenF1.sessionsByMeeting(m)
            .then((sessions) => {
              setMeetingSessions((p) => ({ ...p, [m]: sessions }));
            })
            .catch(() => {})
            .finally(() => {
              setMeetingsLoading((p) => {
                const n = new Set(p);
                n.delete(m);
                return n;
              });
            });
        }
        return m;
      });
    },
    [meetingSessions, meetingsLoading]
  );

  // Boot
  useEffect(() => {
    (async () => {
      try {
        const [sessions, cached] = await Promise.all([
          OpenF1.recentRaces().catch(() => [] as Session[]),
          listCachedSessions(),
        ]);
        setWeekends(sessions);
        setCachedSessions(cached);
        setCachedSet(new Set(cached.map((c) => c.sessionKey)));

        if (cached.length > 0) {
          // Auto-load the most recent cached session
          const latest = cached.sort((a, b) => b.cachedAt - a.cachedAt)[0];
          handleLoadCachedSession(latest);
        } else if (sessions.length > 0) {
          setActiveSession(sessions[0]);
        }
      } catch (e: any) {
        setBootError(e?.message ?? 'Could not reach OpenF1');
      }
    })();
  }, []);

  // When active session changes, load roster
  useEffect(() => {
    if (!activeSession) {
      setRoster([]);
      setSelected([]);
      return;
    }

    if (activeCache?.sessionKey === activeSession.session_key) {
      const cachedRoster = activeCache.drivers.filter((d) => d.name_acronym);
      setRoster(cachedRoster);
      setSelected(pickDefaultDrivers(cachedRoster));
      return;
    }

    (async () => {
      try {
        const drivers = await OpenF1.drivers(activeSession.session_key);
        const clean = drivers.filter((d) => d.name_acronym);
        setRoster(clean);
        setSelected(pickDefaultDrivers(clean));
      } catch (e: any) {
        setBootError(e?.message ?? 'Could not load drivers');
      }
    })();
  }, [activeSession, activeCache]);

  // Stream hook
  const { streams, status, error, clock, resetReplay, throttledUntil, seekToTime } = useTelemetryStream({
    sessionKey: activeSession?.session_key ?? null,
    driverNumbers: selected,
    mode,
    replaySpeed,
    running,
    cachedData: activeCache
      ? {
          carData: activeCache.carData,
          locationData: activeCache.locationData,
          laps: activeCache.laps,
          intervals: activeCache.intervals,
          stints: activeCache.stints,
          drivers: activeCache.drivers,
        }
      : undefined,
  });

  const [channels, setChannels] = useState<Channel[]>(['speed', 'throttle', 'brake', 'rpm']);

  // Live countdown for throttle banner
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!throttledUntil) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [throttledUntil]);
  const cooldownLeft = throttledUntil ? Math.max(0, Math.ceil((throttledUntil - now) / 1000)) : 0;

  const orderedStreams = useMemo(
    () => selected.map((n) => streams[n]).filter(Boolean),
    [selected, streams]
  );

  const toggleDriver = (num: number) => {
    setSelected((prev) => {
      if (prev.includes(num)) return prev.length > 1 ? prev.filter((n) => n !== num) : prev;
      if (prev.length >= 3) return [...prev.slice(1), num];
      return [...prev, num];
    });
  };

  const toggleChannel = (c: Channel) =>
    setChannels((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));

  const switchMode = (m: Mode) => {
    setMode(m);
    setRunning(true);
    resetReplay();
  };

  // Load cached session into the active view
  const handleLoadCachedSession = async (meta: SessionMeta) => {
    const data = await loadSession(meta.sessionKey);
    if (!data) return;
    setActiveCache(data);
    setRoster(data.drivers.filter((d) => d.name_acronym));
    setSelected(pickDefaultDrivers(data.drivers.filter((d) => d.name_acronym)));

    // Find matching session from weekends list or create a synthetic one
    const match = weekends.find((s) => s.session_key === meta.sessionKey);
    if (match) {
      setActiveSession(match);
    } else {
      setActiveSession({
        session_key: meta.sessionKey,
        meeting_key: meta.meetingKey,
        session_name: meta.sessionName,
        session_type: meta.sessionType,
        country_name: meta.location,
        circuit_short_name: '',
        location: meta.location,
        date_start: meta.dateStart,
        date_end: '',
        year: meta.year,
      });
      // Add synthetic session to weekends list if not there
      setWeekends((prev) => {
        if (prev.some((s) => s.session_key === meta.sessionKey)) return prev;
        return [
          ...prev,
          {
            session_key: meta.sessionKey,
            meeting_key: meta.meetingKey,
            session_name: meta.sessionName,
            session_type: meta.sessionType,
            country_name: meta.location,
            circuit_short_name: '',
            location: meta.location,
            date_start: meta.dateStart,
            date_end: '',
            year: meta.year,
          },
        ];
      });
    }

    // Switch to replay mode (cached = replay)
    setMode('replay');
    setRunning(true);
    setShowPicker(false);
  };

  // Download a single session
  const handleDownloadSession = async (session: Session) => {
    setDownloadProgress({
      phase: 'drivers',
      phaseLabel: 'Starting download…',
      done: 0,
      total: 1,
      overallDone: 0,
      overallTotal: 100,
      sampleCount: 0,
      etaSeconds: 0,
      sessionName: session.session_name,
    });

    try {
      await downloadSession(session, (p) =>
        setDownloadProgress({ ...p, sessionName: session.session_name })
      );

      // Refresh cached list
      const cached = await listCachedSessions();
      setCachedSessions(cached);
      setCachedSet(new Set(cached.map((c) => c.sessionKey)));

      // Load the newly cached session
      const data = await loadSession(session.session_key);
      if (data) {
        setActiveCache(data);
        setRoster(data.drivers.filter((d) => d.name_acronym));
        setSelected(pickDefaultDrivers(data.drivers.filter((d) => d.name_acronym)));
        setActiveSession(session);
        setMode('replay');
      }

      setDownloadProgress(null);
    } catch (e: any) {
      if (e.message?.includes('aborted')) {
        setDownloadProgress(null);
      } else {
        setDownloadProgress((prev) =>
          prev ? { ...prev, phaseLabel: `Error: ${e.message}` } : null
        );
      }
    }
  };

  // Download all sessions of a meeting
  const handleDownloadWeekend = async (sessions: Session[]) => {
    for (const s of sessions) {
      if (cachedSet.has(s.session_key)) continue; // Skip already cached
      try {
        await downloadSession(s, (p) =>
          setDownloadProgress({ ...p, sessionName: s.session_name })
        );
        const cached = await listCachedSessions();
        setCachedSessions(cached);
        setCachedSet(new Set(cached.map((c) => c.sessionKey)));
      } catch {
        // Skip failed session
      }
    }
    setDownloadProgress(null);
  };

  // Remove cached session
  const handleRemoveCached = async (sessionKey: number) => {
    await removeSession(sessionKey);
    setCachedSessions((prev) => prev.filter((c) => c.sessionKey !== sessionKey));
    setCachedSet((prev) => {
      const next = new Set(prev);
      next.delete(sessionKey);
      return next;
    });
    if (activeCache?.sessionKey === sessionKey) {
      setActiveCache(null);
      setRunning(false);
    }
  };

  // Clear all cache
  const handleClearAll = async () => {
    await clearAllCached();
    setCachedSessions([]);
    setCachedSet(new Set());
    setActiveCache(null);
    setRunning(false);
    setShowCacheManager(false);
  };

  const statusMeta: Record<string, { text: string; color: string }> = {
    idle: { text: 'STANDBY', color: '#6b7787' },
    loading: { text: 'LOADING', color: '#ffd400' },
    streaming: { text: mode === 'live' ? 'LIVE' : activeCache ? 'CACHED REPLAY' : 'REPLAY', color: mode === 'live' ? '#ff2d55' : activeCache ? '#7cff6b' : '#00e1ff' },
    paused: { text: 'PAUSED', color: '#6b7787' },
    error: { text: 'ERROR', color: '#ff2d55' },
    'no-live': { text: 'NO LIVE DATA', color: '#ffd400' },
  };
  const sm = statusMeta[status] ?? statusMeta.idle;

  const activeIsCached = activeSession ? cachedSet.has(activeSession.session_key) : false;
  const sessionMarker = activeSession
    ? getSessionMarker(activeSession, clock, orderedStreams)
    : null;
  const raceSession = activeSession ? isRaceSession(activeSession) : false;
  const skipLapRange = activeCache
    ? getLapRange(activeCache.laps)
    : { min: 1, max: 1 };

  const skipToTime = () => {
    if (!activeSession) return;
    const seconds = Math.max(0, skipMinutes * 60 + skipSeconds);
    seekToTime(+new Date(activeSession.date_start) + seconds * 1000);
    setRunning(true);
  };

  const skipToLap = () => {
    if (!activeCache) return;
    const target = findLapStart(activeCache.laps, selected, skipLap);
    if (target) {
      seekToTime(target);
      setRunning(true);
    }
  };

  return (
    <div className="min-h-screen">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-[#05070c]/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1560px] flex-wrap items-center gap-3 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-lg bg-gradient-to-br from-[#ff2d55] to-[#7a0f24] shadow-lg shadow-[#ff2d5520]">
              <Activity className="h-5 w-5" strokeWidth={2.5} />
            </div>
            <div className="leading-none">
              <div className="font-display text-xl font-700 tracking-tight">
                Apex<span className="text-[#ff2d55]">·</span>Telemetry
              </div>
            </div>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {/* Open picker */}
            <button
              onClick={() => setShowPicker((p) => !p)}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-700 uppercase tracking-wide transition ${
                showPicker
                  ? 'border-[#00e1ff] bg-[#00e1ff18] text-[#00e1ff]'
                  : 'border-[var(--line)] text-[var(--dim)] hover:text-white'
              }`}
            >
              <Gauge className="h-4 w-4" />
              {activeSession ? `${activeSession.location} · ${activeSession.session_name}` : 'Select Race'}
            </button>

            {/* Cache manager */}
            <button
              onClick={() => setShowCacheManager((p) => !p)}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-700 uppercase tracking-wide transition ${
                showCacheManager
                  ? 'border-[#00e1ff] bg-[#00e1ff18] text-[#00e1ff]'
                  : 'border-[var(--line)] text-[var(--dim)] hover:text-white'
              }`}
            >
              <Database className="h-4 w-4" />
              {cachedSessions.length} cached
            </button>

            {/* Mode switch */}
            <div className="flex rounded-lg border border-[var(--line)] bg-[var(--panel)] p-0.5">
              <button
                onClick={() => switchMode('live')}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-display text-xs font-600 uppercase tracking-wide transition ${
                  mode === 'live' ? 'bg-[#ff2d55] text-white' : 'text-[var(--dim)] hover:text-white'
                }`}
              >
                <Signal className="h-3.5 w-3.5" />
                Live
              </button>
              <button
                onClick={() => switchMode('replay')}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-display text-xs font-600 uppercase tracking-wide transition ${
                  mode === 'replay' ? 'bg-[#00e1ff] text-black' : 'text-[var(--dim)] hover:text-white'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                Replay
              </button>
            </div>

            <div className="flex rounded-lg border border-[var(--line)] bg-[var(--panel)] p-0.5">
              <button
                onClick={() => setViewMode('stream')}
                className={`rounded-md px-2.5 py-1.5 font-display text-xs font-600 uppercase tracking-wide transition ${
                  viewMode === 'stream' ? 'bg-[#1b2431] text-white' : 'text-[var(--dim)] hover:text-white'
                }`}
              >
                Stream
              </button>
              <button
                onClick={() => {
                  setViewMode('lapVs');
                  setMode('replay');
                }}
                className={`rounded-md px-2.5 py-1.5 font-display text-xs font-600 uppercase tracking-wide transition ${
                  viewMode === 'lapVs' ? 'bg-[#7cff6b] text-black' : 'text-[var(--dim)] hover:text-white'
                }`}
              >
                VS Laps
              </button>
            </div>

            {/* Status */}
            <div className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2">
              <span className={`h-2.5 w-2.5 rounded-full ${status === 'streaming' && mode === 'live' ? 'live-dot' : ''}`}
                style={{ background: sm.color }}
              />
              <span className="font-mono-f1 text-xs font-700" style={{ color: sm.color }}>
                {sm.text}
              </span>
            </div>

            {/* Transport */}
            <button
              onClick={() => setRunning((r) => !r)}
              className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--line)] bg-[var(--panel)] transition hover:border-[#2c3d59]"
            >
              {running ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            {mode === 'replay' && (
              <button onClick={resetReplay} className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--line)] bg-[var(--panel)] transition hover:border-[#2c3d59]"
                title="Restart replay">
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Throttle banner */}
      {cooldownLeft > 0 && (
        <div className="border-b border-[#ffd40033] bg-[#ffd40010]">
          <div className="mx-auto flex max-w-[1560px] items-center gap-3 px-4 py-2">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#ffd400] opacity-70" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#ffd400]" />
            </span>
            <span className="font-mono-f1 text-xs text-[#ffd400]">
              Rate limited — resuming in {cooldownLeft}s
            </span>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-[1560px] px-4 py-5">
        {/* Race Weekend Picker */}
        {showPicker && (
          <RaceWeekendPicker
            weekends={weekends}
            cachedSet={cachedSet}
            expandedMeeting={expandedMeeting}
            onToggleMeeting={handleToggleMeeting}
            activeSession={activeSession}
            onSelectSession={(s) => {
              setActiveSession(s);
              setActiveCache(null);
              setMode('live');
              setRunning(true);
            }}
            onLoadCached={handleLoadCachedSession}
            onDownloadSession={handleDownloadSession}
            onDownloadWeekend={handleDownloadWeekend}
            downloading={downloadProgress !== null}
            onBack={() => setShowPicker(false)}
            meetingSessions={meetingSessions}
            meetingsLoading={meetingsLoading}
          />
        )}

        {/* Cache Manager */}
        {showCacheManager && (
          <CacheManagerPanel
            sessions={cachedSessions}
            onLoad={handleLoadCachedSession}
            onRemove={handleRemoveCached}
            onClearAll={handleClearAll}
            onClose={() => setShowCacheManager(false)}
          />
        )}

        {bootError && (
          <div className="mb-5 rounded-lg border border-[#ff2d5540] bg-[#ff2d5510] px-4 py-3 text-sm text-[#ff8095] flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" />
            {bootError}
          </div>
        )}

        {error && status !== 'loading' && (
          <div className="mb-5 rounded-lg border border-[#ff2d5540] bg-[#ff2d5510] px-4 py-3 text-sm text-[#ff8095]">
            {error}
          </div>
        )}

        {activeSession && !showPicker && !showCacheManager && (
          <>
            {/* Active session info bar */}
            <div className="mb-5 flex flex-wrap items-center gap-4 rounded-xl border border-[var(--line)] bg-[var(--panel)]/60 px-5 py-3">
              <div className="flex items-center gap-3">
                <span className="text-2xl">{sessionIcon(activeSession.session_name)}</span>
                <div>
                  <h2 className="font-display text-xl font-700 leading-none">
                    {activeSession.location} {activeSession.year}
                  </h2>
                  <p className="text-xs text-[var(--dim)]">
                    {activeSession.session_name} · {activeSession.circuit_short_name}
                  </p>
                </div>
              </div>

              <div className="ml-auto flex items-center gap-4">
                {activeIsCached && (
                  <span className="flex items-center gap-1.5 rounded-full bg-[#7cff6b18] px-3 py-1 text-xs font-700 text-[#7cff6b]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Cached locally · instant replay
                  </span>
                )}
                {sessionMarker && <SessionMarker marker={sessionMarker} />}
                {mode === 'replay' && (
                  <div className="flex items-center gap-2">
                    <Rewind className="h-4 w-4 text-[var(--dim)]" />
                    <span className="text-xs uppercase tracking-wide text-[var(--dim)]">Speed</span>
                    <div className="flex gap-1">
                      {[1, 5, 10, 30, 60].map((sp) => (
                        <button
                          key={sp}
                          onClick={() => setReplaySpeed(sp)}
                          className={`rounded px-2 py-0.5 font-mono-f1 text-xs transition ${
                            replaySpeed === sp
                              ? 'bg-[#00e1ff] text-black'
                              : 'border border-[var(--line)] text-[var(--dim)] hover:border-[#2c3d59]'
                          }`}
                        >
                          {sp}×
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {clock && (
                  <span className="font-mono-f1 text-xs text-[var(--dim)]">
                    {new Date(clock).toLocaleTimeString()}
                  </span>
                )}
              </div>
            </div>

            {mode === 'replay' && (
              <ReplaySeekPanel
                isRace={raceSession}
                isCached={!!activeCache}
                skipMinutes={skipMinutes}
                skipSeconds={skipSeconds}
                skipLap={skipLap}
                lapRange={skipLapRange}
                onMinutes={setSkipMinutes}
                onSeconds={setSkipSeconds}
                onLap={setSkipLap}
                onSkipTime={skipToTime}
                onSkipLap={skipToLap}
              />
            )}

            {/* Channel toggles */}
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <Zap className="h-4 w-4 text-[var(--dim)]" />
              {CHANNELS.map((c) => {
                const on = channels.includes(c.id);
                return (
                  <button
                    key={c.id}
                    onClick={() => toggleChannel(c.id)}
                    className={`rounded-lg border px-3 py-1.5 font-display text-sm font-600 uppercase tracking-wide transition ${
                      on
                        ? 'border-[#ff2d55] bg-[#ff2d5518] text-white'
                        : 'border-[var(--line)] text-[var(--dim)] hover:border-[#2c3d59] hover:text-white'
                    }`}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>

            {/* Driver selector */}
            <section className="mb-6">
              <div className="mb-3 flex items-center gap-2">
                <Users className="h-4 w-4 text-[var(--dim)]" />
                <h3 className="font-display text-sm font-600 uppercase tracking-[0.2em] text-[var(--dim)]">
                  Compare drivers · pick 2–3
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6">
                {roster.map((d) => {
                  const on = selected.includes(d.driver_number);
                  const color = d.team_colour ? `#${d.team_colour}` : '#00e1ff';
                  return (
                    <button
                      key={d.driver_number}
                      onClick={() => toggleDriver(d.driver_number)}
                      className={`relative overflow-hidden rounded-xl border px-3 py-3 text-left transition-all ${
                        on ? 'scale-[1.02] border-transparent' : 'border-[var(--line)] opacity-60 hover:opacity-100'
                      }`}
                      style={on ? { boxShadow: `inset 0 0 0 2px ${color}, 0 8px 24px -12px ${color}` } : {}}
                    >
                      <span className="absolute inset-y-0 left-0 w-1" style={{ background: color }} />
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md font-display text-sm font-700"
                          style={{ background: color, color: '#05070c' }}>
                          {d.driver_number}
                        </span>
                        <div className="min-w-0">
                          <div className="font-display text-base font-700 leading-none">{d.name_acronym}</div>
                          <div className="truncate text-[10px] text-[var(--dim)]">{d.team_name}</div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {viewMode === 'lapVs' ? (
              activeCache ? (
                <LapVsMode cachedSession={activeCache} selectedDrivers={selected} />
              ) : (
                <LapVsUnavailable
                  activeSession={activeSession}
                  downloading={downloadProgress !== null}
                  onDownload={() => activeSession && handleDownloadSession(activeSession)}
                />
              )
            ) : (
              <>
            {/* Timing wall */}
            <section className="mb-6 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {orderedStreams.map((s) => {
                const l = s.latest;
                const drs = l ? drsLabel(l.drs) : { on: false, text: '—' };
                return (
                  <div
                    key={s.info.driver_number}
                    className="relative overflow-hidden rounded-xl border border-[var(--line)] carbon rise"
                    style={{ boxShadow: `inset 3px 0 0 ${s.color}` }}
                  >
                    <div className="flex items-center justify-between px-4 pt-4">
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-8 w-8 place-items-center rounded-md font-display font-700"
                          style={{ background: s.color, color: '#05070c' }}>
                          {s.info.driver_number}
                        </span>
                        <div>
                          <div className="font-display text-lg font-700 leading-none">{s.info.name_acronym}</div>
                          <div className="text-[10px] text-[var(--dim)]">{s.info.team_name}</div>
                        </div>
                      </div>
                      <span className={`rounded px-2 py-0.5 font-mono-f1 text-[10px] font-700 ${
                        drs.on ? 'bg-[#7cff6b] text-black' : 'bg-[#1b2431] text-[var(--dim)]'
                      }`}>
                        DRS {drs.text}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-px bg-[var(--line)] p-px mt-4">
                      <Readout label="Speed" value={l ? `${l.speed}` : '—'} unit="km/h" big color={s.color} />
                      <Readout label="Gear" value={l ? `${l.n_gear}` : '—'} unit="" big color={s.color} />
                      <Readout label="RPM" value={l ? `${(l.rpm / 1000).toFixed(1)}k` : '—'} unit="" big color={s.color} />
                    </div>

                    <div className="space-y-2 px-4 py-3">
                      <Bar label="Throttle" value={l?.throttle ?? 0} color="#7cff6b" />
                      <Bar label="Brake" value={l?.brake ?? 0} color="#ff2d55" />
                      {raceSession && (
                        <div className="mt-3 flex items-center justify-between rounded-md border border-[var(--line)] bg-[#070b12] px-3 py-2">
                          <span className="text-[10px] uppercase tracking-wide text-[var(--dim)]">Tyre</span>
                          <span className="font-mono-f1 text-xs font-700" style={{ color: tyreColor(s.tyreCompound) }}>
                            {s.tyreCompound ?? 'UNKNOWN'}{s.tyreAge != null ? ` · ${s.tyreAge}L` : ''}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-px border-t border-[var(--line)] bg-[var(--line)]">
                      <TimeCell label="Last" value={fmtLap(s.lastLap)} />
                      <TimeCell label="Best" value={fmtLap(s.bestLap)} accent="#00e1ff" />
                      <TimeCell
                        label="Gap"
                        value={s.gapToLeader == null ? '—' : s.gapToLeader === 0 ? 'LEAD' : `+${s.gapToLeader.toFixed(3)}`}
                      />
                    </div>
                  </div>
                );
              })}
            </section>

            <TrackMap streams={orderedStreams} />

            {/* Charts */}
            {orderedStreams.length > 0 && orderedStreams.some((s) => s.samples.length > 0) ? (
              <section className="grid gap-4 lg:grid-cols-2">
                {channels.map((c) => (
                  <ChannelChart
                    key={c}
                    channel={c}
                    streams={orderedStreams}
                    step={c === 'n_gear' || c === 'drs'}
                  />
                ))}
              </section>
            ) : (
              <div className="grid place-items-center rounded-xl border border-dashed border-[var(--line)] py-20 text-center">
                <div>
                  <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-[#00e1ff]" />
                  <p className="font-display text-lg font-600">
                    {status === 'loading' ? 'Buffering telemetry…' : 'Waiting for data…'}
                  </p>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    {mode === 'live'
                      ? 'Live feed populates as cars run.'
                      : activeCache
                      ? 'Cached data loading from local storage.'
                      : `Streaming from OpenF1 at ${replaySpeed}×.`}
                  </p>
                </div>
              </div>
            )}
              </>
            )}
          </>
        )}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-4 text-xs text-[var(--dim)]">
          <span className="flex items-center gap-1.5">
            <Radio className="h-3.5 w-3.5" /> Real data via OpenF1 · unofficial · non-commercial
          </span>
          <span>Speed · Throttle · Brake · RPM · Gear · DRS · Laps · Gaps</span>
        </footer>
      </main>

      {/* Download Progress Overlay */}
      {downloadProgress && (
        <DownloadProgressOverlay
          progress={downloadProgress}
          onCancel={() => {
            setDownloadProgress(null);
          }}
        />
      )}
    </div>
  );
}

type Marker = { label: string; value: string; sub: string; tone: 'cyan' | 'pink' | 'green' };

function getSessionMarker(session: Session, clock: number | null, streams: DriverStream[]): Marker {
  const name = session.session_name.toLowerCase();
  const isQuali = name.includes('qualifying');
  const isRace = name === 'race' || session.session_type.toLowerCase() === 'race';

  if (isQuali) {
    return {
      label: 'Quali marker',
      value: clock ? formatElapsed(+new Date(session.date_start), clock) : '00:00',
      sub: 'session time',
      tone: 'cyan',
    };
  }

  if (isRace) {
    const laps = streams.map((s) => s.lapNumber ?? 0).filter(Boolean);
    const leaderLap = laps.length ? Math.max(...laps) : 1;
    const leader = streams.find((s) => s.lapNumber === leaderLap) ?? streams[0];
    return {
      label: 'Race marker',
      value: `Lap ${leaderLap || 1}`,
      sub: leader ? `${leader.info.name_acronym} reference` : 'leader reference',
      tone: 'pink',
    };
  }

  return {
    label: 'Session marker',
    value: clock ? formatElapsed(+new Date(session.date_start), clock) : '--:--',
    sub: session.session_name,
    tone: 'green',
  };
}

function isRaceSession(session: Session): boolean {
  return session.session_name.toLowerCase() === 'race' || session.session_type.toLowerCase() === 'race';
}

function getLapRange(lapsByDriver: CachedSession['laps']): { min: number; max: number } {
  const nums = Object.values(lapsByDriver).flat().map((lap) => lap.lap_number).filter((n) => Number.isFinite(n));
  return nums.length ? { min: Math.min(...nums), max: Math.max(...nums) } : { min: 1, max: 1 };
}

function findLapStart(lapsByDriver: CachedSession['laps'], preferredDrivers: number[], lapNumber: number): number | null {
  const ordered = [
    ...preferredDrivers,
    ...Object.keys(lapsByDriver).map(Number).filter((n) => !preferredDrivers.includes(n)),
  ];
  for (const driverNumber of ordered) {
    const lap = (lapsByDriver[driverNumber] ?? []).find((l) => l.lap_number === lapNumber && l.date_start);
    if (lap?.date_start) return +new Date(lap.date_start);
  }
  return null;
}

function tyreColor(compound: string | null): string {
  const c = (compound ?? '').toUpperCase();
  if (c.includes('SOFT')) return '#ff2d55';
  if (c.includes('MEDIUM')) return '#ffd400';
  if (c.includes('HARD')) return '#e8edf4';
  if (c.includes('INTER')) return '#42ff87';
  if (c.includes('WET')) return '#3b82f6';
  return '#6b7787';
}

function ReplaySeekPanel({
  isRace,
  isCached,
  skipMinutes,
  skipSeconds,
  skipLap,
  lapRange,
  onMinutes,
  onSeconds,
  onLap,
  onSkipTime,
  onSkipLap,
}: {
  isRace: boolean;
  isCached: boolean;
  skipMinutes: number;
  skipSeconds: number;
  skipLap: number;
  lapRange: { min: number; max: number };
  onMinutes: (v: number) => void;
  onSeconds: (v: number) => void;
  onLap: (v: number) => void;
  onSkipTime: () => void;
  onSkipLap: () => void;
}) {
  return (
    <div className="mb-5 rounded-xl border border-[var(--line)] bg-[var(--panel)]/60 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <div className="font-display text-sm font-700 uppercase tracking-wide">
            {isRace ? 'Skip to lap' : 'Skip to session time'}
          </div>
          <div className="text-xs text-[var(--dim)]">
            {isCached ? 'Seeking uses local cached timestamps.' : 'Cache the session for accurate seeking.'}
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isRace ? (
            <>
              <input
                type="number"
                min={lapRange.min}
                max={lapRange.max}
                value={skipLap}
                onChange={(e) => onLap(Number(e.target.value))}
                disabled={!isCached}
                className="w-24 rounded-md border border-[var(--line)] bg-[#070b12] px-2 py-1.5 font-mono-f1 text-sm outline-none focus:border-[#00e1ff] disabled:opacity-40"
              />
              <span className="font-mono-f1 text-xs text-[var(--dim)]">Lap {lapRange.min}-{lapRange.max}</span>
              <button
                onClick={onSkipLap}
                disabled={!isCached}
                className="rounded-md bg-[#ff2d5518] px-3 py-1.5 text-xs font-700 uppercase tracking-wide text-[#ff8095] transition hover:bg-[#ff2d5528] disabled:opacity-40"
              >
                Jump
              </button>
            </>
          ) : (
            <>
              <input
                type="number"
                min={0}
                value={skipMinutes}
                onChange={(e) => onMinutes(Number(e.target.value))}
                className="w-20 rounded-md border border-[var(--line)] bg-[#070b12] px-2 py-1.5 font-mono-f1 text-sm outline-none focus:border-[#00e1ff]"
              />
              <span className="text-xs text-[var(--dim)]">min</span>
              <input
                type="number"
                min={0}
                max={59}
                value={skipSeconds}
                onChange={(e) => onSeconds(Number(e.target.value))}
                className="w-20 rounded-md border border-[var(--line)] bg-[#070b12] px-2 py-1.5 font-mono-f1 text-sm outline-none focus:border-[#00e1ff]"
              />
              <span className="text-xs text-[var(--dim)]">sec</span>
              <button
                onClick={onSkipTime}
                className="rounded-md bg-[#00e1ff18] px-3 py-1.5 text-xs font-700 uppercase tracking-wide text-[#00e1ff] transition hover:bg-[#00e1ff28]"
              >
                Jump
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function formatElapsed(startMs: number, currentMs: number): string {
  const elapsed = Math.max(0, Math.floor((currentMs - startMs) / 1000));
  const h = Math.floor(elapsed / 3600);
  const m = Math.floor((elapsed % 3600) / 60);
  const s = elapsed % 60;
  return h > 0
    ? `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
    : `${m}:${s.toString().padStart(2, '0')}`;
}

function SessionMarker({ marker }: { marker: Marker }) {
  const tone = {
    cyan: 'border-[#00e1ff33] bg-[#00e1ff12] text-[#00e1ff]',
    pink: 'border-[#ff2d5533] bg-[#ff2d5512] text-[#ff8095]',
    green: 'border-[#7cff6b33] bg-[#7cff6b12] text-[#7cff6b]',
  }[marker.tone];

  return (
    <div className={`rounded-lg border px-3 py-1.5 ${tone}`}>
      <div className="text-[9px] font-700 uppercase tracking-[0.18em] opacity-75">{marker.label}</div>
      <div className="font-mono-f1 text-sm font-700 leading-none">{marker.value}</div>
      <div className="text-[10px] opacity-70">{marker.sub}</div>
    </div>
  );
}

function LapVsUnavailable({
  activeSession,
  downloading,
  onDownload,
}: {
  activeSession: Session;
  downloading: boolean;
  onDownload: () => void;
}) {
  return (
    <section className="mb-6 rounded-xl border border-[#7cff6b33] bg-[#7cff6b08] p-6 text-center rise">
      <div className="mx-auto max-w-xl">
        <div className="mb-2 font-display text-lg font-700 uppercase tracking-wide text-[#7cff6b]">
          Cache Required For VS Laps
        </div>
        <p className="text-sm text-[var(--dim)]">
          Lap VS needs the full session telemetry so it can isolate exact lap windows and align each
          driver by lap progress. Cache {activeSession.location} {activeSession.session_name} once,
          then compare fastest laps or specific lap numbers with no API calls.
        </p>
        <button
          onClick={onDownload}
          disabled={downloading}
          className="mt-4 rounded-lg border border-[#7cff6b33] bg-[#7cff6b18] px-4 py-2 text-xs font-700 uppercase tracking-wide text-[#7cff6b] transition hover:bg-[#7cff6b28] disabled:opacity-50"
        >
          {downloading ? 'Downloading...' : 'Cache this session'}
        </button>
      </div>
    </section>
  );
}

function TrackMap({ streams }: { streams: DriverStream[] }) {
  const reference = streams
    .map((s) => s.trackPath.filter((p) => !p.synthetic))
    .sort((a, b) => b.length - a.length)[0] ?? [];
  const hasActual = reference.length > 12;
  const path = hasActual ? reference : syntheticDisplayPath();
  const project = createMapProjector(path, 520, 260, 28);
  const trackD = path.map((p, i) => {
    const pp = project(p);
    return `${i === 0 ? 'M' : 'L'} ${pp.x.toFixed(1)} ${pp.y.toFixed(1)}`;
  }).join(' ');

  return (
    <section className="mb-6 rounded-2xl border border-[var(--line)] bg-[var(--panel)]/80 p-4 rise shadow-2xl shadow-black/20">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="font-display text-lg font-700 uppercase tracking-wide">Track Map</h3>
          <p className="text-xs text-[var(--dim)]">
            {hasActual ? 'OpenF1 x/y position data' : 'Synthetic position trace until this session is cached with location data'}
          </p>
        </div>
        <span className="rounded-full border border-[var(--line)] px-3 py-1 font-mono-f1 text-[10px] text-[var(--dim)]">
          {streams.length} cars
        </span>
      </div>
      <svg viewBox="0 0 520 260" className="h-[260px] w-full overflow-visible rounded-xl bg-[#05080d]">
        <defs>
          <radialGradient id="trackGlow" cx="50%" cy="45%" r="70%">
            <stop offset="0%" stopColor="#152033" />
            <stop offset="100%" stopColor="#05080d" />
          </radialGradient>
        </defs>
        <rect width="520" height="260" fill="url(#trackGlow)" rx="12" />
        <path d={trackD} fill="none" stroke="#25354d" strokeWidth="24" strokeLinecap="round" strokeLinejoin="round" />
        <path d={trackD} fill="none" stroke="#090e16" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" />
        <path d={trackD} fill="none" stroke="#465a78" strokeWidth="1.5" strokeDasharray="6 9" strokeLinecap="round" />
        {streams.map((s, index) => {
          const fallbackPath = syntheticDisplayPath(index);
          const pos = hasActual && s.trackPosition && !s.trackPosition.synthetic
            ? s.trackPosition
            : s.trackPath.find((p) => p.synthetic) ?? fallbackPath[index * 8] ?? fallbackPath[0];
          const pp = project(pos);
          return (
            <g key={s.info.driver_number}>
              <circle cx={pp.x} cy={pp.y} r="10" fill={s.color} opacity="0.28" />
              <circle cx={pp.x} cy={pp.y} r="5.5" fill={s.color} stroke="#fff" strokeWidth="1.5" />
              <text x={pp.x} y={pp.y - 13} textAnchor="middle" fill="#e8edf4" fontSize="11" fontWeight="700">
                {s.info.name_acronym}
              </text>
            </g>
          );
        })}
      </svg>
    </section>
  );
}

function createMapProjector(points: TrackPoint[], width: number, height: number, pad: number) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const offX = (width - spanX * scale) / 2;
  const offY = (height - spanY * scale) / 2;
  return (p: TrackPoint) => ({
    x: offX + (p.x - minX) * scale,
    y: offY + (p.y - minY) * scale,
  });
}

function syntheticDisplayPath(offset = 0): TrackPoint[] {
  return Array.from({ length: 180 }, (_, i) => {
    const angle = (i / 180) * Math.PI * 2 + offset * 0.012;
    return {
      t: i,
      x: 1500 * Math.cos(angle) + 220 * Math.sin(angle * 3),
      y: 900 * Math.sin(angle) + 160 * Math.cos(angle * 2),
      synthetic: true,
    };
  });
}

// ============================================================
// RACE WEEKEND PICKER
// ============================================================
function RaceWeekendPicker({
  weekends,
  cachedSet,
  expandedMeeting,
  onToggleMeeting,
  activeSession,
  onSelectSession,
  onLoadCached,
  onDownloadSession,
  onDownloadWeekend,
  downloading,
  onBack,
  meetingSessions,
  meetingsLoading,
}: {
  weekends: Session[];
  cachedSet: Set<number>;
  expandedMeeting: number | null;
  onToggleMeeting: (m: number | null) => void;
  activeSession: Session | null;
  onSelectSession: (s: Session) => void;
  onLoadCached: (meta: SessionMeta) => void;
  onDownloadSession: (s: Session) => void;
  onDownloadWeekend: (sessions: Session[]) => void;
  downloading: boolean;
  onBack: () => void;
  meetingSessions: Record<number, Session[]>;
  meetingsLoading: Set<number>;
}) {
  // Group meetings (from race sessions + any loaded full-weekend sessions)
  const meetings = useMemo(() => {
    const map = new Map<number, { location: string; year: number; sessions: Session[] }>();
    weekends.forEach((s) => {
      const mk = s.meeting_key;
      if (!map.has(mk)) map.set(mk, { location: s.location, year: s.year, sessions: [] });
      map.get(mk)!.sessions.push(s);
    });
    // Merge any loaded full-weekend sessions
    Object.entries(meetingSessions).forEach(([keyStr, sessions]) => {
      const mk = +keyStr;
      if (map.has(mk)) {
        // Add sessions not already present
        const existingKeys = new Set(map.get(mk)!.sessions.map((s) => s.session_key));
        sessions.forEach((s) => {
          if (!existingKeys.has(s.session_key)) map.get(mk)!.sessions.push(s);
        });
      } else if (sessions.length > 0) {
        map.set(mk, { location: sessions[0].location, year: sessions[0].year, sessions });
      }
    });
    return Array.from(map.entries())
      .map(([key, val]) => ({ meetingKey: key, ...val }))
      .sort((a, b) => {
        const da = Math.max(...a.sessions.map((s) => +new Date(s.date_start)));
        const db = Math.max(...b.sessions.map((s) => +new Date(s.date_start)));
        return db - da;
      });
  }, [weekends, meetingSessions]);

  const [cachedMeta, setCachedMeta] = useState<SessionMeta[]>([]);
  useEffect(() => {
    listCachedSessions().then(setCachedMeta);
  }, [cachedSet]);

  return (
    <div className="mb-6 rise">
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-display text-lg font-700 uppercase tracking-wide">Race Weekend Browser</h2>
        <button onClick={onBack} className="text-xs text-[var(--dim)] hover:text-white flex items-center gap-1">
          <ArrowLeft className="h-3.5 w-3.5" /> Close
        </button>
      </div>

      <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-2">
        {meetings.map((m) => {
          const isExpanded = expandedMeeting === m.meetingKey;
          const cachedCount = m.sessions.filter((s) => cachedSet.has(s.session_key)).length;
          const allCached = cachedCount === m.sessions.length && cachedCount > 0;
          const hasCached = cachedCount > 0;

          return (
            <div
              key={m.meetingKey}
              className={`rounded-xl border transition-all ${
                isExpanded ? 'border-[#2c3d59] bg-[var(--panel)]' : 'border-[var(--line)] bg-[var(--panel)]/60 hover:bg-[var(--panel)]'
              }`}
            >
              {/* Meeting header */}
              <button
                onClick={() => onToggleMeeting(isExpanded ? null : m.meetingKey)}
                className="w-full flex items-center justify-between px-4 py-3"
              >
                <div className="flex items-center gap-3">
                  <span className="text-lg">🏎️</span>
                  <div className="text-left">
                    <div className="font-display text-base font-700 leading-none">
                      {m.location} <span className="text-[var(--dim)] font-500">{m.year}</span>
                    </div>
                    <div className="flex items-center gap-2 mt-1">
                      {meetingsLoading.has(m.meetingKey) ? (
                        <span className="flex items-center gap-1 text-[10px] text-[#00e1ff]">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Loading all sessions…
                        </span>
                      ) : (
                        <>
                          <span className="text-[10px] uppercase tracking-wide text-[var(--dim)]">
                            {m.sessions.length} sessions
                          </span>
                          {hasCached && (
                            <span className={`text-[10px] font-700 ${allCached ? 'text-[#7cff6b]' : 'text-[#ffd400]'}`}>
                              {allCached ? '✓ Fully cached' : `${cachedCount}/${m.sessions.length} cached`}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {hasCached && (
                    <HardDrive className="h-4 w-4 text-[#00e1ff]" />
                  )}
                  {isExpanded ? <ChevronUp className="h-5 w-5 text-[var(--dim)]" /> : <ChevronDown className="h-5 w-5 text-[var(--dim)]" />}
                </div>
              </button>

              {/* Expanded sessions */}
              {isExpanded && (
                <div className="border-t border-[var(--line)] p-3">
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {m.sessions.sort((a, b) => {
                      const ia = SESSION_ORDER.indexOf(a.session_name);
                      const ib = SESSION_ORDER.indexOf(b.session_name);
                      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
                    }).map((s) => {
                      const isCached = cachedSet.has(s.session_key);
                      const isActive = activeSession?.session_key === s.session_key;
                      const meta = cachedMeta.find((c) => c.sessionKey === s.session_key);
                      const icon = sessionIcon(s.session_name);

                      return (
                        <div
                          key={s.session_key}
                          className={`group relative rounded-lg border p-3 transition-all ${
                            isActive
                              ? 'border-[#ff2d55] bg-[#ff2d5510]'
                              : isCached
                              ? 'border-[#7cff6b40] bg-[#7cff6b08] hover:bg-[#7cff6b12]'
                              : 'border-[var(--line)] hover:border-[#2c3d59]'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <span className="text-xl leading-none mt-0.5">{icon}</span>
                            <div className="min-w-0 flex-1">
                              <div className="font-display text-sm font-700 leading-none">{s.session_name}</div>
                              <div className="flex items-center gap-2 mt-1.5">
                                {isCached ? (
                                  <span className="text-[10px] text-[#7cff6b] font-700 flex items-center gap-0.5">
                                    <CheckCircle2 className="h-3 w-3" />
                                    {meta ? formatSize(meta.sampleCount) : 'Cached'}
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-[var(--dim)]">Not cached</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex gap-1.5 mt-3">
                            {isCached ? (
                              <button
                                onClick={() => {
                                  if (meta) onLoadCached(meta);
                                }}
                                className="flex-1 rounded-md bg-[#7cff6b20] px-2 py-1.5 text-[11px] font-700 uppercase tracking-wide text-[#7cff6b] hover:bg-[#7cff6b30] transition"
                              >
                                Load & Replay
                              </button>
                            ) : (
                              <button
                                onClick={() => onDownloadSession(s)}
                                disabled={downloading}
                                className="flex-1 rounded-md bg-[#00e1ff18] px-2 py-1.5 text-[11px] font-700 uppercase tracking-wide text-[#00e1ff] hover:bg-[#00e1ff28] transition disabled:opacity-50"
                              >
                                <Download className="inline h-3 w-3 mr-1" />
                                Download
                              </button>
                            )}
                            {!isActive && !isCached && (
                              <button
                                onClick={() => onSelectSession(s)}
                                className="rounded-md border border-[var(--line)] px-2 py-1.5 text-[11px] text-[var(--dim)] hover:text-white hover:border-[#2c3d59] transition"
                              >
                                Live
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Download all */}
                  {!allCached && (
                    <button
                      onClick={() => onDownloadWeekend(m.sessions)}
                      disabled={downloading}
                      className="mt-3 w-full rounded-lg border border-dashed border-[#00e1ff33] bg-[#00e1ff08] px-4 py-2.5 text-xs font-700 uppercase tracking-wide text-[#00e1ff] hover:bg-[#00e1ff14] transition disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      <Download className="h-4 w-4" />
                      Download all {m.sessions.length} sessions for this weekend
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {meetings.length === 0 && (
          <div className="text-center py-10 text-[var(--dim)]">
            <Gauge className="h-8 w-8 mx-auto mb-3 opacity-30" />
            <p>No race weekends found.</p>
            <p className="text-xs mt-1">Try when a session is live or coming soon.</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================
// CACHE MANAGER PANEL
// ============================================================
function CacheManagerPanel({
  sessions,
  onLoad,
  onRemove,
  onClearAll,
  onClose,
}: {
  sessions: SessionMeta[];
  onLoad: (meta: SessionMeta) => void;
  onRemove: (key: number) => void;
  onClearAll: () => void;
  onClose: () => void;
}) {
  const grouped = useMemo(() => {
    const map = new Map<string, SessionMeta[]>();
    sessions.forEach((s) => {
      const key = `${s.location} ${s.year}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    });
    return Array.from(map.entries()).map(([name, items]) => ({
      name,
      totalSamples: items.reduce((sum, s) => sum + s.sampleCount, 0),
      sessions: items.sort((a, b) => +new Date(b.dateStart) - +new Date(a.dateStart)),
    }));
  }, [sessions]);

  return (
    <div className="mb-6 rise">
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-display text-lg font-700 uppercase tracking-wide">Cached Sessions</h2>
        <div className="flex items-center gap-3">
          {sessions.length > 0 && (
            <button
              onClick={onClearAll}
              className="text-xs text-[#ff2d55] hover:text-[#ff6080] flex items-center gap-1"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear all
            </button>
          )}
          <button onClick={onClose} className="text-xs text-[var(--dim)] hover:text-white flex items-center gap-1">
            <X className="h-3.5 w-3.5" /> Close
          </button>
        </div>
      </div>

      {grouped.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--line)] p-8 text-center text-[var(--dim)]">
          <Database className="h-8 w-8 mx-auto mb-3 opacity-30" />
          <p className="font-display text-sm">No cached sessions yet</p>
          <p className="text-xs mt-1">Download a session from the Race Weekend Browser.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {grouped.map((g) => (
            <div key={g.name} className="rounded-xl border border-[var(--line)] bg-[var(--panel)]/60 p-4">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-lg">🏎️</span>
                  <span className="font-display text-base font-700">{g.name}</span>
                </div>
                <span className="text-[11px] text-[var(--dim)] font-mono-f1">
                  {g.sessions.length} sessions · {formatSize(g.totalSamples)}
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {g.sessions.map((s) => (
                  <div
                    key={s.sessionKey}
                    className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm">{sessionIcon(s.sessionName)}</span>
                      <div>
                        <div className="font-display text-sm font-600 leading-none">{s.sessionName}</div>
                        <div className="text-[10px] text-[var(--dim)] font-mono-f1 mt-0.5">
                          {formatSize(s.sampleCount)}
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-1">
                      <button
                        onClick={() => onLoad(s)}
                        className="rounded px-2 py-1 text-[10px] font-700 uppercase text-[#00e1ff] hover:bg-[#00e1ff18] transition"
                      >
                        Load
                      </button>
                      <button
                        onClick={() => onRemove(s.sessionKey)}
                        className="rounded px-2 py-1 text-[10px] text-[var(--dim)] hover:text-[#ff2d55] hover:bg-[#ff2d5510] transition"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================
// DOWNLOAD PROGRESS OVERLAY
// ============================================================
function DownloadProgressOverlay({
  progress,
  onCancel,
}: {
  progress: {
    phase: string;
    phaseLabel: string;
    done: number;
    total: number;
    overallDone: number;
    overallTotal: number;
    sampleCount: number;
    etaSeconds: number;
    sessionName?: string;
  };
  onCancel: () => void;
}) {
  const phasePct = progress.total > 0 ? (progress.done / progress.total) * 100 : 0;
  const overallPct = progress.overallDone;
  const phaseUnit = ['car_telemetry', 'location', 'laps'].includes(progress.phase) ? 'drivers' : 'steps';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-6 rise shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-lg bg-[#00e1ff18]">
              <Download className="h-5 w-5 text-[#00e1ff]" />
            </div>
            <div>
              <div className="font-display text-base font-700">Downloading Telemetry</div>
              {progress.sessionName && (
                <div className="text-xs text-[var(--dim)]">{progress.sessionName}</div>
              )}
            </div>
          </div>
          <button
            onClick={onCancel}
            className="rounded-lg p-2 hover:bg-[var(--panel-2)] transition"
          >
            <X className="h-5 w-5 text-[var(--dim)]" />
          </button>
        </div>

        {/* Overall progress */}
        <div className="mb-4">
          <div className="flex justify-between text-xs text-[var(--dim)] mb-1.5">
            <span>{progress.phaseLabel}</span>
            <span className="font-mono-f1">{Math.round(overallPct)}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-[#141c28]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#00e1ff] to-[#00e1ff80] transition-all duration-300"
              style={{ width: `${Math.min(100, overallPct)}%` }}
            />
          </div>
        </div>

        {/* Phase progress */}
        <div className="mb-4">
          <div className="flex justify-between text-[10px] text-[var(--dim)] mb-1">
            <span>Current phase</span>
            <span className="font-mono-f1">
              {progress.done}/{progress.total} {phaseUnit}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-[#141c28]">
            <div
              className="h-full rounded-full bg-[#ff2d55] transition-all duration-150"
              style={{ width: `${phasePct}%` }}
            />
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-3 mb-4">
          <div className="rounded-lg bg-[#141c28] px-3 py-2 text-center">
            <div className="text-[9px] uppercase tracking-wide text-[var(--dim)]">Samples</div>
            <div className="font-mono-f1 text-sm font-700 text-[#00e1ff]">
              {(progress.sampleCount / 1000).toFixed(0)}k
            </div>
          </div>
          <div className="rounded-lg bg-[#141c28] px-3 py-2 text-center">
            <div className="text-[9px] uppercase tracking-wide text-[var(--dim)]">Size</div>
            <div className="font-mono-f1 text-sm font-700 text-[#7cff6b]">
              {formatSize(progress.sampleCount)}
            </div>
          </div>
          <div className="rounded-lg bg-[#141c28] px-3 py-2 text-center">
            <div className="text-[9px] uppercase tracking-wide text-[var(--dim)]">ETA</div>
            <div className="font-mono-f1 text-sm font-700 text-[#ffd400]">
              {progress.etaSeconds}s
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[10px] text-[var(--dim)]">
          <Clock className="h-3.5 w-3.5" />
          <span>
            Downloading at ~2.2 req/s to stay within OpenF1's rate limit.
            This is a one-time cost — once cached, replay is instant.
          </span>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// SMALL COMPONENTS
// ============================================================
function Readout({ label, value, unit, big, color }: { label: string; value: string; unit: string; big?: boolean; color: string }) {
  return (
    <div className="bg-[var(--panel)] px-3 py-2.5">
      <div className="text-[9px] uppercase tracking-[0.15em] text-[var(--dim)]">{label}</div>
      <div className={`font-mono-f1 font-700 ${big ? 'text-2xl' : 'text-lg'}`} style={{ color }}>
        {value}
        {unit && <span className="ml-0.5 text-[10px] text-[var(--dim)]">{unit}</span>}
      </div>
    </div>
  );
}

function Bar({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div>
      <div className="mb-0.5 flex justify-between text-[10px] uppercase tracking-wide text-[var(--dim)]">
        <span>{label}</span>
        <span className="font-mono-f1" style={{ color }}>{Math.round(value)}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-[#141c28]">
        <div
          className="h-full rounded-full transition-[width] duration-150"
          style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color }}
        />
      </div>
    </div>
  );
}

function TimeCell({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="bg-[var(--panel)] px-3 py-2 text-center">
      <div className="text-[9px] uppercase tracking-[0.15em] text-[var(--dim)]">{label}</div>
      <div className="font-mono-f1 text-sm font-700" style={{ color: accent ?? '#e8edf4' }}>{value}</div>
    </div>
  );
}
