import { useEffect, useState } from 'react';
import type { TeamWorkdayResponse } from '../../../types/src/index';
import { api } from '../api';
import { Avatar } from './Avatar';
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
const PAGE_SIZE = 5;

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
    <div className="card" style={{ marginBottom: 20 }}>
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
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Department</th>
                <th>Status</th>
                <th>Started</th>
                <th>Worked</th>
                <th style={{ width: 140 }}>Target</th>
              </tr>
            </thead>
            <tbody>
              {items.map(({ user: u, workday: w }) => {
                const worked = w?.workedSeconds ?? 0;
                const target = w?.targetHours ?? 8;
                const pct = Math.min(100, Math.round((worked / 3600 / target) * 100));
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="cell-person">
                        <Avatar name={u.name} size={30} />
                        <div style={{ minWidth: 0 }}>
                          <div className="cell-main">{u.name}</div>
                          {u.title && <div className="cell-sub">{u.title}</div>}
                        </div>
                      </div>
                    </td>
                    <td>{u.departmentName ?? <span className="muted">—</span>}</td>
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
                    <td style={MONO}>{w ? fmtWorked(worked) : <span className="muted">—</span>}</td>
                    <td>
                      {w ? (
                        <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                          <div className="progress" style={{ flex: 1 }}>
                            <span style={{ width: `${pct}%` }} />
                          </div>
                          <span className="muted" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                            {pct}%
                          </span>
                        </div>
                      ) : (
                        <span className="muted">—</span>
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
          noun="members"
        />
        </>
      )}
    </div>
  );
}
