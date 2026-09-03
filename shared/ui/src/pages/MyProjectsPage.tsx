import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  crApprovedHours,
  type ProjectDocumentDto,
  type Paginated,
  type ProjectDto,
  type TaskDto,
} from "../../../types/src/index";
import {
  formatDate,
  formatHours,
  formatINR,
  initials,
  milestoneLabel,
} from "../../../utils/src/index";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { Drawer } from "../components/Drawer";
import { FilePreview } from "../components/FilePreview";
import { NewProjectDrawer } from "./NewProjectDrawer";
import { PageHeader } from "../components/PageHeader";
import { Pagination } from "../components/Pagination";
import { TaskDetailDrawer } from "../components/TaskDetailDrawer";
import { EmptyState, ErrorState, LoadingBlock } from "../components/States";
import { ProjectStatusChip, Tag, TaskStatusChip } from "../components/chips";
import { Icon } from "../icons";

const DAY = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 9;

const MILESTONE_LABEL: Record<string, string> = {
  NOT_STARTED: "Not started",
  IN_PROGRESS: "In progress",
  COMPLETED: "Completed",
};

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/**
 * Employee view: only projects assigned to the signed-in user. Everything the
 * detail drawer shows comes from /my/projects — employees are not allowed to
 * call the manager project endpoints, so nothing here needs them.
 */
export function MyProjectsPage() {
  const { user } = useAuth();
  const [data, setData] = useState<Paginated<ProjectDto> | null>(null);
  const [page, setPage] = useState(1);
  const [myTasks, setMyTasks] = useState<TaskDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDto | null>(null);
  const [taskDetail, setTaskDetail] = useState<TaskDto | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{
    name: string;
    url: string;
    size: number;
  } | null>(null);
  const [filing, setFiling] = useState(false);
  /**
   * Whether this lead may file a project.
   *
   * Asked rather than worked out here: which departments may is a server rule,
   * and a copy of it in the UI is a second place for it to be wrong. The
   * delivery-context route answers with the same permission the create route
   * applies, so a button that appears is a button that works.
   */
  const [canFile, setCanFile] = useState(false);

  useEffect(() => {
    if (user?.role !== "TEAM_LEAD") return;
    api
      .get("/projects/delivery-context")
      .then(() => setCanFile(true))
      .catch(() => setCanFile(false));
  }, [user?.role]);

  // Projects page server-side; the task list stays whole because the drawer
  // needs "my tasks in this project" for whichever card is opened.
  const load = async (p = page) => {
    setError(null);
    try {
      const [projectsRes, tasksRes] = await Promise.all([
        api.get<Paginated<ProjectDto>>(
          `/my/projects?page=${p}&pageSize=${PAGE_SIZE}`,
        ),
        api.get<{ items: TaskDto[] }>("/my/tasks"),
      ]);
      setData(projectsRes);
      setMyTasks(tasksRes.items);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load your projects.",
      );
    }
  };

  useEffect(() => {
    load(page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Global search links here with ?project=<id>; open that record, then drop
  // the param so a refresh does not reopen it.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const id = searchParams.get("project");
    // `data` is the loaded page; `projects` is derived after the early returns.
    if (!id || !data) return;
    const hit = data.items.find((x) => x.id === id);
    if (hit) setDetail(hit);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, data]);

  const derived = useMemo(() => {
    if (!detail) return null;
    const crHours = crApprovedHours(detail);
    const totalAll = detail.totalHours + crHours;
    const pct =
      totalAll > 0 ? Math.round((detail.usedHours / totalAll) * 100) : 0;
    const daysRemaining = detail.deadline
      ? Math.ceil((new Date(detail.deadline).getTime() - Date.now()) / DAY)
      : null;
    return {
      crHours,
      totalAll,
      pct,
      over: detail.usedHours > totalAll,
      remaining: Math.max(0, totalAll - detail.usedHours),
      daysRemaining,
      tasks: myTasks.filter((t) => t.projectId === detail.id),
    };
  }, [detail, myTasks]);

  if (error) return <ErrorState message={error} onRetry={() => load(page)} />;
  if (!data) return <LoadingBlock />;
  const projects = data.items;

  return (
    <>
      <PageHeader
        title="My Projects"
        subtitle="Projects you are assigned to. Open one for milestones, team and documents."
        actions={
          canFile && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setFiling(true)}
            >
              <Icon name="plus" size={16} /> New Project
            </button>
          )
        }
      />
      {data.total === 0 ? (
        <div className="card">
          <EmptyState
            icon="briefcase"
            title="No projects assigned"
            message={
              canFile
                ? "Nothing yet. Use New Project to file one — a won deal becomes a project here."
                : "When a manager assigns you to a project, it will show up here."
            }
          />
        </div>
      ) : (
        <>
          <div
            className="dept-cards"
            style={{
              gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
            }}
          >
            {projects.map((p) => {
              const totalAll = p.totalHours + crApprovedHours(p);
              const pct =
                totalAll > 0 ? Math.round((p.usedHours / totalAll) * 100) : 0;
              const over = pct > 100;
              const mine = myTasks.filter((t) => t.projectId === p.id).length;
              return (
                <div
                  key={p.id}
                  className="dept-card"
                  role="button"
                  tabIndex={0}
                  style={{ cursor: "pointer" }}
                  onClick={() => setDetail(p)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setDetail(p);
                  }}
                >
                  <div className="row spread">
                    <div className="dept-icon">
                      <Icon name="briefcase" />
                    </div>
                    <ProjectStatusChip status={p.status} />
                  </div>
                  <div>
                    <div className="dept-name">{p.name}</div>
                    <div className="project-code">
                      {p.code ?? "—"}
                      {p.clientName && ` · ${p.clientName}`}
                    </div>
                    {p.description && (
                      <div className="dept-meta">{p.description}</div>
                    )}
                  </div>
                  <div>
                    <div className={`progress-meta${over ? " over" : ""}`}>
                      <span>
                        {formatHours(p.usedHours)}h / {formatHours(totalAll)}h
                      </span>
                      <span className="pct">{pct}%</span>
                    </div>
                    <div className={`progress${over ? " over" : ""}`}>
                      <span style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  </div>
                  <div className="row spread" style={{ gap: 10 }}>
                    <span className="row" style={{ gap: 10, minWidth: 0 }}>
                      <Tag>{p.department.name}</Tag>
                      <span className="muted" style={{ fontSize: 13 }}>
                        {mine} of my task{mine === 1 ? "" : "s"} ·{" "}
                        {p.memberCount} member
                        {p.memberCount === 1 ? "" : "s"}
                      </span>
                    </span>
                    {/* The server says who may: the routes behind this page
                        refuse anyone else, and a link that 403s is worse than
                        no link. */}
                    {p.canManage && (
                      <Link
                        to={`/employee/projects/${p.id}`}
                        className="btn btn-sm"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Icon name="edit" size={14} /> Manage
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <Pagination
            page={data.page}
            pageSize={data.pageSize}
            total={data.total}
            onPage={setPage}
            noun="projects"
          />
        </>
      )}

      {/* ---- Project details (read-only) ---- */}
      <Drawer
        open={!!detail}
        title={detail?.name ?? ""}
        onClose={() => setDetail(null)}
        wide
        footer={
          <button type="button" className="btn" onClick={() => setDetail(null)}>
            Close
          </button>
        }
      >
        {detail && derived && (
          <>
            <div className="row" style={{ gap: 10, marginBottom: 4 }}>
              <ProjectStatusChip status={detail.status} />
              <span className="project-code">{detail.code ?? "—"}</span>
            </div>
            {detail.description && (
              <p
                className="muted"
                style={{ fontSize: 13.5, margin: "8px 0 0" }}
              >
                {detail.description}
              </p>
            )}
            {detail.techStack && (
              <div
                className="row"
                style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}
              >
                {detail.techStack
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean)
                  .map((t) => (
                    <span key={t} className="tech-tag">
                      {t}
                    </span>
                  ))}
              </div>
            )}

            <div className="divider" />

            <div className="row spread" style={{ marginBottom: 6 }}>
              <span
                className="muted"
                style={{ fontSize: 12.5, fontWeight: 600 }}
              >
                PROGRESS
              </span>
              <strong
                style={{ color: derived.over ? "var(--bad)" : "var(--accent)" }}
              >
                {derived.pct}%
              </strong>
            </div>
            <div
              className={`progress${derived.over ? " over" : ""}`}
              style={{ height: 8 }}
            >
              <span style={{ width: `${Math.min(100, derived.pct)}%` }} />
            </div>
            <div
              className="row spread"
              style={{ marginTop: 6, fontSize: 12.5, color: "var(--ink-3)" }}
            >
              <span>
                {formatHours(detail.usedHours)}h used of{" "}
                {formatHours(derived.totalAll)}h
                {derived.crHours > 0 &&
                  ` (${detail.totalHours}h base + ${derived.crHours}h CR)`}
              </span>
              <span>{formatHours(derived.remaining)}h remaining</span>
            </div>

            <div className="divider" />

            <dl className="kv">
              <dt>Client</dt>
              <dd>{detail.clientName ?? <span className="muted">—</span>}</dd>
              <dt>Department</dt>
              <dd>
                <Tag>{detail.department.name}</Tag>
              </dd>
              <dt>Project manager</dt>
              <dd>
                {detail.manager?.name ?? <span className="muted">—</span>}
              </dd>
              <dt>Timeline</dt>
              <dd>
                {detail.startDate ? formatDate(detail.startDate) : "…"} —{" "}
                {detail.deadline ? formatDate(detail.deadline) : "…"}
                {derived.daysRemaining !== null &&
                  detail.status !== "COMPLETED" && (
                    <span
                      style={
                        derived.daysRemaining < 0
                          ? { color: "var(--bad)", fontWeight: 600 }
                          : undefined
                      }
                    >
                      {derived.daysRemaining >= 0
                        ? ` (${derived.daysRemaining} days left)`
                        : ` (overdue by ${-derived.daysRemaining} days)`}
                    </span>
                  )}
              </dd>
              {detail.value != null && (
                <>
                  <dt>Project value</dt>
                  <dd>{formatINR(detail.value)}</dd>
                </>
              )}
            </dl>

            <div className="divider" />

            <h3 className="drawer-section-title">
              <Icon name="tasks" size={16} /> My tasks in this project
            </h3>
            {derived.tasks.length === 0 ? (
              <p className="muted" style={{ fontSize: 13 }}>
                Nothing assigned to you in this project yet.
              </p>
            ) : (
              derived.tasks.map((t) => (
                <div
                  key={t.id}
                  className="list-row"
                  role="button"
                  tabIndex={0}
                  style={{ cursor: "pointer" }}
                  onClick={() => setTaskDetail(t)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setTaskDetail(t);
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="cell-main">{t.title}</div>
                    <div className="cell-sub">
                      {t.milestoneName
                        ? milestoneLabel(t.milestoneName, t.milestoneHours)
                        : "No milestone"}
                      {t.dueDate && ` · due ${formatDate(t.dueDate)}`}
                    </div>
                  </div>
                  <TaskStatusChip status={t.status} />
                </div>
              ))
            )}

            <div className="divider" />

            <h3 className="drawer-section-title">
              <Icon name="flag" size={16} /> Milestones
            </h3>
            {detail.milestones.length === 0 ? (
              <p className="muted" style={{ fontSize: 13 }}>
                No milestone plan yet.
              </p>
            ) : (
              detail.milestones.map((m, i) => {
                const mine = m.allocations.find((a) => a.userId === user?.id);
                return (
                  <div
                    key={m.id}
                    className="milestone-card"
                    style={{ background: "var(--surface)" }}
                  >
                    <div className="row spread">
                      <div className="row" style={{ gap: 10, minWidth: 0 }}>
                        <div className="ms-dot">
                          {m.status === "COMPLETED" ? (
                            <Icon name="check" size={14} />
                          ) : (
                            String(i + 1).padStart(2, "0")
                          )}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="cell-main">{m.name}</div>
                          <div className="cell-sub">
                            {m.hours}h · {MILESTONE_LABEL[m.status] ?? m.status}
                          </div>
                        </div>
                      </div>
                      {mine && (
                        <span className="alloc-chip ok">
                          You: {mine.hours}h
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            <div className="divider" />

            <h3 className="drawer-section-title">
              <Icon name="users" size={16} /> Team ({detail.members.length})
            </h3>
            {detail.members.map((m) => (
              <div key={m.id} className="list-row">
                <Avatar name={m.name} size={30} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="cell-main">
                    {m.name}
                    {m.id === user?.id && <span className="muted"> (you)</span>}
                  </div>
                  <div className="cell-sub">{m.title ?? "Team member"}</div>
                </div>
              </div>
            ))}

            <div className="divider" />
            <h3 className="drawer-section-title">
              <Icon name="file" size={16} /> Documents ({detail.documents.length}
              )
            </h3>
            {detail.documents.length === 0 ? (
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                Nothing uploaded to this project yet. Anything your manager
                attaches here shows up for the whole team.
              </p>
            ) : (
              detail.documents.map((d) => (
                  <div key={d.id} className="list-row">
                    <Icon name="file" size={16} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="cell-main">{d.name}</div>
                      <div className="cell-sub">
                        {d.size > 0 ? `${fmtBytes(d.size)} · ` : ""}
                        {d.uploadedBy?.name ?? "Unknown"} ·{" "}
                        {formatDate(d.createdAt)}
                      </div>
                    </div>
                    <span
                      className="row"
                      style={{ gap: 4, flexWrap: "nowrap" }}
                    >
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
                    </span>
                  </div>
                ))
            )}

            {detail.changeRequests.length > 0 && (
              <>
                <div className="divider" />
                <h3 className="drawer-section-title">
                  <Icon name="edit" size={16} /> Change requests (
                  {detail.changeRequests.length})
                </h3>
                {detail.changeRequests.map((cr) => (
                  <div key={cr.id} className="list-row">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="cell-main">
                        {cr.code}: {cr.title}
                      </div>
                      <div className="cell-sub">
                        +{cr.additionalHours}h
                        {cr.milestoneName && ` · ${cr.milestoneName}`}
                      </div>
                      {cr.description && (
                        <div
                          className="muted"
                          style={{ fontSize: 12.5, marginTop: 4, lineHeight: 1.5 }}
                        >
                          {cr.description}
                        </div>
                      )}
                    </div>
                    {cr.attachmentName && cr.attachmentUrl && (
                      <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                        <button
                          type="button"
                          className="icon-btn"
                          title={`Preview ${cr.attachmentName}`}
                          aria-label={`Preview ${cr.attachmentName}`}
                          onClick={() =>
                            setPreviewDoc({
                              name: cr.attachmentName!,
                              url: cr.attachmentUrl!,
                              size: 0,
                            })
                          }
                        >
                          <Icon name="eye" size={16} />
                        </button>
                        <a
                          className="icon-btn"
                          href={cr.attachmentUrl}
                          download={cr.attachmentName}
                          title={`Download ${cr.attachmentName}`}
                          aria-label={`Download ${cr.attachmentName}`}
                        >
                          <Icon name="download" size={16} />
                        </a>
                      </span>
                    )}
                  </div>
                ))}
              </>
            )}
          </>
        )}
      </Drawer>

      <TaskDetailDrawer
        task={taskDetail}
        onClose={() => setTaskDetail(null)}
        onUpdated={(t) => {
          setMyTasks((prev) => prev.map((x) => (x.id === t.id ? t : x)));
          setTaskDetail(t);
        }}
      />

      {previewDoc && (
        <FilePreview
          file={{
            name: previewDoc.name,
            url: previewDoc.url,
            size: previewDoc.size,
          }}
          onClose={() => setPreviewDoc(null)}
        />
      )}

      <NewProjectDrawer
        open={filing}
        onClose={() => setFiling(false)}
        onCreated={() => {
          setFiling(false);
          // Back to the first page: the new one is the most recent.
          setPage(1);
          void load(1);
        }}
      />
    </>
  );
}
