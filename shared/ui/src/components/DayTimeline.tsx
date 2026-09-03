import type { WorkdayPauseDto } from '../../../types/src/index';

/** Local clock time, the way the rest of the workday screens print it. */
function clock(iso: string | number): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function span(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

interface Segment {
  kind: 'work' | 'break';
  from: number;
  to: number;
}

/**
 * The day as one strip: when it started, when it ended, and every break in
 * between, drawn to scale.
 *
 * A list of times answers "how long was the break"; only a strip answers
 * "when was the day actually worked" without the reader doing arithmetic —
 * which is the question a gap in the middle of an afternoon raises.
 *
 * Built from the same three facts the record already holds: the start, the
 * end, and the break periods. Nothing here is stored separately, so the
 * picture cannot drift from the numbers beside it.
 */
export function DayTimeline({
  startedAt,
  endedAt,
  pauses,
  /** Shown under the strip; off where the totals are already on screen. */
  showTotals = true,
}: {
  startedAt: string;
  /** Null while the day is still open — the strip then runs to now. */
  endedAt: string | null;
  pauses: WorkdayPauseDto[];
  showTotals?: boolean;
}) {
  const start = new Date(startedAt).getTime();
  const end = endedAt ? new Date(endedAt).getTime() : Date.now();
  const total = Math.max(1, end - start);

  // Breaks in order, clipped to the day: a break that outlived the day (the
  // midnight sweep closes those) must not draw past the end of the strip.
  const breaks = [...pauses]
    .map((p) => ({
      from: Math.max(start, new Date(p.startedAt).getTime()),
      to: Math.min(end, p.endedAt ? new Date(p.endedAt).getTime() : end),
    }))
    .filter((b) => b.to > b.from)
    .sort((a, b) => a.from - b.from);

  const segments: Segment[] = [];
  let cursor = start;
  for (const b of breaks) {
    if (b.from > cursor) segments.push({ kind: 'work', from: cursor, to: b.from });
    segments.push({ kind: 'break', from: b.from, to: b.to });
    cursor = Math.max(cursor, b.to);
  }
  if (cursor < end) segments.push({ kind: 'work', from: cursor, to: end });

  const breakMs = breaks.reduce((s, b) => s + (b.to - b.from), 0);
  const workMs = total - breakMs;

  // An hour mark every whole hour, thinned out on long days so the labels do
  // not collide.
  const firstHour = new Date(start);
  firstHour.setMinutes(0, 0, 0);
  firstHour.setHours(firstHour.getHours() + 1);
  const hours: number[] = [];
  for (let t = firstHour.getTime(); t < end; t += 3600_000) hours.push(t);
  const every = hours.length > 8 ? Math.ceil(hours.length / 8) : 1;

  return (
    <div className="day-timeline">
      <div className="dt-ends">
        <span>{clock(start)}</span>
        <span>{endedAt ? clock(end) : 'now'}</span>
      </div>
      <div className="dt-bar">
        {segments.map((s) => (
          <span
            key={`${s.kind}-${s.from}`}
            className={`dt-seg dt-${s.kind}`}
            style={{ width: `${((s.to - s.from) / total) * 100}%` }}
            title={`${s.kind === 'break' ? 'Break' : 'Working'} · ${clock(s.from)}–${clock(
              s.to,
            )} · ${span((s.to - s.from) / 1000)}`}
          />
        ))}
        {hours.map((t, i) =>
          i % every === 0 ? (
            <span
              key={t}
              className="dt-tick"
              style={{ left: `${((t - start) / total) * 100}%` }}
              aria-hidden
            />
          ) : null,
        )}
      </div>
      <div className="dt-ticks">
        {hours.map((t, i) =>
          i % every === 0 ? (
            <span key={t} style={{ left: `${((t - start) / total) * 100}%` }}>
              {new Date(t).getHours()}:00
            </span>
          ) : null,
        )}
      </div>
      {showTotals && (
        <div className="dt-legend">
          <span>
            <i className="dt-key dt-work" /> Worked {span(workMs / 1000)}
          </span>
          <span>
            <i className="dt-key dt-break" /> Break {span(breakMs / 1000)}
            {breaks.length > 0 && ` · ${breaks.length}`}
          </span>
          {/* Says plainly that the strip is wall-clock, not booked hours —
              the two differ and both are on these screens. */}
          <span className="muted">start to {endedAt ? 'end' : 'now'}</span>
        </div>
      )}
    </div>
  );
}
