import { Router } from 'express';
import type { SearchResultDto } from '../../../../shared/types/src/index';
import { asyncHandler } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { authenticate, teamScopeIds } from '../middleware/auth';

/**
 * Global search across projects, tasks, people and leads.
 *
 * Every branch is scoped the same way the dedicated pages are, so search can
 * never become a side door: the CEO sees everything, a manager their
 * department, a team lead their team, and an employee only their own work.
 */
export const searchRouter = Router();
searchRouter.use(authenticate);

const PER_TYPE = 5;

searchRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2) {
      res.json({ items: [] });
      return;
    }
    const like = { contains: q, mode: 'insensitive' as const };
    const isCeo = user.role === 'SUPER_ADMIN';
    const isManager = user.role === 'MANAGER';
    const dept = user.departmentId ?? '__none__';
    // Self for an employee; self plus reports for a lead.
    const scopeIds = await teamScopeIds(user);

    const items: SearchResultDto[] = [];

    // ---- Projects ----
    const projectWhere = isCeo
      ? {}
      : isManager
        ? { departmentId: dept }
        : // A member sees the projects they (or their team) are assigned to.
          { assignments: { some: { userId: { in: scopeIds } } } };
    const projects = await prisma.project.findMany({
      where: {
        ...projectWhere,
        OR: [{ name: like }, { code: like }, { clientName: like }],
      },
      select: { id: true, name: true, code: true, clientName: true, status: true },
      orderBy: { createdAt: 'desc' },
      take: PER_TYPE,
    });
    for (const p of projects) {
      items.push({
        type: 'project',
        id: p.id,
        title: p.name,
        subtitle: [p.code, p.clientName].filter(Boolean).join(' · ') || p.status,
      });
    }

    // ---- Tasks ----
    const taskWhere = isCeo
      ? {}
      : isManager
        ? { departmentId: dept }
        : { assigneeId: { in: scopeIds } };
    const tasks = await prisma.task.findMany({
      where: { ...taskWhere, OR: [{ title: like }, { description: like }] },
      select: {
        id: true,
        title: true,
        status: true,
        project: { select: { name: true } },
        assignee: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: PER_TYPE,
    });
    for (const t of tasks) {
      items.push({
        type: 'task',
        id: t.id,
        title: t.title,
        subtitle: [t.project?.name, t.assignee?.name].filter(Boolean).join(' · ') || t.status,
      });
    }

    // ---- People ----
    // Employees have no directory at all, so search gives them none either.
    if (user.role !== 'EMPLOYEE') {
      const peopleWhere = isCeo
        ? { role: { not: 'SUPER_ADMIN' } }
        : isManager
          ? { departmentId: dept, role: { not: 'SUPER_ADMIN' } }
          : { id: { in: scopeIds } };
      const people = await prisma.user.findMany({
        where: { ...peopleWhere, OR: [{ name: like }, { email: like }, { title: like }] },
        select: {
          id: true,
          name: true,
          title: true,
          role: true,
          department: { select: { name: true } },
        },
        orderBy: { name: 'asc' },
        take: PER_TYPE,
      });
      for (const u of people) {
        items.push({
          type: 'person',
          id: u.id,
          title: u.name,
          subtitle: [u.title, u.department?.name].filter(Boolean).join(' · ') || u.role,
        });
      }
    }

    // ---- Leads ----
    const leadWhere = isCeo
      ? {}
      : isManager
        ? { departmentId: dept }
        : { departmentId: dept, assigneeId: { in: scopeIds } };
    const leads = await prisma.lead.findMany({
      where: {
        ...leadWhere,
        OR: [{ name: like }, { company: like }, { dealTitle: like }, { code: like }],
      },
      select: {
        id: true,
        name: true,
        company: true,
        code: true,
        stage: true,
        assignee: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: PER_TYPE,
    });
    for (const l of leads) {
      items.push({
        type: 'lead',
        id: l.id,
        title: l.company ?? l.name,
        subtitle: [l.code, l.stage, l.assignee?.name].filter(Boolean).join(' · '),
      });
    }

    res.json({ items });
  }),
);
