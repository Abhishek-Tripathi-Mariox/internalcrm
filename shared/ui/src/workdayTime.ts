import { serverNow } from './serverClock';

/** The two moments every workday view has: when it began, and when it ended. */
export interface WorkdaySpan {
  startedAt: string;
  /** Null while the day is still running. */
  endedAt: string | null;
}

/**
 * Seconds spent at work — start to end, breaks included.
 *
 * The daily target counts the break: nine hours at work, one of them off the
 * clock. The timer stops the moment somebody takes a break, so a day measured
 * on the timer alone could never reach that target. Progress is read from the
 * wall clock instead, which is also what the day's timeline strip draws.
 */
export function atWorkSeconds(w: WorkdaySpan, now: number = serverNow()): number {
  const start = new Date(w.startedAt).getTime();
  const end = w.endedAt ? new Date(w.endedAt).getTime() : now;
  return Math.max(0, Math.floor((end - start) / 1000));
}

/**
 * Break time so far today, the open break included.
 *
 * A break that is still running carries the seconds the server counted when
 * it answered, which stops moving the moment the response lands. Read from
 * its start instead, so the figure keeps up with the clock beside it.
 */
export function breakSeconds(
  pauses: Array<{ startedAt: string; endedAt: string | null; seconds: number }>,
  now: number = serverNow(),
): number {
  return pauses.reduce(
    (total, p) =>
      total +
      (p.endedAt
        ? p.seconds
        : Math.max(0, Math.floor((now - new Date(p.startedAt).getTime()) / 1000))),
    0,
  );
}

/** Where a day stands against its target, as a percentage capped at 100. */
export function targetPct(atWork: number, targetHours: number): number {
  if (!targetHours) return 0;
  return Math.min(100, Math.round((atWork / 3600 / targetHours) * 100));
}
