import { Router } from 'express';
import type { AuditLogDto } from '../../../../shared/types/src/index';
import { asyncHandler } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';

export const auditLogsRouter = Router();
auditLogsRouter.use(authenticate, requireRole('SUPER_ADMIN'));

function parseJson(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return null;
  }
}

auditLogsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));

    const [total, logs, departments] = await Promise.all([
      prisma.auditLog.count(),
      prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.department.findMany({ select: { id: true, name: true } }),
    ]);
    const deptNames = new Map(departments.map((d) => [d.id, d.name]));

    const items: AuditLogDto[] = logs.map((log) => ({
      id: log.id,
      userId: log.userId,
      userName: log.userName,
      userRole: log.userRole,
      action: log.action as AuditLogDto['action'],
      entityType: log.entityType,
      entityId: log.entityId,
      entityLabel: log.entityLabel,
      departmentName: log.departmentId ? (deptNames.get(log.departmentId) ?? null) : null,
      oldValue: parseJson(log.oldValue),
      newValue: parseJson(log.newValue),
      ipAddress: log.ipAddress,
      userAgent: log.userAgent,
      createdAt: log.createdAt.toISOString(),
    }));

    res.json({ items, page, pageSize, total });
  }),
);
