import { useEffect, useState } from 'react';
import type { TaskActivityDto } from '../../../types/src/index';
import { formatDate, formatHours, formatRelativeDateTime } from '../../../utils/src/index';
import { ApiError, api } from '../api';
import { Icon, type IconName } from '../icons';

const ACTION_META: Record<string, { icon: IconName; verb: string }> = {
  CREATE: { icon: 'plus', verb: 'created it' },
  UPDATE: { icon: 'edit', verb: 'updated it' },
  TASK_ASSIGN: { icon: 'user', verb: 'assigned it' },
  UNASSIGN: { icon: 'user', verb: 'unassigned it' },
  DELETE: { icon: 'trash', verb: 'deleted it' },
};

/** Fields whose value is a date: shown as a day, never as a timestamp. */
const DATE_FIELDS = new Set(['dueDate', 'startDate', 'deadline', 'joiningDate']);

/** Turns a stored value into something a person reads. */
function showValue(field: string, value: string | null): string {
  if (value === null) return '—';
  if (DATE_FIELDS.has(field)) {
    const t = new Date(value);
    return Number.isNaN(t.getTime()) ? value : formatDate(value);
  }
  return value;
}

const FIELD_LABEL: Record<string, string> = {
  status: 'Status',
  priority: 'Priority',
  title: 'Title',
  assignee: 'Assignee',
  project: 'Project',
  milestone: 'Milestone',
  allocatedHours: 'Hours',
  dueDate: 'Due date',
  description: 'Description',
  attachment: 'Attachment',
  note: 'Note',
  dueDateReason: 'Reason',
};

/** "3d 4h", "5h 20m", "12m" — coarse on purpose; nobody chases seconds. */
function duration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${String(mins % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/**
 * Everything that has happened to one task: what changed, who changed it, when
 * — and how long it sat in the status it just left.
 *
 * Built from the audit trail rather than a second history table, so it can
 * never disagree with the record the CEO reads on the Audit Logs page.
 */
export function TaskHistory({ taskId }: { taskId: string }) {
  const [data, setData] = useState<TaskActivityDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    api
      .get<{ item: TaskActivityDto }>(`/tasks/${taskId}/activity`)
      .then((r) => setData(r.item))
      .catch((err) =>
        setError(err instanceof ApiError ? err.message : 'Could not load the history.'),
      );
  }, [taskId]);

  if (error) {
    return (
      <p className="muted" style={{ fontSize: 13, margin: 0 }}>
        {error}
      </p>
    );
  }
  if (!data) return <p className="muted">Loading…</p>;

  return (
    <>
      <div className="summary-boxes">
        <div className="summary-box">
          <div className="sb-value">{formatHours(data.bookedHours)}h</div>
          <div className="sb-label">Time booked</div>
        </div>
        <div className="summary-box">
          <div className="sb-value">{data.entries.length}</div>
          <div className="sb-label">Changes</div>
        </div>
      </div>

      {data.timeLogs.length > 0 && (
        <>
          <div className="section-label">Who worked on it</div>
          {data.timeLogs.map((t) => (
            <div key={t.id} className="list-row">
              <Icon name="clock" size={15} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="cell-main">{t.userName}</div>
                <div className="cell-sub">
                  {formatDate(t.date)}
                  {t.description ? ` · ${t.description}` : ''}
                </div>
              </div>
              <strong style={{ whiteSpace: 'nowrap' }}>{formatHours(t.hours)}h</strong>
            </div>
          ))}
        </>
      )}

      <div className="section-label">History</div>
      {data.entries.length === 0 ? (
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          Nothing has changed since it was created.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {data.entries.map((e) => {
            const meta = ACTION_META[e.action] ?? { icon: 'clock' as IconName, verb: 'changed it' };
            return (
              <div
                key={e.id}
                className="row"
                style={{ gap: 12, flexWrap: 'nowrap', alignItems: 'flex-start' }}
              >
                <div className="tl-icon">
                  <Icon name={meta.icon} size={14} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5 }}>
                    <strong>{e.userName}</strong> {meta.verb}
                    {/* The number people actually ask about: how long it sat
                        where it was before this moved it. */}
                    {e.heldMs !== null && (
                      <span className="mini-chip mc-neutral" style={{ marginLeft: 8 }}>
                        held {duration(e.heldMs)}
                      </span>
                    )}
                  </div>
                  {e.changes.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '3px 16px',
                        margin: '3px 0 1px',
                      }}
                    >
                      {e.changes.map((c) => (
                        <span key={c.field} className="muted" style={{ fontSize: 12 }}>
                          {FIELD_LABEL[c.field] ?? c.field}:{' '}
                          {c.from !== null && (
                            <>
                              <s style={{ opacity: 0.75 }}>
                                {showValue(c.field, c.from)}
                              </s>
                              {' → '}
                            </>
                          )}
                          <span style={{ color: 'var(--ink)', fontWeight: 500 }}>
                            {showValue(c.field, c.to)}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="muted" style={{ fontSize: 12 }}>
                    {formatRelativeDateTime(e.createdAt)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
