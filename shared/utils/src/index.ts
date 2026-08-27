// Small helpers shared by all portals. Keep this dependency-free.

import type { Role, TaskStatus, UserStatus } from '../../types/src/index';

/**
 * Whether someone works the sales pipeline rather than project hours.
 *
 * Keyed on the department name, which is what every other sales gate in the
 * portals already uses — kept in one place so those gates cannot drift apart.
 * A renamed department would need this updated with them.
 */
export function isSalesDepartment(
  user: { department?: { name: string } | null } | null | undefined,
): boolean {
  return user?.department?.name === 'Sales';
}

/**
 * "Beta Launch · 120h" — a milestone always carries the hours it was given.
 *
 * A milestone name on its own says where a task sits but not how much room it
 * has, which is the number people are actually asking about.
 */
export function milestoneLabel(
  name: string | null | undefined,
  hours: number | null | undefined,
): string {
  if (!name) return '';
  return hours && hours > 0 ? `${name} · ${hours}h` : name;
}

export function roleLabel(role: Role): string {
  switch (role) {
    case 'SUPER_ADMIN':
      return 'Super Admin';
    case 'MANAGER':
      return 'Manager';
    case 'TEAM_LEAD':
      return 'Team Lead';
    case 'EMPLOYEE':
      return 'Employee';
  }
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

export function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1]?.[0] ?? '' : '';
  return (first + last).toUpperCase();
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** "IN_PROGRESS" → "In progress"; a custom value is shown as typed. */
export function taskStatusLabel(status: string): string {
  switch (status) {
    case 'TODO':
      return 'To do';
    case 'IN_PROGRESS':
      return 'In progress';
    case 'REVIEW':
      return 'Review';
    case 'QA':
      return 'QA';
    case 'DONE':
      return 'Done';
    case 'BUG':
      return 'Bug';
    default:
      // Team-added statuses are stored exactly as they were typed.
      return status;
  }
}

/** "CRITICAL" → "Critical"; a custom value is shown as typed. */
export function priorityLabel(priority: string): string {
  if (!/^[A-Z][A-Z_]*$/.test(priority)) return priority;
  return priority
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function userStatusLabel(status: UserStatus): string {
  return status === 'ACTIVE' ? 'Active' : 'Inactive';
}

/** "Today, 10:15 AM" / "Yesterday, 11:30 PM" / "Aug 20, 9:00 AM". */
export function formatRelativeDateTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(d) - startOfDay(now)) / 86400000);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day =
    dayDiff === 0
      ? 'Today'
      : dayDiff === -1
        ? 'Yesterday'
        : dayDiff === 1
          ? 'Tomorrow'
          : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${day}, ${time}`;
}

/**
 * Hours for display: whole numbers stay clean, fractions keep at most two
 * decimals with no trailing zeros. 164 → "164", 164.5 → "164.5", 164.25 → "164.25".
 */
export function formatHours(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? rounded.toLocaleString() : String(rounded);
}

/** ₹ with Indian digit grouping, e.g. ₹4,50,000. */
export function formatINR(n: number): string {
  return '₹' + n.toLocaleString('en-IN');
}

/** Compact ₹ for big totals, e.g. ₹100.5L / ₹2.1Cr. */
export function formatINRCompact(n: number): string {
  if (n >= 1e7) return '₹' + (n / 1e7).toFixed(n % 1e7 === 0 ? 0 : 1) + 'Cr';
  if (n >= 1e5) return '₹' + (n / 1e5).toFixed(n % 1e5 === 0 ? 0 : 1) + 'L';
  return formatINR(n);
}

// ---- CSV export ----

/**
 * One value, safe to sit in a CSV cell.
 *
 * Two separate hazards, both real: a comma, quote or newline breaks the row
 * apart, and a leading `=`, `+`, `-` or `@` makes Excel treat the text as a
 * formula — so a lead whose name someone typed as "=cmd|..." becomes an
 * instruction the moment the file is opened. The apostrophe prefix is what
 * spreadsheets read as "this is text".
 */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV text back into rows of cells.
 *
 * Hand-written rather than split(',') because the files this reads are the
 * ones we hand out: a requirement containing a comma, a quoted note spanning
 * two lines, a doubled quote inside a quoted cell. Splitting on commas turns
 * every one of those into a row with the wrong number of columns, silently.
 *
 * Blank lines are dropped; a trailing newline does not become an empty row.
 */
export function parseCsv(text: string): string[][] {
  // Excel writes a BOM; left in place it becomes part of the first header.
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        // A doubled quote inside a quoted cell is one literal quote.
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      // CRLF is one break, not two.
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}

export interface CsvColumn<T> {
  /** Header text, exactly as it should read in the sheet. */
  header: string;
  value: (row: T) => unknown;
}

/** Rows and columns to CSV text, headers first. */
export function toCsv<T>(rows: T[], columns: Array<CsvColumn<T>>): string {
  const lines = [columns.map((c) => csvCell(c.header)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((c) => csvCell(c.value(row))).join(','));
  }
  // CRLF: what every spreadsheet expects, and what Excel needs on Windows.
  return lines.join('\r\n');
}

/**
 * Hands the file to the browser.
 *
 * The BOM is not decoration — without it Excel reads the file as the local
 * codepage, and every name with an accent or a rupee sign arrives mangled.
 */
export function downloadCsv(filename: string, csv: string): void {
  downloadText(
    filename.endsWith('.csv') ? filename : `${filename}.csv`,
    // The BOM belongs to the spreadsheet case only.
    '﻿' + csv,
    'text/csv',
  );
}

/** Hands any text file to the browser, named exactly as asked. */
export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8;` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on the next tick: doing it synchronously can cancel the download
  // in some browsers before it has read the blob.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** `leads-2026-08-27.csv` — a name that sorts and says when it was taken. */
export function stampedFilename(prefix: string, at = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}.csv`;
}

export * from './salesReport';
