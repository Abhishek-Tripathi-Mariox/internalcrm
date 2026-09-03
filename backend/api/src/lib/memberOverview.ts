import type {
  MemberOverviewDto,
  OrgNodeDto,
  Role,
  UserStatus,
  WorkdayStatus,
} from '../../../../shared/types/src/index';
import { toUserDto } from './dto';
import { prisma } from './prisma';

const pad = (v: number) => String(v).padStart(2, '0');
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function monthStartKey(offset = 0): string {
  const n = new Date();
  return keyOf(new Date(n.getFullYear(), n.getMonth() - offset, 1));
}

export const memberInclude = {
  department: { select: { id: true, name: true } },
  teamLeadLinks: { include: { lead: { select: { id: true, name: true } } } },
  manager: { select: { id: true, name: true } },
} as const;

type MemberRecord = Parameters<typeof toUserDto>[0] & { id: string };

const orgSelect = {
  id: true,
  name: true,
  title: true,
  role: true,
  status: true,
} as const;

interface OrgRow {
  id: string;
  name: string;
  title: string | null;
  role: string;
  status: string;
}

const toOrgNode = (u: OrgRow, members: OrgNodeDto[] = []): OrgNodeDto => ({
  id: u.id,
  name: u.name,
  title: u.title,
  role: u.role as Role,
  status: u.status as UserStatus,
  members,
});

/**
 * The reporting line around one person.
 *
 * Which way it is read depends on where they sit, so the query does too: a
 * manager's team is their leads *with each lead's own people under them* —
 * that nesting is the whole point, since a flat list of twenty names says
 * nothing about who actually works with whom. A lead's team is their members.
 * An employee has none, and their line runs upwards instead.
 */
async function buildHierarchy(target: MemberRecord & { role: string }): Promise<{
  reportsTo: OrgNodeDto[];
  team: OrgNodeDto[];
}> {
  const reportsTo: OrgNodeDto[] = [];
  let team: OrgNodeDto[] = [];

  if (target.role === 'MANAGER') {
    const leads = await prisma.user.findMany({
      where: { managerId: target.id },
      select: {
        ...orgSelect,
        teamMemberLinks: { include: { member: { select: orgSelect } } },
      },
      orderBy: { name: 'asc' },
    });
    team = leads.map((l) =>
      toOrgNode(
        l,
        l.teamMemberLinks
          .map((link) => toOrgNode(link.member))
          .sort((a, b) => a.name.localeCompare(b.name)),
      ),
    );
  } else if (target.role === 'TEAM_LEAD') {
    const links = await prisma.teamMembership.findMany({
      where: { leadId: target.id },
      include: { member: { select: orgSelect } },
    });
    team = links
      .map((link) => toOrgNode(link.member))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // Upwards. An employee answers to their team lead(s); the lead answers to a
  // manager, so the manager belongs on an employee's line too — read through
  // the lead rather than the employee's own `managerId`, which only leads have.
  const leadIds = (target.teamLeadLinks ?? []).map((l) => l.lead.id);
  const leads = leadIds.length
    ? await prisma.user.findMany({
        where: { id: { in: leadIds } },
        select: { ...orgSelect, manager: { select: orgSelect } },
        orderBy: { name: 'asc' },
      })
    : [];
  for (const lead of leads) reportsTo.push(toOrgNode(lead));

  const managerRow =
    target.manager
      ? await prisma.user.findUnique({ where: { id: target.manager.id }, select: orgSelect })
      : (leads.find((l) => l.manager)?.manager ?? null);
  if (managerRow && !reportsTo.some((r) => r.id === managerRow.id)) {
    reportsTo.push(toOrgNode(managerRow));
  }

  return { reportsTo, team };
}

/**
 * Who someone is, plus what they are doing right now.
 *
 * Shared by the manager route and the team-lead one so both views say the same
 * thing — the only difference between them is who is allowed to ask, which is
 * settled by the caller before this runs.
 */
export async function buildMemberOverview(
  target: MemberRecord & { role: string },
): Promise<MemberOverviewDto> {
  const now = new Date();
  const today = keyOf(now);
  const thisMonth = monthStartKey(0);
  const prevMonth = monthStartKey(1);

  const [
    workday,
    bookedToday,
    open,
    done,
    overdue,
    assignments,
    current,
    previous,
    openLeads,
    recentTasks,
    hierarchy,
  ] = await Promise.all([
    prisma.workday.findUnique({
      where: { userId_date: { userId: target.id, date: today } },
      select: {
        status: true,
        startedAt: true,
        endedAt: true,
        workedSeconds: true,
        lastStartedAt: true,
        targetHours: true,
        pauses: { orderBy: { startedAt: 'asc' as const } },
      },
    }),
    prisma.timeLog.aggregate({
      where: { userId: target.id, date: today },
      _sum: { hours: true },
    }),
    prisma.task.count({ where: { assigneeId: target.id, status: { not: 'DONE' } } }),
    prisma.task.count({ where: { assigneeId: target.id, status: 'DONE' } }),
    prisma.task.count({
      where: {
        assigneeId: target.id,
        status: { notIn: ['DONE', 'BUG'] },
        dueDate: { lt: now },
      },
    }),
    prisma.projectAssignment.findMany({
      where: { userId: target.id },
      select: { project: { select: { id: true, name: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
    prisma.timeLog.aggregate({
      where: { userId: target.id, date: { gte: thisMonth, lte: today } },
      _sum: { hours: true },
    }),
    prisma.timeLog.aggregate({
      where: { userId: target.id, date: { gte: prevMonth, lt: thisMonth } },
      _sum: { hours: true },
    }),
    prisma.lead.count({
      where: { assigneeId: target.id, stage: { notIn: ['WON', 'LOST'] } },
    }),
    prisma.task.findMany({
      where: { assigneeId: target.id },
      select: { id: true, title: true, status: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 5,
    }),
    buildHierarchy(target),
  ]);

  // A running timer has to report live seconds, or the card reads stale the
  // moment it is opened.
  const worked =
    workday?.status === 'WORKING' && workday.lastStartedAt
      ? workday.workedSeconds +
        Math.max(0, Math.floor((Date.now() - workday.lastStartedAt.getTime()) / 1000))
      : (workday?.workedSeconds ?? 0);

  return {
    user: toUserDto(target),
    hierarchy,
    today: workday
      ? {
          status: workday.status as WorkdayStatus,
          startedAt: workday.startedAt.toISOString(),
          endedAt: workday.endedAt?.toISOString() ?? null,
          workedSeconds: worked,
          targetHours: workday.targetHours,
          bookedHours: bookedToday._sum.hours ?? 0,
          pauses: workday.pauses.map((p) => ({
            startedAt: p.startedAt.toISOString(),
            endedAt: p.endedAt?.toISOString() ?? null,
            // A break still running counts the time so far, like the worked
            // figure beside it.
            seconds: p.endedAt
              ? p.seconds
              : Math.max(0, Math.floor((Date.now() - p.startedAt.getTime()) / 1000)),
          })),
        }
      : null,
    tasks: { open, done, overdue },
    projects: assignments.map((a) => ({
      id: a.project.id,
      name: a.project.name,
      status: a.project.status as MemberOverviewDto['projects'][number]['status'],
    })),
    hoursThisMonth: Math.round((current._sum.hours ?? 0) * 100) / 100,
    hoursPrevMonth: Math.round((previous._sum.hours ?? 0) * 100) / 100,
    openLeads,
    recentTasks: recentTasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      updatedAt: t.updatedAt.toISOString(),
    })),
  };
}
