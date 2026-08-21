import { useEffect, useState } from 'react';
import type { TimesheetDto } from '../../../types/src/index';
import { ApiError, api } from '../api';
import { Avatar } from './Avatar';
import { Drawer } from './Drawer';
import { Icon } from '../icons';
import { Tag } from './chips';
import { TimesheetGrid } from './TimesheetGrid';

/** "42h 30m" — human time, never decimal hours. */
function fmtSeconds(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

type RangeKey = 'month' | 'lastMonth' | 'days30' | 'custom';

const RANGES: Array<[RangeKey, string]> = [
  ['month', 'This month'],
  ['lastMonth', 'Last month'],
  ['days30', 'Last 30 days'],
  ['custom', 'Pick dates'],
];

const key = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function boundsFor(range: Exclude<RangeKey, 'custom'>): [string, string] {
  const now = new Date();
  switch (range) {
    case 'month':
      return [key(new Date(now.getFullYear(), now.getMonth(), 1)), key(now)];
    case 'lastMonth':
      return [
        key(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        key(new Date(now.getFullYear(), now.getMonth(), 0)),
      ];
    case 'days30':
      return [key(new Date(now.getTime() - 29 * 86400000)), key(now)];
  }
}

/**
 * A team member's day-wise record, opened from wherever their name appears.
 * Read-only: the scope check lives on the server, so an id outside the
 * viewer's team simply comes back as missing.
 */
export function MemberTimesheetDrawer({
  member,
  onClose,
}: {
  member: { id: string; name: string } | null;
  onClose: () => void;
}) {
  const [range, setRange] = useState<RangeKey>('month');
  // Custom window. Both default to today, so picking "Pick dates" lands on a
  // single day — the common case is "what did they do on this date".
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState<TimesheetDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!member) return;
    let start: string;
    let end: string;
    if (range === 'custom') {
      if (!from || !to) return; // wait until both ends are set
      if (from > to) {
        setError('The start date must come before the end date.');
        setData(null);
        return;
      }
      start = from;
      end = to;
    } else {
      [start, end] = boundsFor(range);
    }
    setData(null);
    setError(null);
    api
      .get<TimesheetDto>(`/workday/member/${member.id}/timesheet?from=${start}&to=${end}`)
      .then(setData)
      .catch((err) =>
        setError(err instanceof ApiError ? err.message : 'Could not load that record.'),
      );
  }, [member, range, from, to]);

  const pickRange = (next: RangeKey) => {
    if (next === 'custom' && !from) {
      const today = key(new Date());
      setFrom(today);
      setTo(today);
    }
    setRange(next);
  };

  // Moving the start past the end would ask for an impossible window; snapping
  // the end along keeps it a single day, which is what one date means.
  const pickFrom = (v: string) => {
    setFrom(v);
    if (!to || v > to) setTo(v);
  };

  if (!member) return null;

  return (
    <Drawer
      open
      extraWide
      title={`${member.name} — day-wise record`}
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="row spread" style={{ marginBottom: 14, gap: 10 }}>
        <span className="cell-person">
          <Avatar name={member.name} size={36} />
          <div style={{ minWidth: 0 }}>
            <div className="cell-main">{member.name}</div>
            <div className="cell-sub">{data?.user.title ?? 'Team member'}</div>
          </div>
        </span>
        {data?.user.departmentName && <Tag>{data.user.departmentName}</Tag>}
        <div className="view-toggle" role="tablist" aria-label="Period">
          {RANGES.map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={range === k}
              className={range === k ? 'active' : ''}
              onClick={() => pickRange(k)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {range === 'custom' && (
        <div className="ts-range">
          <label>
            From
            <input
              className="input"
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => pickFrom(e.target.value)}
            />
          </label>
          <label>
            To
            <input
              className="input"
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <span className="hint" style={{ margin: 0 }}>
            {from && from === to
              ? 'Showing one day.'
              : 'Leave both on the same date to see a single day.'}
          </span>
        </div>
      )}

      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      {!error && !data && <p className="muted">Loading…</p>}

      {data && (
        <>
          <div className="summary-boxes">
            <div className="summary-box sb-accent">
              <div className="sb-top">
                <Icon name="calendar" size={14} />
              </div>
              <div className="sb-value">{data.daysWorked}</div>
              <div className="sb-label">Days worked</div>
            </div>
            <div className="summary-box sb-accent">
              <div className="sb-top">
                <Icon name="tasks" size={14} />
              </div>
              <div className="sb-value">{data.totalHours.toFixed(2)}h</div>
              <div className="sb-label">Hours booked</div>
            </div>
            <div className="summary-box sb-accent">
              {/* What the timer actually ran, next to what was booked — the
                  gap between them is the thing worth asking about. */}
              <div className="sb-top">
                <Icon name="clock" size={14} />
              </div>
              <div className="sb-value">
                {fmtSeconds(data.rows.reduce((s, r) => s + r.workedSeconds, 0))}
              </div>
              <div className="sb-label">Timer ran</div>
            </div>
            {/* For a salesperson the useful fourth number is leads, not an
                average of hours they never book. */}
            {data.leadsTouched > 0 ? (
              <div className="summary-box sb-accent">
                <div className="sb-top">
                  <Icon name="trending" size={14} />
                </div>
                <div className="sb-value">{data.leadsTouched}</div>
                <div className="sb-label">
                  Leads touched · {data.leadActivities} touchpoint
                  {data.leadActivities === 1 ? '' : 's'}
                </div>
              </div>
            ) : (
              <div className="summary-box sb-accent">
                <div className="sb-top">
                  <Icon name="chart" size={14} />
                </div>
                <div className="sb-value">
                  {data.daysWorked > 0
                    ? `${(data.totalHours / data.daysWorked).toFixed(2)}h`
                    : '—'}
                </div>
                <div className="sb-label">Average / day</div>
              </div>
            )}
          </div>

          <TimesheetGrid data={data} />
        </>
      )}
    </Drawer>
  );
}
