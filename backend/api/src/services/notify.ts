import type { Request } from 'express';
import { prisma } from '../lib/prisma';

export type NotificationKind =
  | 'TASK_ASSIGNED'
  | 'TASK_MOVED'
  | 'CR_RAISED'
  | 'PROJECT_ASSIGNED'
  | 'TEAM_CHANGED';

export interface NotifyEntry {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  /** Portal-relative path; each portal prefixes its own base. */
  link?: string | null;
  entityType?: string;
  entityId?: string;
}

/**
 * Tells people something happened.
 *
 * Like the audit trail, this must never break the operation that triggered it:
 * a failed insert is logged and swallowed. The actor is dropped from the
 * recipient list — nobody needs telling about their own click.
 */
export async function notify(
  req: Request,
  recipientIds: Array<string | null | undefined>,
  entry: NotifyEntry,
): Promise<void> {
  const actorId = req.user?.id ?? null;
  const recipients = [...new Set(recipientIds.filter((id): id is string => !!id))].filter(
    (id) => id !== actorId,
  );
  if (recipients.length === 0) return;

  try {
    await prisma.notification.createMany({
      data: recipients.map((userId) => ({
        userId,
        actorId,
        kind: entry.kind,
        title: entry.title,
        body: entry.body ?? null,
        link: entry.link ?? null,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
      })),
    });
  } catch (err) {
    // Never fail the request that caused it — but do not hide the failure.
    console.error('Failed to write notifications:', err);
  }
}
