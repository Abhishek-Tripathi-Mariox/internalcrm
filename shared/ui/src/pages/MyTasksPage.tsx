import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ALL_TASK_STATUSES,
  PRIORITY_ORDER,
  priorityRank,
  type Paginated,
  type TaskDto,
  type TaskStatus,
} from "../../../types/src/index";
import {
  formatDate,
  milestoneLabel,
  taskStatusLabel,
} from "../../../utils/src/index";
import { api, ApiError } from "../api";
import { useTaskOptions } from "../taskOptions";
import { KanbanBoard } from "../components/KanbanBoard";
import { TaskOptionsDrawer } from "../components/TaskOptionsDrawer";
import { TeamTaskDrawer } from "../components/TeamTaskDrawer";
import { PageHeader } from "../components/PageHeader";
import { Pagination } from "../components/Pagination";
import { EmptyState, ErrorState, LoadingBlock } from "../components/States";
import { TaskDetailDrawer } from "../components/TaskDetailDrawer";
import { PriorityChip, Tag, TaskStatusChip } from "../components/chips";
import { useAuth } from "../auth";
import { useToast } from "../components/Toast";
import { Icon } from "../icons";

const PAGE_SIZE = 10;

type View = "board" | "list" | "bugs";

function isOverdue(t: TaskDto): boolean {
  return (
    !!t.dueDate &&
    t.status !== "DONE" &&
    new Date(t.dueDate).getTime() < Date.now()
  );
}

/**
 * Employee view of their own tasks, with the same Board / List / Bugs toggle
 * the manager and CEO portals use.
 *
 * The board and the bug list need every task to place cards and sort by
 * priority, so those views fetch the whole (already self-scoped) set; the
 * list view pages on the server. Only the assignee's own status changes are
 * allowed — everything else about a task stays with the manager.
 */
export function MyTasksPage() {
  const { toast } = useToast();
  const [view, setView] = useState<View>("board");
  const [tasks, setTasks] = useState<TaskDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskDto | null>(null);
  const { options, setOptions, boardColumns } = useTaskOptions();
  const { user } = useAuth();
  // A team lead works out of this page too, and can hand work to their team
  // and shape the vocabulary — an employee can do neither.
  const isLead = user?.role === "TEAM_LEAD";
  /**
   * Only a lead raises work for other people, so only a lead has a second
   * pile to look at. An employee's tasks are all assigned to them.
   */
  const [createdByMe, setCreatedByMe] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  /**
   * The task a lead is editing. A lead holds work of their own, and it is
   * theirs to reshape — the title, the hours, the deadline — the same as any
   * task they handed to somebody on their team. Null means "create new".
   */
  const [editing, setEditing] = useState<TaskDto | null>(null);

  const load = async () => {
    setError(null);
    try {
      // Work I hold, or work I handed out — never both at once, because a
      // board mixing the two answers neither question.
      const scope = createdByMe ? "&scope=created" : "";
      if (view === "list") {
        const res = await api.get<Paginated<TaskDto>>(
          `/my/tasks?page=${page}&pageSize=${PAGE_SIZE}${scope}`,
        );
        setTasks(res.items);
        setTotal(res.total);
      } else {
        const res = await api.get<{ items: TaskDto[] }>(`/my/tasks?a=1${scope}`);
        setTasks(res.items);
        setTotal(res.items.length);
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load your tasks.",
      );
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, page, createdByMe]);

  // Global search links here with ?task=<id>; open that record, then drop
  // the param so a refresh does not reopen it.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const id = searchParams.get("task");
    if (!id || !tasks) return;
    const hit = tasks.find((x) => x.id === id);
    if (hit) setDetail(hit);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, tasks]);

  const updateStatus = async (task: TaskDto, status: string) => {
    if (task.status === status) return;
    const previous = task.status;
    setBusyId(task.id);
    // Optimistic: the board should move the card immediately.
    setTasks(
      (prev) =>
        prev?.map((t) => (t.id === task.id ? { ...t, status } : t)) ?? null,
    );
    try {
      const res = await api.patch<{ item: TaskDto }>(`/my/tasks/${task.id}`, {
        status,
      });
      setTasks(
        (prev) => prev?.map((t) => (t.id === task.id ? res.item : t)) ?? null,
      );
      setDetail((cur) => (cur?.id === task.id ? res.item : cur));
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
        err instanceof ApiError ? err.message : "Could not update the task.",
      );
    } finally {
      setBusyId(null);
    }
  };

  // Bugs are sorted most urgent first, then soonest due — same as the CEO page.
  const bugs = useMemo(
    () =>
      [...(tasks ?? []).filter((t) => t.status === "BUG")].sort((a, b) => {
        const p = priorityRank(a.priority) - priorityRank(b.priority);
        if (p !== 0) return p;
        const ad = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
        const bd = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
        return ad - bd;
      }),
    [tasks],
  );

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!tasks) return <LoadingBlock />;

  const rows = view === "bugs" ? bugs : tasks;

  return (
    <>
      <PageHeader
        title="My Tasks"
        subtitle={
          createdByMe
            ? "Work you raised, whoever is holding it now."
            : "Tasks assigned to you. Drag a card to move it, or open one for the full brief."
        }
        actions={
          <>
            {isLead && (
              <>
                {/* Two piles, one at a time: what I hold, and what I handed
                    out. A lead who raised a task keeps finding it even after
                    it moves to somebody outside their team. */}
                <div className="view-toggle" role="tablist" aria-label="Which tasks">
                  <button
                    type="button"
                    className={!createdByMe ? "active" : ""}
                    onClick={() => {
                      setCreatedByMe(false);
                      setPage(1);
                    }}
                  >
                    Assigned to me
                  </button>
                  <button
                    type="button"
                    className={createdByMe ? "active" : ""}
                    onClick={() => {
                      setCreatedByMe(true);
                      setPage(1);
                    }}
                  >
                    Created by me
                  </button>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setOptionsOpen(true)}
                >
                  <Icon name="settings" size={16} />
                  Task Options
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setAddOpen(true)}
                >
                  <Icon name="plus" size={16} />
                  Add Task
                </button>
              </>
            )}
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
                onClick={() => {
                  setPage(1);
                  setView("list");
                }}
              >
                <Icon name="list" size={15} /> List
              </button>
              <button
                type="button"
                className={view === "bugs" ? "active" : ""}
                onClick={() => setView("bugs")}
                style={
                  view !== "bugs" && bugs.length > 0
                    ? { color: "var(--bad)" }
                    : undefined
                }
              >
                <Icon name="bug" size={15} /> Bugs
                {bugs.length > 0 ? ` · ${bugs.length}` : ""}
              </button>
            </div>
          </>
        }
      />

      {view === "board" ? (
        tasks.filter((t) => t.status !== "BUG").length === 0 ? (
          <div className="card">
            <EmptyState
              icon="tasks"
              title="No tasks assigned"
              message="When work is assigned to you, it will show up here."
            />
          </div>
        ) : (
          <KanbanBoard
            tasks={tasks.filter((t) => t.status !== "BUG")}
            onMove={updateStatus}
            onCardClick={setDetail}
            columns={boardColumns}
          />
        )
      ) : (
        <div className="table-card">
          {rows.length === 0 ? (
            <EmptyState
              icon={view === "bugs" ? "bug" : "tasks"}
              title={view === "bugs" ? "No bugs" : "No tasks assigned"}
              message={
                view === "bugs"
                  ? "All clear — bugs assigned to you show up here."
                  : "When work is assigned to you, it will show up here."
              }
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th>Project</th>
                      <th>Priority</th>
                      <th>Due date</th>
                      <th>Status</th>
                      <th style={{ width: 160 }}>Update</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((t) => (
                      <tr
                        key={t.id}
                        className="clickable"
                        tabIndex={0}
                        onClick={() => setDetail(t)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") setDetail(t);
                        }}
                      >
                        <td>
                          <div className="cell-main">{t.title}</div>
                          {t.description && (
                            <div className="cell-sub">{t.description}</div>
                          )}
                          {t.attachments.length > 0 && (
                            <div
                              className="cell-sub row"
                              style={{ gap: 4, flexWrap: "nowrap" }}
                            >
                              <Icon name="file" size={12} />
                              {t.attachments.length} attachment
                              {t.attachments.length === 1 ? "" : "s"}
                            </div>
                          )}
                        </td>
                        <td>
                          {t.projectName ? (
                            <Tag>{t.projectName}</Tag>
                          ) : (
                            <span className="muted">—</span>
                          )}
                          {t.milestoneName && (
                            <div className="cell-sub">
                              {milestoneLabel(t.milestoneName, t.milestoneHours)}
                            </div>
                          )}
                        </td>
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
                        <td onClick={(e) => e.stopPropagation()}>
                          <select
                            className="select"
                            value={t.status}
                            disabled={busyId === t.id}
                            onChange={(e) => updateStatus(t, e.target.value)}
                            aria-label={`Update status of ${t.title}`}
                          >
                            {options.statuses.map((s) => (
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
              {/* Only the list view pages on the server; bugs are a filtered
                  slice of the full set the board already loaded. */}
              {view === "list" && (
                <Pagination
                  page={page}
                  pageSize={PAGE_SIZE}
                  total={total}
                  onPage={setPage}
                  noun="tasks"
                />
              )}
            </>
          )}
        </div>
      )}

      {isLead && (
        <>
          <TeamTaskDrawer
            open={addOpen || !!editing}
            task={editing}
            onClose={() => {
              setAddOpen(false);
              setEditing(null);
            }}
            onSaved={load}
            options={options}
          />
          <TaskOptionsDrawer
            open={optionsOpen}
            onClose={() => setOptionsOpen(false)}
            options={options}
            onOptionsChanged={setOptions}
            onTasksChanged={load}
          />
        </>
      )}

      <TaskDetailDrawer
        task={detail}
        onClose={() => setDetail(null)}
        onStatusChange={updateStatus}
        /* Offered on the lead's own work only. The other pile is what they
           raised for other people, and once a task has moved to somebody
           outside their team it is no longer theirs to change. */
        onEdit={
          isLead && detail?.assignee?.id === user?.id
            ? (t) => {
                setDetail(null);
                setEditing(t);
              }
            : undefined
        }
        onUpdated={(t) => {
          setTasks((prev) => prev?.map((x) => (x.id === t.id ? t : x)) ?? null);
          setDetail(t);
        }}
        busy={busyId === detail?.id}
      />
    </>
  );
}
