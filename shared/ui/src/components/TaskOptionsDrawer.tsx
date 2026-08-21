import { useState } from 'react';
import {
  ALL_TASK_STATUSES,
  PRIORITY_ORDER,
  type TaskOptionsDto,
} from '../../../types/src/index';
import { priorityLabel, taskStatusLabel } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { Drawer } from './Drawer';
import { useToast } from './Toast';
import { Icon } from '../icons';

/**
 * Manage the team's task vocabulary — statuses and priorities.
 *
 * Built-in values are constants with no row behind them, so they are shown as
 * plain tags and can never be renamed or removed. Team-added ones can, with
 * two server-side rules: a rename carries every task across, and a value still
 * in use cannot be deleted.
 *
 * Open to the CEO, managers and team leads; the server enforces the same.
 */
export function TaskOptionsDrawer({
  open,
  onClose,
  options,
  onOptionsChanged,
  onTasksChanged,
}: {
  open: boolean;
  onClose: () => void;
  options: TaskOptionsDto;
  onOptionsChanged: (next: TaskOptionsDto) => void;
  /** Called after a rename, which moves the tasks sitting on the old value. */
  onTasksChanged?: () => void | Promise<void>;
}) {
  const { toast } = useToast();
  const [newStatus, setNewStatus] = useState('');
  const [newPriority, setNewPriority] = useState('');
  const [busy, setBusy] = useState<null | 'STATUS' | 'PRIORITY'>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);

  const add = async (kind: 'STATUS' | 'PRIORITY', value: string) => {
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      setError('Give it at least two characters.');
      return;
    }
    setError(null);
    setBusy(kind);
    try {
      onOptionsChanged(
        await api.post<TaskOptionsDto>('/task-options', { kind, value: trimmed }),
      );
      if (kind === 'STATUS') setNewStatus('');
      else setNewPriority('');
      toast('success', `${kind === 'STATUS' ? 'Status' : 'Priority'} "${trimmed}" added.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add the option.');
    } finally {
      setBusy(null);
    }
  };

  const rename = async () => {
    if (!editing || editing.value.trim().length < 2) return;
    setError(null);
    setRowBusyId(editing.id);
    try {
      onOptionsChanged(
        await api.patch<TaskOptionsDto>(`/task-options/${editing.id}`, {
          value: editing.value.trim(),
        }),
      );
      await onTasksChanged?.();
      setEditing(null);
      toast('success', 'Renamed.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not rename.');
    } finally {
      setRowBusyId(null);
    }
  };

  const remove = async (id: string, value: string) => {
    setError(null);
    setRowBusyId(id);
    try {
      onOptionsChanged(await api.delete<TaskOptionsDto>(`/task-options/${id}`));
      toast('success', `"${value}" removed.`);
    } catch (err) {
      // Refused while tasks still sit on it — the message says how many.
      setError(err instanceof ApiError ? err.message : 'Could not remove.');
    } finally {
      setRowBusyId(null);
    }
  };

  const customRows = (kind: 'STATUS' | 'PRIORITY') => {
    const rows = options.custom.filter((o) => o.kind === kind);
    if (rows.length === 0) {
      return (
        <p className="muted" style={{ fontSize: 12.5, margin: '0 0 10px' }}>
          Nothing added yet — the list above is what ships with the product.
        </p>
      );
    }
    return rows.map((o) =>
      editing?.id === o.id ? (
        <div key={o.id} className="row" style={{ gap: 8, marginBottom: 6, flexWrap: 'nowrap' }}>
          <input
            className="input"
            style={{ flex: 1 }}
            autoFocus
            value={editing.value}
            onChange={(e) => setEditing({ id: o.id, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                rename();
              }
              if (e.key === 'Escape') setEditing(null);
            }}
            aria-label={`Rename ${o.value}`}
          />
          <button
            type="button"
            className="icon-btn"
            title="Save"
            disabled={rowBusyId === o.id}
            onClick={rename}
          >
            <Icon name="check" size={16} />
          </button>
          <button type="button" className="icon-btn" title="Cancel" onClick={() => setEditing(null)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      ) : (
        <div key={o.id} className="list-row" style={{ padding: '8px 0' }}>
          <span style={{ flex: 1, minWidth: 0 }}>{o.value}</span>
          <button
            type="button"
            className="icon-btn"
            title="Rename"
            aria-label={`Rename ${o.value}`}
            disabled={rowBusyId === o.id}
            onClick={() => setEditing({ id: o.id, value: o.value })}
          >
            <Icon name="edit" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Remove"
            aria-label={`Remove ${o.value}`}
            disabled={rowBusyId === o.id}
            onClick={() => remove(o.id, o.value)}
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
      ),
    );
  };

  return (
    <Drawer
      open={open}
      title="Task Options"
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <p className="muted" style={{ margin: '0 0 16px', fontSize: 13.5 }}>
        Add the statuses and priorities your team actually uses. A new status becomes a board
        column straight away; a new priority joins every task form.
      </p>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}

      <div className="section-label">Statuses</div>
      <span className="hint" style={{ marginBottom: 6 }}>
        Built-in — always available:
      </span>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {ALL_TASK_STATUSES.map((s) => (
          <span key={s} className="tag">
            {taskStatusLabel(s)}
          </span>
        ))}
      </div>
      <span className="hint" style={{ marginBottom: 6 }}>
        Added by your team — rename or remove:
      </span>
      {customRows('STATUS')}
      <div className="row" style={{ gap: 8, flexWrap: 'nowrap', marginTop: 8 }}>
        <input
          className="input"
          style={{ flex: 1 }}
          placeholder="e.g. Blocked"
          value={newStatus}
          onChange={(e) => setNewStatus(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add('STATUS', newStatus);
            }
          }}
          aria-label="New status"
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy !== null || newStatus.trim().length < 2}
          onClick={() => add('STATUS', newStatus)}
        >
          {busy === 'STATUS' ? 'Adding…' : 'Add Status'}
        </button>
      </div>
      <span className="hint" style={{ marginTop: 6 }}>
        New statuses sit before Done on the board, and count as work in progress for
        milestone and project auto-status.
      </span>

      <div className="divider" />

      <div className="section-label">Priorities</div>
      <span className="hint" style={{ marginBottom: 6 }}>
        Built-in — always available:
      </span>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {PRIORITY_ORDER.map((pr) => (
          <span key={pr} className="tag">
            {priorityLabel(pr)}
          </span>
        ))}
      </div>
      <span className="hint" style={{ marginBottom: 6 }}>
        Added by your team — rename or remove:
      </span>
      {customRows('PRIORITY')}
      <div className="row" style={{ gap: 8, flexWrap: 'nowrap', marginTop: 8 }}>
        <input
          className="input"
          style={{ flex: 1 }}
          placeholder="e.g. Nice to have"
          value={newPriority}
          onChange={(e) => setNewPriority(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add('PRIORITY', newPriority);
            }
          }}
          aria-label="New priority"
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy !== null || newPriority.trim().length < 2}
          onClick={() => add('PRIORITY', newPriority)}
        >
          {busy === 'PRIORITY' ? 'Adding…' : 'Add Priority'}
        </button>
      </div>
      <span className="hint" style={{ marginTop: 6 }}>
        Custom priorities sort below Low. Built-in values are fixed; your own can be renamed
        any time — tasks move with the name — and removed once nothing uses them.
      </span>
    </Drawer>
  );
}
