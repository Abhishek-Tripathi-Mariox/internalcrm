import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { crApprovedHours, type ProjectDto, type ProjectStatus } from '../../../types/src/index';
import { formatDate, formatHours, initials } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { usePortal } from '../auth';
import { PageHeader } from '../components/PageHeader';
import { Pagination, usePagination } from '../components/Pagination';
import { StatCard } from '../components/StatCard';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { ProjectStatusChip } from '../components/chips';
import { Icon } from '../icons';
import { NewProjectDrawer } from './NewProjectDrawer';

const DAY = 24 * 60 * 60 * 1000;

const FILTERS: Array<{ key: '' | ProjectStatus; label: string }> = [
  { key: '', label: 'All Projects' },
  { key: 'ACTIVE', label: 'Active' },
  { key: 'PLANNING', label: 'Planning' },
  { key: 'ON_HOLD', label: 'On Hold' },
  { key: 'AT_RISK', label: 'At Risk' },
  { key: 'COMPLETED', label: 'Completed' },
];

const CLIENT_TONES = ['client-a', 'client-b', 'client-c'];

function clientTone(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0;
  return CLIENT_TONES[Math.abs(h) % CLIENT_TONES.length];
}

function daysOverdue(p: ProjectDto): number {
  if (!p.deadline || p.status === 'COMPLETED') return 0;
  const diff = Date.now() - new Date(p.deadline).getTime();
  return diff > 0 ? Math.ceil(diff / DAY) : 0;
}

type DeadlineRange = '' | 'overdue' | 'week' | 'month' | 'quarter';

/** "Due within…" semantics; overdue is its own bucket. Week starts Monday. */
function deadlineInRange(p: ProjectDto, range: Exclude<DeadlineRange, ''>): boolean {
  if (range === 'overdue') return daysOverdue(p) > 0;
  if (!p.deadline || p.status === 'COMPLETED') return false;
  const due = new Date(p.deadline);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (due < today) return false;
  switch (range) {
    case 'week': {
      const day = (today.getDay() + 6) % 7;
      return due < new Date(today.getTime() + (7 - day) * DAY);
    }
    case 'month':
      return due.getMonth() === now.getMonth() && due.getFullYear() === now.getFullYear();
    case 'quarter':
      return (
        due.getFullYear() === now.getFullYear() &&
        Math.floor(due.getMonth() / 3) === Math.floor(now.getMonth() / 3)
      );
  }
}

/**
 * Projects home (Projecthome reference): stat row with hours, status filter
 * pills, project rows with client, progress, milestone, deadline and team,
 * plus the New Project drawer. Backend-scoped: CEO sees every department,
 * managers only their own.
 */
export function ProjectsPage({ showDepartment = true }: { showDepartment?: boolean }) {
  const navigate = useNavigate();
  const { basePath } = usePortal();
  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'' | ProjectStatus>('');
  const [search, setSearch] = useState('');
  const [fDeadline, setFDeadline] = useState<DeadlineRange>('');
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setError(null);
    try {
      const res = await api.get<{ items: ProjectDto[] }>('/projects');
      setProjects(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load projects.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const stats = useMemo(() => {
    const all = projects ?? [];
    return {
      total: all.length,
      byStatus: (s: ProjectStatus) => all.filter((p) => p.status === s).length,
      overdue: all.filter((p) => daysOverdue(p) > 0).length,
      hoursUsed: all.reduce((s, p) => s + p.usedHours, 0),
      hoursRemaining: all.reduce(
        (s, p) => s + Math.max(0, p.totalHours + crApprovedHours(p) - p.usedHours),
        0,
      ),
    };
  }, [projects]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (projects ?? []).filter((p) => {
      if (filter && p.status !== filter) return false;
      if (fDeadline && !deadlineInRange(p, fDeadline)) return false;
      if (
        q &&
        ![p.name, p.code ?? '', p.clientName ?? '', p.manager?.name ?? '', p.techStack ?? '']
          .join(' ')
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [projects, filter, search, fDeadline]);

  const listPage = usePagination(filtered, 10, `${filter}|${search}|${fDeadline}`);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!projects) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="Projects"
        subtitle="Manage projects, milestones, team allocation and delivery."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Icon name="plus" size={16} />
            New Project
          </button>
        }
      />

      <div className="grid-cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        <StatCard label="Total projects" value={stats.total} icon="briefcase" tint="blue" />
        <StatCard label="Active" value={stats.byStatus('ACTIVE')} icon="check" />
        <StatCard label="At risk" value={stats.byStatus('AT_RISK')} icon="warning" tint="warm" />
        <StatCard label="Overdue" value={stats.overdue} icon="bell" />
        <StatCard label="Hours used" value={`${formatHours(stats.hoursUsed)}h`} icon="clock" />
        <StatCard
          label="Remaining"
          value={`${formatHours(stats.hoursRemaining)}h`}
          icon="clock"
          tint="blue"
        />
      </div>

      <div className="table-toolbar page-level">
        <div className="search-box">
          <Icon name="search" size={18} />
          <input
            type="search"
            placeholder="Search projects, codes or clients…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search projects"
          />
        </div>
        <select
          className="select"
          value={fDeadline}
          onChange={(e) => setFDeadline(e.target.value as DeadlineRange)}
          aria-label="Filter by deadline"
        >
          <option value="">Deadline (All)</option>
          <option value="overdue">Overdue</option>
          <option value="week">This Week</option>
          <option value="month">This Month</option>
          <option value="quarter">This Quarter</option>
        </select>
        {(search || fDeadline || filter) && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setSearch('');
              setFDeadline('');
              setFilter('');
            }}
          >
            Clear All
          </button>
        )}
      </div>

      <div className="pill-row">
        {FILTERS.map((f) => (
          <button
            key={f.key || 'all'}
            type="button"
            className={`pill${filter === f.key ? ' active' : ''}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}{' '}
            <span className="count">{f.key === '' ? stats.total : stats.byStatus(f.key)}</span>
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="card">
          <EmptyState
            icon="briefcase"
            title="No projects"
            message={
              projects.length === 0
                ? 'Create your first project to start planning milestones and allocating the team.'
                : 'No projects match this filter.'
            }
            action={
              projects.length === 0 ? (
                <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
                  <Icon name="plus" size={16} /> New Project
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
        <div className="plist-wrap">
          <div className="plist">
            <div className="plist-head">
              <div>Project</div>
              <div>Client</div>
              <div>Progress</div>
              <div>Milestone</div>
              <div>Deadline</div>
              <div>Team</div>
              <div style={{ textAlign: 'right' }}>Status</div>
            </div>
            {listPage.pageItems.map((p) => {
              const totalAll = p.totalHours + crApprovedHours(p);
              const pct = totalAll > 0 ? Math.round((p.usedHours / totalAll) * 100) : 0;
              const over = pct > 100;
              /**
               * The milestone the project is actually on: the first that is
               * not finished, or the last one when they all are. The same
               * choice `currentMilestone` makes on the server — taken from the
               * list here so its position and hours come with it.
               */
              const msIndex = p.milestones.findIndex((m) => m.status !== 'COMPLETED');
              const ms =
                msIndex >= 0
                  ? p.milestones[msIndex]
                  : (p.milestones[p.milestones.length - 1] ?? null);
              const msPosition = msIndex >= 0 ? msIndex + 1 : p.milestones.length;
              const msPct =
                ms && ms.hours > 0 ? Math.round((ms.usedHours / ms.hours) * 100) : 0;
              const msOver = msPct > 100;
              const overdueDays = daysOverdue(p);
              const shown = p.members.slice(0, 3);
              const extra = p.members.length - shown.length;
              return (
                <div
                  key={p.id}
                  className={`project-row${p.status === 'AT_RISK' ? ' risk' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => navigate(`${basePath}/projects/${p.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') navigate(`${basePath}/projects/${p.id}`);
                  }}
                >
                  <div>
                    <div className="cell-main">{p.name}</div>
                    <div className="project-code">
                      {p.code ?? '—'}
                      {showDepartment && ` · ${p.department.name}`}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                    {p.clientName ? (
                      <>
                        <span className={`client-chip ${clientTone(p.clientName)}`}>
                          {initials(p.clientName)}
                        </span>
                        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.clientName}
                        </span>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </div>
                  <div style={{ paddingRight: 12 }}>
                    <div className={`progress-meta${over ? ' over' : ''}`}>
                      <span>
                        {formatHours(p.usedHours)}h / {formatHours(totalAll)}h
                      </span>
                      <span className="pct">{pct}%</span>
                    </div>
                    <div className={`progress${over ? ' over' : ''}`}>
                      <span style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  </div>
                  <div style={{ paddingRight: 12, fontSize: 13 }}>
                    {ms ? (
                      <>
                        <div
                          className="cell-main"
                          style={{
                            fontSize: 13,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            color: p.status === 'AT_RISK' ? 'var(--bad)' : undefined,
                          }}
                          title={ms.name}
                        >
                          {ms.name}
                        </div>
                        {/* Which one of how many — "M1-45" alone does not say
                            whether the project has barely started or is on its
                            last stretch. */}
                        <div className={`progress-meta${msOver ? ' over' : ''}`}>
                          <span>
                            {msPosition} of {p.milestones.length} ·{' '}
                            {formatHours(ms.usedHours)}h / {formatHours(ms.hours)}h
                          </span>
                          <span className="pct">{msPct}%</span>
                        </div>
                        <div className={`progress${msOver ? ' over' : ''}`}>
                          <span style={{ width: `${Math.min(100, msPct)}%` }} />
                        </div>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </div>
                  <div>
                    {overdueDays > 0 ? (
                      <span className="deadline-cell overdue">
                        <Icon name="warning" size={13} /> Overdue by {overdueDays} day
                        {overdueDays === 1 ? '' : 's'}
                      </span>
                    ) : p.deadline ? (
                      <span className="deadline-cell">
                        <Icon name="calendar" size={13} /> {formatDate(p.deadline)}
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </div>
                  <div className="avatar-stack">
                    {shown.length === 0 && <span className="muted">—</span>}
                    {shown.map((m) => (
                      <span key={m.id} className="stack-item" title={m.name}>
                        {initials(m.name)}
                      </span>
                    ))}
                    {extra > 0 && <span className="stack-item stack-more">+{extra}</span>}
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <ProjectStatusChip status={p.status} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <Pagination
          page={listPage.page}
          pageSize={listPage.pageSize}
          total={listPage.total}
          onPage={listPage.setPage}
          noun="projects"
        />
        </>
      )}

      <NewProjectDrawer open={creating} onClose={() => setCreating(false)} onCreated={() => load()} />
    </>
  );
}
