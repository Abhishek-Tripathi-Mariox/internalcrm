import type { TaskOptionsDto } from '../../../../shared/types/src/index';
import { validationError } from './errors';
import { prisma } from './prisma';

/**
 * Built-in task vocabulary.
 *
 * Order matters: the board renders `statuses` left to right. Team-added
 * statuses are *working* statuses, so they slot in after the built-in working
 * columns but before DONE — the same shape the sales pipeline uses for its
 * custom stages. BUG is not a board column (it has its own view) and always
 * comes last.
 */
const WORKING_STATUSES = ['TODO', 'IN_PROGRESS', 'REVIEW', 'QA'];
const DONE_STATUS = 'DONE';
const BUG_STATUS = 'BUG';

/** Most urgent first. Custom priorities rank below LOW — see priorityRank(). */
const DEFAULT_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

export async function getTaskOptions(): Promise<TaskOptionsDto> {
  const custom = await prisma.taskOption.findMany({ orderBy: { createdAt: 'asc' } });
  const customStatuses = custom.filter((o) => o.kind === 'STATUS').map((o) => o.value);
  const customPriorities = custom.filter((o) => o.kind === 'PRIORITY').map((o) => o.value);
  return {
    statuses: [...WORKING_STATUSES, ...customStatuses, DONE_STATUS, BUG_STATUS],
    priorities: [...DEFAULT_PRIORITIES, ...customPriorities],
    custom: custom.map((o) => ({
      id: o.id,
      kind: o.kind as 'STATUS' | 'PRIORITY',
      value: o.value,
    })),
  };
}

/**
 * Rejects a status or priority the vocabulary does not know about. Replaces
 * the old z.enum() checks, which could not see team-added values.
 */
export async function assertValidTaskVocabulary(status?: string, priority?: string) {
  if (!status && !priority) return;
  const options = await getTaskOptions();
  if (status && !options.statuses.includes(status)) {
    throw validationError(`Unknown status "${status}". A manager can add it from Task Options.`);
  }
  if (priority && !options.priorities.includes(priority)) {
    throw validationError(
      `Unknown priority "${priority}". A manager can add it from Task Options.`,
    );
  }
}

/** How many tasks currently sit on a given status/priority value. */
export function tasksUsing(kind: string, value: string) {
  return prisma.task.count({
    where: kind === 'STATUS' ? { status: value } : { priority: value },
  });
}
