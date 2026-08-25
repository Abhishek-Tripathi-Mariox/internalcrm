import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  FollowUpDto,
  FollowUpStatus,
  FollowUpType,
  LeadDto,
  Priority,
  UserDto,
} from '../../../types/src/index';
import { formatDate } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Drawer } from '../components/Drawer';
import { PageHeader } from '../components/PageHeader';
import { SearchSelect } from '../components/SearchSelect';
import { Pagination, usePagination } from '../components/Pagination';
import { StatCard } from '../components/StatCard';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { useToast } from '../components/Toast';
import { Icon, type IconName } from '../icons';
import { LeadDetailDrawer } from './LeadDetailDrawer';
import { NewProjectDrawer } from './NewProjectDrawer';
import { LogActivityDrawer } from './LogActivityDrawer';

const TYPE_LABEL: Record<FollowUpType, string> = {
  CALL: 'Call',
  SMS: 'SMS',
  EMAIL: 'Email',
  WHATSAPP: 'WhatsApp',
  MEETING: 'Meeting',
  OTHER: 'Other',
};

const TYPE_ICON: Record<FollowUpType, IconName> = {
  CALL: 'phone',
  SMS: 'chat',
  EMAIL: 'mail',
  WHATSAPP: 'chat',
  MEETING: 'users',
  OTHER: 'clock',
};

const PRIORITY_LABEL: Record<Priority, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  CRITICAL: 'Critical',
};

interface Row {
  followUp: FollowUpDto;
  lead: LeadDto;
}

function isOverdue(f: FollowUpDto): boolean {
  // Display-only: pending + past its scheduled time (never stored).
  return f.status === 'PENDING' && new Date(f.scheduledAt).getTime() < Date.now();
}

function isToday(f: FollowUpDto): boolean {
  return new Date(f.scheduledAt).toDateString() === new Date().toDateString();
}

const DAY_MS = 86400000;

type DateFilter = '' | 'yesterday' | 'today' | 'tomorrow' | 'week' | 'lastweek' | 'range';

function startOfToday(): number {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}

/** Weeks run Monday–Sunday. */
function inDateFilter(iso: string, f: Exclude<DateFilter, '' | 'range'>): boolean {
  const t = new Date(iso).getTime();
  const today = startOfToday();
  const dow = (new Date(today).getDay() + 6) % 7;
  switch (f) {
    case 'yesterday':
      return t >= today - DAY_MS && t < today;
    case 'today':
      return t >= today && t < today + DAY_MS;
    case 'tomorrow':
      return t >= today + DAY_MS && t < today + 2 * DAY_MS;
    case 'week': {
      const mon = today - dow * DAY_MS;
      return t >= mon && t < mon + 7 * DAY_MS;
    }
    case 'lastweek': {
      const mon = today - dow * DAY_MS - 7 * DAY_MS;
      return t >= mon && t < mon + 7 * DAY_MS;
    }
  }
}

function dayKeyOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Calendar pill/legend color per follow-up state. */
function calColor(f: FollowUpDto): string {
  if (f.status === 'COMPLETED') return '#16a34a';
  if (f.status === 'CANCELLED') return 'var(--ink-3)';
  if (isOverdue(f)) return 'var(--bad)';
  return isToday(f) ? '#d97706' : 'var(--accent)';
}

function splitLocal(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** "Alex Malhotra" → "Alex M." */
function shortName(full: string): string {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

function statusChip(f: FollowUpDto): { cls: string; label: string } {
  if (f.status === 'COMPLETED') return { cls: 'status-neutral', label: 'Completed' };
  if (f.status === 'CANCELLED') return { cls: 'status-neutral', label: 'Cancelled' };
  if (isOverdue(f)) return { cls: 'status-bad', label: 'Overdue' };
  return { cls: 'status-accent', label: 'Scheduled' };
}

/**
 * Follow-up work queue (reference): stat row (red overdue card), search +
 * Owner/Type/Date filters, and a table of scheduled activities. Completing a
 * follow-up chains into logging the actual activity and scheduling the next.
 */
export function FollowUpsPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const isEmployee = user?.role === 'EMPLOYEE';

  const [leads, setLeads] = useState<LeadDto[] | null>(null);
  const [members, setMembers] = useState<UserDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Winning a deal opens the project it becomes.
  const [winning, setWinning] = useState<LeadDto | null>(null);
  const canCreateProject =
    user?.role === 'SUPER_ADMIN' || user?.role === 'MANAGER';

  const [detailLead, setDetailLead] = useState<LeadDto | null>(null);

  // Filters (per reference: Owner, Type, Date + search)
  const [fSearch, setFSearch] = useState('');
  const [fOwner, setFOwner] = useState('');
  const [fType, setFType] = useState('');
  const [fDate, setFDate] = useState<DateFilter>('');
  const [fFrom, setFFrom] = useState('');
  const [fTo, setFTo] = useState('');

  // List | Calendar view
  const [view, setView] = useState<'list' | 'calendar'>('list');
  // Deep link from the dashboard's "Overdue follow-ups" tile. A date range
  // cannot express "pending and past due", so it is its own switch.
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [searchParams] = useSearchParams();

  useEffect(() => {
    if (searchParams.get('overdue') === '1') setOverdueOnly(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [calMonth, setCalMonth] = useState(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  const [selDay, setSelDay] = useState<string | null>(null);

  // Schedule / edit drawer
  const [schedOpen, setSchedOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [schedForm, setSchedForm] = useState({
    leadId: '',
    type: 'CALL' as FollowUpType,
    assigneeId: '',
    date: '',
    time: '',
    note: '',
  });
  const [schedError, setSchedError] = useState<string | null>(null);
  const [schedBusy, setSchedBusy] = useState(false);

  // Complete → log activity → schedule-next chain
  const [logging, setLogging] = useState<LeadDto | null>(null);
  const [chainNext, setChainNext] = useState<{
    leadId: string;
    assigneeId: string;
    time: string;
  } | null>(null);

  const [deleting, setDeleting] = useState<Row | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await api.get<{ items: LeadDto[] }>('/leads');
      setLeads(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load follow-ups.');
    }
  };

  useEffect(() => {
    load();
    if (!isEmployee) {
      api
        .get<{ items: UserDto[] }>('/employees')
        .then((r) => setMembers(r.items))
        .catch(() => setMembers([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replaceLead = (item: LeadDto) =>
    setLeads((prev) => prev?.map((l) => (l.id === item.id ? item : l)) ?? null);

  const allRows = useMemo<Row[]>(
    () => (leads ?? []).flatMap((lead) => lead.followUps.map((followUp) => ({ followUp, lead }))),
    [leads],
  );

  const rows = useMemo<Row[]>(() => {
    const q = fSearch.trim().toLowerCase();
    const filtered = allRows.filter(({ followUp, lead }) => {
      if (overdueOnly && !(followUp.status === 'PENDING' && isOverdue(followUp))) {
        return false;
      }
      if (fType && followUp.type !== fType) return false;
      const owner = followUp.assignee ?? lead.assignee;
      if (fOwner && owner?.id !== fOwner) return false;
      if (fDate === 'range') {
        const t = new Date(followUp.scheduledAt).getTime();
        if (fFrom && t < new Date(fFrom).getTime()) return false;
        if (fTo && t >= new Date(fTo).getTime() + DAY_MS) return false;
      } else if (fDate && !inDateFilter(followUp.scheduledAt, fDate)) {
        return false;
      }
      if (
        q &&
        ![lead.company ?? '', lead.name, lead.code ?? '', followUp.note ?? '']
          .join(' ')
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
    // Pending work first (by date), finished entries after.
    return filtered.sort((a, b) => {
      const ap = a.followUp.status === 'PENDING' ? 0 : 1;
      const bp = b.followUp.status === 'PENDING' ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return (
        new Date(a.followUp.scheduledAt).getTime() - new Date(b.followUp.scheduledAt).getTime()
      );
    });
  }, [allRows, fSearch, fOwner, fType, fDate, fFrom, fTo, overdueOnly]);

  // Calendar data: owner/type filters apply; date filters don't (the grid IS
  // the date navigation). Grouped by day, sorted by time.
  const calByDay = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const r of allRows) {
      if (fType && r.followUp.type !== fType) continue;
      const owner = r.followUp.assignee ?? r.lead.assignee;
      if (fOwner && owner?.id !== fOwner) continue;
      const key = dayKeyOf(new Date(r.followUp.scheduledAt));
      const list = map.get(key) ?? [];
      list.push(r);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort(
        (a, b) =>
          new Date(a.followUp.scheduledAt).getTime() - new Date(b.followUp.scheduledAt).getTime(),
      );
    }
    return map;
  }, [allRows, fType, fOwner]);

  // 42-cell month grid, Sunday-first (per the reference).
  const calCells = useMemo(() => {
    const first = new Date(calMonth.getFullYear(), calMonth.getMonth(), 1);
    const start = new Date(first.getTime() - first.getDay() * DAY_MS);
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return { date: d, key: dayKeyOf(d), outside: d.getMonth() !== calMonth.getMonth() };
    });
  }, [calMonth]);

  const ownerOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const { followUp, lead } of allRows) {
      const owner = followUp.assignee ?? lead.assignee;
      if (owner) map.set(owner.id, owner.name);
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [allRows]);

  const stats = useMemo(() => {
    const pending = allRows.filter((r) => r.followUp.status === 'PENDING');
    const now = new Date();
    return {
      today: pending.filter(
        (r) => isToday(r.followUp) && new Date(r.followUp.scheduledAt) >= now,
      ).length,
      upcoming: pending.filter(
        (r) => !isToday(r.followUp) && new Date(r.followUp.scheduledAt) > now,
      ).length,
      overdue: pending.filter((r) => isOverdue(r.followUp)).length,
      completedMonth: allRows.filter((r) => {
        if (r.followUp.status !== 'COMPLETED' || !r.followUp.completedAt) return false;
        const d = new Date(r.followUp.completedAt);
        return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
      }).length,
    };
  }, [allRows]);

  // The queue can grow long — page the filtered rows.
  const listPage = usePagination(
    rows,
    10,
    `${fSearch}|${fOwner}|${fType}|${fDate}|${fFrom}|${fTo}|${view}|${overdueOnly}`,
  );

  const openLeads = useMemo(
    () => (leads ?? []).filter((l) => l.stage !== 'WON' && l.stage !== 'LOST'),
    [leads],
  );

  // ----- Schedule / edit -----

  const openSchedule = () => {
    setEditing(null);
    const now = splitLocal(new Date().toISOString());
    setSchedForm({
      leadId: '',
      type: 'CALL',
      assigneeId: '',
      date: now.date,
      time: now.time,
      note: '',
    });
    setSchedError(null);
    setSchedOpen(true);
  };

  const openEdit = (row: Row) => {
    setEditing(row);
    const when = splitLocal(row.followUp.scheduledAt);
    setSchedForm({
      leadId: row.lead.id,
      type: row.followUp.type,
      assigneeId: row.followUp.assignee?.id ?? '',
      date: when.date,
      time: when.time,
      note: row.followUp.note ?? '',
    });
    setSchedError(null);
    setSchedOpen(true);
  };

  const submitSchedule = async (e: FormEvent) => {
    e.preventDefault();
    setSchedError(null);
    // The lead picker is a custom control, so the check is explicit rather
    // than left to a hidden input the browser may refuse to focus.
    if (!editing && !schedForm.leadId) {
      setSchedError('Pick the lead this follow-up is for.');
      return;
    }
    setSchedBusy(true);
    try {
      const scheduledAt = new Date(`${schedForm.date}T${schedForm.time}`).toISOString();
      if (editing) {
        const res = await api.patch<{ item: LeadDto }>(
          `/leads/${editing.lead.id}/follow-ups/${editing.followUp.id}`,
          {
            type: schedForm.type,
            scheduledAt,
            note: schedForm.note || null,
            assigneeId: schedForm.assigneeId || undefined,
          },
        );
        replaceLead(res.item);
        toast('success', 'Follow-up updated.');
      } else {
        const res = await api.post<{ item: LeadDto }>(`/leads/${schedForm.leadId}/follow-ups`, {
          type: schedForm.type,
          scheduledAt,
          note: schedForm.note || undefined,
          assigneeId: schedForm.assigneeId || undefined,
        });
        replaceLead(res.item);
        toast('success', 'Follow-up scheduled.');
      }
      setSchedOpen(false);
    } catch (err) {
      setSchedError(err instanceof ApiError ? err.message : 'Could not save the follow-up.');
    } finally {
      setSchedBusy(false);
    }
  };

  const setStatus = async (row: Row, status: FollowUpStatus) => {
    setRowBusy(row.followUp.id);
    try {
      const res = await api.patch<{ item: LeadDto }>(
        `/leads/${row.lead.id}/follow-ups/${row.followUp.id}`,
        { status },
      );
      replaceLead(res.item);
      if (status === 'COMPLETED') {
        // The flow: complete → log the actual activity → schedule the next.
        setChainNext({
          leadId: res.item.id,
          assigneeId: row.followUp.assignee?.id ?? row.lead.assignee?.id ?? '',
          time: splitLocal(row.followUp.scheduledAt).time,
        });
        setLogging(res.item);
        toast('success', 'Completed — now log what actually happened.');
      } else {
        toast('success', status === 'CANCELLED' ? 'Follow-up cancelled.' : 'Follow-up reopened.');
      }
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not update the follow-up.');
    } finally {
      setRowBusy(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      const res = await api.delete<{ item: LeadDto }>(
        `/leads/${deleting.lead.id}/follow-ups/${deleting.followUp.id}`,
      );
      replaceLead(res.item);
      toast('success', 'Follow-up deleted.');
      setDeleting(null);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Delete failed.');
    } finally {
      setDeleteBusy(false);
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!leads) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="Follow-up"
        subtitle="Manage scheduled sales activities and follow-ups."
        actions={
          <>
            <div className="view-toggle" role="tablist" aria-label="Follow-up view">
              <button
                type="button"
                className={view === 'list' ? 'active' : ''}
                onClick={() => setView('list')}
              >
                <Icon name="list" size={15} /> List
              </button>
              <button
                type="button"
                className={view === 'calendar' ? 'active' : ''}
                onClick={() => setView('calendar')}
              >
                <Icon name="calendar" size={15} /> Calendar
              </button>
            </div>
            <button type="button" className="btn btn-primary" onClick={openSchedule}>
              <Icon name="plus" size={16} />
              New Follow-up
            </button>
          </>
        }
      />

      <div className="grid-cards">
        <StatCard label="Today" value={stats.today} icon="calendar" tint="blue" />
        <StatCard label="Upcoming" value={stats.upcoming} icon="calendar" tint="warm" />
        <StatCard label="Overdue" value={stats.overdue} icon="warning" tint="red" />
        <StatCard label="Completed (month)" value={stats.completedMonth} icon="check" />
      </div>

      {view === 'list' ? (
      <div className="table-card">
        <div className="table-toolbar">
          <div className="search-box">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder="Search follow-ups…"
              value={fSearch}
              onChange={(e) => setFSearch(e.target.value)}
              aria-label="Search follow-ups"
            />
          </div>
          {!isEmployee && (
            <select
              className="select"
              value={fOwner}
              onChange={(e) => setFOwner(e.target.value)}
              aria-label="Filter by owner"
            >
              <option value="">Owner (All)</option>
              {ownerOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
          <select
            className="select"
            value={fType}
            onChange={(e) => setFType(e.target.value)}
            aria-label="Filter by type"
          >
            <option value="">Type (All)</option>
            {Object.entries(TYPE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select
            className="select"
            value={fDate}
            onChange={(e) => setFDate(e.target.value as DateFilter)}
            aria-label="Filter by date"
          >
            <option value="">Date (All)</option>
            <option value="yesterday">Yesterday</option>
            <option value="today">Today</option>
            <option value="tomorrow">Tomorrow</option>
            <option value="week">This Week</option>
            <option value="lastweek">Last Week</option>
            <option value="range">Date Range…</option>
          </select>
          {fDate === 'range' && (
            <>
              <input
                className="input"
                type="date"
                style={{ width: 150 }}
                value={fFrom}
                onChange={(e) => setFFrom(e.target.value)}
                aria-label="From date"
              />
              <span className="muted">to</span>
              <input
                className="input"
                type="date"
                style={{ width: 150 }}
                value={fTo}
                onChange={(e) => setFTo(e.target.value)}
                aria-label="To date"
              />
            </>
          )}
          <button
            type="button"
            className={`btn${overdueOnly ? ' btn-primary' : ''}`}
            onClick={() => setOverdueOnly((v) => !v)}
            title="Pending follow-ups already past their time"
          >
            <Icon name="warning" size={15} /> Overdue only
          </button>
          {(fSearch || fOwner || fType || fDate || overdueOnly) && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setFSearch('');
                setFOwner('');
                setFType('');
                setFDate('');
                setFFrom('');
                setFTo('');
                setOverdueOnly(false);
              }}
            >
              Clear All
            </button>
          )}
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon="clock"
            title="No follow-ups"
            message='Schedule one with "New Follow-up" and work the queue from here.'
          />
        ) : (
            <>
          <div className="table-wrap">
            <table className="table" style={{ minWidth: 900 }}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Time</th>
                  <th>Lead / Company</th>
                  <th>Type</th>
                  <th>Owner</th>
                  <th>Priority</th>
                  <th>Status</th>
                  <th style={{ width: 200 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {listPage.pageItems.map((row) => {
                  const f = row.followUp;
                  const l = row.lead;
                  const owner = f.assignee ?? l.assignee;
                  const chip = statusChip(f);
                  return (
                    <tr key={f.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDate(f.scheduledAt)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{timeLabel(f.scheduledAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="cell-main"
                          onClick={() => setDetailLead(l)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            cursor: 'pointer',
                            font: 'inherit',
                            fontWeight: 600,
                            textAlign: 'left',
                          }}
                        >
                          {l.company ?? l.name}
                        </button>
                        <div className="cell-sub">
                          {l.code ?? ''}
                          {f.note && ` · ${f.note}`}
                        </div>
                      </td>
                      <td>
                        <span className="row" style={{ gap: 7, flexWrap: 'nowrap' }}>
                          <Icon name={TYPE_ICON[f.type]} size={15} />
                          {TYPE_LABEL[f.type]}
                        </span>
                      </td>
                      <td>
                        {owner ? (
                          <div className="cell-person">
                            <div
                              className="avatar sm"
                              style={{ width: 26, height: 26, fontSize: 11, borderRadius: 13 }}
                            >
                              {owner.name.charAt(0).toUpperCase()}
                            </div>
                            <span>{shortName(owner.name)}</span>
                          </div>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>{PRIORITY_LABEL[l.priority]}</td>
                      <td>
                        <span className={`status-chip ${chip.cls}`}>{chip.label}</span>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                          {f.status === 'PENDING' ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={rowBusy === f.id}
                                onClick={() => setStatus(row, 'COMPLETED')}
                              >
                                Complete
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                title="Edit"
                                aria-label="Edit follow-up"
                                onClick={() => openEdit(row)}
                              >
                                <Icon name="edit" size={16} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                title="Cancel"
                                aria-label="Cancel follow-up"
                                disabled={rowBusy === f.id}
                                onClick={() => setStatus(row, 'CANCELLED')}
                              >
                                <Icon name="close" size={16} />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={rowBusy === f.id}
                              onClick={() => setStatus(row, 'PENDING')}
                            >
                              Reopen
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn"
                            title="Delete"
                            aria-label="Delete follow-up"
                            onClick={() => setDeleting(row)}
                          >
                            <Icon name="trash" size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
            <Pagination
              page={listPage.page}
              pageSize={listPage.pageSize}
              total={listPage.total}
              onPage={listPage.setPage}
              noun="follow-ups"
            />
            </>
        )}
      </div>
      ) : (
        <div className="cal-layout">
          <div className="card">
            <div className="cal-head">
              <button
                type="button"
                className="icon-btn"
                aria-label="Previous month"
                onClick={() =>
                  setCalMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))
                }
              >
                <Icon name="chevron-left" size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Next month"
                onClick={() =>
                  setCalMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))
                }
              >
                <Icon name="chevron-right" size={16} />
              </button>
              <span className="cal-title">
                {calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const n = new Date();
                  setCalMonth(new Date(n.getFullYear(), n.getMonth(), 1));
                  setSelDay(dayKeyOf(n));
                }}
              >
                Today
              </button>
              <span className="row" style={{ gap: 8, marginLeft: 'auto', flexWrap: 'wrap' }}>
                {!isEmployee && (
                  <select
                    className="select"
                    value={fOwner}
                    onChange={(e) => setFOwner(e.target.value)}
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
                <select
                  className="select"
                  value={fType}
                  onChange={(e) => setFType(e.target.value)}
                  aria-label="Filter by type"
                >
                  <option value="">All Types</option>
                  {Object.entries(TYPE_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </span>
            </div>

            <div className="cal-grid">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                <div key={d} className="cal-dow">
                  {d}
                </div>
              ))}
              {calCells.map((cell) => {
                const list = calByDay.get(cell.key) ?? [];
                const isTodayCell = cell.key === dayKeyOf(new Date());
                return (
                  <div
                    key={cell.key}
                    className={`cal-cell${cell.outside ? ' outside' : ''}${selDay === cell.key ? ' selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelDay(cell.key)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setSelDay(cell.key);
                    }}
                  >
                    <span className={`cal-daynum${isTodayCell ? ' today' : ''}`}>
                      {cell.date.getDate()}
                    </span>
                    {list.slice(0, 3).map((r) => (
                      <div key={r.followUp.id} className="cal-pill" title={r.lead.company ?? r.lead.name}>
                        <span className="dot" style={{ background: calColor(r.followUp) }} />
                        <span className="txt">{r.lead.company ?? r.lead.name}</span>
                      </div>
                    ))}
                    {list.length > 3 && <div className="cal-more">+{list.length - 3} more</div>}
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <div className="card" style={{ marginBottom: 14 }}>
              <div className="cal-side-title">
                <Icon name="calendar" size={16} />
                {selDay
                  ? new Date(`${selDay}T00:00`).toLocaleDateString(undefined, {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'short',
                    })
                  : 'Select a day'}
              </div>
              {!selDay ? (
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  Click a day to view its items.
                </p>
              ) : (calByDay.get(selDay) ?? []).length === 0 ? (
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  No follow-ups on this day.
                </p>
              ) : (
                (calByDay.get(selDay) ?? []).map((r) => {
                  const chip = statusChip(r.followUp);
                  return (
                    <div
                      key={r.followUp.id}
                      style={{
                        borderBottom: '1px solid var(--line)',
                        padding: '8px 0',
                      }}
                    >
                      <div className="row spread" style={{ gap: 8 }}>
                        <span className="row" style={{ gap: 6, flexWrap: 'nowrap', minWidth: 0 }}>
                          <Icon name={TYPE_ICON[r.followUp.type]} size={14} />
                          <button
                            type="button"
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              cursor: 'pointer',
                              font: 'inherit',
                              fontWeight: 600,
                              textAlign: 'left',
                            }}
                            onClick={() => setDetailLead(r.lead)}
                          >
                            {r.lead.company ?? r.lead.name}
                          </button>
                        </span>
                        <span className={`status-chip ${chip.cls}`}>{chip.label}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        {timeLabel(r.followUp.scheduledAt)} · {TYPE_LABEL[r.followUp.type]}
                        {r.followUp.note && ` · ${r.followUp.note}`}
                      </div>
                      {r.followUp.status === 'PENDING' && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ marginTop: 6 }}
                          disabled={rowBusy === r.followUp.id}
                          onClick={() => setStatus(r, 'COMPLETED')}
                        >
                          Complete
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="card">
              <div className="cal-side-title">Legend</div>
              <div className="legend-row">
                <span className="legend-dot" style={{ background: 'var(--accent)' }} /> Scheduled
              </div>
              <div className="legend-row">
                <span className="legend-dot" style={{ background: '#d97706' }} /> Due today
              </div>
              <div className="legend-row">
                <span className="legend-dot" style={{ background: 'var(--bad)' }} /> Overdue
              </div>
              <div className="legend-row">
                <span className="legend-dot" style={{ background: '#16a34a' }} /> Completed
              </div>
              <div className="legend-row" style={{ marginBottom: 0 }}>
                <span className="legend-dot" style={{ background: 'var(--ink-3)' }} /> Cancelled
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---- Schedule / edit drawer ---- */}
      <Drawer
        open={schedOpen}
        title={editing ? 'Edit Follow-up' : 'New Follow-up'}
        onClose={() => setSchedOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setSchedOpen(false)} disabled={schedBusy}>
              Cancel
            </button>
            <button type="submit" form="sched-form" className="btn btn-primary" disabled={schedBusy}>
              {schedBusy ? 'Saving…' : editing ? 'Save' : 'Schedule'}
            </button>
          </>
        }
      >
        <form id="sched-form" onSubmit={submitSchedule}>
          {schedError && (
            <div className="form-error" role="alert">
              {schedError}
            </div>
          )}
          {!editing && (
            <div className="field">
              <label htmlFor="s-lead">Lead *</label>
              {/* The contact person is who you are about to ring, so that is
                  the name on the option; the company and code sit underneath,
                  which is what tells two people of the same name apart. */}
              <SearchSelect
                id="s-lead"
                value={schedForm.leadId}
                onChange={(leadId) => setSchedForm({ ...schedForm, leadId })}
                placeholder="Select a lead…"
                searchPlaceholder="Search by name, company or code…"
                emptyText="No open lead matches that."
                options={openLeads.map((l) => ({
                  value: l.id,
                  label: l.name,
                  hint: [l.company, l.code].filter(Boolean).join(' · '),
                  keywords: [l.phone ?? '', l.email ?? ''].join(' '),
                }))}
              />
            </div>
          )}
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="s-type">Type *</label>
              <select
                id="s-type"
                className="select"
                value={schedForm.type}
                onChange={(e) => setSchedForm({ ...schedForm, type: e.target.value as FollowUpType })}
              >
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="s-assignee">Assigned To *</label>
              {isEmployee ? (
                <input className="input" value={user?.name ?? ''} disabled />
              ) : (
                <select
                  id="s-assignee"
                  className="select"
                  required
                  value={schedForm.assigneeId}
                  onChange={(e) => setSchedForm({ ...schedForm, assigneeId: e.target.value })}
                >
                  <option value="" disabled>
                    Select…
                  </option>
                  {members
                    .filter((m) => {
                      const selected =
                        editing?.lead ?? (leads ?? []).find((l) => l.id === schedForm.leadId);
                      return !selected || m.department?.id === selected.departmentId;
                    })
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
              )}
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="s-date">Date *</label>
              <input
                id="s-date"
                className="input"
                type="date"
                required
                value={schedForm.date}
                onChange={(e) => setSchedForm({ ...schedForm, date: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="s-time">Time *</label>
              <input
                id="s-time"
                className="input"
                type="time"
                required
                value={schedForm.time}
                onChange={(e) => setSchedForm({ ...schedForm, time: e.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="s-note">Description</label>
            <textarea
              id="s-note"
              className="textarea"
              rows={3}
              placeholder="What is this follow-up about?"
              value={schedForm.note}
              onChange={(e) => setSchedForm({ ...schedForm, note: e.target.value })}
            />
          </div>
        </form>
      </Drawer>

      <LogActivityDrawer
        lead={logging}
        open={!!logging}
        onClose={() => {
          setLogging(null);
          setChainNext(null);
        }}
        onLogged={(item) => {
          replaceLead(item);
          if (chainNext && chainNext.leadId === item.id) {
            // Chain: offer the next follow-up right away.
            const tomorrow = splitLocal(new Date(Date.now() + 86400000).toISOString());
            setEditing(null);
            setSchedForm({
              leadId: item.id,
              type: 'CALL',
              assigneeId: chainNext.assigneeId,
              date: tomorrow.date,
              time: chainNext.time,
              note: '',
            });
            setSchedError(null);
            setChainNext(null);
            setSchedOpen(true);
            toast('info', 'Schedule the next follow-up — or cancel to skip.');
          }
        }}
      />

      <LeadDetailDrawer
        lead={detailLead}
        onClose={() => setDetailLead(null)}
        onUpdated={(item) => {
          replaceLead(item);
          setDetailLead(item);
        }}
        onWin={
          canCreateProject
            ? (l) => {
              setDetailLead(null);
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

      <ConfirmDialog
        open={!!deleting}
        title="Delete this follow-up?"
        message="This removes the scheduled follow-up. The lead and its timeline stay untouched."
        confirmLabel="Delete"
        danger
        busy={deleteBusy}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}
