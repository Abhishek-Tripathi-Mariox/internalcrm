import { Router } from 'express';
import { z } from 'zod';
import type {
  BroadcastAudienceKind,
  BroadcastDetailDto,
  BroadcastDto,
  BroadcastKind,
  BroadcastSeverity,
  PendingBroadcastDto,
} from '../../../../shared/types/src/index';
import { asyncHandler, notFound, parseBody, validationError } from '../lib/errors';
import { pageArgs, pageResponse, readPageParams } from '../lib/pagination';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { recordAudit } from '../services/audit';
import { openStream, pushTo } from '../services/broadcastStream';

export const broadcastsRouter = Router();
broadcastsRouter.use(authenticate);

const ROLES = ['SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD', 'EMPLOYEE'] as const;

const audienceSchema = z.object({
  kind: z.enum(['EVERYONE', 'ROLE', 'DEPARTMENT', 'PEOPLE']),
  roles: z.array(z.enum(ROLES)).max(4).optional(),
  departmentIds: z.array(z.string()).max(50).optional(),
  userIds: z.array(z.string()).max(500).optional(),
});

const createSchema = z.object({
  title: z.string().trim().min(3).max(120),
  body: z.string().trim().min(3).max(2000),
  severity: z.enum(['INFO', 'WARNING', 'CRITICAL']).optional(),
  expiresAt: z.string().datetime().optional(),
  audience: audienceSchema,
});

const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'admins',
  MANAGER: 'managers',
  TEAM_LEAD: 'team leads',
  EMPLOYEE: 'employees',
};

/**
 * Turns an audience into the exact people it means, right now.
 *
 * The author is left out — being stopped by your own announcement helps
 * nobody, and it would make the acknowledgement list read as if someone had
 * confirmed their own message.
 */
async function resolveAudience(
  audience: z.infer<typeof audienceSchema>,
  authorId: string,
): Promise<{ userIds: string[]; label: string }> {
  const base = { status: 'ACTIVE' as const, id: { not: authorId } };

  let where;
  let label: string;
  switch (audience.kind) {
    case 'EVERYONE':
      where = base;
      label = 'Everyone';
      break;
    case 'ROLE': {
      const roles = audience.roles ?? [];
      if (roles.length === 0) throw validationError('Pick at least one role.');
      where = { ...base, role: { in: roles } };
      label = roles.map((r) => ROLE_LABEL[r] ?? r).join(', ');
      label = `All ${label}`;
      break;
    }
    case 'DEPARTMENT': {
      const ids = audience.departmentIds ?? [];
      if (ids.length === 0) throw validationError('Pick at least one department.');
      const depts = await prisma.department.findMany({
        where: { id: { in: ids } },
        select: { name: true },
      });
      if (depts.length !== ids.length) throw validationError('A selected department does not exist.');
      where = { ...base, departmentId: { in: ids } };
      label = depts.map((d) => d.name).join(', ');
      break;
    }
    case 'PEOPLE': {
      const ids = (audience.userIds ?? []).filter((id) => id !== authorId);
      if (ids.length === 0) throw validationError('Pick at least one person.');
      where = { ...base, id: { in: ids } };
      label = `${ids.length} ${ids.length === 1 ? 'person' : 'people'}`;
      break;
    }
  }

  const users = await prisma.user.findMany({ where, select: { id: true } });
  return { userIds: users.map((u) => u.id), label };
}

function toDto(b: {
  id: string;
  title: string;
  body: string;
  severity: string;
  createdAt: Date;
  expiresAt: Date | null;
  closedAt: Date | null;
  audienceKind: string;
  audienceLabel: string;
  createdBy: { id: string; name: string };
  recipients: Array<{ acknowledgedAt: Date | null }>;
}): BroadcastDto {
  const acknowledged = b.recipients.filter((r) => r.acknowledgedAt).length;
  const now = Date.now();
  return {
    id: b.id,
    title: b.title,
    body: b.body,
    severity: b.severity as BroadcastSeverity,
    createdAt: b.createdAt.toISOString(),
    expiresAt: b.expiresAt?.toISOString() ?? null,
    closedAt: b.closedAt?.toISOString() ?? null,
    audienceKind: b.audienceKind as BroadcastAudienceKind,
    audienceLabel: b.audienceLabel,
    createdBy: b.createdBy,
    recipientCount: b.recipients.length,
    acknowledgedCount: acknowledged,
    active:
      !b.closedAt &&
      (!b.expiresAt || b.expiresAt.getTime() > now) &&
      acknowledged < b.recipients.length,
  };
}

const listInclude = {
  createdBy: { select: { id: true, name: true } },
  recipients: { select: { acknowledgedAt: true } },
} as const;

/**
 * What is currently stopping this person. Any role can be a recipient, so this
 * is open to every signed-in user — it only ever returns their own copies.
 */
broadcastsRouter.get(
  '/pending',
  asyncHandler(async (req, res) => {
    const now = new Date();
    const rows = await prisma.broadcastRecipient.findMany({
      where: {
        userId: req.user!.id,
        acknowledgedAt: null,
        broadcast: {
          closedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      },
      include: {
        broadcast: {
          include: { createdBy: { select: { id: true, name: true, title: true } } },
        },
      },
      // Oldest first: they are cleared one at a time, in the order they came.
      orderBy: { broadcast: { createdAt: 'asc' } },
    });

    const items: PendingBroadcastDto[] = rows.map((r) => ({
      id: r.broadcast.id,
      kind: r.broadcast.kind as BroadcastKind,
      title: r.broadcast.title,
      body: r.broadcast.body,
      severity: r.broadcast.severity as BroadcastSeverity,
      createdAt: r.broadcast.createdAt.toISOString(),
      link: r.broadcast.link,
      from: r.broadcast.createdBy,
    }));
    res.json({ items });
  }),
);

/**
 * Live channel: the server pushes the moment something is addressed to you.
 * Carries no data — it only says "re-read", so the payload rules stay in one
 * place and nothing sensitive rides the stream.
 */
broadcastsRouter.get(
  '/stream',
  asyncHandler(async (req, res) => {
    const close = openStream(req.user!.id, res);
    req.on('close', close);
    // Deliberately never resolves: the response stays open until the client
    // disconnects.
    await new Promise<void>(() => {});
  }),
);

/** Acknowledging is always about yourself — the id is the broadcast, never a person. */
broadcastsRouter.post(
  '/:id/ack',
  asyncHandler(async (req, res) => {
    const updated = await prisma.broadcastRecipient.updateMany({
      where: { broadcastId: req.params.id, userId: req.user!.id, acknowledgedAt: null },
      data: { acknowledgedAt: new Date() },
    });
    if (updated.count === 0) {
      // Already acknowledged, or never addressed to them — same answer either
      // way, so a stranger's id reveals nothing.
      throw notFound('That announcement is not waiting on you.');
    }
    res.status(204).end();
  }),
);

// ---- Author side: only the CEO sends, lists and closes ----

broadcastsRouter.post(
  '/',
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(createSchema, req.body);
    const { userIds, label } = await resolveAudience(body.audience, actor.id);
    if (userIds.length === 0) {
      throw validationError('That audience has nobody in it.');
    }

    const created = await prisma.broadcast.create({
      data: {
        title: body.title,
        body: body.body,
        severity: body.severity ?? 'INFO',
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
        audienceKind: body.audience.kind,
        audienceLabel: label,
        createdById: actor.id,
        recipients: { create: userIds.map((userId) => ({ userId })) },
      },
      include: listInclude,
    });

    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Auth',
      entityId: created.id,
      entityLabel: `Announcement to ${label}: ${created.title}`,
      newValue: { severity: created.severity, recipients: userIds.length },
    });

    // Straight to whoever is online; the rest pick it up on their next poll.
    pushTo(userIds, 'broadcast');

    res.status(201).json({ item: toDto(created) });
  }),
);

broadcastsRouter.get(
  '/',
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const params = readPageParams(req);
    // Announcements only: this page is the record of what the CEO sent, and
    // the alerts the app raises on an assignment would bury it within a week.
    const where = { kind: 'ANNOUNCEMENT' };
    const [total, rows] = await Promise.all([
      prisma.broadcast.count({ where }),
      prisma.broadcast.findMany({
        where,
        include: listInclude,
        orderBy: { createdAt: 'desc' },
        ...pageArgs(params),
      }),
    ]);
    res.json(pageResponse(rows.map(toDto), total, params));
  }),
);

/** The acknowledgement list: who has read it and who has not. */
broadcastsRouter.get(
  '/:id',
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const row = await prisma.broadcast.findUnique({
      where: { id: req.params.id },
      include: {
        createdBy: { select: { id: true, name: true } },
        recipients: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                title: true,
                department: { select: { name: true } },
              },
            },
          },
        },
      },
    });
    if (!row) throw notFound('Announcement not found.');

    const payload: BroadcastDetailDto = {
      ...toDto(row),
      // Outstanding first — that is the list somebody chases.
      receipts: row.recipients
        .map((r) => ({
          user: {
            id: r.user.id,
            name: r.user.name,
            title: r.user.title,
            departmentName: r.user.department?.name ?? null,
          },
          acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
        }))
        .sort(
          (a, b) =>
            Number(!!a.acknowledgedAt) - Number(!!b.acknowledgedAt) ||
            a.user.name.localeCompare(b.user.name),
        ),
    };
    res.json({ item: payload });
  }),
);

/** Stops it blocking, without pretending everyone read it. */
broadcastsRouter.post(
  '/:id/close',
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const row = await prisma.broadcast.findUnique({ where: { id: req.params.id } });
    if (!row) throw notFound('Announcement not found.');
    const updated = await prisma.broadcast.update({
      where: { id: row.id },
      data: { closedAt: row.closedAt ?? new Date() },
      include: listInclude,
    });
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Auth',
      entityId: row.id,
      entityLabel: `Announcement closed: ${row.title}`,
    });
    res.json({ item: toDto(updated) });
  }),
);
