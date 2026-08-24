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

export interface MemberGroup {
  /** Empty when there is nothing to separate — render a flat list then. */
  label: string;
  members: UserDto[];
}

/**
 * Splits the department into the project lead's own people and everyone else,
 * so the lead's team reads first without anyone being removed from the list.
 * A project regularly borrows someone from another team, so filtering the
 * others out would block a real case.
 */
export function groupByLeadTeam(
  members: UserDto[],
  teamLeadId: string | undefined,
): MemberGroup[] {
  if (!teamLeadId) return [{ label: '', members }];
  const onTeam = (m: UserDto) =>
    m.id === teamLeadId || m.teamLeads.some((t) => t.id === teamLeadId);
  return [
    { label: "Lead's team", members: members.filter(onTeam) },
    { label: 'Others in the department', members: members.filter((m) => !onTeam(m)) },
  ].filter((g) => g.members.length > 0);
}
