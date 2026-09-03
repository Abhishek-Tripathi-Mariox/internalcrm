import { useEffect, useMemo, useState } from 'react';
import type {
  TimesheetDto,
  WorkReportItemDto,
  WorkdayMemberHistoryDto,
} from '../../../types/src/index';
import { api, ApiError } from '../api';
import { formatDate } from '../../../utils/src/index';
import { Avatar } from '../components/Avatar';
import { DayTimeline } from '../components/DayTimeline';
import { Drawer } from '../components/Drawer';
import { Tag } from '../components/chips';
import { PageHeader } from '../components/PageHeader';
import { Pagination, usePagination } from '../components/Pagination';
import { LeadActivityLine } from '../components/LeadActivityLine';
import { StatCard } from '../components/StatCard';
import { TimesheetGrid } from '../components/TimesheetGrid';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { Icon } from '../icons';

type RangeKey = 'today' | 'yesterday' | 'week' | 'month' | 'range';

const DAY_MS = 86400000;

function keyOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Clock time, for the sign-in and sign-out stamps on a day. */
const fmtClock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** [from, to] (inclusive, YYYY-MM-DD). Week runs Monday–Sunday. */
function boundsFor(range: Exclude<RangeKey, 'range'>): [string, string] {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (range) {
    case 'today':
      return [keyOf(today), keyOf(today)];
    case 'yesterday': {
      const y = new Date(today.getTime() - DAY_MS);
      return [keyOf(y), keyOf(y)];
    }
    case 'week': {
      const mon = new Date(today.getTime() - ((today.getDay() + 6) % 7) * DAY_MS);
      return [keyOf(mon), keyOf(new Date(mon.getTime() + 6 * DAY_MS))];
    }
    case 'month': {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return [keyOf(first), keyOf(last)];
    }
  }
}

/** "42h 30m" — human time, never decimal hours. */
function fmtHours(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/**
 * Working-hours report: how many hours each employee worked in the selected
 * period (from the workday timer). CEO sees everyone, managers their own
 * department — enforced server-side.
 */
export function WorkReportPage() {
  const [items, setItems] = useState<WorkReportItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [range, setRange] = useState<RangeKey>('today');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  // Opening a row pulls that person's day-by-day report — the entries behind
  // the totals, which the summary endpoint deliberately does not carry.
  const [detail, setDetail] = useState<WorkdayMemberHistoryDto | null>(null);
  // The same person, two shapes: a day × project grid, or the entries behind it.
  const [sheet, setSheet] = useState<TimesheetDto | null>(null);
  const [memberView, setMemberView] = useState<'grid' | 'entries'>('grid');

  const openMember = async (userId: string) => {
    const [f, t] = range === 'range' ? [from, to] : boundsFor(range);
    setMemberView('grid');
    setSheet(null);
    try {
      const [history, timesheet] = await Promise.all([
        api.get<WorkdayMemberHistoryDto>(
          `/workday/member/${userId}?from=${f}&to=${t}&page=1&pageSize=60`,
        ),
        api.get<TimesheetDto>(`/workday/member/${userId}/timesheet?from=${f}&to=${t}`),
      ]);
      setDetail(history);
      setSheet(timesheet);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load that report.');
    }
  };

  const closeMember = () => {
    setDetail(null);
    setSheet(null);
  };

  const load = async () => {
    setError(null);
    let f: string;
    let t: string;
    if (range === 'range') {
      if (!from || !to) return; // wait until both dates are picked
      f = from;
      t = to;
    } else {
      [f, t] = boundsFor(range);
    }
    try {
      const res = await api.get<{ items: WorkReportItemDto[] }>(
        `/workday/report?from=${f}&to=${t}`,
      );
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load the report.');
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, from, to]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (items ?? [])
      .filter(
        (i) =>
          !q ||
          [i.user.name, i.user.title ?? '', i.user.departmentName ?? '']
            .join(' ')
            .toLowerCase()
            .includes(q),
      )
      .sort((a, b) => b.workedSeconds - a.workedSeconds);
  }, [items, search]);

  const totals = useMemo(
    () => ({
      worked: filtered.filter((i) => i.workedSeconds > 0).length,
      hours: filtered.reduce((s, i) => s + i.workedSeconds, 0),
    }),
    [filtered],
  );

  const listPage = usePagination(filtered, 10, `${search}|${range}|${from}|${to}`);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="Reports"
        subtitle="Working hours per employee, straight from the workday timer."
      />

      <div
        className="grid-cards"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}
      >
        <StatCard label="Employees worked" value={totals.worked} icon="users" tint="blue" />
        <StatCard label="Total hours" value={fmtHours(totals.hours)} icon="clock" />
      </div>

      <div className="table-card">
        <div className="table-toolbar">
          <div className="search-box">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder="Search employees…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search employees"
            />
          </div>
          <select
            className="select"
            value={range}
            onChange={(e) => setRange(e.target.value as RangeKey)}
            aria-label="Report period"
          >
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="week">This Week</option>
            <option value="month">This Month</option>
            <option value="range">Date Range…</option>
          </select>
          {range === 'range' && (
            <>
              <input
                className="input"
                type="date"
                style={{ width: 150 }}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                aria-label="From date"
              />
              <span className="muted">to</span>
              <input
                className="input"
                type="date"
                style={{ width: 150 }}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                aria-label="To date"
              />
            </>
          )}
          {(search || range !== 'today') && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setSearch('');
                setRange('today');
                setFrom('');
                setTo('');
              }}
            >
              Clear All
            </button>
          )}
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon="clock"
            title="No records"
            message="No employees match — or nobody has tracked time in this period yet."
          />
        ) : (
            <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Days worked</th>
                  <th>Total hours</th>
                  <th>Avg / day</th>
                </tr>
              </thead>
              <tbody>
                {listPage.pageItems.map((i) => (
                  <tr
                    key={i.user.id}
                    className="clickable"
                    tabIndex={0}
                    onClick={() => openMember(i.user.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') openMember(i.user.id);
                    }}
                  >
                    <td>
                      <div className="cell-person">
                        <Avatar name={i.user.name} size={32} />
                        <div style={{ minWidth: 0 }}>
                          <div className="cell-main">{i.user.name}</div>
                          {i.user.title && <div className="cell-sub">{i.user.title}</div>}
                        </div>
                      </div>
                    </td>
                    <td>{i.user.departmentName ?? <span className="muted">—</span>}</td>
                    <td>{i.daysWorked > 0 ? i.daysWorked : <span className="muted">—</span>}</td>
                    <td style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                      {i.workedSeconds > 0 ? (
                        fmtHours(i.workedSeconds)
                      ) : (
                        <span className="muted">0h</span>
                      )}
                    </td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {i.daysWorked > 0 ? (
                        fmtHours(i.workedSeconds / i.daysWorked)
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
            <Pagination
              page={listPage.page}
              pageSize={listPage.pageSize}
              total={listPage.total}
              onPage={listPage.setPage}
              noun="employees"
            />
            </>
        )}
      </div>

      {/* ---- One member's report: the entries behind their totals ---- */}
      <Drawer
        open={!!detail}
        title={detail ? `${detail.user.name} — work report` : ''}
        onClose={closeMember}
        wide
        footer={
          <button type="button" className="btn" onClick={closeMember}>
            Close
          </button>
        }
      >
        {detail && (
          <>
            <div className="row" style={{ gap: 10, marginBottom: 14 }}>
              <Avatar name={detail.user.name} size={36} />
              <div>
                <div className="cell-main">{detail.user.name}</div>
                <div className="cell-sub">{detail.user.title ?? 'Team member'}</div>
              </div>
              {detail.user.departmentName && <Tag>{detail.user.departmentName}</Tag>}
            </div>

            <div className="summary-boxes">
              <div className="summary-box">
                <div className="sb-value">{detail.totals.daysWorked}</div>
                <div className="sb-label">Days worked</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">{fmtHours(detail.totals.workedSeconds)}</div>
                <div className="sb-label">Total hours</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">
                  {detail.totals.daysWorked > 0
                    ? fmtHours(detail.totals.workedSeconds / detail.totals.daysWorked)
                    : '—'}
                </div>
                <div className="sb-label">Average / day</div>
              </div>
            </div>

            <div className="view-toggle" role="tablist" aria-label="Member report view">
              <button
                type="button"
                role="tab"
                aria-selected={memberView === 'grid'}
                className={memberView === 'grid' ? 'active' : ''}
                onClick={() => setMemberView('grid')}
              >
                <Icon name="board" size={15} /> Day-wise
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={memberView === 'entries'}
                className={memberView === 'entries' ? 'active' : ''}
                onClick={() => setMemberView('entries')}
              >
                <Icon name="list" size={15} /> Entries
              </button>
            </div>

            {memberView === 'grid' &&
              (sheet ? (
                <TimesheetGrid data={sheet} />
              ) : (
                <p className="muted" style={{ fontSize: 13 }}>
                  Loading the day-wise record…
                </p>
              ))}

            {memberView === 'entries' &&
              (detail.items.length === 0 ? (
              <p className="muted" style={{ fontSize: 13 }}>
                No days tracked in this period.
              </p>
            ) : (
              detail.items.map((d) => {
                const booked = d.logs.reduce((s, l) => s + l.hours, 0);
                return (
                  <div key={d.id} className="milestone-card" style={{ marginTop: 10 }}>
                    <div className="row spread" style={{ marginBottom: 8 }}>
                      <strong>{formatDate(`${d.date}T00:00`)}</strong>
                      <span className="muted" style={{ fontSize: 12.5 }}>
                        {d.signedInAt && `in ${fmtClock(d.signedInAt)} · `}
                        worked {fmtHours(d.workedSeconds)}
                        {d.pauses.length > 0 &&
                          ` · break ${fmtHours(
                            d.pauses.reduce((d2, p) => d2 + p.seconds, 0),
                          )}`}
                        {d.logs.length > 0 && ` · booked ${booked}h`}
                        {d.signedOutAt && ` · out ${fmtClock(d.signedOutAt)}`}
                      </span>
                    </div>
                    {/* The shape of the day, not just its total — where the
                        gaps fell is what a supervisor actually asks about. */}
                    <DayTimeline
                      startedAt={d.startedAt}
                      endedAt={d.status === 'ENDED' ? d.endedAt : null}
                      pauses={d.pauses}
                    />
                    {d.summary && (
                      <div className="ts-daynote" style={{ marginBottom: 8 }}>
                        <Icon name="chat" size={13} />
                        <span>{d.summary}</span>
                      </div>
                    )}
                    {d.leads.items.length > 0 && (
                      <div className="ts-leads" style={{ marginBottom: 8 }}>
                        <div className="ts-leads-head">
                          {d.leads.count} lead{d.leads.count === 1 ? '' : 's'} ·{' '}
                          {d.leads.items.length} touchpoint
                          {d.leads.items.length === 1 ? '' : 's'}
                        </div>
                        {d.leads.items.map((a) => (
                          <LeadActivityLine key={a.id} activity={a} />
                        ))}
                      </div>
                    )}
                    {d.logs.length === 0 ? (
                      // Lead work already accounts for the day; only call it
                      // unreported when there is genuinely nothing.
                      d.leads.items.length === 0 && (
                        <div className="muted" style={{ fontSize: 12.5 }}>
                          No end-of-day report was filed.
                        </div>
                      )
                    ) : (
                      d.logs.map((l) => (
                        <div
                          key={l.id}
                          className="row spread"
                          style={{ fontSize: 13, padding: '4px 0' }}
                        >
                          <span style={{ minWidth: 0 }}>
                            {l.taskTitle ?? l.projectName ?? 'Internal work'}
                            {l.description && (
                              <span className="muted"> — {l.description}</span>
                            )}
                          </span>
                          <strong style={{ whiteSpace: 'nowrap' }}>{l.hours}h</strong>
                        </div>
                      ))
                    )}
                  </div>
                );
              })
              ))}
          </>
        )}
      </Drawer>
    </>
  );
}
