/**
 * One-off, additive: gives existing projects a real breakdown behind their
 * `usedHours`. Only touches projects that have no time logs at all, and only
 * uses past dates on which the person has no workday yet — nothing existing is
 * modified or deleted. New databases get this from the seed instead.
 */
import { prisma } from './lib/prisma';
import { DEFAULT_TARGET_HOURS } from './lib/workdayPolicy';

const DAY = 86400000;
const MAX_DAY_HOURS = 8;
const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (daysAgo: number) => {
  const d = new Date(Date.now() - daysAgo * DAY);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const projects = await prisma.project.findMany({
    select: {
      id: true,
      name: true,
      usedHours: true,
      managerId: true,
      tasks: { select: { id: true, title: true, assigneeId: true } },
      assignments: { select: { userId: true } },
      milestones: { select: { allocations: { select: { userId: true } } } },
      _count: { select: { timeLogs: true } },
    },
  });

  // Days that already hold a workday are left completely alone.
  const existing = await prisma.workday.findMany({ select: { userId: true, date: true } });
  const taken = new Set(existing.map((w) => `${w.userId}|${w.date}`));
  const dayLoad = new Map<string, number>();

  const bookings: Array<{
    userId: string;
    date: string;
    hours: number;
    taskId: string | null;
    projectId: string;
    description: string;
  }> = [];

  for (const p of projects) {
    if (p._count.timeLogs > 0) {
      console.log(`  skip  ${p.name} — already has ${p._count.timeLogs} time logs`);
      continue;
    }
    if (p.usedHours <= 0) {
      console.log(`  skip  ${p.name} — no used hours to explain`);
      continue;
    }

    const slots = p.tasks
      .filter((t) => t.assigneeId)
      .map((t) => ({ userId: t.assigneeId!, taskId: t.id as string | null, label: t.title }));

    // Everyone on the project also gets a project-level slot, so the hours
    // spread across the real team instead of piling onto whoever happens to
    // hold the one task.
    const members = new Set([
      ...p.assignments.map((a) => a.userId),
      ...p.milestones.flatMap((m) => m.allocations.map((a) => a.userId)),
    ]);
    // Nothing and nobody on the project — the manager carries it.
    if (members.size === 0 && slots.length === 0 && p.managerId) members.add(p.managerId);
    for (const userId of members) {
      slots.push({ userId, taskId: null, label: `${p.name} — project work` });
    }

    if (slots.length === 0) {
      console.log(`  skip  ${p.name} — nobody assigned to book hours to`);
      continue;
    }

    let remaining = p.usedHours;
    let i = 0;
    while (remaining > 0.01) {
      const slot = slots[i % slots.length];
      const chunk = Math.min(remaining, [4, 2.5, 3, 1.5][i % 4]);
      let daysAgo = 1 + Math.floor(i / slots.length);
      let key = `${slot.userId}|${dayKey(daysAgo)}`;
      while (taken.has(key) || (dayLoad.get(key) ?? 0) + chunk > MAX_DAY_HOURS) {
        daysAgo++;
        key = `${slot.userId}|${dayKey(daysAgo)}`;
      }
      dayLoad.set(key, (dayLoad.get(key) ?? 0) + chunk);
      bookings.push({
        userId: slot.userId,
        date: dayKey(daysAgo),
        hours: chunk,
        taskId: slot.taskId,
        projectId: p.id,
        description: slot.label,
      });
      remaining -= chunk;
      i++;
    }
    console.log(`  book  ${p.name} — ${p.usedHours}h over ${slots.length} slot(s)`);
  }

  const byDay = new Map<string, typeof bookings>();
  for (const b of bookings) {
    const key = `${b.userId}|${b.date}`;
    byDay.set(key, [...(byDay.get(key) ?? []), b]);
  }

  console.log(`\n${bookings.length} time logs across ${byDay.size} workdays.`);
  if (dryRun) {
    console.log('Dry run — nothing written.');
    return;
  }

  const createdWorkdayIds: string[] = [];
  for (const [key, entries] of byDay) {
    const [userId, date] = key.split('|');
    const hours = entries.reduce((s, e) => s + e.hours, 0);
    const started = new Date(`${date}T09:30:00`);
    const workday = await prisma.workday.create({
      data: {
        userId,
        date,
        status: 'ENDED',
        startedAt: started,
        endedAt: new Date(started.getTime() + hours * 3600 * 1000),
        workedSeconds: Math.round(hours * 3600),
        targetHours: DEFAULT_TARGET_HOURS,
      },
    });
    for (const e of entries) {
      await prisma.timeLog.create({
        data: {
          workdayId: workday.id,
          userId,
          taskId: e.taskId,
          projectId: e.projectId,
          hours: e.hours,
          description: e.description,
          date,
        },
      });
    }
    createdWorkdayIds.push(workday.id);
  }
  // Written so the whole run can be undone precisely, touching nothing else.
  const out = process.env.BACKFILL_IDS_FILE;
  if (out) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(out, createdWorkdayIds.join('\n'));
    console.log(`Created workday ids written to ${out}`);
  }
  console.log(`Done — ${createdWorkdayIds.length} workdays, ${bookings.length} time logs.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
