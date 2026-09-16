// Development seed data. Idempotent: wipes and recreates everything.
// All accounts share SEED_PASSWORD (default "Password123!") — dev only.
import { PrismaClient } from '@prisma/client';
import { DEFAULT_TARGET_HOURS } from '../src/lib/workdayPolicy';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();
const password = process.env.SEED_PASSWORD ?? 'Password123!';

async function main() {
  const passwordHash = await bcrypt.hash(password, 10);

  await prisma.auditLog.deleteMany();
  await prisma.leadActivity.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.task.deleteMany();
  await prisma.milestoneAllocation.deleteMany();
  await prisma.milestone.deleteMany();
  await prisma.projectAssignment.deleteMany();
  await prisma.project.deleteMany();
  await prisma.user.deleteMany();
  await prisma.department.deleteMany();

  const departmentNames = ['Sales', 'Technology', 'HR', 'Finance', 'Marketing', 'Operations'];
  const departments: Record<string, { id: string }> = {};
  for (const name of departmentNames) {
    departments[name] = await prisma.department.create({
      data: { name, description: `${name} department` },
    });
  }

  // Team leads are listed before the employees reporting to them so the
  // teamLead lookup below always resolves.
  const users: Array<{
    name: string;
    email: string;
    role: 'SUPER_ADMIN' | 'MANAGER' | 'TEAM_LEAD' | 'EMPLOYEE';
    title: string;
    department?: string;
    /** Email of the TEAM_LEAD this member reports to (employees). */
    /** Emails of the TEAM_LEADs this member reports to (employees). */
    teamLeads?: string[];
    /** Email of the MANAGER this member reports to (team leads). */
    manager?: string;
  }> = [
    { name: 'Sarah Chen', email: 'ceo@example.com', role: 'SUPER_ADMIN', title: 'Chief Executive Officer' },
    { name: 'Rahul Sharma', email: 'sales.manager@example.com', role: 'MANAGER', title: 'Sales Manager', department: 'Sales' },
    { name: 'Priya Verma', email: 'tech.manager@example.com', role: 'MANAGER', title: 'Project Manager', department: 'Technology' },
    { name: 'Sneha Iyer', email: 'hr.manager@example.com', role: 'MANAGER', title: 'HR Manager', department: 'HR' },
    { name: 'Vikram Joshi', email: 'sales.tl@example.com', role: 'TEAM_LEAD', title: 'Sales Team Lead', department: 'Sales', manager: 'sales.manager@example.com' },
    { name: 'Ananya Rao', email: 'tech.tl@example.com', role: 'TEAM_LEAD', title: 'Tech Team Lead', department: 'Technology', manager: 'tech.manager@example.com' },
    { name: 'Amit Kumar', email: 'sales.employee@example.com', role: 'EMPLOYEE', title: 'Sales Executive', department: 'Sales', teamLeads: ['sales.tl@example.com'] },
    { name: 'Neha Gupta', email: 'neha.sales@example.com', role: 'EMPLOYEE', title: 'Sales Executive', department: 'Sales', teamLeads: ['sales.tl@example.com'] },
    { name: 'Arjun Mehta', email: 'tech.employee@example.com', role: 'EMPLOYEE', title: 'Developer', department: 'Technology', teamLeads: ['tech.tl@example.com'] },
    { name: 'Karan Singh', email: 'karan.tech@example.com', role: 'EMPLOYEE', title: 'QA Engineer', department: 'Technology', teamLeads: ['tech.tl@example.com'] },
    { name: 'Pooja Nair', email: 'pooja.hr@example.com', role: 'EMPLOYEE', title: 'HR Executive', department: 'HR' },
    { name: 'Riya Das', email: 'riya.hr@example.com', role: 'EMPLOYEE', title: 'HR Associate', department: 'HR' },
  ];

  const created: Record<string, { id: string }> = {};
  for (const u of users) {
    created[u.email] = await prisma.user.create({
      data: {
        name: u.name,
        email: u.email,
        passwordHash,
        role: u.role,
        title: u.title,
        departmentId: u.department ? departments[u.department].id : null,
        managerId: u.manager ? created[u.manager].id : null,
        teamLeadLinks: {
          create: (u.teamLeads ?? []).map((email) => ({
            leadId: created[email].id,
          })),
        },
      },
    });
  }

  const DAY = 24 * 60 * 60 * 1000;
  const inDays = (n: number) => new Date(Date.now() + n * DAY);
  const dayKey = (daysAgo: number) => {
    const d = inDays(-daysAgo);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  // Time bookings are collected here and written once at the end: a Workday is
  // unique per (user, date), so two projects booked on the same day have to be
  // merged into one workday rather than inserted twice.
  const bookings: Array<{
    userId: string;
    date: string;
    hours: number;
    taskId: string | null;
    projectId: string;
    description: string;
  }> = [];
  /** Hours already booked per user per day, so nobody logs a 30-hour Tuesday. */
  const dayLoad = new Map<string, number>();
  const MAX_DAY_HOURS = 8;

  /**
   * Spreads a project's used hours over real time logs. Without this the
   * header's "78h used" has nothing behind it, and the project's Time tab
   * would show an empty breakdown next to a non-zero total.
   */
  function bookHours(
    projectId: string,
    used: number,
    slots: Array<{ userId: string; taskId: string | null; label: string }>,
  ) {
    if (used <= 0 || slots.length === 0) return;
    let remaining = used;
    let i = 0;
    while (remaining > 0.01) {
      const slot = slots[i % slots.length];
      // Varied chunk sizes read like real bookings, not a machine's output.
      const chunk = Math.min(remaining, [4, 2.5, 3, 1.5][i % 4]);

      // Walk forward from yesterday until this person has room that day.
      let daysAgo = 1 + Math.floor(i / slots.length);
      let key = `${slot.userId}|${dayKey(daysAgo)}`;
      while ((dayLoad.get(key) ?? 0) + chunk > MAX_DAY_HOURS) {
        daysAgo++;
        key = `${slot.userId}|${dayKey(daysAgo)}`;
      }
      dayLoad.set(key, (dayLoad.get(key) ?? 0) + chunk);

      bookings.push({
        userId: slot.userId,
        date: dayKey(daysAgo),
        hours: chunk,
        taskId: slot.taskId,
        projectId,
        description: slot.label,
      });
      remaining -= chunk;
      i++;
    }
  }

  interface SeedMilestone {
    name: string;
    hours: number;
    status: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';
    team: Array<{ email: string; hours: number }>;
  }

  const projects: Array<{
    name: string;
    code: string;
    clientName: string;
    description: string;
    department: string;
    manager?: string;
    status: string;
    totalHours: number;
    usedHours: number;
    startDate: Date;
    deadline: Date;
    milestones: SeedMilestone[];
    tasks: Array<{
      title: string;
      assignee: string;
      status: string;
      milestone?: string;
      priority?: string;
    }>;
    changeRequests?: Array<{
      code: string;
      title: string;
      changeType: string;
      priority: string;
      status: string;
      additionalHours: number;
      additionalPrice?: number;
      milestone?: string;
      requestedBy: string;
    }>;
  }> = [
    {
      name: 'Website Revamp',
      code: 'PRJ-2026-001',
      clientName: 'Aura Lifestyle',
      description: 'Redesign the public marketing site.',
      department: 'Technology',
      manager: 'tech.manager@example.com',
      status: 'ACTIVE',
      totalHours: 240,
      usedHours: 164,
      startDate: inDays(-45),
      deadline: inDays(38),
      milestones: [
        { name: 'UI/UX Design', hours: 60, status: 'COMPLETED', team: [{ email: 'tech.employee@example.com', hours: 60 }] },
        { name: 'Beta Launch', hours: 120, status: 'IN_PROGRESS', team: [{ email: 'tech.employee@example.com', hours: 80 }, { email: 'karan.tech@example.com', hours: 40 }] },
        { name: 'QA & Handover', hours: 60, status: 'NOT_STARTED', team: [{ email: 'karan.tech@example.com', hours: 60 }] },
      ],
      tasks: [
        { title: 'Build new landing page', assignee: 'tech.employee@example.com', status: 'IN_PROGRESS', milestone: 'Beta Launch', priority: 'HIGH' },
        { title: 'Set up CI pipeline', assignee: 'tech.employee@example.com', status: 'DONE', milestone: 'UI/UX Design' },
        { title: 'Cross-browser QA pass', assignee: 'karan.tech@example.com', status: 'QA', milestone: 'QA & Handover' },
        { title: 'Landing page copy review', assignee: 'karan.tech@example.com', status: 'REVIEW', milestone: 'Beta Launch' },
        { title: 'Design responsive breakpoints', assignee: 'tech.employee@example.com', status: 'TODO', milestone: 'Beta Launch' },
        { title: 'Fix mobile nav overlap', assignee: 'tech.employee@example.com', status: 'BUG', milestone: 'Beta Launch', priority: 'HIGH' },
        { title: 'Hero image not loading on Safari', assignee: 'karan.tech@example.com', status: 'BUG', milestone: 'Beta Launch', priority: 'CRITICAL' },
      ],
      changeRequests: [
        { code: 'CR-001', title: 'Add SSO Login', changeType: 'SCOPE', priority: 'HIGH', status: 'APPROVED', additionalHours: 40, additionalPrice: 2500, milestone: 'Beta Launch', requestedBy: 'tech.manager@example.com' },
        { code: 'CR-002', title: 'Export PDF Feature', changeType: 'REQUIREMENT', priority: 'MEDIUM', status: 'APPROVED', additionalHours: 24, additionalPrice: 1200, milestone: 'QA & Handover', requestedBy: 'tech.manager@example.com' },
      ],
    },
    {
      name: 'Nova Data Migration',
      code: 'PRJ-2026-002',
      clientName: 'Nova Logistics',
      description: 'Migrate legacy warehouse data to the new platform.',
      department: 'Technology',
      manager: 'tech.manager@example.com',
      status: 'AT_RISK',
      totalHours: 300,
      usedHours: 310,
      startDate: inDays(-90),
      deadline: inDays(-4),
      milestones: [
        { name: 'Schema Mapping', hours: 100, status: 'COMPLETED', team: [{ email: 'tech.employee@example.com', hours: 100 }] },
        { name: 'Data Sync Phase 2', hours: 200, status: 'IN_PROGRESS', team: [{ email: 'tech.employee@example.com', hours: 120 }, { email: 'karan.tech@example.com', hours: 80 }] },
      ],
      tasks: [
        { title: 'Implement login flow', assignee: 'tech.employee@example.com', status: 'TODO', milestone: 'Data Sync Phase 2' },
      ],
    },
    {
      name: 'Q3 Sales Pipeline',
      code: 'PRJ-2026-003',
      clientName: 'Internal',
      description: 'Grow enterprise pipeline for Q3.',
      department: 'Sales',
      manager: 'sales.manager@example.com',
      status: 'ACTIVE',
      totalHours: 120,
      usedHours: 45,
      startDate: inDays(-20),
      deadline: inDays(52),
      milestones: [
        { name: 'Enterprise Outreach', hours: 70, status: 'IN_PROGRESS', team: [{ email: 'sales.employee@example.com', hours: 40 }, { email: 'neha.sales@example.com', hours: 30 }] },
        { name: 'Deal Closures', hours: 50, status: 'NOT_STARTED', team: [{ email: 'sales.employee@example.com', hours: 50 }] },
      ],
      tasks: [
        { title: 'Prepare enterprise prospect list', assignee: 'sales.employee@example.com', status: 'IN_PROGRESS', milestone: 'Enterprise Outreach' },
        { title: 'Follow up with Acme Corp', assignee: 'sales.employee@example.com', status: 'TODO', milestone: 'Enterprise Outreach' },
        { title: 'Update CRM pipeline stages', assignee: 'neha.sales@example.com', status: 'DONE', milestone: 'Enterprise Outreach' },
        { title: 'Proposal deck review', assignee: 'neha.sales@example.com', status: 'REVIEW', milestone: 'Enterprise Outreach' },
      ],
    },
    {
      name: 'Onboarding Portal',
      code: 'PRJ-2026-004',
      clientName: 'Internal',
      description: 'Digitize new-hire onboarding.',
      department: 'HR',
      manager: 'hr.manager@example.com',
      status: 'PLANNING',
      totalHours: 160,
      usedHours: 20,
      startDate: inDays(-7),
      deadline: inDays(80),
      milestones: [
        { name: 'Requirements', hours: 40, status: 'IN_PROGRESS', team: [{ email: 'pooja.hr@example.com', hours: 40 }] },
        { name: 'Vendor Selection', hours: 60, status: 'NOT_STARTED', team: [{ email: 'riya.hr@example.com', hours: 60 }] },
      ],
      tasks: [
        { title: 'Draft onboarding checklist', assignee: 'pooja.hr@example.com', status: 'IN_PROGRESS', milestone: 'Requirements' },
        { title: 'Collect policy documents', assignee: 'riya.hr@example.com', status: 'TODO', milestone: 'Vendor Selection' },
      ],
    },
    {
      name: 'CRM Consolidation',
      code: 'PRJ-2026-005',
      clientName: 'Nexus Corp',
      description: 'Merge regional CRM instances.',
      department: 'Sales',
      manager: 'sales.manager@example.com',
      status: 'ON_HOLD',
      totalHours: 100,
      usedHours: 30,
      startDate: inDays(-60),
      deadline: inDays(30),
      milestones: [
        { name: 'Audit Regional Data', hours: 50, status: 'IN_PROGRESS', team: [{ email: 'neha.sales@example.com', hours: 50 }] },
      ],
      tasks: [],
    },
    {
      name: 'Brand Refresh',
      code: 'PRJ-2026-006',
      clientName: 'Aura Lifestyle',
      description: 'Updated visual identity rollout.',
      department: 'Marketing',
      status: 'COMPLETED',
      totalHours: 80,
      usedHours: 78,
      startDate: inDays(-120),
      deadline: inDays(-30),
      milestones: [],
      tasks: [],
    },
  ];

  for (const p of projects) {
    const project = await prisma.project.create({
      data: {
        name: p.name,
        code: p.code,
        clientName: p.clientName,
        description: p.description,
        status: p.status,
        totalHours: p.totalHours,
        usedHours: p.usedHours,
        startDate: p.startDate,
        deadline: p.deadline,
        managerId: p.manager ? created[p.manager].id : null,
        departmentId: departments[p.department].id,
      },
    });

    const memberEmails = [...new Set(p.milestones.flatMap((m) => m.team.map((t) => t.email)))];
    for (const email of memberEmails) {
      await prisma.projectAssignment.create({
        data: { projectId: project.id, userId: created[email].id },
      });
    }
    const milestoneIds: Record<string, string> = {};
    for (let i = 0; i < p.milestones.length; i++) {
      const m = p.milestones[i];
      const milestone = await prisma.milestone.create({
        data: {
          projectId: project.id,
          name: m.name,
          hours: m.hours,
          order: i,
          status: m.status,
          allocations: {
            create: m.team.map((t) => ({ userId: created[t.email].id, hours: t.hours })),
          },
        },
      });
      milestoneIds[m.name] = milestone.id;
    }
    const taskSlots: Array<{ userId: string; taskId: string | null; label: string }> = [];
    for (const t of p.tasks) {
      const task = await prisma.task.create({
        data: {
          title: t.title,
          status: t.status,
          priority: t.priority ?? 'MEDIUM',
          departmentId: departments[p.department].id,
          projectId: project.id,
          milestoneId: t.milestone ? milestoneIds[t.milestone] : null,
          assigneeId: created[t.assignee].id,
          dueDate: inDays(7),
        },
      });
      taskSlots.push({
        userId: created[t.assignee].id,
        taskId: task.id,
        label: t.title,
      });
    }

    // Projects with no tasks yet still burned hours — book those against the
    // project itself, split between the people allocated to its milestones.
    bookHours(
      project.id,
      p.usedHours,
      taskSlots.length > 0
        ? taskSlots
        : memberEmails.map((email) => ({
            userId: created[email].id,
            taskId: null,
            label: `${p.name} — project work`,
          })),
    );
    for (const cr of p.changeRequests ?? []) {
      await prisma.changeRequest.create({
        data: {
          code: cr.code,
          projectId: project.id,
          title: cr.title,
          changeType: cr.changeType,
          priority: cr.priority,
          status: cr.status,
          additionalHours: cr.additionalHours,
          additionalPrice: cr.additionalPrice ?? null,
          milestoneId: cr.milestone ? milestoneIds[cr.milestone] : null,
          requestedById: created[cr.requestedBy].id,
        },
      });
      // Mirror the API flow: CR hours grow their target milestone.
      if (cr.milestone) {
        await prisma.milestone.update({
          where: { id: milestoneIds[cr.milestone] },
          data: { hours: { increment: cr.additionalHours } },
        });
      }
    }
  }

  // One workday per (user, date), carrying every log booked on it.
  const byDay = new Map<string, typeof bookings>();
  for (const b of bookings) {
    const key = `${b.userId}|${b.date}`;
    const list = byDay.get(key) ?? [];
    list.push(b);
    byDay.set(key, list);
  }
  for (const [key, entries] of byDay) {
    const [userId, date] = key.split('|');
    const hours = entries.reduce((sum, e) => sum + e.hours, 0);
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
  }
  console.log(`Seeded ${bookings.length} time logs across ${byDay.size} workdays.`);

  const leads: Array<{
    name: string;
    company: string;
    dealTitle: string;
    email?: string;
    phone?: string;
    source: string;
    stage: string;
    priority: string;
    value: number;
    assignee: string;
    nextFollowUp?: Date;
    followUpType?: string;
    lastContactedAt?: Date;
    notes?: string;
  }> = [
    { name: 'Rohan Kapoor', company: 'TechCorp India', dealTitle: 'Enterprise SaaS License', email: 'rohan@techcorp.in', phone: '+91 98100 11111', source: 'WEBSITE', stage: 'NEW', priority: 'HIGH', value: 450000, assignee: 'sales.employee@example.com', nextFollowUp: inDays(1), followUpType: 'CALL' },
    { name: 'Meera Joshi', company: 'Retail Solutions', dealTitle: 'POS Upgrade', email: 'meera@retailsol.in', phone: '+91 98110 22334', source: 'REFERRAL', stage: 'CONTACTED', priority: 'LOW', value: 120000, assignee: 'neha.sales@example.com', nextFollowUp: inDays(-2), followUpType: 'MEETING', lastContactedAt: inDays(-5), notes: 'Interested in Q4 rollout.' },
    { name: 'Vikas Rao', company: 'Global Logistics', dealTitle: 'Fleet Management System', email: 'vikas@globallog.com', phone: '+91 98120 33445', source: 'COLD_CALL', stage: 'QUALIFIED', priority: 'MEDIUM', value: 850000, assignee: 'sales.employee@example.com', nextFollowUp: inDays(3), followUpType: 'EMAIL', lastContactedAt: inDays(-1) },
    { name: 'Anita Shah', company: 'FinServe Group', dealTitle: 'Security Audit', phone: '+91 98130 44556', source: 'EVENT', stage: 'PROPOSAL', priority: 'HIGH', value: 350000, assignee: 'neha.sales@example.com', nextFollowUp: inDays(-1), followUpType: 'WHATSAPP', lastContactedAt: inDays(-3), notes: 'Proposal sent, awaiting sign-off.' },
    { name: 'Suresh Menon', company: 'Orbit Logistics', dealTitle: 'Annual Support Contract', phone: '+91 98140 55667', source: 'SOCIAL', stage: 'WON', priority: 'MEDIUM', value: 300000, assignee: 'sales.employee@example.com', lastContactedAt: inDays(-10) },
    { name: 'Farah Khan', company: 'UrbanNest', dealTitle: 'Website Revamp Retainer', phone: '+91 98150 66778', source: 'WEBSITE', stage: 'LOST', priority: 'LOW', value: 90000, assignee: 'neha.sales@example.com', lastContactedAt: inDays(-15) },
  ];
  for (const l of leads) {
    const lead = await prisma.lead.create({
      data: {
        name: l.name,
        company: l.company,
        dealTitle: l.dealTitle,
        email: l.email ?? null,
        phone: l.phone ?? null,
        source: l.source,
        stage: l.stage,
        priority: l.priority,
        value: l.value,
        notes: l.notes ?? null,
        nextFollowUp: l.nextFollowUp ?? null,
        lastContactedAt: l.lastContactedAt ?? null,
        departmentId: departments['Sales'].id,
        assigneeId: created[l.assignee].id,
      },
    });
    if (l.nextFollowUp) {
      await prisma.followUp.create({
        data: {
          leadId: lead.id,
          type: l.followUpType ?? 'CALL',
          scheduledAt: l.nextFollowUp,
          note: 'Discuss next steps',
          assignedToId: created[l.assignee].id,
          createdById: created['sales.manager@example.com'].id,
        },
      });
    }
    if (l.lastContactedAt) {
      await prisma.leadActivity.create({
        data: {
          leadId: lead.id,
          userId: created[l.assignee].id,
          note: 'Intro call done — shared product overview.',
          // occurredAt is when the touchpoint actually happened — it drives the
          // timeline order and the "last activity" filter, so it has to be
          // backdated too, not left at now().
          occurredAt: l.lastContactedAt,
          createdAt: l.lastContactedAt,
        },
      });
      await prisma.followUp.create({
        data: {
          leadId: lead.id,
          type: 'CALL',
          scheduledAt: l.lastContactedAt,
          status: 'COMPLETED',
          completedAt: l.lastContactedAt,
          note: 'Intro call',
          assignedToId: created[l.assignee].id,
          createdById: created[l.assignee].id,
        },
      });
    }
  }

  console.log('Seed complete.');
  console.log(`All accounts use password: ${password}`);
  console.log('CEO:              ceo@example.com');
  console.log('Sales manager:    sales.manager@example.com');
  console.log('Tech manager:     tech.manager@example.com');
  console.log('HR manager:       hr.manager@example.com');
  console.log('Sales team lead:  sales.tl@example.com');
  console.log('Tech team lead:   tech.tl@example.com');
  console.log('Sales employee:   sales.employee@example.com');
  console.log('Tech employee:    tech.employee@example.com');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
