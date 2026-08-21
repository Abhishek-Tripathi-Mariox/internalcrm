import { Router } from 'express';
import { z } from 'zod';
import type { TaskOptionsDto } from '../../../../shared/types/src/index';
import { asyncHandler, notFound, parseBody, validationError } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { getTaskOptions, tasksUsing } from '../lib/taskVocabulary';
import { authenticate, requireRole } from '../middleware/auth';
import { recordAudit } from '../services/audit';

/**
 * Task statuses and priorities.
 *
 * Reading is open to every signed-in user — an employee needs the vocabulary
 * to render their own status dropdown. Changing it is supervisory, like the
 * sales pipeline vocabulary: CEO, managers and team leads.
 *
 * This lives outside the tasks router on purpose: that one is manager-and-up
 * as a whole, which would lock employees out of the list they have to render.
 */
export const taskOptionsRouter = Router();
taskOptionsRouter.use(authenticate);

const SUPERVISORS = ['SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD'] as const;

taskOptionsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(await getTaskOptions());
  }),
);

const createSchema = z.object({
  kind: z.enum(['STATUS', 'PRIORITY']),
  value: z.string().trim().min(2).max(40),
});

taskOptionsRouter.post(
  '/',
  requireRole(...SUPERVISORS),
  asyncHandler(async (req, res) => {
    const body = parseBody(createSchema, req.body);
    const options = await getTaskOptions();
    const existing = body.kind === 'STATUS' ? options.statuses : options.priorities;
    if (existing.some((v) => v.toLowerCase() === body.value.toLowerCase())) {
      throw validationError(`"${body.value}" already exists.`);
    }

    await prisma.taskOption.create({ data: { kind: body.kind, value: body.value } });
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Task',
      entityLabel: `${body.kind === 'STATUS' ? 'Status' : 'Priority'} added: ${body.value}`,
      newValue: { kind: body.kind, value: body.value },
    });
    res.status(201).json(await getTaskOptions());
  }),
);

const updateSchema = z.object({ value: z.string().trim().min(2).max(40) });

taskOptionsRouter.patch(
  '/:id',
  requireRole(...SUPERVISORS),
  asyncHandler(async (req, res) => {
    const body = parseBody(updateSchema, req.body);
    const option = await prisma.taskOption.findUnique({ where: { id: req.params.id } });
    if (!option) throw notFound('That option does not exist, or is a built-in value.');

    const options: TaskOptionsDto = await getTaskOptions();
    const siblings = option.kind === 'STATUS' ? options.statuses : options.priorities;
    if (
      siblings.some((v) => v.toLowerCase() === body.value.toLowerCase() && v !== option.value)
    ) {
      throw validationError(`"${body.value}" already exists.`);
    }

    // Tasks store the value itself, so the rename has to carry them along or
    // they would sit on a word the vocabulary no longer contains.
    await prisma.$transaction([
      prisma.taskOption.update({ where: { id: option.id }, data: { value: body.value } }),
      option.kind === 'STATUS'
        ? prisma.task.updateMany({ where: { status: option.value }, data: { status: body.value } })
        : prisma.task.updateMany({
            where: { priority: option.value },
            data: { priority: body.value },
          }),
    ]);

    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Task',
      entityId: option.id,
      entityLabel: `${option.kind === 'STATUS' ? 'Status' : 'Priority'} renamed`,
      oldValue: { value: option.value },
      newValue: { value: body.value },
    });
    res.json(await getTaskOptions());
  }),
);

taskOptionsRouter.delete(
  '/:id',
  requireRole(...SUPERVISORS),
  asyncHandler(async (req, res) => {
    const option = await prisma.taskOption.findUnique({ where: { id: req.params.id } });
    if (!option) throw notFound('That option does not exist, or is a built-in value.');

    // Removing a value tasks still sit on would strand them outside the board.
    const inUse = await tasksUsing(option.kind, option.value);
    if (inUse > 0) {
      throw validationError(
        `${inUse} task${inUse === 1 ? '' : 's'} still use "${option.value}" — move ${
          inUse === 1 ? 'it' : 'them'
        } elsewhere first.`,
      );
    }

    await prisma.taskOption.delete({ where: { id: option.id } });
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'Task',
      entityId: option.id,
      entityLabel: `${option.kind === 'STATUS' ? 'Status' : 'Priority'} removed: ${option.value}`,
      oldValue: { kind: option.kind, value: option.value },
    });
    res.json(await getTaskOptions());
  }),
);
