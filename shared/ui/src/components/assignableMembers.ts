import type { TeamMemberDto, UserDto } from '../../../types/src/index';
import { api } from '../api';

/**
 * The people the signed-in user may hand a lead or a follow-up to.
 *
 * Managers and the CEO pick from the staff directory. A team lead cannot open
 * that door — it answers 403 — so their names come from their own team, which
 * is exactly the reach the server allows them. Asking the wrong door was why
 * the dropdown came back empty and left them able to pick only themselves.
 *
 * `mustInclude` keeps whoever is already selected in the list: a lead can be
 * visible to a team lead through a follow-up assigned to their team while its
 * owner sits outside it, and an option that is missing reads as a blank box
 * rather than as the person who is actually on it.
 */
export async function loadAssignableMembers(
  user: { id: string; name: string; role: string } | null,
  mustInclude: Array<{ id: string; name: string } | null | undefined> = [],
): Promise<UserDto[]> {
  const extras = mustInclude.filter((m): m is { id: string; name: string } => !!m);
  const asUser = (m: { id: string; name: string; title?: string | null }) =>
    ({ id: m.id, name: m.name, title: m.title ?? null }) as UserDto;

  let people: UserDto[] = [];
  try {
    if (user?.role === 'TEAM_LEAD') {
      const res = await api.get<{ items: TeamMemberDto[] }>('/my/team');
      // Themselves first: the common case is work they are keeping.
      people = [asUser(user), ...res.items.map(asUser)];
    } else if (user?.role === 'EMPLOYEE') {
      people = [asUser(user)];
    } else {
      const res = await api.get<{ items: UserDto[] }>('/employees?page=1&pageSize=100');
      people = res.items;
    }
  } catch {
    people = user ? [asUser(user)] : [];
  }

  const byId = new Map(people.map((p) => [p.id, p]));
  for (const m of extras) if (!byId.has(m.id)) byId.set(m.id, asUser(m));
  return [...byId.values()];
}
