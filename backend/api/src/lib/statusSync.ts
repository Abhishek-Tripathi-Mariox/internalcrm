import { prisma } from './prisma';

/**
 * Auto-status rules (manual actions still work and win until the next
 * work event; a manual ON_HOLD on the project is NEVER overridden):
 *
 * Milestone (derived from its tasks):
 *  - any task beyond To Do        → NOT_STARTED/COMPLETED → IN_PROGRESS
 *  - all tasks Done (≥1 task)     → COMPLETED
 *  - Completed but work reopened  → IN_PROGRESS
 *
 * Project (derived from milestones + tasks):
 *  - all milestones Completed (≥1) → COMPLETED
 *  - any work happening            → ACTIVE (or AT_RISK when past deadline)
 *  - Completed undone              → back to the derived state above
 */
export async function syncMilestoneStatus(
  milestoneId: string | null | undefined,
): Promise<void> {
  if (!milestoneId) return;
  const ms = await prisma.milestone.findUnique({
    where: { id: milestoneId },
    include: { tasks: { select: { status: true } } },
  });
  if (!ms) return;

  let next = ms.status;
  if (ms.tasks.length > 0 && ms.tasks.every((t) => t.status === 'DONE')) {
    next = 'COMPLETED';
  } else if (ms.tasks.some((t) => t.status !== 'TODO')) {
    if (ms.status === 'NOT_STARTED' || ms.status === 'COMPLETED') next = 'IN_PROGRESS';
  } else if (ms.tasks.length > 0 && ms.status === 'COMPLETED') {
    // Everything moved back to To Do.
    next = 'IN_PROGRESS';
  }
  if (next !== ms.status) {
    await prisma.milestone.update({ where: { id: ms.id }, data: { status: next } });
  }
}

export async function syncProjectStatus(projectId: string | null | undefined): Promise<void> {
  if (!projectId) return;
  const p = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      milestones: { select: { status: true } },
      tasks: { select: { status: true } },
    },
  });
  if (!p) return;
  // A hold is a business decision — automation never lifts it.
  if (p.status === 'ON_HOLD') return;

  const allMsDone =
    p.milestones.length > 0 && p.milestones.every((m) => m.status === 'COMPLETED');
  const anyWork =
    p.milestones.some((m) => m.status !== 'NOT_STARTED') ||
    p.tasks.some((t) => t.status !== 'TODO');
  const overdue = !!p.deadline && p.deadline.getTime() < Date.now();

  let next = p.status;
  if (allMsDone) {
    next = 'COMPLETED';
  } else if (anyWork) {
    next = overdue ? 'AT_RISK' : 'ACTIVE';
  } else if (p.status === 'COMPLETED') {
    // Completion undone before any work state exists again.
    next = 'PLANNING';
  }
  if (next !== p.status) {
    await prisma.project.update({ where: { id: p.id }, data: { status: next } });
  }
}

/** Milestone first (its result feeds the project rule). */
export async function syncStatuses(
  projectId: string | null | undefined,
  milestoneId: string | null | undefined,
): Promise<void> {
  await syncMilestoneStatus(milestoneId);
  await syncProjectStatus(projectId);
}
