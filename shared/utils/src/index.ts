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
