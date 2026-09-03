import { Router } from 'express';
import { z } from 'zod';
import { ALL_TASK_STATUSES } from '../../../../shared/types/src/index';
import { asyncHandler, forbidden, notFound, parseBody, validationError } from '../lib/errors';
import { pageArgs, pageResponse, readPageParams, searchFilter } from '../lib/pagination';
import { prisma } from '../lib/prisma';
import { startOfDay, taskInclude, toTaskDto } from '../lib/taskDto';
import { assertValidTaskVocabulary } from '../lib/taskVocabulary';
import { authenticate, requireRole, resolveDepartmentScope } from '../middleware/auth';
import { syncMilestoneStatus, syncProjectStatus, syncStatuses } from '../lib/statusSync';
import { recordAudit } from '../services/audit';
import { notify } from '../services/notify';

// Task management for CEO (all departments) and managers (own department
// only). Employees work through /api/my/tasks.
export const tasksRouter = Router();
/**
 * Task management, for the people who hand work out.
 *
 * A team lead is one of them: they run their department's projects, and a
 * project page whose task board they cannot read is half a page. Every
 * handler below narrows them to their own department — the same boundary a
 * manager gets, and the same one the projects routes apply.
 */
tasksRouter.use(authenticate, requireRole('SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD'));

/**
 * Whether this task sits outside the caller's department.
 *
 * The CEO has no department and reaches everything; everyone else who gets
 * this far is bounded by theirs.
 */
function outOfDepartment(
  actor: { role: string; departmentId: string | null },
  task: { departmentId: string },
): boolean {
  return actor.role !== 'SUPER_ADMIN' && task.departmentId !== actor.departmentId;
}

/**
 * Ensures the task's references are consistent: the project belongs to the
 * task's department, the milestone belongs to the project, and the assignee
 * is part of the milestone's team (or at least the department when the task
 * is not linked to a milestone).
 */
export async function validateRefs(
  departmentId: string,
  projectId: string | null | undefined,
  milestoneId: string | null | undefined,
  assigneeId: string | null | undefined,
  allocatedHours = 0,
  excludeTaskId?: string,
) {
  if (projectId) {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) throw validationError('Project does not exist.');
    if (project.departmentId !== departmentId) {
      throw forbidden('The project must belong to the task department.');
    }
  }
  // Department membership is checked before milestone-team membership so
  // cross-department attempts always surface as authorization failures.
  if (assigneeId) {
    const assignee = await prisma.user.findUnique({ where: { id: assigneeId } });
    if (!assignee) throw validationError('Assignee does not exist.');
    if (assignee.departmentId !== departmentId) {
      throw forbidden('The assignee must belong to the task department.');
    }
  }
  if (milestoneId) {
    if (!projectId) throw validationError('Select a project before choosing a milestone.');
    const milestone = await prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: {
        allocations: { select: { userId: true, hours: true } },
        tasks: { select: { id: true, allocatedHours: true, assigneeId: true } },
      },
    });
    if (!milestone) throw validationError('Milestone does not exist.');
    if (milestone.projectId !== projectId) {
      throw validationError('The milestone must belong to the selected project.');
    }
    if (assigneeId && !milestone.allocations.some((a) => a.userId === assigneeId)) {
      throw validationError('The assignee must be part of the milestone team.');
    }
    // Task hours follow the allocation flow: all tasks of a milestone must
    // fit inside the milestone's hours, and an assignee's tasks must fit
    // inside their personal allocation for that milestone.
    if (allocatedHours > 0) {
      const otherTasks = milestone.tasks.filter((t) => t.id !== excludeTaskId);
      const usedByOthers = otherTasks.reduce((s, t) => s + t.allocatedHours, 0);
      if (usedByOthers + allocatedHours > milestone.hours) {
        throw validationError(
          `Hours limit exceeded — the milestone has ${milestone.hours}h and ${usedByOthers}h are already allocated to other tasks (${Math.max(0, milestone.hours - usedByOthers)}h available).`,
        );
      }
      if (assigneeId) {
        const alloc = milestone.allocations.find((a) => a.userId === assigneeId);
        if (alloc) {
          const memberUsed = otherTasks
            .filter((t) => t.assigneeId === assigneeId)
            .reduce((s, t) => s + t.allocatedHours, 0);
          if (memberUsed + allocatedHours > alloc.hours) {
            throw validationError(
              `Hours limit exceeded — the assignee has ${alloc.hours}h in this milestone and ${memberUsed}h are already used by their other tasks (${Math.max(0, alloc.hours - memberUsed)}h available).`,
            );
          }
        }
      }
    }
  }
}

tasksRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const requestedDept =
      typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined;
    const departmentId = resolveDepartmentScope(req.user!, requestedDept);
    const str = (key: string) =>
      typeof req.query[key] === 'string' ? (req.query[key] as string) : undefined;
    const projectId = str('projectId');
    const status = str('status');
    const priority = str('priority');
    const assigneeId = str('assigneeId');
    const due = str('due');
    const unassigned = req.query.unassigned === 'true';
    // The work this person raised, whoever ended up holding it.
    const createdByMe = req.query.createdBy === 'me';

    if (status && !ALL_TASK_STATUSES.includes(status as never)) {
      throw validationError('Unknown status filter.');
    }
    if (priority && !['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(priority)) {
      throw validationError('Unknown priority filter.');
    }

    const and: Array<Record<string, unknown>> = [];
    const search = searchFilter(str('search'), ['title', 'description']);
    if (search) and.push(search);
    // "Due within…" buckets; overdue is its own bucket and excludes done work.
    if (due) {
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const DAY = 86400000;
      if (due === 'overdue') {
        and.push({ dueDate: { lt: startOfToday }, status: { not: 'DONE' } });
      } else if (due === 'today') {
        and.push({ dueDate: { gte: startOfToday, lt: new Date(startOfToday.getTime() + DAY) } });
      } else if (due === 'week') {
        const day = (startOfToday.getDay() + 6) % 7;
        and.push({
          dueDate: {
            gte: startOfToday,
            lt: new Date(startOfToday.getTime() + (7 - day) * DAY),
          },
        });
      } else if (due === 'month') {
        and.push({
          dueDate: {
            gte: startOfToday,
            lt: new Date(now.getFullYear(), now.getMonth() + 1, 1),
          },
        });
      }
    }

    const where = {
      ...(departmentId ? { departmentId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(status ? { status } : {}),
      ...(priority ? { priority } : {}),
      ...(unassigned ? { assigneeId: null } : assigneeId ? { assigneeId } : {}),
      ...(createdByMe ? { createdById: req.user!.id } : {}),
      ...(and.length > 0 ? { AND: and } : {}),
    };

    const params = readPageParams(req);
    const [total, tasks] = await Promise.all([
      prisma.task.count({ where }),
      prisma.task.findMany({
        where,
        include: taskInclude,
        orderBy: [{ status: 'asc' }, { dueDate: 'asc' }, { createdAt: 'desc' }],
        ...pageArgs(params),
      }),
    ]);
    res.json(pageResponse(tasks.map(toTaskDto), total, params));
  }),
);

// Every task belongs to a project milestone — both are required.
const createSchema = z.object({
  title: z.string().trim().min(2).max(140),
  description: z.string().trim().max(500).optional(),
  projectId: z.string().min(1),
  milestoneId: z.string().min(1),
  assigneeId: z.string().optional(),
  allocatedHours: z.number().int().min(0).max(10000).optional(),
  dueDate: z.string().datetime().optional(),
  // Validated against the merged vocabulary below, not a frozen enum, so
  // team-added statuses and priorities are accepted.
  status: z.string().trim().min(2).max(40).optional(),
  priority: z.string().trim().min(2).max(40).optional(),
});

tasksRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(createSchema, req.body);

    // The form does not ask which department: a task is work on a project, and
    // the project already belongs to one. Asking twice is how a task ends up
    // filed somewhere its own project is not.
    const project = await prisma.project.findUnique({
      where: { id: body.projectId },
      select: { departmentId: true },
    });
    if (!project) throw validationError('Project does not exist.');
    const departmentId = project.departmentId;
    if (actor.role !== 'SUPER_ADMIN' && departmentId !== actor.departmentId) {
      throw forbidden("You can only create tasks on your own department's projects.");
    }

    await assertValidTaskVocabulary(body.status, body.priority);
    await validateRefs(
      departmentId,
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
        departmentId,
        projectId: body.projectId,
        milestoneId: body.milestoneId,
        assigneeId: body.assigneeId ?? null,
        createdById: actor.id,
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
      departmentId,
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
        departmentId,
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

/**
 * A task stays where it was filed.
 *
 * Its allocated hours were checked against one milestone's budget and one
 * member's share of it when it was created. Moving it later moves booked
 * hours out of one budget into another without either of those checks being
 * re-run, and the history reads as if the work had always been there. The
 * same value sent back is not a move, so a client that posts the whole form
 * is fine; a different one is refused rather than quietly applied.
 */
export function assertTaskStaysPut(
  task: { projectId: string | null; milestoneId: string | null },
  body: { projectId?: string; milestoneId?: string },
): void {
  if (body.projectId !== undefined && body.projectId !== task.projectId) {
    throw validationError(
      "A task cannot be moved to another project. Close it and raise it where it belongs.",
    );
  }
  if (body.milestoneId !== undefined && body.milestoneId !== task.milestoneId) {
    throw validationError(
      "A task cannot be moved to another milestone — its hours were budgeted against this one.",
    );
  }
}

// Project/milestone travel with the task and cannot be changed after it is
// filed — see assertTaskStaysPut.
const updateSchema = z.object({
  title: z.string().trim().min(2).max(140).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  status: z.string().trim().min(2).max(40).optional(),
  projectId: z.string().min(1).optional(),
  milestoneId: z.string().min(1).optional(),
  assigneeId: z.string().nullable().optional(),
  allocatedHours: z.number().int().min(0).max(10000).optional(),
  dueDate: z.string().datetime().nullable().optional(),
  priority: z.string().trim().min(2).max(40).optional(),
  /** Why the deadline moved. Required when it does — a date that slips
   *  without a stated reason is the one nobody can account for later. */
  dueDateReason: z.string().trim().min(3).max(300).optional(),
});

tasksRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(updateSchema, req.body);

    const task = await prisma.task.findUnique({
      where: { id: req.params.id },
      include: taskInclude,
    });
    if (!task) throw notFound('Task not found.');
    if (outOfDepartment(actor, task)) {
      throw forbidden('You can only manage tasks in your own department.');
    }

    await assertValidTaskVocabulary(body.status, body.priority);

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

    // Validate against the task's effective state after this patch, so a
    // project change without a matching milestone/assignee change fails
    // loudly instead of leaving an inconsistent link.
    assertTaskStaysPut(task, body);
    const effectiveProjectId = body.projectId === undefined ? task.projectId : body.projectId;
    const effectiveMilestoneId =
      body.milestoneId === undefined ? task.milestoneId : body.milestoneId;
    const effectiveAssigneeId = body.assigneeId === undefined ? task.assigneeId : body.assigneeId;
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
        // A task without a project cannot keep a milestone.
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

    // Sync the destination, and — when the task moved — the source too.
    await syncStatuses(updated.projectId, updated.milestoneId);
    if (task.milestoneId && task.milestoneId !== updated.milestoneId) {
      await syncMilestoneStatus(task.milestoneId);
    }
    if (task.projectId && task.projectId !== updated.projectId) {
      await syncProjectStatus(task.projectId);
    }

    const oldDto = toTaskDto(task);
    const newDto = toTaskDto(updated);
    const assigneeChanged = (task.assigneeId ?? null) !== (updated.assigneeId ?? null);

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
        project: oldDto.projectName,
        milestone: oldDto.milestoneName,
        assignee: oldDto.assignee?.name ?? null,
        allocatedHours: oldDto.allocatedHours,
        dueDate: oldDto.dueDate,
      },
      newValue: {
        title: newDto.title,
        status: newDto.status,
        priority: newDto.priority,
        project: newDto.projectName,
        milestone: newDto.milestoneName,
        assignee: newDto.assignee?.name ?? null,
        allocatedHours: newDto.allocatedHours,
        dueDate: newDto.dueDate,
        ...(dueChanged ? { dueDateReason: body.dueDateReason } : {}),
      },
    });
    if (assigneeChanged) {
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
    // Someone else moving your task is worth knowing; moving it yourself is not
    // — notify() drops the actor from the recipients.
    if (!assigneeChanged && oldDto.status !== newDto.status && newDto.assignee) {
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

// ---- Attachments (screenshots/docs — mainly for bugs), each with a note ----
const ATTACHMENT_RE = /^data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/;

const attachmentSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    url: z.string().regex(ATTACHMENT_RE).max(15_000_000).optional(),
    note: z.string().trim().max(500).optional(),
    size: z.number().int().min(0).max(11_000_000).optional(),
  })
  // A file, a note, or both — never an empty entry.
  .refine((a) => a.url || (a.note && a.note.length > 0), {
    message: 'Attach a file or write a note.',
  });

tasksRouter.post(
  '/:id/attachments',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(attachmentSchema, req.body);

    const task = await prisma.task.findUnique({ where: { id: req.params.id } });
    if (!task) throw notFound('Task not found.');
    if (outOfDepartment(actor, task)) {
      throw forbidden('You can only manage tasks in your own department.');
    }

    const att = await prisma.taskAttachment.create({
      data: {
        taskId: task.id,
        name: body.name ?? (body.url ? 'Attachment' : 'Note'),
        url: body.url ?? null,
        note: body.note ?? null,
        size: body.size ?? 0,
        uploadedById: actor.id,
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

// Edit an attachment's note in place (e.g. QA refining a comment).
const attachmentNoteSchema = z.object({
  note: z.string().trim().max(500).nullable(),
});

tasksRouter.patch(
  '/:id/attachments/:attId',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(attachmentNoteSchema, req.body);

    const att = await prisma.taskAttachment.findUnique({
      where: { id: req.params.attId },
      include: { task: { select: { id: true, title: true, departmentId: true } } },
    });
    if (!att || att.taskId !== req.params.id) throw notFound('Attachment not found.');
    if (outOfDepartment(actor, att.task)) {
      throw forbidden('You can only manage tasks in your own department.');
    }
    if (!att.url && !body.note) {
      throw validationError('A note-only entry needs its note — delete it instead.');
    }

    await prisma.taskAttachment.update({
      where: { id: att.id },
      data: { note: body.note },
    });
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

tasksRouter.delete(
  '/:id/attachments/:attId',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const att = await prisma.taskAttachment.findUnique({
      where: { id: req.params.attId },
      include: { task: { select: { id: true, title: true, departmentId: true } } },
    });
    if (!att || att.taskId !== req.params.id) throw notFound('Attachment not found.');
    if (outOfDepartment(actor, att.task)) {
      throw forbidden('You can only manage tasks in your own department.');
    }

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

tasksRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const task = await prisma.task.findUnique({
      where: { id: req.params.id },
      include: taskInclude,
    });
    if (!task) throw notFound('Task not found.');
    if (outOfDepartment(actor, task)) {
      throw forbidden('You can only manage tasks in your own department.');
    }

    await prisma.task.delete({ where: { id: task.id } });
    await syncStatuses(task.projectId, task.milestoneId);
    const dto = toTaskDto(task);
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'Task',
      entityId: task.id,
      entityLabel: task.title,
      departmentId: task.departmentId,
      oldValue: {
        title: dto.title,
        status: dto.status,
        project: dto.projectName,
        assignee: dto.assignee?.name ?? null,
      },
    });
    res.status(204).end();
  }),
);
