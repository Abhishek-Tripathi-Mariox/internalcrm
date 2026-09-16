import { useEffect, useState } from 'react';
import type { MemberOverviewDto, OrgNodeDto, WorkdayStatus } from '../../../types/src/index';
import {
  formatDate,
  formatHours,
  formatRelativeDateTime,
  roleLabel,
  taskStatusLabel,
} from '../../../utils/src/index';
import { ApiError, api } from '../api';
import { atWorkSeconds, breakSeconds } from '../workdayTime';
import { Icon } from '../icons';
import { Avatar } from './Avatar';
import { DayTimeline } from './DayTimeline';
import { Drawer } from './Drawer';
import { TaskStatusChip, UserStatusChip } from './chips';

const WORK_TONE: Record<WorkdayStatus, { cls: string; label: string }> = {
  WORKING: { cls: 'status-good', label: 'Working now' },
  PAUSED: { cls: 'status-warn', label: 'On a break' },
  ENDED: { cls: 'status-neutral', label: 'Day ended' },
};

function fmtHM(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/**
 * One name in the reporting line. A lead's own people hang under them, which
 * is the difference between a list of names and knowing who works with whom.
 */
function OrgLine({ node, depth = 0 }: { node: OrgNodeDto; depth?: number }) {
  return (
    <>
      <div className="list-row" style={depth > 0 ? { paddingLeft: 12 } : undefined}>
        <Avatar name={node.name} size={26} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="cell-main">{node.name}</div>
          <div className="cell-sub">{node.title ?? roleLabel(node.role)}</div>
        </div>
        {node.members.length > 0 && (
          <span className="mini-chip mc-neutral">
            {node.members.length} {node.members.length === 1 ? 'member' : 'members'}
          </span>
        )}
        {node.status === 'INACTIVE' && <UserStatusChip status={node.status} />}
      </div>
      {node.members.length > 0 && (
        <div className="org-branch">
          {node.members.map((m) => (
            <OrgLine key={m.id} node={m} depth={depth + 1} />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Read-only view behind a name in a listing: who they are, and what they are
 * doing right now.
 *
 * It exists because the only way to see a member's details used to be opening
 * the edit form — which puts every field one stray keystroke away from being
 * changed, for something that is usually just a look.
 */
export function MemberDetailDrawer({
  memberId,
  onClose,
  onEdit,
  /**
   * Which door to knock on. Managers reach members through the employee
   * directory; a team lead has no access to that, so they go through their own
   * team route instead. Same answer either way.
   */
  source = 'employees',
}: {
  memberId: string | null;
  onClose: () => void;
  /** Hands off to the edit form; omitted for viewers who cannot edit. */
  onEdit?: (id: string) => void;
  source?: 'employees' | 'team';
}) {
  const [data, setData] = useState<MemberOverviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!memberId) return;
    setData(null);
    setError(null);
    const path =
      source === 'team'
        ? `/my/team/${memberId}/overview`
        : `/employees/${memberId}/overview`;
    api
      .get<{ item: MemberOverviewDto }>(path)
      .then((r) => setData(r.item))
      .catch((err) =>
        setError(err instanceof ApiError ? err.message : 'Could not load that member.'),
      );
  }, [memberId, source]);

  if (!memberId) return null;

  const u = data?.user;
  const today = data?.today;
  const monthDelta =
    data && data.hoursPrevMonth > 0
      ? Math.round(
          ((data.hoursThisMonth - data.hoursPrevMonth) / data.hoursPrevMonth) * 100,
        )
      : null;

  return (
    <Drawer
      open
      wide
      title={u?.name ?? 'Member'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          {onEdit && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onEdit(memberId)}
            >
              <Icon name="edit" size={15} /> Edit details
            </button>
          )}
        </>
      }
    >
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      {!error && !data && <p className="muted">Loading…</p>}

      {data && u && (
        <>
          <div className="row spread" style={{ gap: 12, marginBottom: 16 }}>
            <span className="cell-person">
              <Avatar name={u.name} src={u.avatarUrl} size={46} />
              <div style={{ minWidth: 0 }}>
                <div className="cell-main" style={{ fontSize: 16 }}>
                  {u.name}
                </div>
                <div className="cell-sub">
                  {u.title ?? roleLabel(u.role)}
                  {u.department ? ` · ${u.department.name}` : ''}
                </div>
              </div>
            </span>
            <span className="row" style={{ gap: 6 }}>
              <UserStatusChip status={u.status} />
              {/* The thing a supervisor opens this for. */}
              <span
                className={`status-chip ${today ? WORK_TONE[today.status].cls : 'status-neutral'}`}
              >
                {today ? WORK_TONE[today.status].label : 'Not started today'}
              </span>
            </span>
          </div>

          <div className="summary-boxes">
            <div className="summary-box">
              <div className="sb-value">{today ? fmtHM(today.workedSeconds) : '—'}</div>
              <div className="sb-label">Timer today</div>
            </div>
            <div className="summary-box">
              <div className="sb-value">
                {today ? `${formatHours(today.bookedHours)}h` : '—'}
              </div>
              <div className="sb-label">Booked today</div>
            </div>
            <div className="summary-box">
              <div className="sb-value">{formatHours(data.hoursThisMonth)}h</div>
              <div className="sb-label">
                This month
                {monthDelta !== null && ` · ${monthDelta > 0 ? '+' : ''}${monthDelta}%`}
              </div>
            </div>
            <div className="summary-box">
              <div className="sb-value">{data.tasks.open}</div>
              <div className="sb-label">
                Open tasks
                {data.tasks.overdue > 0 && ` · ${data.tasks.overdue} overdue`}
              </div>
            </div>
          </div>

          {today && (
            <>
              <p className="cell-sub" style={{ marginTop: -6, marginBottom: 8 }}>
                Started {formatRelativeDateTime(today.startedAt)} · at work{' '}
                {fmtHM(atWorkSeconds(today))} of {today.targetHours}h
                {today.pauses.length > 0 &&
                  ` · ${today.pauses.length} break${
                    today.pauses.length === 1 ? '' : 's'
                  }, ${fmtHM(breakSeconds(today.pauses))}`}
              </p>
              {/* The same picture they see of their own day — where the gaps
                  fell, not just how long they added up to. */}
              <DayTimeline
                startedAt={today.startedAt}
                endedAt={today.status === 'ENDED' ? today.endedAt : null}
                pauses={today.pauses}
              />
            </>
          )}

          <div className="section-label">Details</div>
          <dl className="kv-grid">
            <dt>Email</dt>
            <dd>{u.email}</dd>
            <dt>Phone</dt>
            <dd>{u.phone ?? <span className="muted">—</span>}</dd>
            <dt>Role</dt>
            <dd>{roleLabel(u.role)}</dd>
            <dt>Reports to</dt>
            <dd>
              {u.teamLeads.length > 0
                ? u.teamLeads.map((t) => t.name).join(', ')
                : (u.manager?.name ?? <span className="muted">—</span>)}
            </dd>
            <dt>Joined</dt>
            <dd>{u.joinedAt ? formatDate(u.joinedAt) : <span className="muted">—</span>}</dd>
            <dt>Skills</dt>
            <dd>{u.skills ?? <span className="muted">—</span>}</dd>
            {data.openLeads > 0 && (
              <>
                <dt>Open leads</dt>
                <dd>{data.openLeads}</dd>
              </>
            )}
          </dl>

          {(data.hierarchy.reportsTo.length > 0 || data.hierarchy.team.length > 0) && (
            <>
              <div className="section-label">Reporting line</div>
              {data.hierarchy.reportsTo.length > 0 && (
                <>
                  <p className="cell-sub" style={{ margin: '0 0 4px' }}>
                    {u.name.split(' ')[0]} reports to
                  </p>
                  {data.hierarchy.reportsTo.map((n) => (
                    <OrgLine key={n.id} node={n} />
                  ))}
                </>
              )}
              {data.hierarchy.team.length > 0 && (
                <>
                  <p
                    className="cell-sub"
                    style={{ margin: data.hierarchy.reportsTo.length > 0 ? '10px 0 4px' : '0 0 4px' }}
                  >
                    Their team ·{' '}
                    {data.hierarchy.team.reduce((n, t) => n + 1 + t.members.length, 0)} people
                  </p>
                  {data.hierarchy.team.map((n) => (
                    <OrgLine key={n.id} node={n} />
                  ))}
                </>
              )}
            </>
          )}

          <div className="section-label">
            Projects {data.projects.length > 0 && `· ${data.projects.length}`}
          </div>
          {data.projects.length === 0 ? (
            <p className="muted" style={{ fontSize: 13, margin: 0 }}>
              Not assigned to any project.
            </p>
          ) : (
            data.projects.map((p) => (
              <div key={p.id} className="list-row">
                <Icon name="briefcase" size={16} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="cell-main">{p.name}</div>
                </div>
                <span className="mini-chip mc-neutral">
                  {p.status.charAt(0) + p.status.slice(1).toLowerCase().replace('_', ' ')}
                </span>
              </div>
            ))
          )}

          <div className="section-label">Recent work</div>
          {data.recentTasks.length === 0 ? (
            <p className="muted" style={{ fontSize: 13, margin: 0 }}>
              No tasks assigned yet.
            </p>
          ) : (
            data.recentTasks.map((t) => (
              <div key={t.id} className="list-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="cell-main">{t.title}</div>
                  <div className="cell-sub">
                    {formatRelativeDateTime(t.updatedAt)}
                  </div>
                </div>
                <TaskStatusChip status={t.status} />
              </div>
            ))
          )}
          <span className="hint" style={{ marginTop: 8 }}>
            {taskStatusLabel('DONE')} counts: {data.tasks.done} completed in total.
          </span>
        </>
      )}
    </Drawer>
  );
}
