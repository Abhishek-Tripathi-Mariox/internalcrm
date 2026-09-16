import { Fragment, useEffect, useState } from 'react';
import type { TeamWorkdayResponse } from '../../../types/src/index';
import { api } from '../api';
import { atWorkSeconds, targetPct } from '../workdayTime';
import { Avatar } from './Avatar';
import { DayTimeline } from './DayTimeline';
import { Pagination } from './Pagination';
import { Icon } from '../icons';

const MONO: React.CSSProperties = {
  fontFamily: "'JetBrains Mono', 'SF Mono', Consolas, monospace",
  fontVariantNumeric: 'tabular-nums',
};

function fmtWorked(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/**
 * Team attendance for CEO (everyone) / managers (own department): who is
 * working, paused, done or not started today, with live worked time.
 * Refreshes every 60s.
 */
/**
 * Ten a page, read as two columns of five.
 *
 * Twice the people in the same height as the single five-row table: the card
 * is on a dashboard, and a page that answers "who is in today" without
 * scrolling is worth more than one that shows five names very comfortably.
 */
const PAGE_SIZE = 10;
const HALF = PAGE_SIZE / 2;

type StatusFilter = 'WORKING' | 'PAUSED' | 'ENDED' | 'NOT_STARTED';

const FILTER_LABEL: Record<StatusFilter, string> = {
  WORKING: 'working',
  PAUSED: 'paused',
  ENDED: 'ended',
  NOT_STARTED: 'not started',
};

const EMPTY_FOR: Record<StatusFilter, string> = {
  WORKING: 'Nobody is working right now.',
  PAUSED: 'Nobody is on a break right now.',
  ENDED: 'Nobody has ended their day yet.',
  NOT_STARTED: 'Everyone has started their day.',
};

export function TeamWorkdayCard() {
  const [data, setData] = useState<TeamWorkdayResponse | null>(null);
  /**
   * Which rows are opened out.
   *
   * The strip is what the person sees of their own day, so a supervisor gets
   * the same picture of anyone's — but one per row all the time would be a
   * wall of bars. It opens on the row you actually asked about.
   */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<StatusFilter | null>(null);

  useEffect(() => {
    // The 60s refresh keeps whatever page and filter is being read.
    const load = () =>
      api
        .get<TeamWorkdayResponse>(
          `/workday/team?page=${page}&pageSize=${PAGE_SIZE}${filter ? `&status=${filter}` : ''}`,
        )
        .then(setData)
        .catch(() => undefined);
    load();
    const id = window.setInterval(load, 60_000);
    return () => window.clearInterval(id);
  }, [page, filter]);

  // Clicking the chip that is already on clears it, so the card never gets
  // stuck showing a slice with no way back.
  const toggle = (next: StatusFilter) => {
    setFilter((f) => (f === next ? null : next));
    setPage(1);
  };

  if (!data) return null;

  const items = data.items;
  // Counts come from the server so they cover every member, not just this page.
  const counts = data.counts;

  return (
    <div className="card">
      <div className="row spread" style={{ marginBottom: 12 }}>
        <div className="card-title" style={{ marginBottom: 0 }}>
          <span className="row" style={{ gap: 8 }}>
            <Icon name="clock" size={17} /> Team Workday
          </span>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {(
            [
              ['WORKING', 'Working', counts.working, 'status-good'],
              ['PAUSED', 'Paused', counts.paused, 'status-warn'],
              ['ENDED', 'Ended', counts.ended, 'status-neutral'],
              ['NOT_STARTED', 'Not started', counts.notStarted, 'status-neutral'],
            ] as [StatusFilter, string, number, string][]
          ).map(([key, label, count, tone]) => (
            <button
              key={key}
              type="button"
              className={`status-chip chip-btn ${tone}${filter === key ? ' on' : ''}`}
              aria-pressed={filter === key}
              title={filter === key ? `Show everyone` : `Show only: ${label}`}
              onClick={() => toggle(key)}
            >
              {label} {count}
            </button>
          ))}
        </div>
      </div>

      <p className="cell-sub" style={{ margin: '0 0 8px' }}>
        Open a row to see that day drawn out — worked stretches, breaks and all.
      </p>

      {filter && (
        <div className="filter-note">
          <span>
            Showing <strong>{FILTER_LABEL[filter]}</strong> only
          </span>
          <button type="button" className="link-btn" onClick={() => setFilter(null)}>
            Show everyone
          </button>
        </div>
      )}

      {data.total === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          {filter ? EMPTY_FOR[filter] : 'No team members yet.'}
        </p>
      ) : (
        <>
        {/* Split in two rather than one long list. The halves are two views
            of the same page, so paging still moves ten people at a time. */}
        <div className="workday-split">
          {[items.slice(0, HALF), items.slice(HALF)].map((half, column) =>
            half.length === 0 ? null : (
              <div className="table-wrap" key={column}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th>Status</th>
                      <th>Started</th>
                      <th>Ended</th>
                      <th>Worked</th>
                      <th style={{ width: 110 }}>Target</th>
                    </tr>
                  </thead>
                  <tbody>
                    {half.map(({ user: u, workday: w }) => {
                      const worked = w?.workedSeconds ?? 0;
                      // The target covers the whole day, break included, so
                      // the bar tracks time at work rather than the timer.
                      const pct = w ? targetPct(atWorkSeconds(w), w.targetHours) : 0;
                      const shown = open.has(u.id);
                      const breaks = w?.pauses ?? [];
                      return (
                        <Fragment key={u.id}>
                        <tr
                          className={w ? 'clickable' : undefined}
                          onClick={
                            w
                              ? () =>
                                  setOpen((prev) => {
                                    const next = new Set(prev);
                                    if (!next.delete(u.id)) next.add(u.id);
                                    return next;
                                  })
                              : undefined
                          }
                        >
                          <td>
                            <div className="cell-person">
                              <Avatar name={u.name} size={30} />
                              <div style={{ minWidth: 0 }}>
                                <div className="cell-main">{u.name}</div>
                                {/* Department joins the title line: two tables
                                    side by side have half the width each, and
                                    a column of one word is the one to fold. */}
                                <div className="cell-sub">
                                  {[u.title, u.departmentName].filter(Boolean).join(' · ') || '—'}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>
                            {w ? (
                              <span
                                className={`status-chip ${
                                  w.status === 'WORKING'
                                    ? 'status-good'
                                    : w.status === 'PAUSED'
                                      ? 'status-warn'
                                      : 'status-neutral'
                                }`}
                              >
                                {w.status === 'WORKING'
                                  ? 'Working'
                                  : w.status === 'PAUSED'
                                    ? 'Paused'
                                    : 'Ended'}
                              </span>
                            ) : (
                              <span className="muted" style={{ fontSize: 12.5 }}>
                                Not started
                              </span>
                            )}
                          </td>
                          <td>{w ? fmtTime(w.startedAt) : <span className="muted">—</span>}</td>
                          <td>
                            {/* A day still running has no end yet — a dash
                                says that, where a blank cell would read as
                                missing data. */}
                            {w?.endedAt ? (
                              fmtTime(w.endedAt)
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          <td style={MONO}>
                            {w ? fmtWorked(worked) : <span className="muted">—</span>}
                          </td>
                          <td>
                            {w ? (
                              <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                                <div className="progress" style={{ flex: 1 }}>
                                  <span style={{ width: `${pct}%` }} />
                                </div>
                                <span
                                  className="muted"
                                  style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}
                                >
                                  {pct}%
                                </span>
                              </div>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        </tr>
                        {shown && w && (
                          <tr>
                            <td colSpan={6} style={{ paddingTop: 0 }}>
                              <DayTimeline
                                startedAt={w.startedAt}
                                endedAt={w.status === 'ENDED' ? w.endedAt : null}
                                pauses={breaks}
                              />
                              {breaks.length > 0 && (
                                <div className="cell-sub">
                                  {/* The times themselves, because "when was
                                      the break" is the question a gap in the
                                      strip raises. */}
                                  Breaks:{' '}
                                  {breaks
                                    .map(
                                      (b) =>
                                        `${fmtTime(b.startedAt)}–${
                                          b.endedAt ? fmtTime(b.endedAt) : 'now'
                                        }`,
                                    )
                                    .join(', ')}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ),
          )}
        </div>
        <Pagination
          page={data.page}
          pageSize={data.pageSize}
          total={data.total}
          onPage={setPage}
          noun="members"
        />
        </>
      )}
    </div>
  );
}
