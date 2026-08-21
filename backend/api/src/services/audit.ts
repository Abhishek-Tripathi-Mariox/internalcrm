import type { Request } from 'express';
import type { AuditAction } from '../../../../shared/types/src/index';
import { prisma } from '../lib/prisma';
import type { AuthUser } from '../middleware/auth';

const SENSITIVE_KEYS = new Set(['password', 'passwordhash', 'token', 'secret', 'salary']);

/** Removes credential material from audited values, recursively. */
function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) continue;
      out[k] = sanitize(v);
    }
    return out;
  }
  return value;
}

export interface AuditEntry {
  action: AuditAction;
  entityType:
    | 'User'
    | 'Department'
    | 'Project'
    | 'Task'
    | 'Milestone'
    | 'ChangeRequest'
    | 'ProjectDocument'
    | 'Lead'
    | 'Auth';
  entityId?: string;
  entityLabel?: string;
  departmentId?: string | null;
  oldValue?: Record<string, unknown>;
  newValue?: Record<string, unknown>;
  /** Explicit actor for events where req.user is not set yet (e.g. login). */
  actor?: Pick<AuthUser, 'id' | 'name' | 'role'>;
}

/**
 * Writes a server-generated audit record. Actor identity, IP and user agent
 * are derived on the server — never from client-provided fields.
 */
export async function recordAudit(req: Request, entry: AuditEntry): Promise<void> {
  const actor = entry.actor ?? req.user;
  try {
    await prisma.auditLog.create({
      data: {
        userId: actor?.id ?? null,
        userName: actor?.name ?? 'Unknown',
        userRole: actor?.role ?? 'UNKNOWN',
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        entityLabel: entry.entityLabel ?? null,
        departmentId: entry.departmentId ?? null,
        oldValue: entry.oldValue ? JSON.stringify(sanitize(entry.oldValue)) : null,
        newValue: entry.newValue ? JSON.stringify(sanitize(entry.newValue)) : null,
        ipAddress: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      },
    });
  } catch (err) {
    // Auditing must never break the main operation, but failures are surfaced in logs.
    console.error('Failed to write audit log:', err);
  }
}
