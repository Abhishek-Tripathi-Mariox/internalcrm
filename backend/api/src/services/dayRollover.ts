import { prisma } from '../lib/prisma';
import { DEFAULT_TARGET_HOURS } from '../lib/workdayPolicy';
import { notifySystem } from './notify';

/** What the record says when nobody ended their own day. */
export const AUTO_END_REASON =
  'Work ended by the system at midnight — the day was left running and never ended.';

const pad = (n: number) => String(n).padStart(2, '0');

/** The server-local calendar day, in the same YYYY-MM-DD form a workday uses. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Midnight at the end of the given YYYY-MM-DD, server-local. */
function endOfDay(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0);
}

/**
 * Closes every workday that outlived the day it belongs to.
 *
 * People forget to press end. A timer left running does not just look untidy:
 * it keeps counting, so tomorrow it reads as a twenty-hour day and the whole
 * attendance view goes with it. At midnight the day is closed for them.
 *
 * The clock is stopped at that day's own midnight, not at the moment this
 * runs — the timer really was running until the day ended, and crediting it
 * past there would invent hours in a day that is already over. Nothing is
 * booked against those hours, because nobody filed a report; the day then
 * reads worked-but-not-booked, which is exactly the gap a supervisor should
 * be able to ask about rather than one the system quietly papers over.
 *
 * Swept rather than fired exactly at midnight: a server that was asleep or
 * restarting at 00:00 would miss a one-shot timer, and the day would stay
 * open for good. Anything still open from a past day is closed on the next
 * pass, whenever that is.
 */
export async function closeStaleWorkdays(now = new Date()): Promise<number> {
  const today = dayKey(now);
  const stale = await prisma.workday.findMany({
    where: { date: { lt: today }, status: { not: 'ENDED' } },
    select: {
      id: true,
      userId: true,
      date: true,
      workedSeconds: true,
      lastStartedAt: true,
    },
  });
  if (stale.length === 0) return 0;

  for (const w of stale) {
    const closedAt = endOfDay(w.date);
    // Fold the open run segment in, bounded by the day it belongs to. A day
    // that was paused has no open segment and keeps what it had.
    const worked = w.lastStartedAt
      ? w.workedSeconds +
        Math.max(0, Math.floor((closedAt.getTime() - w.lastStartedAt.getTime()) / 1000))
      : w.workedSeconds;

    // A break left running is closed at the same midnight, so no day carries
    // a break with no end on it.
    const openPause = await prisma.workdayPause.findFirst({
      where: { workdayId: w.id, endedAt: null },
      orderBy: { startedAt: 'desc' },
    });
    if (openPause) {
      await prisma.workdayPause.update({
        where: { id: openPause.id },
        data: {
          endedAt: closedAt,
          seconds: Math.max(
            0,
            Math.floor((closedAt.getTime() - openPause.startedAt.getTime()) / 1000),
          ),
        },
      });
    }

    await prisma.workday.update({
      where: { id: w.id },
      data: {
        status: 'ENDED',
        lastStartedAt: null,
        workedSeconds: worked,
        endedAt: closedAt,
        autoEndReason: AUTO_END_REASON,
      },
    });
  }

  // Told, not just recorded: someone who finds out through a wrong hours
  // figure a week later cannot correct anything.
  await notifySystem(
    stale.map((w) => w.userId),
    {
      kind: 'WORKDAY_AUTO_ENDED',
      title: 'Your workday was ended by the system',
      body: `You did not end ${stale.length === 1 ? stale[0].date : 'a past day'}, so it was closed at midnight. Nothing was booked against those hours — file the day from your work record if it is still needed.`,
      link: '/my-work',
      entityType: 'Workday',
    },
  );

  console.log(`Closed ${stale.length} workday(s) left open past midnight.`);
  return stale.length;
}

/**
 * Brings today's open workdays onto the current daily target.
 *
 * A workday stores its target so that a finished day keeps reading against
 * the rule it was worked under. A day still running is not finished: when the
 * rule changes mid-day — a deploy lands at noon — the people already at work
 * would otherwise carry the old target to the end of the day, and their card
 * would say one thing ("incl. 1h break") while measuring another.
 *
 * Ended days are left exactly as they are.
 */
export async function alignOpenWorkdayTargets(now = new Date()): Promise<number> {
  const { count } = await prisma.workday.updateMany({
    where: {
      date: dayKey(now),
      status: { not: 'ENDED' },
      targetHours: { not: DEFAULT_TARGET_HOURS },
    },
    data: { targetHours: DEFAULT_TARGET_HOURS },
  });
  if (count > 0) {
    console.log(`Moved ${count} open workday(s) onto the ${DEFAULT_TARGET_HOURS}h target.`);
  }
  return count;
}

/** Every minute, so the sweep lands within a minute of midnight. */
const SWEEP_MS = 60_000;

/**
 * Starts the sweep, and runs one immediately: a server that was down over
 * midnight has days waiting the moment it comes back.
 */
export function startDayRollover(): void {
  const run = () => {
    // Yesterday's days are closed first, so only today's are realigned.
    void closeStaleWorkdays()
      .then(() => alignOpenWorkdayTargets())
      .catch((err) => {
        // A failed sweep must not take the process with it — the next pass
        // is a minute away.
        console.error('Workday rollover sweep failed:', err);
      });
  };
  run();
  setInterval(run, SWEEP_MS).unref();
}
