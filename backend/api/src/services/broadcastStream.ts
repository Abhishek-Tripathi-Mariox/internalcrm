import type { Response } from 'express';

/**
 * Open SSE connections, by user id.
 *
 * A blocking announcement that arrives up to a poll-interval late is not
 * blocking anything — so recipients hold an open stream and the server pushes
 * the moment one is sent. Polling stays as the fallback for a dropped
 * connection; this is the fast path, not the only path.
 *
 * In-memory on purpose: it holds live sockets, which cannot outlive the
 * process anyway. A second API instance would need a shared bus (Redis
 * pub/sub) — until then the client's poll covers the gap.
 */
const streams = new Map<string, Set<Response>>();

/** Proxies buffer by default; these headers plus flushing keep it flowing. */
export function openStream(userId: string, res: Response): () => void {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(': connected\n\n');

  const set = streams.get(userId) ?? new Set<Response>();
  set.add(res);
  streams.set(userId, set);

  return () => {
    const live = streams.get(userId);
    if (!live) return;
    live.delete(res);
    if (live.size === 0) streams.delete(userId);
  };
}

/** Nudges the listed users to re-read. The event carries no payload — the
 *  client re-fetches, so nothing sensitive travels on the stream. */
export function pushTo(userIds: string[], event: string): void {
  for (const id of new Set(userIds)) {
    const set = streams.get(id);
    if (!set) continue;
    for (const res of set) {
      try {
        res.write(`event: ${event}\ndata: {}\n\n`);
      } catch {
        // A dead socket is cleaned up by its own close handler.
      }
    }
  }
}

/** Keeps intermediaries from closing an idle connection. */
export function heartbeat(): void {
  for (const set of streams.values()) {
    for (const res of set) {
      try {
        res.write(': ping\n\n');
      } catch {
        /* ignore */
      }
    }
  }
}

setInterval(heartbeat, 25_000).unref();
