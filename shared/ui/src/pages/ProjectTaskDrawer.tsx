import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ALL_TASK_STATUSES,
  type Priority,
  type ProjectDto,
  type TaskDto,
  type TaskStatus,
} from '../../../types/src/index';
import { formatDate, priorityLabel, taskStatusLabel } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Drawer } from '../components/Drawer';
import { useTaskOptions } from '../taskOptions';
import { TaskAttachmentsSection } from '../components/TaskAttachmentsSection';
import { TaskStatusChip } from '../components/chips';
import { useToast } from '../components/Toast';
import { Icon } from '../icons';
import { TaskHistory } from '../components/TaskHistory';

function isOverdue(t: TaskDto): boolean {
  return !!t.dueDate && t.status !== 'DONE' && new Date(t.dueDate).getTime() < Date.now();
}

/**
 * Add/view/edit drawer for a task inside the project-detail view (kanban
 * card, bug row, active-task row, or the "Add Task" button). The project is
 * fixed; milestones come from this project and assignees from the selected
 * milestone's team. `creating` opens it in add mode (task must be null).
 */
export function ProjectTaskDrawer({
  project,
  projectTasks,
  task,
  creating = false,
  onClose,
  onSaved,
  onCreated,
  onDeleted,
}: {
  project: ProjectDto;
  /** All tasks of this project, used for milestone-hours validation. */
  projectTasks: TaskDto[];
  task: TaskDto | null;
  creating?: boolean;
  onClose: () => void;
  onSaved: (task: TaskDto) => void;
  onCreated?: (task: TaskDto) => void;
  onDeleted: (taskId: string) => void;
}) {
  const { toast } = useToast();
  const { options: taskOptions } = useTaskOptions();
  const [form, setForm] = useState({
    title: '',
    description: '',
    status: 'TODO' as string,
    priority: 'MEDIUM' as string,
    milestoneId: '',
    assigneeId: '',
    allocatedHours: '',
    dueDate: '',
    dueDateReason: '',
  });
  const [error, setError] = useState<string | null>(null);

  // Compared as days: the stored value carries a time, the input does not.
  const dueMoved =
    !!task &&
    (form.dueDate || '') !== (task.dueDate?.slice(0, 10) ?? '');
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!task) return;
    setForm({
      title: task.title,
      description: task.description ?? '',
      status: task.status,
      priority: task.priority,
      milestoneId: task.milestoneId ?? '',
      assigneeId: task.assignee?.id ?? '',
      allocatedHours: task.allocatedHours > 0 ? String(task.allocatedHours) : '',
      dueDate: task.dueDate ? task.dueDate.slice(0, 10) : '',
      dueDateReason: '',
    });
    setError(null);
    setConfirmingDelete(false);
  }, [task]);

  // Add mode: fresh form, preselecting the current (first open) milestone.
  useEffect(() => {
    if (!creating || task) return;
    const current =
      project.milestones.find((m) => m.status !== 'COMPLETED') ?? project.milestones[0];
    setForm({
      title: '',
      description: '',
      status: 'TODO',
      priority: 'MEDIUM',
      milestoneId: current?.id ?? '',
      assigneeId: '',
      allocatedHours: '',
      dueDate: '',
      dueDateReason: '',
    });
    setError(null);
    setConfirmingDelete(false);
  }, [creating, task, project]);

  const selectedMilestone = project.milestones.find((m) => m.id === form.milestoneId);
  const assigneeOptions = useMemo(() => {
    const base = selectedMilestone
      ? selectedMilestone.allocations.map((a) => ({ id: a.userId, name: a.userName }))
      : project.members.map((m) => ({ id: m.id, name: m.name }));
    // Keep the current assignee selectable even if they are not on the
    // milestone team (older data); the backend still validates on save.
    if (task?.assignee && !base.some((o) => o.id === task.assignee!.id)) {
      base.push({ id: task.assignee.id, name: task.assignee.name });
    }
    return base;
  }, [selectedMilestone, project.members, task]);

  // Allocated hours must fit the flow: milestone hours minus other tasks,
  // and the assignee's milestone allocation minus their other tasks.
  const enteredHours = parseInt(form.allocatedHours, 10) || 0;
  const hoursInfo = (() => {
    if (!selectedMilestone) {
      return { issue: null as string | null, hint: null as string | null };
    }
    const others = projectTasks.filter(
      (t) => t.milestoneId === selectedMilestone.id && t.id !== task?.id,
    );
    const used = others.reduce((s, t) => s + t.allocatedHours, 0);
    const available = Math.max(0, selectedMilestone.hours - used);
    if (enteredHours > available) {
      return {
        issue: `Hours limit exceeded — only ${available}h of ${selectedMilestone.hours}h remain in this milestone (${used}h used by other tasks).`,
        hint: null,
      };
    }
    if (form.assigneeId) {
      const alloc = selectedMilestone.allocations.find((a) => a.userId === form.assigneeId);
      if (alloc) {
        const memberUsed = others
          .filter((t) => t.assignee?.id === form.assigneeId)
          .reduce((s, t) => s + t.allocatedHours, 0);
        const memberAvailable = Math.max(0, alloc.hours - memberUsed);
        if (enteredHours > memberAvailable) {
          return {
            issue: `Hours limit exceeded — ${alloc.userName} has only ${memberAvailable}h of ${alloc.hours}h left in this milestone.`,
            hint: null,
          };
        }
        return {
          issue: null,
          hint: `${memberAvailable}h available for this assignee (${available}h in the milestone).`,
        };
      }
    }
    return { issue: null, hint: `${available}h available in this milestone.` };
  })();

  if (!task && !creating) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      if (task) {
        const res = await api.patch<{ item: TaskDto }>(`/tasks/${task.id}`, {
          title: form.title,
          description: form.description || null,
          status: form.status,
          priority: form.priority,
          ...(form.milestoneId ? { milestoneId: form.milestoneId } : {}),
          assigneeId: form.assigneeId || null,
          allocatedHours: parseInt(form.allocatedHours, 10) || 0,
          dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : null,
          dueDateReason: dueMoved ? form.dueDateReason.trim() : undefined,
        });
        toast('success', `"${res.item.title}" updated.`);
        onSaved(res.item);
      } else {
        const res = await api.post<{ item: TaskDto }>('/tasks', {
          title: form.title,
          description: form.description || undefined,
          status: form.status,
          priority: form.priority,
          departmentId: project.department.id,
          projectId: project.id,
          milestoneId: form.milestoneId,
          assigneeId: form.assigneeId || undefined,
          allocatedHours: parseInt(form.allocatedHours, 10) || 0,
          dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : undefined,
        });
        toast('success', `"${res.item.title}" added to ${project.name}.`);
        (onCreated ?? onSaved)(res.item);
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the task.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!task) return;
    setDeleting(true);
    try {
      await api.delete(`/tasks/${task.id}`);
      toast('success', `"${task.title}" deleted.`);
      setConfirmingDelete(false);
      onDeleted(task.id);
      onClose();
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Delete failed.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Drawer
        open={!!task || creating}
        title={task ? 'Task Details' : 'Add Task'}
        onClose={onClose}
        footer={
          <>
            {task && (
              <button
                type="button"
                className="btn btn-danger"
                style={{ marginRight: 'auto' }}
                onClick={() => setConfirmingDelete(true)}
                disabled={saving || deleting}
              >
                Delete
              </button>
            )}
            <button type="button" className="btn" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button
              type="submit"
              form="project-task-form"
              className="btn btn-primary"
              disabled={saving || !!hoursInfo.issue}
            >
              {saving ? 'Saving…' : task ? 'Save' : 'Add Task'}
            </button>
          </>
        }
      >
        <form id="project-task-form" onSubmit={submit}>
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}

          {task && (
            <div className="row spread" style={{ marginBottom: 16 }}>
              <TaskStatusChip status={task.status} />
              {task.dueDate && (
                <span className={`deadline-cell${isOverdue(task) ? ' overdue' : ''}`}>
                  <Icon name={isOverdue(task) ? 'warning' : 'calendar'} size={13} />
                  {formatDate(task.dueDate)}
                </span>
              )}
            </div>
          )}

          <div className="field">
            <label htmlFor="pt-title">Title</label>
            <input
              id="pt-title"
              className="input"
              required
              minLength={2}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="pt-desc">Description</label>
            <textarea
              id="pt-desc"
              className="textarea"
              rows={3}
              placeholder="Optional details"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="pt-status">Status</label>
              <select
                id="pt-status"
                className="select"
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as TaskStatus })}
              >
                {taskOptions.statuses.map((s) => (
                  <option key={s} value={s}>
                    {taskStatusLabel(s)}
                  </option>
                ))}
              </select>
              <span className="hint">"Bug" moves it to the Bugs tab.</span>
            </div>
            <div className="field">
              <label htmlFor="pt-priority">Priority</label>
              <select
                id="pt-priority"
                className="select"
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value as Priority })}
              >
                {taskOptions.priorities.map((pr) => (
                  <option key={pr} value={pr}>
                    {priorityLabel(pr)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label>Project</label>
            <input className="input" value={project.name} disabled />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="pt-milestone">Milestone</label>
              <select
                id="pt-milestone"
                className="select"
                required={!task || !!task.milestoneId}
                // Fixed once filed — the hours were budgeted against this
                // milestone. The server refuses a move too.
                disabled={!!task}
                value={form.milestoneId}
                onChange={(e) =>
                  setForm({ ...form, milestoneId: e.target.value, assigneeId: '' })
                }
              >
                {task && !task.milestoneId && <option value="">No milestone</option>}
                {!task && !form.milestoneId && (
                  <option value="" disabled>
                    Select a milestone…
                  </option>
                )}
                {project.milestones.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            {task?.createdBy && (
              <div className="field">
                <label>Created by</label>
                {/* Never editable: the assignee changes hands, who asked
                    for the work does not. */}
                <input className="input" value={task.createdBy.name} disabled />
              </div>
            )}
            <div className="field">
              <label htmlFor="pt-assignee">Assignee</label>
              <select
                id="pt-assignee"
                className="select"
                value={form.assigneeId}
                onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
              >
                <option value="">Unassigned</option>
                {assigneeOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              {form.milestoneId && (
                <span className="hint">Only members of the milestone team can be assigned.</span>
              )}
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="pt-hours">Allocated hours</label>
              <input
                id="pt-hours"
                className="input"
                type="number"
                min={0}
                placeholder="e.g. 8"
                value={form.allocatedHours}
                onChange={(e) => setForm({ ...form, allocatedHours: e.target.value })}
              />
              {hoursInfo.hint && <span className="hint">{hoursInfo.hint}</span>}
            </div>
            <div className="field">
              <label htmlFor="pt-due">Due date</label>
              <input
                id="pt-due"
                className="input"
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
              />
            </div>
          </div>
          {/* A deadline that slips without a stated reason is the one nobody
              can account for later. Asked for only when it actually moves. */}
          {dueMoved && (
            <div className="field">
              <label htmlFor="td-due-why">Why is the due date changing?</label>
              <input
                id="td-due-why"
                className="input"
                required
                minLength={3}
                maxLength={300}
                placeholder="e.g. client pushed the review by a week"
                value={form.dueDateReason}
                onChange={(e) => setForm({ ...form, dueDateReason: e.target.value })}
              />
              <span className="hint">It is recorded in the task's history.</span>
            </div>
          )}
          {hoursInfo.issue && (
            <div className="limit-msg" role="alert">
              <Icon name="warning" size={14} /> {hoursInfo.issue}
            </div>
          )}
        </form>
        {task && <TaskAttachmentsSection task={task} onUpdated={onSaved} />}
        {/* Last, after the details: history is what you scroll to,
            not what you land on. Only an existing task has one. */}
        {task && (
          <>
            <div className="divider" />
            <div className="field">
              <label>Activity</label>
              <TaskHistory taskId={task.id} />
            </div>
          </>
        )}
      </Drawer>

      <ConfirmDialog
        open={confirmingDelete}
        title={`Delete "${task?.title ?? ''}"?`}
        message="This permanently removes the task. This action cannot be undone."
        confirmLabel="Delete"
        danger
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setConfirmingDelete(false)}
      />
    </>
  );
}
