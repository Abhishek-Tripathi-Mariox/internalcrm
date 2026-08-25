/**
 * The server's clock, as seen from the browser.
 *
 * Anything measured in elapsed time — a running workday timer, "how long since
 * this started" — has to agree with the machine that records it. A laptop
 * whose clock is twenty minutes fast would otherwise show twenty minutes of
 * work that never happened, and a laptop in another timezone would ask for the
 * wrong calendar day.
 *
 * Only the *offset* is kept, not the timestamp: the browser's clock still
 * advances between syncs, it is just corrected by however far it sits from the
 * server's.
 */
let offsetMs = 0;
let synced = false;

/** The server's calendar day (YYYY-MM-DD), which an offset alone cannot give:
 *  the browser would still format it in its own timezone. */
let serverDay: string | null = null;

/** Call with whatever the server said its time was, when the reply arrived. */
export function syncServerClock(serverIso: string, today?: string): void {
  const server = new Date(serverIso).getTime();
  if (!Number.isFinite(server)) return;
  offsetMs = server - Date.now();
  synced = true;
  if (today) serverDay = today;
}

/** `Date.now()` corrected to the server's clock. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/** How far the browser is from the server, in ms. Positive = browser is behind. */
export function serverOffsetMs(): number {
  return offsetMs;
}

export function isClockSynced(): boolean {
  return synced;
}

/**
 * The server's calendar day. Falls back to the browser's only before the first
 * sync, when there is nothing better to go on.
 */
export function serverToday(): string {
  if (serverDay) return serverDay;
  const d = new Date(serverNow());
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
