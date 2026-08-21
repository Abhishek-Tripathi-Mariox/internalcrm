import type { Role, UserDto, UserStatus } from '../../../../shared/types/src/index';

interface UserRecord {
  id: string;
  name: string;
  email: string;
  role: string;
  title: string | null;
  status: string;
  phone: string | null;
  joinedAt: Date | null;
  salary: number | null;
  skills: string | null;
  notes: string | null;
  avatarUrl: string | null;
  createdAt: Date;
  department: { id: string; name: string } | null;
  /** Flattened, as carried on AuthUser. */
  teamLeads?: Array<{ id: string; name: string }>;
  /** The Prisma include shape, as loaded straight from the database. */
  teamLeadLinks?: Array<{ lead: { id: string; name: string } }>;
  manager?: { id: string; name: string } | null;
}

export function toUserDto(user: UserRecord): UserDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role as Role,
    title: user.title,
    status: user.status as UserStatus,
    phone: user.phone,
    joinedAt: user.joinedAt?.toISOString() ?? null,
    salary: user.salary,
    skills: user.skills,
    notes: user.notes,
    avatarUrl: user.avatarUrl,
    department: user.department ? { id: user.department.id, name: user.department.name } : null,
    teamLeads: user.teamLeads ?? (user.teamLeadLinks ?? []).map((t) => t.lead),
    manager: user.manager ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}
