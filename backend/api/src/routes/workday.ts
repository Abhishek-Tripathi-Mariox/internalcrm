import { Router } from "express";
import { z } from "zod";
import {
  asyncHandler,
  forbidden,
  notFound,
  parseBody,
  validationError,
} from "../lib/errors";
import {
  pageArgs,
  pageResponse,
  readPageParams,
  searchFilter,
} from "../lib/pagination";
import { prisma } from "../lib/prisma";
// The target a fresh workday starts on lives on the server, not in the
// browser: the dashboard used to print "Daily target 8h" from a client-side
// guess before any workday existed, which is a number the server never said.
import {
  BREAK_ALLOWANCE_HOURS,
  DEFAULT_TARGET_HOURS,
  MAX_REPORTED_HOURS,
} from "../lib/workdayPolicy";
import { authenticate, teamScopeIds, type AuthUser } from "../middleware/auth";

// Workday timer: one record per user per calendar date. The SERVER is the
// single source of truth for time — clients never send elapsed seconds.
export const workdayRouter = Router();
workdayRouter.use(authenticate);

/**
 * Which people a viewer may see attendance for.
 * - MANAGER: their whole department.
 * - TEAM_LEAD: themselves plus their direct reports — NOT the department.
 * - SUPER_ADMIN: everyone.
 * Employees are rejected before this is ever called.
 */
async function visibleUserFilter(actor: AuthUser) {
  if (actor.role === "MANAGER") return { departmentId: actor.departmentId };
  if (actor.role === "TEAM_LEAD")
    return { id: { in: await teamScopeIds(actor) } };
  return {};
}

/** The server-local calendar day a moment falls on. */
function todayKeyOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function todayKey(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

interface WorkdayRecord {
  id: string;
  date: string;
  status: string;
  startedAt: Date;
  lastStartedAt: Date | null;
  workedSeconds: number;
  endedAt: Date | null;
  targetHours: number;
  autoEndReason?: string | null;
  /** Absent where the caller did not load them — the team list does not. */
  pauses?: Array<{ startedAt: Date; endedAt: Date | null; seconds: number }>;
}

function toDto(w: WorkdayRecord) {
  return {
    id: w.id,
    date: w.date,
    status: w.status,
    startedAt: w.startedAt.toISOString(),
    lastStartedAt: w.lastStartedAt?.toISOString() ?? null,
    workedSeconds: w.workedSeconds,
    endedAt: w.endedAt?.toISOString() ?? null,
    targetHours: w.targetHours,
    // Set only when the system closed the day. A day the person ended has
    // nothing to explain.
    autoEndReason: w.autoEndReason ?? null,
    pauses: (w.pauses ?? []).map((p) => ({
      startedAt: p.startedAt.toISOString(),
      endedAt: p.endedAt?.toISOString() ?? null,
      // A break still running reports the time so far; reading zero all
      // through a break would be wrong on the one screen watching it.
      seconds: p.endedAt
        ? p.seconds
        : Math.max(0, Math.floor((Date.now() - p.startedAt.getTime()) / 1000)),
    })),
  };
}

async function todayWorkday(userId: string) {
  return prisma.workday.findUnique({
    where: { userId_date: { userId, date: todayKey() } },
    include: { pauses: { orderBy: { startedAt: 'asc' } } },
  });
}

/**
 * Closes the break that is still running, if there is one.
 *
 * Called on resume and again when the day ends — a day that is ended straight
 * from a break would otherwise keep a break with no end on it for good.
 */
async function closeOpenPause(workdayId: string, at: Date): Promise<void> {
  const open = await prisma.workdayPause.findFirst({
    where: { workdayId, endedAt: null },
    orderBy: { startedAt: 'desc' },
  });
  if (!open) return;
  await prisma.workdayPause.update({
    where: { id: open.id },
    data: {
      endedAt: at,
      seconds: Math.max(0, Math.floor((at.getTime() - open.startedAt.getTime()) / 1000)),
    },
  });
}

/** Closes the current run segment: folds (now − lastStartedAt) into
 * workedSeconds. Used by both pause and end. */
function accumulate(w: {
  workedSeconds: number;
  lastStartedAt: Date | null;
}): number {
  if (!w.lastStartedAt) return w.workedSeconds;
  const ran = Math.floor((Date.now() - w.lastStartedAt.getTime()) / 1000);
  return w.workedSeconds + Math.max(0, ran);
}

workdayRouter.get(
  "/today",
  asyncHandler(async (req, res) => {
    const w = await todayWorkday(req.user!.id);
    // The target travels even when no day has started, so the card never has
    // to invent one — and so does the server's own clock and calendar day.
    // A browser clock that is wrong or in another timezone would otherwise
    // tick a different number of hours than the ones being recorded.
    res.json({
      item: w ? toDto(w) : null,
      defaultTargetHours: DEFAULT_TARGET_HOURS,
      // How much of that target is break, so the card can say so rather than
      // leave people wondering why the day got an hour longer.
      breakAllowanceHours: BREAK_ALLOWANCE_HOURS,
      // The ceiling on the end-of-day report, so the form can hold the line
      // before somebody types a day they cannot file.
      maxReportedHours: MAX_REPORTED_HOURS,
      serverTime: new Date().toISOString(),
      today: todayKey(),
    });
  }),
);

/**
 * Sort rank for the attendance list — whoever is actually working comes
 * first, people who never started come last. Within a rank the most recent
 * activity wins, so the list reads newest-first.
 */
const STATUS_RANK: Record<string, number> = { WORKING: 0, PAUSED: 1, ENDED: 2 };
const NOT_STARTED_RANK = 3;

function lastActivityAt(w: {
  lastStartedAt: Date | null;
  endedAt: Date | null;
  startedAt: Date;
}): number {
  return (w.lastStartedAt ?? w.endedAt ?? w.startedAt).getTime();
}

const TEAM_STATUS_FILTERS = ["WORKING", "PAUSED", "ENDED", "NOT_STARTED"];

// Team attendance: CEO sees everyone, managers their own department.
// Running timers report live seconds (computed, not persisted).
workdayRouter.get(
  "/team",
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    if (actor.role === "EMPLOYEE") {
      throw forbidden(
        "Only team leads, managers and the CEO can view team workdays.",
      );
    }
    const where = {
      status: "ACTIVE",
      role: { not: "SUPER_ADMIN" },
      ...(await visibleUserFilter(actor)),
    };
    const params = readPageParams(req);

    // Clicking a status chip filters the list to that group. The chips
    // themselves keep showing whole-set counts, so the filter never hides the
    // number you clicked on.
    const statusFilter =
      typeof req.query.status === "string" ? req.query.status : undefined;
    if (statusFilter && !TEAM_STATUS_FILTERS.includes(statusFilter)) {
      throw validationError(
        "status filter must be WORKING, PAUSED, ENDED or NOT_STARTED.",
      );
    }

    // The status chips summarise EVERY visible member, so they are counted in
    // SQL across the whole set — not just the page being rendered.
    const memberSelect = {
      id: true,
      name: true,
      title: true,
      department: { select: { name: true } },
    } as const;

    // Only people who actually started today have a workday row, so this set
    // stays small — it is what the ordering is built from.
    const [total, workdays] = await Promise.all([
      prisma.user.count({ where }),
      prisma.workday.findMany({
        where: { date: todayKey(), user: where },
        // The breaks come with the day: the row can be opened to see where the
        // gaps fell, and a second round trip per member to fetch them would be
        // a query per row on a page of ten.
        include: { pauses: { orderBy: { startedAt: 'asc' } } },
      }),
    ]);

    const statusCount = (status: string) =>
      workdays.filter((w) => w.status === status).length;
    const counts = {
      working: statusCount("WORKING"),
      paused: statusCount("PAUSED"),
      ended: statusCount("ENDED"),
      notStarted: total - workdays.length,
    };

    // Active members first (most recent activity on top), then everyone who
    // has not started, alphabetically.
    const activeOrder = [...workdays].sort((a, b) => {
      const rank =
        (STATUS_RANK[a.status] ?? NOT_STARTED_RANK) -
        (STATUS_RANK[b.status] ?? NOT_STARTED_RANK);
      if (rank !== 0) return rank;
      return lastActivityAt(b) - lastActivityAt(a);
    });

    // Everyone with a workday row today, whatever its status — this is what
    // "not started" is the complement of, so it must not follow the filter.
    const startedIds = workdays.map((w) => w.userId);

    const matching =
      statusFilter && statusFilter !== "NOT_STARTED"
        ? activeOrder.filter((w) => w.status === statusFilter)
        : statusFilter === "NOT_STARTED"
          ? []
          : activeOrder;
    const activeIds = matching.map((w) => w.userId);

    const includeNotStarted = !statusFilter || statusFilter === "NOT_STARTED";
    const notStartedTotal = includeNotStarted ? total - workdays.length : 0;
    const filteredTotal = activeIds.length + notStartedTotal;

    const skip = params?.skip ?? 0;
    const take = params?.take ?? filteredTotal;

    // A page can straddle the two groups: take what it needs from the active
    // slice, then top up from the not-started ones — those page in SQL.
    const activeSlice = activeIds.slice(skip, skip + take);
    const restNeeded = includeNotStarted ? take - activeSlice.length : 0;
    const restSkip = Math.max(0, skip - activeIds.length);
    const restUsers =
      restNeeded > 0
        ? await prisma.user.findMany({
            // AND, not a spread: `where` already carries an `id` filter for a
            // team lead, and spreading would overwrite it — handing the lead
            // the whole company. The test for team scoping catches exactly that.
            where: { AND: [where, { id: { notIn: startedIds } }] },
            select: memberSelect,
            orderBy: { name: "asc" },
            skip: restSkip,
            take: restNeeded,
          })
        : [];

    const activeUsers = activeSlice.length
      ? await prisma.user.findMany({
          // activeSlice already comes from workdays filtered by `where`, but
          // re-applying the scope keeps this query safe on its own.
          where: { AND: [where, { id: { in: activeSlice } }] },
          select: memberSelect,
        })
      : [];
    const activeById = new Map(activeUsers.map((u) => [u.id, u]));
    const workdayByUser = new Map(workdays.map((w) => [w.userId, w]));

    const ordered = [
      ...activeSlice
        .map((id) => activeById.get(id))
        .filter((u) => u !== undefined),
      ...restUsers,
    ];

    const items = ordered.map((u) => {
      const w = workdayByUser.get(u.id);
      return {
        user: {
          id: u.id,
          name: u.name,
          title: u.title,
          departmentName: u.department?.name ?? null,
        },
        workday: w
          ? {
              ...toDto(w),
              workedSeconds:
                w.status === "WORKING" ? accumulate(w) : w.workedSeconds,
            }
          : null,
      };
    });
    res.json({ ...pageResponse(items, filteredTotal, params), counts });
  }),
);

workdayRouter.post(
  "/start",
  asyncHandler(async (req, res) => {
    const existing = await todayWorkday(req.user!.id);
    if (existing) throw validationError("Workday already started today.");
    const now = new Date();
    const w = await prisma.workday.create({
      data: {
        userId: req.user!.id,
        date: todayKey(),
        status: "WORKING",
        startedAt: now,
        lastStartedAt: now,
        workedSeconds: 0,
        // Explicit rather than leaning on the column default, so the number the
        // API reports and the one it stores are the same constant.
        targetHours: DEFAULT_TARGET_HOURS,
      },
      // Empty, but present: every workday response carries the same shape, so
      // the client never sees `pauses` come and go between calls.
      include: { pauses: true },
    });
    res.status(201).json({ item: toDto(w) });
  }),
);

workdayRouter.post(
  "/pause",
  asyncHandler(async (req, res) => {
    const w = await todayWorkday(req.user!.id);
    if (!w) throw notFound("Workday not started yet.");
    if (w.status !== "WORKING")
      throw validationError("The timer is not running.");
    const now = new Date();
    // The break is written first so the workday that comes back already
    // carries it. Statements in a transaction run in order, and the row would
    // not exist yet for an `include` running ahead of it — the card draws the
    // day from this response, so it would redraw empty until a full reload.
    const [, updated] = await prisma.$transaction([
      // The break itself, open until they come back. Without this row the day
      // only ever knows how much was worked, never when the gaps were.
      prisma.workdayPause.create({
        data: { workdayId: w.id, startedAt: now },
      }),
      prisma.workday.update({
        where: { id: w.id },
        data: {
          workedSeconds: accumulate(w),
          lastStartedAt: null,
          status: "PAUSED",
        },
        include: { pauses: { orderBy: { startedAt: "asc" } } },
      }),
    ]);
    res.json({ item: toDto(updated) });
  }),
);

workdayRouter.post(
  "/resume",
  asyncHandler(async (req, res) => {
    const w = await todayWorkday(req.user!.id);
    if (!w) throw notFound("Workday not started yet.");
    if (w.status !== "PAUSED")
      throw validationError("The timer is not paused.");
    const now = new Date();
    await closeOpenPause(w.id, now);
    const updated = await prisma.workday.update({
      where: { id: w.id },
      data: { status: "WORKING", lastStartedAt: now },
      include: { pauses: { orderBy: { startedAt: "asc" } } },
    });
    res.json({ item: toDto(updated) });
  }),
);

// Working-hours report: per-employee totals over a date range. CEO sees
// everyone, managers their own department.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

workdayRouter.get(
  "/report",
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    if (actor.role === "EMPLOYEE") {
      throw forbidden(
        "Only team leads, managers and the CEO can view the work report.",
      );
    }
    const from =
      typeof req.query.from === "string" ? req.query.from : todayKey();
    const to = typeof req.query.to === "string" ? req.query.to : todayKey();
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
      throw validationError("Dates must be YYYY-MM-DD.");
    }

    const search = searchFilter(
      typeof req.query.search === "string" ? req.query.search : undefined,
      ["name", "title"],
    );
    const where = {
      AND: [
        { status: "ACTIVE", role: { not: "SUPER_ADMIN" } },
        await visibleUserFilter(actor),
        ...(search ? [search] : []),
      ],
    };
    const params = readPageParams(req);
    const [totalUsers, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        select: {
          id: true,
          name: true,
          title: true,
          department: { select: { name: true } },
        },
        orderBy: { name: "asc" },
        ...pageArgs(params),
      }),
    ]);
    // YYYY-MM-DD compares lexicographically, so string range works.
    const workdays = await prisma.workday.findMany({
      where: {
        userId: { in: users.map((u) => u.id) },
        date: { gte: from, lte: to },
      },
    });

    res.json(
      pageResponse(
        users.map((u) => {
          const mine = workdays.filter((w) => w.userId === u.id);
          const workedSeconds = mine.reduce(
            (s, w) =>
              s + (w.status === "WORKING" ? accumulate(w) : w.workedSeconds),
            0,
          );
          return {
            user: {
              id: u.id,
              name: u.name,
              title: u.title,
              departmentName: u.department?.name ?? null,
            },
            daysWorked: mine.length,
            workedSeconds,
          };
        }),
        totalUsers,
        params,
      ),
    );
  }),
);

/**
 * One person's day-by-day history with what they booked each day.
 *
 * Used twice: for yourself (`/mine`, any role) and for someone a supervisor is
 * allowed to see (`/member/:id`). The scope check happens at the call site;
 * this only assembles the answer.
 */
async function buildHistory(
  req: Parameters<typeof readPageParams>[0],
  userId: string,
) {
  const str = (key: string) =>
    typeof req.query[key] === "string" ? (req.query[key] as string) : undefined;
  // Default window: the last 30 days including today.
  const defaultFrom = (() => {
    const d = new Date(Date.now() - 29 * 86400000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  })();
  const from = str("from") ?? defaultFrom;
  const to = str("to") ?? todayKey();
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    throw validationError("Dates must be YYYY-MM-DD.");
  }

  const where = { userId, date: { gte: from, lte: to } };
  const params = readPageParams(req);

  const [total, allDays, days] = await Promise.all([
    prisma.workday.count({ where }),
    // Totals span the range; only the rows below are paged.
    prisma.workday.findMany({
      where,
      select: { status: true, workedSeconds: true, lastStartedAt: true },
    }),
    prisma.workday.findMany({
      where,
      include: {
        timeLogs: {
          orderBy: { createdAt: "asc" },
          include: {
            task: { select: { title: true } },
            project: { select: { name: true } },
          },
        },
        pauses: { orderBy: { startedAt: "asc" } },
      },
      // Newest day first — yesterday is the thing people look for.
      orderBy: { date: "desc" },
      ...pageArgs(params),
    }),
  ]);

  const liveSeconds = (w: {
    status: string;
    workedSeconds: number;
    lastStartedAt: Date | null;
  }) => (w.status === "WORKING" ? accumulate(w) : w.workedSeconds);

  // Only the days on this page need their lead work, not the whole range.
  const leadsByDate = await leadWorkByDate(
    userId,
    days.map((w) => w.date),
  );
  const signInsByDate = await signInWindows(
    userId,
    days.map((w) => w.date),
  );

  const items = days.map((w) => ({
    id: w.id,
    date: w.date,
    status: w.status,
    startedAt: w.startedAt.toISOString(),
    endedAt: w.endedAt?.toISOString() ?? null,
    signedInAt: signInsByDate.get(w.date)?.first ?? null,
    signedOutAt: signInsByDate.get(w.date)?.last ?? null,
    workedSeconds: liveSeconds(w),
    pauses: w.pauses.map((p) => ({
      startedAt: p.startedAt.toISOString(),
      endedAt: p.endedAt?.toISOString() ?? null,
      // A break still running reports the time so far, the same way the
      // worked figure does — a live break reading 0 would be wrong all day.
      seconds: p.endedAt
        ? p.seconds
        : Math.max(0, Math.floor((Date.now() - p.startedAt.getTime()) / 1000)),
    })),
    targetHours: w.targetHours,
    summary: w.summary,
    autoEndReason: w.autoEndReason ?? null,
    logs: w.timeLogs.map((l) => ({
      id: l.id,
      hours: l.hours,
      description: l.description,
      taskTitle: l.task?.title ?? null,
      projectName: l.project?.name ?? null,
    })),
    leads: leadsByDate.get(w.date) ?? { count: 0, items: [] },
  }));

  return {
    ...pageResponse(items, total, params),
    totals: {
      daysWorked: allDays.length,
      workedSeconds: allDays.reduce((sum, w) => sum + liveSeconds(w), 0),
    },
  };
}

/**
 * Your own history — every role has one, including employees, who are not
 * allowed anywhere near the team report.
 */
workdayRouter.get(
  "/mine",
  asyncHandler(async (req, res) => {
    res.json(await buildHistory(req, req.user!.id));
  }),
);

const MISC_COLUMN = "MISC";
/**
 * What hours with no project behind them are called.
 *
 * One name, because it is the same thing on every screen: the end-of-day form
 * calls the box "Internal work", so the column it lands in cannot call it
 * something else — a reader should not have to work out that two words mean
 * one column.
 */
const MISC_LABEL = "Internal work";

/** A grid is one row per day; an open-ended range would build millions. */
const MAX_DAYS = 400;

/** YYYY-MM-DD in server-local time, which is how every day key is stored. */
function localKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

interface LeadWorkDay {
  /** Distinct leads touched — five calls to one lead count once. */
  count: number;
  items: Array<{
    id: string;
    leadId: string;
    leadName: string;
    company: string | null;
    stage: string;
    type: string;
    status: string | null;
    outcome: string | null;
    durationMins: number | null;
    note: string | null;
    at: string;
  }>;
}

/**
 * A person's lead touchpoints for the given days, keyed by day.
 *
 * Sales days carry no bookable project hours, so without this a salesperson's
 * day is a timer with nothing to show for it. Grouped on `occurredAt` — when
 * the contact actually happened — not on when the row was typed in.
 */
/**
 * The day's first sign-in and last sign-out, read from the audit trail.
 *
 * Signing in and starting the timer are different acts — people open the
 * portal, read their tasks and start the day ten minutes later — so this is
 * reported beside the timer rather than folded into it. The trail already
 * records both; nothing new is written for it.
 */
async function signInWindows(
  userId: string,
  dates: string[],
): Promise<Map<string, { first: string | null; last: string | null }>> {
  const out = new Map<string, { first: string | null; last: string | null }>();
  if (dates.length === 0) return out;
  const sorted = [...dates].sort();
  const [y, m, d] = sorted[0].split('-').map(Number);
  const from = new Date(y, m - 1, d);
  const [ly, lm, ld] = sorted[sorted.length - 1].split('-').map(Number);
  const to = new Date(ly, lm - 1, ld + 1);

  const rows = await prisma.auditLog.findMany({
    where: {
      userId,
      action: { in: ['LOGIN', 'LOGOUT'] },
      createdAt: { gte: from, lt: to },
    },
    select: { action: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });

  for (const row of rows) {
    const key = todayKeyOf(row.createdAt);
    const entry = out.get(key) ?? { first: null, last: null };
    if (row.action === 'LOGIN' && !entry.first) {
      entry.first = row.createdAt.toISOString();
    }
    // Last sign-out wins: someone who signs in and out twice ended at the
    // later one.
    if (row.action === 'LOGOUT') entry.last = row.createdAt.toISOString();
    out.set(key, entry);
  }
  return out;
}

async function leadWorkByDate(
  userId: string,
  dates: string[],
): Promise<Map<string, LeadWorkDay>> {
  const out = new Map<string, LeadWorkDay>();
  if (dates.length === 0) return out;
  const sorted = [...dates].sort();
  const activities = await prisma.leadActivity.findMany({
    where: {
      userId,
      occurredAt: {
        gte: new Date(`${sorted[0]}T00:00:00`),
        lte: new Date(`${sorted[sorted.length - 1]}T23:59:59.999`),
      },
    },
    select: {
      id: true,
      type: true,
      status: true,
      outcome: true,
      durationMins: true,
      note: true,
      occurredAt: true,
      lead: { select: { id: true, name: true, company: true, stage: true } },
    },
    orderBy: { occurredAt: "asc" },
    // Backstop for a very long range; the counts stay honest about what loaded.
    take: 2000,
  });

  const wanted = new Set(dates);
  const leadIds = new Map<string, Set<string>>();
  for (const a of activities) {
    const key = localKey(a.occurredAt);
    // The span between the first and last date can cover days not asked for.
    if (!wanted.has(key)) continue;
    const day = out.get(key) ?? { count: 0, items: [] };
    day.items.push({
      id: a.id,
      leadId: a.lead.id,
      leadName: a.lead.name,
      company: a.lead.company,
      stage: a.lead.stage,
      type: a.type,
      status: a.status,
      outcome: a.outcome,
      durationMins: a.durationMins,
      note: a.note,
      at: a.occurredAt.toISOString(),
    });
    out.set(key, day);
    const seen = leadIds.get(key) ?? new Set<string>();
    seen.add(a.lead.id);
    leadIds.set(key, seen);
  }
  for (const [key, day] of out) day.count = leadIds.get(key)?.size ?? 0;
  return out;
}

/** Saturday and Sunday, from a YYYY-MM-DD key — no timezone shifting. */
function isWeekendKey(key: string): boolean {
  const [y, m, d] = key.split("-").map(Number);
  const day = new Date(y, m - 1, d).getDay();
  return day === 0 || day === 6;
}

function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const next = new Date(y, m - 1, d + n);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
}

/**
 * A person's day-wise timesheet: one row per calendar date in the range, one
 * column per project they booked to, and the hours where the two meet.
 *
 * Every date in the window gets a row — including weekends and days with
 * nothing on them. A grid with gaps in it is the point: it shows the days
 * that were missed, which a list of only-the-days-that-exist cannot.
 */
async function buildTimesheet(
  req: Parameters<typeof readPageParams>[0],
  user: { id: string; name: string; title: string | null; departmentName: string | null },
) {
  const str = (key: string) =>
    typeof req.query[key] === "string" ? (req.query[key] as string) : undefined;
  const defaultFrom = (() => {
    const d = new Date(Date.now() - 29 * 86400000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  })();
  const from = str("from") ?? defaultFrom;
  const to = str("to") ?? todayKey();
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    throw validationError("Dates must be YYYY-MM-DD.");
  }
  if (from > to) throw validationError("The start date must come before the end date.");

  const [workdays, logs] = await Promise.all([
    prisma.workday.findMany({
      where: { userId: user.id, date: { gte: from, lte: to } },
      select: {
        date: true,
        status: true,
        workedSeconds: true,
        lastStartedAt: true,
        summary: true,
        autoEndReason: true,
      },
    }),
    prisma.timeLog.findMany({
      where: { userId: user.id, date: { gte: from, lte: to } },
      select: {
        date: true,
        hours: true,
        projectId: true,
        // What the person actually typed. The grid adds the hours up by
        // project, and for miscellaneous work that total is all there was —
        // "8h" with no way to see it was the standup and two support calls.
        description: true,
        project: { select: { name: true } },
        task: { select: { title: true } },
      },
      orderBy: { createdAt: 'asc' as const },
    }),
  ]);

  // Every date the grid will render, so lead work can be hung off each one.
  const allDates: string[] = [];
  for (
    let cur = from, i = 0;
    cur <= to && i < MAX_DAYS;
    i++, cur = addDays(cur, 1)
  ) {
    allDates.push(cur);
  }
  const leadsByDate = await leadWorkByDate(user.id, allDates);

  // Columns are whatever this person actually booked to, busiest first.
  const columnTotals = new Map<string, { name: string; hours: number }>();
  // date -> column id -> hours
  const cells = new Map<string, Map<string, number>>();
  // date -> the individual bookings behind those totals
  const entriesByDate = new Map<
    string,
    Array<{ label: string; hours: number; description: string | null }>
  >();
  for (const log of logs) {
    const id = log.projectId ?? MISC_COLUMN;
    const name = log.project?.name ?? MISC_LABEL;
    const col = columnTotals.get(id) ?? { name, hours: 0 };
    col.hours += log.hours;
    columnTotals.set(id, col);

    const row = cells.get(log.date) ?? new Map<string, number>();
    row.set(id, (row.get(id) ?? 0) + log.hours);
    cells.set(log.date, row);

    // The bookings themselves, kept alongside the totals. A task names
    // itself; project work without one falls back to the project; anything
    // else is miscellaneous and has only its description to go on.
    const dayEntries = entriesByDate.get(log.date) ?? [];
    dayEntries.push({
      label: log.task?.title ?? log.project?.name ?? MISC_LABEL,
      hours: log.hours,
      description: log.description,
    });
    entriesByDate.set(log.date, dayEntries);
  }
  const columns = [...columnTotals.entries()]
    .map(([id, c]) => ({ id, name: c.name, hours: c.hours }))
    // Internal work always sits last, however big it grew.
    .sort((a, b) =>
      a.id === MISC_COLUMN ? 1 : b.id === MISC_COLUMN ? -1 : b.hours - a.hours,
    );

  const dayByDate = new Map(workdays.map((w) => [w.date, w]));

  const rows = [];
  for (const cursor of allDates) {
    const day = dayByDate.get(cursor);
    const hoursByCol = cells.get(cursor);
    const hours: Record<string, number> = {};
    let total = 0;
    if (hoursByCol) {
      for (const [id, h] of hoursByCol) {
        hours[id] = h;
        total += h;
      }
    }
    const dayLeads = leadsByDate.get(cursor) ?? { count: 0, items: [] };
    // A day spent entirely on leads is a worked day even with no hours booked.
    const status = total > 0 || dayLeads.items.length > 0
      ? "WORKED"
      : day
        ? "NO_REPORT"
        : isWeekendKey(cursor)
          ? "WEEKEND"
          : "ABSENT";
    rows.push({
      date: cursor,
      status,
      hours,
      total,
      note: day?.summary ?? null,
      autoEndReason: day?.autoEndReason ?? null,
      entries: entriesByDate.get(cursor) ?? [],
      leads: dayLeads,
      workedSeconds: day
        ? day.status === "WORKING"
          ? accumulate(day)
          : day.workedSeconds
        : 0,
    });
  }

  return {
    user,
    from,
    to,
    columns,
    rows,
    daysWorked: rows.filter((r) => r.status === "WORKED").length,
    totalHours: columns.reduce((sum, c) => sum + c.hours, 0),
    leadActivities: rows.reduce((n, r) => n + r.leads.items.length, 0),
    leadsTouched: new Set(
      rows.flatMap((r) => r.leads.items.map((a) => a.leadId)),
    ).size,
  };
}

/** Your own timesheet — every role can read their own. */
workdayRouter.get(
  "/mine/timesheet",
  asyncHandler(async (req, res) => {
    const u = req.user!;
    res.json(
      await buildTimesheet(req, {
        id: u.id,
        name: u.name,
        title: u.title,
        departmentName: u.department?.name ?? null,
      }),
    );
  }),
);

/**
 * A team member's history, for whoever is accountable for them: the CEO for
 * anyone, a manager for their department, a team lead for their own reports.
 *
 * This is what makes an end-of-day report visible up the line — the team
 * report gives totals, this gives the entries behind them.
 */
/**
 * Loads a member the actor is accountable for, or 404s. Reuses the exact same
 * scope as the attendance list, so there is one definition of "people I may
 * look at" behind every per-member view.
 */
async function loadVisibleMember(actor: AuthUser, userId: string) {
  if (actor.role === "EMPLOYEE") {
    throw forbidden(
      "Only team leads, managers and the CEO can view a member's report.",
    );
  }
  // AND, not a spread: for a team lead visibleUserFilter() is itself an `id`
  // filter, and spreading it over `id: userId` replaced the id being asked
  // for — every lookup quietly answered with one of their own team instead.
  const visible = await prisma.user.findFirst({
    where: {
      AND: [{ id: userId, role: { not: "SUPER_ADMIN" } }, await visibleUserFilter(actor)],
    },
    select: {
      id: true,
      name: true,
      title: true,
      department: { select: { name: true } },
    },
  });
  if (!visible) throw notFound("Member not found.");
  return {
    id: visible.id,
    name: visible.name,
    title: visible.title,
    departmentName: visible.department?.name ?? null,
  };
}

workdayRouter.get(
  "/member/:userId",
  asyncHandler(async (req, res) => {
    const member = await loadVisibleMember(req.user!, req.params.userId);
    res.json({ user: member, ...(await buildHistory(req, member.id)) });
  }),
);

/** The same person, as a day-wise grid instead of a list of days. */
workdayRouter.get(
  "/member/:userId/timesheet",
  asyncHandler(async (req, res) => {
    const member = await loadVisibleMember(req.user!, req.params.userId);
    res.json(await buildTimesheet(req, member));
  }),
);

// A row with a taskId books onto that task; projectId-only books onto the
// project; neither = miscellaneous work (admin, meetings, support…).
const endSchema = z.object({
  allocations: z
    .array(
      z.object({
        taskId: z.string().min(1).optional(),
        projectId: z.string().min(1).optional(),
        // A structural bound only — the rule that matters is the day's
        // total, checked below where it can say so plainly.
        hours: z.number().min(0.25).max(24),
        description: z.string().trim().max(500).optional(),
      }),
    )
    .max(30)
    .optional(),
  /** Anything the hours rows do not capture — handover notes, blockers. */
  summary: z.string().trim().max(1000).optional(),
});

workdayRouter.post(
  "/end",
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(endSchema, req.body);
    const w = await todayWorkday(user.id);
    if (!w) throw notFound("Workday not started yet.");
    if (w.status === "ENDED")
      throw validationError("The workday is already ended.");

    const workedSeconds = accumulate(w);
    const allocations = body.allocations ?? [];

    if (allocations.length > 0) {
      const totalReported = allocations.reduce((s, a) => s + a.hours, 0);
      if (totalReported > MAX_REPORTED_HOURS) {
        throw validationError(
          `Reported ${totalReported.toFixed(2)}h — a day's report cannot add up to more than ${MAX_REPORTED_HOURS}h.`,
        );
      }

      // Task rows: employees may book their own tasks; managers any task of
      // their department; the CEO anything.
      const taskAllocs = allocations.filter((a) => a.taskId);
      const taskIds = taskAllocs.map((a) => a.taskId!);
      if (new Set(taskIds).size !== taskIds.length) {
        throw validationError("Each task can appear only once in the report.");
      }
      const tasks =
        taskIds.length > 0
          ? await prisma.task.findMany({
              where: { id: { in: taskIds } },
              select: {
                id: true,
                assigneeId: true,
                projectId: true,
                departmentId: true,
              },
            })
          : [];
      if (tasks.length !== taskIds.length) {
        throw validationError("One or more tasks do not exist.");
      }
      const taskAllowed = (t: {
        assigneeId: string | null;
        departmentId: string;
      }) =>
        t.assigneeId === user.id ||
        user.role === "SUPER_ADMIN" ||
        (user.role === "MANAGER" && t.departmentId === user.departmentId);
      if (!tasks.every(taskAllowed)) {
        throw validationError(
          "You can only report time on your own tasks (managers: department tasks).",
        );
      }

      // Project rows (no task picked) — projects of the reporter's department.
      const projAllocs = allocations.filter((a) => !a.taskId && a.projectId);
      const projIds = projAllocs.map((a) => a.projectId!);
      if (new Set(projIds).size !== projIds.length) {
        throw validationError(
          "Each project can appear only once in the report.",
        );
      }
      if (projIds.length > 0) {
        const projects = await prisma.project.findMany({
          where: { id: { in: projIds } },
          select: { id: true, departmentId: true },
        });
        if (projects.length !== projIds.length) {
          throw validationError("One or more projects do not exist.");
        }
        if (
          user.role !== "SUPER_ADMIN" &&
          projects.some((p) => p.departmentId !== user.departmentId)
        ) {
          throw validationError(
            "You can only report time on projects of your department.",
          );
        }
      }

      await prisma.timeLog.createMany({
        data: allocations.map((a) => ({
          workdayId: w.id,
          userId: user.id,
          taskId: a.taskId ?? null,
          projectId: a.taskId
            ? (tasks.find((t) => t.id === a.taskId)?.projectId ?? null)
            : (a.projectId ?? null),
          hours: a.hours,
          description: a.description ?? null,
          date: w.date,
        })),
      });

      // Live rollup: booked hours land on each project's usedHours.
      const perProject = new Map<string, number>();
      for (const a of allocations) {
        const pid = a.taskId
          ? tasks.find((t) => t.id === a.taskId)?.projectId
          : a.projectId;
        if (pid) perProject.set(pid, (perProject.get(pid) ?? 0) + a.hours);
      }
      for (const [projectId, hours] of perProject) {
        if (hours > 0) {
          // No rounding: bookings come in quarter hours, and rounding each one
          // to a whole hour lost anything under 30 minutes and inflated the rest.
          await prisma.project.update({
            where: { id: projectId },
            data: { usedHours: { increment: hours } },
          });
        }
      }
    }

    const endedAt = new Date();
    // Ending straight from a break closes the break at the same moment.
    await closeOpenPause(w.id, endedAt);
    const updated = await prisma.workday.update({
      where: { id: w.id },
      data: {
        workedSeconds,
        lastStartedAt: null,
        status: "ENDED",
        endedAt,
        summary: body.summary?.trim() ? body.summary.trim() : null,
      },
      include: { pauses: { orderBy: { startedAt: "asc" } } },
    });
    res.json({ item: toDto(updated) });
  }),
);
