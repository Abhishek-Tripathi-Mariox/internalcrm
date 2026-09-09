import { Router } from 'express';
import type { TaskActivityDto } from '../../../../shared/types/src/index';
import { diffAuditValues } from '../lib/auditDiff';
import { asyncHandler, notFound } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { authenticate, type AuthUser } from '../middleware/auth';

/**
 * Per-task history. Mounted on /api/tasks *before* tasksRouter, which is
 * manager-and-up as a whole: the person doing the work has to be able to see
 * what happened to their own task, so the scope check lives here instead.
 */
export const taskActivityRouter = Router();
taskActivityRouter.use(authenticate);

/** Statuses a change can move between, for the dwell-time calculation. */
const STATUS_FIELD = 'status';

/** The task, if this person is allowed to look at it. */
async function loadVisibleTask(user: AuthUser, taskId: string) {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      title: true,
      status: true,
      departmentId: true,
      assigneeId: true,
      createdAt: true,
      projectId: true,
    },
  });
  if (!task) throw notFound('Task not found.');

  if (user.role === 'SUPER_ADMIN') return task;
  // A manager and a team lead both run their department's work, and both may
  // already edit any task in it. Reading what happened to one is strictly
  // less than that, so it follows the same boundary — a lead who could move a
  // task but not see its history was the gap this closes.
  if (user.role === 'MANAGER' || user.role === 'TEAM_LEAD') {
    if (task.departmentId !== user.departmentId) throw notFound('Task not found.');
    return task;
  }
  if (task.assigneeId !== user.id) throw notFound('Task not found.');
  return task;
}

taskActivityRouter.get(
  '/:id/activity',
  asyncHandler(async (req, res) => {
    const task = await loadVisibleTask(req.user!, req.params.id);

    const [logs, timeLogs] = await Promise.all([
      prisma.auditLog.findMany({
        where: { entityType: 'Task', entityId: task.id },
        // Oldest first: how long a status was held is the gap to the one
        // before it, which cannot be read from a reversed list.
        orderBy: { createdAt: 'asc' },
        take: 200,
      }),
      prisma.timeLog.findMany({
        where: { taskId: task.id },
        select: {
          id: true,
          date: true,
          hours: true,
          description: true,
          user: { select: { name: true } },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      }),
    ]);

    // Walk forward, remembering when the current status began.
    let statusSince = task.createdAt.getTime();
    const entries = logs.map((log) => {
      const changes = diffAuditValues(log.oldValue, log.newValue);
      const statusChange = changes.find((c) => c.field === STATUS_FIELD);
      let heldMs: number | null = null;
      if (statusChange) {
        heldMs = log.createdAt.getTime() - statusSince;
        statusSince = log.createdAt.getTime();
      }
      return {
        id: log.id,
        action: log.action,
        userName: log.userName,
        createdAt: log.createdAt.toISOString(),
        changes,
        heldMs,
      };
    });

    const payload: TaskActivityDto = {
      task: {
        id: task.id,
        title: task.title,
        status: task.status,
        createdAt: task.createdAt.toISOString(),
      },
      // Newest first for reading; the durations were computed forwards.
      entries: entries.reverse(),
      inCurrentStatusMs: Date.now() - statusSince,
      timeLogs: timeLogs.map((t) => ({
        id: t.id,
        date: t.date,
        hours: t.hours,
        description: t.description,
        userName: t.user.name,
      })),
      bookedHours:
        Math.round(timeLogs.reduce((sum, t) => sum + t.hours, 0) * 100) / 100,
    };
    res.json({ item: payload });
  }),
);
