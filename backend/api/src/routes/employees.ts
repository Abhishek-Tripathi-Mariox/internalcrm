import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { toUserDto } from '../lib/dto';
import { buildMemberOverview } from '../lib/memberOverview';
import { asyncHandler, forbidden, notFound, parseBody, validationError } from '../lib/errors';
import { pageArgs, pageResponse, readPageParams, searchFilter } from '../lib/pagination';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole, resolveDepartmentScope } from '../middleware/auth';
import { recordAudit } from '../services/audit';

export const employeesRouter = Router();
employeesRouter.use(authenticate);

/**
 * The directory itself — reading, editing and removing people — belongs to
 * managers and the CEO.
 *
 * Creating one does not: a team lead builds their own team, through the same
 * form and the same route, with the parts that are not theirs to decide
 * (department, role, whose team) settled by the server instead of the client.
 */
const directory = requireRole('SUPER_ADMIN', 'MANAGER');

export const userInclude = {
  department: { select: { id: true, name: true } },
  teamLeadLinks: { include: { lead: { select: { id: true, name: true } } } },
  manager: { select: { id: true, name: true } },
} as const;

const ASSIGNABLE_ROLES = ['MANAGER', 'TEAM_LEAD', 'EMPLOYEE'] as const;
type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/**
 * Roles the CEO may hand out, their own included.
 *
 * A super admin belongs to no department and reports to nobody — the company
 * is their scope — so the fields that place everyone else are simply not
 * theirs. Only a super admin can create one: the top of the hierarchy is not
 * something a manager grants.
 */
const CREATABLE_ROLES = ['SUPER_ADMIN', ...ASSIGNABLE_ROLES] as const;
type CreatableRole = (typeof CREATABLE_ROLES)[number];

/**
 * Whether this person is hidden from the caller.
 *
 * A super admin is invisible to managers — they are not part of any
 * department's staff — but not to another super admin, who can create them
 * and therefore has to be able to find, edit and remove them. It reads as
 * missing rather than forbidden: an id should not reveal that an account
 * exists.
 */
function hiddenFrom(actor: { role: string }, target: { role: string }): boolean {
  return target.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN';
}

/**
 * Validates the team leads an employee is being placed under: each must exist,
 * must actually be a TEAM_LEAD, and must sit in the same department. A member
 * may report to several — every one of them sees that member's whole workload.
 * Only employees report to leads; for any other role the links are cleared.
 */
async function resolveTeamLeadIds(
  teamLeadIds: string[] | null | undefined,
  role: AssignableRole,
  departmentId: string,
  selfId?: string,
): Promise<string[]> {
  if (role !== 'EMPLOYEE' || !teamLeadIds || teamLeadIds.length === 0) return [];
  const ids = [...new Set(teamLeadIds)];
  if (selfId && ids.includes(selfId)) {
    throw validationError('A member cannot report to themselves.');
  }
  const leads = await prisma.user.findMany({ where: { id: { in: ids } } });
  if (leads.length !== ids.length || leads.some((l) => l.role !== 'TEAM_LEAD')) {
    throw validationError('One of the selected team leads does not exist.');
  }
  if (leads.some((l) => l.departmentId !== departmentId)) {
    throw forbidden('Every team lead must belong to the same department.');
  }
  return leads.map((l) => l.id);
}

/**
 * Validates the manager a team lead reports to: must exist, must actually be a
 * MANAGER, and must sit in the same department. Only team leads report to a
 * manager — for any other role the link is cleared.
 */
async function resolveManagerId(
  managerId: string | null | undefined,
  role: AssignableRole,
  departmentId: string,
  selfId?: string,
): Promise<string | null> {
  if (role !== 'TEAM_LEAD' || !managerId) return null;
  if (selfId && managerId === selfId) {
    throw validationError('A member cannot report to themselves.');
  }
  const manager = await prisma.user.findUnique({ where: { id: managerId } });
  if (!manager || manager.role !== 'MANAGER') {
    throw validationError('The selected manager does not exist.');
  }
  if (manager.departmentId !== departmentId) {
    throw forbidden('The manager must belong to the same department.');
  }
  return manager.id;
}

// Managers are always scoped to their own department; requesting another
// department's data (even by hand-editing the query string) returns 403.
employeesRouter.get(
  '/',
  directory,
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const requestedDept =
      typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined;
    const roleFilter = typeof req.query.role === 'string' ? req.query.role : undefined;
    const allowedFilters: readonly string[] =
      user.role === 'SUPER_ADMIN' ? CREATABLE_ROLES : ASSIGNABLE_ROLES;
    if (roleFilter && !allowedFilters.includes(roleFilter)) {
      throw validationError(`role filter must be one of: ${allowedFilters.join(', ')}.`);
    }

    const departmentId = resolveDepartmentScope(user, requestedDept);

    // Filters run in SQL so a page is a page of the *filtered* set — paging
    // first and filtering in the browser would drop matches off later pages.
    const q = typeof req.query.search === 'string' ? req.query.search : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const title = typeof req.query.title === 'string' ? req.query.title : undefined;
    const skill = typeof req.query.skill === 'string' ? req.query.skill : undefined;
    const joinedDays = Number(req.query.joinedWithinDays) || 0;
    if (status && !['ACTIVE', 'INACTIVE'].includes(status)) {
      throw validationError('status filter must be ACTIVE or INACTIVE.');
    }

    // Both the joined-window and the search term need their own OR group, so
    // they go into AND — two `OR` keys in one object would silently overwrite.
    const and: Array<Record<string, unknown>> = [];
    if (joinedDays > 0) {
      const since = new Date(Date.now() - joinedDays * 86400000);
      and.push({ OR: [{ joinedAt: { gte: since } }, { joinedAt: null, createdAt: { gte: since } }] });
    }
    const search = searchFilter(q, ['name', 'email', 'title', 'skills']);
    if (search) and.push(search);

    const where = {
      // A super admin can create one, so a super admin can see one — an
      // account nobody can find afterwards is an account nobody can manage.
      // Managers still see only the people they place.
      role:
        roleFilter ??
        (user.role === 'SUPER_ADMIN'
          ? { in: [...CREATABLE_ROLES] }
          : { in: [...ASSIGNABLE_ROLES] }),
      ...(departmentId ? { departmentId } : {}),
      ...(status ? { status } : {}),
      ...(title ? { title: { equals: title, mode: 'insensitive' as const } } : {}),
      ...(skill ? { skills: { contains: skill, mode: 'insensitive' as const } } : {}),
      ...(and.length > 0 ? { AND: and } : {}),
    };

    const params = readPageParams(req);
    const [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        include: userInclude,
        orderBy: [{ role: 'asc' }, { name: 'asc' }],
        ...pageArgs(params),
      }),
    ]);
    res.json(pageResponse(users.map(toUserDto), total, params));
  }),
);

employeesRouter.get(
  '/:id',
  directory,
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: userInclude,
    });
    if (!target || hiddenFrom(user, target)) throw notFound('User not found.');
    if (user.role === 'MANAGER' && target.departmentId !== user.departmentId) {
      throw forbidden('You can only access members of your own department.');
    }
    res.json({ item: toUserDto(target) });
  }),
);

/**
 * What a person is doing right now, for the read-only view behind a name in a
 * listing. Everything here is already visible to a manager somewhere else —
 * this only saves them opening four screens to assemble it.
 */
employeesRouter.get(
  '/:id/overview',
  directory,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: userInclude,
    });
    if (!target || hiddenFrom(actor, target)) throw notFound('User not found.');
    if (actor.role === 'MANAGER' && target.departmentId !== actor.departmentId) {
      throw forbidden('You can only access members of your own department.');
    }
    res.json({ item: await buildMemberOverview(target) });
  }),
);

const AVATAR_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(100).optional(),
  title: z.string().trim().max(80).optional(),
  role: z.enum(CREATABLE_ROLES).optional(),
  departmentId: z.string().optional(),
  teamLeadIds: z.array(z.string()).max(10).optional(),
  managerId: z.string().nullable().optional(),
  phone: z.string().trim().max(20).optional(),
  joiningDate: z.string().datetime().optional(),
  salary: z.number().int().min(0).max(100000000).optional(),
  skills: z.string().trim().max(300).optional(),
  notes: z.string().trim().max(1000).optional(),
  avatarUrl: z.string().regex(AVATAR_RE).max(200000).optional(),
});

employeesRouter.post(
  '/',
  requireRole('SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD'),
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(createSchema, req.body);

    let role: CreatableRole;
    // Null only for a super admin, who sits outside every department.
    let departmentId: string | null;
    // A lead adds people to their own team, and that is the whole of it: an
    // employee, in their department, reporting to them. None of the three is
    // read from the body, so an old or hand-rolled client cannot widen it.
    const asLead = actor.role === 'TEAM_LEAD';
    if (actor.role === 'SUPER_ADMIN') {
      role = body.role ?? 'EMPLOYEE';
      if (role === 'SUPER_ADMIN') {
        // The company is their department; a department here would be a
        // scope that means nothing for them.
        departmentId = null;
      } else {
        if (!body.departmentId) throw validationError('departmentId is required.');
        departmentId = body.departmentId;
      }
    } else if (body.role === 'SUPER_ADMIN') {
      throw forbidden('Only a super admin can create another super admin.');
    } else if (asLead) {
      if (body.role && body.role !== 'EMPLOYEE') {
        throw forbidden('A team lead can only add employees.');
      }
      role = 'EMPLOYEE';
      departmentId = resolveDepartmentScope(actor)!;
    } else {
      // Managers can only create members below them (employees and team
      // leads), and only inside their own department — role/departmentId from
      // the client are not trusted.
      if (body.role && body.role !== 'EMPLOYEE' && body.role !== 'TEAM_LEAD') {
        throw forbidden('Managers can only create employee or team lead accounts.');
      }
      if (body.departmentId && body.departmentId !== actor.departmentId) {
        throw forbidden('You can only add employees to your own department.');
      }
      role = body.role ?? 'EMPLOYEE';
      departmentId = resolveDepartmentScope(actor)!;
    }

    const department = departmentId
      ? await prisma.department.findUnique({ where: { id: departmentId } })
      : null;
    if (departmentId && !department) throw validationError('Department does not exist.');

    const existing = await prisma.user.findUnique({ where: { email: body.email } });
    if (existing) throw validationError('A user with this email already exists.');

    // A super admin reports to nobody and leads nobody: both helpers clear
    // their links for any role but EMPLOYEE / TEAM_LEAD anyway, and neither
    // has a department to check them against.
    const placed = role === 'SUPER_ADMIN' ? null : { role, departmentId: departmentId! };
    const teamLeadIds = placed
      ? await resolveTeamLeadIds(
          // A lead's new joiner reports to that lead — the field is not a
          // choice they get to make about somebody else's team.
          asLead ? [actor.id] : body.teamLeadIds,
          placed.role,
          placed.departmentId,
        )
      : [];
    // A manager creating a team lead defaults that lead to themselves.
    const managerId = placed
      ? await resolveManagerId(
          asLead ? null : (body.managerId ?? (actor.role === 'MANAGER' ? actor.id : null)),
          placed.role,
          placed.departmentId,
        )
      : null;

    const passwordHash = await bcrypt.hash(body.password ?? 'Welcome123!', 10);
    const created = await prisma.user.create({
      data: {
        name: body.name,
        email: body.email,
        passwordHash,
        role,
        title: body.title ?? null,
        phone: body.phone ?? null,
        joinedAt: body.joiningDate ? new Date(body.joiningDate) : null,
        // Pay is not a team lead's to set, even on someone they hired onto
        // their own team.
        salary: asLead ? null : (body.salary ?? null),
        skills: body.skills ?? null,
        notes: body.notes ?? null,
        avatarUrl: body.avatarUrl ?? null,
        departmentId,
        managerId,
        teamLeadLinks: { create: teamLeadIds.map((leadId) => ({ leadId })) },
      },
      include: userInclude,
    });

    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'User',
      entityId: created.id,
      entityLabel: created.name,
      departmentId,
      newValue: {
        name: created.name,
        email: created.email,
        role: created.role,
        title: created.title,
        department: department?.name ?? null,
        teamLeads: created.teamLeadLinks.map((t) => t.lead.name).join(', ') || null,
        manager: created.manager?.name ?? null,
      },
    });
    res.status(201).json({ item: toUserDto(created) });
  }),
);

const updateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  title: z.string().trim().max(80).nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  role: z.enum(ASSIGNABLE_ROLES).optional(),
  departmentId: z.string().optional(),
  teamLeadIds: z.array(z.string()).max(10).optional(),
  managerId: z.string().nullable().optional(),
  phone: z.string().trim().max(20).nullable().optional(),
  joiningDate: z.string().datetime().nullable().optional(),
  salary: z.number().int().min(0).max(100000000).nullable().optional(),
  skills: z.string().trim().max(300).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  avatarUrl: z.string().regex(AVATAR_RE).max(200000).nullable().optional(),
});

employeesRouter.patch(
  '/:id',
  directory,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(updateSchema, req.body);

    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: userInclude,
    });
    if (!target || hiddenFrom(actor, target)) throw notFound('User not found.');

    if (actor.role === 'MANAGER') {
      if (target.departmentId !== actor.departmentId) {
        throw forbidden('You can only manage members of your own department.');
      }
      if (target.role !== 'EMPLOYEE' && target.role !== 'TEAM_LEAD') {
        throw forbidden('Managers can only manage employee and team lead accounts.');
      }
      // Role and department changes are CEO-only operations.
      if (body.role !== undefined || body.departmentId !== undefined) {
        throw forbidden('Only a super admin can change roles or departments.');
      }
    }
    if (actor.id === target.id && body.status === 'INACTIVE') {
      throw validationError('You cannot deactivate your own account.');
    }

    let newDepartment = target.department;
    const departmentChanged =
      body.departmentId !== undefined && body.departmentId !== target.departmentId;
    if (departmentChanged) {
      const dept = await prisma.department.findUnique({ where: { id: body.departmentId } });
      if (!dept) throw validationError('Department does not exist.');
      newDepartment = dept;
    }

    // A move to another department drops stale team-lead links unless the
    // caller picks new ones; every lead is re-validated below.
    const effectiveRole = (body.role ?? target.role) as AssignableRole;
    const requestedLeadIds =
      body.teamLeadIds === undefined
        ? departmentChanged
          ? []
          : target.teamLeadLinks.map((t) => t.leadId)
        : body.teamLeadIds;
    const teamLeadIds = await resolveTeamLeadIds(
      requestedLeadIds,
      effectiveRole,
      body.departmentId ?? target.departmentId ?? '',
      target.id,
    );
    const requestedManagerId =
      body.managerId === undefined
        ? departmentChanged
          ? null
          : target.managerId
        : body.managerId;
    const managerId = await resolveManagerId(
      requestedManagerId,
      effectiveRole,
      body.departmentId ?? target.departmentId ?? '',
      target.id,
    );

    const updated = await prisma.user.update({
      where: { id: target.id },
      data: {
        name: body.name ?? target.name,
        title: body.title === undefined ? target.title : body.title,
        status: body.status ?? target.status,
        role: body.role ?? target.role,
        departmentId: body.departmentId ?? target.departmentId,
        managerId,
        // Replace the whole set: leaving stale rows behind would keep a lead
        // seeing someone who no longer reports to them.
        teamLeadLinks: {
          deleteMany: {},
          create: teamLeadIds.map((leadId) => ({ leadId })),
        },
        phone: body.phone === undefined ? target.phone : body.phone,
        joinedAt:
          body.joiningDate === undefined
            ? target.joinedAt
            : body.joiningDate
              ? new Date(body.joiningDate)
              : null,
        salary: body.salary === undefined ? target.salary : body.salary,
        skills: body.skills === undefined ? target.skills : body.skills,
        notes: body.notes === undefined ? target.notes : body.notes,
        avatarUrl: body.avatarUrl === undefined ? target.avatarUrl : body.avatarUrl,
      },
      include: userInclude,
    });

    // Someone who is no longer a lead cannot keep reports.
    if (target.role === 'TEAM_LEAD' && updated.role !== 'TEAM_LEAD') {
      await prisma.teamMembership.deleteMany({ where: { leadId: target.id } });
    }
    // Same for a manager who is no longer a manager.
    if (target.role === 'MANAGER' && updated.role !== 'MANAGER') {
      await prisma.user.updateMany({
        where: { managerId: target.id },
        data: { managerId: null },
      });
    }

    const oldValue = {
      name: target.name,
      title: target.title,
      status: target.status,
      role: target.role,
      department: target.department?.name ?? null,
      teamLeads: target.teamLeadLinks.map((t) => t.lead.name).join(', ') || null,
      manager: target.manager?.name ?? null,
    };
    const newValue = {
      name: updated.name,
      title: updated.title,
      status: updated.status,
      role: updated.role,
      department: newDepartment?.name ?? null,
      teamLeads: updated.teamLeadLinks.map((t) => t.lead.name).join(', ') || null,
      manager: updated.manager?.name ?? null,
    };

    // Role and department changes get dedicated audit actions on top of the
    // generic UPDATE so they are easy to filter for.
    const action =
      updated.role !== target.role
        ? 'ROLE_CHANGE'
        : updated.departmentId !== target.departmentId
          ? 'DEPARTMENT_CHANGE'
          : 'UPDATE';

    await recordAudit(req, {
      action,
      entityType: 'User',
      entityId: updated.id,
      entityLabel: updated.name,
      departmentId: updated.departmentId,
      oldValue,
      newValue,
    });
    res.json({ item: toUserDto(updated) });
  }),
);

employeesRouter.delete(
  '/:id',
  directory,
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: userInclude,
    });
    if (!target || hiddenFrom(actor, target)) throw notFound('User not found.');
    if (target.id === actor.id) throw validationError('You cannot delete your own account.');
    if (target.role === 'SUPER_ADMIN') {
      // Removing the last one locks everybody out of the company's own
      // administration, and nothing left in the app could put it back.
      const remaining = await prisma.user.count({ where: { role: 'SUPER_ADMIN' } });
      if (remaining <= 1) {
        throw validationError('This is the only super admin — the company would have none.');
      }
    }

    await prisma.user.delete({ where: { id: target.id } });
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'User',
      entityId: target.id,
      entityLabel: target.name,
      departmentId: target.departmentId,
      oldValue: {
        name: target.name,
        email: target.email,
        role: target.role,
        department: target.department?.name ?? null,
      },
    });
    res.status(204).end();
  }),
);
