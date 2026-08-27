import type {
  ChangeRequestDto,
  LeadSourcedDocumentDto,
  MilestoneDto,
  ProjectDto,
} from '../../../../shared/types/src/index';

export const projectInclude = {
  department: { select: { id: true, name: true } },
  manager: { select: { id: true, name: true } },
  teamLead: { select: { id: true, name: true } },
  lead: {
    select: {
      id: true,
      name: true,
      code: true,
      attachmentName: true,
      attachmentUrl: true,
      createdAt: true,
      // Only the entries that actually carry a file.
      activities: {
        where: { attachmentUrl: { not: null } },
        select: {
          id: true,
          type: true,
          attachmentName: true,
          attachmentUrl: true,
          occurredAt: true,
        },
        orderBy: { occurredAt: 'desc' as const },
      },
    },
  },
  assignments: { include: { user: { select: { id: true, name: true, title: true } } } },
  milestones: {
    orderBy: { order: 'asc' as const },
    include: {
      allocations: {
        include: { user: { select: { id: true, name: true, title: true } } },
      },
      // Hours booked against this milestone's work. Read through the tasks
      // because that is the only thing a time log names — a log filed against
      // the project as a whole belongs to no milestone, and is deliberately
      // not counted into one.
      tasks: { select: { timeLogs: { select: { hours: true } } } },
    },
  },
  changeRequests: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      milestone: { select: { id: true, name: true } },
      requestedBy: { select: { id: true, name: true } },
      assignees: { include: { user: { select: { id: true, name: true } } } },
    },
  },
  documents: {
    orderBy: { createdAt: 'desc' as const },
    include: { uploadedBy: { select: { id: true, name: true } } },
  },
  _count: { select: { tasks: true, assignments: true } },
} as const;

interface CrRecord {
  id: string;
  code: string;
  title: string;
  description: string | null;
  changeType: string;
  priority: string;
  status: string;
  additionalHours: number;
  additionalPrice: number | null;
  attachmentName: string | null;
  attachmentUrl: string | null;
  createdAt: Date;
  milestone: { id: string; name: string } | null;
  requestedBy: { id: string; name: string } | null;
  assignees: Array<{ user: { id: string; name: string } }>;
}

export function toChangeRequestDto(cr: CrRecord): ChangeRequestDto {
  return {
    id: cr.id,
    code: cr.code,
    title: cr.title,
    description: cr.description,
    changeType: cr.changeType as ChangeRequestDto['changeType'],
    priority: cr.priority as ChangeRequestDto['priority'],
    status: cr.status as ChangeRequestDto['status'],
    additionalHours: cr.additionalHours,
    additionalPrice: cr.additionalPrice,
    milestoneId: cr.milestone?.id ?? null,
    milestoneName: cr.milestone?.name ?? null,
    requestedBy: cr.requestedBy,
    assignees: cr.assignees.map((a) => a.user),
    attachmentName: cr.attachmentName,
    attachmentUrl: cr.attachmentUrl,
    createdAt: cr.createdAt.toISOString(),
  };
}

interface ProjectRecord {
  id: string;
  name: string;
  description: string | null;
  code: string | null;
  clientName: string | null;
  techStack: string | null;
  status: string;
  totalHours: number;
  usedHours: number;
  value: number | null;
  startDate: Date | null;
  deadline: Date | null;
  department: { id: string; name: string };
  manager: { id: string; name: string } | null;
  teamLead: { id: string; name: string } | null;
  clientContact: string | null;
  clientPhone: string | null;
  clientEmail: string | null;
  lead: {
    id: string;
    name: string;
    code: string | null;
    attachmentName: string | null;
    attachmentUrl: string | null;
    createdAt: Date;
    activities: Array<{
      id: string;
      type: string;
      attachmentName: string | null;
      attachmentUrl: string | null;
      occurredAt: Date;
    }>;
  } | null;
  assignments: Array<{ user: { id: string; name: string; title: string | null } }>;
  milestones: Array<{
    id: string;
    name: string;
    hours: number;
    order: number;
    status: string;
    allocations: Array<{
      hours: number;
      user: { id: string; name: string; title: string | null };
    }>;
    tasks: Array<{ timeLogs: Array<{ hours: number }> }>;
  }>;
  changeRequests: CrRecord[];
  documents: Array<{
    id: string;
    name: string;
    label: string | null;
    url: string;
    size: number;
    createdAt: Date;
    uploadedBy: { id: string; name: string } | null;
  }>;
  _count: { tasks: number; assignments: number };
}

/**
 * The files that arrived with the deal: whatever was attached to the lead
 * itself, plus anything attached while working it.
 *
 * Read through the relation rather than copied into the project — a copy would
 * drift the moment somebody replaced the file on the lead, and there would be
 * no way to tell which of the two was the one the client actually signed.
 */
function leadDocumentsOf(
  lead: ProjectRecord['lead'],
): LeadSourcedDocumentDto[] {
  if (!lead) return [];
  const out: LeadSourcedDocumentDto[] = [];
  if (lead.attachmentUrl) {
    out.push({
      id: `lead-${lead.id}`,
      name: lead.attachmentName ?? 'Lead attachment',
      url: lead.attachmentUrl,
      source: `${lead.code ?? 'Lead'} — attached to the lead`,
      createdAt: lead.createdAt.toISOString(),
    });
  }
  for (const a of lead.activities) {
    if (!a.attachmentUrl) continue;
    out.push({
      id: `activity-${a.id}`,
      name: a.attachmentName ?? 'Attachment',
      url: a.attachmentUrl,
      source: `${a.type.charAt(0)}${a.type.slice(1).toLowerCase()} on the lead`,
      createdAt: a.occurredAt.toISOString(),
    });
  }
  return out;
}

export function toProjectDto(p: ProjectRecord): ProjectDto {
  const milestones: MilestoneDto[] = p.milestones.map((m) => ({
    id: m.id,
    name: m.name,
    hours: m.hours,
    order: m.order,
    status: m.status as MilestoneDto['status'],
    // Rounded to the cent of an hour, like every other booked figure: time
    // arrives in quarter hours and floats do not add up cleanly.
    usedHours:
      Math.round(
        m.tasks.reduce((s, t) => s + t.timeLogs.reduce((n, l) => n + l.hours, 0), 0) * 100,
      ) / 100,
    allocations: m.allocations.map((a) => ({
      userId: a.user.id,
      userName: a.user.name,
      userTitle: a.user.title,
      hours: a.hours,
    })),
  }));
  const current =
    milestones.find((m) => m.status !== 'COMPLETED') ?? milestones[milestones.length - 1];

  return {
    id: p.id,
    name: p.name,
    description: p.description,
    code: p.code,
    clientName: p.clientName,
    techStack: p.techStack,
    status: p.status as ProjectDto['status'],
    department: p.department,
    manager: p.manager,
    teamLead: p.teamLead,
    clientContact: p.clientContact,
    clientPhone: p.clientPhone,
    clientEmail: p.clientEmail,
    lead: p.lead ? { id: p.lead.id, name: p.lead.name, code: p.lead.code } : null,
    leadDocuments: leadDocumentsOf(p.lead),
    totalHours: p.totalHours,
    usedHours: p.usedHours,
    value: p.value,
    startDate: p.startDate?.toISOString() ?? null,
    deadline: p.deadline?.toISOString() ?? null,
    currentMilestone: current?.name ?? null,
    members: p.assignments.map((a) => a.user),
    milestones,
    changeRequests: p.changeRequests.map(toChangeRequestDto),
    documents: p.documents.map((d) => ({
      id: d.id,
      name: d.name,
      label: d.label,
      url: d.url,
      size: d.size,
      uploadedBy: d.uploadedBy,
      createdAt: d.createdAt.toISOString(),
    })),
    taskCount: p._count.tasks,
    memberCount: p._count.assignments,
  };
}

/**
 * A project as a self-service viewer may see it — the employee portal's
 * `/api/my/projects`.
 *
 * Members need the plan they work inside (milestones, hours, deadline, team,
 * documents) but not the commercial side of the deal, and not what every
 * colleague is budgeted for:
 *  - the project value and change-request prices are dropped entirely;
 *  - hour allocations are narrowed to `visibleUserIds` — an employee sees only
 *    their own, a team lead also sees the people reporting to them.
 *
 * Stripping happens here rather than in the UI so the data never reaches the
 * browser in the first place.
 */
export function toScopedProjectDto(p: ProjectRecord, visibleUserIds: string[]): ProjectDto {
  const dto = toProjectDto(p);
  const visible = new Set(visibleUserIds);
  return {
    ...dto,
    value: null,
    milestones: dto.milestones.map((m) => ({
      ...m,
      allocations: m.allocations.filter((a) => visible.has(a.userId)),
    })),
    changeRequests: dto.changeRequests.map((cr) => ({ ...cr, additionalPrice: null })),
  };
}
