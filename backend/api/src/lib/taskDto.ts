import type { TaskDto } from '../../../../shared/types/src/index';

/**
 * A due date is a day, not a moment.
 *
 * Stored with a time, the same day saved twice reads as a change — the form
 * sends local midnight while an older row might carry 08:41 — and the history
 * fills with edits nobody made. Everything is pinned to the start of the day.
 */
export function startOfDay(value: string | Date): Date {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d;
}

export const taskInclude = {
  project: { select: { id: true, name: true } },
  milestone: { select: { id: true, name: true, hours: true } },
  department: { select: { id: true, name: true } },
  assignee: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  attachments: {
    orderBy: { createdAt: 'asc' as const },
    include: { uploadedBy: { select: { id: true, name: true } } },
  },
} as const;

interface TaskRecord {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  allocatedHours: number;
  dueDate: Date | null;
  updatedAt: Date;
  project: { id: string; name: string } | null;
  milestone: { id: string; name: string; hours: number } | null;
  department: { id: string; name: string };
  assignee: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  attachments: Array<{
    id: string;
    name: string;
    url: string | null;
    note: string | null;
    size: number;
    createdAt: Date;
    uploadedBy: { id: string; name: string } | null;
  }>;
}

export function toTaskDto(task: TaskRecord): TaskDto {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status as TaskDto['status'],
    priority: task.priority as TaskDto['priority'],
    allocatedHours: task.allocatedHours,
    dueDate: task.dueDate?.toISOString() ?? null,
    projectId: task.project?.id ?? null,
    projectName: task.project?.name ?? null,
    milestoneId: task.milestone?.id ?? null,
    milestoneName: task.milestone?.name ?? null,
    milestoneHours: task.milestone?.hours ?? null,
    departmentId: task.department.id,
    departmentName: task.department.name,
    assignee: task.assignee,
    createdBy: task.createdBy,
    updatedAt: task.updatedAt.toISOString(),
    attachments: task.attachments.map((a) => ({
      id: a.id,
      name: a.name,
      url: a.url,
      note: a.note,
      size: a.size,
      uploadedBy: a.uploadedBy,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}
