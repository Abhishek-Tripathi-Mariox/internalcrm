import type { MemberOverviewDto, WorkdayStatus } from '../../../../shared/types/src/index';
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

/**
 * Who someone is, plus what they are doing right now.
 *
 * Shared by the manager route and the team-lead one so both views say the same
 * thing — the only difference between them is who is allowed to ask, which is
 * settled by the caller before this runs.
 */
export async function buildMemberOverview(
  target: MemberRecord,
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
  ] = await Promise.all([
    prisma.workday.findUnique({
      where: { userId_date: { userId: target.id, date: today } },
      select: {
        status: true,
        startedAt: true,
        workedSeconds: true,
        lastStartedAt: true,
        targetHours: true,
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
    today: workday
      ? {
          status: workday.status as WorkdayStatus,
          startedAt: workday.startedAt.toISOString(),
          workedSeconds: worked,
          targetHours: workday.targetHours,
          bookedHours: bookedToday._sum.hours ?? 0,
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
