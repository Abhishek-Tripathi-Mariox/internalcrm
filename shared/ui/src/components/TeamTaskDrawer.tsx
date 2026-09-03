import { useEffect, useState, type FormEvent } from 'react';
import type { ProjectDto, TaskDto, TaskOptionsDto } from '../../../types/src/index';
import { priorityLabel, taskStatusLabel } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { Drawer } from './Drawer';
import { useToast } from './Toast';
import { TaskHistory } from './TaskHistory';

const EMPTY = {
  title: '',
  description: '',
  projectId: '',
  milestoneId: '',
  assigneeId: '',
  allocatedHours: '',
  dueDate: '',
  dueDateReason: '',
  status: 'TODO',
  priority: 'MEDIUM',
};

/**
 * A team lead handing work to their own people.
 *
 * Creates through `/api/my/team/tasks` and edits through the same path with an
 * id — the lead's narrow door, while the manager task API stays closed to
 * them. Pass `task` to open in edit mode. The assignee list is
 * the chosen milestone's team, and `/my/projects` has already narrowed those
 * allocations to the lead's own reports, so the picker cannot offer anyone
 * outside the team. The server re-checks all of it.
 */
export function TeamTaskDrawer({
  open,
  onClose,
  onSaved,
  options,
  task = null,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (task: TaskDto) => void | Promise<void>;
  options: TaskOptionsDto;
  /** Provide to edit an existing task instead of creating a new one. */
  task?: TaskDto | null;
}) {
  const { toast } = useToast();
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Compared as days: the stored value carries a time, the input does not.
  const dueMoved =
    !!task && (form.dueDate || '') !== (task.dueDate?.slice(0, 10) ?? '');

  useEffect(() => {
    if (!open) return;
    setForm(
      task
        ? {
            title: task.title,
            description: task.description ?? '',
            projectId: task.projectId ?? '',
            milestoneId: task.milestoneId ?? '',
            assigneeId: task.assignee?.id ?? '',
            allocatedHours: task.allocatedHours > 0 ? String(task.allocatedHours) : '',
            dueDate: task.dueDate ? task.dueDate.slice(0, 10) : '',
            dueDateReason: '',
            status: task.status,
            priority: task.priority,
          }
        : EMPTY,
    );
    setError(null);
    api
      .get<{ items: ProjectDto[] }>('/my/projects')
      .then((r) => setProjects(r.items))
      .catch(() => setProjects([]));
  }, [open, task]);

  const selectedProject = projects.find((p) => p.id === form.projectId);
  const milestones = selectedProject?.milestones ?? [];
  const assigneeOptions =
    milestones.find((m) => m.id === form.milestoneId)?.allocations ?? [];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const payload = {
      title: form.title,
      projectId: form.projectId,
      milestoneId: form.milestoneId,
      allocatedHours: parseInt(form.allocatedHours, 10) || 0,
      status: form.status,
      priority: form.priority,
    };
    try {
      // Editing sends nulls to clear a field; creating omits them instead.
      const res = task
        ? await api.patch<{ item: TaskDto }>(`/my/team/tasks/${task.id}`, {
            ...payload,
            description: form.description || null,
            assigneeId: form.assigneeId || null,
            dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : null,
            dueDateReason: dueMoved ? form.dueDateReason.trim() : undefined,
          })
        : await api.post<{ item: TaskDto }>('/my/team/tasks', {
            ...payload,
            description: form.description || undefined,
            assigneeId: form.assigneeId || undefined,
            dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : undefined,
          });
      toast('success', `"${res.item.title}" ${task ? 'updated' : 'created'}.`);
      await onSaved(res.item);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the task.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={task ? 'Edit Task' : 'Add Task'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="team-task-form" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : task ? 'Save Changes' : 'Add Task'}
          </button>
        </>
      }
    >
      <form id="team-task-form" onSubmit={submit}>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="field">
          <label htmlFor="tt-title">Title</label>
          <input
            id="tt-title"
            className="input"
            required
            minLength={2}
            placeholder="e.g. Fix the checkout redirect"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="tt-desc">Description</label>
          <textarea
            id="tt-desc"
            className="textarea"
            rows={3}
            placeholder="Optional details"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="tt-project">Project</label>
            <select
              id="tt-project"
              className="select"
              required
              // Fixed once filed — see the manager form and the server rule.
              disabled={!!task}
              value={form.projectId}
              onChange={(e) =>
                setForm({ ...form, projectId: e.target.value, milestoneId: '', assigneeId: '' })
              }
            >
              <option value="" disabled>
                Select a project…
              </option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="tt-milestone">Milestone</label>
            <select
              id="tt-milestone"
              className="select"
              required
              disabled={!!task || !form.projectId}
              value={form.milestoneId}
              onChange={(e) => setForm({ ...form, milestoneId: e.target.value, assigneeId: '' })}
            >
              <option value="" disabled>
                {form.projectId ? 'Select a milestone…' : 'Pick a project first'}
              </option>
              {milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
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
          <label htmlFor="tt-assignee">Assignee</label>
          <select
            id="tt-assignee"
            className="select"
            disabled={!form.milestoneId}
            value={form.assigneeId}
            onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
          >
            <option value="">Unassigned</option>
            {assigneeOptions.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.userName}
              </option>
            ))}
          </select>
          <span className="hint">
            {form.milestoneId
              ? 'Only your team members allocated to this milestone can take it.'
              : 'Pick a milestone first.'}
          </span>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="tt-status">Status</label>
            <select
              id="tt-status"
              className="select"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
            >
              {options.statuses.map((st) => (
                <option key={st} value={st}>
                  {taskStatusLabel(st)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="tt-priority">Priority</label>
            <select
              id="tt-priority"
              className="select"
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value })}
            >
              {options.priorities.map((pr) => (
                <option key={pr} value={pr}>
                  {priorityLabel(pr)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="tt-hours">Allocated hours</label>
            <input
              id="tt-hours"
              className="input"
              type="number"
              min={0}
              placeholder="e.g. 8"
              value={form.allocatedHours}
              onChange={(e) => setForm({ ...form, allocatedHours: e.target.value })}
            />
            <span className="hint">Must fit the milestone and the assignee&apos;s share.</span>
          </div>
          <div className="field">
            <label htmlFor="tt-due">Due date</label>
            <input
              id="tt-due"
              className="input"
              type="date"
              value={form.dueDate}
              onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
            />
          </div>
        </div>
        {/* A deadline that slips without a stated reason is the one nobody can
            account for later. Asked for only when it actually moves. */}
        {dueMoved && (
          <div className="field">
            <label htmlFor="tt-due-why">Why is the due date changing?</label>
            <input
              id="tt-due-why"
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
      </form>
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
  );
}
