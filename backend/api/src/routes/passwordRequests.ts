import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import {
  asyncHandler,
  forbidden,
  notFound,
  parseBody,
  validationError,
} from '../lib/errors';
import {
  requestInclude,
  resetScopeWhere,
  toPasswordRequestDto,
} from '../lib/passwordReset';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { recordAudit } from '../services/audit';

export const passwordRequestsRouter = Router();
passwordRequestsRouter.use(authenticate);

/**
 * Kept out of employeesRouter on purpose: that router is manager-and-up, and a
 * team lead must be able to unlock their own people without being handed the
 * whole employee-administration surface.
 */

const STATUSES = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;

const resetSchema = z.object({
  userId: z.string().min(1),
  newPassword: z.string().min(8).max(100),
});

/** The open requests this viewer is allowed to act on. Employees get none. */
passwordRequestsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const scope = resetScopeWhere(req.user!);
    if (!scope) {
      res.json({ items: [], openCount: 0 });
      return;
    }
    const status =
      typeof req.query.status === 'string' ? req.query.status : 'OPEN';
    if (
      status !== 'ALL' &&
      !STATUSES.includes(status as (typeof STATUSES)[number])
    ) {
      throw validationError('status must be OPEN, RESOLVED, DISMISSED or ALL.');
    }

    const where = { user: scope, ...(status === 'ALL' ? {} : { status }) };
    const [rows, openCount] = await Promise.all([
      prisma.passwordResetRequest.findMany({
        where,
        include: requestInclude,
        orderBy: { updatedAt: 'desc' },
        take: 50,
      }),
      prisma.passwordResetRequest.count({
        where: { user: scope, status: 'OPEN' },
      }),
    ]);
    res.json({ items: rows.map(toPasswordRequestDto), openCount });
  }),
);

/** The accounts this viewer may set a password for, request or not. */
passwordRequestsRouter.get(
  '/resettable',
  asyncHandler(async (req, res) => {
    const scope = resetScopeWhere(req.user!);
    if (!scope) {
      res.json({ items: [] });
      return;
    }
    const rows = await prisma.user.findMany({
      where: scope,
      select: { id: true, name: true, email: true, role: true, title: true },
      orderBy: { name: 'asc' },
    });
    res.json({ items: rows });
  }),
);

/**
 * Sets a subordinate's password. The scope predicate is re-evaluated against
 * the database here — a stale inbox entry for someone who has since moved
 * teams cannot be used to reach them.
 */
passwordRequestsRouter.post(
  '/reset',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const body = parseBody(resetSchema, req.body);
    const scope = resetScopeWhere(actor);
    if (!scope) {
      throw forbidden('Your role cannot reset passwords for other accounts.');
    }

    const target = await prisma.user.findFirst({
      where: { AND: [scope, { id: body.userId }] },
      select: { id: true, name: true, email: true, departmentId: true },
    });
    if (!target) {
      throw notFound('That account is not one you can reset a password for.');
    }

    await prisma.user.update({
      where: { id: target.id },
      data: {
        passwordHash: await bcrypt.hash(body.newPassword, 10),
        // Ends every session that account already had — the point of a reset
        // is that whoever was signed in should no longer be.
        sessionsValidFrom: new Date(),
      },
    });

    const closed = await prisma.passwordResetRequest.updateMany({
      where: { userId: target.id, status: 'OPEN' },
      data: {
        status: 'RESOLVED',
        resolvedAt: new Date(),
        resolvedById: actor.id,
      },
    });

    await recordAudit(req, {
      action: 'PASSWORD_RESET',
      entityType: 'User',
      entityId: target.id,
      entityLabel: `${target.name} — password reset by ${actor.name}`,
      departmentId: target.departmentId,
    });

    res.json({
      user: { id: target.id, name: target.name, email: target.email },
      closed: closed.count,
    });
  }),
);

/** Closes a request without touching the password (handled in person, spam). */
passwordRequestsRouter.post(
  '/:id/dismiss',
  asyncHandler(async (req, res) => {
    const actor = req.user!;
    const scope = resetScopeWhere(actor);
    if (!scope) throw forbidden('Your role cannot act on password requests.');

    const row = await prisma.passwordResetRequest.findFirst({
      where: { id: req.params.id, status: 'OPEN', user: scope },
      include: requestInclude,
    });
    if (!row) throw notFound('That request is no longer open.');

    const updated = await prisma.passwordResetRequest.update({
      where: { id: row.id },
      data: {
        status: 'DISMISSED',
        resolvedAt: new Date(),
        resolvedById: actor.id,
      },
      include: requestInclude,
    });
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'User',
      entityId: row.user.id,
      entityLabel: `${row.user.name} — password request dismissed`,
      departmentId: row.user.department?.id ?? null,
    });
    res.json({ request: toPasswordRequestDto(updated) });
  }),
);
