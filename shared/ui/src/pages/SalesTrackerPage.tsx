import { useEffect, useMemo, useState } from 'react';
import type { LeadDto } from '../../../types/src/index';
import { formatDate, formatINR, formatINRCompact, initials } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { PageHeader } from '../components/PageHeader';
import { Pagination, usePagination } from '../components/Pagination';
import { StatCard } from '../components/StatCard';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { Icon } from '../icons';
import { LeadDetailDrawer } from './LeadDetailDrawer';
import { NewProjectDrawer } from './NewProjectDrawer';

type TimeRange = '' | 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'year' | 'range';

const DAY_MS = 86400000;

function startOfToday(): number {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}

/** When the deal was won: the stage-change entry in the timeline, with
 * sensible fallbacks for older data. */
function wonAt(lead: LeadDto): string {
  const entry = lead.activities.find(
    (a) => a.type === 'SYSTEM' && (a.note ?? '').includes('→ WON'),
  );
  return entry?.occurredAt ?? lead.lastContactedAt ?? lead.createdAt;
}

/** Weeks run Monday–Sunday; month/quarter/year are calendar-based. */
function inRange(iso: string, range: Exclude<TimeRange, '' | 'range'>): boolean {
  const d = new Date(iso);
  const t = d.getTime();
  const now = new Date();
  const today = startOfToday();
  switch (range) {
    case 'today':
      return t >= today && t < today + DAY_MS;
    case 'yesterday':
      return t >= today - DAY_MS && t < today;
    case 'week': {
      const mon = today - ((new Date(today).getDay() + 6) % 7) * DAY_MS;
      return t >= mon && t < mon + 7 * DAY_MS;
    }
    case 'month':
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    case 'quarter':
      return (
        d.getFullYear() === now.getFullYear() &&
        Math.floor(d.getMonth() / 3) === Math.floor(now.getMonth() / 3)
      );
    case 'year':
      return d.getFullYear() === now.getFullYear();
  }
}

/**
 * Sales Tracker (reference): every WON lead in one place — total won count,
 * total sales value, and a filterable table. Rows open the lead drawer.
 */
export function SalesTrackerPage() {
  const { user } = useAuth();
  const isEmployee = user?.role === 'EMPLOYEE';

  const [leads, setLeads] = useState<LeadDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Winning a deal opens the project it becomes.
  const [winning, setWinning] = useState<LeadDto | null>(null);
  const canCreateProject =
    user?.role === 'SUPER_ADMIN' || user?.role === 'MANAGER';

  const [detail, setDetail] = useState<LeadDto | null>(null);

  const [search, setSearch] = useState('');
  const [owner, setOwner] = useState('');
  const [range, setRange] = useState<TimeRange>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const load = async () => {
    setError(null);
    try {
      const res = await api.get<{ items: LeadDto[] }>('/leads');
      setLeads(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load won deals.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const won = useMemo(
    () =>
      (leads ?? [])
        .filter((l) => l.stage === 'WON')
        .sort((a, b) => new Date(wonAt(b)).getTime() - new Date(wonAt(a)).getTime()),
    [leads],
  );

  const ownerOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of won) if (l.assignee) map.set(l.assignee.id, l.assignee.name);
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [won]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return won.filter((l) => {
      if (owner && l.assignee?.id !== owner) return false;
      if (range === 'range') {
        const t = new Date(wonAt(l)).getTime();
        if (from && t < new Date(from).getTime()) return false;
        if (to && t >= new Date(to).getTime() + DAY_MS) return false;
      } else if (range && !inRange(wonAt(l), range)) {
        return false;
      }
      if (
        q &&
        ![l.company ?? '', l.name, l.dealTitle ?? '', l.code ?? '']
          .join(' ')
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [won, search, owner, range, from, to]);

  const listPage = usePagination(
    filtered,
    10,
    `${search}|${owner}|${range}|${from}|${to}`,
  );

  const totalValue = filtered.reduce((s, l) => s + l.value, 0);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!leads) return <LoadingBlock />;

  return (
    <>
      <PageHeader title="Sales Tracker" subtitle="View and manage all won sales." />

      <div
        className="grid-cards"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}
      >
        <StatCard label="Total Won" value={filtered.length} icon="check" tint="blue" />
        <StatCard
          label="Total Sales Value"
          value={formatINRCompact(totalValue)}
          icon="trending"
        />
      </div>

      <div className="table-card">
        <div className="table-toolbar">
          <div className="search-box">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder="Search company or deal…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search won deals"
            />
          </div>
          <select
            className="select"
            value={range}
            onChange={(e) => setRange(e.target.value as TimeRange)}
            aria-label="Filter by won date"
          >
            <option value="">All Time</option>
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="week">This Week</option>
            <option value="month">This Month</option>
            <option value="quarter">This Quarter</option>
            <option value="year">This Year</option>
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
          {!isEmployee && (
            <select
              className="select"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              aria-label="Filter by owner"
            >
              <option value="">All Owners</option>
              {ownerOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
          {(search || owner || range) && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setSearch('');
                setOwner('');
                setRange('');
                setFrom('');
                setTo('');
              }}
            >
              <Icon name="close" size={14} /> Clear
            </button>
          )}
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon="trending"
            title="No won deals"
            message={
              won.length === 0
                ? 'Deals moved to the WON stage on the pipeline will show up here.'
                : 'No won deals match the current filters.'
            }
          />
        ) : (
            <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Company &amp; Deal</th>
                  <th>Owner</th>
                  <th>Total Amount</th>
                  <th>Won Date</th>
                  <th style={{ width: 90 }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {listPage.pageItems.map((l) => (
                  <tr
                    key={l.id}
                    className="clickable"
                    tabIndex={0}
                    onClick={() => setDetail(l)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setDetail(l);
                    }}
                  >
                    <td>
                      <div className="cell-main">{l.company ?? l.name}</div>
                      <div className="cell-sub">
                        {l.dealTitle ?? l.name}
                        {l.code && ` · ${l.code}`}
                      </div>
                    </td>
                    <td>
                      {l.assignee ? (
                        <div className="cell-person">
                          <div className="avatar sm">{initials(l.assignee.name)}</div>
                          <span>{l.assignee.name}</span>
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                      {formatINR(l.value)}
                    </td>
                    <td>{formatDate(wonAt(l))}</td>
                    <td>
                      <span className="status-chip status-good">Won</span>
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
              noun="won deals"
            />
            </>
        )}
      </div>

      <LeadDetailDrawer
        lead={detail}
        onClose={() => setDetail(null)}
        onUpdated={(item) => {
          setLeads((prev) => prev?.map((l) => (l.id === item.id ? item : l)) ?? null);
          setDetail(item);
        }}
        onWin={
          canCreateProject
            ? (l) => {
              setDetail(null);
              setWinning(l);
            }
            : undefined
        }
      />

      <NewProjectDrawer
        open={!!winning}
        lead={winning}
        onClose={() => setWinning(null)}
        onCreated={() => {
          setWinning(null);
          void load();
        }}
      />
    </>
  );
}
