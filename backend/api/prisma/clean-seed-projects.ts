/**
 * Removes the projects the seed created, and everything filed under them.
 *
 * The seed's six demo projects carry milestones, tasks, change requests,
 * documents and booked hours. Deleting the project row alone would not clear
 * them: tasks and time logs hold a *nullable* project id, so the database
 * empties the column and leaves them behind — tasks with no project, hours on
 * somebody's timesheet with nothing to explain them. Everything is removed
 * here explicitly instead.
 *
 * Identified by code AND name together, exactly as the seed writes them. The
 * API hands out codes in the same PRJ-YYYY-NNN format, so a code alone could
 * match a project somebody created by hand.
 *
 *   npx tsx prisma/clean-seed-projects.ts            # show what would go
 *   npx tsx prisma/clean-seed-projects.ts --yes      # actually delete
 *   npx tsx prisma/clean-seed-projects.ts --yes --with-time-logs
 *
 * Booked hours are somebody's recorded day, so a project that has any is
 * listed and skipped unless --with-time-logs says otherwise. That is the same
 * rule the app applies when the CEO deletes a project from the UI.
 */
import { prisma } from '../src/lib/prisma';

/** The seed's own list — (code, name) must both match to count as seeded. */
const SEEDED: Array<{ code: string; name: string }> = [
  { code: 'PRJ-2026-001', name: 'Website Revamp' },
  { code: 'PRJ-2026-002', name: 'Nova Data Migration' },
  { code: 'PRJ-2026-003', name: 'Q3 Sales Pipeline' },
  { code: 'PRJ-2026-004', name: 'Onboarding Portal' },
  { code: 'PRJ-2026-005', name: 'CRM Consolidation' },
  { code: 'PRJ-2026-006', name: 'Brand Refresh' },
];

const apply = process.argv.includes('--yes');
const withTimeLogs = process.argv.includes('--with-time-logs');

async function main(): Promise<void> {
  const projects = await prisma.project.findMany({
    where: { OR: SEEDED.map((p) => ({ code: p.code, name: p.name })) },
    include: {
      tasks: { select: { id: true } },
      _count: {
        select: { milestones: true, changeRequests: true, documents: true, assignments: true },
      },
    },
  });

  if (projects.length === 0) {
    console.log('Nothing to do — none of the seeded projects are in this database.');
    return;
  }

  let deleted = 0;
  let skipped = 0;

  for (const p of projects) {
    const taskIds = p.tasks.map((t) => t.id);
    const timeLogs = await prisma.timeLog.count({
      where: {
        OR: [
          { projectId: p.id },
          ...(taskIds.length > 0 ? [{ taskId: { in: taskIds } }] : []),
        ],
      },
    });

    const parts = [
      `${taskIds.length} task(s)`,
      `${p._count.milestones} milestone(s)`,
      `${p._count.changeRequests} change request(s)`,
      `${p._count.documents} document(s)`,
      `${p._count.assignments} assignment(s)`,
      `${timeLogs} time log(s)`,
    ].join(', ');
    console.log(`\n${p.code ?? '(no code)'} — ${p.name}`);
    console.log(`  ${parts}`);

    if (timeLogs > 0 && !withTimeLogs) {
      console.log('  SKIPPED — hours are booked against it. Re-run with --with-time-logs.');
      skipped++;
      continue;
    }

    if (!apply) {
      console.log('  would be deleted (dry run — pass --yes to apply)');
      continue;
    }

    // One transaction per project: a half-deleted project is worse than an
    // untouched one. Order matters only for the rows the database will not
    // cascade — tasks and time logs, whose project link is nullable.
    await prisma.$transaction([
      prisma.timeLog.deleteMany({
        where: {
          OR: [
            { projectId: p.id },
            ...(taskIds.length > 0 ? [{ taskId: { in: taskIds } }] : []),
          ],
        },
      }),
      prisma.task.deleteMany({ where: { projectId: p.id } }),
      // Milestones, change requests, documents and assignments cascade with
      // the project itself.
      prisma.project.delete({ where: { id: p.id } }),
    ]);
    console.log('  deleted');
    deleted++;
  }

  console.log('');
  if (!apply) {
    console.log(
      `Dry run: ${projects.length - skipped} project(s) would be deleted, ${skipped} skipped. Pass --yes to apply.`,
    );
  } else {
    console.log(`Deleted ${deleted} project(s), skipped ${skipped}.`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
