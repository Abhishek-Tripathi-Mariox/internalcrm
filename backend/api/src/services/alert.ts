import type { Request } from 'express';
import { prisma } from '../lib/prisma';
import { pushTo } from './broadcastStream';

export interface AlertEntry {
  title: string;
  body: string;
  severity?: 'INFO' | 'WARNING' | 'CRITICAL';
  /** Portal-relative path to the thing this is about. */
  link?: string | null;
  /** Shown in the CEO's listing as who it went to. */
  audienceLabel: string;
}

/**
 * Puts something in front of someone and waits for them to say they read it.
 *
 * The same machinery as a CEO announcement — blurred screen, chime, recorded
 * acknowledgement — because the need is the same: work being handed to a
 * person is not delivered by a bell item they scroll past. What differs is
 * only the author: the app raises these on somebody's action rather than the
 * CEO writing them.
 *
 * Like the audit trail and notifications, a failure here must never break the
 * thing that caused it. The assignment stands whether or not the alert lands.
 */
export async function raiseAlert(
  req: Request,
  recipientIds: Array<string | null | undefined>,
  entry: AlertEntry,
): Promise<void> {
  const actorId = req.user?.id ?? null;
  // Nobody needs stopping to be told what they just did themselves.
  const recipients = [...new Set(recipientIds.filter((id): id is string => !!id))].filter(
    (id) => id !== actorId,
  );
  if (recipients.length === 0 || !actorId) return;

  try {
    await prisma.broadcast.create({
      data: {
        kind: 'ASSIGNMENT',
        title: entry.title,
        body: entry.body,
        severity: entry.severity ?? 'INFO',
        link: entry.link ?? null,
        audienceKind: 'PEOPLE',
        audienceLabel: entry.audienceLabel,
        createdById: actorId,
        recipients: { create: recipients.map((userId) => ({ userId })) },
      },
    });
    // Straight to whoever is online; the rest pick it up on their next poll.
    pushTo(recipients, 'broadcast');
  } catch (err) {
    console.error('Failed to raise an alert:', err);
  }
}
