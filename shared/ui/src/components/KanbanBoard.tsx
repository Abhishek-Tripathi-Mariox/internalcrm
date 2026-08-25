import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
} from "react";
import {
  PRIORITY_ORDER,
  TASK_STATUS_ORDER,
  priorityRank,
  type TaskDto,
  type TaskStatus,
} from "../../../types/src/index";
import {
  firstName,
  formatDate,
  initials,
  milestoneLabel,
  taskStatusLabel,
} from "../../../utils/src/index";
import { PriorityMiniChip } from "./chips";
import { Icon } from "../icons";

/** Custom columns borrow the "in flight" accent — see taskStatusCls. */
const CUSTOM_DOT = "var(--accent)";

const STATUS_DOTS: Record<TaskStatus, string> = {
  TODO: "var(--ink-3)",
  IN_PROGRESS: "var(--accent)",
  REVIEW: "var(--warn)",
  QA: "#4f46e5",
  DONE: "var(--good)",
  BUG: "var(--bad)",
};

function isOverdue(t: TaskDto): boolean {
  return (
    !!t.dueDate &&
    t.status !== "DONE" &&
    new Date(t.dueDate).getTime() < Date.now()
  );
}

/**
 * Drag-and-drop kanban board over the five workflow columns (BUG tasks are
 * excluded — they live in their own Bugs list). Shared by the Tasks page and
 * the project-detail Tasks tab.
 */
export function KanbanBoard({
  tasks,
  onMove,
  onCardClick,
  columns,
  showProject = true,
  showDepartment = false,
}: {
  tasks: TaskDto[];
  onMove: (task: TaskDto, status: string) => void;
  onCardClick?: (task: TaskDto) => void;
  /** Hide the project row when every card belongs to the same project. */
  /** Board columns, in order. Defaults to the built-in workflow when the
   *  caller has not loaded the team's custom statuses yet. */
  columns?: string[];
  showProject?: boolean;
  showDepartment?: boolean;
}) {
  const statusColumns =
    columns && columns.length > 0 ? columns : TASK_STATUS_ORDER;
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  /**
   * A vertical wheel pans the board sideways once the column under the pointer
   * has nothing left to scroll.
   *
   * Columns scroll vertically on their own, which left the board with no way
   * to move sideways except finding a thin scrollbar at the bottom of a tall
   * page. Hovering a column that can still scroll keeps the old behaviour;
   * everywhere else the wheel does the thing there is actually room for.
   */
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const onWheel = (e: WheelEvent) => {
      // A real sideways gesture (trackpad, tilt wheel) already does the job.
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (wrap.scrollWidth <= wrap.clientWidth) return;

      const body = (e.target as HTMLElement | null)?.closest?.(".kanban-col-body");
      if (body instanceof HTMLElement && body.scrollHeight > body.clientHeight) {
        const atTop = body.scrollTop <= 0 && e.deltaY < 0;
        const atEnd =
          Math.ceil(body.scrollTop + body.clientHeight) >= body.scrollHeight &&
          e.deltaY > 0;
        // Still room in the column — that is what the wheel was aimed at.
        if (!atTop && !atEnd) return;
      }

      e.preventDefault();
      wrap.scrollLeft += e.deltaY;
    };

    // Not passive: the whole point is to take the vertical scroll over.
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => wrap.removeEventListener("wheel", onWheel);
  }, []);

  const byStatus = useMemo(() => {
    const map: Record<string, TaskDto[]> = {};
    for (const key of statusColumns) map[key] = [];
    for (const t of tasks) map[t.status]?.push(t);
    for (const key of statusColumns) {
      map[key].sort((a, b) => {
        // Most urgent priority first, then earliest due date.
        // Custom priorities rank below Low rather than above Critical.
        const p =
          priorityRank(a.priority, PRIORITY_ORDER) -
          priorityRank(b.priority, PRIORITY_ORDER);
        if (p !== 0) return p;
        const ad = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
        const bd = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
        return ad - bd;
      });
    }
    return map;
  }, [tasks, statusColumns]);

  const onCardDragStart = (e: DragEvent, task: TaskDto) => {
    e.dataTransfer.setData("text/plain", task.id);
    e.dataTransfer.effectAllowed = "move";
    setDragId(task.id);
  };

  const onColDrop = (e: DragEvent, status: string) => {
    e.preventDefault();
    const id = e.dataTransfer.getData("text/plain");
    setOverCol(null);
    setDragId(null);
    const task = tasks.find((t) => t.id === id);
    if (task && task.status !== status) onMove(task, status);
  };

  return (
    <div className="kanban-wrap" ref={wrapRef}>
      {/* The column count drives the grid width, so extra statuses extend the
          horizontal scroll rather than wrapping onto a second row. */}
      <div
        className="kanban"
        style={
          { ["--kanban-cols" as string]: statusColumns.length } as CSSProperties
        }
      >
        {statusColumns.map((status) => (
          <div
            key={status}
            className={`kanban-col${overCol === status ? " drag-over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (overCol !== status) setOverCol(status);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setOverCol((c) => (c === status ? null : c));
              }
            }}
            onDrop={(e) => onColDrop(e, status)}
          >
            <div className="kanban-col-head">
              <span
                className="kanban-dot"
                style={{
                  background: STATUS_DOTS[status as TaskStatus] ?? CUSTOM_DOT,
                }}
              />
              {taskStatusLabel(status)}
              <span className="count">{byStatus[status].length}</span>
            </div>
            <div className="kanban-col-body">
              {byStatus[status].length === 0 && (
                <div className="kanban-empty">Drop tasks here</div>
              )}
              {byStatus[status].map((t) => (
                <div
                  key={t.id}
                  className={`kanban-card${dragId === t.id ? " dragging" : ""}`}
                  draggable
                  onDragStart={(e) => onCardDragStart(e, t)}
                  onDragEnd={() => {
                    setDragId(null);
                    setOverCol(null);
                  }}
                  onClick={onCardClick ? () => onCardClick(t) : undefined}
                  role={onCardClick ? "button" : undefined}
                  tabIndex={onCardClick ? 0 : undefined}
                  onKeyDown={
                    onCardClick
                      ? (e) => {
                          if (e.key === "Enter") onCardClick(t);
                        }
                      : undefined
                  }
                  style={onCardClick ? undefined : { cursor: "grab" }}
                >
                  <div
                    className="row spread"
                    style={{ gap: 8, flexWrap: "nowrap" }}
                  >
                    <div className="kc-title">{t.title}</div>
                    <PriorityMiniChip priority={t.priority} />
                  </div>
                  {showDepartment && (
                    <div className="kc-dept">{t.departmentName}</div>
                  )}
                  <div className="kc-fields">
                    {showProject && (
                      <div className="kc-field">
                        <span className="kc-key">Project</span>
                        <span className="kc-val">
                          <span className="txt">
                            {t.projectName ?? <span className="muted">—</span>}
                          </span>
                        </span>
                      </div>
                    )}
                    <div className="kc-field">
                      <span className="kc-key">Milestone</span>
                      <span className="kc-val">
                        <span className="txt">
                          {t.milestoneName ? (
                            milestoneLabel(t.milestoneName, t.milestoneHours)
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </span>
                      </span>
                    </div>
                  </div>
                  <div className="kc-footer">
                    <span
                      className="row"
                      style={{ gap: 8, flexWrap: "nowrap", minWidth: 0 }}
                    >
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
                        <span className="muted" style={{ fontSize: 12 }}>
                          No due date
                        </span>
                      )}
                      {t.allocatedHours > 0 && (
                        <span className="mini-chip mc-neutral">
                          {t.allocatedHours}h
                        </span>
                      )}
                    </span>
                    {t.assignee ? (
                      <span className="kc-assignee" title={t.assignee.name}>
                        <span
                          className="avatar sm"
                          style={{
                            width: 22,
                            height: 22,
                            fontSize: 9,
                            borderRadius: 7,
                          }}
                        >
                          {initials(t.assignee.name)}
                        </span>
                        <span className="txt">
                          {firstName(t.assignee.name)}
                        </span>
                      </span>
                    ) : (
                      <span className="muted" style={{ fontSize: 11.5 }}>
                        Unassigned
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
