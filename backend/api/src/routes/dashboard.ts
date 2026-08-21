import { Router } from 'express';
import type {
  CeoDashboardDto,
  EmployeeDashboardDto,
  ManagerDashboardDto,
  TeamLeadDashboardDto,
  TeamMemberDto,
} from '../../../../shared/types/src/index';
import { asyncHandler, forbidden } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { taskInclude, toTaskDto } from '../lib/taskDto';
import { authenticate } from '../middleware/auth';

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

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
        ]);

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
        })),
      };
      res.json(payload);
      return;
    }

    if (user.role === 'MANAGER') {
      if (!user.department) throw forbidden('Your account is not assigned to a department.');
      const departmentId = user.department.id;
      const [teamSize, activeProjects, pendingTasks, completedTasks, team] = await Promise.all([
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

      const payload: TeamLeadDashboardDto = {
        kind: 'teamlead',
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

    // EMPLOYEE
    const [myProjects, myTasks, pendingTasks, completedTasks, recentTasks] = await Promise.all([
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
    ]);

    const payload: EmployeeDashboardDto = {
      kind: 'employee',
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
