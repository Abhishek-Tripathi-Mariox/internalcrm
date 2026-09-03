import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ALL_TASK_STATUSES,
  PRIORITY_ORDER,
  crApprovedHours,
  priorityRank,
  type MilestoneDto,
  type Paginated,
  type ProjectActivityDto,
  type ProjectTimeDto,
  type ProjectDocumentDto,
  type ProjectDto,
  type ProjectStatus,
  type TaskDto,
  type TaskStatus,
} from '../../../types/src/index';
import {
  firstName,
  formatDate,
  formatHours,
  formatINR,
  formatRelativeDateTime,
  initials,
  milestoneLabel,
  taskStatusLabel,
} from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { useAuth, usePortal } from '../auth';
import { Avatar } from '../components/Avatar';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Drawer } from '../components/Drawer';
import { FilePreview } from '../components/FilePreview';
import { useTaskOptions } from '../taskOptions';
import { KanbanBoard } from '../components/KanbanBoard';
import { Pagination, usePagination } from '../components/Pagination';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { PriorityChip, TaskStatusChip } from '../components/chips';
import { useToast } from '../components/Toast';
import { Icon, type IconName } from '../icons';
import { BugDrawer } from './BugDrawer';
import { ChangeRequestDrawer } from './ChangeRequestDrawer';
import { EditProjectDrawer } from './EditProjectDrawer';
import { ProjectTaskDrawer } from './ProjectTaskDrawer';

const DAY = 24 * 60 * 60 * 1000;

type Tab =
  | 'overview'
  | 'milestones'
  | 'tasks'
  | 'bugs'
  | 'team'
  | 'documents'
  | 'activity'
  | 'time';

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** Icon + verb per audit action for the Activity tab. */
const ACTIVITY_META: Record<string, { icon: IconName; verb: string }> = {
  CREATE: { icon: 'plus', verb: 'created' },
  UPDATE: { icon: 'edit', verb: 'updated' },
  DELETE: { icon: 'trash', verb: 'deleted' },
  PROJECT_ASSIGN: { icon: 'users', verb: 'assigned the team on' },
  TASK_ASSIGN: { icon: 'user', verb: 'assigned' },
};

const ACTIVITY_ENTITY_LABEL: Record<string, string> = {
  Project: 'the project',
  Task: 'task',
  Milestone: 'milestone',
  ChangeRequest: 'change request',
  ProjectDocument: 'document',
};

const ACTIVITY_FIELD_LABEL: Record<string, string> = {
  title: 'Title',
  status: 'Status',
  priority: 'Priority',
  project: 'Project',
  milestone: 'Milestone',
  assignee: 'Assignee',
  allocatedHours: 'Allocated hours',
  dueDate: 'Due date',
  name: 'Name',
  client: 'Client',
  techStack: 'Tech stack',
  totalHours: 'Total hours',
  deadline: 'Deadline',
  manager: 'Manager',
  changeType: 'Type',
  additionalHours: 'Additional hours',
  additionalPrice: 'Additional price',
  size: 'Size',
};

/** ISO dates → formatted, SCREAMING_CASE → Title Case, sizes → KB/MB. */
function prettyActivityValue(field: string, v: string | null): string {
  if (v === null) return '—';
  if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return formatDate(v);
  if (/^[A-Z][A-Z_]*$/.test(v)) {
    return v
      .toLowerCase()
      .split('_')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }
  if (field === 'size') {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return formatBytes(n);
  }
  return v;
}


const MILESTONE_LABEL: Record<string, string> = {
  NOT_STARTED: 'Not started',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
};

const CHANGE_TYPE_LABEL: Record<string, string> = {
  SCOPE: 'Scope Change',
  PRICING: 'Pricing Change',
  REQUIREMENT: 'Requirement Change',
  OTHER: 'Other',
};

function taskOverdue(t: TaskDto): boolean {
  return !!t.dueDate && t.status !== 'DONE' && new Date(t.dueDate).getTime() < Date.now();
}

/** "Most active first" ordering when picking a member's current work. */
const ACTIVITY_ORDER: string[] = ['BUG', 'IN_PROGRESS', 'REVIEW', 'QA', 'TODO'];

const TASK_MINI_CHIP: Record<string, { cls: string; label: string }> = {
  TODO: { cls: 'mc-neutral', label: 'To Do' },
  IN_PROGRESS: { cls: 'mc-accent', label: 'In Progress' },
  REVIEW: { cls: 'mc-warn', label: 'Review' },
  QA: { cls: 'mc-indigo', label: 'QA' },
  DONE: { cls: 'mc-good', label: 'Done' },
  BUG: { cls: 'mc-bad', label: 'Bug' },
};

interface WorkloadRowData {
  userId: string;
  name: string;
  title: string | null;
  allocated: number;
  delivered: number;
  currentTask: TaskDto | null;
  openCount: number;
  doneCount: number;
  hasOverdue: boolean;
}

/**
 * One member row, per the projectdetails reference: avatar, name + uppercase
 * role, delivered/allocated hours, thin progress bar, and the member's
 * current task with a mini status chip (solid red when overdue).
 */
function WorkloadRow({ row }: { row: WorkloadRowData }) {
  const pct = row.allocated > 0 ? Math.round((row.delivered / row.allocated) * 100) : 0;
  return (
    <div className="wl-item">
      <div className="wl-head">
        <div className="row" style={{ gap: 12, flexWrap: 'nowrap', minWidth: 0 }}>
          <div className="avatar sm">{initials(row.name)}</div>
          <div style={{ minWidth: 0 }}>
            <div className="wl-name">{row.name}</div>
            <div className="wl-role">{row.title ?? 'Team member'}</div>
          </div>
        </div>
        <span className={`wl-hours${row.hasOverdue ? ' over' : ''}`}>
          {row.delivered}h / {row.allocated}h
        </span>
      </div>
      <div className={`wl-bar wl-indent${row.hasOverdue ? ' over' : ''}`}>
        <span style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <div className="wl-indent">
        <div className="wl-label">Current Work:</div>
        {row.currentTask ? (
          <div className="wl-task">
            <span className="t" style={row.hasOverdue ? { color: 'var(--bad)' } : undefined}>
              {row.currentTask.title}
            </span>
            <span
              className={`mini-chip ${
                row.hasOverdue ? 'mc-bad-solid' : TASK_MINI_CHIP[row.currentTask.status].cls
              }`}
            >
              {row.hasOverdue ? 'Overdue' : TASK_MINI_CHIP[row.currentTask.status].label}
            </span>
          </div>
        ) : (
          <div className="wl-task">
            <span className="t muted">
              {row.doneCount > 0 ? `All tasks done (${row.doneCount})` : 'No active work'}
            </span>
            {row.doneCount > 0 && <span className="mini-chip mc-good">Done</span>}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Project details screen (projectdetails reference): header with meta row,
 * progress band with the hours breakdown, tabs, milestone timeline, active
 * tasks, attention panel and team workload. CEO/manager only; the backend
 * enforces department scope on both endpoints used here.
 */
export function ProjectDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const { basePath } = usePortal();
  const { user } = useAuth();
  const navigate = useNavigate();
  // Deleting a project is the CEO's call — the route says so too.
  const canDelete = user?.role === 'SUPER_ADMIN';
  const [deletingProject, setDeletingProject] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const { toast } = useToast();

  const [project, setProject] = useState<ProjectDto | null>(null);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [savingStatus, setSavingStatus] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [crOpen, setCrOpen] = useState(false);
  const [taskDrawer, setTaskDrawer] = useState<TaskDto | null>(null);
  const [addingTask, setAddingTask] = useState(false);
  const [addingBug, setAddingBug] = useState(false);

  const [msBusy, setMsBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  // A file waiting on its heading. "scan_002.pdf" names nothing, so the
  // upload is not sent until somebody says what the document is.
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [docLabel, setDocLabel] = useState('');
  /** The document whose heading is being corrected, and the new wording. */
  const [renamingDoc, setRenamingDoc] = useState<ProjectDocumentDto | null>(null);
  const [renameLabel, setRenameLabel] = useState('');
  // The preview only needs a name, a url and a size; typing it as a whole
  // document forced callers to fabricate the rest.
  const [previewDoc, setPreviewDoc] = useState<{
    name: string;
    url: string;
    size: number;
  } | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<ProjectDocumentDto | null>(null);
  const [docBusy, setDocBusy] = useState(false);
  const [activity, setActivity] = useState<Paginated<ProjectActivityDto> | null>(null);
  const [activityPageNo, setActivityPageNo] = useState(1);
  const [time, setTime] = useState<ProjectTimeDto | null>(null);
  const [timePageNo, setTimePageNo] = useState(1);
  const fileRef = useRef<HTMLInputElement>(null);
  const { options: taskOptions, boardColumns } = useTaskOptions();

  const load = async () => {
    setError(null);
    try {
      const p = await api.get<{ item: ProjectDto }>(`/projects/${id}`);
      setProject(p.item);
      const t = await api.get<{ items: TaskDto[] }>(`/tasks?projectId=${id}`);
      setTasks(t.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load the project.');
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Activity is fetched fresh every time its tab opens.
  useEffect(() => {
    if (tab !== 'activity' || !id) return;
    setActivity(null);
    api
      .get<Paginated<ProjectActivityDto>>(
        `/projects/${id}/activity?page=${activityPageNo}&pageSize=20`,
      )
      .then(setActivity)
      .catch(() => setActivity({ items: [], page: 1, pageSize: 20, total: 0 }));
  }, [tab, id, activityPageNo]);

  // Same as activity: loaded when its tab opens, and again when the log pages.
  useEffect(() => {
    if (tab !== 'time' || !id) return;
    api
      .get<ProjectTimeDto>(`/projects/${id}/time?page=${timePageNo}&pageSize=20`)
      .then(setTime)
      .catch(() => setTime(null));
  }, [tab, id, timePageNo]);

  const uploadDocument = async (file: File, label: string) => {
    if (!project) return;
    if (file.size > 10 * 1024 * 1024) {
      toast('error', 'File is too large — the limit is 10 MB.');
      return;
    }
    setUploading(true);
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error('Could not read the file.'));
        reader.readAsDataURL(file);
      });
      const res = await api.post<{ item: ProjectDto }>(`/projects/${project.id}/documents`, {
        name: file.name,
        label,
        url,
        size: file.size,
      });
      setProject(res.item);
      toast('success', `"${file.name}" uploaded.`);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  /**
   * Fixes a heading without touching the file.
   *
   * The alternative was delete-and-upload, which loses who filed it and when —
   * for what is usually a typo.
   */
  const renameDocument = async () => {
    if (!project || !renamingDoc) return;
    const label = renameLabel.trim();
    if (label.length < 2) return;
    setUploading(true);
    try {
      const res = await api.patch<{ item: ProjectDto }>(
        `/projects/${project.id}/documents/${renamingDoc.id}`,
        { label },
      );
      setProject(res.item);
      setRenamingDoc(null);
      toast('success', 'Heading updated.');
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not rename that.');
    } finally {
      setUploading(false);
    }
  };

  const confirmDeleteProject = async () => {
    if (!project) return;
    setDeleteBusy(true);
    try {
      await api.delete(`/projects/${project.id}`);
      toast('success', `${project.code ?? project.name} deleted.`);
      navigate(`${basePath}/projects`);
    } catch (err) {
      // The server refuses when hours are booked or the deal is still won —
      // its message says which, so it is shown rather than replaced.
      toast('error', err instanceof ApiError ? err.message : 'Could not delete the project.');
      setDeletingProject(false);
    } finally {
      setDeleteBusy(false);
    }
  };

  const setMilestoneStatus = async (m: MilestoneDto, status: MilestoneDto['status']) => {
    if (!project) return;
    setMsBusy(m.id);
    try {
      const res = await api.patch<{ item: ProjectDto }>(
        `/projects/${project.id}/milestones/${m.id}`,
        { status },
      );
      setProject(res.item);
      toast(
        'success',
        status === 'COMPLETED'
          ? `"${m.name}" marked complete.`
          : status === 'IN_PROGRESS'
            ? `"${m.name}" started.`
            : `"${m.name}" moved back to Not started.`,
      );
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not update the milestone.');
    } finally {
      setMsBusy(null);
    }
  };

  const confirmDeleteDoc = async () => {
    if (!project || !deletingDoc) return;
    setDocBusy(true);
    try {
      const res = await api.delete<{ item: ProjectDto }>(
        `/projects/${project.id}/documents/${deletingDoc.id}`,
      );
      setProject(res.item);
      toast('success', 'Document deleted.');
      setDeletingDoc(null);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Delete failed.');
    } finally {
      setDocBusy(false);
    }
  };

  const derived = useMemo(() => {
    if (!project) return null;
    // Approved CR hours add on top of the base estimate.
    const crHours = crApprovedHours(project);
    const totalAll = project.totalHours + crHours;
    const pct = totalAll > 0 ? Math.round((project.usedHours / totalAll) * 100) : 0;
    const over = project.usedHours > totalAll;
    const allocated = project.milestones.reduce((s, m) => s + m.hours, 0);
    const unallocated = Math.max(0, totalAll - allocated);
    const remaining = Math.max(0, totalAll - project.usedHours);
    const overdueDays =
      project.deadline && project.status !== 'COMPLETED'
        ? Math.max(0, Math.ceil((Date.now() - new Date(project.deadline).getTime()) / DAY))
        : 0;
    const daysRemaining = project.deadline
      ? Math.ceil((new Date(project.deadline).getTime() - Date.now()) / DAY)
      : null;
    const currentMs = project.milestones.find((m) => m.status !== 'COMPLETED') ?? null;

    const attention: string[] = [];
    if (overdueDays > 0) attention.push(`Project is overdue by ${overdueDays} day${overdueDays === 1 ? '' : 's'}`);
    if (over) attention.push(`${project.usedHours - totalAll}h over the estimate`);
    const pendingCrs = project.changeRequests.filter((cr) => cr.status === 'PENDING').length;
    if (pendingCrs > 0) {
      attention.push(`${pendingCrs} change request${pendingCrs === 1 ? '' : 's'} awaiting review`);
    }
    if (unallocated > 0) attention.push(`${unallocated}h unallocated resources`);
    const overdueTasks = tasks.filter(taskOverdue);
    if (overdueTasks.length > 0) {
      attention.push(
        `${overdueTasks.length} task${overdueTasks.length === 1 ? ' is' : 's are'} overdue`,
      );
    }

    // Per-member workload: hours delivered (allocations in completed
    // milestones) vs total allocated, plus their current task.
    const workload = new Map<
      string,
      { name: string; title: string | null; allocated: number; delivered: number }
    >();
    for (const m of project.milestones) {
      for (const a of m.allocations) {
        const entry = workload.get(a.userId) ?? {
          name: a.userName,
          title: a.userTitle,
          allocated: 0,
          delivered: 0,
        };
        entry.allocated += a.hours;
        if (m.status === 'COMPLETED') entry.delivered += a.hours;
        workload.set(a.userId, entry);
      }
    }
    // Members assigned to the project but not allocated to a milestone.
    for (const member of project.members) {
      if (!workload.has(member.id)) {
        workload.set(member.id, {
          name: member.name,
          title: member.title,
          allocated: 0,
          delivered: 0,
        });
      }
    }
    const workloadRows: WorkloadRowData[] = [...workload.entries()].map(([userId, w]) => {
      const open = tasks.filter((t) => t.assignee?.id === userId && t.status !== 'DONE');
      open.sort((a, b) => {
        const ao = taskOverdue(a) ? 0 : 1;
        const bo = taskOverdue(b) ? 0 : 1;
        if (ao !== bo) return ao - bo;
        const s = ACTIVITY_ORDER.indexOf(a.status) - ACTIVITY_ORDER.indexOf(b.status);
        if (s !== 0) return s;
        const ad = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
        const bd = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
        return ad - bd;
      });
      const currentTask = open[0] ?? null;
      return {
        userId,
        ...w,
        currentTask,
        openCount: open.length,
        doneCount: tasks.filter((t) => t.assignee?.id === userId && t.status === 'DONE').length,
        hasOverdue: currentTask ? taskOverdue(currentTask) : false,
      };
    });

    return {
      pct,
      over,
      crHours,
      totalAll,
      allocated,
      unallocated,
      remaining,
      overdueDays,
      daysRemaining,
      currentMs,
      attention,
      workload: workloadRows,
    };
  }, [project, tasks]);

  const bugTasks = useMemo(
    () =>
      [...tasks.filter((t) => t.status === 'BUG')].sort(
        (a, b) => priorityRank(a.priority) - priorityRank(b.priority),
      ),
    [tasks],
  );

  // Paging state for the three long lists on this screen. Declared here —
  // above the early returns — so the hook order never changes between renders.
  const bugPage = usePagination(bugTasks, 10, tab);
  const docPage = usePagination(project?.documents ?? [], 10, tab);


  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!project || !derived) return <LoadingBlock />;

  const changeStatus = async (status: ProjectStatus) => {
    setSavingStatus(true);
    try {
      const res = await api.patch<{ item: ProjectDto }>(`/projects/${project.id}`, { status });
      setProject(res.item);
      toast('success', `Status updated to ${status.replace('_', ' ').toLowerCase()}.`);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not update the status.');
    } finally {
      setSavingStatus(false);
    }
  };

  // Task changes can auto-start a milestone — quietly re-pull the project so
  // milestone chips and "current milestone" stay accurate.
  const refreshProject = () => {
    api
      .get<{ item: ProjectDto }>(`/projects/${id}`)
      .then((r) => setProject(r.item))
      .catch(() => undefined);
  };

  const moveTask = async (task: TaskDto, status: string) => {
    const previous = task.status;
    // Optimistic move on the board; revert if the server rejects it.
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status } : t)));
    try {
      await api.patch(`/tasks/${task.id}`, { status });
      toast('success', `"${task.title}" moved to ${taskStatusLabel(status)}.`);
      refreshProject();
    } catch (err) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status: previous } : t)));
      toast('error', err instanceof ApiError ? err.message : 'Could not move the task.');
    }
  };

  const trackChip =
    project.status === 'COMPLETED' ? (
      <span className="status-chip status-good">Completed</span>
    ) : derived.overdueDays > 0 ? (
      <span className="status-chip status-bad">Overdue</span>
    ) : derived.over || project.status === 'AT_RISK' ? (
      <span className="status-chip status-bad">At Risk</span>
    ) : (
      <span className="status-chip status-accent">On Track</span>
    );

  const openTasks = tasks.filter((t) => t.status !== 'DONE' && t.status !== 'BUG');

  return (
    <>
      <Link className="back-link" to={`${basePath}/projects`}>
        <Icon name="chevron-left" size={15} /> Projects
      </Link>

      <div className="page-header" style={{ marginBottom: 8 }}>
        <div>
          <div className="row" style={{ gap: 12 }}>
            <h1>{project.name}</h1>
            <select
              className="select"
              style={{ width: 'auto' }}
              value={project.status}
              disabled={savingStatus}
              onChange={(e) => changeStatus(e.target.value as ProjectStatus)}
              aria-label="Project status"
            >
              <option value="PLANNING">Planning</option>
              <option value="ACTIVE">Active</option>
              <option value="ON_HOLD">On Hold</option>
              <option value="AT_RISK">At Risk</option>
              <option value="COMPLETED">Completed</option>
            </select>
          </div>
          <div className="meta-row">
            {project.clientName && (
              <span className="meta-item">
                <Icon name="building" size={15} /> {project.clientName}
              </span>
            )}
            <span className="meta-item">
              <Icon name="briefcase" size={15} /> {project.code ?? '—'}
            </span>
            {project.manager && (
              <span className="meta-item">
                <Icon name="user" size={15} /> PM: {project.manager.name}
              </span>
            )}
            {project.teamLead && (
              <span className="meta-item">
                <Icon name="users" size={15} /> Lead: {project.teamLead.name}
              </span>
            )}
            {(project.startDate || project.deadline) && (
              <span className="meta-item">
                <Icon name="calendar" size={15} />
                {project.startDate ? formatDate(project.startDate) : '…'} —{' '}
                {project.deadline ? formatDate(project.deadline) : '…'}
                {derived.daysRemaining !== null &&
                  project.status !== 'COMPLETED' &&
                  (derived.daysRemaining >= 0 ? (
                    <span className="muted">({derived.daysRemaining} days remaining)</span>
                  ) : (
                    <span style={{ color: 'var(--bad)', fontWeight: 600 }}>
                      (overdue by {-derived.daysRemaining} days)
                    </span>
                  ))}
              </span>
            )}
          </div>
          {project.description && (
            <div className="muted" style={{ marginTop: 8 }}>
              {project.description}
            </div>
          )}
          {project.techStack && (
            <div
              className="row"
              style={{ gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}
            >
              <span className="muted" style={{ fontSize: 12.5, fontWeight: 600 }}>
                Tech stack —
              </span>
              {project.techStack
                .split(',')
                .map((t) => t.trim())
                .filter(Boolean)
                .map((t) => (
                  <span key={t} className="tech-tag">
                    {t}
                  </span>
                ))}
            </div>
          )}
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => setCrOpen(true)}>
            <Icon name="plus" size={16} />
            New Change Request
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setEditOpen(true)}>
            <Icon name="edit" size={16} />
            Edit Project
          </button>
          {canDelete && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => setDeletingProject(true)}
            >
              <Icon name="trash" size={16} />
              Delete
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <div className="row spread" style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div className="row spread" style={{ marginBottom: 6 }}>
              <span
                className="stat-label"
                style={{
                  color: 'var(--ink-3)',
                  fontSize: 12,
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                }}
              >
                Project progress
              </span>
              <strong style={{ color: derived.over ? 'var(--bad)' : 'var(--accent)', fontSize: 18 }}>
                {derived.pct}%
              </strong>
            </div>
            <div className={`progress${derived.over ? ' over' : ''}`} style={{ height: 8 }}>
              <span style={{ width: `${Math.min(100, derived.pct)}%` }} />
            </div>
            <div className="row spread" style={{ marginTop: 6, fontSize: 12.5, color: 'var(--ink-3)' }}>
              <span>
                {formatHours(project.usedHours)}h used of {formatHours(derived.totalAll)}h
                {derived.crHours > 0 &&
                  ` (${project.totalHours.toLocaleString()}h base + ${derived.crHours.toLocaleString()}h CR)`}
              </span>
              <span>{formatHours(derived.remaining)}h remaining</span>
            </div>
          </div>
          <div style={{ textAlign: 'right', maxWidth: 260 }}>
            {trackChip}
            <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
              {derived.attention.length === 0
                ? 'Project is progressing within planned hours and deadline.'
                : derived.attention[0]}
            </p>
          </div>
        </div>

        <div className="hours-boxes">
          <div className="hours-box">
            <div className="hb-label">Base estimate</div>
            <div className="hb-value">{project.totalHours.toLocaleString()}h</div>
          </div>
          <div className="hours-box">
            <div className="hb-label">CR hours</div>
            <div className={`hb-value${derived.crHours > 0 ? ' blue' : ''}`}>
              +{derived.crHours.toLocaleString()}h
            </div>
          </div>
          <div className="hours-box">
            <div className="hb-label">Total</div>
            <div className="hb-value">{derived.totalAll.toLocaleString()}h</div>
          </div>
          <div className="hours-box">
            <div className="hb-label">Used</div>
            <div className="hb-value blue">{formatHours(project.usedHours)}h</div>
          </div>
          <div className="hours-box">
            <div className="hb-label">Remaining</div>
            <div className="hb-value">{formatHours(derived.remaining)}h</div>
          </div>
          <div className="hours-box">
            <div className="hb-label">Unallocated</div>
            <div className={`hb-value${derived.unallocated > 0 ? ' red' : ''}`}>
              {derived.unallocated.toLocaleString()}h
            </div>
          </div>
        </div>
      </div>

      <div className="tabs">
        {(
          [
            ['overview', 'Overview'],
            ['milestones', 'Milestones'],
            ['tasks', 'Tasks'],
            ['bugs', bugTasks.length > 0 ? `Bugs · ${bugTasks.length}` : 'Bugs'],
            ['team', 'Team'],
            [
              'documents',
              project.documents.length > 0
                ? `Documents · ${project.documents.length}`
                : 'Documents',
            ],
            ['activity', 'Activity'],
            ['time', 'Time Spent'],
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`tab${tab === key ? ' active' : ''}`}
            onClick={() => setTab(key)}
            style={
              key === 'bugs' && tab !== 'bugs' && bugTasks.length > 0
                ? { color: 'var(--bad)' }
                : undefined
            }
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="two-col">
          <div>
            <div className="card">
              <div
                className="row spread"
                style={{ marginBottom: 6 }}
              >
                <span
                  style={{
                    color: 'var(--ink-3)',
                    fontSize: 12,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                  }}
                >
                  Current milestone
                </span>
                {derived.currentMs && (
                  <span className="alloc-chip">
                    {MILESTONE_LABEL[derived.currentMs.status]}
                  </span>
                )}
              </div>
              {derived.currentMs ? (
                <>
                  <h2 style={{ fontSize: 20, marginBottom: 10 }}>{derived.currentMs.name}</h2>
                  <div className="row spread" style={{ fontSize: 13, color: 'var(--ink-3)', marginBottom: 8 }}>
                    <span>{derived.currentMs.hours}h planned</span>
                    <span>
                      {derived.currentMs.allocations.reduce((s, a) => s + a.hours, 0)}h allocated
                    </span>
                  </div>
                  <div className="avatar-stack">
                    {derived.currentMs.allocations.map((a) => (
                      <span key={a.userId} className="stack-item" title={`${a.userName} — ${a.hours}h`}>
                        {initials(a.userName)}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <p className="muted" style={{ margin: 0 }}>
                  All milestones are complete, or none are defined yet.
                </p>
              )}
            </div>

            <div className="card">
              <div className="card-title">Milestone progress</div>
              {project.milestones.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  No milestones defined.
                </p>
              ) : (
                project.milestones.map((m, i) => {
                  const isCurrent = derived.currentMs?.id === m.id;
                  const cls = m.status === 'COMPLETED' ? 'done' : isCurrent ? 'current' : '';
                  return (
                    <div key={m.id} className={`ms-item ${cls}`}>
                      <div className="ms-dot">
                        {m.status === 'COMPLETED' ? (
                          <Icon name="check" size={14} />
                        ) : (
                          String(i + 1).padStart(2, '0')
                        )}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="cell-main">{m.name}</div>
                        <div className="cell-sub">
                          {m.hours}h · {MILESTONE_LABEL[m.status]}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="card">
              <div className="row spread" style={{ marginBottom: 10 }}>
                <div className="card-title" style={{ marginBottom: 0 }}>
                  Change Requests
                </div>
                <button type="button" className="btn btn-ghost" onClick={() => setCrOpen(true)}>
                  <Icon name="plus" size={15} /> Add
                </button>
              </div>
              {project.changeRequests.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  No change requests yet. Client-driven scope or pricing changes land here.
                </p>
              ) : (
                project.changeRequests.map((cr) => (
                  <div key={cr.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="cell-main">
                        {cr.code}: {cr.title}
                      </div>
                      <div className="cell-sub">
                        +{cr.additionalHours}h
                        {cr.additionalPrice != null &&
                          ` · +${formatINR(cr.additionalPrice)}`}
                        {` · ${CHANGE_TYPE_LABEL[cr.changeType] ?? cr.changeType}`}
                        {` · ${cr.priority.charAt(0)}${cr.priority.slice(1).toLowerCase()} priority`}
                        {cr.milestoneName && ` · ${cr.milestoneName}`}
                      </div>
                      {cr.attachmentUrl && (
                        <a
                          href={cr.attachmentUrl}
                          download={cr.attachmentName ?? 'attachment'}
                          style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 3 }}
                        >
                          <Icon name="inbox" size={13} /> {cr.attachmentName ?? 'Attachment'}
                        </a>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div>
            {derived.attention.length > 0 ? (
              <div className="card attention-card">
                <div className="card-title" style={{ color: 'var(--bad)' }}>
                  <span className="row" style={{ gap: 8 }}>
                    <Icon name="warning" size={17} /> Attention required
                  </span>
                </div>
                {derived.attention.map((a) => (
                  <div key={a} className="attention-item">
                    <Icon name="warning" size={14} /> {a}
                  </div>
                ))}
              </div>
            ) : (
              <div className="card">
                <div className="card-title">Health</div>
                <p className="muted" style={{ margin: 0 }}>
                  No issues detected — hours and deadline are on track.
                </p>
              </div>
            )}

            <div className="card">
              <div className="row spread" style={{ marginBottom: 10 }}>
                <div className="card-title" style={{ marginBottom: 0 }}>
                  Active tasks
                </div>
                <Link to={`${basePath}/tasks`} style={{ fontSize: 13 }}>
                  View task board →
                </Link>
              </div>
              {openTasks.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  No open tasks for this project.
                </p>
              ) : (
                openTasks.slice(0, 5).map((t) => (
                  <div
                    key={t.id}
                    className="list-row"
                    role="button"
                    tabIndex={0}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setTaskDrawer(t)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setTaskDrawer(t);
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="cell-main">{t.title}</div>
                      <div className="cell-sub">{t.assignee?.name ?? 'Unassigned'}</div>
                    </div>
                    {taskOverdue(t) ? (
                      <span className="status-chip status-bad">Overdue</span>
                    ) : (
                      <TaskStatusChip status={t.status} />
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="card">
              <div className="card-title">Team Workload</div>
              {derived.workload.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Nobody is allocated to this project yet.
                </p>
              ) : (
                derived.workload.map((w) => <WorkloadRow key={w.userId} row={w} />)
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'milestones' && (
        <div className="card">
          {derived.unallocated > 0 && (
            <div className="limit-msg" role="note" style={{ marginBottom: 14 }}>
              <Icon name="warning" size={14} /> {derived.unallocated}h unallocated — open{' '}
              <strong>Edit Project</strong> to raise a milestone&apos;s hours or add a new
              milestone.
            </div>
          )}
          {project.milestones.length === 0 ? (
            <EmptyState icon="flag" title="No milestones" message="This project has no milestone plan yet." />
          ) : (
            project.milestones.map((m, i) => {
              const isCurrent =
                m.status !== 'COMPLETED' && project.currentMilestone === m.name;
              return (
              <div key={m.id} className="milestone-card" style={{ background: 'var(--surface)' }}>
                <div className="row spread" style={{ marginBottom: m.allocations.length ? 10 : 0 }}>
                  <div className="row" style={{ gap: 10 }}>
                    <div className="ms-dot">{String(i + 1).padStart(2, '0')}</div>
                    <strong>{m.name}</strong>
                    {isCurrent && <span className="status-chip status-accent">Current</span>}
                    <span
                      className={`status-chip ${
                        m.status === 'COMPLETED'
                          ? 'status-good'
                          : m.status === 'IN_PROGRESS'
                            ? 'status-warn'
                            : 'status-neutral'
                      }`}
                    >
                      {MILESTONE_LABEL[m.status]}
                    </span>
                  </div>
                  <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                    <span className="alloc-chip">{m.hours}h</span>
                    {m.status === 'NOT_STARTED' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={msBusy === m.id}
                        onClick={() => setMilestoneStatus(m, 'IN_PROGRESS')}
                      >
                        Start
                      </button>
                    )}
                    {m.status !== 'COMPLETED' ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={msBusy === m.id || m.status === 'NOT_STARTED'}
                        title={
                          m.status === 'NOT_STARTED'
                            ? 'Start the milestone first'
                            : undefined
                        }
                        onClick={() => setMilestoneStatus(m, 'COMPLETED')}
                      >
                        Mark Complete
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={msBusy === m.id}
                        onClick={() => setMilestoneStatus(m, 'IN_PROGRESS')}
                      >
                        Reopen
                      </button>
                    )}
                  </div>
                </div>
                {m.allocations.map((a) => (
                  <div key={a.userId} className="row spread" style={{ fontSize: 13, padding: '4px 0 4px 38px' }}>
                    <span>{a.userName}</span>
                    <span className="muted">{a.hours}h</span>
                  </div>
                ))}
              </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'tasks' && (
        <>
          <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setAddingTask(true)}
              disabled={project.milestones.length === 0}
              title={
                project.milestones.length === 0
                  ? 'Add a milestone first — every task belongs to one'
                  : undefined
              }
            >
              <Icon name="plus" size={16} /> Add Task
            </button>
          </div>
          {tasks.filter((t) => t.status !== 'BUG').length === 0 ? (
            <div className="card">
              <EmptyState
                icon="tasks"
                title="No tasks"
                message='No tasks linked to this project yet — create the first one with "Add Task".'
              />
            </div>
          ) : (
            <KanbanBoard
              tasks={tasks.filter((t) => t.status !== 'BUG')}
              onMove={moveTask}
              onCardClick={setTaskDrawer}
              columns={boardColumns}
              showProject={false}
            />
          )}
        </>
      )}

      {tab === 'team' && (
        <>
          {derived.workload.length === 0 ? (
            <div className="card">
              <EmptyState
                icon="users"
                title="No team"
                message="Nobody is allocated to this project yet."
              />
            </div>
          ) : (
            <div
              className="dept-cards"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}
            >
              {derived.workload.map((w) => {
                const pct = w.allocated > 0 ? Math.round((w.delivered / w.allocated) * 100) : 0;
                return (
                  <div key={w.userId} className="dept-card">
                    <div className="row spread">
                      <div className="row" style={{ gap: 12, flexWrap: 'nowrap', minWidth: 0 }}>
                        <div className="avatar">{initials(w.name)}</div>
                        <div style={{ minWidth: 0 }}>
                          <div className="wl-name" style={{ fontSize: 14.5 }}>
                            {w.name}
                          </div>
                          <div className="wl-role">{w.title ?? 'Team member'}</div>
                        </div>
                      </div>
                      <span className={`wl-hours${w.hasOverdue ? ' over' : ''}`}>
                        {w.delivered}h / {w.allocated}h
                      </span>
                    </div>

                    <div>
                      <div className={`wl-bar${w.hasOverdue ? ' over' : ''}`}>
                        <span style={{ width: `${Math.min(100, pct)}%` }} />
                      </div>
                      <div className="row spread" style={{ marginTop: 5, fontSize: 11.5, color: 'var(--ink-3)' }}>
                        <span>{pct}% delivered</span>
                        <span>
                          {w.openCount} open · {w.doneCount} done
                        </span>
                      </div>
                    </div>

                    <div>
                      <div className="wl-label">Current Work:</div>
                      {w.currentTask ? (
                        <div className="wl-task">
                          <span
                            className="t"
                            style={w.hasOverdue ? { color: 'var(--bad)' } : undefined}
                          >
                            {w.currentTask.title}
                          </span>
                          <span
                            className={`mini-chip ${
                              w.hasOverdue
                                ? 'mc-bad-solid'
                                : TASK_MINI_CHIP[w.currentTask.status].cls
                            }`}
                          >
                            {w.hasOverdue ? 'Overdue' : TASK_MINI_CHIP[w.currentTask.status].label}
                          </span>
                        </div>
                      ) : (
                        <div className="wl-task">
                          <span className="t muted">
                            {w.doneCount > 0 ? `All tasks done (${w.doneCount})` : 'No active work'}
                          </span>
                          {w.doneCount > 0 && <span className="mini-chip mc-good">Done</span>}
                        </div>
                      )}
                      {w.currentTask?.milestoneName && (
                        <div className="cell-sub" style={{ marginTop: 3 }}>
                          Milestone:{" "}
                          {milestoneLabel(
                            w.currentTask.milestoneName,
                            w.currentTask.milestoneHours,
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === 'bugs' && (
        <div className="table-card">
          <div className="table-toolbar" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setAddingBug(true)}
              disabled={project.milestones.length === 0}
              title={
                project.milestones.length === 0
                  ? 'Add a milestone first — every bug belongs to one'
                  : undefined
              }
            >
              <Icon name="bug" size={16} /> Add Bug
            </button>
          </div>
          {bugTasks.length === 0 ? (
            <EmptyState
              icon="bug"
              title="No bugs"
              message={'All clear — report one with "Add Bug" and it will show up here.'}
            />
          ) : (
            <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Bug</th>
                    <th>Priority</th>
                    <th>Milestone</th>
                    <th>Assignee</th>
                    <th>Due date</th>
                    <th style={{ width: 160 }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {bugPage.pageItems.map((t) => (
                    <tr key={t.id} className="clickable" onClick={() => setTaskDrawer(t)}>
                      <td>
                        <div className="cell-main">{t.title}</div>
                        {t.description && <div className="cell-sub">{t.description}</div>}
                      </td>
                      <td>
                        <PriorityChip priority={t.priority} />
                      </td>
                      <td>
                        {t.milestoneName ? (
                          <span className="tag">
                            {milestoneLabel(t.milestoneName, t.milestoneHours)}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        {t.assignee ? (
                          <div className="cell-person">
                            <div className="avatar sm">{initials(t.assignee.name)}</div>
                            <span>{t.assignee.name}</span>
                          </div>
                        ) : (
                          <span className="muted">Unassigned</span>
                        )}
                      </td>
                      <td>
                        {t.dueDate ? (
                          <span className={`deadline-cell${taskOverdue(t) ? ' overdue' : ''}`}>
                            <Icon name={taskOverdue(t) ? 'warning' : 'calendar'} size={13} />
                            {formatDate(t.dueDate)}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <select
                          className="select"
                          value={t.status}
                          onChange={(e) => moveTask(t, e.target.value)}
                          aria-label={`Update status of ${t.title}`}
                        >
                          {taskOptions.statuses.map((s) => (
                            <option key={s} value={s}>
                              {taskStatusLabel(s)}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={bugPage.page}
              pageSize={bugPage.pageSize}
              total={bugPage.total}
              onPage={bugPage.setPage}
              noun="bugs"
            />
            </>
          )}
        </div>
      )}

      {tab === 'documents' && (
        <>
        {/* Files that arrived with the deal. Read-only: they belong to the
            lead, and a copy here would drift from it. */}
        {project.lead && (
          <div className="card" style={{ marginBottom: 'var(--space-4)' }}>
            <div className="card-title">
              <span className="row" style={{ gap: 8 }}>
                <Icon name="file" size={17} /> Original documents
                <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>
                  · from {project.lead?.code ?? 'the lead'}
                </span>
              </span>
            </div>
            {project.leadDocuments.length === 0 && (
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                Nothing was attached to {project.lead?.code ?? 'the lead'}.
              </p>
            )}
            {project.leadDocuments.map((d) => (
              <div key={d.id} className="list-row">
                <Icon name="file" size={16} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="cell-main">{d.name}</div>
                  <div className="cell-sub">
                    {d.source} · {formatDate(d.createdAt)}
                  </div>
                </div>
                <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Preview"
                    aria-label={`Preview ${d.name}`}
                    onClick={() =>
                      setPreviewDoc({ name: d.name, url: d.url, size: 0 })
                    }
                  >
                    <Icon name="eye" size={16} />
                  </button>
                  <a
                    className="icon-btn"
                    href={d.url}
                    download={d.name}
                    title="Download"
                    aria-label={`Download ${d.name}`}
                  >
                    <Icon name="download" size={16} />
                  </a>
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="table-card">
          <div className="card-title">
            <span className="row" style={{ gap: 8 }}>
              <Icon name="file" size={17} /> Other documents
              <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>
                · uploaded by the team
              </span>
            </span>
          </div>
          <div className="table-toolbar" style={{ justifyContent: 'space-between' }}>
            <span className="muted" style={{ fontSize: 13 }}>
              Contracts, specs, designs — any file type, up to 10 MB.
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
            >
              <Icon name="plus" size={16} />
              {uploading ? 'Uploading…' : 'Upload Document'}
            </button>
            <input
              ref={fileRef}
              type="file"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setPendingFile(f);
                  setDocLabel('');
                }
              }}
            />
          </div>
          {project.documents.length === 0 ? (
            <EmptyState
              icon="file"
              title="Nothing uploaded yet"
              message='Attach project files with "Upload Document" — the team sees them here. Files that came with the deal sit above, on the lead.'
            />
          ) : (
            <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>File</th>
                    <th>Size</th>
                    <th>Uploaded by</th>
                    <th>Date</th>
                    <th style={{ width: 120 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {docPage.pageItems.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <button
                          type="button"
                          className="row"
                          style={{
                            gap: 8,
                            flexWrap: 'nowrap',
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            cursor: 'pointer',
                            font: 'inherit',
                            textAlign: 'left',
                          }}
                          title="Preview"
                          onClick={() =>
                            setPreviewDoc({ name: d.name, url: d.url, size: d.size })
                          }
                        >
                          <Icon name="file" size={16} />
                          {/* The heading leads: it says which document this
                              is, which the filename usually does not. */}
                          <span className="cell-main">
                            {d.label ?? d.name}
                          </span>
                        </button>
                      </td>
                      <td className="muted" style={{ fontSize: 12.5 }}>
                        {d.label ? d.name : '—'}
                      </td>
                      <td>{d.size > 0 ? formatBytes(d.size) : '—'}</td>
                      <td>
                        {d.uploadedBy ? (
                          <div className="cell-person">
                            <div className="avatar sm">{initials(d.uploadedBy.name)}</div>
                            <span>{d.uploadedBy.name}</span>
                          </div>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>{formatDate(d.createdAt)}</td>
                      <td>
                        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Preview"
                            aria-label={`Preview ${d.name}`}
                            onClick={() => setPreviewDoc(d)}
                          >
                            <Icon name="eye" size={16} />
                          </button>
                          <a
                            className="icon-btn"
                            href={d.url}
                            download={d.name}
                            title="Download"
                            aria-label={`Download ${d.name}`}
                          >
                            <Icon name="download" size={16} />
                          </a>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Rename heading"
                            aria-label={`Rename ${d.name}`}
                            onClick={() => {
                              setRenamingDoc(d);
                              setRenameLabel(d.label ?? '');
                            }}
                          >
                            <Icon name="edit" size={16} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Delete"
                            aria-label={`Delete ${d.name}`}
                            onClick={() => setDeletingDoc(d)}
                          >
                            <Icon name="trash" size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={docPage.page}
              pageSize={docPage.pageSize}
              total={docPage.total}
              onPage={docPage.setPage}
              noun="documents"
            />
            </>
          )}
        </div>
        </>
      )}

      {tab === 'activity' && (
        <div className="card">
          {activity === null ? (
            <LoadingBlock />
          ) : activity.total === 0 ? (
            <EmptyState
              icon="clock"
              title="No activity yet"
              message="Edits, tasks, change requests and documents on this project will show up here."
            />
          ) : (
            <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {activity.items.map((a) => {
                const meta = ACTIVITY_META[a.action] ?? { icon: 'clock' as IconName, verb: a.action.toLowerCase().replace(/_/g, ' ') };
                const entity = ACTIVITY_ENTITY_LABEL[a.entityType] ?? a.entityType.toLowerCase();
                // On creates, title/name just repeats the entity label.
                const changes = a.changes.filter(
                  (c) => !(c.from === null && (c.field === 'title' || c.field === 'name')),
                );
                return (
                  <div key={a.id} className="row" style={{ gap: 12, flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                    <div className="tl-icon">
                      <Icon name={meta.icon} size={14} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5 }}>
                        <strong>{a.userName}</strong> {meta.verb} {entity}
                        {a.entityLabel && a.entityType !== 'Project' ? (
                          <>
                            {' — '}
                            <span className="muted">{a.entityLabel}</span>
                          </>
                        ) : null}
                      </div>
                      {changes.length > 0 && (
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: '3px 16px',
                            margin: '3px 0 1px',
                          }}
                        >
                          {changes.map((c) => (
                            <span key={c.field} className="muted" style={{ fontSize: 12 }}>
                              {ACTIVITY_FIELD_LABEL[c.field] ?? c.field}:{' '}
                              {c.from !== null && (
                                <>
                                  <s style={{ opacity: 0.75 }}>
                                    {prettyActivityValue(c.field, c.from)}
                                  </s>
                                  {' → '}
                                </>
                              )}
                              <span style={{ color: 'var(--ink)', fontWeight: 500 }}>
                                {prettyActivityValue(c.field, c.to)}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="muted" style={{ fontSize: 12 }}>
                        {formatRelativeDateTime(a.createdAt)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <Pagination
              page={activity.page}
              pageSize={activity.pageSize}
              total={activity.total}
              onPage={setActivityPageNo}
              noun="entries"
            />
            </>
          )}
        </div>
      )}

      {tab === 'time' && (
        <>
          {time === null ? (
            <LoadingBlock />
          ) : time.entryCount === 0 ? (
            <div className="card">
              <EmptyState
                icon="clock"
                title="No hours logged yet"
                message={
                  time.recordedHours > 0
                    ? `The header shows ${formatHours(time.recordedHours)}h used, but none of it was booked through the workday timer — so there is nothing to break down by person yet.`
                    : 'Once the team books time against this project from their workday, the breakdown by person and task appears here.'
                }
              />
            </div>
          ) : (
            <>
              <div className="card">
                {/* summary-box, not the header's hb-* classes: those are
                    scoped under .hours-box, so outside it they styled nothing
                    and the figures fell into a plain list. */}
                <div className="summary-boxes">
                  <div className="summary-box">
                    <div className="sb-value">{formatHours(time.loggedHours)}h</div>
                    <div className="sb-label">Hours logged</div>
                  </div>
                  <div className="summary-box">
                    <div className="sb-value">{formatHours(time.totalHours)}h</div>
                    <div className="sb-label">Of budget</div>
                  </div>
                  <div className="summary-box">
                    <div className="sb-value">
                      {time.totalHours > 0
                        ? `${Math.round((time.loggedHours / time.totalHours) * 100)}%`
                        : '—'}
                    </div>
                    <div className="sb-label">Budget used</div>
                  </div>
                  <div className="summary-box">
                    <div className="sb-value">{time.byPerson.length}</div>
                    <div className="sb-label">People</div>
                  </div>
                  <div className="summary-box">
                    <div className="sb-value">{time.entryCount}</div>
                    <div className="sb-label">Entries</div>
                  </div>
                </div>
                <p className="cell-sub" style={{ marginTop: -4 }}>
                  {time.firstDate === time.lastDate
                    ? `All on ${formatDate(time.firstDate!)}`
                    : `${formatDate(time.firstDate!)} — ${formatDate(time.lastDate!)}`}
                </p>
                {/* The header counter and the logged total can disagree; saying
                    so beats showing a smaller number with no explanation. */}
                {Math.abs(time.recordedHours - time.loggedHours) > 0.01 && (
                  <div className="filter-note" style={{ marginTop: 14, marginBottom: 0 }}>
                    <span>
                      The project header counts{' '}
                      <strong>{formatHours(time.recordedHours)}h</strong> used, while{' '}
                      <strong>{formatHours(time.loggedHours)}h</strong> is broken down below —
                      the difference was recorded on the project directly rather than booked
                      from a workday.
                    </span>
                  </div>
                )}
              </div>

              <div className="two-col">
                <div className="card">
                  <div className="card-title">Who spent the time</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    {time.byPerson.map((p) => {
                      const pct = time.loggedHours
                        ? Math.round((p.hours / time.loggedHours) * 100)
                        : 0;
                      return (
                        <div key={p.id}>
                          <div className="row spread" style={{ marginBottom: 5 }}>
                            <span className="cell-person">
                              <Avatar name={p.name} src={p.avatarUrl} size={28} />
                              <span style={{ minWidth: 0 }}>
                                <span className="cell-main">{p.name}</span>
                                {p.title && <span className="cell-sub">{p.title}</span>}
                              </span>
                            </span>
                            <span style={{ whiteSpace: 'nowrap' }}>
                              <strong>{formatHours(p.hours)}h</strong>{' '}
                              <span className="muted" style={{ fontSize: 12 }}>
                                · {pct}%
                              </span>
                            </span>
                          </div>
                          <div className="progress">
                            <span style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="card">
                  <div className="card-title">What the time went on</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {time.byTask.map((row) => (
                      <div key={row.task?.id ?? 'no-task'} className="time-task">
                        <div className="row spread" style={{ gap: 10 }}>
                          <span style={{ minWidth: 0 }}>
                            <span className="cell-main">
                              {row.task ? row.task.title : 'Project work (no task)'}
                            </span>
                            {row.task && (
                              <span className="row" style={{ gap: 6, marginTop: 4 }}>
                                <TaskStatusChip status={row.task.status} />
                                {row.task.allocatedHours > 0 && (
                                  <span className="muted" style={{ fontSize: 11.5 }}>
                                    of {row.task.allocatedHours}h allocated
                                  </span>
                                )}
                              </span>
                            )}
                          </span>
                          <strong style={{ whiteSpace: 'nowrap' }}>
                            {formatHours(row.hours)}h
                          </strong>
                        </div>
                        <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                          {row.contributors.map((c) => (
                            <span key={c.id} className="mini-chip mc-neutral">
                              {firstName(c.name)} · {formatHours(c.hours)}h
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-title">Every entry</div>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Person</th>
                        <th>Task</th>
                        <th>Hours</th>
                        <th>What was done</th>
                      </tr>
                    </thead>
                    <tbody>
                      {time.entries.items.map((e) => (
                        <tr key={e.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{formatDate(e.date)}</td>
                          <td>
                            <div className="cell-person">
                              <Avatar name={e.user.name} src={e.user.avatarUrl} size={26} />
                              <span className="cell-main">{e.user.name}</span>
                            </div>
                          </td>
                          <td>
                            {e.task ? (
                              e.task.title
                            ) : (
                              <span className="muted">No task</span>
                            )}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <strong>{formatHours(e.hours)}h</strong>
                          </td>
                          <td>
                            {e.description ?? <span className="muted">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pagination
                  page={time.entries.page}
                  pageSize={time.entries.pageSize}
                  total={time.entries.total}
                  onPage={setTimePageNo}
                  noun="entries"
                />
              </div>
            </>
          )}
        </>
      )}

      <BugDrawer
        open={addingBug}
        project={project}
        onClose={() => setAddingBug(false)}
        onCreated={(t) => {
          setTasks((prev) => [t, ...prev]);
          refreshProject();
        }}
      />

      {/* A file is not uploaded until somebody says what it is. */}
      <Drawer
        open={!!pendingFile}
        title="What is this document?"
        onClose={() => setPendingFile(null)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => setPendingFile(null)}
              disabled={uploading}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={uploading || docLabel.trim().length < 2}
              onClick={() => {
                const file = pendingFile;
                const label = docLabel.trim();
                setPendingFile(null);
                if (file) void uploadDocument(file, label);
              }}
            >
              {uploading ? 'Uploading…' : 'Upload'}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="doc-label">Heading</label>
          <input
            id="doc-label"
            className="input"
            autoFocus
            minLength={2}
            maxLength={80}
            placeholder="e.g. Signed SOW, Requirement doc, Design handover"
            value={docLabel}
            onChange={(e) => setDocLabel(e.target.value)}
          />
          <span className="hint">
            {pendingFile?.name} · {pendingFile ? formatBytes(pendingFile.size) : ''}
          </span>
        </div>
      </Drawer>

      <Drawer
        open={!!renamingDoc}
        title="Rename document"
        onClose={() => setRenamingDoc(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setRenamingDoc(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={uploading || renameLabel.trim().length < 2}
              onClick={() => void renameDocument()}
            >
              {uploading ? 'Saving…' : 'Save heading'}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="doc-rename">What is this document?</label>
          <input
            id="doc-rename"
            className="input"
            autoFocus
            minLength={2}
            maxLength={80}
            placeholder="e.g. Signed SOW, Requirement doc"
            value={renameLabel}
            onChange={(e) => setRenameLabel(e.target.value)}
          />
          {/* The file itself is untouched — only what it is called here. */}
          <span className="hint">
            {renamingDoc?.name} · the file stays as it is
          </span>
        </div>
      </Drawer>

      {previewDoc && (
        <FilePreview
          file={{ name: previewDoc.name, url: previewDoc.url, size: previewDoc.size }}
          onClose={() => setPreviewDoc(null)}
        />
      )}

      <ConfirmDialog
        open={deletingProject}
        title={`Delete ${project.code ?? project.name}?`}
        // Says what actually goes, rather than "this cannot be undone" — the
        // tasks are the part people do not expect.
        message={
          `${project.name} and everything filed under it — ${project.taskCount} task${
            project.taskCount === 1 ? '' : 's'
          }, ${project.milestones.length} milestone${
            project.milestones.length === 1 ? '' : 's'
          }, ${project.documents.length} document${
            project.documents.length === 1 ? '' : 's'
          } and its change requests — will be removed for everyone.` +
          // Says what survives, because "everything goes" would be wrong on
          // both counts and these are the two people ask about afterwards.
          (project.usedHours > 0
            ? ` The ${formatHours(project.usedHours)}h already booked stay on people's timesheets, without a project against them.`
            : '') +
          (project.lead
            ? ` ${project.lead.code ?? 'The lead'} goes back into the pipeline, out of Won.`
            : '')
        }
        confirmLabel="Delete project"
        danger
        busy={deleteBusy}
        onConfirm={() => void confirmDeleteProject()}
        onCancel={() => setDeletingProject(false)}
      />

      <ConfirmDialog
        open={!!deletingDoc}
        title="Delete this document?"
        message={`"${deletingDoc?.name ?? ''}" will be removed from the project for everyone.`}
        confirmLabel="Delete"
        danger
        busy={docBusy}
        onConfirm={confirmDeleteDoc}
        onCancel={() => setDeletingDoc(null)}
      />

      <EditProjectDrawer
        project={project}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onUpdated={setProject}
      />
      <ChangeRequestDrawer
        project={project}
        open={crOpen}
        onClose={() => setCrOpen(false)}
        onUpdated={setProject}
      />
      <ProjectTaskDrawer
        project={project}
        projectTasks={tasks}
        task={taskDrawer}
        creating={addingTask}
        onClose={() => {
          setTaskDrawer(null);
          setAddingTask(false);
        }}
        onSaved={(t) => {
          setTasks((prev) => prev.map((x) => (x.id === t.id ? t : x)));
          // Keep the open drawer's task fresh so attachment notes stay bound.
          setTaskDrawer((cur) => (cur?.id === t.id ? t : cur));
          refreshProject();
        }}
        onCreated={(t) => {
          setTasks((prev) => [t, ...prev]);
          refreshProject();
        }}
        onDeleted={(taskId) => setTasks((prev) => prev.filter((x) => x.id !== taskId))}
      />
    </>
  );
}
