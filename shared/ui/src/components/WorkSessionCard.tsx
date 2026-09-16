import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  ProjectDto,
  TaskDto,
  TimesheetDto,
  TimesheetRowDto,
  WorkdayAllocationInput,
  WorkdayDto,
} from "../../../types/src/index";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { isSalesDepartment } from "../../../utils/src/index";
import { serverNow, serverToday, syncServerClock } from "../serverClock";
import { atWorkSeconds, breakSeconds, targetPct } from "../workdayTime";
import { DayTimeline } from "./DayTimeline";
import { Drawer } from "./Drawer";
import { Icon } from "../icons";
import { LeadActivityLine } from "./LeadActivityLine";
import { useToast } from "./Toast";

/**
 * The cap on a day's report until the server says otherwise. The real number
 * arrives with the day's other figures; this only covers the moment before
 * that call lands.
 */
const MAX_REPORTED_HOURS_FALLBACK = 8;

function fmtClock(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** "1h 48m" — human time, matching the big clock (never decimal hours). */
function fmtHM(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Server-authoritative worked seconds + the live running segment. */
function liveSeconds(w: WorkdayDto): number {
  const running =
    w.status === "WORKING" && w.lastStartedAt
      ? Math.floor((serverNow() - new Date(w.lastStartedAt).getTime()) / 1000)
      : 0;
  return w.workedSeconds + Math.max(0, running);
}

interface ReportRow {
  key: number;
  projectId: string;
  taskId: string;
  hours: string;
  description: string;
}

const emptyRow = (key: number): ReportRow => ({
  key,
  projectId: "",
  taskId: "",
  hours: "",
  description: "",
});

/**
 * Workday timer for the dashboard: Start / Pause / Resume / End Work with a
 * live clock and Target/Worked/Remaining KPIs. Ending the day opens a report
 * drawer to book the worked hours onto assigned tasks (server-validated
 * against tracked time + grace).
 */
export function WorkSessionCard({ onChanged }: { onChanged?: () => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const isEmployee = user?.role === "EMPLOYEE";
  // Sales work leads, not project hours. Offering them hour rows only invites
  // made-up numbers — their day is the timer plus the lead work, and both are
  // already recorded without anyone typing them again.
  const isSales = isSalesDepartment(user);

  const [workday, setWorkday] = useState<WorkdayDto | null | undefined>(
    undefined,
  );
  // Comes from the server so the card never prints a target nobody set.
  const [defaultTarget, setDefaultTarget] = useState<number | null>(null);
  /** How much of the target is break. Server-owned, like the target itself. */
  const [breakAllowance, setBreakAllowance] = useState<number | null>(null);
  /** The most this day's report may add up to — the server owns this rule. */
  const [maxReported, setMaxReported] = useState(MAX_REPORTED_HOURS_FALLBACK);
  const [busy, setBusy] = useState<string | null>(null);
  const [, setTick] = useState(0);

  // End-work report drawer. Managers book hours per PROJECT; employees book
  // per assigned TASK (project → task cascading rows).
  const isManagerLike = !isEmployee;
  const [endOpen, setEndOpen] = useState(false);
  const [myTasks, setMyTasks] = useState<TaskDto[]>([]);
  const [myProjects, setMyProjects] = useState<ProjectDto[]>([]);
  const [rows, setRows] = useState<ReportRow[]>([]);
  // The "anything else" box: what the hours rows cannot say.
  const [endNote, setEndNote] = useState("");
  // Lead work is not booked in hours, so it never appears as a row. It is
  // shown read-only so a day spent on calls does not look like an empty report.
  const [todayLeads, setTodayLeads] = useState<TimesheetRowDto["leads"] | null>(
    null,
  );
  // Project work with no specific task — still books against a project.
  const [miscProjectId, setMiscProjectId] = useState("");
  const [miscHours, setMiscHours] = useState("");
  const [miscDesc, setMiscDesc] = useState("");
  // Company time that belongs to no project at all (admin, meetings, support).
  const [internalHours, setInternalHours] = useState("");
  const [internalDesc, setInternalDesc] = useState("");
  const [endBusy, setEndBusy] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const nextKey = useRef(1);

  useEffect(() => {
    api
      .get<{
        item: WorkdayDto | null;
        defaultTargetHours: number;
        breakAllowanceHours: number;
        maxReportedHours: number;
        serverTime: string;
        today: string;
      }>("/workday/today")
      .then((r) => {
        // Before anything is rendered: the timer below counts against this.
        syncServerClock(r.serverTime, r.today);
        setWorkday(r.item);
        setDefaultTarget(r.defaultTargetHours);
        setBreakAllowance(r.breakAllowanceHours);
        setMaxReported(r.maxReportedHours);
      })
      .catch(() => setWorkday(null));
  }, []);

  // 1s tick while the day is open. A break counts toward the day's target,
  // so the "at work" figure keeps moving even with the timer stopped.
  useEffect(() => {
    if (workday?.status !== "WORKING" && workday?.status !== "PAUSED") return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [workday?.status]);

  const act = async (action: "start" | "pause" | "resume") => {
    setBusy(action);
    try {
      const res = await api.post<{ item: WorkdayDto }>(`/workday/${action}`);
      setWorkday(res.item);
      onChanged?.();
    } catch (err) {
      toast(
        "error",
        err instanceof ApiError ? err.message : "Something went wrong.",
      );
    } finally {
      setBusy(null);
    }
  };

  const openEnd = async () => {
    setEndError(null);
    setRows([emptyRow(nextKey.current++)]);
    setMiscProjectId("");
    setMiscHours("");
    setMiscDesc("");
    setInternalHours("");
    setInternalDesc("");
    setEndNote("");
    setTodayLeads(null);
    setEndOpen(true);

    // Same source the day-wise record reads, narrowed to today — so what the
    // drawer shows and what a supervisor later sees cannot drift apart.
    const today = serverToday();
    api
      .get<TimesheetDto>(`/workday/mine/timesheet?from=${today}&to=${today}`)
      .then((r) => setTodayLeads(r.rows[0]?.leads ?? null))
      .catch(() => setTodayLeads(null));

    try {
      if (isManagerLike) {
        // Managers see all department projects, and can (optionally) pick any
        // of the project's open tasks.
        const [p, t] = await Promise.all([
          api.get<{ items: ProjectDto[] }>("/projects"),
          api.get<{ items: TaskDto[] }>("/tasks"),
        ]);
        setMyProjects(p.items);
        setMyTasks(t.items.filter((x) => x.status !== "DONE" && x.projectId));
      } else {
        // Their tasks for the task rows, and their projects for the
        // project-level "other work" row.
        const [t, p] = await Promise.all([
          api.get<{ items: TaskDto[] }>("/my/tasks"),
          api.get<{ items: ProjectDto[] }>("/my/projects"),
        ]);
        setMyTasks(
          t.items.filter(
            (x) =>
              x.status !== "DONE" && x.assignee?.id === user?.id && x.projectId,
          ),
        );
        setMyProjects(p.items);
      }
    } catch {
      setMyTasks([]);
      setMyProjects([]);
    }
  };

  // Employee: distinct projects derived from their open tasks.
  const taskProjects = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of myTasks)
      if (t.projectId && t.projectName) map.set(t.projectId, t.projectName);
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [myTasks]);

  const worked = workday ? liveSeconds(workday) : 0;
  const breaks = workday?.pauses ?? [];
  const workedHours = worked / 3600;
  const target = workday?.targetHours ?? defaultTarget;
  // The target is the whole day, break included, so the bar is read from the
  // wall clock. Booking is still measured against `worked` — a break is time
  // at work, not time anybody books.
  const atWork = workday ? atWorkSeconds(workday, serverNow()) : 0;
  const onBreak = breakSeconds(breaks, serverNow());
  /** The break still running, if any — the one with no end on it yet. */
  const openBreak = breaks.find((p) => !p.endedAt) ?? null;
  const pct = target ? targetPct(atWork, target) : 0;

  const hasLeadWork = !!todayLeads && todayLeads.items.length > 0;

  const miscValue = parseFloat(miscHours) || 0;
  const internalValue = parseFloat(internalHours) || 0;
  const totalReported = useMemo(
    () =>
      rows.reduce((s, r) => s + (parseFloat(r.hours) || 0), 0) +
      miscValue +
      internalValue,
    [rows, miscValue, internalValue],
  );
  // Managers need a project (task optional); employees need a task.
  const rowTarget = (r: ReportRow) => (isManagerLike ? r.projectId : r.taskId);
  const reportRows = rows.filter(
    (r) => rowTarget(r) && (parseFloat(r.hours) || 0) > 0,
  );
  // Only an impossible day blocks the report. Booking more than the timer
  // tracked is normal — people forget to start it — so that is a note, not a
  // wall, and both numbers stay visible to the reporter and their manager.
  const overDayLimit = totalReported > maxReported;
  const aboveTracked = totalReported > workedHours + 0.5;

  const submitEnd = async (e: FormEvent) => {
    e.preventDefault();
    if (overDayLimit) return;
    // Half-filled rows are a mistake; fully empty rows just mean "no report".
    const partial = rows.some(
      (r) =>
        (rowTarget(r) && !((parseFloat(r.hours) || 0) > 0)) ||
        (!rowTarget(r) &&
          ((parseFloat(r.hours) || 0) > 0 || !!r.projectId || !!r.taskId)),
    );
    if (miscValue > 0 && !miscProjectId) {
      setEndError(
        "Pick a project for the other-project-work hours, or clear them.",
      );
      return;
    }
    if (partial) {
      setEndError(
        isManagerLike
          ? "Fill project and hours for each row (task optional) — or clear the row."
          : "Fill project, task and hours for each row — or clear the row.",
      );
      return;
    }
    setEndError(null);
    setEndBusy(true);
    try {
      const allocations: WorkdayAllocationInput[] = reportRows.map((r) =>
        r.taskId
          ? {
              taskId: r.taskId,
              hours: parseFloat(r.hours),
              description: r.description.trim() || undefined,
            }
          : {
              projectId: r.projectId,
              hours: parseFloat(r.hours),
              description: r.description.trim() || undefined,
            },
      );
      // Project-level work: booked against a project, no specific task.
      if (miscValue > 0) {
        allocations.push({
          projectId: miscProjectId,
          hours: miscValue,
          description: miscDesc.trim() || "Other project work",
        });
      }
      // Internal work: belongs to no project, so it carries neither id.
      if (internalValue > 0) {
        allocations.push({
          hours: internalValue,
          description: internalDesc.trim() || "Internal work",
        });
      }
      const res = await api.post<{ item: WorkdayDto }>("/workday/end", {
        allocations,
        summary: endNote.trim() || undefined,
      });
      setWorkday(res.item);
      setEndOpen(false);
      toast("success", "Workday ended. See you tomorrow!");
      onChanged?.();
    } catch (err) {
      setEndError(
        err instanceof ApiError ? err.message : "Could not end the workday.",
      );
    } finally {
      setEndBusy(false);
    }
  };

  if (workday === undefined) return null;

  const status = workday?.status ?? null;
  const indicatorClass =
    status === "WORKING" ? "working" : status === "PAUSED" ? "paused" : "idle";
  const indicatorIcon =
    status === "WORKING"
      ? ("play" as const)
      : status === "PAUSED"
        ? ("pause" as const)
        : ("stop" as const);

  return (
    <>
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="work-timer-row">
          <div className="work-id">
            <div className={`work-indicator ${indicatorClass}`}>
              <Icon name={indicatorIcon} size={22} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                {/* The day, not the timer. A break is time at work — the
                    clock carries on through one, and the chip beside it says
                    the work timer is the thing that stopped. */}
                <span className="work-clock">{fmtClock(atWork)}</span>
                {status && (
                  <span
                    className={`status-chip ${
                      status === "WORKING"
                        ? "status-good"
                        : status === "PAUSED"
                          ? "status-warn"
                          : "status-neutral"
                    }`}
                  >
                    {status === "WORKING"
                      ? "Working"
                      : status === "PAUSED"
                        ? "Paused"
                        : "Ended"}
                  </span>
                )}
              </div>
              <div className="work-sub">
                {workday
                  ? `Started at ${fmtTime(workday.startedAt)}${workday.endedAt ? ` · ended at ${fmtTime(workday.endedAt)}` : ""}${
                      // Which break is running, and since when — the one
                      // question a frozen work timer raises.
                      openBreak ? ` · on break since ${fmtTime(openBreak.startedAt)}` : ""
                    }`
                  : "Your workday has not started yet"}
              </div>
            </div>
          </div>

          <div className="work-actions">
            {!workday && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null}
                onClick={() => act("start")}
              >
                <Icon name="play" size={15} />{" "}
                {busy === "start" ? "Starting…" : "Start Work"}
              </button>
            )}
            {status === "WORKING" && (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null}
                  onClick={() => act("pause")}
                >
                  <Icon name="pause" size={15} />{" "}
                  {busy === "pause" ? "Pausing…" : "Pause"}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={openEnd}
                >
                  <Icon name="stop" size={15} /> End Work
                </button>
              </>
            )}
            {status === "PAUSED" && (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null}
                  onClick={() => act("resume")}
                >
                  <Icon name="play" size={15} />{" "}
                  {busy === "resume" ? "Resuming…" : "Resume"}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={openEnd}
                >
                  <Icon name="stop" size={15} /> End Work
                </button>
              </>
            )}
            {status === "ENDED" && (
              <span className="muted" style={{ fontSize: 13.5 }}>
                {/* A day nobody ended says so plainly. Left as the cheerful
                    sign-off, it would hide the fact that the hours below were
                    stopped by the clock rather than by the person. */}
                {workday?.autoEndReason
                  ? workday.autoEndReason
                  : "Workday ended. See you tomorrow! 👋"}
              </span>
            )}
          </div>
        </div>

        <div className="work-kpis">
          <div className="work-kpi">
            <div className="wk-label">Daily target</div>
            <div className="wk-value">{target === null ? '—' : `${target}h`}</div>
            {/* Said outright, because the number changed: the day is longer
                than the hours anybody books against it. Only where it is true
                of this day — the allowance is today's rule, and a day stored
                under an older target does not include it. */}
            {target !== null && breakAllowance && target === defaultTarget ? (
              <div className="wk-note">incl. {breakAllowance}h break</div>
            ) : null}
          </div>
          <div className="work-kpi">
            {/* The share of the day done. The figure itself is the clock
                above — printing it twice would say nothing new. */}
            <div className="wk-label">Day progress</div>
            <div className="wk-value">{pct}%</div>
            <div className="progress" style={{ marginTop: 6 }}>
              <span style={{ width: `${pct}%` }} />
            </div>
          </div>
          <div className="work-kpi">
            <div className="wk-label">Remaining</div>
            <div className="wk-value">
              {target === null ? '—' : fmtHM(Math.max(0, target * 3600 - atWork))}
            </div>
          </div>
          <div className="work-kpi">
            {/* Kept beside the day's span: this is the one the end-of-day
                report is checked against, and the two are not the same. */}
            <div className="wk-label">Worked</div>
            <div className="wk-value blue">{fmtHM(worked)}</div>
          </div>
          <div className="work-kpi">
            <div className="wk-label">
              On break
              {breaks.length > 0 && ` · ${breaks.length}`}
            </div>
            <div className="wk-value">
              {breaks.length === 0
                ? '—'
                : fmtHM(onBreak)}
            </div>
          </div>
        </div>

        {/* Today drawn to scale, once there is a gap worth seeing. Before the
            first break the strip would be one flat bar saying nothing. */}
        {workday && breaks.length > 0 && (
          <DayTimeline
            startedAt={workday.startedAt}
            endedAt={status === 'ENDED' ? workday.endedAt : null}
            pauses={breaks}
            showTotals={false}
          />
        )}
      </div>

      {/* ---- End-work report drawer ---- */}
      <Drawer
        open={endOpen}
        title="End Workday — Report"
        onClose={() => setEndOpen(false)}
        footer={
          <>
            <div style={{ marginRight: "auto", alignSelf: "center" }}>
              <div className="muted" style={{ fontSize: 12 }}>
                {/* The ceiling is named before it is hit — finding out by
                    having the button go dead is the worse way to learn it. */}
                Reported vs worked today · max {maxReported}h
              </div>
              <strong
                style={overDayLimit ? { color: "var(--bad)" } : undefined}
              >
                {totalReported.toFixed(2)}h / {fmtHM(worked)}
              </strong>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => setEndOpen(false)}
              disabled={endBusy}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="end-work-form"
              className="btn btn-primary"
              disabled={endBusy || overDayLimit}
            >
              {endBusy ? "Ending…" : "End Work"}
            </button>
          </>
        }
      >
        <form id="end-work-form" onSubmit={submitEnd}>
          {endError && (
            <div className="form-error" role="alert">
              {endError}
            </div>
          )}
          <p className="muted" style={{ margin: "0 0 14px", fontSize: 13.5 }}>
            {isSales ? (
              `Today's ${fmtHM(worked)} is already recorded, along with the lead work below. Add a comment if there is anything else.`
            ) : (
              <>
                {isManagerLike
                  ? `Book today's ${fmtHM(worked)} onto your projects — or end without a report.`
                  : `Book today's ${fmtHM(worked)} onto your tasks — or end without a report.`}{" "}
                Booked hours roll up into each project&apos;s used hours.
              </>
            )}
          </p>

          {(isManagerLike ? myProjects.length === 0 : myTasks.length === 0) ? (
            <p className="muted" style={{ fontSize: 13 }}>
              {isSales
                ? hasLeadWork
                  ? "No tasks to book hours against — your lead work below is already recorded."
                  : "No tasks to book hours against. Add a comment below if there is anything to note."
                : hasLeadWork
                  ? "No open tasks to book hours against — your lead work below is already recorded."
                  : isManagerLike
                    ? "No projects in your department — book miscellaneous time below or just end the day."
                    : "No open tasks assigned to you — book miscellaneous time below or just end the day."}
            </p>
          ) : (
            <>
              {rows.map((r) => {
                const projectOptions = isManagerLike
                  ? myProjects.map((p) => ({
                      id: p.id,
                      name: p.clientName
                        ? `${p.name} — ${p.clientName}`
                        : p.name,
                    }))
                  : taskProjects;
                const taskOptions = myTasks.filter(
                  (t) =>
                    t.projectId === r.projectId &&
                    (t.id === r.taskId || !rows.some((x) => x.taskId === t.id)),
                );
                return (
                  <div
                    key={r.key}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      padding: 10,
                      marginBottom: 8,
                    }}
                  >
                    <div
                      className="row"
                      style={{ gap: 8, marginBottom: 6, flexWrap: "nowrap" }}
                    >
                      <select
                        className="select"
                        style={{ flex: 1 }}
                        value={r.projectId}
                        onChange={(e) =>
                          setRows((rs) =>
                            rs.map((x) =>
                              x.key === r.key
                                ? {
                                    ...x,
                                    projectId: e.target.value,
                                    taskId: "",
                                  }
                                : x,
                            ),
                          )
                        }
                        aria-label="Project"
                      >
                        <option value="" disabled>
                          Select project…
                        </option>
                        {projectOptions.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      <select
                        className="select"
                        style={{ flex: 1 }}
                        value={r.taskId}
                        disabled={!r.projectId}
                        onChange={(e) =>
                          setRows((rs) =>
                            rs.map((x) =>
                              x.key === r.key
                                ? { ...x, taskId: e.target.value }
                                : x,
                            ),
                          )
                        }
                        aria-label="Task"
                      >
                        {isManagerLike ? (
                          <option value="">
                            {r.projectId
                              ? "No specific task (optional)"
                              : "Pick project first"}
                          </option>
                        ) : (
                          <option value="" disabled>
                            {r.projectId
                              ? "Select task…"
                              : "Pick project first"}
                          </option>
                        )}
                        {taskOptions.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.title}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Remove row"
                        disabled={rows.length === 1}
                        onClick={() =>
                          setRows((rs) => rs.filter((x) => x.key !== r.key))
                        }
                      >
                        <Icon name="close" size={15} />
                      </button>
                    </div>
                    <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                      <input
                        className="input"
                        type="number"
                        min={0.25}
                        max={24}
                        step={0.25}
                        style={{ width: 92 }}
                        placeholder="Hours"
                        value={r.hours}
                        onChange={(e) =>
                          setRows((rs) =>
                            rs.map((x) =>
                              x.key === r.key
                                ? { ...x, hours: e.target.value }
                                : x,
                            ),
                          )
                        }
                        aria-label="Worked hours"
                      />
                      <input
                        className="input"
                        style={{ flex: 1 }}
                        placeholder="What did you work on? (optional)"
                        value={r.description}
                        onChange={(e) =>
                          setRows((rs) =>
                            rs.map((x) =>
                              x.key === r.key
                                ? { ...x, description: e.target.value }
                                : x,
                            ),
                          )
                        }
                      />
                    </div>
                  </div>
                );
              })}
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  setRows((rs) => [...rs, emptyRow(nextKey.current++)])
                }
                disabled={rows.length >= 20}
              >
                <Icon name="plus" size={15} /> Add row
              </button>
            </>
          )}

          {!isSales && (
            <>
          <div className="divider" />
          <div className="field">
            <label htmlFor="misc-hours">Other project work (optional)</label>
            <div
              className="row"
              style={{ gap: 8, marginBottom: 6, flexWrap: "nowrap" }}
            >
              <select
                className="select"
                style={{ flex: 1 }}
                value={miscProjectId}
                onChange={(e) => setMiscProjectId(e.target.value)}
                aria-label="Project for other work"
              >
                <option value="">Select project…</option>
                {myProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.clientName ? `${p.name} — ${p.clientName}` : p.name}
                  </option>
                ))}
              </select>
              <input
                id="misc-hours"
                className="input"
                type="number"
                min={0.25}
                max={24}
                step={0.25}
                style={{ width: 92 }}
                placeholder="Hours"
                value={miscHours}
                onChange={(e) => setMiscHours(e.target.value)}
              />
            </div>
            <input
              className="input"
              placeholder="e.g. planning, client call, review — what was it?"
              value={miscDesc}
              onChange={(e) => setMiscDesc(e.target.value)}
            />
            <span className="hint">
              Work on a project that is not tied to one specific task. It still
              rolls up into that project&apos;s used hours.
            </span>
          </div>

          <div className="field">
            <label htmlFor="internal-hours">Internal work (optional)</label>
            <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
              <input
                id="internal-hours"
                className="input"
                type="number"
                min={0.25}
                max={24}
                step={0.25}
                style={{ width: 92 }}
                placeholder="Hours"
                value={internalHours}
                onChange={(e) => setInternalHours(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="e.g. meetings, code review, support, training…"
                value={internalDesc}
                onChange={(e) => setInternalDesc(e.target.value)}
              />
            </div>
            <span className="hint">
              No project — company time. It counts toward your reported total
              but not toward any project&apos;s hours.
            </span>
          </div>
            </>
          )}

          {hasLeadWork && (
            <div className="field">
              <label>Today&apos;s lead work</label>
              <div className="end-leads">
                <div className="ts-leads-head">
                  {todayLeads!.count} lead{todayLeads!.count === 1 ? "" : "s"} ·{" "}
                  {todayLeads!.items.length} touchpoint
                  {todayLeads!.items.length === 1 ? "" : "s"}
                </div>
                {todayLeads!.items.map((a) => (
                  <LeadActivityLine key={a.id} activity={a} />
                ))}
              </div>
              <span className="hint">
                Already saved from the leads themselves — no need to retype it.
                It shows on your day-wise record with today&apos;s date.
              </span>
            </div>
          )}

          <div className="field">
            <label htmlFor="end-note">Anything else to add? (optional)</label>
            <textarea
              id="end-note"
              className="input"
              rows={3}
              maxLength={1000}
              placeholder="Leads worked, blockers, handovers, anything the hours above do not say…"
              value={endNote}
              onChange={(e) => setEndNote(e.target.value)}
            />
            <span className="hint">
              Leads worked, blockers, handovers. Your team lead, manager and
              admin see it on your day-wise record.
            </span>
          </div>

          {overDayLimit && (
            <div className="limit-msg" role="alert" style={{ marginBottom: 8 }}>
              <Icon name="warning" size={14} /> {totalReported.toFixed(2)}h
              reported — a day's report cannot add up to more than {maxReported}
              h. Take the extra off a row, or leave it for your note below.
            </div>
          )}
          {hasLeadWork && totalReported === 0 && (
            <div className="hint" role="note" style={{ marginBottom: 8 }}>
              Your day is accounted for by the lead work above and the timer —
              booking hours is optional. Ending now records both.
            </div>
          )}
          {!overDayLimit && aboveTracked && (
            <div className="hint" role="note" style={{ marginBottom: 8 }}>
              You are booking {totalReported.toFixed(2)}h but the timer tracked{" "}
              {fmtHM(worked)}. That is fine — the timer is only a stopwatch.
              Both numbers are saved, and your manager sees them side by side.
            </div>
          )}
        </form>
      </Drawer>
    </>
  );
}
