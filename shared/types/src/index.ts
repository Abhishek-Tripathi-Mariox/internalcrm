// Shared contracts between the backend API and all three portals.

export type Role = 'SUPER_ADMIN' | 'MANAGER' | 'TEAM_LEAD' | 'EMPLOYEE';
export type Portal = 'ceo' | 'manager' | 'employee';
export type UserStatus = 'ACTIVE' | 'INACTIVE';
export type ProjectStatus = 'PLANNING' | 'ACTIVE' | 'ON_HOLD' | 'AT_RISK' | 'COMPLETED';
export type MilestoneStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';
export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'QA' | 'DONE' | 'BUG';

/**
 * Built-in kanban column order. BUG lives in its own Bugs list view.
 * Custom statuses are working statuses: they slot in before DONE — see
 * `TaskOptionsDto.statuses`, which is what the board actually renders.
 */
export const TASK_STATUS_ORDER: TaskStatus[] = ['TODO', 'IN_PROGRESS', 'REVIEW', 'QA', 'DONE'];

/** The two statuses the auto-status rules key off; everything else is "working". */
export const TASK_STATUS_TODO = 'TODO';
export const TASK_STATUS_DONE = 'DONE';

/** Every selectable task status (workflow columns + Bug). */
export const ALL_TASK_STATUSES: TaskStatus[] = [...TASK_STATUS_ORDER, 'BUG'];

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'ASSIGN'
  | 'UNASSIGN'
  | 'LOGIN'
  | 'LOGIN_DENIED'
  | 'LOGOUT'
  | 'ROLE_CHANGE'
  | 'DEPARTMENT_CHANGE'
  | 'PROJECT_ASSIGN'
  | 'TASK_ASSIGN'
  | 'PASSWORD_CHANGE'
  | 'PASSWORD_RESET';

/**
 * Which roles each portal serves. The backend enforces this on login and on
 * every request. The employee portal hosts team leads too: they get the same
 * self-service screens plus a read-only view of their own team.
 */
export const PORTAL_ROLES: Record<Portal, Role[]> = {
  ceo: ['SUPER_ADMIN'],
  manager: ['MANAGER'],
  employee: ['EMPLOYEE', 'TEAM_LEAD'],
};

export interface DepartmentRef {
  id: string;
  name: string;
}

export interface UserDto {
  id: string;
  name: string;
  email: string;
  role: Role;
  title: string | null;
  status: UserStatus;
  phone: string | null;
  joinedAt: string | null;
  salary: number | null;
  skills: string | null;
  notes: string | null;
  avatarUrl: string | null;
  department: DepartmentRef | null;
  /**
   * The TEAM_LEADs this member reports to (employees only). More than one is
   * allowed: a shared resource sits under every lead who needs to see them.
   */
  teamLeads: Array<{ id: string; name: string }>;
  /** The MANAGER this member reports to (team leads only). */
  manager: { id: string; name: string } | null;
  createdAt: string;
}

export interface DepartmentDto {
  id: string;
  name: string;
  description: string | null;
  head: { id: string; name: string } | null;
  managerCount: number;
  teamLeadCount: number;
  employeeCount: number;
  projectCount: number;
  taskCount: number;
}

export type ChangeType = 'SCOPE' | 'PRICING' | 'REQUIREMENT' | 'OTHER';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type CrPriority = Priority;
export type CrStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/** Most urgent first — used to sort boards and bug lists. */
export const PRIORITY_ORDER: Priority[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

/** A task status or priority added by a manager — the only editable kind. */
export interface TaskOptionItemDto {
  id: string;
  kind: 'STATUS' | 'PRIORITY';
  value: string;
}

/**
 * Merged task vocabulary: built-in values plus whatever the team added.
 * `statuses` is board order (custom ones before Done, Bug last); `priorities`
 * is urgency order (custom ones rank below Low).
 */
export interface TaskOptionsDto {
  statuses: string[];
  priorities: string[];
  custom: TaskOptionItemDto[];
}

/** Urgency rank for sorting — unknown/custom values sort last. */
export function priorityRank(priority: string, order: string[] = PRIORITY_ORDER): number {
  const i = order.indexOf(priority);
  return i === -1 ? order.length : i;
}

export interface ChangeRequestDto {
  id: string;
  code: string;
  title: string;
  description: string | null;
  changeType: ChangeType;
  priority: CrPriority;
  status: CrStatus;
  additionalHours: number;
  additionalPrice: number | null;
  milestoneId: string | null;
  milestoneName: string | null;
  requestedBy: { id: string; name: string } | null;
  assignees: Array<{ id: string; name: string }>;
  attachmentName: string | null;
  attachmentUrl: string | null;
  createdAt: string;
}

export interface CreateChangeRequestInput {
  title: string;
  description?: string;
  changeType: ChangeType;
  priority: CrPriority;
  additionalHours: number;
  additionalPrice?: number;
  milestoneId?: string;
  /** Create a brand-new milestone for this CR (instead of milestoneId). Its
   * hours may use the CR hours plus the project's unallocated pool. */
  newMilestone?: {
    name: string;
    hours: number;
    team?: Array<{ userId: string; hours: number }>;
  };
  /** With an EXISTING milestoneId: per-member hour allocations, drawn from the
   * CR hours plus the project's unallocated pool. */
  team?: Array<{ userId: string; hours: number }>;
  assigneeIds?: string[];
  attachmentName?: string;
  attachmentUrl?: string;
}

export interface MilestoneDto {
  id: string;
  name: string;
  hours: number;
  order: number;
  status: MilestoneStatus;
  /**
   * Hours booked against this milestone's tasks — the same measure the
   * project's own `usedHours` uses, narrowed to one milestone. Time booked
   * against the project as a whole belongs to no milestone and is not counted
   * here, so the milestones can add up to less than the project.
   */
  usedHours: number;
  allocations: Array<{
    userId: string;
    userName: string;
    userTitle: string | null;
    hours: number;
  }>;
}

export interface ProjectDto {
  id: string;
  name: string;
  description: string | null;
  code: string | null;
  clientName: string | null;
  /** Copied from the lead at conversion, so it survives the lead's deletion. */
  clientContact: string | null;
  clientPhone: string | null;
  clientEmail: string | null;
  /** The lead this project was won from. */
  lead: { id: string; name: string; code: string | null } | null;
  /**
   * Files that arrived with the deal — the lead's own attachment and anything
   * attached while working it. Read-only here: they belong to the lead, and a
   * copy in the project would drift from it.
   */
  leadDocuments: LeadSourcedDocumentDto[];
  /** Optional, comma separated — e.g. "React, Node.js, PostgreSQL". */
  techStack: string | null;
  status: ProjectStatus;
  department: DepartmentRef;
  manager: { id: string; name: string } | null;
  /** The TEAM_LEAD running delivery — drives who can be allocated hours. */
  teamLead: { id: string; name: string } | null;
  totalHours: number;
  usedHours: number;
  value: number | null;
  startDate: string | null;
  deadline: string | null;
  /** First milestone not yet completed (by order), if any. */
  currentMilestone: string | null;
  members: Array<{ id: string; name: string; title: string | null }>;
  milestones: MilestoneDto[];
  changeRequests: ChangeRequestDto[];
  documents: ProjectDocumentDto[];
  taskCount: number;
  memberCount: number;
  /**
   * Whether the person who asked may open the full project page and change
   * the plan. Only `/my/projects` fills it in — everywhere else the caller
   * already had to pass that check to see the project at all.
   */
  canManage?: boolean;
}

export interface ProjectDocumentDto {
  id: string;
  name: string;
  /** What the file is — "Signed SOW", "Requirement doc". */
  label: string | null;
  /** base64 data URL — downloads directly in the browser. */
  url: string;
  /** Original file size in bytes. */
  size: number;
  uploadedBy: { id: string; name: string } | null;
  createdAt: string;
}

/** One row of the project's Activity tab, assembled from the audit trail. */
export interface ProjectActivityDto {
  id: string;
  action: string;
  entityType: string;
  entityLabel: string | null;
  userName: string;
  createdAt: string;
  /** Field-level detail: what changed (from → to); on creates `from` is null. */
  changes: Array<{ field: string; from: string | null; to: string | null }>;
}

/** Sum of change-request hours — CRs apply immediately, there is no approval step. */
export function crApprovedHours(p: Pick<ProjectDto, 'changeRequests'>): number {
  return p.changeRequests.reduce((s, cr) => s + cr.additionalHours, 0);
}

/** Payload for creating a project from the New Project drawer. */
export interface CreateProjectInput {
  name: string;
  clientName?: string;
  techStack?: string;
  description?: string;
  managerId?: string;
  teamLeadId?: string;
  /** Convert a won deal — client details then come from the lead. */
  leadId?: string;
  totalHours: number;
  value?: number;
  startDate?: string;
  deadline?: string;
  milestones: Array<{
    name: string;
    hours: number;
    team: Array<{ userId: string; hours: number }>;
  }>;
  /**
   * Files that arrive with the project — a signed contract, the scope
   * document. Each carries a heading saying what it is, because a filename
   * usually does not. At most five: the whole form travels in one request.
   */
  documents?: Array<{ name: string; url: string; size?: number; label: string }>;
}

export interface TaskAttachmentDto {
  id: string;
  name: string;
  /** base64 data URL — null for note-only entries (e.g. QA comments). */
  url: string | null;
  /** Per-attachment description, e.g. what the screenshot shows. */
  note: string | null;
  size: number;
  uploadedBy: { id: string; name: string } | null;
  createdAt: string;
}

export interface TaskDto {
  id: string;
  title: string;
  description: string | null;
  /** Built-in TaskStatus key, or a team-added status. */
  status: string;
  /** Built-in Priority key, or a team-added priority. */
  priority: string;
  allocatedHours: number;
  dueDate: string | null;
  projectId: string | null;
  projectName: string | null;
  milestoneId: string | null;
  milestoneName: string | null;
  /** The milestone's own budget, so a task always shows the scope it sits in. */
  milestoneHours: number | null;
  departmentId: string;
  departmentName: string;
  assignee: { id: string; name: string } | null;
  /**
   * Who raised it. Set once and never writable again — an assignee changes
   * hands, but who asked for the work is a fact about how it started.
   */
  createdBy: { id: string; name: string } | null;
  attachments: TaskAttachmentDto[];
  /** Last change of any kind — what "untouched for N days" is measured from. */
  updatedAt: string;
}

export interface AuditLogDto {
  id: string;
  userId: string | null;
  userName: string;
  userRole: string;
  action: AuditAction;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  departmentName: string | null;
  oldValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface DepartmentSummary {
  id: string;
  name: string;
  managerCount: number;
  teamLeadCount: number;
  employeeCount: number;
  projectCount: number;
  pendingTaskCount: number;
  /** Hours booked this month by this department's people. */
  hoursThisMonth: number;
}

/** Why a project needs looking at. A project can carry more than one. */
export type ProjectRiskFlag = 'OVER_BUDGET' | 'OVERDUE' | 'BURN_AHEAD';

export interface ProjectRiskDto {
  id: string;
  name: string;
  code: string | null;
  departmentName: string;
  status: ProjectStatus;
  /** Budget including change-request hours — what the project may actually spend. */
  budgetHours: number;
  /** Hours actually booked through the workday timer, not the stored counter. */
  loggedHours: number;
  /** Share of the budget spent, 0–999. */
  hoursPct: number;
  /** Share of the schedule elapsed, or null when the dates are missing. */
  timePct: number | null;
  deadline: string | null;
  daysLate: number | null;
  flags: ProjectRiskFlag[];
}

export interface PipelineStageDto {
  stage: string;
  count: number;
  value: number;
}

/**
 * The analytical half of a dashboard, identical in shape for every role and
 * different only in scope: the CEO's covers the company, a manager's their
 * department, a lead's their own team. One shape means one component renders
 * all three instead of three that drift apart.
 */
export interface DashboardInsightsDto {
  attention: AttentionCountsDto;
  delivery: DeliveryStatsDto;
  /** Live projects in scope that need attention, worst first. */
  projectsAtRisk: ProjectRiskDto[];
  liveProjects: number;
  /** Empty when the scope holds no leads at all — then it is not their job. */
  pipeline: PipelineStageDto[];
  pipelineOpenValue: number;
  pipelineWonValue: number;
}

export interface CeoDashboardDto extends DashboardInsightsDto {
  kind: 'ceo';
  totalEmployees: number;
  totalManagers: number;
  totalTeamLeads: number;
  totalDepartments: number;
  activeProjects: number;
  pendingTasks: number;
  departments: DepartmentSummary[];
}

/** Things that are quietly rotting. Every one of these is somebody's job. */
export interface AttentionCountsDto {
  /**
   * Null when chasing leads is not this scope's work at all — a developer has
   * no follow-ups to be behind on, and a card reading zero is a card about
   * somebody else's job.
   */
  overdueFollowUps: number | null;
  overdueTasks: number;
  unassignedTasks: number;
  /** Open tasks nobody has touched in a fortnight. */
  staleTasks: number;
  openBugs: number;
}

export interface DeliveryStatsDto {
  hoursThisMonth: number;
  hoursPrevMonth: number;
  /**
   * Booked hours as a share of the target on the days people actually started
   * a workday — null when nobody has. It answers "on the days worked, was the
   * target filled", not "is the company at capacity".
   */
  utilisationPct: number | null;
  /** Hours and money change requests have added to live scope. */
  scopeAddedHours: number;
  scopeAddedValue: number;
}

export interface ManagerDashboardDto extends DashboardInsightsDto {
  kind: 'manager';
  department: DepartmentRef;
  teamSize: number;
  activeProjects: number;
  pendingTasks: number;
  completedTasks: number;
  team: Array<Pick<UserDto, 'id' | 'name' | 'title' | 'status'>>;
}

export interface EmployeeDashboardDto extends DashboardInsightsDto {
  kind: 'employee';
  department: DepartmentRef | null;
  myProjects: number;
  myTasks: number;
  pendingTasks: number;
  completedTasks: number;
  recentTasks: TaskDto[];
}

/** One row of a team lead's team list: the member plus their task counts. */
export interface TeamMemberDto {
  id: string;
  name: string;
  email: string;
  title: string | null;
  status: UserStatus;
  avatarUrl: string | null;
  pendingTasks: number;
  completedTasks: number;
}

/** Team lead dashboard: own workload first, then the team they lead. */
export interface TeamLeadDashboardDto extends DashboardInsightsDto {
  kind: 'teamlead';
  department: DepartmentRef | null;
  myProjects: number;
  myTasks: number;
  pendingTasks: number;
  completedTasks: number;
  recentTasks: TaskDto[];
  teamSize: number;
  teamPendingTasks: number;
  teamCompletedTasks: number;
  team: TeamMemberDto[];
}

export type DashboardDto =
  | CeoDashboardDto
  | ManagerDashboardDto
  | TeamLeadDashboardDto
  | EmployeeDashboardDto;

export type LeadSource = 'WEBSITE' | 'REFERRAL' | 'COLD_CALL' | 'SOCIAL' | 'EVENT' | 'OTHER';
export type LeadStage =
  | 'NEW'
  | 'NOT_CONNECTED'
  | 'CONTACTED'
  | 'QUALIFIED'
  | 'PROPOSAL'
  | 'NDA_SLA'
  | 'FRD'
  | 'SOW'
  | 'ON_HOLD'
  | 'WON'
  | 'LOST';

/** Pipeline order for filters and boards. */
export const LEAD_STAGE_ORDER: LeadStage[] = [
  'NEW',
  'NOT_CONNECTED',
  'CONTACTED',
  'QUALIFIED',
  'PROPOSAL',
  'NDA_SLA',
  'FRD',
  'SOW',
  'ON_HOLD',
  'WON',
  'LOST',
];

export type FollowUpType = 'CALL' | 'SMS' | 'EMAIL' | 'WHATSAPP' | 'MEETING' | 'OTHER';
export type FollowUpStatus = 'PENDING' | 'COMPLETED' | 'CANCELLED';

export interface FollowUpDto {
  id: string;
  type: FollowUpType;
  scheduledAt: string;
  note: string | null;
  status: FollowUpStatus;
  completedAt: string | null;
  assignee: { id: string; name: string } | null;
  createdByName: string | null;
}

export type ActivityType = 'CALL' | 'MEETING' | 'EMAIL' | 'WHATSAPP' | 'NOTE' | 'OTHER' | 'SYSTEM';

export interface LeadActivityDto {
  id: string;
  type: ActivityType;
  /** Per type: call status / meeting status / message status. */
  status: string | null;
  /** CALL only. */
  outcome: string | null;
  durationMins: number | null;
  note: string | null;
  userName: string;
  attachmentName: string | null;
  attachmentUrl: string | null;
  /** When the touchpoint actually happened. */
  occurredAt: string;
  createdAt: string;
}

/**
 * The latest thing someone wrote on a lead — the most recent non-SYSTEM
 * activity note, falling back to the lead's own notes field.
 */
export interface LeadNoteDto {
  text: string;
  /** Null when it comes from the lead's notes field rather than an activity. */
  userName: string | null;
  at: string;
}

/** Buckets for the "Activity" filter on the pipeline list. */
export type LeadActivityFilter = '' | 'today' | 'week' | 'month' | 'stale' | 'none';

/** A manager-added pipeline value — the only kind that can be renamed or removed. */
export interface LeadOptionItemDto {
  id: string;
  kind: 'SOURCE' | 'STAGE';
  value: string;
}

/** Merged pipeline vocabulary: built-in keys plus manager-added custom values. */
export interface LeadOptionsDto {
  sources: string[];
  stages: string[];
  /**
   * Just the custom entries, with ids. Built-in values have no row behind them,
   * so they never appear here — which is exactly why they cannot be edited.
   */
  custom: LeadOptionItemDto[];
  /**
   * Where a lead created by the caller will land. The create form does not ask
   * for a department any more — it uses this to know whose names to offer as
   * owner, and the server uses the same rule when it saves.
   */
  departmentId: string;
}

export interface LeadDto {
  id: string;
  code: string | null;
  name: string;
  company: string | null;
  dealTitle: string | null;
  /** Their website, a shared doc, a profile — one link that matters. */
  link: string | null;
  /**
   * A second way through to the same deal, as one line: "Priya (assistant) ·
   * 98765 43210". Free text, because what people have varies — a name and a
   * number, a second email, a landline with an extension.
   *
   * Not another lead: the one-mobile-one-lead rule is keyed on the primary
   * number only, because this reaches a person rather than a deal.
   */
  altContact: string | null;
  email: string | null;
  phone: string | null;
  // Built-in keys (LeadSource/LeadStage) or manager-added custom values.
  source: string;
  stage: string;
  priority: Priority;
  value: number;
  requirements: string | null;
  lostReason: string | null;
  notes: string | null;
  attachmentName: string | null;
  attachmentUrl: string | null;
  followUps: FollowUpDto[];
  nextFollowUp: string | null;
  lastContactedAt: string | null;
  departmentId: string;
  departmentName: string;
  assignee: { id: string; name: string } | null;
  /** Who first entered it. Never changes, whoever the lead is reassigned to. */
  createdBy: { id: string; name: string } | null;
  /** The project this lead was won into, if it has been converted. */
  project: { id: string; name: string; code: string | null } | null;
  activities: LeadActivityDto[];
  /** Newest note on the lead, for at-a-glance context in the listing. */
  lastNote: LeadNoteDto | null;
  /** When the lead was last touched (activity or follow-up completion). */
  lastActivityAt: string | null;
  createdAt: string;
}

// ---- Workday timer ----

export type WorkdayStatus = 'WORKING' | 'PAUSED' | 'ENDED';

export interface WorkdayDto {
  id: string;
  date: string; // YYYY-MM-DD
  status: WorkdayStatus;
  startedAt: string;
  /** Set while the timer is running; null while paused/ended. */
  lastStartedAt: string | null;
  /** Accumulated seconds from completed run segments (server-authoritative). */
  workedSeconds: number;
  endedAt: string | null;
  targetHours: number;
  /**
   * Why the system closed this day, when nobody did. Null on every day its
   * owner ended — there is nothing to explain about those.
   */
  autoEndReason: string | null;
  /** Every break taken today, oldest first. Empty where none were loaded. */
  pauses: WorkdayPauseDto[];
}

/**
 * One break in a day: when it started, when it ended, how long it ran.
 *
 * `endedAt` is null while the break is still going; `seconds` then counts the
 * time so far rather than reading zero.
 */
export interface WorkdayPauseDto {
  startedAt: string;
  endedAt: string | null;
  seconds: number;
}

/** One end-of-day report row: employees book onto their tasks (taskId),
 * managers book directly onto projects (projectId). */
export interface WorkdayAllocationInput {
  taskId?: string;
  projectId?: string;
  hours: number;
  description?: string;
}

/** What a person booked their time against on a given day. */
export interface WorkdayLogDto {
  id: string;
  hours: number;
  description: string | null;
  taskTitle: string | null;
  projectName: string | null;
}

/** One past day in a person's own work history. */
export interface WorkdayHistoryEntryDto {
  id: string;
  date: string; // YYYY-MM-DD
  status: WorkdayStatus;
  startedAt: string;
  endedAt: string | null;
  workedSeconds: number;
  targetHours: number;
  logs: WorkdayLogDto[];
  /** Every break taken that day, oldest first. */
  pauses: WorkdayPauseDto[];
  /**
   * When the person signed in and last signed out that day, from the audit
   * trail. Signing in is not the same act as starting the timer — someone can
   * be signed in for an hour before they start their day — so both are kept.
   */
  signedInAt: string | null;
  signedOutAt: string | null;
  /** The end-of-day comment, when one was filed. */
  summary: string | null;
  /** Set when the system closed the day at midnight instead of its owner. */
  autoEndReason: string | null;
  /** Lead touchpoints that day — a sales day's whole content. */
  leads: { count: number; items: TimesheetLeadActivityDto[] };
}

/** `/api/workday/mine` — a page of days plus totals for the whole range. */
export interface WorkdayHistoryDto extends Paginated<WorkdayHistoryEntryDto> {
  totals: { daysWorked: number; workedSeconds: number };
}

/** `/api/workday/member/:id` — one person's history, for their supervisor. */
export interface WorkdayMemberHistoryDto extends WorkdayHistoryDto {
  user: { id: string; name: string; title: string | null; departmentName: string | null };
}

/** One row of the working-hours report (per employee over a date range). */
export interface WorkReportItemDto {
  user: { id: string; name: string; title: string | null; departmentName: string | null };
  daysWorked: number;
  workedSeconds: number;
}

/** Status tally across EVERY visible member, independent of the page shown. */
export interface TeamWorkdayCounts {
  working: number;
  paused: number;
  ended: number;
  notStarted: number;
}

/** `/api/workday/team` — a page of rows plus the whole-set tally. */
export interface TeamWorkdayResponse extends Paginated<TeamWorkdayItemDto> {
  counts: TeamWorkdayCounts;
}

/** One row of the CEO/manager team-attendance view. */
export interface TeamWorkdayItemDto {
  user: { id: string; name: string; title: string | null; departmentName: string | null };
  /** Null when the member hasn't started their day yet. */
  workday: WorkdayDto | null;
}

/** One hit from the global search. The portal turns `type` + `id` into a route. */
export interface SearchResultDto {
  type: 'project' | 'task' | 'person' | 'lead';
  id: string;
  title: string;
  subtitle: string;
}

export interface ApiErrorBody {
  error: {
    message: string;
    code?: string;
    details?: unknown;
  };
}

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export type PasswordRequestStatus = 'OPEN' | 'RESOLVED' | 'DISMISSED';

/**
 * A forgotten-password request awaiting someone up the chain. Deliberately
 * carries nothing secret: no token, no hash, no hint — only who is locked out.
 */
export interface PasswordResetRequestDto {
  id: string;
  status: PasswordRequestStatus;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  user: {
    id: string;
    name: string;
    email: string;
    role: Role;
    title: string | null;
    avatarUrl: string | null;
    department: DepartmentRef | null;
  };
  resolvedBy: { id: string; name: string } | null;
}

/** One person's share of the hours booked against a project or a task. */
export interface TimeContributorDto {
  id: string;
  name: string;
  title: string | null;
  avatarUrl: string | null;
  hours: number;
  entries: number;
}

/** Hours booked against one task — or against the project with no task. */
export interface ProjectTimeTaskDto {
  /** null when the work was logged on the project without naming a task. */
  task: {
    id: string;
    title: string;
    status: string;
    allocatedHours: number;
  } | null;
  hours: number;
  entries: number;
  contributors: TimeContributorDto[];
}

export interface ProjectTimeEntryDto {
  id: string;
  date: string;
  hours: number;
  description: string | null;
  user: { id: string; name: string; avatarUrl: string | null };
  task: { id: string; title: string } | null;
}

/**
 * The hours already spent on a project, broken down by person and by task.
 *
 * `loggedHours` is the sum of the time logs behind the breakdown, while
 * `recordedHours` is the project's running counter shown in the header. They
 * agree for work booked through the workday timer; a gap means hours were set
 * on the project directly, so the UI says so rather than quietly showing less.
 */
export interface ProjectTimeDto {
  recordedHours: number;
  loggedHours: number;
  totalHours: number;
  entryCount: number;
  firstDate: string | null;
  lastDate: string | null;
  byPerson: TimeContributorDto[];
  byTask: ProjectTimeTaskDto[];
  entries: Paginated<ProjectTimeEntryDto>;
}

/** One column of a timesheet: a project, or the catch-all for untagged work. */
export interface TimesheetColumnDto {
  /** Project id, or 'MISC' for hours booked without a project. */
  id: string;
  name: string;
  hours: number;
}

/**
 * What a day looked like. Distinguishes "booked nothing" from "was not here
 * at all" — the timer says which, and guessing between them would be wrong.
 */
export type TimesheetDayStatus = 'WORKED' | 'NO_REPORT' | 'ABSENT' | 'WEEKEND';

/** One touchpoint on a lead: what was done, to whom, and how it went. */
export interface TimesheetLeadActivityDto {
  id: string;
  leadId: string;
  leadName: string;
  company: string | null;
  stage: string;
  type: string;
  status: string | null;
  outcome: string | null;
  durationMins: number | null;
  note: string | null;
  at: string;
}

export interface TimesheetRowDto {
  date: string;
  status: TimesheetDayStatus;
  /** Hours per column id; columns with nothing that day are absent. */
  hours: Record<string, number>;
  total: number;
  /** Seconds the timer actually ran, for the worked-vs-booked comparison. */
  workedSeconds: number;
  /** The end-of-day comment, when one was filed. */
  note: string | null;
  /** Set when the system closed the day at midnight instead of its owner. */
  autoEndReason: string | null;
  /**
   * The bookings behind the day's totals, in the order they were entered.
   *
   * The columns add hours up per project; these say what each entry was for.
   * For miscellaneous work the description is the only thing identifying it,
   * so a total on its own answers nothing.
   */
  entries: Array<{ label: string; hours: number; description: string | null }>;
  /**
   * Lead work done that day. Sales days are spent on leads rather than on
   * bookable project hours, so a grid of project columns alone would show
   * them as empty.
   */
  leads: {
    /** Distinct leads touched — five calls to one lead count once. */
    count: number;
    items: TimesheetLeadActivityDto[];
  };
}

/** Day-wise timesheet: every date in the range × the projects worked on. */
export interface TimesheetDto {
  user: {
    id: string;
    name: string;
    title: string | null;
    departmentName: string | null;
  };
  from: string;
  to: string;
  columns: TimesheetColumnDto[];
  rows: TimesheetRowDto[];
  daysWorked: number;
  totalHours: number;
  leadActivities: number;
  leadsTouched: number;
}

/**
 * Two kinds of thing reach the bell:
 *
 * - EVENT   something that happened once (work assigned, scope changed). It is
 *           stored, and can be marked read.
 * - ALERT   a condition that is true right now (a follow-up is due, a deadline
 *           is close, somebody is locked out). It is derived on every read and
 *           disappears by itself when the condition clears, so there is nothing
 *           to mark read.
 */
export type NotificationSource = 'EVENT' | 'ALERT';

export type NotificationKind =
  | 'TASK_ASSIGNED'
  | 'TASK_MOVED'
  | 'CR_RAISED'
  | 'PROJECT_ASSIGNED'
  | 'TEAM_CHANGED'
  | 'WORKDAY_AUTO_ENDED'
  | 'FOLLOW_UP_DUE'
  | 'DEADLINE_NEAR'
  | 'PASSWORD_REQUEST';

export interface NotificationDto {
  id: string;
  source: NotificationSource;
  kind: NotificationKind;
  title: string;
  body: string | null;
  /** Portal-relative path; the bell prefixes the portal's own base. */
  link: string | null;
  /** Only events carry this. Alerts are never "read". */
  readAt: string | null;
  createdAt: string;
  actorName: string | null;
  /** PASSWORD_REQUEST only: who is locked out, so the bell can act on it. */
  subject: { id: string; name: string; email: string } | null;
}

export interface NotificationFeedDto {
  items: NotificationDto[];
  /** Unread events plus every live alert — what the badge shows. */
  unread: number;
}

export type BroadcastSeverity = 'INFO' | 'WARNING' | 'CRITICAL';
export type BroadcastAudienceKind = 'EVERYONE' | 'ROLE' | 'DEPARTMENT' | 'PEOPLE';

/** Who a broadcast goes to. Exactly one of the lists applies, per `kind`. */
export interface BroadcastAudienceInput {
  kind: BroadcastAudienceKind;
  roles?: Role[];
  departmentIds?: string[];
  userIds?: string[];
}

export interface CreateBroadcastInput {
  title: string;
  body: string;
  severity?: BroadcastSeverity;
  /** Stops blocking after this moment; the record and its acks remain. */
  expiresAt?: string;
  audience: BroadcastAudienceInput;
}

/** What a recipient is shown — no author-only figures. */
/**
 * Who wrote it. ANNOUNCEMENT is the CEO addressing people; ASSIGNMENT is the
 * app stopping someone because work has landed on them. Both block the screen
 * — the difference is what the card calls itself and where it can take you.
 */
export type BroadcastKind = 'ANNOUNCEMENT' | 'ASSIGNMENT';

export interface PendingBroadcastDto {
  id: string;
  kind: BroadcastKind;
  title: string;
  body: string;
  severity: BroadcastSeverity;
  createdAt: string;
  /** Portal-relative path to what it is about, opened on acknowledgement. */
  link: string | null;
  from: { id: string; name: string; title: string | null };
}

export interface BroadcastDto {
  id: string;
  title: string;
  body: string;
  severity: BroadcastSeverity;
  createdAt: string;
  expiresAt: string | null;
  closedAt: string | null;
  audienceKind: BroadcastAudienceKind;
  audienceLabel: string;
  createdBy: { id: string; name: string };
  recipientCount: number;
  acknowledgedCount: number;
  /** True while it still stops people — not expired, not closed, not all read. */
  active: boolean;
}

/** One person's line on the acknowledgement list. */
export interface BroadcastReceiptDto {
  user: {
    id: string;
    name: string;
    title: string | null;
    departmentName: string | null;
  };
  acknowledgedAt: string | null;
}

export interface BroadcastDetailDto extends BroadcastDto {
  receipts: BroadcastReceiptDto[];
}

/**
 * Everything a supervisor wants when they click a name in a listing — the
 * profile plus what that person is doing right now. Read-only: editing is a
 * separate, deliberate step.
 */
/**
 * One person in a reporting line, with whoever sits under them.
 *
 * `members` is only ever filled one level down — a manager's leads carry their
 * own teams, and that is where it stops. Deeper than that and the drawer is
 * drawing an org chart instead of answering "who does this person work with".
 */
export interface OrgNodeDto {
  id: string;
  name: string;
  title: string | null;
  role: Role;
  status: UserStatus;
  members: OrgNodeDto[];
}

export interface MemberOverviewDto {
  user: UserDto;
  /**
   * The reporting line around them: who they answer to, nearest first, and
   * who answers to them. Empty on both sides for someone who stands alone.
   */
  hierarchy: {
    reportsTo: OrgNodeDto[];
    team: OrgNodeDto[];
  };
  /** Today's timer, or null when the day has not been started. */
  today: {
    status: WorkdayStatus;
    startedAt: string;
    /** Null while the day is still open. */
    endedAt: string | null;
    workedSeconds: number;
    targetHours: number;
    /** Hours booked against work today, which the timer does not have to match. */
    bookedHours: number;
    /** Every break so far, oldest first. */
    pauses: WorkdayPauseDto[];
  } | null;
  tasks: { open: number; done: number; overdue: number };
  /** Projects they are assigned to, most recent first. */
  projects: Array<{ id: string; name: string; status: ProjectStatus }>;
  /** Hours booked this month, and the same figure a month ago. */
  hoursThisMonth: number;
  hoursPrevMonth: number;
  /** Open leads they own — zero for anyone outside sales. */
  openLeads: number;
  /** Their last few touchpoints, whatever kind of work they do. */
  recentTasks: Array<{ id: string; title: string; status: string; updatedAt: string }>;
}

/**
 * One lead as it appears in a day's sales report.
 *
 * Raw keys, not labels: the report is worded where the board's stage and
 * source labels already live, so the two cannot drift into calling the same
 * status different things.
 */
export interface SalesReportLeadDto {
  id: string;
  code: string | null;
  /** Contact person. */
  name: string;
  company: string | null;
  stage: string;
  source: string;
  priority: string;
  requirement: string | null;
  nextFollowUp: string | null;
  owner: { id: string; name: string } | null;
  /** What was written on it that day, if anything was. */
  note: string | null;
}

/** One row of a lead import, as a spreadsheet carries it. */
export interface LeadImportRowInput {
  name: string;
  company?: string;
  email?: string;
  phone: string;
  source?: string;
  stage?: string;
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  value?: number;
  requirements?: string;
  notes?: string;
  /** Owner by name or work email; blank means the importer. */
  owner?: string;
}

/**
 * What an import did, or would do.
 *
 * `ready` is what passed every check; `imported` is what was actually written,
 * and stays 0 on a dry run. A row that failed is listed rather than fixed —
 * quietly correcting forty rows of five hundred is worse than saying which
 * forty were left out.
 */
export interface LeadImportResultDto {
  imported: number;
  ready: number;
  errors: Array<{ row: number; name: string; reason: string }>;
  dryRun?: boolean;
}

/** `/api/leads/report?date=` — the day's lead work, unshaped. */
export interface SalesReportDto {
  date: string;
  items: SalesReportLeadDto[];
}

/** A lead that can still become a project — what the project form's picker shows. */
export interface ConvertibleLeadDto {
  id: string;
  code: string | null;
  /** Contact person. */
  name: string;
  company: string | null;
  dealTitle: string | null;
  stage: string;
  value: number;
  phone: string | null;
  email: string | null;
  departmentName: string;
  ownerName: string | null;
}

/** One recorded change to a task, from the audit trail. */
export interface TaskActivityEntryDto {
  id: string;
  /** CREATE | UPDATE | TASK_ASSIGN | UNASSIGN | DELETE */
  action: string;
  userName: string;
  createdAt: string;
  changes: Array<{ field: string; from: string | null; to: string | null }>;
  /**
   * On a status change: how long the task sat in the status it just left,
   * measured from the previous status change (or from when it was created).
   */
  heldMs: number | null;
}

/** A task's whole history: what changed, who changed it, and time booked. */
export interface TaskActivityDto {
  task: { id: string; title: string; status: string; createdAt: string };
  /** Newest first. */
  entries: TaskActivityEntryDto[];
  /** How long it has been sitting in the status it is in now. */
  inCurrentStatusMs: number;
  timeLogs: Array<{
    id: string;
    date: string;
    hours: number;
    description: string | null;
    userName: string;
  }>;
  bookedHours: number;
}

/** A file the project inherited from the lead it was won from. */
export interface LeadSourcedDocumentDto {
  id: string;
  name: string;
  url: string;
  /** Where on the lead it came from — "Lead attachment", "Call · 12 Aug". */
  source: string;
  createdAt: string;
}
