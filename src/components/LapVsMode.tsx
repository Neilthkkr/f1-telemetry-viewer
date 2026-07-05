import { useMemo, useState, type ReactNode } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CachedSession } from '../lib/cache';
import type { CarData, DriverInfo, Lap, LocationData } from '../lib/openf1';

type Channel = 'speed' | 'throttle' | 'brake' | 'rpm' | 'n_gear' | 'drs';
type Strategy = 'fastest' | 'number' | 'custom';

const CHANNELS: { id: Channel; label: string; unit: string; domain: [number, number] | ['auto', 'auto'] }[] = [
  { id: 'speed', label: 'Speed', unit: 'km/h', domain: [0, 360] },
  { id: 'throttle', label: 'Throttle', unit: '%', domain: [0, 100] },
  { id: 'brake', label: 'Brake', unit: '%', domain: [0, 100] },
  { id: 'rpm', label: 'RPM', unit: 'rpm', domain: [0, 14000] },
  { id: 'n_gear', label: 'Gear', unit: '', domain: [0, 8] },
  { id: 'drs', label: 'DRS', unit: '', domain: [0, 14] },
];

interface TrackPoint {
  t: number;
  x: number;
  y: number;
  z?: number;
  synthetic?: boolean;
}

interface LapSelection {
  driver: DriverInfo;
  color: string;
  lap: Lap | null;
  samples: CarData[];
  locations: TrackPoint[];
  avgSpeed: number | null;
  maxSpeed: number | null;
  fullThrottlePct: number | null;
  brakePct: number | null;
}

export default function LapVsMode({ cachedSession, selectedDrivers }: { cachedSession: CachedSession; selectedDrivers: number[] }) {
  const [strategy, setStrategy] = useState<Strategy>('fastest');
  const [lapNumber, setLapNumber] = useState(1);
  const [customLaps, setCustomLaps] = useState<Record<number, number>>({});
  const [primaryChannel, setPrimaryChannel] = useState<Channel>('speed');
  const [secondaryChannel, setSecondaryChannel] = useState<Channel>('throttle');
  const [hoverProgress, setHoverProgress] = useState<number | null>(null);

  const drivers = useMemo(
    () => selectedDrivers.map((n) => cachedSession.drivers.find((d) => d.driver_number === n)).filter(Boolean) as DriverInfo[],
    [cachedSession.drivers, selectedDrivers]
  );

  const lapRange = useMemo(() => {
    const nums = Object.values(cachedSession.laps).flat().map((l) => l.lap_number).filter((n) => Number.isFinite(n));
    return { min: nums.length ? Math.min(...nums) : 1, max: nums.length ? Math.max(...nums) : 1 };
  }, [cachedSession.laps]);

  const selections = useMemo<LapSelection[]>(() => {
    return drivers.map((driver, idx) => {
      const laps = validLaps(cachedSession.laps[driver.driver_number] ?? []);
      const targetLap = pickLap(laps, strategy, lapNumber, customLaps[driver.driver_number]);
      const samples = targetLap ? samplesForLap(cachedSession.carData[driver.driver_number] ?? [], targetLap) : [];
      const locations = targetLap ? locationsForLap(cachedSession.locationData?.[driver.driver_number] ?? [], targetLap) : [];
      const speedValues = samples.map((s) => s.speed).filter((v) => Number.isFinite(v));
      const color = driver.team_colour ? `#${driver.team_colour}` : ['#00E1FF', '#FF3B6B', '#FFD400'][idx % 3];

      return {
        driver,
        color,
        lap: targetLap,
        samples,
        locations,
        avgSpeed: speedValues.length ? speedValues.reduce((a, b) => a + b, 0) / speedValues.length : null,
        maxSpeed: speedValues.length ? Math.max(...speedValues) : null,
        fullThrottlePct: samples.length ? (samples.filter((s) => s.throttle >= 98).length / samples.length) * 100 : null,
        brakePct: samples.length ? (samples.filter((s) => s.brake > 0).length / samples.length) * 100 : null,
      };
    });
  }, [cachedSession, customLaps, drivers, lapNumber, strategy]);

  const fastest = selections
    .filter((s) => s.lap?.lap_duration)
    .sort((a, b) => (a.lap!.lap_duration ?? Infinity) - (b.lap!.lap_duration ?? Infinity))[0];

  return (
    <section className="mb-6 rounded-2xl border border-[var(--line)] bg-[var(--panel)]/80 p-4 rise shadow-2xl shadow-black/20">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-xl font-700 uppercase tracking-wide">Lap VS Mode</h3>
          <p className="text-xs text-[var(--dim)]">Compare exact laps, synchronized by lap progress and track position.</p>
        </div>
        {fastest && (
          <div className="rounded-xl border border-[#7cff6b33] bg-[#7cff6b10] px-4 py-2 text-right">
            <div className="text-[9px] font-700 uppercase tracking-[0.18em] text-[#7cff6b]">Fastest selected</div>
            <div className="font-mono-f1 text-sm font-700 text-[#7cff6b]">{fastest.driver.name_acronym} {formatLap(fastest.lap!.lap_duration)}</div>
          </div>
        )}
      </div>

      <div className="mb-4 grid gap-3 lg:grid-cols-[0.9fr_1.1fr]">
        <div className="rounded-xl border border-[var(--line)] bg-[#070b12] p-3">
          <div className="mb-2 text-[10px] font-700 uppercase tracking-[0.18em] text-[var(--dim)]">Lap selector</div>
          <div className="grid grid-cols-3 gap-2">
            <ModeButton active={strategy === 'fastest'} onClick={() => setStrategy('fastest')}>Fastest</ModeButton>
            <ModeButton active={strategy === 'number'} onClick={() => setStrategy('number')}>Lap #</ModeButton>
            <ModeButton active={strategy === 'custom'} onClick={() => setStrategy('custom')}>Per Driver</ModeButton>
          </div>

          {strategy === 'number' && (
            <div className="mt-3 flex items-center gap-3">
              <label className="text-xs text-[var(--dim)]">Compare lap</label>
              <input
                type="number"
                min={lapRange.min}
                max={lapRange.max}
                value={lapNumber}
                onChange={(e) => setLapNumber(Number(e.target.value))}
                className="w-24 rounded-md border border-[var(--line)] bg-[var(--panel)] px-2 py-1.5 font-mono-f1 text-sm outline-none focus:border-[#00e1ff]"
              />
              <span className="text-[10px] text-[var(--dim)]">range {lapRange.min}-{lapRange.max}</span>
            </div>
          )}

          {strategy === 'custom' && (
            <div className="mt-3 space-y-2">
              {drivers.map((driver) => {
                const laps = validLaps(cachedSession.laps[driver.driver_number] ?? []);
                return (
                  <div key={driver.driver_number} className="flex items-center gap-2">
                    <span className="w-12 font-display text-sm font-700">{driver.name_acronym}</span>
                    <select
                      value={customLaps[driver.driver_number] ?? laps[0]?.lap_number ?? ''}
                      onChange={(e) => setCustomLaps((prev) => ({ ...prev, [driver.driver_number]: Number(e.target.value) }))}
                      className="flex-1 rounded-md border border-[var(--line)] bg-[var(--panel)] px-2 py-1.5 text-xs outline-none focus:border-[#00e1ff]"
                    >
                      {laps.map((lap) => <option key={lap.lap_number} value={lap.lap_number}>Lap {lap.lap_number} · {formatLap(lap.lap_duration)}</option>)}
                    </select>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <VsTrackMap selections={selections} hoverProgress={hoverProgress ?? 50} />
      </div>

      <div className="mb-4 grid gap-3 md:grid-cols-3">
        {selections.map((selection) => <LapSummary key={selection.driver.driver_number} selection={selection} />)}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <TelemetryPanel
          title="Telemetry Panel A"
          channel={primaryChannel}
          setChannel={setPrimaryChannel}
          selections={selections}
          onHover={setHoverProgress}
        />
        <TelemetryPanel
          title="Telemetry Panel B"
          channel={secondaryChannel}
          setChannel={setSecondaryChannel}
          selections={selections}
          onHover={setHoverProgress}
        />
      </div>
    </section>
  );
}

function TelemetryPanel({
  title,
  channel,
  setChannel,
  selections,
  onHover,
}: {
  title: string;
  channel: Channel;
  setChannel: (c: Channel) => void;
  selections: LapSelection[];
  onHover: (progress: number | null) => void;
}) {
  const chartData = useMemo(() => buildNormalizedChart(selections, channel), [selections, channel]);
  const channelMeta = CHANNELS.find((c) => c.id === channel)!;

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[#070b12] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-display text-base font-700 uppercase tracking-wide">{title}</h4>
          <p className="text-xs text-[var(--dim)]">{channelMeta.label} · 0-100% lap progress</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {CHANNELS.map((c) => (
            <button
              key={c.id}
              onClick={() => setChannel(c.id)}
              className={`rounded-md border px-2.5 py-1 font-display text-[11px] font-700 uppercase tracking-wide transition ${
                channel === c.id
                  ? 'border-[#ff2d55] bg-[#ff2d5518] text-white'
                  : 'border-[var(--line)] text-[var(--dim)] hover:border-[#2c3d59] hover:text-white'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={chartData}
            margin={{ top: 8, right: 12, left: -14, bottom: 0 }}
            onMouseMove={(state: any) => {
              if (state?.activeLabel != null) onHover(Number(state.activeLabel));
            }}
            onMouseLeave={() => onHover(null)}
          >
            <CartesianGrid stroke="#182130" vertical={false} />
            <XAxis dataKey="progress" stroke="#3a475a" fontSize={10} tickFormatter={(v) => `${v}%`} tickLine={false} axisLine={false} />
            <YAxis domain={channelMeta.domain as [number, number]} stroke="#3a475a" fontSize={10} tickLine={false} axisLine={false} width={48} />
            <Tooltip
              contentStyle={{ background: '#0b1018', border: '1px solid #223047', borderRadius: 10, fontFamily: 'Chivo Mono, monospace', fontSize: 12 }}
              labelFormatter={(v) => `${v}% lap`}
              formatter={(value, name) => [formatValue(Number(value), channel), String(name)]}
            />
            {selections.map((selection) => (
              <Line
                key={selection.driver.driver_number}
                type={channel === 'n_gear' || channel === 'drs' ? 'stepAfter' : 'monotone'}
                dataKey={selection.driver.name_acronym}
                stroke={selection.color}
                strokeWidth={2.4}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function VsTrackMap({ selections, hoverProgress }: { selections: LapSelection[]; hoverProgress: number }) {
  const reference = selections.find((s) => s.locations.length > 10)?.locations ?? syntheticTrackPath();
  const path = reference.length > 10 ? reference : syntheticTrackPath();
  const projector = createProjector(path, 520, 250, 24);
  const d = path.map((p, i) => {
    const pt = projector(p);
    return `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
  }).join(' ');

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[#070b12] p-3">
      <div className="mb-2 flex items-center justify-between">
        <div>
          <div className="font-display text-sm font-700 uppercase tracking-wide">Track Hover</div>
          <div className="text-xs text-[var(--dim)]">Cursor marker: {hoverProgress.toFixed(0)}% lap</div>
        </div>
        <div className="rounded-full bg-[#00e1ff12] px-3 py-1 font-mono-f1 text-[10px] text-[#00e1ff]">{path[0]?.synthetic ? 'synthetic' : 'cached x/y'}</div>
      </div>
      <svg viewBox="0 0 520 250" className="h-[250px] w-full rounded-lg bg-[#05080d]">
        <path d={d} fill="none" stroke="#233147" strokeWidth="20" strokeLinecap="round" strokeLinejoin="round" />
        <path d={d} fill="none" stroke="#090e16" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round" />
        <path d={d} fill="none" stroke="#384963" strokeWidth="1.5" strokeDasharray="5 8" strokeLinecap="round" />
        {selections.map((selection, idx) => {
          const track = selection.locations.length > 10 ? selection.locations : syntheticTrackPath(idx);
          const marker = pointAtProgress(track, hoverProgress);
          const p = projector(marker);
          return (
            <g key={selection.driver.driver_number}>
              <circle cx={p.x} cy={p.y} r="11" fill={selection.color} opacity="0.23" />
              <circle cx={p.x} cy={p.y} r="5.5" fill={selection.color} stroke="#fff" strokeWidth="1.5" />
              <text x={p.x} y={p.y - 13} textAnchor="middle" fill="#e8edf4" fontSize="11" fontWeight="700">{selection.driver.name_acronym}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function ModeButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className={`rounded-md border px-3 py-2 font-display text-xs font-700 uppercase tracking-wide transition ${active ? 'border-[#00e1ff] bg-[#00e1ff18] text-[#00e1ff]' : 'border-[var(--line)] text-[var(--dim)] hover:border-[#2c3d59] hover:text-white'}`}>
      {children}
    </button>
  );
}

function LapSummary({ selection }: { selection: LapSelection }) {
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[#070b12] p-3" style={{ boxShadow: `inset 3px 0 0 ${selection.color}` }}>
      <div className="mb-3 flex items-center justify-between">
        <div>
          <div className="font-display text-lg font-700 leading-none" style={{ color: selection.color }}>{selection.driver.name_acronym}</div>
          <div className="text-[10px] text-[var(--dim)]">{selection.driver.team_name}</div>
        </div>
        <div className="text-right">
          <div className="text-[9px] uppercase tracking-wide text-[var(--dim)]">Lap</div>
          <div className="font-mono-f1 text-sm font-700">{selection.lap?.lap_number ?? '-'}</div>
        </div>
      </div>
      {selection.lap ? (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <Metric label="Time" value={formatLap(selection.lap.lap_duration)} />
          <Metric label="Samples" value={`${selection.samples.length}`} />
          <Metric label="Avg speed" value={selection.avgSpeed == null ? '-' : `${selection.avgSpeed.toFixed(1)}`} />
          <Metric label="Max speed" value={selection.maxSpeed == null ? '-' : `${selection.maxSpeed.toFixed(0)}`} />
          <Metric label="Full throttle" value={selection.fullThrottlePct == null ? '-' : `${selection.fullThrottlePct.toFixed(0)}%`} />
          <Metric label="Brake use" value={selection.brakePct == null ? '-' : `${selection.brakePct.toFixed(0)}%`} />
        </div>
      ) : (
        <div className="rounded-md border border-[#ff2d5533] bg-[#ff2d5510] px-3 py-2 text-xs text-[#ff8095]">No matching lap in cache.</div>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md bg-[var(--panel)] px-2 py-1.5"><div className="text-[9px] uppercase tracking-wide text-[var(--dim)]">{label}</div><div className="font-mono-f1 font-700 text-white">{value}</div></div>;
}

function validLaps(laps: Lap[]) {
  return laps.filter((lap) => lap.date_start && lap.lap_duration && lap.lap_duration > 0).sort((a, b) => a.lap_number - b.lap_number);
}

function pickLap(laps: Lap[], strategy: Strategy, sharedLap: number, customLap?: number): Lap | null {
  if (laps.length === 0) return null;
  if (strategy === 'fastest') return [...laps].sort((a, b) => (a.lap_duration ?? Infinity) - (b.lap_duration ?? Infinity))[0];
  const target = strategy === 'custom' ? customLap ?? laps[0].lap_number : sharedLap;
  return laps.find((lap) => lap.lap_number === target) ?? null;
}

function samplesForLap(samples: CarData[], lap: Lap): CarData[] {
  if (!lap.date_start || !lap.lap_duration) return [];
  const start = +new Date(lap.date_start);
  const end = start + lap.lap_duration * 1000;
  return samples.filter((sample) => {
    const t = +new Date(sample.date);
    return t >= start && t <= end;
  }).sort((a, b) => +new Date(a.date) - +new Date(b.date));
}

function locationsForLap(locations: LocationData[], lap: Lap): TrackPoint[] {
  if (!lap.date_start || !lap.lap_duration) return [];
  const start = +new Date(lap.date_start);
  const end = start + lap.lap_duration * 1000;
  const filtered = locations.filter((point) => {
    const t = +new Date(point.date);
    return t >= start && t <= end;
  }).sort((a, b) => +new Date(a.date) - +new Date(b.date));
  return downsample(filtered.map((p) => ({ t: +new Date(p.date), x: p.x, y: p.y, z: p.z })));
}

function buildNormalizedChart(selections: LapSelection[], channel: Channel) {
  return Array.from({ length: 101 }, (_, progress) => {
    const row: Record<string, number | null> = { progress };
    selections.forEach((selection) => {
      if (!selection.lap?.date_start || !selection.lap.lap_duration || selection.samples.length === 0) {
        row[selection.driver.name_acronym] = null;
        return;
      }
      const targetT = +new Date(selection.lap.date_start) + (selection.lap.lap_duration * 1000 * progress) / 100;
      const nearest = nearestSample(selection.samples, targetT);
      row[selection.driver.name_acronym] = nearest ? nearest[channel] : null;
    });
    return row;
  });
}

function nearestSample(samples: CarData[], targetT: number): CarData | null {
  if (samples.length === 0) return null;
  let best = samples[0];
  let bestDelta = Math.abs(+new Date(best.date) - targetT);
  for (let i = 1; i < samples.length; i++) {
    const delta = Math.abs(+new Date(samples[i].date) - targetT);
    if (delta < bestDelta) { best = samples[i]; bestDelta = delta; }
  }
  return best;
}

function downsample(points: TrackPoint[]) {
  if (points.length <= 500) return points;
  const step = Math.ceil(points.length / 500);
  return points.filter((_, i) => i % step === 0);
}

function pointAtProgress(points: TrackPoint[], progress: number): TrackPoint {
  if (points.length === 0) return syntheticTrackPath()[0];
  const idx = Math.max(0, Math.min(points.length - 1, Math.round((progress / 100) * (points.length - 1))));
  return points[idx];
}

function syntheticTrackPath(offset = 0): TrackPoint[] {
  return Array.from({ length: 180 }, (_, i) => {
    const angle = (i / 180) * Math.PI * 2 + offset * 0.012;
    return { t: i, x: 1500 * Math.cos(angle) + 220 * Math.sin(angle * 3), y: 900 * Math.sin(angle) + 160 * Math.cos(angle * 2), synthetic: true };
  });
}

function createProjector(points: TrackPoint[], width: number, height: number, pad: number) {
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
  return (p: TrackPoint) => ({ x: offX + (p.x - minX) * scale, y: offY + (p.y - minY) * scale });
}

function formatLap(sec: number | null): string {
  if (!sec) return '-:--.---';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec % 1) * 1000);
  return `${m}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}

function formatValue(value: number, channel: Channel) {
  if (!Number.isFinite(value)) return '-';
  if (channel === 'rpm') return `${Math.round(value)} rpm`;
  if (channel === 'speed') return `${Math.round(value)} km/h`;
  if (channel === 'throttle' || channel === 'brake') return `${Math.round(value)}%`;
  return `${Math.round(value)}`;
}