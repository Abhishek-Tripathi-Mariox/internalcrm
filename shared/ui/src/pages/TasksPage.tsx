import { useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ALL_TASK_STATUSES,
  PRIORITY_ORDER,
  TASK_STATUS_ORDER,
  priorityRank,
  type DepartmentDto,
  type Priority,
  type ProjectDto,
  type TaskDto,
  type TaskOptionsDto,
  type TaskStatus,
  type UserDto,
} from "../../../types/src/index";
import {
  formatDate,
  initials,
  milestoneLabel,
  priorityLabel,
  taskStatusLabel,
} from "../../../utils/src/index";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Drawer } from "../components/Drawer";
import { useTaskOptions } from "../taskOptions";
import { KanbanBoard } from "../components/KanbanBoard";
import { TaskOptionsDrawer } from "../components/TaskOptionsDrawer";
import { TaskAttachmentsSection } from "../components/TaskAttachmentsSection";
import { PageHeader } from "../components/PageHeader";
import { Pagination, usePagination } from "../components/Pagination";
import { StatCard } from "../components/StatCard";
import { EmptyState, ErrorState, LoadingBlock } from "../components/States";
import { PriorityChip, Tag, TaskStatusChip } from "../components/chips";
import { useToast } from "../components/Toast";
import { Icon } from "../icons";
import { BugDrawer } from "./BugDrawer";
import { TaskHistory } from "../components/TaskHistory";

const PAGE_SIZE = 10;

/** Board order for sorting the list view; custom statuses sort after Done. */
const statusRank = (status: string) => {
  const i = TASK_STATUS_ORDER.indexOf(status as never);
  return i === -1 ? TASK_STATUS_ORDER.length : i;
};

function isOverdue(t: TaskDto): boolean {
  return (
    !!t.dueDate &&
    t.status !== "DONE" &&
    new Date(t.dueDate).getTime() < Date.now()
  );
}

type DueRange = "" | "overdue" | "today" | "week" | "month";

/** Matches the dashboard's definition, so the count and the list agree. */
const STALE_DAYS = 14;

function isStale(t: TaskDto): boolean {
  return (
    t.status !== "DONE" &&
    Date.now() - new Date(t.updatedAt).getTime() > STALE_DAYS * 86400000
  );
}

/** "Due within…" semantics; overdue is its own bucket. Week starts Monday. */
function dueInRange(t: TaskDto, range: Exclude<DueRange, "">): boolean {
  if (range === "overdue") return isOverdue(t);
  if (!t.dueDate) return false;
  const due = new Date(t.dueDate);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (due < today) return false;
  switch (range) {
    case "today":
      return due < new Date(today.getTime() + 86400000);
    case "week": {
      const day = (today.getDay() + 6) % 7;
      return due < new Date(today.getTime() + (7 - day) * 86400000);
    }
    case "month":
      return (
        due.getMonth() === now.getMonth() &&
        due.getFullYear() === now.getFullYear()
      );
  }
}

interface TaskForm {
  title: string;
  description: string;
  projectId: string;
  milestoneId: string;
  assigneeId: string;
  allocatedHours: string;
  dueDate: string;
  dueDateReason: string;
  status: string;
  priority: string;
}

const emptyForm: TaskForm = {
  title: "",
  description: "",
  projectId: "",
  milestoneId: "",
  assigneeId: "",
  allocatedHours: "",
  dueDate: "",
  dueDateReason: "",
  status: "TODO",
  priority: "MEDIUM",
};

/**
 * Department task management for CEO (all departments) and managers (own
 * department, enforced by the backend). Two views: a drag-and-drop kanban
 * board (To do → In progress → Review → QA → Done) and a filterable list.
 * Clicking a card or row opens the task in the right drawer for editing.
 */
export function TasksPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isCeo = user?.role === "SUPER_ADMIN";

  const [tasks, setTasks] = useState<TaskDto[] | null>(null);
  const [departments, setDepartments] = useState<DepartmentDto[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [view, setView] = useState<"board" | "list" | "bugs">("board");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | TaskStatus>("");
  const [deptFilter, setDeptFilter] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<"" | Priority>("");
  const [dueFilter, setDueFilter] = useState<DueRange>("");
  const [myTasks, setMyTasks] = useState(false);
  /** Work this person raised, whoever ended up holding it. */
  const [raisedByMe, setRaisedByMe] = useState(false);
  const [unassigned, setUnassigned] = useState(false);
  // Open work nobody has moved in a fortnight — what the dashboard's
  // "Untouched 14d+" tile links to.
  const [stale, setStale] = useState(false);
  const [addingBug, setAddingBug] = useState(false);

  const [drawer, setDrawer] = useState<{
    open: boolean;
    editing: TaskDto | null;
  }>({
    open: false,
    editing: null,
  });
  const [form, setForm] = useState<TaskForm>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<TaskDto | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [optionMembers, setOptionMembers] = useState<UserDto[]>([]);
  const [optionProjects, setOptionProjects] = useState<ProjectDto[]>([]);

  const {
    options: taskOptions,
    setOptions: setTaskOptions,
    boardColumns,
  } = useTaskOptions();

  // Task Options drawer, shared with the team-lead screens.
  const canManageOptions = !!user && user.role !== "EMPLOYEE";
  const [optionsOpen, setOptionsOpen] = useState(false);

  const load = async () => {
    setError(null);
    try {
      const [t, d] = await Promise.all([
        api.get<{ items: TaskDto[] }>("/tasks"),
        api.get<{ items: DepartmentDto[] }>("/departments"),
      ]);
      setTasks(t.items);
      setDepartments(d.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load tasks.");
    }
  };

  useEffect(() => {
    load();
  }, []);

  // Global search links here with ?task=<id>; open that record, then drop
  // the param so a refresh does not reopen it.
  const [searchParams, setSearchParams] = useSearchParams();

  // Deep links from the dashboard land on the matching rows, not on the whole
  // page. Read once: after that the filter chips are the source of truth.
  useEffect(() => {
    if (searchParams.get('due') === 'overdue') setDueFilter('overdue');
    if (searchParams.get('unassigned') === '1') setUnassigned(true);
    if (searchParams.get('stale') === '1') setStale(true);
    if (searchParams.get('view') === 'bugs') setView('bugs');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const id = searchParams.get("task");
    if (!id || !tasks) return;
    const hit = tasks.find((x) => x.id === id);
    if (hit) openEdit(hit);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, tasks]);

  /**
   * Options for the drawer selects.
   *
   * Not scoped by a department the form asks for — it does not ask any more.
   * A task belongs to the department of the project it is on, so the project
   * list is simply what this person may already see, and the department
   * follows from whichever project they pick.
   */
  useEffect(() => {
    if (!drawer.open) return;
    Promise.all([
      api.get<{ items: UserDto[] }>("/employees?page=1&pageSize=100"),
      api.get<{ items: ProjectDto[] }>("/projects?page=1&pageSize=100"),
    ])
      .then(([m, p]) => {
        setOptionMembers(m.items);
        setOptionProjects(p.items);
      })
      .catch(() => {
        setOptionMembers([]);
        setOptionProjects([]);
      });
  }, [drawer.open]);

  // Dropdown options come from the tasks themselves, so they always match
  // what's actually on the board.
  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tasks ?? [])
      if (t.projectId && t.projectName) map.set(t.projectId, t.projectName);
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks]);
  const assigneeFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tasks ?? [])
      if (t.assignee) map.set(t.assignee.id, t.assignee.name);
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks]);

  // All filters below apply to both views; the status filter only applies to
  // the list (the board always shows every column).
  const searched = useMemo(() => {
    if (!tasks) return [];
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (deptFilter && t.departmentId !== deptFilter) return false;
      if (projectFilter && t.projectId !== projectFilter) return false;
      if (myTasks && t.assignee?.id !== user?.id) return false;
      if (raisedByMe && t.createdBy?.id !== user?.id) return false;
      if (unassigned && t.assignee) return false;
      if (assigneeFilter && t.assignee?.id !== assigneeFilter) return false;
      if (priorityFilter && t.priority !== priorityFilter) return false;
      if (dueFilter && !dueInRange(t, dueFilter)) return false;
      if (stale && !isStale(t)) return false;
      if (
        q &&
        !t.title.toLowerCase().includes(q) &&
        !(t.projectName ?? "").toLowerCase().includes(q) &&
        !(t.assignee?.name ?? "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [
    tasks,
    search,
    deptFilter,
    projectFilter,
    assigneeFilter,
    priorityFilter,
    dueFilter,
    myTasks,
    raisedByMe,
    unassigned,
    stale,
    user?.id,
  ]);

  // The list shows workflow tasks; bugs live in their own view.
  const listed = useMemo(() => {
    const items = searched.filter(
      (t) => t.status !== "BUG" && (!statusFilter || t.status === statusFilter),
    );
    return [...items].sort((a, b) => {
      const s = statusRank(a.status) - statusRank(b.status);
      if (s !== 0) return s;
      const ad = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
      const bd = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
      return ad - bd;
    });
  }, [searched, statusFilter]);

  const bugs = useMemo(() => {
    const items = searched.filter((t) => t.status === "BUG");
    return [...items].sort((a, b) => {
      const p = priorityRank(a.priority) - priorityRank(b.priority);
      if (p !== 0) return p;
      const ao = isOverdue(a) ? 0 : 1;
      const bo = isOverdue(b) ? 0 : 1;
      if (ao !== bo) return ao - bo;
      const ad = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
      const bd = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
      return ad - bd;
    });
  }, [searched]);

  const tableRows = view === "bugs" ? bugs : listed;

  const listPage = usePagination(
    tableRows,
    PAGE_SIZE,
    `${search}|${statusFilter}|${deptFilter}|${projectFilter}|${assigneeFilter}|${priorityFilter}|${dueFilter}|${myTasks}|${raisedByMe}|${unassigned}|${view}`,
  );

  const stats = useMemo(() => {
    const all = tasks ?? [];
    const count = (s: TaskStatus) => all.filter((t) => t.status === s).length;
    return {
      total: all.length,
      count,
      bugs: count("BUG"),
      overdue: all.filter(isOverdue).length,
    };
  }, [tasks]);

  const moveTask = async (task: TaskDto, status: string) => {
    if (task.status === status) return;
    const previous = task.status;
    // Optimistic move; revert if the server rejects it.
    setTasks(
      (prev) =>
        prev?.map((t) => (t.id === task.id ? { ...t, status } : t)) ?? null,
    );
    try {
      await api.patch(`/tasks/${task.id}`, { status });
      toast("success", `"${task.title}" moved to ${taskStatusLabel(status)}.`);
    } catch (err) {
      setTasks(
        (prev) =>
          prev?.map((t) =>
            t.id === task.id ? { ...t, status: previous } : t,
          ) ?? null,
      );
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not move the task.",
      );
    }
  };

  // ----- Drawer -----

  // Milestones come from the selected project; when a milestone is chosen,
  // assignees are limited to that milestone's team (matching the create flow:
  // project → milestones → milestone team → tasks).
  const selectedProject = optionProjects.find((p) => p.id === form.projectId);
  const milestoneOptions = selectedProject?.milestones ?? [];
  const selectedMilestone = milestoneOptions.find(
    (m) => m.id === form.milestoneId,
  );
  const assigneeOptions = selectedMilestone
    ? selectedMilestone.allocations.map((a) => ({
        id: a.userId,
        name: a.userName,
      }))
    : optionMembers.map((m) => ({ id: m.id, name: m.name }));

  // Allocated hours must fit the flow: milestone hours minus other tasks,
  // and the assignee's milestone allocation minus their other tasks.
  const enteredHours = parseInt(form.allocatedHours, 10) || 0;
  // Compared as days: the stored value carries a time, the input does not.
  const dueMoved =
    !!drawer.editing &&
    (form.dueDate || "") !== (drawer.editing.dueDate?.slice(0, 10) ?? "");

  const hoursInfo = (() => {
    if (!selectedMilestone)
      return { issue: null as string | null, hint: null as string | null };
    const others = (tasks ?? []).filter(
      (t) =>
        t.milestoneId === selectedMilestone.id && t.id !== drawer.editing?.id,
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
      const alloc = selectedMilestone.allocations.find(
        (a) => a.userId === form.assigneeId,
      );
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

  const openCreate = (status: string = "TODO") => {
    setForm({
      ...emptyForm,
      status,
    });
    setFormError(null);
    setDrawer({ open: true, editing: null });
  };

  const openEdit = (task: TaskDto) => {
    setForm({
      title: task.title,
      description: task.description ?? "",
      projectId: task.projectId ?? "",
      milestoneId: task.milestoneId ?? "",
      assigneeId: task.assignee?.id ?? "",
      allocatedHours:
        task.allocatedHours > 0 ? String(task.allocatedHours) : "",
      dueDate: task.dueDate ? task.dueDate.slice(0, 10) : "",
      dueDateReason: "",
      status: task.status,
      priority: task.priority,
    });
    setFormError(null);
    setDrawer({ open: true, editing: task });
  };

  const closeDrawer = () => setDrawer({ open: false, editing: null });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      if (drawer.editing) {
        await api.patch(`/tasks/${drawer.editing.id}`, {
          title: form.title,
          description: form.description || null,
          status: form.status,
          projectId: form.projectId,
          milestoneId: form.milestoneId,
          assigneeId: form.assigneeId || null,
          allocatedHours: parseInt(form.allocatedHours, 10) || 0,
          dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : null,
          dueDateReason: dueMoved ? form.dueDateReason.trim() : undefined,
          priority: form.priority,
        });
        toast("success", `"${form.title}" updated.`);
      } else {
        await api.post("/tasks", {
          title: form.title,
          description: form.description || undefined,
          projectId: form.projectId,
          milestoneId: form.milestoneId,
          assigneeId: form.assigneeId || undefined,
          allocatedHours: parseInt(form.allocatedHours, 10) || 0,
          dueDate: form.dueDate
            ? new Date(form.dueDate).toISOString()
            : undefined,
          status: form.status,
          priority: form.priority,
        });
        toast("success", `"${form.title}" created.`);
      }
      closeDrawer();
      await load();
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : "Could not save the task.",
      );
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api.delete(`/tasks/${deleting.id}`);
      toast("success", `"${deleting.title}" deleted.`);
      setDeleting(null);
      closeDrawer();
      await load();
    } catch (err) {
      toast("error", err instanceof ApiError ? err.message : "Delete failed.");
    } finally {
      setDeleteBusy(false);
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!tasks) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="Tasks"
        subtitle="Create, assign and track work across projects."
        actions={
          <>
            <div className="view-toggle" role="tablist" aria-label="Tasks view">
              <button
                type="button"
                className={view === "board" ? "active" : ""}
                onClick={() => setView("board")}
              >
                <Icon name="board" size={15} /> Board
              </button>
              <button
                type="button"
                className={view === "list" ? "active" : ""}
                onClick={() => setView("list")}
              >
                <Icon name="list" size={15} /> List
              </button>
              <button
                type="button"
                className={view === "bugs" ? "active" : ""}
                onClick={() => setView("bugs")}
                style={
                  view !== "bugs" && stats.bugs > 0
                    ? { color: "var(--bad)" }
                    : undefined
                }
              >
                <Icon name="bug" size={15} /> Bugs
                {stats.bugs > 0 ? ` · ${stats.bugs}` : ""}
              </button>
            </div>
            {canManageOptions && (
              <button
                type="button"
                className="btn"
                onClick={() => setOptionsOpen(true)}
              >
                <Icon name="settings" size={16} />
                Task Options
              </button>
            )}
            {view === "bugs" ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setAddingBug(true)}
              >
                <Icon name="bug" size={16} />
                Add Bug
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => openCreate()}
              >
                <Icon name="plus" size={16} />
                Add Task
              </button>
            )}
          </>
        }
      />

      <div
        className="grid-cards"
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}
      >
        <StatCard
          label="Total tasks"
          value={stats.total}
          icon="tasks"
          tint="blue"
        />
        <StatCard
          label="In progress"
          value={stats.count("IN_PROGRESS")}
          icon="clock"
          tint="blue"
        />
        <StatCard label="Review" value={stats.count("REVIEW")} icon="inbox" />
        <StatCard label="QA" value={stats.count("QA")} icon="shield" />
        <StatCard label="Done" value={stats.count("DONE")} icon="check" />
        <StatCard label="Bugs" value={stats.bugs} icon="bug" tint="warm" />
        <StatCard
          label="Overdue"
          value={stats.overdue}
          icon="warning"
          tint="warm"
        />
      </div>

      <div className="table-toolbar nowrap page-level">
        <div className="search-box">
          <Icon name="search" size={18} />
          <input
            type="search"
            placeholder="Search tasks, projects or assignees…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search tasks"
          />
        </div>
        {isCeo && (
          <select
            className="select"
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            aria-label="Filter by department"
          >
            <option value="">Department: All</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
        <select
          className="select"
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          aria-label="Filter by project"
        >
          <option value="">Project (All)</option>
          {projectOptions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={assigneeFilter}
          onChange={(e) => {
            setAssigneeFilter(e.target.value);
            setMyTasks(false);
            setUnassigned(false);
          }}
          aria-label="Filter by assignee"
        >
          <option value="">Assignee (All)</option>
          {assigneeFilterOptions.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value as "" | Priority)}
          aria-label="Filter by priority"
        >
          <option value="">Priority (All)</option>
          {taskOptions.priorities.map((pr) => (
            <option key={pr} value={pr}>
              {priorityLabel(pr)}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={dueFilter}
          onChange={(e) => setDueFilter(e.target.value as DueRange)}
          aria-label="Filter by due date"
        >
          <option value="">Due (All)</option>
          <option value="overdue">Overdue</option>
          <option value="today">Today</option>
          <option value="week">This Week</option>
          <option value="month">This Month</option>
        </select>
        {view === "list" && (
          <select
            className="select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "" | TaskStatus)}
            aria-label="Filter by status"
          >
            <option value="">Status: All</option>
            {boardColumns.map((s) => (
              <option key={s} value={s}>
                {taskStatusLabel(s)}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className={`btn${myTasks ? " btn-primary" : ""}`}
          aria-pressed={myTasks}
          onClick={() => {
            setMyTasks((v) => !v);
            setRaisedByMe(false);
            setUnassigned(false);
            setAssigneeFilter("");
          }}
        >
          <Icon name="user" size={15} />{" "}
          {view === "bugs" ? "My Bugs" : "My Tasks"}
        </button>
        {/* What I raised, not what I hold — the two rarely overlap, and after
            a task is reassigned this is the only way back to it. */}
        <button
          type="button"
          className={`btn${raisedByMe ? " btn-primary" : ""}`}
          aria-pressed={raisedByMe}
          onClick={() => {
            setRaisedByMe((v) => !v);
            setMyTasks(false);
            setUnassigned(false);
            setAssigneeFilter("");
          }}
        >
          <Icon name="plus" size={15} /> Created by me
        </button>
        <button
          type="button"
          className={`btn${unassigned ? " btn-primary" : ""}`}
          aria-pressed={unassigned}
          onClick={() => {
            setUnassigned((v) => !v);
            setMyTasks(false);
            setAssigneeFilter("");
          }}
        >
          <Icon name="inbox" size={15} /> Unassigned
        </button>
        <button
          type="button"
          className={`btn${stale ? " btn-primary" : ""}`}
          onClick={() => setStale((v) => !v)}
          title={`Open tasks nobody has moved in ${STALE_DAYS} days`}
        >
          <Icon name="pause" size={15} /> Untouched {STALE_DAYS}d+
        </button>
        {(search ||
          deptFilter ||
          statusFilter ||
          projectFilter ||
          assigneeFilter ||
          priorityFilter ||
          dueFilter ||
          myTasks ||
          unassigned ||
          stale) && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setSearch("");
              setDeptFilter("");
              setStatusFilter("");
              setProjectFilter("");
              setAssigneeFilter("");
              setPriorityFilter("");
              setDueFilter("");
              setMyTasks(false);
              setUnassigned(false);
              setStale(false);
            }}
          >
            Clear All
          </button>
        )}
      </div>

      {view === "board" ? (
        <KanbanBoard
          tasks={searched}
          onMove={moveTask}
          onCardClick={openEdit}
          columns={boardColumns}
          showDepartment={isCeo}
        />
      ) : (
        <div className="table-card">
          {tableRows.length === 0 ? (
            <EmptyState
              icon={view === "bugs" ? "bug" : "tasks"}
              title={view === "bugs" ? "No bugs" : "No tasks found"}
              message={
                view === "bugs"
                  ? 'All clear — mark a task as "Bug" and it will show up in this list.'
                  : tasks.length === 0
                    ? "Create your first task and assign it to a team member."
                    : "No tasks match the current filters."
              }
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th>Assignee</th>
                      {isCeo && <th>Department</th>}
                      <th>Priority</th>
                      <th>Due date</th>
                      <th>Status</th>
                      <th style={{ width: 90 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {listPage.pageItems.map((t) => (
                      <tr
                        key={t.id}
                        className="clickable"
                        onClick={() => openEdit(t)}
                      >
                        <td>
                          <div className="cell-main">{t.title}</div>
                          <div className="cell-sub">
                            {t.projectName ?? "No project"}
                            {t.milestoneName &&
                              ` · ${milestoneLabel(t.milestoneName, t.milestoneHours)}`}
                          </div>
                        </td>
                        <td>
                          {t.assignee ? (
                            <div className="cell-person">
                              <div className="avatar sm">
                                {initials(t.assignee.name)}
                              </div>
                              <span>{t.assignee.name}</span>
                            </div>
                          ) : (
                            <span className="muted">Unassigned</span>
                          )}
                        </td>
                        {isCeo && (
                          <td>
                            <Tag>{t.departmentName}</Tag>
                          </td>
                        )}
                        <td>
                          <PriorityChip priority={t.priority} />
                        </td>
                        <td>
                          {t.dueDate ? (
                            <span
                              className={`deadline-cell${isOverdue(t) ? " overdue" : ""}`}
                            >
                              <Icon
                                name={isOverdue(t) ? "warning" : "calendar"}
                                size={13}
                              />
                              {formatDate(t.dueDate)}
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          <TaskStatusChip status={t.status} />
                        </td>
                        <td>
                          <div
                            className="row"
                            style={{ gap: 2, flexWrap: "nowrap" }}
                          >
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEdit(t);
                              }}
                              aria-label={`Edit ${t.title}`}
                              title="Edit"
                            >
                              <Icon name="edit" size={17} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeleting(t);
                              }}
                              aria-label={`Delete ${t.title}`}
                              title="Delete"
                            >
                              <Icon name="trash" size={17} />
                            </button>
                          </div>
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
                noun={view === "bugs" ? "bugs" : "tasks"}
              />
            </>
          )}
        </div>
      )}

      <Drawer
        open={drawer.open}
        title={drawer.editing ? "Task Details" : "Add Task"}
        onClose={closeDrawer}
        footer={
          <>
            {drawer.editing && (
              <button
                type="button"
                className="btn btn-danger"
                style={{ marginRight: "auto" }}
                onClick={() => setDeleting(drawer.editing)}
                disabled={saving}
              >
                Delete
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={closeDrawer}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="task-form"
              className="btn btn-primary"
              disabled={saving || !!hoursInfo.issue}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </>
        }
      >
        <form id="task-form" onSubmit={submit}>
          {formError && (
            <div className="form-error" role="alert">
              {formError}
            </div>
          )}
          {drawer.editing && (
            <div className="row spread" style={{ marginBottom: 16 }}>
              <TaskStatusChip status={drawer.editing.status} />
              {drawer.editing.dueDate && (
                <span
                  className={`deadline-cell${isOverdue(drawer.editing) ? " overdue" : ""}`}
                >
                  <Icon
                    name={isOverdue(drawer.editing) ? "warning" : "calendar"}
                    size={13}
                  />
                  {formatDate(drawer.editing.dueDate)}
                </span>
              )}
            </div>
          )}
          <div className="field">
            <label htmlFor="t-title">Title</label>
            <input
              id="t-title"
              className="input"
              required
              minLength={2}
              placeholder="e.g. Prepare sprint demo"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="t-desc">Description</label>
            <textarea
              id="t-desc"
              className="textarea"
              rows={3}
              placeholder="Optional details"
              value={form.description}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
              }
            />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="t-status">Status</label>
              <select
                id="t-status"
                className="select"
                value={form.status}
                onChange={(e) =>
                  setForm({ ...form, status: e.target.value as TaskStatus })
                }
              >
                {taskOptions.statuses.map((s) => (
                  <option key={s} value={s}>
                    {taskStatusLabel(s)}
                  </option>
                ))}
              </select>
              <span className="hint">"Bug" moves it to the Bugs list.</span>
            </div>
            <div className="field">
              <label htmlFor="t-priority">Priority</label>
              <select
                id="t-priority"
                className="select"
                value={form.priority}
                onChange={(e) =>
                  setForm({ ...form, priority: e.target.value as Priority })
                }
              >
                {taskOptions.priorities.map((pr) => (
                  <option key={pr} value={pr}>
                    {priorityLabel(pr)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {/* Not a question: a task is work on a project, and the project has
              a department already. Shown so it is clear where the task lands
              once a project is picked. */}
          <div className="field">
            <label htmlFor="t-dept">Department</label>
            <input
              id="t-dept"
              className="input"
              value={
                drawer.editing
                  ? drawer.editing.departmentName
                  : (selectedProject?.department.name ?? "Follows the project")
              }
              disabled
            />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="t-project">Project</label>
              <select
                id="t-project"
                className="select"
                required
                value={form.projectId}
                onChange={(e) =>
                  setForm({
                    ...form,
                    projectId: e.target.value,
                    milestoneId: "",
                    assigneeId: "",
                  })
                }
                // Where a task lives is fixed once it is filed: its hours were
                // budgeted against that milestone, and moving it would carry
                // them into another one without the check being re-run. The
                // server refuses it too.
                disabled={!!drawer.editing}
              >
                <option value="" disabled>
                  Select a project…
                </option>
                {optionProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="t-milestone">Milestone</label>
              <select
                id="t-milestone"
                className="select"
                required
                value={form.milestoneId}
                onChange={(e) =>
                  setForm({
                    ...form,
                    milestoneId: e.target.value,
                    assigneeId: "",
                  })
                }
                disabled={!!drawer.editing || !form.projectId}
              >
                <option value="" disabled>
                  {form.projectId
                    ? "Select a milestone…"
                    : "Select a project first"}
                </option>
                {milestoneOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="t-assignee">Assignee</label>
            <select
              id="t-assignee"
              className="select"
              value={form.assigneeId}
              onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
              disabled={!form.milestoneId}
            >
              <option value="">Unassigned</option>
              {assigneeOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            {form.milestoneId && (
              <span className="hint">
                Only members of the milestone team can be assigned.
              </span>
            )}
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="t-hours">Allocated hours</label>
              <input
                id="t-hours"
                className="input"
                type="number"
                min={0}
                placeholder="e.g. 8"
                value={form.allocatedHours}
                onChange={(e) =>
                  setForm({ ...form, allocatedHours: e.target.value })
                }
              />
              {hoursInfo.hint && <span className="hint">{hoursInfo.hint}</span>}
            </div>
            <div className="field">
              <label htmlFor="t-due">Due date</label>
              <input
                id="t-due"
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
              <label htmlFor="t-due-why">Why is the due date changing?</label>
              <input
                id="t-due-why"
                className="input"
                required
                minLength={3}
                maxLength={300}
                placeholder="e.g. client pushed the review by a week"
                value={form.dueDateReason}
                onChange={(e) =>
                  setForm({ ...form, dueDateReason: e.target.value })
                }
              />
              <span className="hint">
                {formatDate(drawer.editing!.dueDate ?? "")} → {form.dueDate || "—"}.
                It is recorded in the task's history.
              </span>
            </div>
          )}
          {hoursInfo.issue && (
            <div className="limit-msg" role="alert">
              <Icon name="warning" size={14} /> {hoursInfo.issue}
            </div>
          )}
        </form>
        {drawer.editing && (
          <TaskAttachmentsSection
            task={drawer.editing}
            onUpdated={(t) => {
              setTasks((prev) =>
                (prev ?? []).map((x) => (x.id === t.id ? t : x)),
              );
              // Keep the open drawer's task fresh so notes stay bound.
              setDrawer((d) =>
                d.editing?.id === t.id ? { ...d, editing: t } : d,
              );
            }}
          />
        )}
        {/* Last, after the details: history is what you scroll to,
            not what you land on. Only an existing task has one. */}
        {drawer.editing && (
          <>
            <div className="divider" />
            {/* A section heading, not a <label>: there is no form control
                under it for a label to belong to. */}
            <div className="section-label">Activity</div>
            <TaskHistory taskId={drawer.editing.id} />
          </>
        )}
      </Drawer>

      <TaskOptionsDrawer
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        options={taskOptions}
        onOptionsChanged={setTaskOptions}
        onTasksChanged={load}
      />

      <BugDrawer
        open={addingBug}
        onClose={() => setAddingBug(false)}
        onCreated={(t) => setTasks((prev) => [t, ...(prev ?? [])])}
      />

      <ConfirmDialog
        open={!!deleting}
        title={`Delete "${deleting?.title ?? ""}"?`}
        message="This permanently removes the task. This action cannot be undone."
        confirmLabel="Delete"
        danger
        busy={deleteBusy}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}
