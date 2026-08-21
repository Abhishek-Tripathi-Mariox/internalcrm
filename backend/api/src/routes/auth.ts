import bcrypt from 'bcryptjs';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { PORTAL_ROLES } from '../../../../shared/types/src/index';
import { config } from '../config';
import { toUserDto } from '../lib/dto';
import { HttpError, asyncHandler, forbidden, parseBody } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { recordAudit } from '../services/audit';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  portal: z.enum(['ceo', 'manager', 'employee']),
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => config.isTest,
  message: { error: { message: 'Too many login attempts. Please try again later.' } },
});

/**
 * Deliberately stricter than the login limiter: this endpoint is the one place
 * an unauthenticated caller can cause a row to be written.
 */
const helpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => config.isTest,
  message: { error: { message: 'Too many requests. Please try again later.' } },
});

const passwordHelpSchema = z.object({
  email: z.string().email(),
  note: z.string().max(300).optional(),
});

const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: config.cookieSecure,
  path: '/',
};

export const authRouter = Router();

authRouter.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { email, password, portal } = parseBody(loginSchema, req.body);

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      include: {
        department: { select: { id: true, name: true } },
        teamLeadLinks: { include: { lead: { select: { id: true, name: true } } } },
        manager: { select: { id: true, name: true } },
      },
    });

    // Identical error for unknown email and wrong password.
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new HttpError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }
    if (user.status !== 'ACTIVE') {
      throw forbidden('Your account has been deactivated. Contact an administrator.');
    }

    // The portal a user may enter is decided by their server-side role,
    // never by which login page they chose.
    const allowedRoles = PORTAL_ROLES[portal];
    if (!allowedRoles.includes(user.role as never)) {
      await recordAudit(req, {
        action: 'LOGIN_DENIED',
        entityType: 'Auth',
        entityLabel: `Attempted ${portal} portal login`,
        departmentId: user.departmentId,
        actor: { id: user.id, name: user.name, role: user.role as never },
      });
      throw forbidden('Your account does not have access to this portal.');
    }

    const token = jwt.sign({ sub: user.id }, config.jwtSecret, {
      expiresIn: config.tokenTtlSeconds,
    });
    res.cookie(config.cookieName, token, {
      ...cookieOptions,
      maxAge: config.tokenTtlSeconds * 1000,
    });

    await recordAudit(req, {
      action: 'LOGIN',
      entityType: 'Auth',
      entityLabel: `${portal} portal`,
      departmentId: user.departmentId,
      actor: { id: user.id, name: user.name, role: user.role as never },
    });

    res.json({ user: toUserDto(user) });
  }),
);

/**
 * "I forgot my password", from the login page. There is no reset link and no
 * emailed token — the request simply becomes an item in the inbox of the people
 * who are already allowed to set this user's password.
 *
 * The response is identical whether or not the address belongs to an account:
 * an open form that answers "no such user" is a way to enumerate staff emails.
 */
authRouter.post(
  '/password-help',
  helpLimiter,
  asyncHandler(async (req, res) => {
    const { email, note } = parseBody(passwordHelpSchema, req.body);
    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      select: { id: true, name: true, status: true, departmentId: true, role: true },
    });

    // An admin has nobody above them, so there is no inbox this could land in.
    // The response stays identical either way — see the note above.
    if (user && user.status === 'ACTIVE' && user.role !== 'SUPER_ADMIN') {
      const open = await prisma.passwordResetRequest.findFirst({
        where: { userId: user.id, status: 'OPEN' },
        select: { id: true },
      });
      // Asking twice bumps the existing request rather than stacking duplicates
      // in the approver's inbox.
      if (open) {
        await prisma.passwordResetRequest.update({
          where: { id: open.id },
          data: { note: note ?? null, updatedAt: new Date() },
        });
      } else {
        await prisma.passwordResetRequest.create({
          data: { userId: user.id, note: note ?? null },
        });
      }
      await recordAudit(req, {
        action: 'UPDATE',
        entityType: 'Auth',
        entityId: user.id,
        entityLabel: `${user.name} — password help requested`,
        departmentId: user.departmentId,
        actor: { id: user.id, name: user.name, role: user.role as never },
      });
    }

    res.json({
      message:
        'If that address belongs to an active account, the people it reports to have been notified. They will set a new password for you.',
    });
  }),
);

authRouter.post(
  '/logout',
  authenticate,
  asyncHandler(async (req, res) => {
    await recordAudit(req, { action: 'LOGOUT', entityType: 'Auth' });
    res.clearCookie(config.cookieName, cookieOptions);
    res.status(204).end();
  }),
);

authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({ user: toUserDto(req.user!) });
  }),
);
