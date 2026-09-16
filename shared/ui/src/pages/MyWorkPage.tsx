import { useEffect, useState } from 'react';
import type { WorkdayHistoryDto, WorkdayHistoryEntryDto } from '../../../types/src/index';
import { formatDate } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { atWorkSeconds, targetPct } from '../workdayTime';
import { DayTimeline } from '../components/DayTimeline';
import { Drawer } from '../components/Drawer';
import { PageHeader } from '../components/PageHeader';
import { Pagination } from '../components/Pagination';
import { StatCard } from '../components/StatCard';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { Tag } from '../components/chips';
import { Icon } from '../icons';
import { LeadActivityLine } from '../components/LeadActivityLine';

const PAGE_SIZE = 10;
const DAY_MS = 86400000;

type RangeKey = 'week' | 'lastweek' | 'month' | 'last30' | 'range';

function keyOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** [from, to] inclusive, YYYY-MM-DD. Weeks run Monday–Sunday. */
function boundsFor(range: Exclude<RangeKey, 'range'>): [string, string] {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const monday = new Date(today.getTime() - ((today.getDay() + 6) % 7) * DAY_MS);
  switch (range) {
    case 'week':
      return [keyOf(monday), keyOf(today)];
    case 'lastweek': {
      const prev = new Date(monday.getTime() - 7 * DAY_MS);
      return [keyOf(prev), keyOf(new Date(prev.getTime() + 6 * DAY_MS))];
    }
    case 'month':
      return [keyOf(new Date(now.getFullYear(), now.getMonth(), 1)), keyOf(today)];
    case 'last30':
      return [keyOf(new Date(today.getTime() - 29 * DAY_MS)), keyOf(today)];
  }
}

/** "7h 30m" — human time, never decimal hours. */
function fmtHours(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

function fmtTime(iso: string | null): string {
  return iso
    ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : '—';
}

function dayLabel(date: string): string {
  const today = keyOf(new Date());
  const yesterday = keyOf(new Date(Date.now() - DAY_MS));
  if (date === today) return 'Today';
  if (date === yesterday) return 'Yesterday';
  return new Date(`${date}T00:00`).toLocaleDateString(undefined, { weekday: 'short' });
}

/**
 * A person's own work history — every role has one, including employees, who
 * cannot see the team report. Answers "how long was I logged in yesterday,
 * and what did I book it against".
 */
export function MyWorkPage() {
  const [data, setData] = useState<WorkdayHistoryDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [range, setRange] = useState<RangeKey>('week');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [detail, setDetail] = useState<WorkdayHistoryEntryDto | null>(null);

  const load = async () => {
    setError(null);
    let f: string;
    let t: string;
    if (range === 'range') {
      if (!from || !to) return; // wait until both dates are picked
      [f, t] = [from, to];
    } else {
      [f, t] = boundsFor(range);
    }
    try {
      const res = await api.get<WorkdayHistoryDto>(
        `/workday/mine?from=${f}&to=${t}&page=${page}&pageSize=${PAGE_SIZE}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load your work history.');
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, from, to, page]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingBlock />;

  const { daysWorked, workedSeconds } = data.totals;

  return (
    <>
      <PageHeader
        title="My Work"
        subtitle="Your hours day by day, and what you booked them against."
      />

      <div
        className="grid-cards"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}
      >
        <StatCard label="Days worked" value={daysWorked} icon="calendar" tint="blue" />
        <StatCard label="Total hours" value={fmtHours(workedSeconds)} icon="clock" />
        <StatCard
          label="Average / day"
          value={daysWorked > 0 ? fmtHours(workedSeconds / daysWorked) : '—'}
          icon="chart"
        />
      </div>

      <div className="table-card">
        <div className="table-toolbar">
          <select
            className="select"
            value={range}
            onChange={(e) => {
              setPage(1);
              setRange(e.target.value as RangeKey);
            }}
            aria-label="Period"
          >
            <option value="week">This Week</option>
            <option value="lastweek">Last Week</option>
            <option value="month">This Month</option>
            <option value="last30">Last 30 Days</option>
            <option value="range">Date Range…</option>
          </select>
          {range === 'range' && (
            <>
              <input
                className="input"
                type="date"
                style={{ width: 150 }}
                value={from}
                onChange={(e) => {
                  setPage(1);
                  setFrom(e.target.value);
                }}
                aria-label="From date"
              />
              <span className="muted">to</span>
              <input
                className="input"
                type="date"
                style={{ width: 150 }}
                value={to}
                onChange={(e) => {
                  setPage(1);
                  setTo(e.target.value);
                }}
                aria-label="To date"
              />
            </>
          )}
        </div>

        {data.total === 0 ? (
          <EmptyState
            icon="clock"
            title="No days tracked"
            message="Days you start the workday timer on will show up here."
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Started</th>
                    <th>Ended</th>
                    <th>Worked</th>
                    <th style={{ width: 160 }}>Against target</th>
                    <th>Booked</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((d) => {
                    // Against the whole day, break included — the same
                    // measure the work card uses, so the two agree.
                    const pct = targetPct(atWorkSeconds(d), d.targetHours);
                    const booked = d.logs.reduce((s, l) => s + l.hours, 0);
                    return (
                      <tr
                        key={d.id}
                        className="clickable"
                        tabIndex={0}
                        onClick={() => setDetail(d)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') setDetail(d);
                        }}
                      >
                        <td>
                          <div className="cell-main">{formatDate(`${d.date}T00:00`)}</div>
                          <div className="cell-sub">{dayLabel(d.date)}</div>
                        </td>
                        <td>{fmtTime(d.startedAt)}</td>
                        <td>
                          {d.status === 'ENDED' ? (
                            fmtTime(d.endedAt)
                          ) : (
                            <span className="status-chip status-warn">
                              {d.status === 'WORKING' ? 'Working' : 'Paused'}
                            </span>
                          )}
                        </td>
                        <td style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {fmtHours(d.workedSeconds)}
                        </td>
                        <td>
                          <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                            <div className="progress" style={{ flex: 1 }}>
                              <span style={{ width: `${pct}%` }} />
                            </div>
                            <span className="muted" style={{ fontSize: 11.5 }}>
                              {pct}%
                            </span>
                          </div>
                        </td>
                        <td>
                          {d.logs.length > 0 ? (
                            <span>
                              {booked}h
                              <span className="muted" style={{ fontSize: 12 }}>
                                {' '}
                                · {d.logs.length} {d.logs.length === 1 ? 'entry' : 'entries'}
                              </span>
                            </span>
                          ) : (
                            <span className="muted">Not reported</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              onPage={setPage}
              noun="days"
            />
          </>
        )}
      </div>

      <Drawer
        open={!!detail}
        title={detail ? formatDate(`${detail.date}T00:00`) : ''}
        onClose={() => setDetail(null)}
        footer={
          <button type="button" className="btn" onClick={() => setDetail(null)}>
            Close
          </button>
        }
      >
        {detail && (
          <>
            <dl className="kv">
              {/* Signing in and starting the day are different acts — people
                  open the portal, read their tasks, and start ten minutes
                  later. Both are shown rather than one standing for the
                  other. */}
              <dt>Signed in</dt>
              <dd>
                {detail.signedInAt ? fmtTime(detail.signedInAt) : <span className="muted">—</span>}
              </dd>
              <dt>Started</dt>
              <dd>{fmtTime(detail.startedAt)}</dd>
              <dt>Ended</dt>
              <dd>{detail.status === 'ENDED' ? fmtTime(detail.endedAt) : 'Still open'}</dd>
              <dt>Signed out</dt>
              <dd>
                {detail.signedOutAt ? (
                  fmtTime(detail.signedOutAt)
                ) : (
                  <span className="muted">—</span>
                )}
              </dd>
              <dt>Worked</dt>
              <dd style={{ fontWeight: 600 }}>{fmtHours(detail.workedSeconds)}</dd>
              <dt>On break</dt>
              <dd>
                {detail.pauses.length === 0 ? (
                  <span className="muted">No breaks</span>
                ) : (
                  <>
                    {fmtHours(detail.pauses.reduce((s, p) => s + p.seconds, 0))} ·{' '}
                    {detail.pauses.length} break{detail.pauses.length === 1 ? '' : 's'}
                  </>
                )}
              </dd>
              {/* The figure the target is actually read against. Worked
                  time alone would make a full day with a lunch break look
                  short of a target that counts that break. */}
              <dt>At work</dt>
              <dd style={{ fontWeight: 600 }}>
                {fmtHours(atWorkSeconds(detail))}
                <span className="muted" style={{ fontWeight: 400 }}>
                  {' '}
                  · {targetPct(atWorkSeconds(detail), detail.targetHours)}% of target
                </span>
              </dd>
              <dt>Daily target</dt>
              <dd>{detail.targetHours}h</dd>
            </dl>

            {/* The day drawn to scale, before the numbers: where the gaps
                fell is the thing a list of times makes you work out. */}
            <DayTimeline
              startedAt={detail.startedAt}
              endedAt={detail.status === 'ENDED' ? detail.endedAt : null}
              pauses={detail.pauses}
            />

            {detail.pauses.length > 0 && (
              <>
                <div className="section-label">Breaks</div>
                {detail.pauses.map((p, i) => (
                  <div key={p.startedAt} className="list-row">
                    <Icon name="pause" size={15} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="cell-main">
                        {fmtTime(p.startedAt)} —{' '}
                        {p.endedAt ? fmtTime(p.endedAt) : 'still on break'}
                      </div>
                      <div className="cell-sub">Break {i + 1}</div>
                    </div>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>
                      {fmtHours(p.seconds)}
                    </span>
                  </div>
                ))}
              </>
            )}

            <div className="divider" />

            <h3 className="drawer-section-title">
              <Icon name="tasks" size={16} /> Time booked
            </h3>
            {detail.autoEndReason && (
              <div className="ts-daynote" style={{ marginBottom: 10 }}>
                <Icon name="clock" size={13} />
                {/* Above the booked hours on purpose: it explains why there
                    are none, which is the first question the row raises. */}
                <span>{detail.autoEndReason}</span>
              </div>
            )}
            {detail.summary && (
              <div className="ts-daynote" style={{ marginBottom: 10 }}>
                <Icon name="chat" size={13} />
                <span>{detail.summary}</span>
              </div>
            )}

            {detail.leads.items.length > 0 && (
              <div className="ts-leads" style={{ marginBottom: 12 }}>
                <div className="ts-leads-head">
                  {detail.leads.count} lead{detail.leads.count === 1 ? '' : 's'} ·{' '}
                  {detail.leads.items.length} touchpoint
                  {detail.leads.items.length === 1 ? '' : 's'}
                </div>
                {detail.leads.items.map((a) => (
                  <LeadActivityLine key={a.id} activity={a} />
                ))}
              </div>
            )}

            {detail.logs.length === 0 ? (
              <p className="muted" style={{ fontSize: 13 }}>
                No end-of-day report was filed for this day.
              </p>
            ) : (
              detail.logs.map((l) => (
                <div key={l.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="cell-main">
                      {l.taskTitle ?? l.projectName ?? 'Internal work'}
                    </div>
                    {l.description && <div className="cell-sub">{l.description}</div>}
                    {l.taskTitle && l.projectName && <Tag>{l.projectName}</Tag>}
                  </div>
                  <strong style={{ whiteSpace: 'nowrap' }}>{l.hours}h</strong>
                </div>
              ))
            )}
          </>
        )}
      </Drawer>
    </>
  );
}
