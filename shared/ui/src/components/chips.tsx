import type {
  LeadStage,
  Priority,
  ProjectStatus,
  Role,
  TaskStatus,
  UserStatus,
} from '../../../types/src/index';
import {
  priorityLabel,
  roleLabel,
  taskStatusLabel,
  userStatusLabel,
} from '../../../utils/src/index';

export function UserStatusChip({ status }: { status: UserStatus }) {
  return (
    <span className={`status-chip ${status === 'ACTIVE' ? 'status-good' : 'status-neutral'}`}>
      {userStatusLabel(status)}
    </span>
  );
}

/** One tint per level of the hierarchy, so a listing reads at a glance. */
const ROLE_CLS: Record<Role, string> = {
  SUPER_ADMIN: 'status-bad-solid',
  MANAGER: 'status-accent',
  TEAM_LEAD: 'status-indigo',
  EMPLOYEE: 'status-neutral',
};

export function RoleChip({ role }: { role: Role }) {
  return <span className={`status-chip ${ROLE_CLS[role]}`}>{roleLabel(role)}</span>;
}

const TASK_STATUS_CLS: Record<TaskStatus, string> = {
  TODO: 'status-neutral',
  IN_PROGRESS: 'status-accent',
  REVIEW: 'status-warn',
  QA: 'status-indigo',
  DONE: 'status-good',
  BUG: 'status-bad',
};

/**
 * Tint for a status. A team-added status has no tint of its own, so it borrows
 * the neutral "work in flight" accent — which is also how the auto-status
 * rules treat it.
 */
export function taskStatusCls(status: string): string {
  return TASK_STATUS_CLS[status as TaskStatus] ?? 'status-accent';
}

export function TaskStatusChip({ status }: { status: string }) {
  return <span className={`status-chip ${taskStatusCls(status)}`}>{taskStatusLabel(status)}</span>;
}

const PROJECT_STATUS: Record<ProjectStatus, { cls: string; label: string }> = {
  PLANNING: { cls: 'status-neutral', label: 'Planning' },
  ACTIVE: { cls: 'status-accent', label: 'Active' },
  ON_HOLD: { cls: 'status-warn', label: 'On Hold' },
  AT_RISK: { cls: 'status-bad', label: 'At Risk' },
  COMPLETED: { cls: 'status-good', label: 'Completed' },
};

export function ProjectStatusChip({ status }: { status: ProjectStatus }) {
  const s = PROJECT_STATUS[status];
  return <span className={`status-chip ${s.cls}`}>{s.label}</span>;
}

const PRIORITY_CHIP: Record<Priority, { cls: string; label: string }> = {
  LOW: { cls: 'status-neutral', label: 'Low' },
  MEDIUM: { cls: 'status-accent', label: 'Medium' },
  HIGH: { cls: 'status-warn', label: 'High' },
  CRITICAL: { cls: 'status-bad-solid', label: 'Critical' },
};

/** Custom priorities rank below Low, so they read as the calmest tint. */
export function priorityChipOf(priority: string): { cls: string; label: string } {
  return (
    PRIORITY_CHIP[priority as Priority] ?? { cls: 'status-neutral', label: priorityLabel(priority) }
  );
}

export function PriorityChip({ priority }: { priority: string }) {
  const p = priorityChipOf(priority);
  return <span className={`status-chip ${p.cls}`}>{p.label}</span>;
}

/** Compact variant for kanban cards. */
export function PriorityMiniChip({ priority }: { priority: string }) {
  const cls =
    priority === 'CRITICAL'
      ? 'mc-bad-solid'
      : priority === 'HIGH'
        ? 'mc-warn'
        : priority === 'MEDIUM'
          ? 'mc-accent'
          : 'mc-neutral';
  return <span className={`mini-chip ${cls}`}>{priorityChipOf(priority).label}</span>;
}

export const LEAD_STAGE_CHIP: Record<LeadStage, { cls: string; label: string }> = {
  NEW: { cls: 'status-accent-solid', label: 'New' },
  NOT_CONNECTED: { cls: 'status-neutral', label: 'Not Connected' },
  CONTACTED: { cls: 'status-accent', label: 'Contacted' },
  QUALIFIED: { cls: 'status-warn-solid', label: 'Qualified' },
  PROPOSAL: { cls: 'status-neutral', label: 'Proposal' },
  NDA_SLA: { cls: 'status-indigo', label: 'NDA - SLA' },
  FRD: { cls: 'status-accent', label: 'FRD' },
  SOW: { cls: 'status-warn', label: 'SOW' },
  ON_HOLD: { cls: 'status-neutral', label: 'On-Hold' },
  WON: { cls: 'status-good', label: 'Won' },
  LOST: { cls: 'status-bad', label: 'Lost' },
};

/** Custom (manager-added) stages fall back to a neutral chip with their raw label. */
export function leadStageChip(stage: string): { cls: string; label: string } {
  return LEAD_STAGE_CHIP[stage as LeadStage] ?? { cls: 'status-indigo', label: stage };
}

export function LeadStageChip({ stage }: { stage: string }) {
  const s = leadStageChip(stage);
  return <span className={`status-chip ${s.cls}`}>{s.label}</span>;
}

/** Neutral gray tag, e.g. a department name in a table row. */
export function Tag({ children }: { children: React.ReactNode }) {
  return <span className="tag">{children}</span>;
}
