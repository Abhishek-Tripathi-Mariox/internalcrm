import { Router } from 'express';
import { z } from 'zod';
import type { DepartmentDto } from '../../../../shared/types/src/index';
import { asyncHandler, notFound, parseBody, validationError } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { recordAudit } from '../services/audit';

export const departmentsRouter = Router();
departmentsRouter.use(authenticate);

type DeptWithRelations = {
  id: string;
  name: string;
  description: string | null;
  head: { id: string; name: string } | null;
  users: { role: string }[];
  _count: { projects: number; tasks: number };
};

function toDto(d: DeptWithRelations): DepartmentDto {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    head: d.head,
    managerCount: d.users.filter((u) => u.role === 'MANAGER').length,
    teamLeadCount: d.users.filter((u) => u.role === 'TEAM_LEAD').length,
    employeeCount: d.users.filter((u) => u.role === 'EMPLOYEE').length,
    projectCount: d._count.projects,
    taskCount: d._count.tasks,
  };
}

const deptInclude = {
  head: { select: { id: true, name: true } },
  users: { select: { role: true } },
  _count: { select: { projects: true, tasks: true } },
} as const;

async function resolveHeadId(headId: string | undefined | null): Promise<string | null> {
  if (!headId) return null;
  const head = await prisma.user.findUnique({ where: { id: headId } });
  if (!head || head.role === 'SUPER_ADMIN') {
    throw validationError('Department head must be an existing member.');
  }
  return head.id;
}

// CEO and managers see the full department list (managers can create
// departments, so they need to see them); employees see only their own.
// Member/project/task data inside a department stays scoped elsewhere.
departmentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const where = user.role === 'EMPLOYEE' ? { id: user.departmentId ?? '__none__' } : {};
    const departments = await prisma.department.findMany({
      where,
      include: deptInclude,
      orderBy: { name: 'asc' },
    });
    res.json({ items: departments.map(toDto) });
  }),
);

const createSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(500).optional(),
  headId: z.string().optional(),
});

// Creating departments is open to managers as well; editing and deleting
// remain CEO-only.
departmentsRouter.post(
  '/',
  requireRole('SUPER_ADMIN', 'MANAGER'),
  asyncHandler(async (req, res) => {
    const body = parseBody(createSchema, req.body);
    const existing = await prisma.department.findUnique({ where: { name: body.name } });
    if (existing) throw validationError('A department with this name already exists.');

    const headId = await resolveHeadId(body.headId);
    const created = await prisma.department.create({
      data: { name: body.name, description: body.description ?? null, headId },
      include: deptInclude,
    });
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Department',
      entityId: created.id,
      entityLabel: created.name,
      departmentId: created.id,
      newValue: {
        name: created.name,
        description: created.description,
        head: created.head?.name ?? null,
      },
    });
    res.status(201).json({ item: toDto(created) });
  }),
);

const updateSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  headId: z.string().nullable().optional(),
});

departmentsRouter.patch(
  '/:id',
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const body = parseBody(updateSchema, req.body);
    const existing = await prisma.department.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Department not found.');

    if (body.name && body.name !== existing.name) {
      const clash = await prisma.department.findUnique({ where: { name: body.name } });
      if (clash) throw validationError('A department with this name already exists.');
    }

    const updated = await prisma.department.update({
      where: { id: existing.id },
      data: {
        name: body.name ?? existing.name,
        description: body.description === undefined ? existing.description : body.description,
        headId:
          body.headId === undefined ? existing.headId : await resolveHeadId(body.headId),
      },
      include: deptInclude,
    });
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Department',
      entityId: updated.id,
      entityLabel: updated.name,
      departmentId: updated.id,
      oldValue: { name: existing.name, description: existing.description },
      newValue: {
        name: updated.name,
        description: updated.description,
        head: updated.head?.name ?? null,
      },
    });
    res.json({ item: toDto(updated) });
  }),
);

departmentsRouter.delete(
  '/:id',
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const existing = await prisma.department.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { users: true } } },
    });
    if (!existing) throw notFound('Department not found.');
    if (existing._count.users > 0) {
      throw validationError('Move or remove all members before deleting a department.');
    }

    await prisma.department.delete({ where: { id: existing.id } });
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'Department',
      entityId: existing.id,
      entityLabel: existing.name,
      oldValue: { name: existing.name, description: existing.description },
    });
    res.status(204).end();
  }),
);
