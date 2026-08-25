import { useEffect, useMemo, useState } from "react";
import {
  PRIORITY_ORDER,
  priorityRank,
  type TaskDto,
  type TeamMemberDto,
} from "../../../types/src/index";
import {
  formatDate,
  milestoneLabel,
  priorityLabel,
  taskStatusLabel,
} from "../../../utils/src/index";
import { api, ApiError } from "../api";
import { useTaskOptions } from "../taskOptions";
import { KanbanBoard } from "../components/KanbanBoard";
import { useToast } from "../components/Toast";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { AddTeamMemberDrawer } from "../components/AddTeamMemberDrawer";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MemberDetailDrawer } from "../components/MemberDetailDrawer";
import { MemberTimesheetDrawer } from "../components/MemberTimesheetDrawer";
import {
  PasswordResetDrawer,
  type ResetTarget,
} from "../components/PasswordResetDrawer";
import { TaskOptionsDrawer } from "../components/TaskOptionsDrawer";
import { TeamTaskDrawer } from "../components/TeamTaskDrawer";
import { PageHeader } from "../components/PageHeader";
import { Pagination, usePagination } from "../components/Pagination";
import { StatCard } from "../components/StatCard";
import { TaskDetailDrawer } from "../components/TaskDetailDrawer";
import { EmptyState, ErrorState, LoadingBlock } from "../components/States";
import {
  PriorityChip,
  TaskStatusChip,
  UserStatusChip,
} from "../components/chips";
import { Icon } from "../icons";

function isOverdue(t: TaskDto): boolean {
  return (
    !!t.dueDate &&
    t.status !== "DONE" &&
    new Date(t.dueDate).getTime() < Date.now()
  );
}

/**
 * Team lead view: the people reporting to them plus every task those people
 * (and the lead) are working on. Read-only by design — a lead updates their
 * own tasks from My Tasks, and reassignment stays with the manager.
 */
export function MyTeamPage() {
  const { user } = useAuth();
  const [members, setMembers] = useState<TeamMemberDto[] | null>(null);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [resetting, setResetting] = useState<ResetTarget | null>(null);
  const [sheetFor, setSheetFor] = useState<{ id: string; name: string } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [addingMember, setAddingMember] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [view, setView] = useState<"board" | "list" | "bugs">("board");
  const {
    options: taskOptions,
    setOptions: setTaskOptions,
    boardColumns,
  } = useTaskOptions();
  const { toast } = useToast();
  const [taskDetail, setTaskDetail] = useState<TaskDto | null>(null);

  // A lead can hand work to their own team; the drawer and the server both
  // limit the assignee to their own reports.
  const [addOpen, setAddOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  // Set when the lead opens a task for editing; null means "create new".
  const [editing, setEditing] = useState<TaskDto | null>(null);

  const load = async () => {
    setError(null);
    try {
      const [m, t] = await Promise.all([
        api.get<{ items: TeamMemberDto[] }>("/my/team"),
        api.get<{ items: TaskDto[] }>("/my/team/tasks"),
      ]);
      setMembers(m.items);
      setTasks(t.items);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load your team.",
      );
    }
  };

  useEffect(() => {
    load();
  }, []);

  const removeMember = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      await api.delete(`/my/team/members/${removing.id}`);
      toast("success", `${removing.name} no longer reports to you.`);
      // The person stays employed — only the reporting line goes.
      if (selected === removing.id) setSelected("");
      setRemoving(null);
      await load();
    } catch (err) {
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not remove that member.",
      );
    } finally {
      setRemoveBusy(false);
    }
  };

  const visibleTasks = useMemo(
    () => (selected ? tasks.filter((t) => t.assignee?.id === selected) : tasks),
    [tasks, selected],
  );

  // Bugs live outside the board columns, same as everywhere else.
  const bugs = useMemo(
    () =>
      [...visibleTasks.filter((t) => t.status === "BUG")].sort((a, b) => {
        const p =
          priorityRank(a.priority, PRIORITY_ORDER) -
          priorityRank(b.priority, PRIORITY_ORDER);
        if (p !== 0) return p;
        const ad = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
        const bd = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
        return ad - bd;
      }),
    [visibleTasks],
  );
  const rows = view === "bugs" ? bugs : visibleTasks;
  const listPage = usePagination(rows, 10, `${selected}|${view}`);

  /**
   * Dragging a card moves it to another status. A lead may do this for their
   * whole team, through the scoped team endpoint — the server still refuses
   * anything outside their reach.
   */
  const moveTask = async (task: TaskDto, status: string) => {
    if (task.status === status) return;
    const previous = task.status;
    setTasks((prev) =>
      prev.map((t) => (t.id === task.id ? { ...t, status } : t)),
    );
    try {
      const res = await api.patch<{ item: TaskDto }>(
        `/my/team/tasks/${task.id}`,
        { status },
      );
      setTasks((prev) => prev.map((t) => (t.id === task.id ? res.item : t)));
      toast("success", `"${task.title}" updated.`);
    } catch (err) {
      setTasks((prev) =>
        prev.map((t) => (t.id === task.id ? { ...t, status: previous } : t)),
      );
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not move the task.",
      );
    }
  };

  const stats = useMemo(
    () => ({
      size: members?.length ?? 0,
      pending: (members ?? []).reduce((s, m) => s + m.pendingTasks, 0),
      completed: (members ?? []).reduce((s, m) => s + m.completedTasks, 0),
      overdue: tasks.filter(isOverdue).length,
    }),
    [members, tasks],
  );

  // Members page client-side: the stat cards above sum the whole team, so the
  // full list has to be loaded anyway.
  const memberPage = usePagination(members ?? [], 8);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!members) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="My Team"
        subtitle="Everyone reporting to you, and what they are working on."
        actions={
          <>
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
        }
        chips={
          <>
            {user?.department && (
              <span className="chip accent">{user.department.name}</span>
            )}
            <span className="chip">Team Lead</span>
          </>
        }
      />

      <div className="grid-cards">
        <StatCard
          label="Team members"
          value={stats.size}
          icon="users"
          tint="blue"
        />
        <StatCard
          label="Pending tasks"
          value={stats.pending}
          icon="tasks"
          tint="warm"
        />
        <StatCard
          label="Completed tasks"
          value={stats.completed}
          icon="check"
        />
        <StatCard
          label="Overdue"
          value={stats.overdue}
          icon="warning"
          tint="red"
        />
      </div>

      {members.length === 0 ? (
        <div className="card">
          <EmptyState
            icon="users"
            title="No team members yet"
            message="Add people from your department, or wait for your manager to assign them."
          />
          <div className="row" style={{ justifyContent: "center", paddingBottom: 16 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setAddingMember(true)}
            >
              <Icon name="plus" size={16} /> Add team member
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="section-head">
            <h2>Members</h2>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setAddingMember(true)}
            >
              <Icon name="plus" size={16} /> Add member
            </button>
          </div>
          <div
            className="dept-cards"
            style={{
              gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
            }}
          >
            {memberPage.pageItems.map((m) => {
              const total = m.pendingTasks + m.completedTasks;
              const pct =
                total > 0 ? Math.round((m.completedTasks / total) * 100) : 0;
              const active = selected === m.id;
              return (
                <div
                  key={m.id}
                  className={`dept-card${active ? " active-dept" : ""}`}
                  role="button"
                  tabIndex={0}
                  style={{ cursor: "pointer" }}
                  onClick={() => setSelected(active ? "" : m.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setSelected(active ? "" : m.id);
                  }}
                >
                  <div className="row spread">
                    <div
                      className="row"
                      style={{ gap: 12, flexWrap: "nowrap", minWidth: 0 }}
                    >
                      <Avatar name={m.name} src={m.avatarUrl} size={38} />
                      <div style={{ minWidth: 0 }}>
                        <div className="dept-name">{m.name}</div>
                        <div className="dept-meta">
                          {m.title ?? "Team member"}
                        </div>
                      </div>
                    </div>
                    <div
                      className="row"
                      style={{ gap: 4, flexWrap: "nowrap" }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <UserStatusChip status={m.status} />
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setViewing(m.id)}
                        aria-label={`View ${m.name}`}
                        title="View details"
                      >
                        <Icon name="eye" size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setSheetFor({ id: m.id, name: m.name })}
                        aria-label={`Day-wise record for ${m.name}`}
                        title="Day-wise record"
                      >
                        <Icon name="calendar" size={16} />
                      </button>
                      {/* A lead can unlock their own people without waiting
                          for a request to come through the bell. */}
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() =>
                          setResetting({
                            id: m.id,
                            name: m.name,
                            email: m.email,
                          })
                        }
                        aria-label={`Reset password for ${m.name}`}
                        title="Reset password"
                      >
                        <Icon name="lock" size={16} />
                      </button>
                      {/* Takes them off this team, nothing more — the account
                          and their work are untouched. */}
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setRemoving({ id: m.id, name: m.name })}
                        aria-label={`Remove ${m.name} from your team`}
                        title="Remove from team"
                      >
                        <Icon name="close" size={16} />
                      </button>
                    </div>
                  </div>
                  <div>
                    <div className="progress-meta">
                      <span>
                        {m.completedTasks} done · {m.pendingTasks} open
                      </span>
                      <span className="pct">{pct}%</span>
                    </div>
                    <div className="progress">
                      <span style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <Pagination
            page={memberPage.page}
            pageSize={memberPage.pageSize}
            total={memberPage.total}
            onPage={memberPage.setPage}
            noun="members"
          />
        </>
      )}

      <div className="section-head">
        <h2>{selected ? "Selected member’s tasks" : "Team tasks"}</h2>
        <div className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
          {selected && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setSelected("")}
            >
              Show all
            </button>
          )}
          <div
            className="view-toggle"
            role="tablist"
            aria-label="Team tasks view"
          >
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
                view !== "bugs" && bugs.length > 0
                  ? { color: "var(--bad)" }
                  : undefined
              }
            >
              <Icon name="bug" size={15} /> Bugs
              {bugs.length > 0 ? ` · ${bugs.length}` : ""}
            </button>
          </div>
        </div>
      </div>

      {view === "board" ? (
        visibleTasks.filter((t) => t.status !== "BUG").length === 0 ? (
          <div className="card">
            <EmptyState
              icon="tasks"
              title="No tasks"
              message="Nothing is assigned to your team right now."
            />
          </div>
        ) : (
          <KanbanBoard
            tasks={visibleTasks.filter((t) => t.status !== "BUG")}
            onMove={moveTask}
            onCardClick={setTaskDetail}
            columns={boardColumns}
          />
        )
      ) : (
        <div className="table-card">
          {rows.length === 0 ? (
            <EmptyState
              icon={view === "bugs" ? "bug" : "tasks"}
              title={view === "bugs" ? "No bugs" : "No tasks"}
              message={
                view === "bugs"
                  ? "All clear — bugs assigned to your team show up here."
                  : "Nothing is assigned to your team right now."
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
                      <th>Priority</th>
                      <th>Due date</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {listPage.pageItems.map((t) => (
                      <tr
                        key={t.id}
                        className="clickable"
                        tabIndex={0}
                        onClick={() => setTaskDetail(t)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") setTaskDetail(t);
                        }}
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
                              <Avatar name={t.assignee.name} size={28} />
                              <span>
                                {t.assignee.id === user?.id
                                  ? `${t.assignee.name} (you)`
                                  : t.assignee.name}
                              </span>
                            </div>
                          ) : (
                            <span className="muted">Unassigned</span>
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
                noun="tasks"
              />
            </>
          )}
        </div>
      )}

      <TeamTaskDrawer
        open={addOpen || !!editing}
        task={editing}
        onClose={() => {
          setAddOpen(false);
          setEditing(null);
        }}
        onSaved={load}
        options={taskOptions}
      />

      {/* A lead can look, but not edit — that stays with the manager. */}
      <AddTeamMemberDrawer
        open={addingMember}
        onClose={() => setAddingMember(false)}
        onAdded={() => void load()}
      />

      <ConfirmDialog
        open={!!removing}
        title="Remove from your team?"
        message={`${removing?.name ?? "They"} will stop reporting to you. Their account, tasks and hours stay exactly as they are.`}
        confirmLabel="Remove"
        danger
        busy={removeBusy}
        onConfirm={() => void removeMember()}
        onCancel={() => setRemoving(null)}
      />

      <MemberDetailDrawer
        memberId={viewing}
        source="team"
        onClose={() => setViewing(null)}
      />

      <MemberTimesheetDrawer member={sheetFor} onClose={() => setSheetFor(null)} />

      <PasswordResetDrawer
        target={resetting}
        onClose={() => setResetting(null)}
      />

      <TaskOptionsDrawer
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        options={taskOptions}
        onOptionsChanged={setTaskOptions}
        onTasksChanged={load}
      />

      {/* A lead can move their own card; a team member's status stays that
          member's call — the drawer is read-only for those. */}
      <TaskDetailDrawer
        task={taskDetail}
        onClose={() => setTaskDetail(null)}
        onEdit={(t) => {
          setTaskDetail(null);
          setEditing(t);
        }}
      />
    </>
  );
}
