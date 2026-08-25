import { Router } from 'express';
import { z } from 'zod';
import type { LeadDto, LeadNoteDto, LeadOptionsDto } from '../../../../shared/types/src/index';
import { asyncHandler, forbidden, notFound, parseBody, validationError } from '../lib/errors';
import { pageArgs, pageResponse, readPageParams, searchFilter } from '../lib/pagination';
import { prisma } from '../lib/prisma';
import {
  authenticate,
  requireRole,
  resolveDepartmentScope,
  teamScopeIds,
  type AuthUser,
} from '../middleware/auth';
import { recordAudit } from '../services/audit';

const DEFAULT_SOURCES = ['WEBSITE', 'REFERRAL', 'COLD_CALL', 'SOCIAL', 'EVENT', 'OTHER'];
const DEFAULT_OPEN_STAGES = [
  'NEW',
  'NOT_CONNECTED',
  'CONTACTED',
  'QUALIFIED',
  'PROPOSAL',
  'NDA_SLA',
  'FRD',
  'SOW',
  'ON_HOLD',
];
const TERMINAL_STAGES = ['WON', 'LOST'];

/**
 * Built-in vocabulary merged with manager-added custom options.
 * Exported so the dashboard can order its pipeline by the same stage list the
 * pipeline board uses — two orderings would drift apart.
 */
export async function getLeadOptions(): Promise<Omit<LeadOptionsDto, 'departmentId'>> {
  const custom = await prisma.leadOption.findMany({ orderBy: { createdAt: 'asc' } });
  const customSources = custom.filter((o) => o.kind === 'SOURCE').map((o) => o.value);
  const customStages = custom.filter((o) => o.kind === 'STAGE').map((o) => o.value);
  return {
    sources: [...DEFAULT_SOURCES, ...customSources],
    // Custom stages are working stages — they sit before the terminal ones.
    stages: [...DEFAULT_OPEN_STAGES, ...customStages, ...TERMINAL_STAGES],
    custom: custom.map((o) => ({
      id: o.id,
      kind: o.kind as 'SOURCE' | 'STAGE',
      value: o.value,
    })),
  };
}

/** How many leads currently sit on a given source/stage value. */
function leadsUsing(kind: string, value: string) {
  return prisma.lead.count({
    where: kind === 'SOURCE' ? { source: value } : { stage: value },
  });
}

async function assertValidVocabulary(source?: string, stage?: string) {
  if (!source && !stage) return;
  const options = await getLeadOptions();
  if (source && !options.sources.includes(source)) {
    throw validationError(`Unknown source "${source}". A manager can add it from the dropdown.`);
  }
  if (stage && !options.stages.includes(stage)) {
    throw validationError(`Unknown stage "${stage}". A manager can add it from the dropdown.`);
  }
}

const ATTACHMENT_RE = /^data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/;

// Sales pipeline. CEO sees every lead, managers their department's leads,
// employees only the leads assigned to them. All roles may create leads;
// deleting is manager/CEO only.
export const leadsRouter = Router();
leadsRouter.use(authenticate);

const leadInclude = {
  department: { select: { id: true, name: true } },
  assignee: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  project: { select: { id: true, name: true, code: true } },
  activities: {
    orderBy: { occurredAt: 'desc' as const },
    take: 30,
    include: { user: { select: { name: true } } },
  },
  followUps: {
    orderBy: { scheduledAt: 'asc' as const },
    include: {
      createdBy: { select: { name: true } },
      assignedTo: { select: { id: true, name: true } },
    },
  },
} as const;

interface LeadRecord {
  id: string;
  code: string | null;
  name: string;
  company: string | null;
  dealTitle: string | null;
  email: string | null;
  phone: string | null;
  source: string;
  stage: string;
  priority: string;
  value: number;
  requirements: string | null;
  lostReason: string | null;
  notes: string | null;
  attachmentName: string | null;
  attachmentUrl: string | null;
  nextFollowUp: Date | null;
  lastContactedAt: Date | null;
  departmentId: string;
  createdAt: Date;
  department: { id: string; name: string };
  assignee: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  project: { id: string; name: string; code: string | null } | null;
  activities: Array<{
    id: string;
    type: string;
    status: string | null;
    outcome: string | null;
    durationMins: number | null;
    note: string | null;
    attachmentName: string | null;
    attachmentUrl: string | null;
    occurredAt: Date;
    createdAt: Date;
    user: { name: string } | null;
  }>;
  followUps: Array<{
    id: string;
    type: string;
    scheduledAt: Date;
    note: string | null;
    status: string;
    completedAt: Date | null;
    assignedTo: { id: string; name: string } | null;
    createdBy: { name: string } | null;
  }>;
}

function toLeadDto(lead: LeadRecord): LeadDto {
  // Activities arrive newest-first, so the first one carrying real text is the
  // latest note. SYSTEM rows are auto-generated ("Stage changed: …") and are
  // not something a person wrote, so they are skipped.
  const noteEntry = lead.activities.find((a) => a.type !== 'SYSTEM' && a.note?.trim());
  const lastNote: LeadNoteDto | null = noteEntry
    ? {
        text: noteEntry.note!.trim(),
        userName: noteEntry.user?.name ?? null,
        at: noteEntry.occurredAt.toISOString(),
      }
    : lead.notes?.trim()
      ? { text: lead.notes.trim(), userName: null, at: lead.createdAt.toISOString() }
      : null;

  // "Last touched" covers any timeline entry, including the system ones.
  const lastActivityAt = lead.activities[0]?.occurredAt ?? lead.lastContactedAt;

  // The surfaced "next follow-up" is the earliest pending scheduled one,
  // falling back to the legacy per-lead date.
  const nextPending = lead.followUps
    .filter((f) => f.status === 'PENDING')
    .map((f) => f.scheduledAt)
    .sort((a, b) => a.getTime() - b.getTime())[0];

  return {
    id: lead.id,
    code: lead.code,
    name: lead.name,
    company: lead.company,
    dealTitle: lead.dealTitle,
    email: lead.email,
    phone: lead.phone,
    source: lead.source,
    stage: lead.stage,
    priority: lead.priority as LeadDto['priority'],
    value: lead.value,
    requirements: lead.requirements,
    lostReason: lead.lostReason,
    notes: lead.notes,
    attachmentName: lead.attachmentName,
    attachmentUrl: lead.attachmentUrl,
    nextFollowUp: (nextPending ?? lead.nextFollowUp)?.toISOString() ?? null,
    lastContactedAt: lead.lastContactedAt?.toISOString() ?? null,
    departmentId: lead.departmentId,
    departmentName: lead.department.name,
    assignee: lead.assignee,
    createdBy: lead.createdBy,
    project: lead.project,
    lastNote,
    lastActivityAt: lastActivityAt?.toISOString() ?? null,
    activities: lead.activities.map((a) => ({
      id: a.id,
      type: a.type as LeadDto['activities'][number]['type'],
      status: a.status,
      outcome: a.outcome,
      durationMins: a.durationMins,
      note: a.note,
      userName: a.user?.name ?? 'Unknown',
      attachmentName: a.attachmentName,
      attachmentUrl: a.attachmentUrl,
      occurredAt: a.occurredAt.toISOString(),
      createdAt: a.createdAt.toISOString(),
    })),
    followUps: lead.followUps.map((f) => ({
      id: f.id,
      type: f.type as LeadDto['followUps'][number]['type'],
      scheduledAt: f.scheduledAt.toISOString(),
      note: f.note,
      status: f.status as LeadDto['followUps'][number]['status'],
      completedAt: f.completedAt?.toISOString() ?? null,
      assignee: f.assignedTo,
      createdByName: f.createdBy?.name ?? null,
    })),
    createdAt: lead.createdAt.toISOString(),
  };
}

/**
 * The comparable form of a phone number: digits only, last ten when longer.
 *
 * "+91 98100 11111", "098100 11111" and "9810011111" are the same person
 * writing their number three ways — treating them as three leads is how a
 * pipeline fills up with the same company three times.
 */
function phoneKeyOf(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/**
 * Refuses a second lead for a number that already has one, naming the lead
 * that holds it — being told "already exists" without being told *where* just
 * moves the search to someone else.
 */
async function assertPhoneFree(phone: string, exceptLeadId?: string): Promise<string> {
  const key = phoneKeyOf(phone);
  if (!key) return key;
  const existing = await prisma.lead.findFirst({
    where: { phoneKey: key, ...(exceptLeadId ? { id: { not: exceptLeadId } } : {}) },
    select: { code: true, name: true, company: true, assignee: { select: { name: true } } },
  });
  if (existing) {
    const who = existing.company ?? existing.name;
    const owner = existing.assignee ? ` (${existing.assignee.name})` : '';
    throw validationError(
      `That mobile number already belongs to ${existing.code ?? 'an existing lead'} — ${who}${owner}. Open that lead instead of creating a second one.`,
    );
  }
  return key;
}

async function nextLeadCode(): Promise<string> {
  const count = await prisma.lead.count();
  for (let i = 1; i <= 50; i++) {
    const code = `LD-${String(count + i).padStart(4, '0')}`;
    const clash = await prisma.lead.findUnique({ where: { code } });
    if (!clash) return code;
  }
  return `LD-${Date.now()}`;
}

/** LOST leads must carry a reason. */
function assertLostReason(stage: string | undefined, reason: string | null | undefined) {
  if (stage === 'LOST' && !reason?.trim()) {
    throw validationError('A lost reason is required when a lead is marked as Lost.');
  }
}

/**
 * Read scope: CEO everything, manager their department, employee their own
 * leads PLUS leads where a follow-up is assigned to them (they need the
 * lead context to work that follow-up). A team lead sees the same for
 * themselves AND for everyone reporting to them.
 */
async function leadScope(user: AuthUser) {
  if (user.role === 'SUPER_ADMIN') return {};
  if (user.role === 'MANAGER') return { departmentId: user.departmentId ?? '__none__' };
  const ids = await teamScopeIds(user);
  return {
    departmentId: user.departmentId ?? '__none__',
    OR: [
      { assigneeId: { in: ids } },
      { followUps: { some: { assignedToId: { in: ids } } } },
    ],
  };
}

/**
 * Loads a lead and enforces per-role access.
 * `mode` matters only for a TEAM_LEAD: they can READ their whole team's leads
 * but may only WRITE the ones they own themselves — editing a team member's
 * lead stays the member's (or the manager's) job. Defaults to 'write' so a new
 * call site is locked down unless it opts into the wider read scope.
 */
async function loadScopedLead(user: AuthUser, leadId: string, mode: 'read' | 'write' = 'write') {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, include: leadInclude });
  if (!lead) throw notFound('Lead not found.');
  if (user.role === 'MANAGER' && lead.departmentId !== user.departmentId) {
    throw forbidden('You can only manage leads in your own department.');
  }
  if (user.role === 'EMPLOYEE' || user.role === 'TEAM_LEAD') {
    // Employees reach their own leads, or leads carrying a follow-up that is
    // assigned to them; anything else behaves as missing. (Editing the lead
    // itself still requires being its owner — the assignee guard enforces it.)
    // A team lead reading gets the same test widened to their whole team.
    const ids =
      user.role === 'TEAM_LEAD' && mode === 'read' ? await teamScopeIds(user) : [user.id];
    const hasAssignedFollowUp = lead.followUps.some(
      (f) => f.assignedTo && ids.includes(f.assignedTo.id),
    );
    if (
      lead.departmentId !== user.departmentId ||
      (!(lead.assigneeId && ids.includes(lead.assigneeId)) && !hasAssignedFollowUp)
    ) {
      throw notFound('Lead not found.');
    }
  }
  return lead;
}

const SALES_DEPARTMENT = 'Sales';

/**
 * Which department a new lead belongs to.
 *
 * The form no longer asks: a lead is sales pipeline work by definition. Anyone
 * who has a department creates in their own — that keeps a marketing team
 * running its own pipeline working. The CEO belongs to no department, so their
 * leads land in the sales one.
 */
async function resolveLeadDepartment(user: AuthUser): Promise<string> {
  if (user.departmentId) return user.departmentId;
  const sales = await prisma.department.findUnique({
    where: { name: SALES_DEPARTMENT },
    select: { id: true },
  });
  if (!sales) {
    throw validationError(
      `No "${SALES_DEPARTMENT}" department exists yet — create it before adding leads.`,
    );
  }
  return sales.id;
}

async function validateAssignee(
  user: AuthUser,
  departmentId: string,
  assigneeId: string | null | undefined,
) {
  if (!assigneeId) return;
  if ((user.role === 'EMPLOYEE' || user.role === 'TEAM_LEAD') && assigneeId !== user.id) {
    throw forbidden('You can only assign leads to yourself.');
  }
  const assignee = await prisma.user.findUnique({ where: { id: assigneeId } });
  if (!assignee) throw validationError('Assignee does not exist.');
  if (assignee.departmentId !== departmentId) {
    throw forbidden('The assignee must belong to the lead department.');
  }
}

/**
 * The vocabulary plus the department a lead created by *this* caller would
 * land in. The form no longer asks for a department, but it still needs to
 * know whose names to offer as owner — and that has to be the same answer the
 * create handler will use, so both come from resolveLeadDepartment.
 */
async function leadOptionsFor(user: AuthUser): Promise<LeadOptionsDto> {
  const [options, departmentId] = await Promise.all([
    getLeadOptions(),
    resolveLeadDepartment(user),
  ]);
  return { ...options, departmentId };
}

leadsRouter.get(
  '/options',
  asyncHandler(async (req, res) => {
    res.json(await leadOptionsFor(req.user!));
  }),
);

const optionSchema = z.object({
  kind: z.enum(['SOURCE', 'STAGE']),
  value: z.string().trim().min(2).max(40),
});

// Growing the pipeline vocabulary is a supervisory action: the CEO, managers
// and team leads may add a source or stage. Employees pick from the list.
leadsRouter.post(
  '/options',
  requireRole('SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD'),
  asyncHandler(async (req, res) => {
    const body = parseBody(optionSchema, req.body);
    const options = await getLeadOptions();
    const existing = body.kind === 'SOURCE' ? options.sources : options.stages;
    if (existing.some((v) => v.toLowerCase() === body.value.toLowerCase())) {
      throw validationError(`"${body.value}" already exists.`);
    }

    await prisma.leadOption.create({ data: { kind: body.kind, value: body.value } });
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Lead',
      entityLabel: `${body.kind === 'SOURCE' ? 'Source' : 'Stage'} added: ${body.value}`,
      newValue: { kind: body.kind, value: body.value },
    });
    res.status(201).json(await leadOptionsFor(req.user!));
  }),
);

/**
 * Leads that can still become a project: open, and not already converted.
 *
 * Deliberately not department-scoped like the rest of the lead routes. A deal
 * is won by Sales and delivered by whoever builds it, so a technology manager
 * creating the project has to be able to name the lead it came from. It is
 * limited to whoever can create a project, and carries only what the picker
 * needs — no notes, no activity, no value of anyone else's pipeline.
 */
leadsRouter.get(
  '/convertible',
  requireRole('SUPER_ADMIN', 'MANAGER'),
  asyncHandler(async (_req, res) => {
    const leads = await prisma.lead.findMany({
      where: { stage: { not: 'LOST' }, project: null },
      select: {
        id: true,
        code: true,
        name: true,
        company: true,
        stage: true,
        value: true,
        phone: true,
        email: true,
        dealTitle: true,
        department: { select: { name: true } },
        assignee: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    res.json({
      items: leads.map((l) => ({
        id: l.id,
        code: l.code,
        name: l.name,
        company: l.company,
        dealTitle: l.dealTitle,
        stage: l.stage,
        value: l.value,
        phone: l.phone,
        email: l.email,
        departmentName: l.department.name,
        ownerName: l.assignee?.name ?? null,
      })),
    });
  }),
);

leadsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const requestedDept =
      typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined;
    // Rejects foreign departments for manager/employee with 403.
    resolveDepartmentScope(user, requestedDept);

    const str = (key: string) =>
      typeof req.query[key] === 'string' ? (req.query[key] as string) : undefined;
    const stage = str('stage');
    const assigneeId = str('assigneeId');
    const from = str('createdFrom');
    const to = str('createdTo');
    const lastActivity = str('lastActivity');

    const and: Array<Record<string, unknown>> = [];
    // leadScope() already carries an OR (own leads / assigned follow-ups), so
    // every extra OR group has to live under AND rather than overwrite it.
    and.push(await leadScope(user));
    const search = searchFilter(str('search'), ['name', 'company', 'dealTitle', 'email', 'code']);
    if (search) and.push(search);
    if (from) and.push({ createdAt: { gte: new Date(from) } });
    if (to) and.push({ createdAt: { lt: new Date(new Date(to).getTime() + 86400000) } });

    // Activity buckets, evaluated against the lead's timeline in SQL.
    if (lastActivity) {
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const DAY = 86400000;
      if (lastActivity === 'none') {
        and.push({ activities: { none: {} } });
      } else if (lastActivity === 'stale') {
        // Nothing logged in a fortnight — the leads going cold.
        and.push({
          activities: { none: { occurredAt: { gte: new Date(now.getTime() - 14 * DAY) } } },
        });
      } else {
        const since =
          lastActivity === 'today'
            ? startOfToday
            : lastActivity === 'week'
              ? new Date(startOfToday.getTime() - ((startOfToday.getDay() + 6) % 7) * DAY)
              : new Date(now.getFullYear(), now.getMonth(), 1);
        and.push({ activities: { some: { occurredAt: { gte: since } } } });
      }
    }

    const where = {
      ...(requestedDept ? { departmentId: requestedDept } : {}),
      ...(stage ? { stage } : {}),
      ...(assigneeId ? { assigneeId } : {}),
      AND: and,
    };

    const params = readPageParams(req);
    const [total, leads] = await Promise.all([
      prisma.lead.count({ where }),
      prisma.lead.findMany({
        where,
        include: leadInclude,
        orderBy: { createdAt: 'desc' },
        ...pageArgs(params),
      }),
    ]);
    res.json(pageResponse(leads.map(toLeadDto), total, params));
  }),
);

leadsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const lead = await loadScopedLead(req.user!, req.params.id, 'read');
    res.json({ item: toLeadDto(lead) });
  }),
);

const createSchema = z.object({
  name: z.string().trim().min(2).max(100),
  company: z.string().trim().max(100).optional(),
  dealTitle: z.string().trim().max(120).optional(),
  email: z.string().trim().toLowerCase().email().optional(),
  phone: z.string().trim().min(5).max(20),
  source: z.string().trim().min(2).max(40).optional(),
  stage: z.string().trim().min(2).max(40).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  value: z.number().int().min(0).max(1000000000).optional(),
  requirements: z.string().trim().max(2000).optional(),
  lostReason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
  attachmentName: z.string().trim().max(200).optional(),
  attachmentUrl: z.string().regex(ATTACHMENT_RE).max(15_000_000).optional(),
  nextFollowUp: z.string().datetime().optional(),
  assigneeId: z.string().optional(),
});

leadsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(createSchema, req.body);

    // Leads live in the sales pipeline, so the department is not a question the
    // person filling the form should be asked. Somebody inside sales creates it
    // in their own department; the CEO, who sits outside every department,
    // creates it in the sales one.
    const departmentId = await resolveLeadDepartment(user);

    // Employees and leads always own what they enter. For anyone else the
    // creator is the default owner — the common case is "I took this call" —
    // but they may hand it to someone else in the same breath.
    const assigneeId =
      user.role === 'EMPLOYEE' || user.role === 'TEAM_LEAD'
        ? user.id
        : body.assigneeId !== undefined
          ? body.assigneeId
          : user.departmentId === departmentId
            ? user.id
            : null;
    await validateAssignee(user, departmentId, assigneeId);
    await assertValidVocabulary(body.source, body.stage);
    assertLostReason(body.stage, body.lostReason);

    const phoneKey = await assertPhoneFree(body.phone);

    const code = await nextLeadCode();
    const created = await prisma.lead.create({
      data: {
        code,
        name: body.name,
        company: body.company ?? null,
        dealTitle: body.dealTitle ?? null,
        email: body.email ?? null,
        phone: body.phone,
        source: body.source ?? 'OTHER',
        stage: body.stage ?? 'NEW',
        priority: body.priority ?? 'MEDIUM',
        value: body.value ?? 0,
        requirements: body.requirements ?? null,
        lostReason: body.lostReason ?? null,
        notes: body.notes ?? null,
        attachmentName: body.attachmentName ?? null,
        attachmentUrl: body.attachmentUrl ?? null,
        nextFollowUp: body.nextFollowUp ? new Date(body.nextFollowUp) : null,
        phoneKey,
        departmentId,
        assigneeId,
        createdById: user.id,
        // The form's "Next Follow-up" is a real scheduled follow-up, so it
        // shows up in the Follow-up work queue alongside manually added ones.
        followUps: body.nextFollowUp
          ? {
              create: {
                type: 'CALL',
                scheduledAt: new Date(body.nextFollowUp),
                assignedToId: assigneeId ?? user.id,
                createdById: user.id,
              },
            }
          : undefined,
      },
      include: leadInclude,
    });

    const dto = toLeadDto(created);
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Lead',
      entityId: created.id,
      entityLabel: `${code} — ${created.name}${created.company ? ` (${created.company})` : ''}`,
      departmentId,
      newValue: {
        stage: dto.stage,
        source: dto.source,
        value: dto.value,
        assignee: dto.assignee?.name ?? null,
      },
    });
    res.status(201).json({ item: dto });
  }),
);

const updateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  company: z.string().trim().max(100).nullable().optional(),
  dealTitle: z.string().trim().max(120).nullable().optional(),
  email: z.string().trim().toLowerCase().email().nullable().optional(),
  // Phone is mandatory — it can be changed but never removed.
  phone: z.string().trim().min(5).max(20).optional(),
  source: z.string().trim().min(2).max(40).optional(),
  stage: z.string().trim().min(2).max(40).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  value: z.number().int().min(0).max(1000000000).optional(),
  requirements: z.string().trim().max(2000).nullable().optional(),
  lostReason: z.string().trim().max(500).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  attachmentName: z.string().trim().max(200).nullable().optional(),
  attachmentUrl: z.string().regex(ATTACHMENT_RE).max(15_000_000).nullable().optional(),
  nextFollowUp: z.string().datetime().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
});

leadsRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(updateSchema, req.body);
    const lead = await loadScopedLead(user, req.params.id);

    const effectiveAssigneeId =
      body.assigneeId === undefined ? lead.assigneeId : body.assigneeId;
    if (
      (user.role === 'EMPLOYEE' || user.role === 'TEAM_LEAD') &&
      effectiveAssigneeId !== user.id
    ) {
      throw forbidden('You can only assign leads to yourself.');
    }
    await validateAssignee(user, lead.departmentId, effectiveAssigneeId);
    await assertValidVocabulary(body.source, body.stage);

    // Changing the number has to clear the same bar as entering one.
    const phoneKey =
      body.phone !== undefined && phoneKeyOf(body.phone) !== (lead.phoneKey ?? '')
        ? await assertPhoneFree(body.phone, lead.id)
        : lead.phoneKey;

    // A deal is not won until there is a project to deliver. Letting the stage
    // move on its own is how a pipeline fills with wins nobody is working on.
    if (body.stage === 'WON' && lead.stage !== 'WON' && !lead.project) {
      throw validationError(
        'Create the project first — a lead is marked won by converting it, from the Won column or the lead itself.',
      );
    }

    const effectiveStage = body.stage ?? lead.stage;
    const effectiveLostReason =
      body.lostReason === undefined ? lead.lostReason : body.lostReason;
    assertLostReason(effectiveStage, effectiveLostReason);

    // Manual stage moves land in the lead's timeline as "Old → New".
    if (body.stage && body.stage !== lead.stage) {
      await prisma.leadActivity.create({
        data: {
          leadId: lead.id,
          userId: user.id,
          type: 'SYSTEM',
          note: `Stage changed: ${lead.stage} → ${body.stage}${
            body.stage === 'LOST' && effectiveLostReason ? ` (reason: ${effectiveLostReason})` : ''
          }`,
        },
      });
    }

    // Editing "Next Follow-up" reschedules the earliest pending follow-up (or
    // schedules one) so the work queue always matches what the lead shows.
    if (body.nextFollowUp) {
      const when = new Date(body.nextFollowUp);
      const pending = lead.followUps.find((f) => f.status === 'PENDING');
      if (pending) {
        if (pending.scheduledAt.getTime() !== when.getTime()) {
          await prisma.followUp.update({
            where: { id: pending.id },
            data: { scheduledAt: when },
          });
        }
      } else {
        await prisma.followUp.create({
          data: {
            leadId: lead.id,
            type: 'CALL',
            scheduledAt: when,
            assignedToId: effectiveAssigneeId ?? user.id,
            createdById: user.id,
          },
        });
      }
    }

    const updated = await prisma.lead.update({
      where: { id: lead.id },
      data: {
        name: body.name ?? lead.name,
        company: body.company === undefined ? lead.company : body.company,
        dealTitle: body.dealTitle === undefined ? lead.dealTitle : body.dealTitle,
        email: body.email === undefined ? lead.email : body.email,
        phone: body.phone ?? lead.phone,
        phoneKey,
        source: body.source ?? lead.source,
        stage: body.stage ?? lead.stage,
        priority: body.priority ?? lead.priority,
        value: body.value ?? lead.value,
        requirements: body.requirements === undefined ? lead.requirements : body.requirements,
        lostReason: effectiveLostReason,
        notes: body.notes === undefined ? lead.notes : body.notes,
        attachmentName:
          body.attachmentName === undefined ? lead.attachmentName : body.attachmentName,
        attachmentUrl:
          body.attachmentUrl === undefined ? lead.attachmentUrl : body.attachmentUrl,
        nextFollowUp:
          body.nextFollowUp === undefined
            ? lead.nextFollowUp
            : body.nextFollowUp
              ? new Date(body.nextFollowUp)
              : null,
        assigneeId: effectiveAssigneeId,
      },
      include: leadInclude,
    });

    const dto = toLeadDto(updated);
    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Lead',
      entityId: lead.id,
      entityLabel: `${updated.name}${updated.company ? ` (${updated.company})` : ''}`,
      departmentId: lead.departmentId,
      oldValue: {
        stage: lead.stage,
        value: lead.value,
        assignee: lead.assignee?.name ?? null,
        nextFollowUp: lead.nextFollowUp?.toISOString() ?? null,
      },
      newValue: {
        stage: dto.stage,
        value: dto.value,
        assignee: dto.assignee?.name ?? null,
        nextFollowUp: dto.nextFollowUp,
      },
    });
    res.json({ item: dto });
  }),
);

// Allowed structured fields per activity type. Logging an activity NEVER
// changes the lead's stage — stage moves happen explicitly on the pipeline.
const ACTIVITY_STATUS: Record<string, string[]> = {
  CALL: ['CONNECTED', 'NO_ANSWER', 'BUSY', 'WRONG_NUMBER'],
  MEETING: ['SCHEDULED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'],
  EMAIL: ['SENT', 'REPLIED', 'NO_RESPONSE'],
  WHATSAPP: ['SENT', 'REPLIED', 'NO_RESPONSE'],
};
const CALL_OUTCOMES = ['INTERESTED', 'NOT_INTERESTED', 'NEEDS_FOLLOW_UP', 'NO_DECISION'];
const CONTACT_TYPES = ['CALL', 'MEETING', 'EMAIL', 'WHATSAPP'];

const activitySchema = z.object({
  type: z.enum(['CALL', 'MEETING', 'EMAIL', 'WHATSAPP', 'NOTE', 'OTHER']).optional(),
  status: z.string().trim().max(30).optional(),
  outcome: z.string().trim().max(30).optional(),
  durationMins: z.number().int().min(0).max(1440).optional(),
  note: z.string().trim().max(1000).optional(),
  occurredAt: z.string().datetime().optional(),
  attachmentName: z.string().trim().max(200).optional(),
  attachmentUrl: z.string().regex(ATTACHMENT_RE).max(15_000_000).optional(),
});

leadsRouter.post(
  '/:id/activities',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(activitySchema, req.body);
    const lead = await loadScopedLead(user, req.params.id);

    const type = body.type ?? 'NOTE';
    const allowedStatuses = ACTIVITY_STATUS[type] ?? [];
    if (body.status && !allowedStatuses.includes(body.status)) {
      throw validationError(`"${body.status}" is not a valid status for a ${type} activity.`);
    }
    if (body.outcome && type !== 'CALL') {
      throw validationError('Outcome only applies to call activities.');
    }
    if (body.outcome && !CALL_OUTCOMES.includes(body.outcome)) {
      throw validationError(`"${body.outcome}" is not a valid call outcome.`);
    }
    if (body.durationMins !== undefined && !['CALL', 'MEETING'].includes(type)) {
      throw validationError('Duration only applies to calls and meetings.');
    }
    if ((type === 'NOTE' || type === 'OTHER') && !body.note?.trim()) {
      throw validationError('A note is required for this activity type.');
    }
    if (!body.note?.trim() && !body.status) {
      throw validationError('Log something — a status or a note.');
    }

    await prisma.leadActivity.create({
      data: {
        leadId: lead.id,
        userId: user.id,
        type,
        status: body.status ?? null,
        outcome: body.outcome ?? null,
        durationMins: body.durationMins ?? null,
        note: body.note?.trim() || null,
        occurredAt: body.occurredAt ? new Date(body.occurredAt) : new Date(),
        attachmentName: body.attachmentName ?? null,
        attachmentUrl: body.attachmentUrl ?? null,
      },
    });
    // Only real contact touches update "last contacted".
    if (CONTACT_TYPES.includes(type)) {
      await prisma.lead.update({
        where: { id: lead.id },
        data: { lastContactedAt: new Date() },
      });
    }

    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Lead',
      entityId: lead.id,
      entityLabel: `${lead.name} — ${type.toLowerCase()} activity logged`,
      departmentId: lead.departmentId,
      newValue: {
        type,
        status: body.status ?? null,
        outcome: body.outcome ?? null,
        durationMins: body.durationMins ?? null,
        note: body.note ?? null,
      },
    });
    res.status(201).json({ item: toLeadDto(await freshLead(lead.id)) });
  }),
);

// ---- Scheduled follow-ups ----

const FOLLOWUP_LABEL: Record<string, string> = {
  CALL: 'Call',
  SMS: 'SMS',
  EMAIL: 'Email',
  WHATSAPP: 'WhatsApp',
  MEETING: 'Meeting',
  OTHER: 'Other',
};

async function freshLead(leadId: string) {
  return prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: leadInclude });
}

const followUpCreateSchema = z.object({
  type: z.enum(['CALL', 'SMS', 'EMAIL', 'WHATSAPP', 'MEETING', 'OTHER']),
  scheduledAt: z.string().datetime(),
  note: z.string().trim().max(500).optional(),
  assigneeId: z.string().optional(),
});

leadsRouter.post(
  '/:id/follow-ups',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(followUpCreateSchema, req.body);
    const lead = await loadScopedLead(user, req.params.id);

    // Default owner: the lead's assignee, else the creator.
    const assignedToId = body.assigneeId ?? lead.assignee?.id ?? user.id;
    await validateAssignee(user, lead.departmentId, assignedToId);

    await prisma.followUp.create({
      data: {
        leadId: lead.id,
        type: body.type,
        scheduledAt: new Date(body.scheduledAt),
        note: body.note ?? null,
        assignedToId,
        createdById: user.id,
      },
    });
    await recordAudit(req, {
      action: 'CREATE',
      entityType: 'Lead',
      entityId: lead.id,
      entityLabel: `${lead.name} — ${FOLLOWUP_LABEL[body.type]} follow-up scheduled`,
      departmentId: lead.departmentId,
      newValue: { type: body.type, scheduledAt: body.scheduledAt, note: body.note ?? null },
    });
    res.status(201).json({ item: toLeadDto(await freshLead(lead.id)) });
  }),
);

const followUpUpdateSchema = z.object({
  type: z.enum(['CALL', 'SMS', 'EMAIL', 'WHATSAPP', 'MEETING', 'OTHER']).optional(),
  scheduledAt: z.string().datetime().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  status: z.enum(['PENDING', 'COMPLETED', 'CANCELLED']).optional(),
  assigneeId: z.string().optional(),
});

leadsRouter.patch(
  '/:id/follow-ups/:fid',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = parseBody(followUpUpdateSchema, req.body);
    const lead = await loadScopedLead(user, req.params.id);

    const followUp = await prisma.followUp.findUnique({ where: { id: req.params.fid } });
    if (!followUp || followUp.leadId !== lead.id) throw notFound('Follow-up not found.');

    if (body.assigneeId) {
      await validateAssignee(user, lead.departmentId, body.assigneeId);
    }

    const newStatus = body.status ?? followUp.status;
    await prisma.followUp.update({
      where: { id: followUp.id },
      data: {
        type: body.type ?? followUp.type,
        scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : followUp.scheduledAt,
        note: body.note === undefined ? followUp.note : body.note,
        assignedToId: body.assigneeId ?? followUp.assignedToId,
        status: newStatus,
        // Completing stamps the time; reopening or cancelling clears it.
        completedAt: newStatus === 'COMPLETED' ? (followUp.completedAt ?? new Date()) : null,
      },
    });

    // Completion lands in the lead's timeline.
    if (newStatus === 'COMPLETED' && followUp.status !== 'COMPLETED') {
      await prisma.leadActivity.create({
        data: {
          leadId: lead.id,
          userId: user.id,
          type: 'SYSTEM',
          note: `Follow-up completed — ${FOLLOWUP_LABEL[body.type ?? followUp.type]}${
            followUp.note ? `: ${followUp.note}` : ''
          }`,
        },
      });
      await prisma.lead.update({
        where: { id: lead.id },
        data: { lastContactedAt: new Date() },
      });
    }

    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Lead',
      entityId: lead.id,
      entityLabel: `${lead.name} — follow-up ${newStatus.toLowerCase()}`,
      departmentId: lead.departmentId,
      oldValue: { status: followUp.status },
      newValue: { status: newStatus },
    });
    res.json({ item: toLeadDto(await freshLead(lead.id)) });
  }),
);

leadsRouter.delete(
  '/:id/follow-ups/:fid',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const lead = await loadScopedLead(user, req.params.id);
    const followUp = await prisma.followUp.findUnique({ where: { id: req.params.fid } });
    if (!followUp || followUp.leadId !== lead.id) throw notFound('Follow-up not found.');

    await prisma.followUp.delete({ where: { id: followUp.id } });
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'Lead',
      entityId: lead.id,
      entityLabel: `${lead.name} — follow-up removed`,
      departmentId: lead.departmentId,
      oldValue: { type: followUp.type, scheduledAt: followUp.scheduledAt.toISOString() },
    });
    res.json({ item: toLeadDto(await freshLead(lead.id)) });
  }),
);

leadsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    // Deleting is a supervisory action: managers and the CEO across their
    // scope, and a team lead across the leads their team owns. Employees
    // cannot delete — not even their own.
    if (user.role === 'EMPLOYEE') {
      throw forbidden('Only team leads and managers can delete leads.');
    }
    // 'read' scope: a lead may remove anything their team owns, which is wider
    // than the 'write' scope used for editing a colleague's lead.
    const lead = await loadScopedLead(user, req.params.id, 'read');

    await prisma.lead.delete({ where: { id: lead.id } });
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'Lead',
      entityId: lead.id,
      entityLabel: `${lead.name}${lead.company ? ` (${lead.company})` : ''}`,
      departmentId: lead.departmentId,
      oldValue: { stage: lead.stage, value: lead.value },
    });
    res.status(204).end();
  }),
);

// ---- Editing and removing custom pipeline values ----
// Only rows in LeadOption can be reached here, and only custom values have a
// row — the built-in sources and stages are constants, so they have no id and
// can never be renamed or deleted.

const optionUpdateSchema = z.object({
  value: z.string().trim().min(2).max(40),
});

leadsRouter.patch(
  '/options/:id',
  requireRole('SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD'),
  asyncHandler(async (req, res) => {
    const body = parseBody(optionUpdateSchema, req.body);
    const option = await prisma.leadOption.findUnique({ where: { id: req.params.id } });
    if (!option) throw notFound('That option does not exist, or is a built-in value.');

    const options = await getLeadOptions();
    const siblings = option.kind === 'SOURCE' ? options.sources : options.stages;
    if (
      siblings.some(
        (v) => v.toLowerCase() === body.value.toLowerCase() && v !== option.value,
      )
    ) {
      throw validationError(`"${body.value}" already exists.`);
    }

    // Leads store the value itself, so a rename has to carry them along —
    // otherwise they would point at a word that is no longer in the vocabulary
    // and would fail validation on their next save.
    await prisma.$transaction([
      prisma.leadOption.update({ where: { id: option.id }, data: { value: body.value } }),
      option.kind === 'SOURCE'
        ? prisma.lead.updateMany({
            where: { source: option.value },
            data: { source: body.value },
          })
        : prisma.lead.updateMany({
            where: { stage: option.value },
            data: { stage: body.value },
          }),
    ]);

    await recordAudit(req, {
      action: 'UPDATE',
      entityType: 'Lead',
      entityId: option.id,
      entityLabel: `${option.kind === 'SOURCE' ? 'Source' : 'Stage'} renamed`,
      oldValue: { value: option.value },
      newValue: { value: body.value },
    });
    res.json(await leadOptionsFor(req.user!));
  }),
);

leadsRouter.delete(
  '/options/:id',
  requireRole('SUPER_ADMIN', 'MANAGER', 'TEAM_LEAD'),
  asyncHandler(async (req, res) => {
    const option = await prisma.leadOption.findUnique({ where: { id: req.params.id } });
    if (!option) throw notFound('That option does not exist, or is a built-in value.');

    // Removing a value that leads still sit on would strand them on a stage the
    // pipeline no longer knows about, so it is refused with a count instead.
    const inUse = await leadsUsing(option.kind, option.value);
    if (inUse > 0) {
      throw validationError(
        `${inUse} lead${inUse === 1 ? '' : 's'} still use "${option.value}" — move ${
          inUse === 1 ? 'it' : 'them'
        } elsewhere first.`,
      );
    }

    await prisma.leadOption.delete({ where: { id: option.id } });
    await recordAudit(req, {
      action: 'DELETE',
      entityType: 'Lead',
      entityId: option.id,
      entityLabel: `${option.kind === 'SOURCE' ? 'Source' : 'Stage'} removed: ${option.value}`,
      oldValue: { kind: option.kind, value: option.value },
    });
    res.json(await leadOptionsFor(req.user!));
  }),
);
