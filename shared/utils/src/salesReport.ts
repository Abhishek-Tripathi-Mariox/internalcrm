/**
 * The daily sales report, as the block of text that gets pasted into a chat.
 *
 * Plain text on purpose: this is written to be sent, and a table or a PDF is
 * not something anyone forwards on WhatsApp at 7pm. The shape below — who did
 * what, then the counts — is the report a sales head reads out, so it is what
 * gets generated rather than a generic export.
 */

/** One lead in the report, already labelled by the caller. */
export interface SalesReportRow {
  name: string;
  company: string | null;
  /** Display label, not the stored key. */
  status: string;
  /** Display label, not the stored key. */
  source: string;
  requirement: string | null;
  note: string | null;
  ownerName: string;
  priority: string;
  nextFollowUp: string | null;
  /** Terminal leads are done with; they do not need chasing tomorrow. */
  open: boolean;
}

const RULE = '━'.repeat(25);

/** CRITICAL first: which of the day's leads to chase, in what order. */
const PRIORITY_RANK: Record<string, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

/**
 * Pads to the widest label in its own group.
 *
 * Counted in code points, not `.length`: an emoji is two UTF-16 units, so
 * `String.length` pads the lines with emoji two characters short and the
 * column comes out ragged in exactly the places it is most visible.
 */
function padTo(text: string, width: number): string {
  const size = [...text].length;
  return size >= width ? text : text + ' '.repeat(width - size);
}

function widest(labels: string[]): number {
  return labels.reduce((w, l) => Math.max(w, [...l].length), 0);
}

/** Counts by label, biggest first, ties broken alphabetically so it is stable. */
function tally(values: string[]): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** "26 Aug 2026" — how the heading reads, not an ISO stamp. */
export function reportDateLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  return `${d} ${months[m - 1]} ${y}`;
}

export function buildSalesReport(date: string, rows: SalesReportRow[]): string {
  const lines: string[] = [];
  lines.push(`📅 DAILY SALES REPORT – ${reportDateLabel(date)}`);
  lines.push(RULE);

  if (rows.length === 0) {
    lines.push('');
    lines.push('No lead activity was logged on this day.');
    return lines.join('\n');
  }

  // Grouped by owner, busiest first — the person who did the most reads first.
  const byOwner = new Map<string, SalesReportRow[]>();
  for (const r of rows) {
    const list = byOwner.get(r.ownerName) ?? [];
    list.push(r);
    byOwner.set(r.ownerName, list);
  }
  const owners = [...byOwner.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );

  for (const [ownerName, leads] of owners) {
    lines.push('');
    lines.push(`👤 ${ownerName}  (${leads.length} lead${leads.length === 1 ? '' : 's'})`);
    for (const l of leads) {
      lines.push(`• ${l.name}${l.company ? ` — ${l.company}` : ''}`);
      lines.push(`   📌 Status      : ${l.status}`);
      lines.push(`   🌐 Source      : ${l.source}`);
      lines.push(`   💼 Requirement : ${l.requirement?.trim() || '—'}`);
      lines.push(`   📝 Note        : ${l.note?.trim() || '—'}`);
    }
  }

  lines.push('');
  lines.push(RULE);
  lines.push('📊 REPORT SUMMARY');
  lines.push(RULE);
  lines.push(`📞 Total Leads: ${rows.length}`);

  lines.push('');
  lines.push('👨‍💼 Lead Distribution');
  const ownerWidth = widest(owners.map(([name]) => name));
  for (const [ownerName, leads] of owners) {
    const pct = Math.round((leads.length / rows.length) * 100);
    lines.push(`• ${padTo(ownerName, ownerWidth)} : ${leads.length}  (${pct}%)`);
  }

  const statuses = tally(rows.map((r) => r.status));
  lines.push('');
  lines.push('📌 Status Breakdown');
  const statusWidth = widest(statuses.map((s) => s.label));
  for (const s of statuses) {
    lines.push(`📌 ${padTo(s.label, statusWidth)} : ${s.count}`);
  }

  const sources = tally(rows.map((r) => r.source));
  lines.push('');
  lines.push('🌐 Lead Sources');
  const sourceWidth = widest(sources.map((s) => s.label));
  for (const s of sources) {
    lines.push(`• ${padTo(s.label, sourceWidth)} : ${s.count}`);
  }

  // Only the ones still live: a won or lost deal is not a follow-up.
  const followUps = rows
    .filter((r) => r.open)
    .sort(
      (a, b) =>
        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
        (a.nextFollowUp ?? '9999').localeCompare(b.nextFollowUp ?? '9999') ||
        a.name.localeCompare(b.name),
    );
  lines.push('');
  lines.push('🎯 Priority Follow-ups');
  if (followUps.length === 0) {
    lines.push('• None — every lead touched today is closed.');
  } else {
    for (const f of followUps) lines.push(`• ${f.name} — ${f.ownerName}`);
  }

  return lines.join('\n');
}
