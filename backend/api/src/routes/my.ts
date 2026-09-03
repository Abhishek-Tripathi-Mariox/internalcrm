import bcrypt from 'bcryptjs';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config';
import type { TeamMemberDto } from '../../../../shared/types/src/index';
import { toUserDto } from '../lib/dto';
import { buildMemberOverview, memberInclude } from '../lib/memberOverview';
import {
  asyncHandler,
  forbidden,
  notFound,
  parseBody,
  validationError,
} from '../lib/errors';
import { pageArgs, pageResponse, readPageParams } from '../lib/pagination';
import { prisma } from '../lib/prisma';
import { projectInclude, toScopedProjectDto } from '../lib/projectDto';
import { syncMilestoneStatus, syncProjectStatus, syncStatuses } from '../lib/statusSync';
import { startOfDay, taskInclude, toTaskDto } from '../lib/taskDto';
import { assertValidTaskVocabulary } from '../lib/taskVocabulary';
import { assertTaskStaysPut, validateRefs } from './tasks';
import { outOfReach } from './projects';
import { authenticate, teamScopeIds } from '../middleware/auth';
import { recordAudit } from '../services/audit';
import { notify } from '../services/notify';

// Self-scoped routes: the subject is always the authenticated user, derived
// from the session — never from a client-supplied user or employee id.
export const myRouter = Router();
myRouter.use(authenticate);

myRouter.get(
  '/profile',
  asyncHandler(async (req, res) => {
    res.json({ item: toUserDto(req.user!) });
  }),
);

// Personal details a user owns. Role, department, status, salary and the
// reporting line stay administrator-only — they are not in this schema, and
// unknown keys are dropped by Zod, so posting them changes nothing.
const AVATAR_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

const profileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  title: z.string().trim().max(80).nullable().optional(),
  phone: z.string().trim().max(20).nullable().optional(),
  avatarUrl: z.string().regex(AVATAR_RE).max(200000).nullable().optional(),
});

myRouter.patch(
  '/profile',
  asyncHandler(async (req, res) => {
    const u = req.user!;
    const body = parseBody(profileSchema, req.body);

    const updated = await prisma.user.update({
      where: { id: u.id },
      data: {
        name: body.name ?? u.name,
        title: body.title === undefined ? u.title : body.title,
        phone: body.phone === undefined ? u.phone : body.phone,
        avatarUrl: body.avatarUrl === undefined ? u.avatarUrl : body.avatarUrl,
      },
      include: {
        department: { select: { id: true, name: true } },
        teamLeadLinks: { include: { lead: { select: { id: true, name: true } } } },
        manager: { select: { id: true, name: true } },
      },
    });
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'User',
      entityId: u.id,
      entityLabel: updated.name,
      departmentId: u.departmentId,
      oldValue: { name: u.name, title: u.title, phone: u.phone },
      newValue: { name: updated.name, title: updated.title, phone: updated.phone },
    });
    res.json({ item: toUserDto(updated) });
  }),
);

myRouter.get(
  '/projects',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    // A team lead's projects are their own plus the ones their reports work
    // on — otherwise a lead who is not personally assigned sees nothing while
    // their team is busy. For an employee this is just their own assignments.
    const visibleIds = await teamScopeIds(user);
    const [assignments, filed] = await Promise.all([
      prisma.projectAssignment.findMany({
        where: { userId: { in: visibleIds } },
        include: { project: { include: projectInclude } },
        orderBy: { createdAt: 'desc' },
      }),
      // Plus anything they filed themselves. A sales lead converting a deal
      // staffs it with the delivery team and is on none of it — without this
      // the project they just created would vanish the moment they saved.
      prisma.project.findMany({
        where: { createdById: user.id },
        include: projectInclude,
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    // One project can arrive once per assigned member — keep the first.
    const seen = new Set<string>();
    const projects = [...assignments.map((a) => a.project), ...filed].filter(
      (project) => !seen.has(project.id) && seen.add(project.id),
    );
    // Commercial figures are dropped and hour allocations are narrowed to the
    // viewer (plus their team, for a lead) — see toScopedProjectDto.
    // Whether this viewer may open the full project page is the server's
    // answer, not a rule the browser works out again from a department id —
    // two copies of it would eventually disagree, and the wrong one shows a
    // button that 403s.
    const dtos = projects.map((project) => ({
      ...toScopedProjectDto(project, visibleIds),
      canManage: !outOfReach(user, project),
    }));
    // Deduplication happens after the query, so the page is sliced here rather
    // than in SQL — the set is one person's projects, so it stays small.
    const params = readPageParams(req, 9);
    const items = params ? dtos.slice(params.skip, params.skip + params.take) : dtos;
    res.json(pageResponse(items, dtos.length, params));
  }),
);

myRouter.get(
  '/tasks',
  asyncHandler(async (req, res) => {
    // `?scope=created` is the work this person handed out rather than the work
    // they hold. Whoever raised a task keeps it findable even after it moves
    // to somebody outside their team — otherwise raising it is the last they
    // ever see of it.
    const user = req.user!;
    const where =
      req.query.scope === 'created'
        ? { createdById: user.id }
        : { assigneeId: user.id };
    const params = readPageParams(req);
    const [total, tasks] = await Promise.all([
      prisma.task.count({ where }),
      prisma.task.findMany({
        where,
        include: taskInclude,
        orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
        ...pageArgs(params),
      }),
    ]);
    res.json(pageResponse(tasks.map(toTaskDto), total, params));
  }),
);

const taskUpdateSchema = z.object({
  // Any status in the merged vocabulary, checked below.
  status: z.string().trim().min(2).max(40),
});

myRouter.patch(
  '/tasks/:id',
  asyncHandler(async (req, res) => {
    const body = parseBody(taskUpdateSchema, req.body);
    await assertValidTaskVocabulary(body.status);
    // Scoping by assigneeId means someone else's task id behaves as if it
    // does not exist — no information leak about other users' tasks.
    const task = await prisma.task.findFirst({
      where: { id: req.params.id, assigneeId: req.user!.id },
      include: taskInclude,
    });
    if (!task) throw notFound('Task not found.');

    const updated = await prisma.task.update({
      where: { id: task.id },
      data: { status: body.status },
      include: taskInclude,
    });
    // Employee task moves drive milestone/project status too.
    await syncStatuses(updated.projectId, updated.milestoneId);
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Task',
      entityId: task.id,
      entityLabel: task.title,
      departmentId: task.departmentId,
      oldValue: { status: task.status },
      newValue: { status: updated.status },
    });
    res.json({ item: toTaskDto(updated) });
  }),
);

// ---- Team lead: the people reporting to them ----
// A lead's team is derived from TeamMembership on the server; the client
// never says whose team it wants.

myRouter.get(
  '/team',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    if (user.role !== 'TEAM_LEAD') throw forbidden('Only team leads have a team.');

    const members = await prisma.user.findMany({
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
    });
    const ids = members.map((m) => m.id);

    const [pending, done] = ids.length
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

    const items: TeamMemberDto[] = members.map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      title: m.title,
      status: m.status as TeamMemberDto['status'],
      avatarUrl: m.avatarUrl,
      pendingTasks: pending.find((p) => p.assigneeId === m.id)?._count._all ?? 0,
      completedTasks: done.find((d) => d.assigneeId === m.id)?._count._all ?? 0,
    }));
    res.json({ items });
  }),
);

/**
 * The one rule the team-membership route turns on: their own department's
 * employees, and nobody else.
 */
async function candidateForTeam(user: { id: string; departmentId: string | null }, userId: string) {
  if (!user.departmentId) throw forbidden('Your account is not assigned to a department.');
  if (userId === user.id) throw validationError('You cannot add yourself to your own team.');
  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, role: true, departmentId: true },
  });
  // A person in another department reads as missing rather than refused: a
  // lead has no business learning who else the company employs from an error.
  if (!target || target.departmentId !== user.departmentId) {
    throw notFound('Member not found.');
  }
  if (target.role !== 'EMPLOYEE') {
    throw validationError('Only employees report to a team lead.');
  }
  return target;
}

myRouter.delete(
  '/team/members/:userId',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    if (user.role !== 'TEAM_LEAD') throw forbidden('Only team leads have a team.');
    const target = await candidateForTeam(user, req.params.userId);

    const removed = await prisma.teamMembership.deleteMany({
      where: { memberId: target.id, leadId: user.id },
    });
    if (removed.count === 0) throw notFound('Member not found.');

    await recordAudit(req, {
      action: 'UNASSIGN',
      entityType: 'User',
      entityId: target.id,
      entityLabel: `${target.name} left ${user.name}'s team`,
      departmentId: user.departmentId,
      oldValue: { teamLead: user.name },
    });

    res.status(204).end();
  }),
);

/**
 * A team member's read-only overview, for a lead. Same answer the manager
 * route gives — the only difference is who may ask, and that is settled here
 * against the lead's own team rather than a department.
 */
myRouter.get(
  '/team/:memberId/overview',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    if (user.role !== 'TEAM_LEAD') throw forbidden('Only team leads have a team.');
    const scope = await teamScopeIds(user);
    if (!scope.includes(req.params.memberId)) {
      throw notFound('Member not found.');
    }
    const target = await prisma.user.findUniqueOrThrow({
      where: { id: req.params.memberId },
      include: memberInclude,
    });
    res.json({ item: await buildMemberOverview(target) });
  }),
);

// Every task assigned to the lead or anyone reporting to them. Read-only:
// only /my/tasks (own tasks) can change a status.
myRouter.get(
  '/team/tasks',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    if (user.role !== 'TEAM_LEAD') throw forbidden('Only team leads have a team.');

    const memberId = typeof req.query.memberId === 'string' ? req.query.memberId : undefined;
    const scope = await teamScopeIds(user);
    // A member filter is still checked against the lead's own team.
    if (memberId && !scope.includes(memberId)) {
      throw forbidden('That member does not report to you.');
    }
    const where = memberId
      ? { assigneeId: memberId }
      : {
          OR: [
            { assigneeId: { in: scope } },
            // Unassigned work on a project the team is on — visible so the
            // lead can pick it up and hand it to someone.
            {
              assigneeId: null,
              project: { assignments: { some: { userId: { in: scope } } } },
            },
          ],
        };
    const params = readPageParams(req);
    const [total, tasks] = await Promise.all([
      prisma.task.count({ where }),
      prisma.task.findMany({
        where,
        include: taskInclude,
        orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
        ...pageArgs(params),
      }),
    ]);
    res.json(pageResponse(tasks.map(toTaskDto), total, params));
  }),
);

// ---- Attachments and notes on one's OWN task ----
// The manager task API is out of reach for an employee, but the person doing
// the work still needs to attach a screenshot or leave a note. These routes
// are scoped to the assignee: someone else's task id behaves as missing, and
// only what you uploaded can be edited or removed.

const ATTACHMENT_RE = /^data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/;

const myAttachmentSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    url: z.string().regex(ATTACHMENT_RE).max(15_000_000).optional(),
    note: z.string().trim().max(500).optional(),
    size: z.number().int().min(0).max(11_000_000).optional(),
  })
  .refine((a) => a.url || (a.note && a.note.length > 0), {
    message: 'Attach a file or write a note.',
  });

/** Loads a task only if it is assigned to the caller. */
async function ownTask(userId: string, taskId: string) {
  const task = await prisma.task.findFirst({
    where: { id: taskId, assigneeId: userId },
    select: { id: true, title: true, departmentId: true },
  });
  if (!task) throw notFound('Task not found.');
  return task;
}

myRouter.post(
  '/tasks/:id/attachments',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(myAttachmentSchema, req.body);
    const task = await ownTask(user.id, req.params.id);

    const att = await prisma.taskAttachment.create({
      data: {
        taskId: task.id,
        name: body.name ?? (body.url ? 'Attachment' : 'Note'),
        url: body.url ?? null,
        note: body.note ?? null,
        size: body.size ?? 0,
        uploadedById: user.id,
      },
    });
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Task',
      entityId: task.id,
      entityLabel: `${task.title} — ${att.url ? 'attachment' : 'note'} added`,
      departmentId: task.departmentId,
      newValue: { attachment: att.name, note: att.note },
    });

    const full = await prisma.task.findUniqueOrThrow({
      where: { id: task.id },
      include: taskInclude,
    });
    res.status(201).json({ item: toTaskDto(full) });
  }),
);

const myNoteSchema = z.object({ note: z.string().trim().max(500).nullable() });

/** Only the uploader may reword or remove their own entry. */
async function ownAttachment(userId: string, taskId: string, attId: string) {
  const att = await prisma.taskAttachment.findUnique({
    where: { id: attId },
    include: { task: { select: { id: true, title: true, departmentId: true, assigneeId: true } } },
  });
  if (!att || att.taskId !== taskId || att.task.assigneeId !== userId) {
    throw notFound('Attachment not found.');
  }
  if (att.uploadedById !== userId) {
    throw forbidden('You can only change what you added yourself.');
  }
  return att;
}

myRouter.patch(
  '/tasks/:id/attachments/:attId',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(myNoteSchema, req.body);
    const att = await ownAttachment(user.id, req.params.id, req.params.attId);
    if (!att.url && !body.note) {
      throw validationError('A note-only entry needs its note — delete it instead.');
    }

    await prisma.taskAttachment.update({ where: { id: att.id }, data: { note: body.note } });
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Task',
      entityId: att.task.id,
      entityLabel: `${att.task.title} — attachment note edited`,
      departmentId: att.task.departmentId,
      oldValue: { note: att.note },
      newValue: { note: body.note },
    });

    const full = await prisma.task.findUniqueOrThrow({
      where: { id: att.taskId },
      include: taskInclude,
    });
    res.json({ item: toTaskDto(full) });
  }),
);

myRouter.delete(
  '/tasks/:id/attachments/:attId',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const att = await ownAttachment(user.id, req.params.id, req.params.attId);

    await prisma.taskAttachment.delete({ where: { id: att.id } });
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Task',
      entityId: att.task.id,
      entityLabel: `${att.task.title} — attachment removed`,
      departmentId: att.task.departmentId,
      oldValue: { attachment: att.name },
    });

    const full = await prisma.task.findUniqueOrThrow({
      where: { id: att.taskId },
      include: taskInclude,
    });
    res.json({ item: toTaskDto(full) });
  }),
);

// ---- A team lead creating work for their own team ----
// Deliberately not on /api/tasks: that router is manager-and-up as a whole,
// and a lead should not get edit/delete over the whole department. Here the
// assignee must be the lead or one of their reports, and the project must
// belong to their department.

const teamTaskSchema = z.object({
  title: z.string().trim().min(2).max(140),
  description: z.string().trim().max(500).optional(),
  projectId: z.string().min(1),
  milestoneId: z.string().min(1),
  assigneeId: z.string().optional(),
  allocatedHours: z.number().int().min(0).max(10000).optional(),
  dueDate: z.string().datetime().optional(),
  status: z.string().trim().min(2).max(40).optional(),
  priority: z.string().trim().min(2).max(40).optional(),
});

myRouter.post(
  '/team/tasks',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    if (user.role !== 'TEAM_LEAD') throw forbidden('Only team leads have a team.');
    if (!user.departmentId) throw forbidden('Your account is not assigned to a department.');

    const body = parseBody(teamTaskSchema, req.body);
    await assertValidTaskVocabulary(body.status, body.priority);

    // The lead may only hand work to themselves or someone reporting to them.
    if (body.assigneeId) {
      const scope = await teamScopeIds(user);
      if (!scope.includes(body.assigneeId)) {
        throw forbidden('You can only assign tasks to yourself or your own team.');
      }
    }

    // The project must be in the lead's department, and the milestone/assignee
    // and hour limits are checked by the same rules the manager API uses.
    const project = await prisma.project.findUnique({ where: { id: body.projectId } });
    if (!project) throw validationError('Project does not exist.');
    if (project.departmentId !== user.departmentId) {
      throw forbidden('You can only create tasks on your own department\'s projects.');
    }
    await validateRefs(
      user.departmentId,
      body.projectId,
      body.milestoneId,
      body.assigneeId,
      body.allocatedHours ?? 0,
    );

    const created = await prisma.task.create({
      data: {
        title: body.title,
        description: body.description ?? null,
        status: body.status ?? 'TODO',
        priority: body.priority ?? 'MEDIUM',
        departmentId: user.departmentId,
        projectId: body.projectId,
        milestoneId: body.milestoneId,
        assigneeId: body.assigneeId ?? null,
        createdById: user.id,
        allocatedHours: body.allocatedHours ?? 0,
        dueDate: body.dueDate ? startOfDay(body.dueDate) : null,
      },
      include: taskInclude,
    });
    await syncStatuses(created.projectId, created.milestoneId);

    const dto = toTaskDto(created);
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Task',
      entityId: created.id,
      entityLabel: created.title,
      departmentId: user.departmentId,
      newValue: {
        title: dto.title,
        status: dto.status,
        priority: dto.priority,
        project: dto.projectName,
        milestone: dto.milestoneName,
        assignee: dto.assignee?.name ?? null,
        allocatedHours: dto.allocatedHours,
        dueDate: dto.dueDate,
      },
    });
    if (dto.assignee) {
      await recordAudit(req, {
        action: 'TASK_ASSIGN',
        entityType: 'Task',
        entityId: created.id,
        entityLabel: created.title,
        departmentId: user.departmentId,
        newValue: { assignee: dto.assignee.name },
      });
      await notify(req, [dto.assignee.id], {
        kind: 'TASK_ASSIGNED',
        title: 'A task was assigned to you',
        body: dto.title,
        link: `/tasks?task=${created.id}`,
        entityType: 'Task',
        entityId: created.id,
      });
    }
    res.status(201).json({ item: dto });
  }),
);

/** The tasks a lead may act on: their team's, plus unassigned work on the
 *  projects their team is assigned to. Anything else reads as missing. */
async function leadTask(user: NonNullable<Parameters<typeof teamScopeIds>[0]>, taskId: string) {
  const scope = await teamScopeIds(user);
  const task = await prisma.task.findFirst({
    where: {
      id: taskId,
      OR: [
        { assigneeId: { in: scope } },
        {
          assigneeId: null,
          project: { assignments: { some: { userId: { in: scope } } } },
        },
      ],
    },
    include: taskInclude,
  });
  if (!task) throw notFound('Task not found.');
  return { task, scope };
}

const teamTaskUpdateSchema = z.object({
  title: z.string().trim().min(2).max(140).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  status: z.string().trim().min(2).max(40).optional(),
  priority: z.string().trim().min(2).max(40).optional(),
  projectId: z.string().min(1).optional(),
  milestoneId: z.string().min(1).optional(),
  assigneeId: z.string().nullable().optional(),
  allocatedHours: z.number().int().min(0).max(10000).optional(),
  dueDate: z.string().datetime().nullable().optional(),
  /** Why the deadline moved. Required when it does — a date that slips
   *  without a stated reason is the one nobody can account for later. */
  dueDateReason: z.string().trim().min(3).max(300).optional(),
});

/**
 * A team lead editing their team's work — including moving it to another
 * status, which is what dragging a card on their board does.
 *
 * Still narrower than the manager API: the task must already be inside the
 * lead's reach, a new assignee must be one of their own people, and the
 * project must stay in their department.
 */
myRouter.patch(
  '/team/tasks/:id',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    if (user.role !== 'TEAM_LEAD') throw forbidden('Only team leads have a team.');

    const body = parseBody(teamTaskUpdateSchema, req.body);
    await assertValidTaskVocabulary(body.status, body.priority);
    const { task, scope } = await leadTask(user, req.params.id);

    // A deadline that slips without a stated reason is the one nobody can
    // account for later, so the reason is part of the change, not a note
    // somebody might add afterwards.
    const dueChanged =
      body.dueDate !== undefined &&
      (body.dueDate ? startOfDay(body.dueDate).getTime() : null) !==
        (task.dueDate ? startOfDay(task.dueDate).getTime() : null);
    if (dueChanged && !body.dueDateReason) {
      throw validationError('Say why the due date is changing.');
    }

    const effectiveAssigneeId =
      body.assigneeId === undefined ? task.assigneeId : body.assigneeId;
    if (effectiveAssigneeId && !scope.includes(effectiveAssigneeId)) {
      throw forbidden('You can only assign tasks to yourself or your own team.');
    }

    assertTaskStaysPut(task, body);
    const effectiveProjectId = body.projectId === undefined ? task.projectId : body.projectId;
    const effectiveMilestoneId =
      body.milestoneId === undefined ? task.milestoneId : body.milestoneId;

    if (effectiveProjectId) {
      const project = await prisma.project.findUnique({ where: { id: effectiveProjectId } });
      if (!project) throw validationError('Project does not exist.');
      if (project.departmentId !== user.departmentId) {
        throw forbidden('You can only use your own department\'s projects.');
      }
    }
    await validateRefs(
      task.departmentId,
      effectiveProjectId,
      effectiveMilestoneId,
      effectiveAssigneeId,
      body.allocatedHours ?? task.allocatedHours,
      task.id,
    );

    const updated = await prisma.task.update({
      where: { id: task.id },
      data: {
        title: body.title ?? task.title,
        description: body.description === undefined ? task.description : body.description,
        status: body.status ?? task.status,
        priority: body.priority ?? task.priority,
        projectId: effectiveProjectId,
        milestoneId: effectiveProjectId ? effectiveMilestoneId : null,
        assigneeId: effectiveAssigneeId,
        allocatedHours: body.allocatedHours ?? task.allocatedHours,
        dueDate:
          body.dueDate === undefined
            ? task.dueDate
            : body.dueDate
              ? startOfDay(body.dueDate)
              : null,
      },
      include: taskInclude,
    });

    // Sync the destination, and the source too when the task moved.
    await syncStatuses(updated.projectId, updated.milestoneId);
    if (task.milestoneId && task.milestoneId !== updated.milestoneId) {
      await syncMilestoneStatus(task.milestoneId);
    }
    if (task.projectId && task.projectId !== updated.projectId) {
      await syncProjectStatus(task.projectId);
    }

    const oldDto = toTaskDto(task);
    const newDto = toTaskDto(updated);
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Task',
      entityId: task.id,
      entityLabel: updated.title,
      departmentId: task.departmentId,
      oldValue: {
        title: oldDto.title,
        status: oldDto.status,
        priority: oldDto.priority,
        milestone: oldDto.milestoneName,
        assignee: oldDto.assignee?.name ?? null,
        allocatedHours: oldDto.allocatedHours,
        dueDate: oldDto.dueDate,
      },
      newValue: {
        title: newDto.title,
        status: newDto.status,
        priority: newDto.priority,
        milestone: newDto.milestoneName,
        assignee: newDto.assignee?.name ?? null,
        allocatedHours: newDto.allocatedHours,
        dueDate: newDto.dueDate,
        ...(dueChanged ? { dueDateReason: body.dueDateReason } : {}),
      },
    });
    const reassigned = (task.assigneeId ?? null) !== (updated.assigneeId ?? null);
    if (reassigned) {
      await recordAudit(req, {
        action: updated.assigneeId ? 'TASK_ASSIGN' : 'UNASSIGN',
        entityType: 'Task',
        entityId: task.id,
        entityLabel: updated.title,
        departmentId: task.departmentId,
        oldValue: { assignee: oldDto.assignee?.name ?? null },
        newValue: { assignee: newDto.assignee?.name ?? null },
      });
      if (newDto.assignee) {
        await notify(req, [newDto.assignee.id], {
          kind: 'TASK_ASSIGNED',
          title: 'A task was assigned to you',
          body: newDto.title,
          link: `/tasks?task=${task.id}`,
          entityType: 'Task',
          entityId: task.id,
        });
      }
    }
    if (!reassigned && oldDto.status !== newDto.status && newDto.assignee) {
      await notify(req, [newDto.assignee.id], {
        kind: 'TASK_MOVED',
        title: `Your task moved to ${newDto.status}`,
        body: newDto.title,
        link: `/tasks?task=${task.id}`,
        entityType: 'Task',
        entityId: task.id,
      });
    }
    res.json({ item: newDto });
  }),
);

// ---- Changing your own password ----

const passwordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(100),
});

/**
 * Any signed-in user can change their own password, and only their own — the
 * subject is the session, never a body field. The current password must be
 * proved first, so a borrowed session cannot silently lock the owner out.
 *
 * Nothing about the password reaches the audit trail: the entry records only
 * that it happened.
 */
myRouter.post(
  '/password',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(passwordSchema, req.body);

    const row = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { passwordHash: true },
    });
    if (!(await bcrypt.compare(body.currentPassword, row.passwordHash))) {
      throw validationError('Your current password is incorrect.');
    }
    if (await bcrypt.compare(body.newPassword, row.passwordHash)) {
      throw validationError('The new password must be different from the current one.');
    }

    const changedAt = new Date();
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await bcrypt.hash(body.newPassword, 10),
        sessionsValidFrom: changedAt,
      },
    });

    // Someone who just signed back in themselves no longer needs their team
    // lead to unlock them.
    await prisma.passwordResetRequest.updateMany({
      where: { userId: user.id, status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedAt: changedAt, resolvedById: user.id },
    });

    await recordAudit(req, {
      action: 'PASSWORD_CHANGE',
      entityType: 'User',
      entityId: user.id,
      entityLabel: `${user.name} — password changed`,
      departmentId: user.departmentId,
    });

    // Every other session for this account is now dead. Re-issue this one, so
    // changing your password does not sign you out of the tab you did it in.
    const token = jwt.sign({ sub: user.id }, config.jwtSecret, {
      expiresIn: config.tokenTtlSeconds,
    });
    res.cookie(config.cookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      path: '/',
      maxAge: config.tokenTtlSeconds * 1000,
    });

    res.status(204).end();
  }),
);
