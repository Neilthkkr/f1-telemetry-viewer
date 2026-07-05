import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import type { Channel, DriverStream } from '../lib/useTelemetryStream';

const CHANNEL_META: Record<Channel, { label: string; unit: string; domain: [number, number] | ['auto', 'auto']; fmt: (v: number) => string }> = {
  speed: { label: 'Speed', unit: 'km/h', domain: [0, 360], fmt: (v) => `${Math.round(v)}` },
  throttle: { label: 'Throttle', unit: '%', domain: [0, 100], fmt: (v) => `${Math.round(v)}` },
  brake: { label: 'Brake', unit: '%', domain: [0, 100], fmt: (v) => `${Math.round(v)}` },
  rpm: { label: 'RPM', unit: 'rpm', domain: [0, 14000], fmt: (v) => `${Math.round(v)}` },
  n_gear: { label: 'Gear', unit: '', domain: [0, 8], fmt: (v) => `${v}` },
  drs: { label: 'DRS', unit: '', domain: [0, 14], fmt: (v) => `${v}` },
};

export function channelLabel(c: Channel) {
  return CHANNEL_META[c].label;
}

export default function ChannelChart({
  channel,
  streams,
  step = false,
}: {
  channel: Channel;
  streams: DriverStream[];
  step?: boolean;
}) {
  const meta = CHANNEL_META[channel];

  // build merged series indexed by relative sample position for alignment
  const maxLen = Math.max(0, ...streams.map((s) => s.samples.length));
  const data = Array.from({ length: maxLen }, (_, i) => {
    const row: Record<string, number> = { i };
    streams.forEach((s) => {
      const offset = s.samples.length - maxLen + i;
      const sample = offset >= 0 ? s.samples[offset] : undefined;
      if (sample) row[`d${s.info.driver_number}`] = sample[channel];
    });
    return row;
  });

  return (
    <div className="relative rounded-xl border border-[var(--line)] bg-[var(--panel)]/80 p-4 rise">
      <div className="mb-2 flex items-baseline justify-between">
        <div className="flex items-baseline gap-2">
          <h3 className="font-display text-lg font-700 uppercase tracking-wide">{meta.label}</h3>
          {meta.unit && <span className="text-[10px] uppercase text-[var(--dim)]">{meta.unit}</span>}
        </div>
        <div className="flex gap-3">
          {streams.map((s) => (
            <div key={s.info.driver_number} className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
              <span className="font-mono-f1 text-xs" style={{ color: s.color }}>
                {s.latest ? meta.fmt(s.latest[channel]) : '—'}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="h-40">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 6, left: -18, bottom: 0 }}>
            <CartesianGrid stroke="#182130" vertical={false} />
            <XAxis dataKey="i" hide />
            <YAxis
              domain={meta.domain as [number, number]}
              stroke="#3a475a"
              fontSize={10}
              tickLine={false}
              axisLine={false}
              width={44}
            />
            <Tooltip
              contentStyle={{
                background: '#0b1018',
                border: '1px solid #223047',
                borderRadius: 10,
                fontFamily: 'Chivo Mono, monospace',
                fontSize: 12,
              }}
              labelFormatter={() => ''}
              formatter={(val, name) => {
                const s = streams.find((x) => `d${x.info.driver_number}` === String(name));
                const num = typeof val === 'number' ? val : Number(val);
                return [meta.fmt(num) + (meta.unit ? ` ${meta.unit}` : ''), s?.info.name_acronym ?? String(name)];
              }}
            />
            {streams.map((s) => (
              <Line
                key={s.info.driver_number}
                type={step ? 'stepAfter' : 'monotone'}
                dataKey={`d${s.info.driver_number}`}
                stroke={s.color}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
                connectNulls
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
