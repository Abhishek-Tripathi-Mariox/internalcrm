import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '../../../../shared/types/src/index';
import { config } from '../config';
import { forbidden, unauthorized } from '../lib/errors';
import { prisma } from '../lib/prisma';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  title: string | null;
  status: string;
  phone: string | null;
  joinedAt: Date | null;
  salary: number | null;
  skills: string | null;
  notes: string | null;
  avatarUrl: string | null;
  departmentId: string | null;
  department: { id: string; name: string } | null;
  /** The TEAM_LEADs this member reports to (employees only). */
  teamLeads: Array<{ id: string; name: string }>;
  /** The MANAGER this member reports to (team leads only). */
  managerId: string | null;
  manager: { id: string; name: string } | null;
  createdAt: Date;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function extractToken(req: Request): string | null {
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.[config.cookieName];
  if (cookieToken) return cookieToken;
  const header = req.get('authorization');
  if (header?.startsWith('Bearer ')) return header.slice('Bearer '.length);
  return null;
}

/**
 * Authenticates the request from the HTTP-only session cookie.
 * The user (role, department, status) is always reloaded from the database so
 * role/department changes and deactivation take effect immediately —
 * authorization never trusts client-supplied identity.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = extractToken(req);
    if (!token) throw unauthorized();

    let payload: { sub?: string; iat?: number };
    try {
      payload = jwt.verify(token, config.jwtSecret) as { sub?: string; iat?: number };
    } catch {
      throw unauthorized('Your session is invalid or has expired. Please sign in again.');
    }
    if (!payload.sub) throw unauthorized();

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        department: { select: { id: true, name: true } },
        teamLeadLinks: { include: { lead: { select: { id: true, name: true } } } },
        manager: { select: { id: true, name: true } },
      },
    });
    if (!user || user.status !== 'ACTIVE') {
      throw unauthorized('Your account is not active.');
    }

    // A password change invalidates tokens issued before it, so resetting an
    // account actually signs out whoever was already in it. `iat` is whole
    // seconds, hence the one-second tolerance.
    if (user.sessionsValidFrom && payload.iat) {
      if (payload.iat * 1000 < user.sessionsValidFrom.getTime() - 1000) {
        throw unauthorized('Your password was changed. Please sign in again.');
      }
    }

    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role as Role,
      title: user.title,
      status: user.status,
      phone: user.phone,
      joinedAt: user.joinedAt,
      salary: user.salary,
      skills: user.skills,
      notes: user.notes,
      avatarUrl: user.avatarUrl,
      departmentId: user.departmentId,
      department: user.department,
      teamLeads: user.teamLeadLinks.map((t) => t.lead),
      managerId: user.managerId,
      manager: user.manager,
      createdAt: user.createdAt,
    };
    next();
  } catch (err) {
    next(err);
  }
}

/** Allows only the given roles past this point. Must run after authenticate. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(forbidden('Your role does not have access to this resource.'));
    }
    next();
  };
}

/**
 * The set of user ids a self-service request may cover.
 * - TEAM_LEAD: themselves plus every ACTIVE member reporting to them.
 * - Everyone else: themselves only.
 * The team is re-read from the database on every call, so adding or moving a
 * member takes effect immediately — it is never client-supplied.
 */
export async function teamScopeIds(user: AuthUser): Promise<string[]> {
  if (user.role !== 'TEAM_LEAD') return [user.id];
  const members = await prisma.user.findMany({
    where: { teamLeadLinks: { some: { leadId: user.id } }, status: 'ACTIVE' },
    select: { id: true },
  });
  return [user.id, ...members.map((m) => m.id)];
}

/**
 * Resolves which department a request may operate on.
 * - SUPER_ADMIN: any department (or all when none requested).
 * - MANAGER / EMPLOYEE: always their own department; explicitly requesting a
 *   different one is rejected with 403 (never silently narrowed).
 */
export function resolveDepartmentScope(
  user: AuthUser,
  requestedDepartmentId?: string,
): string | undefined {
  if (user.role === 'SUPER_ADMIN') {
    return requestedDepartmentId || undefined;
  }
  if (!user.departmentId) {
    throw forbidden('Your account is not assigned to a department.');
  }
  if (requestedDepartmentId && requestedDepartmentId !== user.departmentId) {
    throw forbidden('You can only access data for your own department.');
  }
  return user.departmentId;
}
