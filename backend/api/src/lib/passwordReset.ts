import type { Prisma } from '@prisma/client';
import type { PasswordResetRequestDto } from '../../../../shared/types/src/index';
import type { AuthUser } from '../middleware/auth';

/**
 * Which accounts an actor may set a password for — the one predicate behind
 * both "whose reset requests do I see" and "whose password may I actually
 * change", so the inbox can never show a request the viewer cannot act on.
 *
 *   SUPER_ADMIN → every manager, team lead and employee
 *   MANAGER     → the team leads and employees of their own department
 *   TEAM_LEAD   → the employees who report to them
 *   EMPLOYEE    → nobody
 *
 * Admins are never a target: they sit at the top of the chain, so there is no
 * upper hierarchy to unlock them, and one admin does not own another's account.
 * A locked-out admin is recovered from the database directly.
 *
 * Nobody can reset their own password here either: that path always goes
 * through /api/my/password, which proves knowledge of the current one first.
 */
export function resetScopeWhere(actor: AuthUser): Prisma.UserWhereInput | null {
  // Each branch names the roles it may reach, so none of them can accidentally
  // widen back to SUPER_ADMIN by spreading a shared `role` key over it.
  const active = { status: 'ACTIVE', id: { not: actor.id } } as const;
  switch (actor.role) {
    case 'SUPER_ADMIN':
      return { ...active, role: { in: ['MANAGER', 'TEAM_LEAD', 'EMPLOYEE'] } };
    case 'MANAGER':
      // A manager without a department has no team to be responsible for.
      if (!actor.departmentId) return null;
      return {
        ...active,
        departmentId: actor.departmentId,
        role: { in: ['TEAM_LEAD', 'EMPLOYEE'] },
      };
    case 'TEAM_LEAD':
      return {
        ...active,
        teamLeadLinks: { some: { leadId: actor.id } },
        role: 'EMPLOYEE',
      };
    default:
      return null;
  }
}

export const requestUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  title: true,
  avatarUrl: true,
  department: { select: { id: true, name: true } },
} as const;

export const requestInclude = {
  user: { select: requestUserSelect },
  resolvedBy: { select: { id: true, name: true } },
} as const;

type RequestRecord = {
  id: string;
  status: string;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
  user: {
    id: string;
    name: string;
    email: string;
    role: string;
    title: string | null;
    avatarUrl: string | null;
    department: { id: string; name: string } | null;
  };
  resolvedBy: { id: string; name: string } | null;
};

export function toPasswordRequestDto(
  row: RequestRecord,
): PasswordResetRequestDto {
  return {
    id: row.id,
    status: row.status as PasswordResetRequestDto['status'],
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    user: {
      id: row.user.id,
      name: row.user.name,
      email: row.user.email,
      role: row.user.role as PasswordResetRequestDto['user']['role'],
      title: row.user.title,
      avatarUrl: row.user.avatarUrl,
      department: row.user.department,
    },
    resolvedBy: row.resolvedBy,
  };
}
