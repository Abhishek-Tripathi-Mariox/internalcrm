/**
 * How long a working day is.
 *
 * Two numbers, because the day answers two different questions. The hours of
 * actual work are what a person books against projects and tasks; the break
 * is time at work that nobody books. The timer stops for a break, so a day
 * measured on the timer alone would never reach a target that includes one —
 * progress against the target is read start-to-end instead.
 */

/** The working part of a day — the hours expected on the timer and booked. */
export const WORK_HOURS = 8;

/** The break the day makes room for, on top of those hours. */
export const BREAK_ALLOWANCE_HOURS = 1;

/**
 * The whole day: work plus break. This is what a workday's `targetHours`
 * holds, and what "Daily target" means on every screen.
 *
 * Stored on each workday rather than read from here at display time, so a
 * day that was worked under a different policy still reads against the one
 * it was actually worked under.
 */
export const DEFAULT_TARGET_HOURS = WORK_HOURS + BREAK_ALLOWANCE_HOURS;

/**
 * The most a day's report may add up to.
 *
 * The same eight hours the day is built around — the ninth is the break, and
 * nobody books a break. The tracked timer is deliberately not the cap:
 * forgetting to start it in the morning must not make the day's work
 * unreportable. Where timer and report disagree, both numbers are kept and
 * shown side by side, so a supervisor can ask about the gap.
 */
export const MAX_REPORTED_HOURS = WORK_HOURS;

/**
 * The part of a day's target that is expected to be booked.
 *
 * Utilisation compares booked hours against capacity, and the break is not
 * capacity — counting it would make a full day read as 89% used.
 */
export function bookableHours(targetHours: number): number {
  return Math.max(0, targetHours - BREAK_ALLOWANCE_HOURS);
}
