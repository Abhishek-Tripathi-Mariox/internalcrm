import type { UserDto } from '../../../types/src/index';
import { roleLabel } from '../../../utils/src/index';

/**
 * How a person reads in an allocation dropdown: name, then their designation,
 * then a marker if they are the project's own lead.
 *
 * Designation is what the org actually calls the job ("Project Manager", "QA
 * Engineer"), which is what someone allocating hours is choosing between. The
 * role only stands in when no designation has been set.
 */
export function memberOptionLabel(user: UserDto, projectLeadId?: string): string {
  const designation = user.title?.trim() || roleLabel(user.role);
  const label = `${user.name} — ${designation}`;
  return user.id === projectLeadId ? `${label} · project lead` : label;
}
