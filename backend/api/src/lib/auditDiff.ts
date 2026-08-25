/**
 * Field-level diff of an audit entry's sanitized old/new JSON payloads.
 *
 * Shared by the project activity feed and the per-task history so both read a
 * change the same way — two implementations would drift on what counts as a
 * change (an empty string against null being the usual disagreement).
 */
export function diffAuditValues(
  oldValue: string | null,
  newValue: string | null,
): Array<{ field: string; from: string | null; to: string | null }> {
  const parse = (raw: string | null): Record<string, unknown> => {
    if (!raw) return {};
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  };
  const o = parse(oldValue);
  const n = parse(newValue);
  const fmt = (v: unknown): string | null =>
    v === null || v === undefined || v === '' ? null : String(v);
  const out: Array<{ field: string; from: string | null; to: string | null }> = [];
  for (const key of new Set([...Object.keys(o), ...Object.keys(n)])) {
    const from = fmt(o[key]);
    const to = fmt(n[key]);
    if (from !== to) out.push({ field: key, from, to });
  }
  return out;
}
