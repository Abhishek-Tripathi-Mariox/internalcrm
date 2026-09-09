import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DepartmentDto, Priority, ProjectDto, TaskDto } from '../../../types/src/index';
import { priorityLabel } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { useTaskOptions } from '../taskOptions';
import { Drawer } from '../components/Drawer';
import { useToast } from '../components/Toast';
import { Icon } from '../icons';

const MAX_SIZE = 10 * 1024 * 1024;

interface StagedAttachment {
  key: number;
  name: string;
  url: string;
  size: number;
  note: string;
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/**
 * "Add Bug" drawer. A bug is a task with status BUG — project + milestone
 * required, assignee from the milestone team. Multiple screenshots/docs can
 * be staged, each with its own note; they upload one-by-one after the bug is
 * created. With a `project` prop the project is fixed (project-detail view);
 * without it the reporter picks department (CEO) and project.
 */
export function BugDrawer({
  open,
  onClose,
  onCreated,
  project,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (task: TaskDto) => void;
  project?: ProjectDto;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { options: taskOptions } = useTaskOptions();
  const isCeo = user?.role === 'SUPER_ADMIN';
  const nextKey = useRef(1);
  const fileRef = useRef<HTMLInputElement>(null);

  const [departments, setDepartments] = useState<DepartmentDto[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [form, setForm] = useState({
    departmentId: '',
    projectId: '',
    milestoneId: '',
    assigneeId: '',
    title: '',
    description: '',
    priority: 'HIGH' as Priority,
    dueDate: '',
  });
  const [attachments, setAttachments] = useState<StagedAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({
      departmentId: project
        ? project.department.id
        : isCeo
          ? ''
          : (user?.department?.id ?? ''),
      projectId: project?.id ?? '',
      milestoneId: '',
      assigneeId: '',
      title: '',
      description: '',
      priority: 'HIGH',
      dueDate: '',
    });
    setAttachments([]);
    setError(null);
    if (!project && isCeo) {
      api
        .get<{ items: DepartmentDto[] }>('/departments')
        .then((r) => setDepartments(r.items))
        .catch(() => setDepartments([]));
      setProjects([]);
    } else if (!project) {
      // A team lead cannot browse every project in the company — that list is
      // a manager's. Theirs are the ones they run, which is the set a bug
      // raised from the board could belong to anyway.
      const path =
        user?.role === 'TEAM_LEAD' ? '/my/projects?page=1&pageSize=100' : '/projects';
      api
        .get<{ items: ProjectDto[] }>(path)
        .then((r) => setProjects(r.items))
        .catch(() => setProjects([]));
    }
  }, [open, project, isCeo, user?.department?.id]);

  // CEO free mode: projects follow the chosen department.
  useEffect(() => {
    if (!open || project || !isCeo) return;
    if (!form.departmentId) {
      setProjects([]);
      return;
    }
    api
      .get<{ items: ProjectDto[] }>(`/projects?departmentId=${form.departmentId}`)
      .then((r) => setProjects(r.items))
      .catch(() => setProjects([]));
    setForm((f) => ({ ...f, projectId: '', milestoneId: '', assigneeId: '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, form.departmentId, isCeo, project]);

  const selectedProject = project ?? projects.find((p) => p.id === form.projectId);
  const milestones = selectedProject?.milestones ?? [];
  const selectedMilestone = milestones.find((m) => m.id === form.milestoneId);
  const assigneeOptions = selectedMilestone
    ? selectedMilestone.allocations.map((a) => ({ id: a.userId, name: a.userName }))
    : [];

  const stageFile = (file: File) => {
    if (file.size > MAX_SIZE) {
      setError('Attachment is too large — the limit is 10 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setAttachments((rows) => [
        ...rows,
        {
          key: nextKey.current++,
          name: file.name,
          url: String(reader.result ?? ''),
          size: file.size,
          note: '',
        },
      ]);
      setError(null);
    };
    reader.onerror = () => setError('Could not read the file.');
    reader.readAsDataURL(file);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const created = await api.post<{ item: TaskDto }>('/tasks', {
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        status: 'BUG',
        priority: form.priority,
        departmentId: selectedProject?.department.id ?? (form.departmentId || undefined),
        projectId: form.projectId,
        milestoneId: form.milestoneId,
        assigneeId: form.assigneeId || undefined,
        allocatedHours: 0,
        dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : undefined,
      });
      // Attachments go up one-by-one (each request stays within body limits).
      // Rows without a file become note-only entries; empty ones are skipped.
      let finalTask = created.item;
      for (const a of attachments) {
        if (!a.url && !a.note.trim()) continue;
        const res = await api.post<{ item: TaskDto }>(
          `/tasks/${created.item.id}/attachments`,
          a.url
            ? { name: a.name, url: a.url, note: a.note.trim() || undefined, size: a.size }
            : { note: a.note.trim() },
        );
        finalTask = res.item;
      }
      toast('success', `Bug "${finalTask.title}" reported.`);
      onCreated(finalTask);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the bug.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      title="Report Bug"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="bug-form" className="btn btn-primary" disabled={saving}>
            {saving ? 'Reporting…' : 'Add Bug'}
          </button>
        </>
      }
    >
      <form id="bug-form" onSubmit={submit}>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="field">
          <label htmlFor="bug-title">Bug title</label>
          <input
            id="bug-title"
            className="input"
            required
            minLength={2}
            placeholder="e.g. Login button unresponsive on mobile"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="bug-desc">Description</label>
          <textarea
            id="bug-desc"
            className="textarea"
            rows={3}
            placeholder="Steps to reproduce, expected vs actual…"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </div>

        {project ? (
          <div className="field">
            <label>Project</label>
            <input className="input" value={project.name} disabled />
          </div>
        ) : (
          <div className="form-grid-2">
            {isCeo && (
              <div className="field">
                <label htmlFor="bug-dept">Department</label>
                <select
                  id="bug-dept"
                  className="select"
                  required
                  value={form.departmentId}
                  onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                >
                  <option value="" disabled>
                    Select…
                  </option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="bug-project">Project</label>
              <select
                id="bug-project"
                className="select"
                required
                value={form.projectId}
                onChange={(e) =>
                  setForm({ ...form, projectId: e.target.value, milestoneId: '', assigneeId: '' })
                }
              >
                <option value="" disabled>
                  Select…
                </option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="bug-milestone">Milestone</label>
            <select
              id="bug-milestone"
              className="select"
              required
              value={form.milestoneId}
              onChange={(e) => setForm({ ...form, milestoneId: e.target.value, assigneeId: '' })}
            >
              <option value="" disabled>
                Select…
              </option>
              {milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="bug-assignee">Assignee</label>
            <select
              id="bug-assignee"
              className="select"
              value={form.assigneeId}
              onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
            >
              <option value="">Unassigned</option>
              {assigneeOptions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label htmlFor="bug-priority">Priority</label>
            <select
              id="bug-priority"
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
          <div className="field">
            <label htmlFor="bug-due">Fix by (optional)</label>
            <input
              id="bug-due"
              className="input"
              type="date"
              value={form.dueDate}
              onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
            />
          </div>
        </div>

        <div className="field">
          <label>Attachments (screenshots, logs, docs)</label>
          {attachments.map((a) => (
            <div
              key={a.key}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '8px 10px',
                marginBottom: 6,
              }}
            >
              <div className="row spread" style={{ gap: 8 }}>
                <span className="row" style={{ gap: 6, minWidth: 0, flexWrap: 'nowrap', fontSize: 13 }}>
                  <Icon name={a.url ? 'file' : 'chat'} size={14} />
                  <span
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {a.url ? a.name : 'Note'}
                  </span>
                </span>
                <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                  {a.url && (
                    <span className="muted" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                      {fmtBytes(a.size)}
                    </span>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${a.name}`}
                    onClick={() =>
                      setAttachments((rows) => rows.filter((r) => r.key !== a.key))
                    }
                  >
                    <Icon name="close" size={14} />
                  </button>
                </span>
              </div>
              <input
                className="input"
                style={{ marginTop: 6 }}
                placeholder="What does this show? (note for this attachment)"
                value={a.note}
                onChange={(e) =>
                  setAttachments((rows) =>
                    rows.map((r) => (r.key === a.key ? { ...r, note: e.target.value } : r)),
                  )
                }
              />
            </div>
          ))}
          <span className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={() => fileRef.current?.click()}
              disabled={saving}
            >
              <Icon name="plus" size={15} /> Add attachment
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                setAttachments((rows) => [
                  ...rows,
                  { key: nextKey.current++, name: 'Note', url: '', size: 0, note: '' },
                ])
              }
              disabled={saving}
              title="Add a note without any file"
            >
              <Icon name="chat" size={15} /> Add note
            </button>
          </span>
          <input
            ref={fileRef}
            type="file"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) stageFile(f);
              e.target.value = '';
            }}
          />
          <span className="hint">Any type, max 10 MB each — add a note per file.</span>
        </div>
      </form>
    </Drawer>
  );
}
