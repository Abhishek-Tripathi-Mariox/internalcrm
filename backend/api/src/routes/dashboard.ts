import { Router } from 'express';
import type {
  AttentionCountsDto,
  CeoDashboardDto,
  DashboardInsightsDto,
  DeliveryStatsDto,
  PipelineStageDto,
  ProjectRiskDto,
  ProjectRiskFlag,
  EmployeeDashboardDto,
  ManagerDashboardDto,
  TeamLeadDashboardDto,
  TeamMemberDto,
} from '../../../../shared/types/src/index';
import { asyncHandler, forbidden } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { BREAK_ALLOWANCE_HOURS, DEFAULT_TARGET_HOURS } from '../lib/workdayPolicy';
import { taskInclude, toTaskDto } from '../lib/taskDto';
import { authenticate } from '../middleware/auth';
import { getLeadOptions } from './leads';

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

/**
 * Whose numbers a dashboard is about.
 * - `{}`            the whole company (CEO)
 * - `{ departmentId }` one department (manager)
 * - `{ userIds }`   a named set of people (team lead, employee)
 *
 * Every helper below reads this rather than taking a role, so a new role is a
 * new scope and not a new copy of the same queries.
 */
interface Scope {
  departmentId?: string;
  userIds?: string[];
}

const DAY_MS = 86400000;
/** How far hours may run ahead of the calendar before it is worth flagging. */
const BURN_AHEAD_POINTS = 15;
const TERMINAL_STAGES = new Set(['WON', 'LOST']);

/**
 * Live projects that need attention, worst first.
 *
 * Hours come from TimeLog, not from Project.usedHours: that column is a
 * one-way counter which the seed also writes directly, so a burn figure built
 * on it would drift. The budget includes change-request hours, because a CR is
 * scope the project is genuinely allowed to spend.
 */
async function projectsAtRisk(
  scope: Scope,
): Promise<{ items: ProjectRiskDto[]; live: number }> {
  const inScope = scope.departmentId
    ? { departmentId: scope.departmentId }
    : scope.userIds
      ? { assignments: { some: { userId: { in: scope.userIds } } } }
      : {};
  const live = await prisma.project.findMany({
    where: { AND: [inScope, { status: { not: 'COMPLETED' } }] },
    select: {
      id: true,
      name: true,
      code: true,
      status: true,
      totalHours: true,
      startDate: true,
      deadline: true,
      department: { select: { name: true } },
      changeRequests: { select: { additionalHours: true } },
    },
  });
  if (live.length === 0) return { items: [], live: 0 };

  const booked = await prisma.timeLog.groupBy({
    by: ['projectId'],
    where: { projectId: { in: live.map((p) => p.id) } },
    _sum: { hours: true },
  });
  const loggedBy = new Map(booked.map((b) => [b.projectId, b._sum.hours ?? 0]));

  const now = Date.now();
  const items: ProjectRiskDto[] = [];

  for (const p of live) {
    const budgetHours =
      p.totalHours + p.changeRequests.reduce((sum, cr) => sum + cr.additionalHours, 0);
    const loggedHours = loggedBy.get(p.id) ?? 0;
    const hoursPct = budgetHours > 0 ? Math.round((loggedHours / budgetHours) * 100) : 0;

    // Share of the schedule gone. Needs both ends of the window to mean anything.
    const timePct =
      p.startDate && p.deadline && p.deadline.getTime() > p.startDate.getTime()
        ? Math.min(
            100,
            Math.max(
              0,
              Math.round(
                ((now - p.startDate.getTime()) /
                  (p.deadline.getTime() - p.startDate.getTime())) *
                  100,
              ),
            ),
          )
        : null;

    const overdue = !!p.deadline && p.deadline.getTime() < now;
    const overBudget = budgetHours > 0 && loggedHours > budgetHours;

    const flags: ProjectRiskFlag[] = [];
    if (overBudget) flags.push('OVER_BUDGET');
    if (overdue) flags.push('OVERDUE');
    // Only worth saying while there is still budget left — once it is blown,
    // OVER_BUDGET is the louder and truer statement.
    if (
      !overBudget &&
      timePct !== null &&
      budgetHours > 0 &&
      hoursPct > 0 &&
      hoursPct - timePct >= BURN_AHEAD_POINTS
    ) {
      flags.push('BURN_AHEAD');
    }
    if (flags.length === 0) continue;

    items.push({
      id: p.id,
      name: p.name,
      code: p.code,
      departmentName: p.department.name,
      status: p.status as ProjectRiskDto['status'],
      budgetHours,
      loggedHours,
      hoursPct: Math.min(999, hoursPct),
      timePct,
      deadline: p.deadline?.toISOString() ?? null,
      daysLate:
        overdue && p.deadline
          ? Math.floor((now - p.deadline.getTime()) / DAY_MS)
          : null,
      flags,
    });
  }

  items.sort(
    (a, b) =>
      b.flags.length - a.flags.length ||
      (b.daysLate ?? 0) - (a.daysLate ?? 0) ||
      b.hoursPct - (b.timePct ?? 0) - (a.hoursPct - (a.timePct ?? 0)),
  );
  // A dashboard panel, not a report — the projects page carries the full list.
  return { items: items.slice(0, 8), live: live.length };
}

/** Open pipeline by stage, ordered by the vocabulary the board itself uses. */
async function salesPipeline(scope: Scope): Promise<{
  stages: PipelineStageDto[];
  openValue: number;
  wonValue: number;
}> {
  const inScope = scope.userIds
    ? { assigneeId: { in: scope.userIds } }
    : scope.departmentId
      ? { departmentId: scope.departmentId }
      : {};
  const [options, grouped] = await Promise.all([
    getLeadOptions(),
    prisma.lead.groupBy({
      by: ['stage'],
      where: inScope,
      _count: { _all: true },
      _sum: { value: true },
    }),
  ]);
  const byStage = new Map(
    grouped.map((g) => [g.stage, { count: g._count._all, value: g._sum.value ?? 0 }]),
  );

  const stages: PipelineStageDto[] = [];
  for (const stage of options.stages) {
    const row = byStage.get(stage);
    if (!row) continue;
    stages.push({ stage, count: row.count, value: row.value });
  }
  // A stage removed from the vocabulary can still hold leads; showing them
  // beats a total that does not add up.
  for (const [stage, row] of byStage) {
    if (!options.stages.includes(stage)) {
      stages.push({ stage, count: row.count, value: row.value });
    }
  }

  let openValue = 0;
  for (const s of stages) if (!TERMINAL_STAGES.has(s.stage)) openValue += s.value;
  return { stages, openValue, wonValue: byStage.get('WON')?.value ?? 0 };
}

/** First day of the month `offset` months back, local time. */
function monthStart(offset = 0): Date {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth() - offset, 1);
}

function dayKey(d: Date): string {
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const STALE_DAYS = 14;

/** Work that is quietly rotting, inside one scope. All of it actionable. */
async function attentionCounts(scope: Scope): Promise<AttentionCountsDto> {
  const now = new Date();

  // A task belongs to a scope by department, or by who holds it.
  const taskWhere = scope.userIds
    ? { assigneeId: { in: scope.userIds } }
    : scope.departmentId
      ? { departmentId: scope.departmentId }
      : {};
  // Unassigned work has no holder, so a person-scoped viewer sees the
  // unassigned work on the projects their people are actually on.
  const unassignedWhere = scope.userIds
    ? {
        assigneeId: null,
        status: { not: 'DONE' },
        project: { assignments: { some: { userId: { in: scope.userIds } } } },
      }
    : { assigneeId: null, status: { not: 'DONE' }, ...(scope.departmentId ? { departmentId: scope.departmentId } : {}) };
  const followUpWhere = scope.userIds
    ? { assignedToId: { in: scope.userIds } }
    : scope.departmentId
      ? { lead: { departmentId: scope.departmentId } }
      : {};

  const [anyFollowUps, overdueFollowUps, overdueTasks, unassignedTasks, staleTasks, openBugs] =
    await Promise.all([
      // Whether chasing leads is this person's job at all — not whether any
      // are overdue right now. A developer with no leads should not be shown
      // a follow-up card reading zero that links to a page they never use;
      // a salesperson who is on top of theirs should still see the zero.
      prisma.followUp.count({ where: followUpWhere, take: 1 }),
      prisma.followUp.count({
        where: { AND: [followUpWhere, { status: 'PENDING', scheduledAt: { lt: now } }] },
      }),
      prisma.task.count({
        where: {
          AND: [taskWhere, { dueDate: { lt: now }, status: { notIn: ['DONE', 'BUG'] } }],
        },
      }),
      prisma.task.count({ where: unassignedWhere }),
      prisma.task.count({
        where: {
          AND: [
            taskWhere,
            {
              status: { not: 'DONE' },
              updatedAt: { lt: new Date(now.getTime() - STALE_DAYS * DAY_MS) },
            },
          ],
        },
      }),
      prisma.task.count({ where: { AND: [taskWhere, { status: 'BUG' }] } }),
    ]);
  return {
    // Null, not zero: "no follow-up work here" and "none overdue" are
    // different answers, and only one of them is worth a card.
    overdueFollowUps: anyFollowUps > 0 ? overdueFollowUps : null,
    overdueTasks,
    unassignedTasks,
    staleTasks,
    openBugs,
  };
}

/**
 * Delivery this month against last, plus how full the days were.
 *
 * Utilisation divides booked hours by the work in the workdays that exist —
 * each day's target less its break, since nobody books a break — so it says
 * "on the days people worked, was the target filled". Dividing by headcount ×
 * calendar days instead would need a working-day calendar the app does not
 * have, and would read as a much lower, misleading number.
 */
async function deliveryStats(scope: Scope): Promise<DeliveryStatsDto> {
  const thisMonth = dayKey(monthStart(0));
  const prevMonth = dayKey(monthStart(1));
  const today = dayKey(new Date());

  // Hours and workdays belong to people, so both narrow the same way.
  const byPerson = scope.userIds
    ? { userId: { in: scope.userIds } }
    : scope.departmentId
      ? { user: { departmentId: scope.departmentId } }
      : {};
  const crWhere = scope.departmentId
    ? { project: { status: { not: 'COMPLETED' }, departmentId: scope.departmentId } }
    : scope.userIds
      ? {
          project: {
            status: { not: 'COMPLETED' },
            assignments: { some: { userId: { in: scope.userIds } } },
          },
        }
      : { project: { status: { not: 'COMPLETED' } } };

  const [current, previous, targets, daysWithBreak, crs] = await Promise.all([
    prisma.timeLog.aggregate({
      where: { AND: [byPerson, { date: { gte: thisMonth, lte: today } }] },
      _sum: { hours: true },
    }),
    prisma.timeLog.aggregate({
      where: { AND: [byPerson, { date: { gte: prevMonth, lt: thisMonth } }] },
      _sum: { hours: true },
    }),
    prisma.workday.aggregate({
      where: { AND: [byPerson, { date: { gte: thisMonth, lte: today } }] },
      _sum: { targetHours: true },
    }),
    // Days whose target has the break inside it. Only those give an hour back:
    // a day stored under the old eight-hour target never counted a break, so
    // taking one off it would shrink the month and inflate the percentage.
    prisma.workday.count({
      where: {
        AND: [
          byPerson,
          { date: { gte: thisMonth, lte: today } },
          { targetHours: DEFAULT_TARGET_HOURS },
        ],
      },
    }),
    // Live scope only: a completed project's change requests are history.
    prisma.changeRequest.aggregate({
      where: crWhere,
      _sum: { additionalHours: true, additionalPrice: true },
    }),
  ]);

  const booked = current._sum.hours ?? 0;
  // Utilisation is booked work against the work in those days — the break is
  // taken back out, or a fully booked month would read as 89% used.
  const target = Math.max(
    0,
    (targets._sum.targetHours ?? 0) - daysWithBreak * BREAK_ALLOWANCE_HOURS,
  );
  return {
    hoursThisMonth: Math.round(booked * 100) / 100,
    hoursPrevMonth: Math.round((previous._sum.hours ?? 0) * 100) / 100,
    utilisationPct: target > 0 ? Math.round((booked / target) * 100) : null,
    scopeAddedHours: crs._sum.additionalHours ?? 0,
    scopeAddedValue: crs._sum.additionalPrice ?? 0,
  };
}

/**
 * The analytical half of any dashboard. Same questions for every role; only
 * the scope changes. A scope with no leads gets an empty pipeline rather than
 * a row of zeroes — the sales panel then simply does not render for them.
 */
async function buildInsights(scope: Scope): Promise<DashboardInsightsDto> {
  const [attention, delivery, risk, pipeline] = await Promise.all([
    attentionCounts(scope),
    deliveryStats(scope),
    projectsAtRisk(scope),
    salesPipeline(scope),
  ]);
  return {
    attention,
    delivery,
    projectsAtRisk: risk.items,
    liveProjects: risk.live,
    pipeline: pipeline.stages,
    pipelineOpenValue: pipeline.openValue,
    pipelineWonValue: pipeline.wonValue,
  };
}

// One endpoint, three shapes: the payload is derived from the authenticated
// user's role and department on the server.
dashboardRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user!;

    if (user.role === 'SUPER_ADMIN') {
      const [
        totalEmployees,
        totalManagers,
        totalTeamLeads,
        activeProjects,
        pendingTasks,
        departments,
        insights,
        deptHours,
      ] = await Promise.all([
          prisma.user.count({ where: { role: 'EMPLOYEE' } }),
          prisma.user.count({ where: { role: 'MANAGER' } }),
          prisma.user.count({ where: { role: 'TEAM_LEAD' } }),
          prisma.project.count({ where: { status: 'ACTIVE' } }),
          prisma.task.count({ where: { status: { not: 'DONE' } } }),
          prisma.department.findMany({
            include: {
              users: { select: { role: true } },
              projects: { select: { id: true } },
              tasks: { select: { status: true } },
            },
            orderBy: { name: 'asc' },
          }),
          buildInsights({}),
          // Hours booked this month, grouped by the booker's department.
          prisma.timeLog.groupBy({
            by: ['userId'],
            where: { date: { gte: dayKey(monthStart(0)), lte: dayKey(new Date()) } },
            _sum: { hours: true },
          }),
        ]);

        // groupBy cannot reach through a relation, so the users are mapped
        // to their department here.
        const bookers = await prisma.user.findMany({
          where: { id: { in: deptHours.map((h) => h.userId) } },
          select: { id: true, departmentId: true },
        });
        const deptOfUser = new Map(bookers.map((u) => [u.id, u.departmentId]));
        const hoursByDept = new Map<string, number>();
        for (const row of deptHours) {
          const dept = deptOfUser.get(row.userId);
          if (!dept) continue;
          hoursByDept.set(dept, (hoursByDept.get(dept) ?? 0) + (row._sum.hours ?? 0));
        }

      const payload: CeoDashboardDto = {
        kind: 'ceo',
        totalEmployees,
        totalManagers,
        totalTeamLeads,
        totalDepartments: departments.length,
        activeProjects,
        pendingTasks,
        departments: departments.map((d) => ({
          id: d.id,
          name: d.name,
          managerCount: d.users.filter((u) => u.role === 'MANAGER').length,
          teamLeadCount: d.users.filter((u) => u.role === 'TEAM_LEAD').length,
          employeeCount: d.users.filter((u) => u.role === 'EMPLOYEE').length,
          projectCount: d.projects.length,
          pendingTaskCount: d.tasks.filter((t) => t.status !== 'DONE').length,
          hoursThisMonth: Math.round((hoursByDept.get(d.id) ?? 0) * 100) / 100,
        })),
        ...insights,
      };
      res.json(payload);
      return;
    }

    if (user.role === 'MANAGER') {
      if (!user.department) throw forbidden('Your account is not assigned to a department.');
      const departmentId = user.department.id;
      const [teamSize, activeProjects, pendingTasks, completedTasks, team, insights] =
        await Promise.all([
        prisma.user.count({ where: { departmentId, role: 'EMPLOYEE' } }),
        prisma.project.count({ where: { departmentId, status: 'ACTIVE' } }),
        prisma.task.count({ where: { departmentId, status: { not: 'DONE' } } }),
        prisma.task.count({ where: { departmentId, status: 'DONE' } }),
        prisma.user.findMany({
          where: { departmentId, role: 'EMPLOYEE' },
          select: { id: true, name: true, title: true, status: true },
          orderBy: { name: 'asc' },
          take: 8,
        }),
        buildInsights({ departmentId }),
      ]);

      const payload: ManagerDashboardDto = {
        kind: 'manager',
        department: user.department,
        teamSize,
        activeProjects,
        pendingTasks,
        completedTasks,
        team: team.map((t) => ({
          id: t.id,
          name: t.name,
          title: t.title,
          status: t.status as 'ACTIVE' | 'INACTIVE',
        })),
        ...insights,
      };
      res.json(payload);
      return;
    }

    // TEAM_LEAD: own workload, then the team reporting to them.
    if (user.role === 'TEAM_LEAD') {
      const [myProjects, myTasks, pendingTasks, completedTasks, recentTasks, members] =
        await Promise.all([
          prisma.projectAssignment.count({ where: { userId: user.id } }),
          prisma.task.count({ where: { assigneeId: user.id } }),
          prisma.task.count({ where: { assigneeId: user.id, status: { not: 'DONE' } } }),
          prisma.task.count({ where: { assigneeId: user.id, status: 'DONE' } }),
          prisma.task.findMany({
            where: { assigneeId: user.id },
            include: taskInclude,
            orderBy: { updatedAt: 'desc' },
            take: 5,
          }),
          prisma.user.findMany({
            where: { teamLeadLinks: { some: { leadId: user.id } } },
            select: {
              id: true,
              name: true,
              email: true,
              title: true,
              status: true,
              avatarUrl: true,
            },
            orderBy: { name: 'asc' },
          }),
        ]);

      const ids = members.map((m) => m.id);
      const [teamPending, teamDone] = ids.length
        ? await Promise.all([
            prisma.task.groupBy({
              by: ['assigneeId'],
              where: { assigneeId: { in: ids }, status: { not: 'DONE' } },
              _count: { _all: true },
            }),
            prisma.task.groupBy({
              by: ['assigneeId'],
              where: { assigneeId: { in: ids }, status: 'DONE' },
              _count: { _all: true },
            }),
          ])
        : [[], []];

      const team: TeamMemberDto[] = members.map((m) => ({
        id: m.id,
        name: m.name,
        email: m.email,
        title: m.title,
        status: m.status as TeamMemberDto['status'],
        avatarUrl: m.avatarUrl,
        pendingTasks: teamPending.find((p) => p.assigneeId === m.id)?._count._all ?? 0,
        completedTasks: teamDone.find((d) => d.assigneeId === m.id)?._count._all ?? 0,
      }));

      // A lead's numbers cover themselves plus their people — the same reach
      // every other lead-facing route uses.
      const insights = await buildInsights({ userIds: [user.id, ...ids] });

      const payload: TeamLeadDashboardDto = {
        kind: 'teamlead',
        ...insights,
        department: user.department,
        myProjects,
        myTasks,
        pendingTasks,
        completedTasks,
        recentTasks: recentTasks.map(toTaskDto),
        teamSize: team.length,
        teamPendingTasks: team.reduce((s, m) => s + m.pendingTasks, 0),
        teamCompletedTasks: team.reduce((s, m) => s + m.completedTasks, 0),
        // A preview only — the counts above still cover the whole team, and
        // "View all" goes to the paginated My Team page. Mirrors the manager
        // dashboard, which caps its team preview the same way.
        team: team.slice(0, 8),
      };
      res.json(payload);
      return;
    }

    // EMPLOYEE — the same panels as everyone else, scoped to just them.
    const [myProjects, myTasks, pendingTasks, completedTasks, recentTasks, insights] =
      await Promise.all([
        prisma.projectAssignment.count({ where: { userId: user.id } }),
        prisma.task.count({ where: { assigneeId: user.id } }),
        prisma.task.count({ where: { assigneeId: user.id, status: { not: 'DONE' } } }),
        prisma.task.count({ where: { assigneeId: user.id, status: 'DONE' } }),
        prisma.task.findMany({
          where: { assigneeId: user.id },
          include: taskInclude,
          orderBy: { updatedAt: 'desc' },
          take: 5,
        }),
        buildInsights({ userIds: [user.id] }),
      ]);

    const payload: EmployeeDashboardDto = {
      kind: 'employee',
      ...insights,
      department: user.department,
      myProjects,
      myTasks,
      pendingTasks,
      completedTasks,
      recentTasks: recentTasks.map(toTaskDto),
    };
    res.json(payload);
  }),
);
