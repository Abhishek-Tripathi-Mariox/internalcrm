import { Router, type Request } from 'express';
import { z } from 'zod';
import { asyncHandler, forbidden, notFound, parseBody, validationError } from '../lib/errors';
import { pageArgs, pageResponse, readPageParams, searchFilter } from '../lib/pagination';
import { prisma } from '../lib/prisma';
import { projectInclude, toProjectDto } from '../lib/projectDto';
import { toUserDto } from '../lib/dto';
import { userInclude } from './employees';
import { authenticate, requireRole, resolveDepartmentScope, type AuthUser } from '../middleware/auth';
import { syncProjectStatus } from '../lib/statusSync';
import { diffAuditValues } from '../lib/auditDiff';
import { recordAudit } from '../services/audit';
import { notify } from '../services/notify';
import { getLeadOptions } from './leads';
import { raiseAlert } from '../services/alert';

// Project management for CEO (all departments) and managers (own department
// only; a foreign departmentId anywhere in the request returns 403).
// Employees use /api/my/projects instead.
export const projectsRouter = Router();
projectsRouter.use(authenticate);

/**
 * Running projects — reading, editing, milestones, documents — is manager and
 * CEO work.
 *
 * Two routes are not: filing a new project, and asking where it will be
 * delivered. A sales team lead converts the deal they won and a delivery lead
 * files the work they are about to run, so both go through the same route the
 * managers use, with the same rules applied to what they send.
 */
/**
 * Browsing every project is manager and CEO work.
 *
 * Running one is not: the team lead delivering a project changes its plan —
 * milestones, documents, change requests — so they reach the routes that act
 * on a project, and `outOfReach` narrows those to the projects that are
 * actually theirs. The list stays closed; their own live at /my/projects.
 */
const browse = requireRole('SUPER_ADMIN', 'MANAGER');
const manage = requireRole('SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD');
const fileProject = manage;

/**
 * The TEAM_LEAD running a project: optional, but when set must be a real lead
 * in the project's own department. Assigning one is what narrows the milestone
 * team pickers to that lead's people.
 */
const DELIVERY_DEPARTMENT = 'Technology';

/**
 * The two departments whose team leads may file a project.
 *
 * Sales, because the lead they won cannot be marked won without one, and
 * delivery, because they are the ones about to run it. A lead anywhere else
 * has no project to file — and if that changes, this list is the one place
 * that says so.
 */
const FILING_DEPARTMENTS = [DELIVERY_DEPARTMENT, 'Sales'];

/**
 * Whether this person may file a new project at all.
 *
 * Managers and the CEO always may. A team lead may only from one of the two
 * departments a project actually comes out of — checked by name, because that
 * is exactly what the rule above is about.
 */
async function assertMayFileProject(actor: AuthUser): Promise<void> {
  if (actor.role !== 'TEAM_LEAD') return;
  const department = actor.departmentId
    ? await prisma.department.findUnique({
        where: { id: actor.departmentId },
        select: { name: true },
      })
    : null;
  if (!department || !FILING_DEPARTMENTS.includes(department.name)) {
    throw forbidden(
      `Only ${FILING_DEPARTMENTS.join(' and ')} team leads can create projects.`,
    );
  }
}

/**
 * Which department delivers a new project.
 *
 * A project is built, and building is the technology team's job — sales wins
 * the deal, technology delivers it. So the answer never depends on who is
 * filling the form: every new project belongs to the delivery department, and
 * the form does not offer a choice it would then have to override.
 */
async function resolveDeliveryDepartment(actor: AuthUser): Promise<string> {
  const delivery = await prisma.department.findUnique({
    where: { name: DELIVERY_DEPARTMENT },
    select: { id: true },
  });
  if (delivery) return delivery.id;
  // No delivery team set up yet — fall back to the creator's own department
  // rather than refusing to create anything at all.
  if (actor.departmentId) return actor.departmentId;
  throw validationError(
    `No "${DELIVERY_DEPARTMENT}" department exists yet — create it before adding projects.`,
  );
}

/**
 * Tells a team lead that a project is now theirs to run.
 *
 * A blocking alert rather than a bell item: sales hands the delivery over and
 * walks away, so "I saw it" has to be recorded, not assumed. The same screen
 * an announcement uses — see services/alert.
 */
async function alertNewProjectLead(
  req: Request,
  teamLeadId: string,
  project: {
    id: string;
    name: string;
    code: string | null;
    clientName: string | null;
    deadline: Date | null;
    totalHours: number;
    description: string | null;
  },
): Promise<void> {
  const lead = await prisma.user.findUnique({
    where: { id: teamLeadId },
    select: { name: true },
  });
  const parts = [
    project.clientName ? `Client: ${project.clientName}.` : null,
    `${project.totalHours}h estimated.`,
    project.deadline ? `Due ${project.deadline.toISOString().slice(0, 10)}.` : null,
  ].filter(Boolean);
  // Whoever handed it over gets the last word: their note is the part the
  // lead actually needs, so it goes after the figures rather than being left
  // on a page nobody opens before starting.
  const note = project.description?.trim();
  await raiseAlert(req, [teamLeadId], {
    title: `You are running ${project.code ?? project.name}`,
    body: `${project.name} has been assigned to you as team lead. ${parts.join(' ')}${
      note ? `\n\n"${note}"` : ''
    }`,
    // `?project=` rather than `/projects/:id`: a team lead reads projects in
    // the employee portal, which has a list that opens one, not a page per
    // project. The same link still lands somewhere sensible elsewhere.
    link: `/projects?project=${project.id}`,
    audienceLabel: lead?.name ?? 'Team lead',
  });
}

/**
 * Whether this project is out of the caller's reach.
 *
 * - The CEO reaches everything.
 * - A MANAGER reaches their own department, plus anything they filed. Delivery
 *   work all lands in the technology department now, so department alone would
 *   take a won deal away from the sales manager who converted it the instant
 *   it saved.
 * - A TEAM_LEAD reaches their own department's projects, plus anything they
 *   filed. Delivery is theirs to run, and the plan — milestones, documents,
 *   change requests — is part of running it. Their department is the same
 *   boundary a manager gets, one level down; a sales lead who converted a deal
 *   keeps the project they filed even though it is delivered elsewhere.
 */
export function outOfReach(
  actor: AuthUser,
  project: { departmentId: string; createdById: string | null; teamLeadId?: string | null },
): boolean {
  if (actor.role === 'SUPER_ADMIN') return false;
  if (actor.role === 'MANAGER' || actor.role === 'TEAM_LEAD') {
    return (
      project.departmentId !== actor.departmentId &&
      project.createdById !== actor.id &&
      project.teamLeadId !== actor.id
    );
  }
  return true;
}

async function resolveProjectLead(
  teamLeadId: string | null | undefined,
  departmentId: string,
): Promise<string | null> {
  if (!teamLeadId) return null;
  const lead = await prisma.user.findUnique({ where: { id: teamLeadId } });
  if (!lead || lead.role !== 'TEAM_LEAD' || lead.departmentId !== departmentId) {
    throw validationError('The project lead must be a team lead of the project department.');
  }
  return lead.id;
}

projectsRouter.get(
  '/',
  browse,
  asyncHandler(async (req, res) => {
    const requestedDept =
      typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined;
    const departmentId = resolveDepartmentScope(req.user!, requestedDept);
    const str = (key: string) =>
      typeof req.query[key] === 'string' ? (req.query[key] as string) : undefined;
    const status = str('status');
    const deadline = str('deadline');

    if (status && !['PLANNING', 'ACTIVE', 'ON_HOLD', 'AT_RISK', 'COMPLETED'].includes(status)) {
      throw validationError('Unknown status filter.');
    }

    const and: Array<Record<string, unknown>> = [];
    const search = searchFilter(str('search'), ['name', 'code', 'clientName', 'techStack']);
    if (search) and.push(search);
    if (deadline) {
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const DAY = 86400000;
      if (deadline === 'overdue') {
        and.push({ deadline: { lt: startOfToday }, status: { not: 'COMPLETED' } });
      } else if (deadline === 'week') {
        const day = (startOfToday.getDay() + 6) % 7;
        and.push({
          deadline: { gte: startOfToday, lt: new Date(startOfToday.getTime() + (7 - day) * DAY) },
        });
      } else if (deadline === 'month') {
        and.push({
          deadline: { gte: startOfToday, lt: new Date(now.getFullYear(), now.getMonth() + 1, 1) },
        });
      } else if (deadline === 'quarter') {
        const q = Math.floor(now.getMonth() / 3);
        and.push({
          deadline: { gte: startOfToday, lt: new Date(now.getFullYear(), q * 3 + 3, 1) },
        });
      }
    }

    // A manager sees their department's projects plus the ones they filed:
    // delivery work lands in the technology department, so a won deal a sales
    // manager converted is theirs to follow without being theirs to house.
    if (departmentId) {
      and.push(
        req.user!.role === 'MANAGER'
          ? { OR: [{ departmentId }, { createdById: req.user!.id }] }
          : { departmentId },
      );
    }

    const where = {
      ...(status ? { status } : {}),
      ...(and.length > 0 ? { AND: and } : {}),
    };

    const params = readPageParams(req);
    const [total, projects] = await Promise.all([
      prisma.project.count({ where }),
      prisma.project.findMany({
        where,
        include: projectInclude,
        orderBy: { createdAt: 'desc' },
        ...pageArgs(params),
      }),
    ]);
    res.json(pageResponse(projects.map(toProjectDto), total, params));
  }),
);

/**
 * Where a project created by this caller will be delivered.
 *
 * The form no longer asks for a department, but it still needs to know whose
 * names to offer as manager, lead and team — and that has to be the same
 * answer the create handler will use, so both come from one function.
 * Declared before `/:id` or that route would swallow it.
 */
/**
 * Where a new project lands, and who can be put on it.
 *
 * Both answers come from here rather than from `/employees?departmentId=…`:
 * a sales manager converting a won deal has to staff a technology project,
 * and the employees list would refuse them that department — rightly, since
 * they have no business browsing another team's people in general. Reading
 * the roster for the one form that needs it is not the same permission.
 */
projectsRouter.get(
  '/delivery-context',
  fileProject,
  asyncHandler(async (req, res) => {
    await assertMayFileProject(req.user!);
    const departmentId = await resolveDeliveryDepartment(req.user!);
    const department = await prisma.department.findUniqueOrThrow({
      where: { id: departmentId },
      select: { id: true, name: true },
    });
    const members = await prisma.user.findMany({
      where: {
        departmentId,
        status: 'ACTIVE',
        role: { in: ['MANAGER', 'TEAM_LEAD', 'EMPLOYEE'] },
      },
      include: userInclude,
      orderBy: { name: 'asc' },
    });
    res.json({ item: { ...department, members: members.map(toUserDto) } });
  }),
);

/**
 * Who can be put on this project: its own department's people.
 *
 * The edit form used to read `/employees?departmentId=…`, which is a
 * manager's door — a team lead running the project got a 403 and an empty
 * milestone team picker. Reading the roster of a project you may already edit
 * is not the same permission as browsing the staff directory, so it hangs off
 * the project, behind the same reach rule.
 */
projectsRouter.get(
  '/:id/members',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      select: { id: true, departmentId: true, createdById: true, teamLeadId: true },
    });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only manage projects in your own department.');
    }

    const members = await prisma.user.findMany({
      where: {
        departmentId: project.departmentId,
        status: 'ACTIVE',
        role: { in: ['MANAGER', 'TEAM_LEAD', 'EMPLOYEE'] },
      },
      include: userInclude,
      orderBy: { name: 'asc' },
    });
    res.json({ items: members.map(toUserDto) });
  }),
);

projectsRouter.get(
  '/:id',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      include: projectInclude,
    });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only view projects in your own department.');
    }
    res.json({ item: toProjectDto(project) });
  }),
);

/** A data URL, which is how every attachment in this app travels. */
const ATTACHMENT_RE = /^data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/;

const createSchema = z.object({
  name: z.string().trim().min(2).max(100),
  clientName: z.string().trim().max(80).optional(),
  techStack: z.string().trim().max(300).optional(),
  description: z.string().trim().max(500).optional(),
  managerId: z.string().optional(),
  teamLeadId: z.string().optional(),
  /** Convert a won deal: the client details come from the lead, not the body. */
  leadId: z.string().optional(),
  totalHours: z.number().int().min(1).max(100000),
  value: z.number().int().min(0).optional(),
  startDate: z.string().datetime().optional(),
  deadline: z.string().datetime().optional(),
  milestones: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        hours: z.number().int().min(1).max(100000),
        team: z
          .array(z.object({ userId: z.string(), hours: z.number().int().min(1).max(100000) }))
          .max(50),
      }),
    )
    .max(30),
  /**
   * Files that arrive with the project — a signed contract, the scope
   * document. The same shape the documents tab posts one at a time, so a file
   * attached here is a file like any other rather than a second kind.
   *
   * Capped at five: the whole project, milestones and files travel in one
   * request body, and a form that lets someone attach twenty scans is a form
   * that fails at the door with nothing saved.
   */
  documents: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        url: z.string().regex(ATTACHMENT_RE).max(15_000_000),
        size: z.number().int().min(0).max(11_000_000).optional(),
        /** What the file is. Asked for because "scan_002.pdf" names nothing. */
        label: z.string().trim().min(2).max(80),
      }),
    )
    .max(5)
    .optional(),
});

async function nextProjectCode(): Promise<string> {
  const year = new Date().getFullYear();
  const count = await prisma.project.count();
  for (let i = 1; i <= 50; i++) {
    const code = `PRJ-${year}-${String(count + i).padStart(3, '0')}`;
    const clash = await prisma.project.findUnique({ where: { code } });
    if (!clash) return code;
  }
  return `PRJ-${year}-${Date.now()}`;
}

projectsRouter.post(
  '/',
  fileProject,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    await assertMayFileProject(actor);
    const body = parseBody(createSchema, req.body);

    // The form does not ask which department delivers: projects are delivery
    // work, and delivery is the technology team. `departmentId` in the body is
    // ignored rather than obeyed, so an old client cannot file one elsewhere.
    const departmentId = await resolveDeliveryDepartment(actor);
    const department = await prisma.department.findUnique({ where: { id: departmentId } });
    if (!department) throw validationError('Department does not exist.');

    // Milestone hours may not exceed the project estimate; team hours may not
    // exceed their milestone (mirrors the New Project drawer validation).
    const milestoneSum = body.milestones.reduce((s, m) => s + m.hours, 0);
    if (milestoneSum > body.totalHours) {
      throw validationError(
        `Milestones allocate ${milestoneSum}h but the project estimate is ${body.totalHours}h.`,
      );
    }
    for (const m of body.milestones) {
      const teamSum = m.team.reduce((s, t) => s + t.hours, 0);
      if (teamSum > m.hours) {
        throw validationError(`Milestone "${m.name}" over-allocates its team (${teamSum}h/${m.hours}h).`);
      }
      const ids = m.team.map((t) => t.userId);
      if (new Set(ids).size !== ids.length) {
        throw validationError(`Milestone "${m.name}" assigns the same member twice.`);
      }
    }

    // Every allocated member must belong to the project's department.
    const memberIds = [...new Set(body.milestones.flatMap((m) => m.team.map((t) => t.userId)))];
    if (memberIds.length > 0) {
      const members = await prisma.user.findMany({
        where: { id: { in: memberIds } },
        select: { id: true, departmentId: true },
      });
      if (members.length !== memberIds.length) {
        throw validationError('One or more team members do not exist.');
      }
      if (members.some((m) => m.departmentId !== departmentId)) {
        throw forbidden('Team members must belong to the project department.');
      }
    }

    // A manager filing a project for their own department runs it. One filing
    // for the delivery team does not — a sales manager converting a won deal
    // is not the technology team's project manager, so it stays open for the
    // CEO or the delivery manager to fill in.
    let managerId: string | null = null;
    if (actor.role === 'MANAGER' && actor.departmentId === departmentId) {
      managerId = actor.id;
    } else if (body.managerId) {
      const manager = await prisma.user.findUnique({ where: { id: body.managerId } });
      if (!manager || manager.role !== 'MANAGER' || manager.departmentId !== departmentId) {
        throw validationError('Project manager must be a manager of the project department.');
      }
      managerId = manager.id;
    }

    // A delivery lead filing their own work runs it unless they say otherwise;
    // a sales lead converting a deal does not, the same way a sales manager
    // does not become the technology team's project manager.
    const teamLeadId = await resolveProjectLead(
      body.teamLeadId ??
        (actor.role === 'TEAM_LEAD' && actor.departmentId === departmentId
          ? actor.id
          : undefined),
      departmentId,
    );

    // A project can be born out of a won lead. When it is, the client details
    // come from the lead rather than being retyped — that is the whole point
    // of the link, and retyped names are how two records of one client start.
    const lead = body.leadId
      ? await prisma.lead.findUnique({
          where: { id: body.leadId },
          include: { project: { select: { id: true, code: true } } },
        })
      : null;
    if (body.leadId) {
      if (!lead) throw validationError('That lead does not exist.');
      // No department check: a deal is won by Sales and delivered by whoever
      // builds it, so the lead and the project it becomes routinely sit in
      // different departments. Being able to create a project is the bar.
      if (lead.project) {
        throw validationError(
          `${lead.code ?? 'That lead'} was already converted into ${lead.project.code ?? 'a project'}.`,
        );
      }
      if (lead.stage === 'LOST') {
        throw validationError('A lost lead cannot be converted — reopen it first.');
      }
    }

    const code = await nextProjectCode();
    const created = await prisma.project.create({
      data: {
        name: body.name,
        description: body.description ?? null,
        code,
        // From the lead when there is one; the body cannot override it.
        clientName: lead ? (lead.company ?? lead.name) : (body.clientName ?? null),
        clientContact: lead?.name ?? null,
        clientPhone: lead?.phone ?? null,
        clientEmail: lead?.email ?? null,
        leadId: lead?.id ?? null,
        techStack: body.techStack ?? null,
        status: 'PLANNING',
        totalHours: body.totalHours,
        value: body.value ?? null,
        startDate: body.startDate ? new Date(body.startDate) : null,
        deadline: body.deadline ? new Date(body.deadline) : null,
        managerId,
        teamLeadId,
        departmentId,
        createdById: actor.id,
        milestones: {
          create: body.milestones.map((m, i) => ({
            name: m.name,
            hours: m.hours,
            order: i,
            allocations: {
              create: m.team.map((t) => ({ userId: t.userId, hours: t.hours })),
            },
          })),
        },
        assignments: {
          create: memberIds.map((userId) => ({ userId })),
        },
        documents: body.documents
          ? {
              create: body.documents.map((d) => ({
                name: d.name,
                label: d.label,
                url: d.url,
                size: d.size ?? 0,
                uploadedById: actor.id,
              })),
            }
          : undefined,
      },
      include: projectInclude,
    });

    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Project',
      entityId: created.id,
      entityLabel: `${created.name} (${code})`,
      departmentId,
      newValue: {
        name: created.name,
        code,
        client: created.clientName,
        department: department.name,
        totalHours: created.totalHours,
        deadline: created.deadline?.toISOString() ?? null,
        milestones: body.milestones.map((m) => `${m.name} (${m.hours}h)`),
        documents: body.documents?.map((d) => d.label) ?? [],
      },
    });
    if (memberIds.length > 0) {
      const dto = toProjectDto(created);
      await recordAudit(req, {
        action: 'PROJECT_ASSIGN',
        entityType: 'Project',
        entityId: created.id,
        entityLabel: created.name,
        departmentId,
        newValue: { assignedMembers: dto.members.map((m) => m.name) },
      });
    }

    // Winning the deal and having the project to show for it are one act, so
    // the stage moves here rather than being left to a second, forgettable
    // step. The timeline entry is what a salesperson looks for later.
    if (lead) {
      await prisma.lead.update({
        where: { id: lead.id },
        data: { stage: 'WON' },
      });
      await prisma.leadActivity.create({
        data: {
          leadId: lead.id,
          userId: actor.id,
          type: 'SYSTEM',
          note: `Won — converted into ${created.code ?? created.name}`,
        },
      });
      await recordAudit(req, {
        action: 'UPDATE',
        entityType: 'Lead',
        entityId: lead.id,
        entityLabel: `${lead.name} — won, converted to ${created.code ?? created.name}`,
        departmentId: lead.departmentId,
        oldValue: { stage: lead.stage },
        newValue: { stage: 'WON', project: created.code },
      });
    }

    if (teamLeadId) {
      await alertNewProjectLead(req, teamLeadId, created);
    }
    // Everyone else holding hours gets a bell item — being on a team is not
    // the same as being handed the thing to run.
    await notify(req, memberIds.filter((id) => id !== teamLeadId), {
      kind: 'PROJECT_ASSIGNED',
      title: `Added to ${created.name}`,
      body: created.code ?? null,
      link: `/projects/${created.id}`,
      entityType: 'Project',
      entityId: created.id,
    });

    res.status(201).json({ item: toProjectDto(created) });
  }),
);

// Editable project details. Milestone structure changes go through change
// requests instead of direct edits.
const updateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  clientName: z.string().trim().max(80).nullable().optional(),
  techStack: z.string().trim().max(300).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  managerId: z.string().nullable().optional(),
  teamLeadId: z.string().nullable().optional(),
  totalHours: z.number().int().min(1).max(100000).optional(),
  value: z.number().int().min(0).nullable().optional(),
  startDate: z.string().datetime().nullable().optional(),
  deadline: z.string().datetime().nullable().optional(),
  status: z.enum(['PLANNING', 'ACTIVE', 'ON_HOLD', 'AT_RISK', 'COMPLETED']).optional(),
});

projectsRouter.patch(
  '/:id',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(updateSchema, req.body);

    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      include: projectInclude,
    });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only manage projects in your own department.');
    }

    // The effective budget (base + CR hours) must always cover what the
    // milestones already allocate — shrinking below that breaks the flow.
    if (body.totalHours !== undefined) {
      const allocated = project.milestones.reduce((s, m) => s + m.hours, 0);
      const crHours = project.changeRequests.reduce((s, c) => s + c.additionalHours, 0);
      if (body.totalHours + crHours < allocated) {
        throw validationError(
          `Hours limit exceeded — milestones already allocate ${allocated}h, but base ${body.totalHours}h + CR ${crHours}h would only be ${body.totalHours + crHours}h.`,
        );
      }
    }

    let managerId = project.managerId;
    if (body.managerId !== undefined) {
      if (body.managerId === null) {
        managerId = null;
      } else {
        const manager = await prisma.user.findUnique({ where: { id: body.managerId } });
        if (!manager || manager.role !== 'MANAGER' || manager.departmentId !== project.departmentId) {
          throw validationError('Project manager must be a manager of the project department.');
        }
        managerId = manager.id;
      }
    }

    const teamLeadId =
      body.teamLeadId === undefined
        ? project.teamLeadId
        : await resolveProjectLead(body.teamLeadId, project.departmentId);

    let updated = await prisma.project.update({
      where: { id: project.id },
      data: {
        name: body.name ?? project.name,
        clientName: body.clientName === undefined ? project.clientName : body.clientName,
        techStack: body.techStack === undefined ? project.techStack : body.techStack,
        description: body.description === undefined ? project.description : body.description,
        managerId,
        teamLeadId,
        totalHours: body.totalHours ?? project.totalHours,
        value: body.value === undefined ? project.value : body.value,
        startDate:
          body.startDate === undefined
            ? project.startDate
            : body.startDate
              ? new Date(body.startDate)
              : null,
        deadline:
          body.deadline === undefined
            ? project.deadline
            : body.deadline
              ? new Date(body.deadline)
              : null,
        status: body.status ?? project.status,
      },
      include: projectInclude,
    });

    // Deadline/estimate edits can flip ACTIVE ↔ AT_RISK — but an explicit
    // manual status choice always stands.
    if (body.status === undefined) {
      await syncProjectStatus(project.id);
      updated = await prisma.project.findUniqueOrThrow({
        where: { id: project.id },
        include: projectInclude,
      });
    }

    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Project',
      entityId: project.id,
      entityLabel: updated.name,
      departmentId: project.departmentId,
      oldValue: {
        name: project.name,
        client: project.clientName,
        techStack: project.techStack,
        status: project.status,
        totalHours: project.totalHours,
        deadline: project.deadline?.toISOString() ?? null,
        manager: project.manager?.name ?? null,
      },
      newValue: {
        name: updated.name,
        client: updated.clientName,
        techStack: updated.techStack,
        status: updated.status,
        totalHours: updated.totalHours,
        deadline: updated.deadline?.toISOString() ?? null,
        manager: updated.manager?.name ?? null,
      },
    });

    // Handed to a different lead: the new one is stopped and asked to confirm,
    // exactly as if the project had been created under them.
    if (teamLeadId && teamLeadId !== project.teamLeadId) {
      await alertNewProjectLead(req, teamLeadId, updated);
    }

    res.json({ item: toProjectDto(updated) });
  }),
);

// ---- Change requests ----


const crCreateSchema = z.object({
  title: z.string().trim().min(2).max(140),
  description: z.string().trim().max(1000).optional(),
  changeType: z.enum(['SCOPE', 'PRICING', 'REQUIREMENT', 'OTHER']),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
  additionalHours: z.number().int().min(0).max(100000),
  additionalPrice: z.number().int().min(0).optional(),
  milestoneId: z.string().optional(),
  // Alternative to milestoneId: spin up a new milestone for this CR. Its
  // hours may use the CR hours plus the project's unallocated pool.
  newMilestone: z
    .object({
      name: z.string().trim().min(1).max(100),
      hours: z.number().int().min(1).max(100000),
      team: z
        .array(z.object({ userId: z.string(), hours: z.number().int().min(1).max(100000) }))
        .max(50)
        .optional(),
    })
    .optional(),
  // With an existing milestoneId: per-member hour allocations, drawn from the
  // CR hours plus the project's unallocated pool.
  team: z
    .array(z.object({ userId: z.string(), hours: z.number().int().min(1).max(100000) }))
    .max(50)
    .optional(),
  assigneeIds: z.array(z.string()).max(20).optional(),
  attachmentName: z.string().trim().max(200).optional(),
  attachmentUrl: z.string().regex(ATTACHMENT_RE).max(15_000_000).optional(),
});

projectsRouter.post(
  '/:id/change-requests',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(crCreateSchema, req.body);

    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      include: {
        milestones: { select: { id: true, hours: true, order: true } },
        changeRequests: { select: { additionalHours: true } },
      },
    });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only manage projects in your own department.');
    }

    if (body.milestoneId && body.newMilestone) {
      throw validationError('Pick an existing milestone or create a new one — not both.');
    }
    if (body.milestoneId && !project.milestones.some((m) => m.id === body.milestoneId)) {
      throw validationError('The milestone must belong to this project.');
    }
    const crTeam = body.team ?? [];
    if (crTeam.length > 0 && !body.milestoneId) {
      throw validationError('Per-member hour allocations need an existing milestone selected.');
    }
    if (crTeam.length > 0 && new Set(crTeam.map((t) => t.userId)).size !== crTeam.length) {
      throw validationError('The same member is allocated twice.');
    }
    // Members from either list must exist and belong to the department.
    const assigneeIds = [
      ...new Set(crTeam.length > 0 ? crTeam.map((t) => t.userId) : (body.assigneeIds ?? [])),
    ];
    if (assigneeIds.length > 0) {
      const users = await prisma.user.findMany({
        where: { id: { in: assigneeIds } },
        select: { id: true, departmentId: true },
      });
      if (users.length !== assigneeIds.length) {
        throw validationError('One or more team members do not exist.');
      }
      if (users.some((u) => u.departmentId !== project.departmentId)) {
        throw forbidden('Change-request members must belong to the project department.');
      }
    }

    // The pool a CR can hand out: its own hours + whatever is unallocated.
    const existingCrHours = project.changeRequests.reduce((s, c) => s + c.additionalHours, 0);
    const allocatedMs = project.milestones.reduce((s, m) => s + m.hours, 0);
    const unallocated = project.totalHours + existingCrHours - allocatedMs;
    const crTeamSum = crTeam.reduce((s, t) => s + t.hours, 0);
    if (crTeamSum > Math.max(0, unallocated) + body.additionalHours) {
      throw validationError(
        `Hours limit exceeded — only ${Math.max(0, unallocated) + body.additionalHours}h assignable (${Math.max(0, unallocated)}h unallocated + ${body.additionalHours}h from this CR).`,
      );
    }

    // New milestone path: its budget is the CR hours plus whatever the
    // project already has unallocated.
    let newMilestoneId: string | null = null;
    if (body.newMilestone) {
      const nm = body.newMilestone;
      const available = Math.max(0, unallocated) + body.additionalHours;
      if (nm.hours > available) {
        throw validationError(
          `Hours limit exceeded — only ${Math.max(0, available)}h available for the new milestone (${Math.max(0, unallocated)}h unallocated + ${body.additionalHours}h from this CR).`,
        );
      }
      const team = nm.team ?? [];
      const teamSum = team.reduce((s, t) => s + t.hours, 0);
      if (teamSum > nm.hours) {
        throw validationError(
          `Hours limit exceeded — the milestone team allocates ${teamSum}h of ${nm.hours}h.`,
        );
      }
      const teamIds = team.map((t) => t.userId);
      if (new Set(teamIds).size !== teamIds.length) {
        throw validationError('The same member is allocated twice.');
      }
      if (teamIds.length > 0) {
        const users = await prisma.user.findMany({
          where: { id: { in: teamIds } },
          select: { id: true, departmentId: true },
        });
        if (users.length !== teamIds.length) {
          throw validationError('One or more milestone members do not exist.');
        }
        if (users.some((u) => u.departmentId !== project.departmentId)) {
          throw forbidden('Milestone members must belong to the project department.');
        }
      }
      const order = project.milestones.reduce((mx, m) => Math.max(mx, m.order), 0) + 1;
      const ms = await prisma.milestone.create({
        data: {
          projectId: project.id,
          name: `M${order}-${nm.name}`,
          hours: nm.hours,
          order,
          allocations: { create: team.map((t) => ({ userId: t.userId, hours: t.hours })) },
        },
      });
      if (teamIds.length > 0) {
        await prisma.projectAssignment.createMany({
          data: teamIds.map((userId) => ({ projectId: project.id, userId })),
          skipDuplicates: true,
        });
      }
      newMilestoneId = ms.id;
    }

    const count = await prisma.changeRequest.count({ where: { projectId: project.id } });
    const code = `CR-${String(count + 1).padStart(3, '0')}`;

    // No approval workflow: a change request applies the moment it is added.
    const created = await prisma.changeRequest.create({
      data: {
        code,
        projectId: project.id,
        title: body.title,
        description: body.description ?? null,
        changeType: body.changeType,
        priority: body.priority,
        status: 'APPROVED',
        additionalHours: body.additionalHours,
        additionalPrice: body.additionalPrice ?? null,
        milestoneId: body.milestoneId ?? newMilestoneId,
        requestedById: actor.id,
        attachmentName: body.attachmentName ?? null,
        attachmentUrl: body.attachmentUrl ?? null,
        assignees: { create: assigneeIds.map((userId) => ({ userId })) },
      },
    });
    // Extra CR members join the project team right away.
    if (assigneeIds.length > 0) {
      await prisma.projectAssignment.createMany({
        data: assigneeIds.map((userId) => ({ projectId: project.id, userId })),
        skipDuplicates: true,
      });
    }

    // Simple flow for the new hours/resources: a CR aimed at an EXISTING
    // milestone grows it — by the CR hours, or by the team's total when the
    // explicit allocations pull extra from the unallocated pool. A NEW
    // milestone was already sized explicitly above; without any milestone the
    // hours stay in the project's Unallocated pool.
    if (body.milestoneId) {
      const ms = await prisma.milestone.findUniqueOrThrow({
        where: { id: body.milestoneId },
      });
      const increase = Math.max(body.additionalHours, crTeamSum);
      await prisma.milestone.update({
        where: { id: ms.id },
        data: {
          hours: ms.hours + increase,
          // New scope reopens a finished milestone.
          status: ms.status === 'COMPLETED' ? 'IN_PROGRESS' : ms.status,
        },
      });
      if (crTeam.length > 0) {
        // Explicit per-member hours from the drawer.
        for (const t of crTeam) {
          await prisma.milestoneAllocation.upsert({
            where: { milestoneId_userId: { milestoneId: ms.id, userId: t.userId } },
            create: { milestoneId: ms.id, userId: t.userId, hours: t.hours },
            update: { hours: { increment: t.hours } },
          });
        }
      } else if (assigneeIds.length > 0) {
        // No explicit hours given — members share the CR hours equally.
        const share = Math.floor(body.additionalHours / assigneeIds.length);
        let remainder = body.additionalHours - share * assigneeIds.length;
        for (const userId of assigneeIds) {
          const add = share + (remainder > 0 ? 1 : 0);
          if (remainder > 0) remainder--;
          await prisma.milestoneAllocation.upsert({
            where: { milestoneId_userId: { milestoneId: ms.id, userId } },
            create: { milestoneId: ms.id, userId, hours: add },
            update: { hours: { increment: add } },
          });
        }
      }
    }

    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'ChangeRequest',
      entityId: created.id,
      entityLabel: `${code} — ${created.title}`,
      departmentId: project.departmentId,
      newValue: {
        project: project.name,
        changeType: created.changeType,
        priority: created.priority,
        additionalHours: created.additionalHours,
        additionalPrice: created.additionalPrice,
      },
    });

    // New scope can restart a completed/planning project.
    await syncProjectStatus(project.id);

    const full = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
      include: projectInclude,
    });

    // Scope changing under them is the thing people most need telling about:
    // whoever runs the project, plus everyone working on it.
    const workers = await prisma.projectAssignment.findMany({
      where: { projectId: project.id },
      select: { userId: true },
    });
    await notify(
      req,
      [full.managerId, full.teamLeadId, ...workers.map((w) => w.userId)],
      {
        kind: 'CR_RAISED',
        title: `Change request on ${full.name}`,
        body: `${code} — ${created.title} (+${created.additionalHours}h)`,
        link: `/projects/${project.id}`,
        entityType: 'ChangeRequest',
        entityId: created.id,
      },
    );

    res.status(201).json({ item: toProjectDto(full) });
  }),
);

// ---- Milestone status & hours ----
// Milestones auto-start when work begins on their tasks (see tasks route);
// completing (or reopening) one is an explicit manager/CEO decision here.
// Editing hours routes the project's unallocated pool into a milestone.
const milestoneUpdateSchema = z
  .object({
    status: z.enum(['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED']).optional(),
    hours: z.number().int().min(1).max(100000).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    // Full desired allocation set — members not in it are removed (only
    // allowed when they have no tasks in this milestone).
    team: z
      .array(z.object({ userId: z.string(), hours: z.number().int().min(0).max(100000) }))
      .max(50)
      .optional(),
  })
  .refine(
    (b) =>
      b.status !== undefined ||
      b.hours !== undefined ||
      b.name !== undefined ||
      b.team !== undefined,
    { message: 'Nothing to update.' },
  );

projectsRouter.patch(
  '/:id/milestones/:milestoneId',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(milestoneUpdateSchema, req.body);

    const milestone = await prisma.milestone.findUnique({
      where: { id: req.params.milestoneId },
      include: {
        project: {
          select: {
            id: true,
            name: true,
            departmentId: true,
            createdById: true,
            teamLeadId: true,
          },
        },
      },
    });
    if (!milestone || milestone.projectId !== req.params.id) {
      throw notFound('Milestone not found.');
    }
    if (outOfReach(actor, milestone.project)) {
      throw forbidden('You can only manage projects in your own department.');
    }
    if (body.status === 'COMPLETED' && milestone.status === 'NOT_STARTED') {
      throw validationError('Start the milestone before marking it complete.');
    }

    const changes: { status?: string; hours?: number; name?: string } = {};
    if (body.status && body.status !== milestone.status) changes.status = body.status;
    if (body.name && body.name !== milestone.name) changes.name = body.name;

    if (body.hours !== undefined && body.hours !== milestone.hours) {
      // Up: must fit inside the project budget (base + CR hours).
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: milestone.projectId },
        include: {
          milestones: { select: { id: true, hours: true } },
          changeRequests: { select: { additionalHours: true } },
        },
      });
      const crHours = project.changeRequests.reduce((s, c) => s + c.additionalHours, 0);
      const budget = project.totalHours + crHours;
      const otherMs = project.milestones
        .filter((m) => m.id !== milestone.id)
        .reduce((s, m) => s + m.hours, 0);
      if (otherMs + body.hours > budget) {
        throw validationError(
          `Hours limit exceeded — only ${Math.max(0, budget - otherMs)}h available for this milestone (project budget ${budget}h, other milestones ${otherMs}h).`,
        );
      }
      // Down: can't cut below what the team and tasks already use.
      //
      // Only when the team is staying as it is. The natural way to shrink a
      // milestone is to lower its hours and its team in one save, and holding
      // the new hours against the *old* allocation refused exactly that —
      // which is why it looked intermittent. When a team comes with the
      // request, the block below weighs it against these hours and says so in
      // its own words.
      if (!body.team) {
        const allocSum =
          (
            await prisma.milestoneAllocation.aggregate({
              where: { milestoneId: milestone.id },
              _sum: { hours: true },
            })
          )._sum.hours ?? 0;
        if (body.hours < allocSum) {
          throw validationError(
            `The milestone team already has ${allocSum}h allocated — hours can't go below that.`,
          );
        }
      }
      const taskSum =
        (
          await prisma.task.aggregate({
            where: { milestoneId: milestone.id },
            _sum: { allocatedHours: true },
          })
        )._sum.allocatedHours ?? 0;
      if (body.hours < taskSum) {
        throw validationError(
          `Tasks in this milestone already use ${taskSum}h — hours can't go below that.`,
        );
      }
      changes.hours = body.hours;
    }

    // Team replacement — validated against the tasks already in the milestone.
    if (body.team) {
      const targetHours = changes.hours ?? milestone.hours;
      const teamIds = body.team.map((t) => t.userId);
      if (new Set(teamIds).size !== teamIds.length) {
        throw validationError('The same member is allocated twice.');
      }
      const teamSum = body.team.reduce((s, t) => s + t.hours, 0);
      if (teamSum > targetHours) {
        throw validationError(
          `Hours limit exceeded — the team allocates ${teamSum}h of ${targetHours}h.`,
        );
      }
      if (teamIds.length > 0) {
        const users = await prisma.user.findMany({
          where: { id: { in: teamIds } },
          select: { id: true, departmentId: true },
        });
        if (users.length !== teamIds.length) {
          throw validationError('One or more team members do not exist.');
        }
        if (users.some((u) => u.departmentId !== milestone.project.departmentId)) {
          throw forbidden('Team members must belong to the project department.');
        }
      }
      const taskLoads = await prisma.task.groupBy({
        by: ['assigneeId'],
        where: { milestoneId: milestone.id, assigneeId: { not: null } },
        _count: { _all: true },
        _sum: { allocatedHours: true },
      });
      const current = await prisma.milestoneAllocation.findMany({
        where: { milestoneId: milestone.id },
      });
      for (const cur of current) {
        if (!teamIds.includes(cur.userId)) {
          const load = taskLoads.find((t) => t.assigneeId === cur.userId);
          if (load && load._count._all > 0) {
            throw validationError(
              'A member with tasks in this milestone cannot be removed from its team.',
            );
          }
        }
      }
      for (const t of body.team) {
        const used = taskLoads.find((x) => x.assigneeId === t.userId)?._sum.allocatedHours ?? 0;
        if (t.hours < used) {
          throw validationError(
            `Hours limit exceeded — a member already has ${used}h of tasks in this milestone.`,
          );
        }
      }
    }

    if (Object.keys(changes).length > 0 || body.team) {
      if (Object.keys(changes).length > 0) {
        await prisma.milestone.update({
          where: { id: milestone.id },
          data: changes,
        });
      }
      if (body.team) {
        const teamIds = body.team.map((t) => t.userId);
        await prisma.milestoneAllocation.deleteMany({
          where: {
            milestoneId: milestone.id,
            ...(teamIds.length > 0 ? { userId: { notIn: teamIds } } : {}),
          },
        });
        for (const t of body.team) {
          await prisma.milestoneAllocation.upsert({
            where: { milestoneId_userId: { milestoneId: milestone.id, userId: t.userId } },
            create: { milestoneId: milestone.id, userId: t.userId, hours: t.hours },
            update: { hours: t.hours },
          });
        }
        if (teamIds.length > 0) {
          await prisma.projectAssignment.createMany({
            data: teamIds.map((userId) => ({ projectId: milestone.projectId, userId })),
            skipDuplicates: true,
          });
        }
      }
      await recordAudit(req, {
        action: 'UPDATE',
        entityType: 'Milestone',
        entityId: milestone.id,
        entityLabel: changes.name ?? milestone.name,
        departmentId: milestone.project.departmentId,
        oldValue: { name: milestone.name, status: milestone.status, hours: milestone.hours },
        newValue: {
          name: changes.name ?? milestone.name,
          status: changes.status ?? milestone.status,
          hours: changes.hours ?? milestone.hours,
          ...(body.team ? { teamSize: body.team.length } : {}),
        },
      });
    }

    // Manual milestone moves ripple up: completing the last one completes
    // the project, reopening one reopens it.
    await syncProjectStatus(milestone.projectId);

    const full = await prisma.project.findUniqueOrThrow({
      where: { id: milestone.projectId },
      include: projectInclude,
    });
    res.json({ item: toProjectDto(full) });
  }),
);

// Adding a milestone routes unallocated budget (base + CR) into the plan.
const milestoneCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  hours: z.number().int().min(1).max(100000),
  team: z
    .array(z.object({ userId: z.string(), hours: z.number().int().min(1).max(100000) }))
    .max(50)
    .optional(),
});

projectsRouter.post(
  '/:id/milestones',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(milestoneCreateSchema, req.body);

    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      include: {
        milestones: { select: { hours: true, order: true } },
        changeRequests: { select: { additionalHours: true } },
      },
    });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only manage projects in your own department.');
    }

    const crHours = project.changeRequests.reduce((s, c) => s + c.additionalHours, 0);
    const budget = project.totalHours + crHours;
    const allocated = project.milestones.reduce((s, m) => s + m.hours, 0);
    if (allocated + body.hours > budget) {
      throw validationError(
        `Hours limit exceeded — only ${Math.max(0, budget - allocated)}h are unallocated (project budget ${budget}h, milestones ${allocated}h).`,
      );
    }

    const team = body.team ?? [];
    const teamSum = team.reduce((s, t) => s + t.hours, 0);
    if (teamSum > body.hours) {
      throw validationError(
        `The milestone team over-allocates it (${teamSum}h/${body.hours}h).`,
      );
    }
    const memberIds = team.map((t) => t.userId);
    if (new Set(memberIds).size !== memberIds.length) {
      throw validationError('The same member is allocated twice.');
    }
    if (memberIds.length > 0) {
      const users = await prisma.user.findMany({
        where: { id: { in: memberIds } },
        select: { id: true, departmentId: true },
      });
      if (users.length !== memberIds.length) {
        throw validationError('One or more team members do not exist.');
      }
      if (users.some((u) => u.departmentId !== project.departmentId)) {
        throw forbidden('Team members must belong to the project department.');
      }
    }

    const order = project.milestones.reduce((mx, m) => Math.max(mx, m.order), 0) + 1;
    const created = await prisma.milestone.create({
      data: {
        projectId: project.id,
        name: `M${order}-${body.name}`,
        hours: body.hours,
        order,
        allocations: { create: team.map((t) => ({ userId: t.userId, hours: t.hours })) },
      },
    });
    if (memberIds.length > 0) {
      await prisma.projectAssignment.createMany({
        data: memberIds.map((userId) => ({ projectId: project.id, userId })),
        skipDuplicates: true,
      });
    }
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Milestone',
      entityId: created.id,
      entityLabel: created.name,
      departmentId: project.departmentId,
      newValue: { project: project.name, hours: body.hours, teamSize: team.length },
    });

    // A fresh milestone on a completed project reopens it.
    await syncProjectStatus(project.id);

    const full = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
      include: projectInclude,
    });
    res.status(201).json({ item: toProjectDto(full) });
  }),
);

/**
 * The last open stage in the pipeline's own order.
 *
 * Where a lead goes when the project it was won from is deleted. Read from
 * the vocabulary rather than hard-coded, so a team that renamed its stages
 * gets one of theirs; falls back to the first stage if every one of them is
 * terminal, which no vocabulary should be but a bad edit could make.
 */
async function lastOpenStage(): Promise<string> {
  const { stages } = await getLeadOptions();
  const open = stages.filter((s) => s !== 'WON' && s !== 'LOST');
  return open[open.length - 1] ?? stages[0] ?? 'NEW';
}

/**
 * Removing a project outright. The CEO's call, and always allowed.
 *
 * What it takes with it, and what it deliberately does not:
 *
 *  - Milestones, allocations, change requests, documents and assignments go
 *    by cascade. Tasks do not — their project link is nullable, so they would
 *    be left with no project and no milestone; they are the project's own
 *    work, so they are removed explicitly.
 *  - **Booked hours stay.** They are somebody's recorded day, and deleting
 *    them would rewrite a past week's totals. Their project link is cleared,
 *    so they read as unattributed work rather than as this project's.
 *  - **A lead that was won from it reopens.** A won deal with nothing behind
 *    it is the exact state `PATCH /leads/:id` refuses to create, so it is put
 *    back into the pipeline with a line in its timeline saying why.
 */
projectsRouter.delete(
  '/:id',
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      include: {
        lead: { select: { id: true, code: true, name: true, stage: true } },
        tasks: { select: { id: true } },
        _count: { select: { milestones: true, documents: true, changeRequests: true } },
      },
    });
    if (!project) throw notFound('Project not found.');

    const taskIds = project.tasks.map((t) => t.id);
    const bookedWhere = {
      OR: [
        { projectId: project.id },
        ...(taskIds.length > 0 ? [{ taskId: { in: taskIds } }] : []),
      ],
    };
    const booked = await prisma.timeLog.count({ where: bookedWhere });

    // A deal cannot stay won with nothing behind it — that is the state the
    // pipeline refuses to enter — so deleting the project reopens its lead
    // rather than refusing. Parked, not lost: somebody has to decide what
    // happens to it next, and the timeline says why it came back.
    const reopenTo = project.lead?.stage === 'WON' ? await lastOpenStage() : null;

    await prisma.$transaction([
      // The hours stay. They are somebody's recorded day, and deleting them
      // would quietly shrink a past week's booked total; only the link to a
      // project that no longer exists goes, which is what makes them read as
      // unattributed work rather than as this project's work.
      prisma.timeLog.updateMany({
        where: bookedWhere,
        data: { projectId: null, taskId: null },
      }),
      // Explicit, because Task.projectId is nullable and would be set to null,
      // leaving tasks with no project and no milestone.
      prisma.task.deleteMany({ where: { projectId: project.id } }),
      ...(reopenTo && project.lead
        ? [
            prisma.lead.update({
              where: { id: project.lead.id },
              data: { stage: reopenTo },
            }),
            prisma.leadActivity.create({
              data: {
                leadId: project.lead.id,
                userId: req.user!.id,
                type: 'SYSTEM',
                note: `Reopened — ${project.code ?? project.name} was deleted.`,
              },
            }),
          ]
        : []),
      prisma.project.delete({ where: { id: project.id } }),
    ]);

    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'Project',
      entityId: project.id,
      entityLabel: `${project.name} (${project.code ?? 'no code'})`,
      departmentId: project.departmentId,
      oldValue: {
        name: project.name,
        client: project.clientName,
        totalHours: project.totalHours,
        tasks: taskIds.length,
        milestones: project._count.milestones,
        documents: project._count.documents,
        changeRequests: project._count.changeRequests,
        // Kept in the trail: the hours survived the project, and somebody
        // reading a timesheet later needs to know where they came from.
        timeLogsDetached: booked,
        leadReopened: reopenTo ? (project.lead?.code ?? project.lead?.name ?? null) : null,
      },
    });

    res.status(204).end();
  }),
);

const documentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  url: z.string().regex(ATTACHMENT_RE).max(15_000_000),
  size: z.number().int().min(0).max(11_000_000).optional(),
  /** What the file is. Asked for because "scan_002.pdf" names nothing. */
  label: z.string().trim().min(2).max(80),
});

projectsRouter.post(
  '/:id/documents',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(documentSchema, req.body);

    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only manage projects in your own department.');
    }

    const doc = await prisma.projectDocument.create({
      data: {
        projectId: project.id,
        name: body.name,
        label: body.label,
        url: body.url,
        size: body.size ?? 0,
        uploadedById: actor.id,
      },
    });
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'ProjectDocument',
      entityId: doc.id,
      entityLabel: `${doc.label} — ${doc.name}`,
      departmentId: project.departmentId,
      newValue: { project: project.name, size: doc.size },
    });

    const full = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
      include: projectInclude,
    });
    res.status(201).json({ item: toProjectDto(full) });
  }),
);

/**
 * Renaming a document, or replacing the file behind it.
 *
 * The heading is the part that goes wrong: files are attached in a hurry and
 * labelled "doc", and until now the only way to fix one was to delete it and
 * upload it again — which loses who filed it and when. The bytes can be
 * replaced too, for the case where the wrong version went up.
 */
const documentUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    label: z.string().trim().min(2).max(80).optional(),
    url: z.string().regex(ATTACHMENT_RE).max(15_000_000).optional(),
    size: z.number().int().min(0).max(11_000_000).optional(),
  })
  .refine((b) => b.name !== undefined || b.label !== undefined || b.url !== undefined, {
    message: 'Nothing to change.',
  })
  // Size describes the bytes, so it only means anything alongside them.
  .refine((b) => b.size === undefined || b.url !== undefined, {
    message: 'A new size needs the new file with it.',
  });

projectsRouter.patch(
  '/:id/documents/:docId',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(documentUpdateSchema, req.body);

    const doc = await prisma.projectDocument.findUnique({
      where: { id: req.params.docId },
      include: {
        project: {
          select: {
            id: true,
            name: true,
            departmentId: true,
            createdById: true,
            teamLeadId: true,
          },
        },
      },
    });
    if (!doc || doc.projectId !== req.params.id) throw notFound('Document not found.');
    if (outOfReach(actor, doc.project)) {
      throw forbidden('You can only manage projects in your own department.');
    }

    const updated = await prisma.projectDocument.update({
      where: { id: doc.id },
      data: {
        name: body.name ?? doc.name,
        label: body.label ?? doc.label,
        ...(body.url ? { url: body.url, size: body.size ?? 0 } : {}),
      },
    });

    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'ProjectDocument',
      entityId: doc.id,
      entityLabel: updated.label ?? updated.name,
      departmentId: doc.project.departmentId,
      oldValue: { name: doc.name, label: doc.label },
      newValue: {
        name: updated.name,
        label: updated.label,
        // The bytes never reach the trail — only whether they changed.
        fileReplaced: !!body.url,
      },
    });

    const full = await prisma.project.findUniqueOrThrow({
      where: { id: doc.projectId },
      include: projectInclude,
    });
    res.json({ item: toProjectDto(full) });
  }),
);

projectsRouter.delete(
  '/:id/documents/:docId',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const doc = await prisma.projectDocument.findUnique({
      where: { id: req.params.docId },
      include: {
        project: {
          select: {
            id: true,
            name: true,
            departmentId: true,
            createdById: true,
            teamLeadId: true,
          },
        },
      },
    });
    if (!doc || doc.projectId !== req.params.id) throw notFound('Document not found.');
    if (outOfReach(actor, doc.project)) {
      throw forbidden('You can only manage projects in your own department.');
    }

    await prisma.projectDocument.delete({ where: { id: doc.id } });
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'ProjectDocument',
      entityId: doc.id,
      entityLabel: doc.name,
      departmentId: doc.project.departmentId,
      oldValue: { project: doc.project.name },
    });

    const full = await prisma.project.findUniqueOrThrow({
      where: { id: doc.projectId },
      include: projectInclude,
    });
    res.json({ item: toProjectDto(full) });
  }),
);


// Activity tab: the project's slice of the audit trail — the project itself,
// its tasks, change requests and documents.
/**
 * Hours already spent on a project, broken down by person and by task.
 *
 * The breakdown is built from TimeLog — what people actually booked through
 * the workday timer — while the header's "used" figure is the project's
 * running counter. The two are returned side by side so a gap (hours set on
 * the project directly, or work that predates time logging) is visible rather
 * than silently showing a smaller total.
 */
projectsRouter.get(
  '/:id/time',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        departmentId: true,
        createdById: true,
        teamLeadId: true,
        usedHours: true,
        totalHours: true,
      },
    });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only view projects in your own department.');
    }

    const where = { projectId: project.id };

    // One grouped read covers both breakdowns: per-task totals and per-person
    // totals are both sums over these (task, person) cells.
    const [cells, span, entryTotal] = await Promise.all([
      prisma.timeLog.groupBy({
        by: ['taskId', 'userId'],
        where,
        _sum: { hours: true },
        _count: { _all: true },
      }),
      prisma.timeLog.aggregate({
        where,
        _sum: { hours: true },
        _min: { date: true },
        _max: { date: true },
      }),
      prisma.timeLog.count({ where }),
    ]);

    const userIds = [...new Set(cells.map((c) => c.userId))];
    const taskIds = [...new Set(cells.map((c) => c.taskId).filter((id) => id !== null))];
    const [users, tasks] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, title: true, avatarUrl: true },
      }),
      prisma.task.findMany({
        where: { id: { in: taskIds } },
        select: { id: true, title: true, status: true, allocatedHours: true },
      }),
    ]);
    const userById = new Map(users.map((u) => [u.id, u]));
    const taskById = new Map(tasks.map((t) => [t.id, t]));

    const contributor = (userId: string, hours: number, entries: number) => {
      const u = userById.get(userId);
      return {
        id: userId,
        name: u?.name ?? 'Removed user',
        title: u?.title ?? null,
        avatarUrl: u?.avatarUrl ?? null,
        hours,
        entries,
      };
    };

    // Per person, across the whole project.
    const personTotals = new Map<string, { hours: number; entries: number }>();
    // Per task, with each task keeping its own per-person split.
    const taskTotals = new Map<
      string,
      { hours: number; entries: number; people: Map<string, { hours: number; entries: number }> }
    >();

    for (const c of cells) {
      const hours = c._sum.hours ?? 0;
      const entries = c._count._all;

      const person = personTotals.get(c.userId) ?? { hours: 0, entries: 0 };
      person.hours += hours;
      person.entries += entries;
      personTotals.set(c.userId, person);

      // Work booked without a task groups under one bucket, not one per row.
      const key = c.taskId ?? '';
      const task = taskTotals.get(key) ?? { hours: 0, entries: 0, people: new Map() };
      task.hours += hours;
      task.entries += entries;
      task.people.set(c.userId, { hours, entries });
      taskTotals.set(key, task);
    }

    const byPerson = [...personTotals.entries()]
      .map(([userId, t]) => contributor(userId, t.hours, t.entries))
      .sort((a, b) => b.hours - a.hours);

    const byTask = [...taskTotals.entries()]
      .map(([taskId, t]) => {
        const task = taskId ? taskById.get(taskId) : undefined;
        return {
          task: task
            ? {
                id: task.id,
                title: task.title,
                status: task.status,
                allocatedHours: task.allocatedHours,
              }
            : null,
          hours: t.hours,
          entries: t.entries,
          contributors: [...t.people.entries()]
            .map(([userId, p]) => contributor(userId, p.hours, p.entries))
            .sort((a, b) => b.hours - a.hours),
        };
      })
      .sort((a, b) => b.hours - a.hours);

    // The raw log pages on its own; the summaries always cover the whole set.
    const params = readPageParams(req, 20);
    const rows = await prisma.timeLog.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        date: true,
        hours: true,
        description: true,
        user: { select: { id: true, name: true, avatarUrl: true } },
        task: { select: { id: true, title: true } },
      },
      ...(params ? pageArgs(params) : { take: 100 }),
    });

    res.json({
      recordedHours: project.usedHours,
      loggedHours: span._sum.hours ?? 0,
      totalHours: project.totalHours,
      entryCount: entryTotal,
      firstDate: span._min.date ?? null,
      lastDate: span._max.date ?? null,
      byPerson,
      byTask,
      entries: pageResponse(rows, entryTotal, params),
    });
  }),
);

projectsRouter.get(
  '/:id/activity',
  manage,
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        departmentId: true,
        createdById: true,
        teamLeadId: true,
        tasks: { select: { id: true } },
        milestones: { select: { id: true } },
        changeRequests: { select: { id: true } },
        documents: { select: { id: true } },
      },
    });
    if (!project) throw notFound('Project not found.');
    if (outOfReach(actor, project)) {
      throw forbidden('You can only view projects in your own department.');
    }

    const activityWhere = {
      OR: [
          { entityType: 'Project', entityId: project.id },
          { entityType: 'Task', entityId: { in: project.tasks.map((t) => t.id) } },
          { entityType: 'Milestone', entityId: { in: project.milestones.map((m) => m.id) } },
          {
            entityType: 'ChangeRequest',
            entityId: { in: project.changeRequests.map((c) => c.id) },
          },
        {
          entityType: 'ProjectDocument',
          entityId: { in: project.documents.map((d) => d.id) },
        },
      ],
    };
    const params = readPageParams(req, 20);
    const [total, logs] = await Promise.all([
      prisma.auditLog.count({ where: activityWhere }),
      prisma.auditLog.findMany({
        where: activityWhere,
        orderBy: { createdAt: 'desc' },
        // Unpaginated callers still get a sane cap.
        ...(params ? pageArgs(params) : { take: 100 }),
      }),
    ]);
    res.json(
      pageResponse(
        logs.map((l) => ({
        id: l.id,
        action: l.action,
        entityType: l.entityType,
        entityLabel: l.entityLabel,
        userName: l.userName,
        createdAt: l.createdAt.toISOString(),
        changes: diffAuditValues(l.oldValue, l.newValue),
        })),
        total,
        params,
      ),
    );
  }),
);
