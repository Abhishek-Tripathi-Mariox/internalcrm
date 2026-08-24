import { Router } from 'express';
import { z } from 'zod';
import type {
  NotificationDto,
  NotificationFeedDto,
} from '../../../../shared/types/src/index';
import { asyncHandler, parseBody } from '../lib/errors';
import { requestInclude, resetScopeWhere, toPasswordRequestDto } from '../lib/passwordReset';
import { prisma } from '../lib/prisma';
import { authenticate, teamScopeIds, type AuthUser } from '../middleware/auth';

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);

const DAY_MS = 86400000;
/** How far ahead a deadline starts being worth mentioning. */
const DEADLINE_WINDOW_DAYS = 3;
const EVENT_LIMIT = 40;

/**
 * Conditions that are true right now, rebuilt on every read.
 *
 * These are deliberately not stored: a row for "deadline in 3 days" would need
 * a scheduler to create it, another to retract it when the date moves, and
 * would be wrong in between. Deriving them means they are correct by
 * construction and vanish the moment the condition clears.
 */
async function liveAlerts(user: AuthUser): Promise<NotificationDto[]> {
  const now = new Date();
  const soon = new Date(now.getTime() + DEADLINE_WINDOW_DAYS * DAY_MS);
  const alerts: NotificationDto[] = [];

  // A lead's reach covers their team; everyone else sees their own.
  const scope = await teamScopeIds(user);

  const [followUps, tasks, projects, passwordRequests] = await Promise.all([
    prisma.followUp.findMany({
      where: { status: 'PENDING', scheduledAt: { lte: soon }, assignedToId: user.id },
      select: {
        id: true,
        type: true,
        scheduledAt: true,
        lead: { select: { id: true, name: true, company: true } },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 10,
    }),
    prisma.task.findMany({
      where: {
        assigneeId: user.id,
        status: { not: 'DONE' },
        dueDate: { lte: soon },
      },
      select: { id: true, title: true, dueDate: true },
      orderBy: { dueDate: 'asc' },
      take: 10,
    }),
    prisma.project.findMany({
      where: {
        status: { not: 'COMPLETED' },
        deadline: { lte: soon },
        assignments: { some: { userId: { in: scope } } },
      },
      select: { id: true, name: true, deadline: true },
      orderBy: { deadline: 'asc' },
      take: 10,
    }),
    // Already in the bell today; folded into the same feed so there is one list.
    (async () => {
      const where = resetScopeWhere(user);
      if (!where) return [];
      return prisma.passwordResetRequest.findMany({
        where: { status: 'OPEN', user: where },
        include: requestInclude,
        orderBy: { updatedAt: 'desc' },
        take: 10,
      });
    })(),
  ]);

  const overdueWord = (at: Date) =>
    at.getTime() < now.getTime() ? 'is overdue' : 'is due';

  for (const f of followUps) {
    alerts.push({
      id: `fu-${f.id}`,
      source: 'ALERT',
      kind: 'FOLLOW_UP_DUE',
      title: `${f.type.charAt(0)}${f.type.slice(1).toLowerCase()} follow-up ${overdueWord(f.scheduledAt)}`,
      body: f.lead.company ?? f.lead.name,
      link: `/sales?lead=${f.lead.id}`,
      readAt: null,
      createdAt: f.scheduledAt.toISOString(),
      actorName: null,
      subject: null,
    });
  }

  for (const t of tasks) {
    alerts.push({
      id: `task-${t.id}`,
      source: 'ALERT',
      kind: 'DEADLINE_NEAR',
      title: `Task ${overdueWord(t.dueDate!)}`,
      body: t.title,
      link: `/tasks?task=${t.id}`,
      readAt: null,
      createdAt: t.dueDate!.toISOString(),
      actorName: null,
      subject: null,
    });
  }

  for (const p of projects) {
    alerts.push({
      id: `proj-${p.id}`,
      source: 'ALERT',
      kind: 'DEADLINE_NEAR',
      title: `Project deadline ${overdueWord(p.deadline!)}`,
      body: p.name,
      link: `/projects/${p.id}`,
      readAt: null,
      createdAt: p.deadline!.toISOString(),
      actorName: null,
      subject: null,
    });
  }

  for (const r of passwordRequests) {
    const dto = toPasswordRequestDto(r);
    alerts.push({
      id: `pw-${dto.id}`,
      source: 'ALERT',
      kind: 'PASSWORD_REQUEST',
      title: `${dto.user.name} cannot sign in`,
      body: dto.note,
      link: null,
      readAt: null,
      createdAt: dto.updatedAt,
      actorName: null,
      subject: { id: dto.user.id, name: dto.user.name, email: dto.user.email },
    });
  }

  return alerts;
}

notificationsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const [events, alerts, unreadEvents] = await Promise.all([
      prisma.notification.findMany({
        where: { userId: user.id },
        include: { actor: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: EVENT_LIMIT,
      }),
      liveAlerts(user),
      prisma.notification.count({ where: { userId: user.id, readAt: null } }),
    ]);

    const eventDtos: NotificationDto[] = events.map((n) => ({
      id: n.id,
      source: 'EVENT',
      kind: n.kind as NotificationDto['kind'],
      title: n.title,
      body: n.body,
      link: n.link,
      readAt: n.readAt?.toISOString() ?? null,
      createdAt: n.createdAt.toISOString(),
      actorName: n.actor?.name ?? null,
      subject: null,
    }));

    // Alerts first — a live condition beats a record of something past.
    const payload: NotificationFeedDto = {
      items: [
        ...alerts.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        ...eventDtos,
      ],
      unread: unreadEvents + alerts.length,
    };
    res.json(payload);
  }),
);

const readSchema = z.object({ id: z.string().min(1).optional() });

/** Marks one event read, or all of them. Alerts have no read state. */
notificationsRouter.post(
  '/read',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(readSchema, req.body ?? {});
    await prisma.notification.updateMany({
      // Scoped by userId, so someone else's id simply matches nothing.
      where: { userId: user.id, readAt: null, ...(body.id ? { id: body.id } : {}) },
      data: { readAt: new Date() },
    });
    res.status(204).end();
  }),
);
