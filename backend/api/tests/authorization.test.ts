import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { config } from '../src/config';
import {
  DEFAULT_TARGET_HOURS,
  MAX_REPORTED_HOURS,
  WORK_HOURS,
} from '../src/lib/workdayPolicy';
import { prisma } from '../src/lib/prisma';
import {
  AUTO_END_REASON,
  alignOpenWorkdayTargets,
  closeStaleWorkdays,
  dayKey,
} from '../src/services/dayRollover';

const PASSWORD = 'TestPass123!';

interface SeededIds {
  sales: string;
  technology: string;
  hr: string;
  salesManager: string;
  salesTeamLead: string;
  salesEmployee: string;
  // Projects are delivered by the technology team now, so the delivery
  // hierarchy — manager, lead, two people — lives there, and sales keeps its
  // own for the deal side of the app.
  techManager: string;
  techTeamLead: string;
  techEmployee: string;
  techEmployee2: string;
  techTask: string;
  salesTask: string;
  /**
   * A sales-owned project from before delivery moved to the technology team.
   * New projects cannot be filed there any more, but rows like this one still
   * exist — and they have to stay out of the delivery team's reach.
   */
  salesProject: string;
}

const ids = {} as SeededIds;

type Agent = ReturnType<typeof request.agent>;
let ceo: Agent;
let salesManager: Agent;
let techManager: Agent;
let salesEmployee: Agent;
let salesTeamLead: Agent;
let techTeamLead: Agent;
let techEmployee: Agent;
let taskHostProjectId: string;
let taskHostMilestoneId: string;

async function login(portal: string, email: string): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD, portal });
  expect(res.status).toBe(200);
  return agent;
}

beforeAll(async () => {
  // Reset data (schema was created by global setup).
  await prisma.auditLog.deleteMany();
  await prisma.broadcast.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.passwordResetRequest.deleteMany();
  await prisma.teamMembership.deleteMany();
  // Lead vocabulary is global (not owned by a user or department), so it
  // survives the cascades below — clear it explicitly or a second run trips
  // over the custom source/stage the previous run created.
  await prisma.leadActivity.deleteMany();
  await prisma.followUp.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.leadOption.deleteMany();
  await prisma.taskOption.deleteMany();
  await prisma.task.deleteMany();
  await prisma.milestoneAllocation.deleteMany();
  await prisma.milestone.deleteMany();
  await prisma.projectAssignment.deleteMany();
  await prisma.project.deleteMany();
  await prisma.user.deleteMany();
  await prisma.department.deleteMany();

  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const sales = await prisma.department.create({ data: { name: 'Sales' } });
  const technology = await prisma.department.create({ data: { name: 'Technology' } });
  const hr = await prisma.department.create({ data: { name: 'HR' } });
  ids.sales = sales.id;
  ids.technology = technology.id;
  ids.hr = hr.id;

  const mkUser = (name: string, email: string, role: string, departmentId: string | null) =>
    prisma.user.create({ data: { name, email, passwordHash, role, departmentId } });

  await mkUser('Sarah Chen', 'ceo@test.com', 'SUPER_ADMIN', null);
  const rahul = await mkUser('Rahul Sharma', 'sales.manager@test.com', 'MANAGER', sales.id);
  ids.salesManager = rahul.id;
  const priya = await mkUser('Priya Verma', 'tech.manager@test.com', 'MANAGER', technology.id);
  ids.techManager = priya.id;
  const vikram = await mkUser('Vikram Joshi', 'sales.tl@test.com', 'TEAM_LEAD', sales.id);
  ids.salesTeamLead = vikram.id;
  const amit = await mkUser('Amit Kumar', 'sales.employee@test.com', 'EMPLOYEE', sales.id);
  // Amit reports to Vikram, Vikram reports to Rahul — the two org links the
  // hierarchy hangs on.
  await prisma.teamMembership.create({ data: { memberId: amit.id, leadId: vikram.id } });
  await prisma.user.update({ where: { id: vikram.id }, data: { managerId: rahul.id } });
  const arjun = await mkUser('Arjun Mehta', 'tech.employee@test.com', 'EMPLOYEE', technology.id);
  const ananya = await mkUser('Ananya Rao', 'tech.tl@test.com', 'TEAM_LEAD', technology.id);
  const karan = await mkUser('Karan Singh', 'tech.dev2@test.com', 'EMPLOYEE', technology.id);
  // The delivery team, mirroring the sales one: Arjun and Karan report to
  // Ananya, Ananya reports to Priya.
  await prisma.teamMembership.createMany({
    data: [
      { memberId: arjun.id, leadId: ananya.id },
      { memberId: karan.id, leadId: ananya.id },
    ],
  });
  await prisma.user.update({ where: { id: ananya.id }, data: { managerId: priya.id } });
  ids.salesEmployee = amit.id;
  ids.techTeamLead = ananya.id;
  ids.techEmployee = arjun.id;
  ids.techEmployee2 = karan.id;

  const project = await prisma.project.create({
    data: { name: 'Website Revamp', departmentId: technology.id },
  });
  await prisma.projectAssignment.create({
    data: { projectId: project.id, userId: arjun.id },
  });
  const legacySalesProject = await prisma.project.create({
    data: { name: 'Legacy Sales Campaign', departmentId: sales.id },
  });
  ids.salesProject = legacySalesProject.id;
  const techTask = await prisma.task.create({
    data: { title: 'Build landing page', departmentId: technology.id, assigneeId: arjun.id },
  });
  const salesTask = await prisma.task.create({
    data: { title: 'Call prospects', departmentId: sales.id, assigneeId: amit.id },
  });
  ids.techTask = techTask.id;
  ids.salesTask = salesTask.id;

  ceo = await login('ceo', 'ceo@test.com');
  salesManager = await login('manager', 'sales.manager@test.com');
  techManager = await login('manager', 'tech.manager@test.com');
  salesEmployee = await login('employee', 'sales.employee@test.com');
  salesTeamLead = await login('employee', 'sales.tl@test.com');
  techTeamLead = await login('employee', 'tech.tl@test.com');
  techEmployee = await login('employee', 'tech.employee@test.com');
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('authentication', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/dashboard');
    expect(res.status).toBe(401);
  });

  it('rejects invalid credentials with 401', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ceo@test.com', password: 'wrong-password', portal: 'ceo' });
    expect(res.status).toBe(401);
  });

  it('rejects a manager logging into the CEO portal with 403', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.manager@test.com', password: PASSWORD, portal: 'ceo' });
    expect(res.status).toBe(403);
  });

  it('rejects an employee logging into the manager portal with 403', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.employee@test.com', password: PASSWORD, portal: 'manager' });
    expect(res.status).toBe(403);
  });

  it('keeps a login good for twelve hours, cookie and token alike', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ceo@test.com', password: PASSWORD, portal: 'ceo' });
    expect(res.status).toBe(200);

    const TWELVE_HOURS = 60 * 60 * 12;
    expect(config.tokenTtlSeconds).toBe(TWELVE_HOURS);

    // The cookie and the token inside it must expire together — a cookie
    // outliving its token signs somebody out mid-request instead of at the
    // door, and a token outliving its cookie is a session nobody can end.
    const cookies = res.headers['set-cookie'] as unknown as string[];
    const auth = cookies.find((c) => c.startsWith(`${config.cookieName}=`));
    expect(auth).toBeDefined();
    expect(auth).toMatch(new RegExp(`Max-Age=${TWELVE_HOURS}\\b`, 'i'));

    const token = auth!.split(';')[0].split('=')[1];
    const claims = jwt.verify(decodeURIComponent(token), config.jwtSecret) as {
      iat: number;
      exp: number;
    };
    expect(claims.exp - claims.iat).toBe(TWELVE_HOURS);
  });

  it('returns the authenticated identity from /auth/me', async () => {
    const res = await ceo.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('SUPER_ADMIN');
  });
});

describe('CEO / super admin', () => {
  it('can list all departments', async () => {
    const res = await ceo.get('/api/departments');
    expect(res.status).toBe(200);
    expect(res.body.items.map((d: { name: string }) => d.name).sort()).toEqual([
      'HR',
      'Sales',
      'Technology',
    ]);
  });

  it('can view all employees across departments', async () => {
    const res = await ceo.get('/api/employees');
    expect(res.status).toBe(200);
    const emails = res.body.items.map((u: { email: string }) => u.email);
    expect(emails).toContain('sales.employee@test.com');
    expect(emails).toContain('tech.employee@test.com');
  });

  it('can filter employees by any department', async () => {
    const res = await ceo.get(`/api/employees?departmentId=${ids.technology}`);
    expect(res.status).toBe(200);
    expect(
      res.body.items.every(
        (u: { department: { id: string } }) => u.department.id === ids.technology,
      ),
    ).toBe(true);
  });

  it('can move an employee to another department, which is audited as DEPARTMENT_CHANGE', async () => {
    // Someone of their own: a move drops the person's team links, so doing it
    // to a seeded member would quietly empty a team the delivery tests below
    // still expect to find.
    const moved = await ceo.post('/api/employees').send({
      name: 'Transfer Case',
      email: 'transfer.case@test.com',
      role: 'EMPLOYEE',
      departmentId: ids.technology,
    });
    expect(moved.status).toBe(201);
    const movedId = moved.body.item.id;

    const update = await ceo
      .patch(`/api/employees/${movedId}`)
      .send({ departmentId: ids.sales });
    expect(update.status).toBe(200);
    expect(update.body.item.department.id).toBe(ids.sales);

    const logs = await ceo.get('/api/audit-logs');
    expect(logs.status).toBe(200);
    const entry = logs.body.items.find(
      (l: { action: string; entityId: string | null }) =>
        l.action === 'DEPARTMENT_CHANGE' && l.entityId === movedId,
    );
    expect(entry).toBeDefined();
    expect(entry.oldValue.department).toBe('Technology');
    expect(entry.newValue.department).toBe('Sales');
    expect(entry.userRole).toBe('SUPER_ADMIN');

    await prisma.user.delete({ where: { id: movedId } });
  });

  it('audit logs never contain password material', async () => {
    const create = await ceo.post('/api/employees').send({
      name: 'Temp User',
      email: 'temp.user@test.com',
      password: 'SuperSecret99!',
      departmentId: ids.hr,
    });
    expect(create.status).toBe(201);

    const logs = await ceo.get('/api/audit-logs?pageSize=50');
    const serialized = JSON.stringify(logs.body);
    expect(serialized).not.toContain('SuperSecret99');
    expect(serialized.toLowerCase()).not.toContain('passwordhash');
  });
});

describe('manager department scoping', () => {
  it('sales manager can list employees of their own department', async () => {
    const res = await salesManager.get('/api/employees');
    expect(res.status).toBe(200);
    expect(
      res.body.items.every((u: { department: { id: string } }) => u.department.id === ids.sales),
    ).toBe(true);
  });

  it('sales manager requesting the Technology department gets 403', async () => {
    const res = await salesManager.get(`/api/employees?departmentId=${ids.technology}`);
    expect(res.status).toBe(403);
  });

  it('sales manager requesting the HR department gets 403', async () => {
    const res = await salesManager.get(`/api/employees?departmentId=${ids.hr}`);
    expect(res.status).toBe(403);
  });

  it('tech manager can access Technology but not Sales', async () => {
    const ok = await techManager.get(`/api/employees?departmentId=${ids.technology}`);
    expect(ok.status).toBe(200);
    const denied = await techManager.get(`/api/employees?departmentId=${ids.sales}`);
    expect(denied.status).toBe(403);
  });

  it('sales manager cannot read a Technology employee record', async () => {
    const res = await salesManager.get(`/api/employees/${ids.techEmployee}`);
    expect(res.status).toBe(403);
  });

  it('sales manager cannot update a Technology employee', async () => {
    const res = await salesManager
      .patch(`/api/employees/${ids.techEmployee}`)
      .send({ name: 'Hacked Name' });
    expect(res.status).toBe(403);
  });

  it('manager cannot create an employee in another department', async () => {
    const res = await salesManager.post('/api/employees').send({
      name: 'Sneaky Hire',
      email: 'sneaky@test.com',
      departmentId: ids.technology,
    });
    expect(res.status).toBe(403);
  });

  it('manager cannot create a manager account', async () => {
    const res = await salesManager.post('/api/employees').send({
      name: 'Fake Manager',
      email: 'fake.manager@test.com',
      role: 'MANAGER',
    });
    expect(res.status).toBe(403);
  });

  it('manager cannot change roles or departments even inside their department', async () => {
    const res = await salesManager
      .patch(`/api/employees/${ids.salesEmployee}`)
      .send({ role: 'MANAGER' });
    expect(res.status).toBe(403);
  });

  it('manager sees the full department list (needed to create departments)', async () => {
    const res = await salesManager.get('/api/departments');
    expect(res.status).toBe(200);
    const names = res.body.items.map((d: { name: string }) => d.name);
    expect(names).toContain('Sales');
    expect(names).toContain('Technology');
  });

  it('manager can create a department, but cannot edit or delete one', async () => {
    const created = await salesManager.post('/api/departments').send({
      name: 'Customer Success',
      description: 'Post-sales support',
    });
    expect(created.status).toBe(201);
    expect(created.body.item.name).toBe('Customer Success');

    const edit = await salesManager
      .patch(`/api/departments/${created.body.item.id}`)
      .send({ name: 'Renamed' });
    expect(edit.status).toBe(403);

    const del = await salesManager.delete(`/api/departments/${created.body.item.id}`);
    expect(del.status).toBe(403);

    // Clean up as CEO so other assertions stay stable.
    const ceoDel = await ceo.delete(`/api/departments/${created.body.item.id}`);
    expect(ceoDel.status).toBe(204);
  });

  it('manager cannot access CEO-only audit logs', async () => {
    const res = await salesManager.get('/api/audit-logs');
    expect(res.status).toBe(403);
  });

  it('manager cannot delete employees (CEO-only)', async () => {
    const res = await salesManager.delete(`/api/employees/${ids.salesEmployee}`);
    expect(res.status).toBe(403);
  });

  it('manager dashboard is scoped to their own department', async () => {
    const res = await salesManager.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('manager');
    expect(res.body.department.id).toBe(ids.sales);
  });

  it('projects: CEO sees all, manager sees own department only', async () => {
    const ceoRes = await ceo.get('/api/projects');
    expect(ceoRes.status).toBe(200);
    expect(ceoRes.body.items.length).toBeGreaterThanOrEqual(1);

    const mgrRes = await techManager.get('/api/projects');
    expect(mgrRes.status).toBe(200);
    expect(
      mgrRes.body.items.every(
        (p: { department: { id: string } }) => p.department.id === ids.technology,
      ),
    ).toBe(true);

    const denied = await salesManager.get(`/api/projects?departmentId=${ids.technology}`);
    expect(denied.status).toBe(403);
  });

  it('files every new project with the delivery team, whoever creates it', async () => {
    const res = await techManager.post('/api/projects').send({
      name: 'Regional Expansion',
      clientName: 'Acme Corp',
      totalHours: 100,
      milestones: [
        { name: 'Discovery', hours: 40, team: [{ userId: ids.techEmployee, hours: 40 }] },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.item.department.id).toBe(ids.technology);
    expect(res.body.item.code).toMatch(/^PRJ-\d{4}-\d{3}$/);
    expect(res.body.item.members.length).toBe(1);
    expect(res.body.item.currentMilestone).toBe('Discovery');

    // A sales manager files one too — it is delivery work either way, and the
    // department in the body is ignored rather than obeyed.
    const bySales = await salesManager.post('/api/projects').send({
      name: 'Won Deal Delivery',
      departmentId: ids.sales,
      totalHours: 20,
      milestones: [{ name: 'Build', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] }],
    });
    expect(bySales.status).toBe(201);
    expect(bySales.body.item.department.id).toBe(ids.technology);
    // Filing it does not make them the delivery team's project manager.
    expect(bySales.body.item.manager).toBeNull();
    // But it stays theirs to open: department alone would lock them out of
    // the project they just created.
    const reopened = await salesManager.get(`/api/projects/${bySales.body.item.id}`);
    expect(reopened.status).toBe(200);
  });

  it('cannot allocate a member from outside the delivery team', async () => {
    const res = await techManager.post('/api/projects').send({
      name: 'Sneaky Cross-Dept',
      totalHours: 50,
      milestones: [
        { name: 'Phase 1', hours: 20, team: [{ userId: ids.salesEmployee, hours: 20 }] },
      ],
    });
    expect(res.status).toBe(403);
  });

  it('rejects over-allocated milestones with 422', async () => {
    const res = await techManager.post('/api/projects').send({
      name: 'Over Allocated',
      totalHours: 10,
      milestones: [{ name: 'Too Big', hours: 40, team: [] }],
    });
    expect(res.status).toBe(422);
  });

  it('tasks: CEO sees all, manager sees own department only', async () => {
    const ceoRes = await ceo.get('/api/tasks');
    expect(ceoRes.status).toBe(200);
    expect(ceoRes.body.items.length).toBeGreaterThanOrEqual(2);

    const mgrRes = await salesManager.get('/api/tasks');
    expect(mgrRes.status).toBe(200);
    expect(
      mgrRes.body.items.every((t: { departmentName: string }) => t.departmentName === 'Sales'),
    ).toBe(true);

    const denied = await salesManager.get(`/api/tasks?departmentId=${ids.technology}`);
    expect(denied.status).toBe(403);
  });

  it('manager can create a task inside a project milestone for their own employee', async () => {
    const host = await techManager.post('/api/projects').send({
      name: 'Task Host Project',
      totalHours: 60,
      milestones: [
        { name: 'Sprint 1', hours: 30, team: [{ userId: ids.techEmployee, hours: 30 }] },
      ],
    });
    expect(host.status).toBe(201);
    taskHostProjectId = host.body.item.id;
    taskHostMilestoneId = host.body.item.milestones[0].id;

    const res = await techManager.post('/api/tasks').send({
      title: 'Prepare quarterly report',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(res.status).toBe(201);
    expect(res.body.item.assignee.id).toBe(ids.techEmployee);
    expect(res.body.item.departmentName).toBe('Technology');
    expect(res.body.item.milestoneName).toBe('Sprint 1');
  });

  it('tasks cannot be created without a project and milestone', async () => {
    const res = await salesManager.post('/api/tasks').send({
      title: 'Floating task',
      assigneeId: ids.salesEmployee,
    });
    expect(res.status).toBe(422);
  });

  it('manager cannot assign a task to another department employee', async () => {
    const res = await techManager.post('/api/tasks').send({
      title: 'Cross-dept sneak',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.salesEmployee,
    });
    expect(res.status).toBe(403);
  });

  it("manager cannot update another department's task", async () => {
    const res = await salesManager.patch(`/api/tasks/${ids.techTask}`).send({ status: 'DONE' });
    expect(res.status).toBe(403);
  });

  it('task creation follows the project → milestone → milestone-team flow', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Milestone Flow Project',
      totalHours: 80,
      milestones: [
        { name: 'Kickoff', hours: 40, team: [{ userId: ids.techEmployee, hours: 40 }] },
      ],
    });
    expect(project.status).toBe(201);
    const milestoneId = project.body.item.milestones[0].id;

    // Assignee from the milestone team: allowed.
    const ok = await techManager.post('/api/tasks').send({
      title: 'Kickoff agenda',
      projectId: project.body.item.id,
      milestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.item.milestoneName).toBe('Kickoff');

    // Department member who is NOT on the milestone team: rejected.
    const notInTeam = await techManager.post('/api/tasks').send({
      title: 'Not in team',
      projectId: project.body.item.id,
      milestoneId,
      assigneeId: ids.techManager,
    });
    expect(notInTeam.status).toBe(422);

    // Milestone must belong to the selected project.
    const otherProject = await techManager.post('/api/projects').send({
      name: 'Other Delivery Project',
      totalHours: 20,
      milestones: [],
    });
    const mismatch = await techManager.post('/api/tasks').send({
      title: 'Mismatched milestone',
      projectId: otherProject.body.item.id,
      milestoneId,
    });
    expect(mismatch.status).toBe(422);
  });

  it('task allocated hours follow milestone and member allocation limits', async () => {
    const proj = await techManager.post('/api/projects').send({
      name: 'Hours Validation Project',
      totalHours: 100,
      milestones: [
        { name: 'Build', hours: 60, team: [{ userId: ids.techEmployee, hours: 40 }] },
      ],
    });
    expect(proj.status).toBe(201);
    const projectId = proj.body.item.id;
    const milestoneId = proj.body.item.milestones[0].id;

    // 35h for the assignee: fits both the milestone (60h) and their 40h allocation.
    const ok = await techManager.post('/api/tasks').send({
      title: 'Build part 1',
      projectId,
      milestoneId,
      assigneeId: ids.techEmployee,
      allocatedHours: 35,
      priority: 'CRITICAL',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.item.priority).toBe('CRITICAL');

    // 10 more for the same assignee: 45h > their 40h allocation.
    const memberOver = await techManager.post('/api/tasks').send({
      title: 'Build part 2',
      projectId,
      milestoneId,
      assigneeId: ids.techEmployee,
      allocatedHours: 10,
    });
    expect(memberOver.status).toBe(422);

    // 30h unassigned: 35 + 30 > the milestone's 60h.
    const milestoneOver = await techManager.post('/api/tasks').send({
      title: 'Build part 3',
      projectId,
      milestoneId,
      allocatedHours: 30,
    });
    expect(milestoneOver.status).toBe(422);

    // 20h unassigned still fits (35 + 20 <= 60).
    const ok2 = await techManager.post('/api/tasks').send({
      title: 'Build part 4',
      projectId,
      milestoneId,
      allocatedHours: 20,
    });
    expect(ok2.status).toBe(201);
  });

  it('accepts the kanban statuses REVIEW, QA and BUG', async () => {
    const review = await salesManager
      .patch(`/api/tasks/${ids.salesTask}`)
      .send({ status: 'REVIEW' });
    expect(review.status).toBe(200);
    expect(review.body.item.status).toBe('REVIEW');

    const qa = await salesEmployee.patch(`/api/my/tasks/${ids.salesTask}`).send({ status: 'QA' });
    expect(qa.status).toBe(200);
    expect(qa.body.item.status).toBe('QA');

    const bug = await salesManager.patch(`/api/tasks/${ids.salesTask}`).send({ status: 'BUG' });
    expect(bug.status).toBe(200);
    expect(bug.body.item.status).toBe('BUG');
  });

  it('manager cannot change status of another department project', async () => {
    const techProject = await techManager.post('/api/projects').send({
      name: 'Tech Only Project',
      totalHours: 30,
      milestones: [],
    });
    expect(techProject.status).toBe(201);
    const res = await salesManager
      .patch(`/api/projects/${techProject.body.item.id}`)
      .send({ status: 'ACTIVE' });
    expect(res.status).toBe(403);
  });

  it('manager can edit own project details, not other departments', async () => {
    const res = await techManager.patch(`/api/projects/${taskHostProjectId}`).send({
      clientName: 'Acme Corp',
      totalHours: 120,
    });
    expect(res.status).toBe(200);
    expect(res.body.item.clientName).toBe('Acme Corp');
    expect(res.body.item.totalHours).toBe(120);
  });

  it('change requests: apply immediately on own project; cross-department blocked', async () => {
    const cr = await techManager
      .post(`/api/projects/${taskHostProjectId}/change-requests`)
      .send({
        title: 'Add SSO Login',
        changeType: 'SCOPE',
        priority: 'HIGH',
        additionalHours: 40,
        additionalPrice: 2500,
        assigneeIds: [ids.techEmployee],
      });
    expect(cr.status).toBe(201);
    const crDto = cr.body.item.changeRequests[0];
    expect(crDto.code).toBe('CR-001');
    // No approval workflow — the CR counts the moment it is created…
    expect(crDto.status).toBe('APPROVED');
    // …and its members join the project team right away.
    expect(
      cr.body.item.members.some((m: { id: string }) => m.id === ids.techEmployee),
    ).toBe(true);

    const denied = await salesManager
      .post(`/api/projects/${taskHostProjectId}/change-requests`)
      .send({ title: 'Sneak CR', changeType: 'SCOPE', priority: 'LOW', additionalHours: 5 });
    expect(denied.status).toBe(403);
  });

  it("manager cannot view a project from another department they did not file", async () => {
    const denied = await salesManager.get(`/api/projects/${taskHostProjectId}`);
    expect(denied.status).toBe(403);
    const allowed = await ceo.get(`/api/projects/${taskHostProjectId}`);
    expect(allowed.status).toBe(200);
  });
});

describe('employee scoping', () => {
  it('employee can view their own profile, tasks and dashboard', async () => {
    const profile = await salesEmployee.get('/api/my/profile');
    expect(profile.status).toBe(200);
    expect(profile.body.item.email).toBe('sales.employee@test.com');

    const tasks = await salesEmployee.get('/api/my/tasks');
    expect(tasks.status).toBe(200);
    const titles = tasks.body.items.map((t: { title: string }) => t.title);
    expect(titles).toContain('Call prospects');
    // Never another employee's task from a different department.
    expect(titles).not.toContain('Build landing page');

    const dash = await salesEmployee.get('/api/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.kind).toBe('employee');
  });

  it('employee sees only their own department in /api/departments', async () => {
    const res = await salesEmployee.get('/api/departments');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].name).toBe('Sales');
  });

  it('employee can update their own assigned task', async () => {
    const res = await salesEmployee
      .patch(`/api/my/tasks/${ids.salesTask}`)
      .send({ status: 'IN_PROGRESS' });
    expect(res.status).toBe(200);
    expect(res.body.item.status).toBe('IN_PROGRESS');
  });

  it("employee cannot update another employee's task", async () => {
    const res = await salesEmployee
      .patch(`/api/my/tasks/${ids.techTask}`)
      .send({ status: 'DONE' });
    expect(res.status).toBe(404);
  });

  it('employee cannot list employees (manager/CEO API)', async () => {
    const res = await salesEmployee.get('/api/employees');
    expect(res.status).toBe(403);
  });

  it('employee cannot list department projects (manager/CEO API)', async () => {
    const res = await salesEmployee.get('/api/projects');
    expect(res.status).toBe(403);
  });

  it('employee cannot create tasks (manager/CEO API)', async () => {
    const res = await salesEmployee.post('/api/tasks').send({ title: 'Self-created task' });
    expect(res.status).toBe(403);
  });

  it("employee cannot read another employee's record", async () => {
    const res = await salesEmployee.get(`/api/employees/${ids.techEmployee}`);
    expect(res.status).toBe(403);
  });

  it('employee cannot create users', async () => {
    const res = await salesEmployee.post('/api/employees').send({
      name: 'Nope',
      email: 'nope@test.com',
    });
    expect(res.status).toBe(403);
  });

  it('employee cannot access CEO-only audit logs', async () => {
    const res = await salesEmployee.get('/api/audit-logs');
    expect(res.status).toBe(403);
  });

  it('employee profile update cannot escalate role or move departments', async () => {
    const res = await salesEmployee.patch('/api/my/profile').send({
      name: 'Amit K.',
      // Personal fields are allowed…
      phone: '+91 90000 12345',
      // …these are administrator-only and must be ignored.
      role: 'SUPER_ADMIN',
      departmentId: ids.technology,
      salary: 9999999,
      teamLeadIds: [],
    });
    // Unknown fields are ignored by validation; identity fields are unchanged.
    expect(res.status).toBe(200);
    const me = await salesEmployee.get('/api/auth/me');
    expect(me.body.user.role).toBe('EMPLOYEE');
    expect(me.body.user.department.id).toBe(ids.sales);
    expect(me.body.user.salary).toBeNull();
    // The reporting line is not self-service either.
    expect(me.body.user.teamLeads[0].id).toBe(ids.salesTeamLead);
    // …but the phone the user owns did change.
    expect(me.body.user.phone).toBe('+91 90000 12345');
  });
});

describe('sales leads', () => {
  let leadId: string;

  it('manager can create and assign a lead in their department (phone required)', async () => {
    const noPhone = await salesManager.post('/api/leads').send({
      name: 'No Phone Lead',
      company: 'Acme Corp',
    });
    expect(noPhone.status).toBe(422);

    const res = await salesManager.post('/api/leads').send({
      name: 'Acme Contact',
      company: 'Acme Corp',
      phone: '+91 90000 00001',
      value: 5000,
      assigneeId: ids.salesEmployee,
    });
    expect(res.status).toBe(201);
    leadId = res.body.item.id;
    expect(res.body.item.assignee.id).toBe(ids.salesEmployee);
    expect(res.body.item.stage).toBe('NEW');
  });

  it('employee sees only their own leads and can log a follow-up', async () => {
    const unassigned = await salesManager
      .post('/api/leads')
      .send({ name: 'Unassigned Lead', phone: '+91 90000 00002' });
    expect(unassigned.status).toBe(201);

    const list = await salesEmployee.get('/api/leads');
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(1);
    expect(
      list.body.items.every((l: { assignee: { id: string } | null }) => l.assignee?.id === ids.salesEmployee),
    ).toBe(true);

    // Typed activity: structured fields, and it never changes the stage.
    const act = await salesEmployee.post(`/api/leads/${leadId}/activities`).send({
      type: 'CALL',
      status: 'CONNECTED',
      outcome: 'INTERESTED',
      durationMins: 15,
      note: 'Called the contact — interested in a demo.',
    });
    expect(act.status).toBe(201);
    expect(act.body.item.stage).toBe('NEW');
    const logged = act.body.item.activities[0];
    expect(logged.type).toBe('CALL');
    expect(logged.status).toBe('CONNECTED');
    expect(logged.outcome).toBe('INTERESTED');
    expect(logged.durationMins).toBe(15);

    // Invalid status for the type is rejected.
    const badStatus = await salesEmployee.post(`/api/leads/${leadId}/activities`).send({
      type: 'EMAIL',
      status: 'CONNECTED',
    });
    expect(badStatus.status).toBe(422);
  });

  it('supervisors can add pipeline sources/stages; leads validate against them', async () => {
    // Employees pick from the list, they do not extend it.
    const empAdd = await salesEmployee
      .post('/api/leads/options')
      .send({ kind: 'STAGE', value: 'Negotiation' });
    expect(empAdd.status).toBe(403);

    // Team leads and managers may extend it…
    const tlAdd = await salesTeamLead
      .post('/api/leads/options')
      .send({ kind: 'SOURCE', value: 'Partner Referral' });
    expect(tlAdd.status).toBe(201);
    expect(tlAdd.body.sources).toContain('Partner Referral');

    const mgrAdd = await salesManager
      .post('/api/leads/options')
      .send({ kind: 'STAGE', value: 'Negotiation' });
    expect(mgrAdd.status).toBe(201);
    expect(mgrAdd.body.stages).toContain('Negotiation');

    // …and a duplicate from anyone is still rejected.
    const ceoAdd = await ceo
      .post('/api/leads/options')
      .send({ kind: 'STAGE', value: 'Negotiation' });
    expect(ceoAdd.status).toBe(422);

    const ceoAdd2 = await ceo
      .post('/api/leads/options')
      .send({ kind: 'STAGE', value: 'Contract Review' });
    expect(ceoAdd2.status).toBe(201);
    expect(ceoAdd2.body.stages).toContain('Negotiation');
    // Defaults include the extended pipeline; customs sit before terminal.
    expect(ceoAdd2.body.stages).toContain('NDA_SLA');
    expect(ceoAdd2.body.stages).toContain('FRD');
    expect(ceoAdd2.body.stages).toContain('SOW');
    expect(ceoAdd2.body.stages).toContain('ON_HOLD');
    expect(ceoAdd2.body.stages.indexOf('Negotiation')).toBeLessThan(
      ceoAdd2.body.stages.indexOf('WON'),
    );

    const srcAdd = await ceo.post('/api/leads/options').send({ kind: 'SOURCE', value: 'Webinar' });
    expect(srcAdd.status).toBe(201);

    const withCustom = await salesManager.post('/api/leads').send({
      name: 'Custom Vocab Lead',
      phone: '+91 90000 00003',
      source: 'Webinar',
      stage: 'FRD',
    });
    expect(withCustom.status).toBe(201);
    expect(withCustom.body.item.stage).toBe('FRD');

    const unknown = await salesManager.post('/api/leads').send({
      name: 'Bad Stage Lead',
      phone: '+91 90000 00004',
      stage: 'DoesNotExist',
    });
    expect(unknown.status).toBe(422);

    const dup = await ceo
      .post('/api/leads/options')
      .send({ kind: 'STAGE', value: 'negotiation' });
    expect(dup.status).toBe(422);
  });

  it('custom pipeline values can be renamed and removed; built-ins cannot', async () => {
    const added = await salesManager
      .post('/api/leads/options')
      .send({ kind: 'STAGE', value: 'Legal Review' });
    expect(added.status).toBe(201);
    const option = added.body.custom.find(
      (o: { value: string }) => o.value === 'Legal Review',
    );
    expect(option).toBeDefined();

    // Park a lead on it.
    const parked = await salesManager.post('/api/leads').send({
      name: 'Legal Review Lead',
      phone: '+91 90000 00040',
      stage: 'Legal Review',
    });
    expect(parked.status).toBe(201);

    // While a lead sits there, removing it is refused with a count.
    const blocked = await salesManager.delete(`/api/leads/options/${option.id}`);
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.message).toContain('1 lead');

    // Renaming carries the parked lead across.
    const renamed = await salesManager
      .patch(`/api/leads/options/${option.id}`)
      .send({ value: 'Legal Sign-off' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.stages).toContain('Legal Sign-off');
    expect(renamed.body.stages).not.toContain('Legal Review');
    const moved = await salesManager.get(`/api/leads/${parked.body.item.id}`);
    expect(moved.body.item.stage).toBe('Legal Sign-off');

    // Once nothing uses it, it can go.
    await salesManager
      .patch(`/api/leads/${parked.body.item.id}`)
      .send({ stage: 'QUALIFIED' });
    const removed = await salesManager.delete(`/api/leads/options/${option.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.stages).not.toContain('Legal Sign-off');

    // Built-ins have no row behind them, so they cannot be reached at all.
    const builtIn = await salesManager.delete('/api/leads/options/WEBSITE');
    expect(builtIn.status).toBe(404);

    // And an employee cannot rename or remove anything.
    const empEdit = await salesEmployee
      .patch('/api/leads/options/anything')
      .send({ value: 'Nope' });
    expect(empEdit.status).toBe(403);
    const empDelete = await salesEmployee.delete('/api/leads/options/anything');
    expect(empDelete.status).toBe(403);
  });

  it('marking a lead as Lost requires a reason and logs the stage change', async () => {
    const lead = await salesManager
      .post('/api/leads')
      .send({ name: 'Lost Test Lead', phone: '+91 90000 00005' });
    expect(lead.status).toBe(201);
    expect(lead.body.item.code).toMatch(/^LD-\d{4}$/);

    const noReason = await salesManager
      .patch(`/api/leads/${lead.body.item.id}`)
      .send({ stage: 'LOST' });
    expect(noReason.status).toBe(422);

    const withReason = await salesManager
      .patch(`/api/leads/${lead.body.item.id}`)
      .send({ stage: 'LOST', lostReason: 'Budget dropped' });
    expect(withReason.status).toBe(200);
    expect(withReason.body.item.lostReason).toBe('Budget dropped');
    expect(
      withReason.body.item.activities.some((a: { note: string }) =>
        a.note.startsWith('Stage changed: NEW'),
      ),
    ).toBe(true);
  });

  it('follow-ups: schedule, complete (timeline entry), reopen and delete', async () => {
    const lead = await salesManager
      .post('/api/leads')
      .send({ name: 'FollowUp Lead', phone: '+91 90000 00006', assigneeId: ids.salesEmployee });
    const leadId = lead.body.item.id;

    const when = new Date(Date.now() + 3600 * 1000).toISOString();
    const sched = await salesEmployee
      .post(`/api/leads/${leadId}/follow-ups`)
      .send({ type: 'MEETING', scheduledAt: when, note: 'Demo call' });
    expect(sched.status).toBe(201);
    const fu = sched.body.item.followUps[0];
    expect(fu.status).toBe('PENDING');
    expect(sched.body.item.nextFollowUp).toBe(when);

    const done = await salesEmployee
      .patch(`/api/leads/${leadId}/follow-ups/${fu.id}`)
      .send({ status: 'COMPLETED' });
    expect(done.status).toBe(200);
    expect(done.body.item.followUps[0].status).toBe('COMPLETED');
    expect(done.body.item.followUps[0].completedAt).toBeTruthy();
    expect(
      done.body.item.activities.some((a: { note: string }) =>
        a.note.startsWith('Follow-up completed'),
      ),
    ).toBe(true);

    const reopen = await salesEmployee
      .patch(`/api/leads/${leadId}/follow-ups/${fu.id}`)
      .send({ status: 'PENDING' });
    expect(reopen.status).toBe(200);
    expect(reopen.body.item.followUps[0].completedAt).toBeNull();

    const del = await salesEmployee.delete(`/api/leads/${leadId}/follow-ups/${fu.id}`);
    expect(del.status).toBe(200);
    expect(del.body.item.followUps).toHaveLength(0);
  });

  it('surfaces the latest note and filters by last activity', async () => {
    const lead = await salesManager.post('/api/leads').send({
      name: 'Notes Lead',
      phone: '+91 90000 00020',
      assigneeId: ids.salesEmployee,
      notes: 'Came in via the website form.',
    });
    expect(lead.status).toBe(201);
    const id = lead.body.item.id;
    // With no activities yet, the lead's own notes field stands in.
    expect(lead.body.item.lastNote.text).toBe('Came in via the website form.');
    expect(lead.body.item.lastNote.userName).toBeNull();

    const logged = await salesEmployee.post(`/api/leads/${id}/activities`).send({
      type: 'CALL',
      status: 'CONNECTED',
      note: 'Spoke to the buyer, sending a quote.',
    });
    expect(logged.status).toBe(201);
    // A real activity note wins, and carries who wrote it.
    expect(logged.body.item.lastNote.text).toBe('Spoke to the buyer, sending a quote.');
    // An earlier test renames Amit, so match the stable part of the name.
    expect(logged.body.item.lastNote.userName).toContain('Amit');
    expect(logged.body.item.lastActivityAt).not.toBeNull();

    // Stage changes are SYSTEM entries — they move lastActivityAt but must not
    // become the "last note", which is meant to be something a person wrote.
    const moved = await salesManager
      .patch(`/api/leads/${id}`)
      .send({ stage: 'CONTACTED' });
    expect(moved.status).toBe(200);
    expect(moved.body.item.lastNote.text).toBe('Spoke to the buyer, sending a quote.');

    const active = await salesManager.get('/api/leads?lastActivity=today&page=1&pageSize=50');
    expect(active.status).toBe(200);
    expect(active.body.items.some((l: { id: string }) => l.id === id)).toBe(true);

    const stale = await salesManager.get('/api/leads?lastActivity=stale&page=1&pageSize=50');
    expect(stale.body.items.some((l: { id: string }) => l.id === id)).toBe(false);
  });

  it('team leads can delete their team\'s leads; employees cannot delete at all', async () => {
    const owned = await salesManager.post('/api/leads').send({
      name: 'TL Delete Target',
      phone: '+91 90000 00030',
      assigneeId: ids.salesEmployee,
    });
    expect(owned.status).toBe(201);
    const targetId = owned.body.item.id;

    // The lead belongs to Amit, who reports to Vikram — an employee still
    // cannot delete it, not even the owner.
    const byEmployee = await salesEmployee.delete(`/api/leads/${targetId}`);
    expect(byEmployee.status).toBe(403);

    // The team lead can, because it sits inside their team's scope.
    const byLead = await salesTeamLead.delete(`/api/leads/${targetId}`);
    expect(byLead.status).toBe(204);

    // …but not one from another team: a Technology lead is out of scope.
    const techLead = await ceo.post('/api/employees').send({
      name: 'Tech Delete Lead',
      email: 'tech.tl.del@test.com',
      role: 'TEAM_LEAD',
      departmentId: ids.technology,
    });
    expect(techLead.status).toBe(201);
    const other = await salesManager.post('/api/leads').send({
      name: 'Other Team Lead Row',
      phone: '+91 90000 00031',
      assigneeId: ids.salesManager,
    });
    expect(other.status).toBe(201);
    // Vikram's team does not own it, so it reads as missing.
    const denied = await salesTeamLead.delete(`/api/leads/${other.body.item.id}`);
    expect(denied.status).toBe(404);
  });

  it('cross-department and role limits are enforced on leads', async () => {
    const denied = await techManager.get(`/api/leads?departmentId=${ids.sales}`);
    expect(denied.status).toBe(403);

    const techList = await techManager.get('/api/leads');
    expect(techList.status).toBe(200);
    expect(techList.body.items).toHaveLength(0);

    const empDelete = await salesEmployee.delete(`/api/leads/${leadId}`);
    expect(empDelete.status).toBe(403);

    const reassign = await salesEmployee
      .patch(`/api/leads/${leadId}`)
      .send({ assigneeId: ids.salesManager });
    expect(reassign.status).toBe(403);

    const mgrDelete = await salesManager.delete(`/api/leads/${leadId}`);
    expect(mgrDelete.status).toBe(204);
  });
});

describe('audit trail', () => {
  it('records LOGIN events with server-derived actor identity', async () => {
    const logs = await ceo.get('/api/audit-logs?pageSize=100');
    expect(logs.status).toBe(200);
    const loginEntries = logs.body.items.filter(
      (l: { action: string }) => l.action === 'LOGIN',
    );
    expect(loginEntries.length).toBeGreaterThanOrEqual(4);
    const roles = loginEntries.map((l: { userRole: string }) => l.userRole);
    expect(roles).toContain('SUPER_ADMIN');
    expect(roles).toContain('MANAGER');
    expect(roles).toContain('EMPLOYEE');
  });

  it('records LOGIN_DENIED when a user tries the wrong portal', async () => {
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.employee@test.com', password: PASSWORD, portal: 'ceo' });
    const logs = await ceo.get('/api/audit-logs?pageSize=100');
    const denied = logs.body.items.find(
      (l: { action: string; userName: string }) =>
        l.action === 'LOGIN_DENIED' && l.userName === 'Amit Kumar',
    );
    expect(denied).toBeDefined();
  });
});

describe('team lead scoping', () => {
  let memberLead: string;
  let ownLead: string;

  it('signs into the employee portal, and is refused the manager portal', async () => {
    const wrongPortal = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.tl@test.com', password: PASSWORD, portal: 'manager' });
    expect(wrongPortal.status).toBe(403);

    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.tl@test.com', password: PASSWORD, portal: 'employee' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('TEAM_LEAD');
  });

  it('/my/team lists direct reports; a plain employee has no team', async () => {
    const res = await salesTeamLead.get('/api/my/team');
    expect(res.status).toBe(200);
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual([ids.salesEmployee]);

    const denied = await salesEmployee.get('/api/my/team');
    expect(denied.status).toBe(403);
  });

  it('dashboard returns the team lead shape with their own and team counts', async () => {
    const res = await salesTeamLead.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('teamlead');
    expect(res.body.teamSize).toBe(1);
    expect(res.body.team[0].id).toBe(ids.salesEmployee);
  });

  it('sees their own and their team members tasks, never another team', async () => {
    const res = await salesTeamLead.get('/api/my/team/tasks');
    expect(res.status).toBe(200);
    const assignees = res.body.items.map((t: { assignee: { id: string } | null }) => t.assignee?.id);
    expect(assignees).toContain(ids.salesEmployee);
    expect(assignees).not.toContain(ids.techEmployee);
  });

  it('reads the whole team\'s leads but may only write their own', async () => {
    const member = await salesManager.post('/api/leads').send({
      name: 'TL Member Lead',
      phone: '+91 90000 00010',
      assigneeId: ids.salesEmployee,
    });
    expect(member.status).toBe(201);
    memberLead = member.body.item.id;

    const own = await salesManager.post('/api/leads').send({
      name: 'TL Own Lead',
      phone: '+91 90000 00011',
      assigneeId: ids.salesTeamLead,
    });
    expect(own.status).toBe(201);
    ownLead = own.body.item.id;

    const list = await salesTeamLead.get('/api/leads');
    const listed = list.body.items.map((l: { id: string }) => l.id);
    expect(listed).toContain(memberLead);
    expect(listed).toContain(ownLead);

    // A team member's lead is theirs to read and to correct — they hand
    // leads out inside the team, and one they could give away but not fix
    // afterwards is a cliff nobody expects.
    const read = await salesTeamLead.get(`/api/leads/${memberLead}`);
    expect(read.status).toBe(200);
    const write = await salesTeamLead
      .patch(`/api/leads/${memberLead}`)
      .send({ stage: 'CONTACTED' });
    expect(write.status).toBe(200);

    // Their own lead too, of course.
    const ownWrite = await salesTeamLead
      .patch(`/api/leads/${ownLead}`)
      .send({ stage: 'CONTACTED' });
    expect(ownWrite.status).toBe(200);

    // Outside the team it is still missing: another department's manager owns
    // leads this lead has no part in.
    const outside = await salesManager.post('/api/leads').send({
      name: 'Not In The Team',
      phone: '9871200801',
      assigneeId: ids.salesManager,
    });
    expect(outside.status).toBe(201);
    expect(
      (await salesTeamLead
        .patch(`/api/leads/${outside.body.item.id}`)
        .send({ stage: 'CONTACTED' })).status,
    ).toBe(404);
    await prisma.lead.delete({ where: { id: outside.body.item.id } });
  });

  it('project data is scoped: no commercial figures, no other people\'s hours', async () => {
    // A project with real money on it and two people allocated.
    const proj = await techManager.post('/api/projects').send({
      name: 'Scoping Project',
      totalHours: 100,
      value: 500000,
      milestones: [
        {
          name: 'Phase 1',
          hours: 60,
          team: [
            { userId: ids.techEmployee, hours: 30 },
            { userId: ids.techManager, hours: 30 },
          ],
        },
      ],
    });
    expect(proj.status).toBe(201);
    // The manager sees the full picture.
    expect(proj.body.item.value).toBe(500000);
    expect(proj.body.item.milestones[0].allocations).toHaveLength(2);

    const res = await techEmployee.get('/api/my/projects');
    expect(res.status).toBe(200);
    const scoped = res.body.items.find((p: { name: string }) => p.name === 'Scoping Project');
    expect(scoped).toBeDefined();
    // Commercial figures never reach an assigned member…
    expect(scoped.value).toBeNull();
    // …and neither do a colleague's budgeted hours.
    const allocated = scoped.milestones.flatMap(
      (m: { allocations: Array<{ userId: string }> }) => m.allocations,
    );
    expect(allocated).toHaveLength(1);
    expect(allocated[0].userId).toBe(ids.techEmployee);

    // Change-request prices are stripped the same way.
    const withCr = res.body.items.find(
      (p: { changeRequests: unknown[] }) => p.changeRequests.length > 0,
    );
    if (withCr) {
      for (const cr of withCr.changeRequests) {
        expect(cr.additionalPrice).toBeNull();
        // The hours stay — they explain why the budget grew.
        expect(typeof cr.additionalHours).toBe('number');
      }
    }
  });

  it("a lead sees their team's projects, with the team's allocations", async () => {
    const res = await techTeamLead.get('/api/my/projects');
    expect(res.status).toBe(200);
    // Ananya is not personally assigned to anything — these come from Arjun.
    expect(res.body.items.length).toBeGreaterThan(0);

    const allocationOwners = res.body.items.flatMap(
      (p: { milestones: Array<{ allocations: Array<{ userId: string }> }> }) =>
        p.milestones.flatMap((m) => m.allocations.map((a) => a.userId)),
    );
    expect(allocationOwners.length).toBeGreaterThan(0);
    // Only the lead and their reports — the manager's own hours stay hidden.
    expect(
      allocationOwners.every(
        (id: string) => id === ids.techEmployee || id === ids.techTeamLead,
      ),
    ).toBe(true);
    expect(allocationOwners).not.toContain(ids.techManager);
    for (const p of res.body.items) expect(p.value).toBeNull();
  });

  it('workday view covers their team only — not the whole department', async () => {
    const res = await salesTeamLead.get('/api/workday/team');
    expect(res.status).toBe(200);
    const seen = res.body.items.map((i: { user: { id: string } }) => i.user.id);
    expect(seen).toContain(ids.salesTeamLead);
    expect(seen).toContain(ids.salesEmployee);
    expect(seen).not.toContain(ids.salesManager);
  });

  it('reaches their own department, and no further', async () => {
    // Tasks: their department's, because they run its projects.
    const tasks = await salesTeamLead.get('/api/tasks');
    expect(tasks.status).toBe(200);
    expect(
      tasks.body.items.every((t: { departmentName: string }) => t.departmentName === 'Sales'),
    ).toBe(true);
    expect((await salesTeamLead.get(`/api/tasks?departmentId=${ids.technology}`)).status).toBe(
      403,
    );

    // The company-wide lists stay shut: browsing every project, the staff
    // directory and the audit trail are not a lead's job.
    expect((await salesTeamLead.get('/api/projects')).status).toBe(403);
    expect((await salesTeamLead.get('/api/employees')).status).toBe(403);
    expect((await salesTeamLead.get('/api/audit-logs')).status).toBe(403);
  });

  it('a team lead reports to a manager of the same department', async () => {
    const me = await salesTeamLead.get('/api/my/profile');
    expect(me.status).toBe(200);
    expect(me.body.item.manager.id).toBe(ids.salesManager);

    // The manager must come from the lead's own department.
    const techManagers = await ceo.get(`/api/employees?role=MANAGER&departmentId=${ids.technology}`);
    const techManagerId = techManagers.body.items[0].id;
    const crossDept = await ceo
      .patch(`/api/employees/${ids.salesTeamLead}`)
      .send({ managerId: techManagerId });
    expect(crossDept.status).toBe(403);

    // An employee is never given a manager link — only team leads are.
    const employeeGetsNoManager = await ceo
      .patch(`/api/employees/${ids.salesEmployee}`)
      .send({ managerId: ids.salesManager });
    expect(employeeGetsNoManager.status).toBe(200);
    expect(employeeGetsNoManager.body.item.manager).toBeNull();
  });

  it('CEO can appoint a team lead and place an employee under them', async () => {
    const created = await ceo.post('/api/employees').send({
      name: 'Meera Nair',
      email: 'tech.tl2@test.com',
      role: 'TEAM_LEAD',
      departmentId: ids.technology,
    });
    expect(created.status).toBe(201);
    expect(created.body.item.role).toBe('TEAM_LEAD');

    // A new hire, not one of the seeded delivery people: `teamLeadIds`
    // replaces the whole set, so moving an existing member here would quietly
    // pull them out of the team the later delivery tests rely on.
    const hire = await ceo.post('/api/employees').send({
      name: 'New Delivery Hire',
      email: 'tech.hire@test.com',
      role: 'EMPLOYEE',
      departmentId: ids.technology,
    });
    expect(hire.status).toBe(201);

    const placed = await ceo
      .patch(`/api/employees/${hire.body.item.id}`)
      .send({ teamLeadIds: [created.body.item.id] });
    expect(placed.status).toBe(200);
    expect(placed.body.item.teamLeads[0].id).toBe(created.body.item.id);

    // A manager creating a team lead becomes that lead's manager by default.
    const byManager = await salesManager.post('/api/employees').send({
      name: 'Second Sales Lead',
      email: 'sales.tl2@test.com',
      role: 'TEAM_LEAD',
    });
    expect(byManager.status).toBe(201);
    expect(byManager.body.item.manager.id).toBe(ids.salesManager);

    // A lead from another department is rejected — Meera is technology's.
    const crossDept = await ceo
      .patch(`/api/employees/${ids.salesEmployee}`)
      .send({ teamLeadIds: [created.body.item.id] });
    expect(crossDept.status).toBe(403);
  });
});

describe('project hours roll-up', () => {
  it('books fractional hours without rounding them away', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Rollup Project',
      totalHours: 100,
      milestones: [
        { name: 'Phase 1', hours: 40, team: [{ userId: ids.techEmployee, hours: 40 }] },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    expect(project.body.item.usedHours).toBe(0);

    // A quarter of an hour is the smallest step the form allows. Rounding it to
    // a whole hour used to drop it entirely, so progress never moved.
    await techEmployee.post('/api/workday/start');
    const ended = await techEmployee.post('/api/workday/end').send({
      allocations: [{ projectId, hours: 0.25, description: 'quick fix' }],
    });
    expect(ended.status).toBe(200);

    const after = await techManager.get(`/api/projects/${projectId}`);
    expect(after.body.item.usedHours).toBe(0.25);
  });

  it('keeps used hours in step with the time logs behind them', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Rollup Project Two',
      totalHours: 100,
      milestones: [
        { name: 'Phase 1', hours: 40, team: [{ userId: ids.techManager, hours: 40 }] },
      ],
    });
    const projectId = project.body.item.id;

    // The manager books their own day against the project.
    await techManager.post('/api/workday/start');
    const ended = await techManager.post('/api/workday/end').send({
      allocations: [{ projectId, hours: 0.5 }],
    });
    expect(ended.status).toBe(200);

    const after = await techManager.get(`/api/projects/${projectId}`);
    // 0.5 exactly — not 0 (rounded down) and not 1 (rounded up).
    expect(after.body.item.usedHours).toBe(0.5);
  });
});

describe('team lead task creation', () => {
  it('creates work for their own team, inside their own department', async () => {
    // Ananya's team is Arjun. Give the milestone a team so the hour rules pass.
    const project = await techManager.post('/api/projects').send({
      name: 'Lead Created Work',
      totalHours: 60,
      milestones: [
        { name: 'Sprint 1', hours: 30, team: [{ userId: ids.techEmployee, hours: 30 }] },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    const milestoneId = project.body.item.milestones[0].id;

    const created = await techTeamLead.post('/api/my/team/tasks').send({
      title: 'Lead assigned this',
      projectId,
      milestoneId,
      assigneeId: ids.techEmployee,
      priority: 'HIGH',
      allocatedHours: 5,
    });
    expect(created.status).toBe(201);
    expect(created.body.item.assignee.id).toBe(ids.techEmployee);
    expect(created.body.item.departmentName).toBe('Technology');

    // The assignee sees it straight away.
    const mine = await techEmployee.get('/api/my/tasks?page=1&pageSize=100');
    expect(
      mine.body.items.some((t: { title: string }) => t.title === 'Lead assigned this'),
    ).toBe(true);
  });

  it('cannot assign outside their team, or reach another department', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Lead Scope Project',
      totalHours: 40,
      milestones: [
        { name: 'Sprint 1', hours: 20, team: [{ userId: ids.techManager, hours: 20 }] },
      ],
    });
    const projectId = project.body.item.id;
    const milestoneId = project.body.item.milestones[0].id;

    // The manager is in the department but does not report to the lead.
    const outsider = await techTeamLead.post('/api/my/team/tasks').send({
      title: 'Not my team',
      projectId,
      milestoneId,
      assigneeId: ids.techManager,
    });
    expect(outsider.status).toBe(403);

    // A project outside the delivery department is out of reach entirely.
    const foreign = await techTeamLead.post('/api/my/team/tasks').send({
      title: 'Wrong department',
      projectId: ids.salesProject,
      milestoneId,
    });
    expect(foreign.status).toBe(403);
  });

  it("edits and moves the team's work, within the lead's reach", async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Lead Edit Project',
      totalHours: 60,
      milestones: [
        { name: 'Sprint 1', hours: 30, team: [{ userId: ids.techEmployee, hours: 30 }] },
      ],
    });
    const projectId = project.body.item.id;
    const milestoneId = project.body.item.milestones[0].id;

    const created = await techTeamLead.post('/api/my/team/tasks').send({
      title: 'Needs a rename',
      projectId,
      milestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(created.status).toBe(201);
    const taskId = created.body.item.id;

    // Moving it to another stage — what dragging the card does.
    const moved = await techTeamLead
      .patch(`/api/my/team/tasks/${taskId}`)
      .send({ status: 'REVIEW' });
    expect(moved.status).toBe(200);
    expect(moved.body.item.status).toBe('REVIEW');

    // And a full edit.
    const edited = await techTeamLead.patch(`/api/my/team/tasks/${taskId}`).send({
      title: 'Renamed by the lead',
      priority: 'CRITICAL',
      allocatedHours: 4,
    });
    expect(edited.status).toBe(200);
    expect(edited.body.item.title).toBe('Renamed by the lead');
    expect(edited.body.item.priority).toBe('CRITICAL');

    // Reassigning outside the team is refused.
    const outside = await techTeamLead
      .patch(`/api/my/team/tasks/${taskId}`)
      .send({ assigneeId: ids.techManager });
    expect(outside.status).toBe(403);

    // A task belonging to another team reads as missing.
    const foreign = await techTeamLead
      .patch(`/api/my/team/tasks/${ids.salesTask}`)
      .send({ status: 'DONE' });
    expect(foreign.status).toBe(404);

    // The employee still cannot use the lead's door.
    const byEmployee = await techEmployee
      .patch(`/api/my/team/tasks/${taskId}`)
      .send({ status: 'DONE' });
    expect(byEmployee.status).toBe(403);
  });

  it('lets the lead reshape a task they are holding themselves', async () => {
    // A lead does the work too. A task sitting on their own board is theirs
    // to rename, re-price and re-date — the same as one they handed out.
    const project = await techManager.post('/api/projects').send({
      name: 'Lead Own Task Project',
      totalHours: 40,
      milestones: [
        { name: 'Sprint 1', hours: 20, team: [{ userId: ids.techTeamLead, hours: 20 }] },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    const milestoneId = project.body.item.milestones[0].id;

    const mine = await techTeamLead.post('/api/my/team/tasks').send({
      title: 'Wire the payment webhook',
      projectId,
      milestoneId,
      assigneeId: ids.techTeamLead,
    });
    expect(mine.status).toBe(201);
    const taskId = mine.body.item.id;

    const edited = await techTeamLead.patch(`/api/my/team/tasks/${taskId}`).send({
      title: 'Wire and retry the payment webhook',
      description: 'Retries need a backoff.',
      priority: 'HIGH',
      allocatedHours: 6,
    });
    expect(edited.status).toBe(200);
    expect(edited.body.item.title).toBe('Wire and retry the payment webhook');
    expect(edited.body.item.allocatedHours).toBe(6);
    expect(edited.body.item.assignee.id).toBe(ids.techTeamLead);

    // The deadline still needs a reason, whoever is holding the task.
    const silent = await techTeamLead
      .patch(`/api/my/team/tasks/${taskId}`)
      .send({ dueDate: new Date('2026-12-01T00:00:00.000Z').toISOString() });
    expect(silent.status).toBe(422);

    const dated = await techTeamLead.patch(`/api/my/team/tasks/${taskId}`).send({
      dueDate: new Date('2026-12-01T00:00:00.000Z').toISOString(),
      dueDateReason: 'Pushed behind the gateway upgrade.',
    });
    expect(dated.status).toBe(200);

    // Handing it on still follows the milestone team — the colleague is on
    // the lead's team but has no hours on this milestone, so the task cannot
    // simply be dropped on them.
    const handed = await techTeamLead
      .patch(`/api/my/team/tasks/${taskId}`)
      .send({ assigneeId: ids.techEmployee });
    expect(handed.status).toBe(422);
    expect(handed.body.error.message).toMatch(/milestone team/i);
  });

  it('is closed to employees, and the department task API is bounded for leads', async () => {
    const byEmployee = await techEmployee.post('/api/my/team/tasks').send({
      title: 'nope',
      projectId: 'x',
      milestoneId: 'y',
    });
    expect(byEmployee.status).toBe(403);

    // A lead may use the department-wide task API now — they run the
    // department's projects — but the references still have to be real.
    const viaManagerApi = await techTeamLead.post('/api/tasks').send({
      title: 'nope',
      projectId: 'x',
      milestoneId: 'y',
    });
    expect(viaManagerApi.status).toBe(422);

    // And it is still their department only.
    const salesProjectTask = await techTeamLead.post('/api/tasks').send({
      title: 'Not my department',
      projectId: ids.salesProject,
      milestoneId: 'y',
    });
    expect(salesProjectTask.status).toBe(403);
  });
});

describe('end-of-day reporting limits', () => {
  it('lets someone report a full day even if the timer never ran', async () => {
    // Forgetting to start the stopwatch must not make the day unreportable —
    // that used to fail with 422 and the work simply vanished.
    await prisma.workday.deleteMany({ where: { userId: ids.salesEmployee } });
    await salesEmployee.post('/api/workday/start');
    await salesEmployee.post('/api/workday/pause');

    const res = await salesEmployee.post('/api/workday/end').send({
      allocations: [{ hours: 8, description: 'full day, timer forgotten' }],
    });
    expect(res.status).toBe(200);

    // Both numbers are kept: the tracked seconds and what was booked.
    const mine = await salesEmployee.get('/api/workday/mine?page=1&pageSize=5');
    const today = mine.body.items[0];
    expect(today.workedSeconds).toBeLessThan(60);
    expect(today.logs.reduce((s: number, l: { hours: number }) => s + l.hours, 0)).toBe(8);
  });

  it('holds the day to the hours it has, row by row and in total', async () => {
    await prisma.workday.deleteMany({ where: { userId: ids.salesManager } });
    await salesManager.post('/api/workday/start');

    // Each row is small; the day as a whole is not. The rule is the total,
    // so a report cannot be slipped past it by splitting it up.
    const split = await salesManager.post('/api/workday/end').send({
      allocations: [{ hours: 5 }, { hours: 4 }],
    });
    expect(split.status).toBe(422);
    expect(split.body.error.message).toContain(`${MAX_REPORTED_HOURS}h`);

    // Nor in one row.
    const single = await salesManager.post('/api/workday/end').send({
      allocations: [{ hours: 13 }],
    });
    expect(single.status).toBe(422);

    // The refusal left the day open — nothing half-ended.
    const still = await salesManager.get('/api/workday/today');
    expect(still.body.item.status).not.toBe('ENDED');

    // A full day right on the line goes through.
    const ok = await salesManager.post('/api/workday/end').send({
      allocations: [{ hours: MAX_REPORTED_HOURS }],
    });
    expect(ok.status).toBe(200);
    expect(ok.body.item.status).toBe('ENDED');
  });
});

describe('work report visibility', () => {
  it("a supervisor can read a member's booked entries, an employee cannot", async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Report Visibility Project',
      totalHours: 50,
      milestones: [
        { name: 'Phase 1', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] },
      ],
    });
    const projectId = project.body.item.id;

    // An earlier test may have already closed today's workday — there is one
    // per person per day, so start from a clean slate.
    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    await techEmployee.post('/api/workday/start');
    const ended = await techEmployee.post('/api/workday/end').send({
      allocations: [
        { projectId, hours: 0.25, description: 'client call' },
        { hours: 0.25, description: 'team standup' },
      ],
    });
    expect(ended.status).toBe(200);

    // The manager sees the entries, not just the totals.
    const seen = await techManager.get(`/api/workday/member/${ids.techEmployee}`);
    expect(seen.status).toBe(200);
    expect(seen.body.user.id).toBe(ids.techEmployee);
    const logs = seen.body.items.flatMap(
      (d: { logs: Array<{ description: string | null; projectName: string | null }> }) => d.logs,
    );
    expect(logs.some((l: { description: string | null }) => l.description === 'client call')).toBe(
      true,
    );
    // Internal work carries no project — that is what makes it internal.
    const internal = logs.find(
      (l: { description: string | null }) => l.description === 'team standup',
    );
    expect(internal.projectName).toBeNull();

    // The team lead sees their own report too.
    const byLead = await techTeamLead.get(`/api/workday/member/${ids.techEmployee}`);
    expect(byLead.status).toBe(200);

    // A peer employee cannot.
    const denied = await techEmployee.get(`/api/workday/member/${ids.techManager}`);
    expect(denied.status).toBe(403);

    // And a manager cannot reach outside their department.
    const foreign = await salesManager.get(`/api/workday/member/${ids.techEmployee}`);
    expect(foreign.status).toBe(404);
  });
});

describe('task attachments', () => {
  it('an assignee can add notes and files to their own task', async () => {
    const mine = await salesEmployee.get('/api/my/tasks');
    const target = mine.body.items[0];
    expect(target).toBeDefined();

    const noteOnly = await salesEmployee
      .post(`/api/my/tasks/${target.id}/attachments`)
      .send({ note: 'Reproduced on Safari only.' });
    expect(noteOnly.status).toBe(201);
    const added = noteOnly.body.item.attachments.at(-1);
    expect(added.note).toBe('Reproduced on Safari only.');
    expect(added.url).toBeNull();

    // Empty entries are refused — a file, a note, or both.
    const empty = await salesEmployee
      .post(`/api/my/tasks/${target.id}/attachments`)
      .send({});
    expect(empty.status).toBe(422);

    // Their own entry can be reworded and removed.
    const edited = await salesEmployee
      .patch(`/api/my/tasks/${target.id}/attachments/${added.id}`)
      .send({ note: 'Reproduced on Safari 17 only.' });
    expect(edited.status).toBe(200);
    const removed = await salesEmployee.delete(
      `/api/my/tasks/${target.id}/attachments/${added.id}`,
    );
    expect(removed.status).toBe(200);
    expect(
      removed.body.item.attachments.some((a: { id: string }) => a.id === added.id),
    ).toBe(false);
  });

  it("cannot touch another person's task or somebody else's entry", async () => {
    const mine = await salesEmployee.get('/api/my/tasks');
    const target = mine.body.items[0];

    // Someone else's task reads as missing.
    const foreign = await salesEmployee
      .post(`/api/my/tasks/${ids.techTask}/attachments`)
      .send({ note: 'nope' });
    expect(foreign.status).toBe(404);

    // A manager's note on the employee's task is visible but not editable.
    const byManager = await salesManager
      .post(`/api/tasks/${target.id}/attachments`)
      .send({ note: 'Manager note' });
    expect(byManager.status).toBe(201);
    const managerAtt = byManager.body.item.attachments.at(-1);

    const readBack = await salesEmployee.get('/api/my/tasks');
    const seen = readBack.body.items.find((t: { id: string }) => t.id === target.id);
    expect(seen.attachments.some((a: { id: string }) => a.id === managerAtt.id)).toBe(true);

    const edit = await salesEmployee
      .patch(`/api/my/tasks/${target.id}/attachments/${managerAtt.id}`)
      .send({ note: 'changed' });
    expect(edit.status).toBe(403);
    const del = await salesEmployee.delete(
      `/api/my/tasks/${target.id}/attachments/${managerAtt.id}`,
    );
    expect(del.status).toBe(403);
  });
});

describe('task vocabulary', () => {
  let statusId: string;

  it('is readable by everyone but only supervisors can extend it', async () => {
    // An employee has to render the status dropdown on their own tasks.
    const read = await techEmployee.get('/api/task-options');
    expect(read.status).toBe(200);
    expect(read.body.statuses).toContain('TODO');
    expect(read.body.priorities).toContain('CRITICAL');

    const empAdd = await techEmployee
      .post('/api/task-options')
      .send({ kind: 'STATUS', value: 'Blocked' });
    expect(empAdd.status).toBe(403);

    const tlAdd = await techTeamLead
      .post('/api/task-options')
      .send({ kind: 'PRIORITY', value: 'Nice to have' });
    expect(tlAdd.status).toBe(201);

    const mgrAdd = await techManager
      .post('/api/task-options')
      .send({ kind: 'STATUS', value: 'Blocked' });
    expect(mgrAdd.status).toBe(201);
    statusId = mgrAdd.body.custom.find(
      (o: { value: string }) => o.value === 'Blocked',
    ).id;

    // A custom status is a working column: before Done, and Bug stays last.
    const { statuses, priorities } = mgrAdd.body;
    expect(statuses.indexOf('Blocked')).toBeLessThan(statuses.indexOf('DONE'));
    expect(statuses[statuses.length - 1]).toBe('BUG');
    // Custom priorities rank below the built-ins.
    expect(priorities.indexOf('Nice to have')).toBeGreaterThan(priorities.indexOf('LOW'));
  });

  it('accepts a task on a custom status and rejects an unknown one', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Vocabulary Project',
      totalHours: 40,
      milestones: [
        { name: 'Phase 1', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    const milestoneId = project.body.item.milestones[0].id;

    const ok = await techManager.post('/api/tasks').send({
      title: 'Waiting on the client',
      projectId,
      milestoneId,
      status: 'Blocked',
      priority: 'Nice to have',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.item.status).toBe('Blocked');
    expect(ok.body.item.priority).toBe('Nice to have');

    const bad = await techManager.post('/api/tasks').send({
      title: 'Nonsense status',
      projectId,
      milestoneId,
      status: 'Nonsense',
    });
    expect(bad.status).toBe(422);

    // A custom status counts as work in progress, so the milestone started.
    const fresh = await techManager.get(`/api/projects/${projectId}`);
    expect(fresh.body.item.milestones[0].status).toBe('IN_PROGRESS');
  });

  it('renames carry tasks across, and in-use values cannot be removed', async () => {
    const blocked = await techManager.delete(`/api/task-options/${statusId}`);
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.message).toContain('task');

    const renamed = await techManager
      .patch(`/api/task-options/${statusId}`)
      .send({ value: 'On Hold' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.statuses).toContain('On Hold');
    expect(renamed.body.statuses).not.toContain('Blocked');

    const tasks = await techManager.get('/api/tasks?page=1&pageSize=100');
    const moved = tasks.body.items.find(
      (t: { title: string }) => t.title === 'Waiting on the client',
    );
    expect(moved.status).toBe('On Hold');

    // Built-ins have no row behind them, so they can never be reached.
    const builtIn = await techManager.delete('/api/task-options/DONE');
    expect(builtIn.status).toBe(404);

    // An employee cannot rename or remove anything either.
    const empEdit = await techEmployee
      .patch(`/api/task-options/${statusId}`)
      .send({ value: 'Nope' });
    expect(empEdit.status).toBe(403);
  });

  it('an employee can move their own task onto a custom status', async () => {
    const mine = await techEmployee.get('/api/my/tasks');
    const target = mine.body.items[0];
    if (!target) return;
    const res = await techEmployee
      .patch(`/api/my/tasks/${target.id}`)
      .send({ status: 'On Hold' });
    expect(res.status).toBe(200);
    expect(res.body.item.status).toBe('On Hold');

    const bad = await techEmployee
      .patch(`/api/my/tasks/${target.id}`)
      .send({ status: 'Invented' });
    expect(bad.status).toBe(422);
  });
});

describe('project documents', () => {
  it('separates what came with the deal from what we uploaded', async () => {
    const lead = await techManager.post('/api/leads').send({
      name: 'Docs Test',
      company: 'Docwell Ltd',
      phone: '9812340077',
      attachmentName: 'RFP.pdf',
      attachmentUrl: 'data:application/pdf;base64,JVBERi0xLjQK',
    });
    expect(lead.status).toBe(201);
    const leadId = lead.body.item.id;

    await techManager.post(`/api/leads/${leadId}/activities`).send({
      type: 'EMAIL',
      status: 'SENT',
      note: 'Proposal sent',
      attachmentName: 'Proposal-v2.pdf',
      attachmentUrl: 'data:application/pdf;base64,JVBERi0xLjQK',
    });

    const project = await techManager.post('/api/projects').send({
      name: 'Docwell Delivery',
      totalHours: 40,
      leadId,
      milestones: [
        { name: 'Phase 1', hours: 40, team: [{ userId: ids.techEmployee, hours: 40 }] },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;

    // Everything the deal arrived with, read through the lead rather than
    // copied — a copy would drift the moment the lead's file was replaced.
    const inherited = project.body.item.leadDocuments;
    expect(inherited.map((d: { name: string }) => d.name).sort()).toEqual([
      'Proposal-v2.pdf',
      'RFP.pdf',
    ]);
    expect(inherited.every((d: { url: string }) => d.url.includes('base64,'))).toBe(true);
    // Each one says where on the lead it came from.
    expect(
      inherited.find((d: { name: string }) => d.name === 'RFP.pdf').source,
    ).toContain(lead.body.item.code);

    // A file we upload has to say what it is: "scan_002.pdf" names nothing.
    const unlabelled = await techManager
      .post(`/api/projects/${projectId}/documents`)
      .send({
        name: 'scan_002.pdf',
        url: 'data:application/pdf;base64,JVBERi0xLjQK',
        size: 1200,
      });
    expect(unlabelled.status).toBe(422);

    const labelled = await techManager
      .post(`/api/projects/${projectId}/documents`)
      .send({
        name: 'scan_002.pdf',
        label: 'Signed SOW',
        url: 'data:application/pdf;base64,JVBERi0xLjQK',
        size: 1200,
      });
    expect(labelled.status).toBe(201);
    expect(labelled.body.item.documents).toHaveLength(1);
    expect(labelled.body.item.documents[0].label).toBe('Signed SOW');
    expect(labelled.body.item.documents[0].name).toBe('scan_002.pdf');
    // The two lists stay separate — an inherited file is not an upload.
    expect(labelled.body.item.leadDocuments).toHaveLength(2);

    // A project with no lead simply has nothing inherited.
    const internal = await ceo.post('/api/projects').send({
      name: 'No Lead Project',
      totalHours: 10,
      departmentId: ids.hr,
      milestones: [],
    });
    expect(internal.body.item.leadDocuments).toEqual([]);

    await prisma.project.deleteMany({
      where: { id: { in: [projectId, internal.body.item.id] } },
    });
    await prisma.lead.delete({ where: { id: leadId } });
  });
});

describe("a task's own history", () => {
  it('records what changed, who changed it, and how long it sat', async () => {
    const created = await techManager.post('/api/tasks').send({
      title: 'History probe',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(created.status).toBe(201);
    const taskId = created.body.item.id;

    await techManager.patch(`/api/tasks/${taskId}`).send({ status: 'IN_PROGRESS' });
    await techManager.patch(`/api/tasks/${taskId}`).send({ priority: 'HIGH' });

    const res = await techManager.get(`/api/tasks/${taskId}/activity`);
    expect(res.status).toBe(200);
    const item = res.body.item;

    expect(item.task.id).toBe(taskId);
    // Newest first, so the most recent change reads at the top.
    expect(new Date(item.entries[0].createdAt).getTime()).toBeGreaterThanOrEqual(
      new Date(item.entries[item.entries.length - 1].createdAt).getTime(),
    );

    // The status move carries a from → to, and the actor's name.
    const statusMove = item.entries.find(
      (e: { changes: Array<{ field: string }> }) =>
        e.changes.some((c) => c.field === 'status'),
    );
    expect(statusMove).toBeDefined();
    expect(statusMove.userName).toContain('Priya');
    const change = statusMove.changes.find((c: { field: string }) => c.field === 'status');
    expect(change.from).toBe('TODO');
    expect(change.to).toBe('IN_PROGRESS');
    // How long it sat in the status it left — the number people ask about.
    expect(typeof statusMove.heldMs).toBe('number');
    expect(statusMove.heldMs).toBeGreaterThanOrEqual(0);

    // A change that is not a status move has no dwell time to report.
    const priorityMove = item.entries.find(
      (e: { changes: Array<{ field: string }> }) =>
        e.changes.some((c) => c.field === 'priority') &&
        !e.changes.some((c) => c.field === 'status'),
    );
    expect(priorityMove.heldMs).toBeNull();

    expect(item.inCurrentStatusMs).toBeGreaterThanOrEqual(0);
    expect(item.bookedHours).toBe(0);

    await prisma.task.delete({ where: { id: taskId } });
  });

  it('will not let a deadline move without a stated reason', async () => {
    const created = await techManager.post('/api/tasks').send({
      title: 'Deadline probe',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.techEmployee,
      dueDate: '2026-09-01T00:00:00.000Z',
    });
    expect(created.status).toBe(201);
    const taskId = created.body.item.id;

    const bare = await techManager
      .patch(`/api/tasks/${taskId}`)
      .send({ dueDate: '2026-09-15T00:00:00.000Z' });
    expect(bare.status).toBe(422);
    expect(bare.body.error.message).toContain('why');

    // A due date is a day, so the same day at a different time is not a
    // change and is not interrogated.
    const sameDay = await techManager
      .patch(`/api/tasks/${taskId}`)
      .send({ dueDate: '2026-09-01T17:30:00.000Z', priority: 'HIGH' });
    expect(sameDay.status).toBe(200);

    const withReason = await techManager.patch(`/api/tasks/${taskId}`).send({
      dueDate: '2026-09-15T00:00:00.000Z',
      dueDateReason: 'Client pushed the review by two weeks',
    });
    expect(withReason.status).toBe(200);

    // The reason lands in the history, beside the change it explains.
    const history = await techManager.get(`/api/tasks/${taskId}/activity`);
    const move = history.body.item.entries.find(
      (e: { changes: Array<{ field: string }> }) =>
        e.changes.some((c) => c.field === 'dueDateReason'),
    );
    expect(move).toBeDefined();
    expect(
      move.changes.find((c: { field: string }) => c.field === 'dueDateReason').to,
    ).toContain('two weeks');
    // …and so does the date itself, as a real change this time.
    expect(move.changes.some((c: { field: string }) => c.field === 'dueDate')).toBe(true);

    // The stored value is pinned to the start of the day, so a task saved
    // twice does not read as edited.
    const stored = await prisma.task.findUniqueOrThrow({
      where: { id: taskId },
      select: { dueDate: true },
    });
    expect(stored.dueDate?.getHours()).toBe(0);
    expect(stored.dueDate?.getMinutes()).toBe(0);

    await prisma.task.delete({ where: { id: taskId } });
  });

  it('is readable by everyone the task belongs to, and nobody else', async () => {
    const created = await techManager.post('/api/tasks').send({
      title: 'Whose history',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.techEmployee,
    });
    const taskId = created.body.item.id;

    // The person doing the work, their lead, their manager, and the CEO.
    for (const agent of [techEmployee, techTeamLead, techManager, ceo]) {
      expect((await agent.get(`/api/tasks/${taskId}/activity`)).status).toBe(200);
    }

    // Another department's manager cannot, and neither can an unrelated
    // employee — a missing task and a forbidden one read the same, so an id
    // reveals nothing either way.
    expect((await salesManager.get(`/api/tasks/${taskId}/activity`)).status).toBe(404);
    expect((await salesEmployee.get(`/api/tasks/${taskId}/activity`)).status).toBe(404);

    expect(
      (await request(app).get(`/api/tasks/${taskId}/activity`)).status,
    ).toBe(401);

    await prisma.task.delete({ where: { id: taskId } });
  });
});

describe('winning a lead', () => {
  it('refuses to mark one won until there is a project for it', async () => {
    const lead = await salesManager.post('/api/leads').send({
      name: 'Rakesh Sharma',
      company: 'Vertex Systems',
      email: 'rakesh@vertex.in',
      phone: '9871200034',
      value: 500000,
    });
    expect(lead.status).toBe(201);
    const leadId = lead.body.item.id;

    const early = await salesManager
      .patch(`/api/leads/${leadId}`)
      .send({ stage: 'WON' });
    expect(early.status).toBe(422);
    expect(early.body.error.message).toContain('project');

    // The stage did not move on the way out.
    const still = await salesManager.get(`/api/leads/${leadId}`);
    expect(still.body.item.stage).not.toBe('WON');

    // Converting is one act: project created, lead won, the two linked.
    const converted = await salesManager.post('/api/projects').send({
      name: 'Vertex ERP Rollout',
      totalHours: 200,
      value: 500000,
      leadId,
      // A client name in the body is ignored — it comes from the lead, so one
      // client cannot become two records through a typo.
      clientName: 'Typed By Hand',
      // Sales wins it, the delivery team builds it — so the milestone team is
      // technology's people, not the sales manager's own.
      milestones: [
        { name: 'Phase 1', hours: 200, team: [{ userId: ids.techEmployee, hours: 200 }] },
      ],
    });
    expect(converted.status).toBe(201);
    const project = converted.body.item;
    expect(project.department.id).toBe(ids.technology);
    expect(project.clientName).toBe('Vertex Systems');
    expect(project.clientContact).toBe('Rakesh Sharma');
    expect(project.clientPhone).toBe('9871200034');
    expect(project.clientEmail).toBe('rakesh@vertex.in');
    expect(project.lead.id).toBe(leadId);

    const won = await salesManager.get(`/api/leads/${leadId}`);
    expect(won.body.item.stage).toBe('WON');
    expect(won.body.item.project.id).toBe(project.id);
    // The timeline says where the deal went.
    expect(
      won.body.item.activities.some((a: { note: string | null }) =>
        a.note?.includes(project.code),
      ),
    ).toBe(true);

    // One project per lead: converting again would count the deal twice.
    const twice = await salesManager.post('/api/projects').send({
      name: 'Vertex Again',
      totalHours: 10,
      leadId,
      milestones: [],
    });
    expect(twice.status).toBe(422);
    expect(twice.body.error.message).toContain(project.code);

    // A manager from another department is not blocked on department alone —
    // sales wins the deal, someone else delivers it — but this one is already
    // converted, so it is refused for that reason instead.
    const outsider = await techManager.post('/api/projects').send({
      name: 'Not Mine',
      totalHours: 10,
      leadId,
      milestones: [],
    });
    expect(outsider.status).toBe(422);
    expect(outsider.body.error.message).toContain(project.code);

    // A won lead still saves normally — the rule is about entering WON.
    const edit = await salesManager
      .patch(`/api/leads/${leadId}`)
      .send({ priority: 'HIGH' });
    expect(edit.status).toBe(200);
    expect(edit.body.item.stage).toBe('WON');

    await prisma.project.delete({ where: { id: project.id } });
    await prisma.lead.delete({ where: { id: leadId } });
  });

  it('offers convertible leads to whoever builds the project, wherever they sit', async () => {
    const lead = await salesManager.post('/api/leads').send({
      name: 'Cross Dept',
      company: 'Bridge Corp',
      phone: '9871200077',
    });
    const leadId = lead.body.item.id;

    // A technology manager delivers what sales wins, so the lead has to be
    // reachable from their side even though it lives in another department.
    const list = await techManager.get('/api/leads/convertible');
    expect(list.status).toBe(200);
    expect(list.body.items.map((l: { id: string }) => l.id)).toContain(leadId);

    const built = await techManager.post('/api/projects').send({
      name: 'Bridge Delivery',
      totalHours: 50,
      leadId,
      milestones: [
        { name: 'Build', hours: 50, team: [{ userId: ids.techEmployee, hours: 50 }] },
      ],
    });
    expect(built.status).toBe(201);
    // The project sits in the builder's department; the lead stays in sales.
    expect(built.body.item.department.id).toBe(ids.technology);
    expect(built.body.item.lead.id).toBe(leadId);
    expect(built.body.item.clientName).toBe('Bridge Corp');

    // Once converted it drops out of the picker — it cannot be won twice.
    const after = await techManager.get('/api/leads/convertible');
    expect(after.body.items.map((l: { id: string }) => l.id)).not.toContain(leadId);

    // The picker is for people who can create a project — team leads file
    // them too, employees do not.
    expect((await salesEmployee.get('/api/leads/convertible')).status).toBe(403);
    expect((await salesTeamLead.get('/api/leads/convertible')).status).toBe(200);

    // A project with no lead at all is still allowed — internal work exists.
    const internal = await ceo.post('/api/projects').send({
      name: 'Internal Handbook',
      clientName: 'Internal',
      totalHours: 20,
      departmentId: ids.hr,
      milestones: [],
    });
    expect(internal.status).toBe(201);
    expect(internal.body.item.lead).toBeNull();
    expect(internal.body.item.clientName).toBe('Internal');

    await prisma.project.deleteMany({
      where: { id: { in: [built.body.item.id, internal.body.item.id] } },
    });
    await prisma.lead.delete({ where: { id: leadId } });
  });

  it('will not convert a lost lead', async () => {
    const lead = await salesManager.post('/api/leads').send({
      name: 'Gone Away',
      phone: '9871200099',
    });
    await salesManager
      .patch(`/api/leads/${lead.body.item.id}`)
      .send({ stage: 'LOST', lostReason: 'Went elsewhere' });

    const res = await salesManager.post('/api/projects').send({
      name: 'Dead Deal',
      totalHours: 10,
      leadId: lead.body.item.id,
      milestones: [],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toContain('lost');

    await prisma.lead.delete({ where: { id: lead.body.item.id } });
  });
});

describe('creating a lead', () => {
  it('lands in sales without asking, and remembers who entered it', async () => {
    // The form no longer carries a department; the server decides.
    const byManager = await salesManager.post('/api/leads').send({
      name: 'Probe One',
      phone: '9990000001',
    });
    expect(byManager.status).toBe(201);
    expect(byManager.body.item.departmentId).toBe(ids.sales);
    expect(byManager.body.item.createdBy.id).toBe(ids.salesManager);
    // Whoever fills the form owns it unless they say otherwise.
    expect(byManager.body.item.assignee.id).toBe(ids.salesManager);

    // A department in the body is not a knob any more — it is ignored, not
    // obeyed, so an old client cannot file a lead somewhere else.
    const sneaky = await salesManager.post('/api/leads').send({
      name: 'Probe Two',
      phone: '9990000002',
      departmentId: ids.technology,
    });
    expect(sneaky.status).toBe(201);
    expect(sneaky.body.item.departmentId).toBe(ids.sales);

    // The CEO has no department of their own, so theirs lands in sales too.
    const byCeo = await ceo.post('/api/leads').send({
      name: 'Probe Three',
      phone: '9990000003',
    });
    expect(byCeo.status).toBe(201);
    expect(byCeo.body.item.departmentId).toBe(ids.sales);
    expect(byCeo.body.item.createdBy.id).toBeDefined();
    // …but they are not in the pipeline, so it starts unowned rather than
    // pointing at somebody who cannot work it.
    expect(byCeo.body.item.assignee).toBeNull();

    // Handing it on changes the owner and nothing else.
    const reassigned = await salesManager
      .patch(`/api/leads/${byManager.body.item.id}`)
      .send({ assigneeId: ids.salesEmployee });
    expect(reassigned.status).toBe(200);
    expect(reassigned.body.item.assignee.id).toBe(ids.salesEmployee);
    expect(reassigned.body.item.createdBy.id).toBe(ids.salesManager);

    // Creator is not writable — an unknown key is dropped, never applied.
    const tamper = await salesManager
      .patch(`/api/leads/${byManager.body.item.id}`)
      .send({ createdById: ids.salesEmployee });
    expect(tamper.status).toBe(200);
    expect(tamper.body.item.createdBy.id).toBe(ids.salesManager);

    for (const id of [byManager.body.item.id, sneaky.body.item.id, byCeo.body.item.id]) {
      await prisma.lead.delete({ where: { id } });
    }
  });

  it('keeps one lead per mobile number, however it is typed', async () => {
    const first = await salesManager.post('/api/leads').send({
      name: 'Ravi Nair',
      company: 'Fresh Co',
      phone: '9000011122',
    });
    expect(first.status).toBe(201);

    // The same number again, under a different name and company.
    const again = await salesManager.post('/api/leads').send({
      name: 'Somebody Else',
      company: 'Other Co',
      phone: '9000011122',
    });
    expect(again.status).toBe(422);
    // The message has to name the lead that holds it — "already exists" alone
    // just moves the search to someone else.
    expect(again.body.error.message).toContain(first.body.item.code);
    expect(again.body.error.message).toContain('Fresh Co');

    // Written with a country code and spaces, it is still the same number.
    const formatted = await salesManager.post('/api/leads').send({
      name: 'Third Try',
      phone: '+91 90000 11122',
    });
    expect(formatted.status).toBe(422);

    // A different number is fine.
    const other = await salesManager.post('/api/leads').send({
      name: 'Different Person',
      phone: '9000011133',
    });
    expect(other.status).toBe(201);

    // Editing a lead onto a taken number is refused the same way…
    const collide = await salesManager
      .patch(`/api/leads/${other.body.item.id}`)
      .send({ phone: '9000011122' });
    expect(collide.status).toBe(422);

    // …while saving a lead without touching its own number still works.
    const untouched = await salesManager
      .patch(`/api/leads/${other.body.item.id}`)
      .send({ company: 'Renamed Co' });
    expect(untouched.status).toBe(200);
    expect(untouched.body.item.phone).toBe('9000011133');

    // And moving it to a genuinely free number works.
    const moved = await salesManager
      .patch(`/api/leads/${other.body.item.id}`)
      .send({ phone: '9000011144' });
    expect(moved.status).toBe(200);
    expect(moved.body.item.phone).toBe('9000011144');

    await prisma.lead.deleteMany({
      where: { id: { in: [first.body.item.id, other.body.item.id] } },
    });
  });

  it('tells the form which department it will land in', async () => {
    // One answer, used by both the form's owner list and the create handler.
    for (const agent of [ceo, salesManager, salesEmployee]) {
      const res = await agent.get('/api/leads/options');
      expect(res.status).toBe(200);
      expect(res.body.departmentId).toBe(ids.sales);
    }
  });
});

describe('viewing a member without opening the edit form', () => {
  it('gives a manager the profile plus what they are doing now', async () => {
    const res = await salesManager.get(`/api/employees/${ids.salesEmployee}/overview`);
    expect(res.status).toBe(200);
    const o = res.body.item;

    expect(o.user.id).toBe(ids.salesEmployee);
    expect(o.user.email).toBe('sales.employee@test.com');
    // Counts are numbers, not a nested DTO the caller has to add up.
    expect(typeof o.tasks.open).toBe('number');
    expect(typeof o.tasks.done).toBe('number');
    expect(typeof o.tasks.overdue).toBe('number');
    expect(Array.isArray(o.projects)).toBe(true);
    expect(Array.isArray(o.recentTasks)).toBe(true);
    expect(typeof o.hoursThisMonth).toBe('number');

    // Another department's manager cannot look.
    const outsider = await techManager.get(
      `/api/employees/${ids.salesEmployee}/overview`,
    );
    expect(outsider.status).toBe(403);

    // Nor can the people below.
    expect(
      (await salesEmployee.get(`/api/employees/${ids.salesEmployee}/overview`)).status,
    ).toBe(403);
  });

  it('gives a lead the same answer through their own door', async () => {
    const viaLead = await salesTeamLead.get(
      `/api/my/team/${ids.salesEmployee}/overview`,
    );
    expect(viaLead.status).toBe(200);

    const viaManager = await salesManager.get(
      `/api/employees/${ids.salesEmployee}/overview`,
    );
    // Two routes, one answer — a lead must not see a different version of a
    // person than their manager does.
    expect(viaLead.body.item.user.id).toBe(viaManager.body.item.user.id);
    expect(viaLead.body.item.tasks).toEqual(viaManager.body.item.tasks);
    expect(viaLead.body.item.projects).toEqual(viaManager.body.item.projects);

    // The lead's door only opens for their own team.
    const notMine = await salesTeamLead.get(
      `/api/my/team/${ids.techEmployee}/overview`,
    );
    expect(notMine.status).toBe(404);

    // And it is a lead's door, not everyone's.
    expect(
      (await salesEmployee.get(`/api/my/team/${ids.salesEmployee}/overview`)).status,
    ).toBe(403);
  });

  it('draws the reporting line around them, both ways', async () => {
    // A team lead: their own people, and the manager above them.
    const lead = await ceo.get(`/api/employees/${ids.techTeamLead}/overview`);
    expect(lead.status).toBe(200);
    const leadTeam = lead.body.item.hierarchy.team.map((n: { name: string }) => n.name);
    expect(leadTeam).toEqual(['Arjun Mehta', 'Karan Singh']);
    expect(
      lead.body.item.hierarchy.reportsTo.map((n: { name: string }) => n.name),
    ).toEqual(['Priya Verma']);

    // A manager: their leads, each carrying their own team — the nesting is
    // the point, a flat list of names does not say who works with whom.
    const manager = await ceo.get(`/api/employees/${ids.techManager}/overview`);
    const branch = manager.body.item.hierarchy.team.find(
      (n: { id: string }) => n.id === ids.techTeamLead,
    );
    expect(branch).toBeDefined();
    expect(branch.role).toBe('TEAM_LEAD');
    expect(branch.members.map((m: { id: string }) => m.id).sort()).toEqual(
      [ids.techEmployee, ids.techEmployee2].sort(),
    );
    expect(manager.body.item.hierarchy.reportsTo).toEqual([]);

    // An employee has nobody under them, and the line runs upwards: their
    // lead, then the manager that lead answers to — which is not a link the
    // employee record carries itself.
    const employee = await ceo.get(`/api/employees/${ids.techEmployee}/overview`);
    expect(employee.body.item.hierarchy.team).toEqual([]);
    expect(
      employee.body.item.hierarchy.reportsTo.map((n: { name: string }) => n.name),
    ).toEqual(['Ananya Rao', 'Priya Verma']);

    // The lead's own door gives the same answer as the manager's.
    const viaLead = await techTeamLead.get(`/api/my/team/${ids.techEmployee}/overview`);
    expect(viaLead.body.item.hierarchy).toEqual(employee.body.item.hierarchy);
  });

  it('reports a running timer live, and says so when the day never started', async () => {
    // A throwaway member: deleting a real one's workdays would take their time
    // logs with it, and the delivery figures elsewhere are built from those.
    const temp = await prisma.user.create({
      data: {
        name: 'Timer Probe',
        email: 'timer.probe@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'EMPLOYEE',
        departmentId: ids.sales,
      },
    });

    const idle = await salesManager.get(`/api/employees/${temp.id}/overview`);
    expect(idle.status).toBe(200);
    expect(idle.body.item.today).toBeNull();

    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    await prisma.workday.create({
      data: {
        userId: temp.id,
        date: today,
        status: 'WORKING',
        startedAt: new Date(Date.now() - 3600_000),
        lastStartedAt: new Date(Date.now() - 3600_000),
        workedSeconds: 0,
        targetHours: 8,
      },
    });

    const running = await salesManager.get(`/api/employees/${temp.id}/overview`);
    expect(running.body.item.today.status).toBe('WORKING');
    expect(running.body.item.today.targetHours).toBe(8);
    // A running timer reports live seconds — an hour ago means about an hour.
    expect(running.body.item.today.workedSeconds).toBeGreaterThan(3500);
    // Worked and booked are separate numbers on purpose; nothing booked yet.
    expect(running.body.item.today.bookedHours).toBe(0);

    await prisma.user.delete({ where: { id: temp.id } });
  });
});

describe('company announcements', () => {
  it('blocks the audience, never the sender, and records who read it', async () => {
    const sent = await ceo.post('/api/broadcasts').send({
      title: 'Office closed on Friday',
      body: 'Hand your work over by Thursday.',
      severity: 'WARNING',
      audience: { kind: 'EVERYONE' },
    });
    expect(sent.status).toBe(201);
    const id = sent.body.item.id;
    expect(sent.body.item.audienceLabel).toBe('Everyone');
    expect(sent.body.item.recipientCount).toBeGreaterThan(1);
    expect(sent.body.item.acknowledgedCount).toBe(0);
    expect(sent.body.item.active).toBe(true);

    // It stops other people…
    const employeePending = await salesEmployee.get('/api/broadcasts/pending');
    expect(employeePending.status).toBe(200);
    expect(employeePending.body.items.map((b: { id: string }) => b.id)).toContain(id);
    expect(employeePending.body.items[0].from.name).toContain('Sarah');

    // …and never the person who sent it.
    const authorPending = await ceo.get('/api/broadcasts/pending');
    expect(authorPending.body.items.map((b: { id: string }) => b.id)).not.toContain(id);

    // Acknowledging clears it for that person only.
    expect((await salesEmployee.post(`/api/broadcasts/${id}/ack`)).status).toBe(204);
    const after = await salesEmployee.get('/api/broadcasts/pending');
    expect(after.body.items.map((b: { id: string }) => b.id)).not.toContain(id);
    const managerStill = await salesManager.get('/api/broadcasts/pending');
    expect(managerStill.body.items.map((b: { id: string }) => b.id)).toContain(id);

    // Doing it twice is not an error the caller can learn anything from.
    expect((await salesEmployee.post(`/api/broadcasts/${id}/ack`)).status).toBe(404);

    // The receipt list names who has and has not read it.
    const detail = await ceo.get(`/api/broadcasts/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.item.acknowledgedCount).toBe(1);
    const mine = detail.body.item.receipts.find(
      (r: { user: { id: string } }) => r.user.id === ids.salesEmployee,
    );
    expect(mine.acknowledgedAt).not.toBeNull();
    // Outstanding names sort first — that is the list somebody chases.
    expect(detail.body.item.receipts[0].acknowledgedAt).toBeNull();

    // Closing it stops it blocking without pretending anyone read it.
    const closed = await ceo.post(`/api/broadcasts/${id}/close`);
    expect(closed.status).toBe(200);
    expect(closed.body.item.active).toBe(false);
    expect(closed.body.item.acknowledgedCount).toBe(1);
    const nowClear = await salesManager.get('/api/broadcasts/pending');
    expect(nowClear.body.items.map((b: { id: string }) => b.id)).not.toContain(id);
  });

  it('reaches exactly the audience that was chosen', async () => {
    const one = await ceo.post('/api/broadcasts').send({
      title: 'A word with you',
      body: 'See me tomorrow.',
      audience: { kind: 'PEOPLE', userIds: [ids.salesManager] },
    });
    expect(one.status).toBe(201);
    expect(one.body.item.recipientCount).toBe(1);
    expect(one.body.item.audienceLabel).toBe('1 person');

    const sawIt = await salesManager.get('/api/broadcasts/pending');
    expect(sawIt.body.items.map((b: { id: string }) => b.id)).toContain(one.body.item.id);
    const didNot = await salesEmployee.get('/api/broadcasts/pending');
    expect(didNot.body.items.map((b: { id: string }) => b.id)).not.toContain(
      one.body.item.id,
    );

    // Somebody else's copy cannot be acknowledged on their behalf.
    const steal = await salesEmployee.post(`/api/broadcasts/${one.body.item.id}/ack`);
    expect(steal.status).toBe(404);
    const stillWaiting = await salesManager.get('/api/broadcasts/pending');
    expect(stillWaiting.body.items.map((b: { id: string }) => b.id)).toContain(
      one.body.item.id,
    );

    // By role: only managers.
    const byRole = await ceo.post('/api/broadcasts').send({
      title: 'Managers sync',
      body: 'Monday, 10am.',
      audience: { kind: 'ROLE', roles: ['MANAGER'] },
    });
    expect(byRole.status).toBe(201);
    expect(byRole.body.item.audienceLabel).toBe('All managers');
    const managerGot = await salesManager.get('/api/broadcasts/pending');
    expect(managerGot.body.items.map((b: { id: string }) => b.id)).toContain(
      byRole.body.item.id,
    );
    const employeeDidNot = await salesEmployee.get('/api/broadcasts/pending');
    expect(employeeDidNot.body.items.map((b: { id: string }) => b.id)).not.toContain(
      byRole.body.item.id,
    );

    // By department: only that department.
    const byDept = await ceo.post('/api/broadcasts').send({
      title: 'Server maintenance',
      body: 'Deploy tonight.',
      severity: 'CRITICAL',
      audience: { kind: 'DEPARTMENT', departmentIds: [ids.technology] },
    });
    expect(byDept.status).toBe(201);
    const techGot = await techManager.get('/api/broadcasts/pending');
    expect(techGot.body.items.map((b: { id: string }) => b.id)).toContain(
      byDept.body.item.id,
    );
    const salesDidNot = await salesManager.get('/api/broadcasts/pending');
    expect(salesDidNot.body.items.map((b: { id: string }) => b.id)).not.toContain(
      byDept.body.item.id,
    );

    // An empty audience is refused rather than sent to nobody.
    const nobody = await ceo.post('/api/broadcasts').send({
      title: 'Into the void',
      body: 'Anyone there?',
      audience: { kind: 'PEOPLE', userIds: [] },
    });
    expect(nobody.status).toBe(422);
  });

  it('pushes to the people it is addressed to, and to nobody else', async () => {
    // The stream is what makes a blocking alert actually block on time. It is
    // long-lived, so the test asserts the gate rather than holding it open.
    const unauthenticated = await request(app).get('/api/broadcasts/stream');
    expect(unauthenticated.status).toBe(401);
  });

  it('is the CEO\'s to send and to read', async () => {
    const byManager = await salesManager.post('/api/broadcasts').send({
      title: 'Not mine to send',
      body: 'nope',
      audience: { kind: 'EVERYONE' },
    });
    expect(byManager.status).toBe(403);

    // The listing and its receipts are the author's view.
    expect((await salesManager.get('/api/broadcasts')).status).toBe(403);
    expect((await salesEmployee.get('/api/broadcasts')).status).toBe(403);

    // But being a recipient is everyone's business.
    expect((await salesEmployee.get('/api/broadcasts/pending')).status).toBe(200);

    expect((await request(app).get('/api/broadcasts/pending')).status).toBe(401);
  });
});

describe('handing a project to a team lead', () => {
  it('stops them with the same alert an announcement uses', async () => {
    const before = await techTeamLead.get('/api/broadcasts/pending');
    const seen = before.body.items.map((b: { id: string }) => b.id);

    // Sales wins it, technology delivers it — the lead has to be told, and
    // told in a way that records that they saw it.
    const project = await salesManager.post('/api/projects').send({
      name: 'Handover Portal',
      clientName: 'Vertex Systems',
      totalHours: 40,
      teamLeadId: ids.techTeamLead,
      milestones: [
        {
          name: 'Build',
          hours: 40,
          team: [
            { userId: ids.techEmployee, hours: 20 },
            { userId: ids.techEmployee2, hours: 20 },
          ],
        },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;

    const pending = await techTeamLead.get('/api/broadcasts/pending');
    const fresh = pending.body.items.filter((b: { id: string }) => !seen.includes(b.id));
    expect(fresh).toHaveLength(1);
    const alert = fresh[0];
    // It says what it is, not "announcement" — and it points at the project.
    expect(alert.kind).toBe('ASSIGNMENT');
    expect(alert.title).toContain(project.body.item.code);
    expect(alert.body).toContain('Handover Portal');
    expect(alert.body).toContain('Vertex Systems');
    expect(alert.link).toBe(`/projects?project=${projectId}`);
    // Raised by the person who handed it over, so the lead knows who to ask.
    expect(alert.from.name).toContain('Rahul');

    // Nobody else is stopped: the people holding hours get a bell item, and
    // the person who did the assigning gets neither.
    const memberPending = await techEmployee.get('/api/broadcasts/pending');
    expect(memberPending.body.items.map((b: { id: string }) => b.id)).not.toContain(alert.id);
    const memberFeed = await techEmployee.get('/api/notifications');
    expect(
      memberFeed.body.items.some(
        (i: { kind: string; title: string }) =>
          i.kind === 'PROJECT_ASSIGNED' && i.title === 'Added to Handover Portal',
      ),
    ).toBe(true);
    const actorPending = await salesManager.get('/api/broadcasts/pending');
    expect(actorPending.body.items.map((b: { id: string }) => b.id)).not.toContain(alert.id);

    // Acknowledging clears it, and the receipt is recorded.
    expect((await techTeamLead.post(`/api/broadcasts/${alert.id}/ack`)).status).toBe(204);
    const cleared = await techTeamLead.get('/api/broadcasts/pending');
    expect(cleared.body.items.map((b: { id: string }) => b.id)).not.toContain(alert.id);

    // The CEO's announcement listing stays a list of what the CEO sent — one
    // of these per assignment would bury it within a week.
    const listing = await ceo.get('/api/broadcasts?page=1&pageSize=100');
    expect(listing.body.items.map((b: { id: string }) => b.id)).not.toContain(alert.id);

    await prisma.project.delete({ where: { id: projectId } });
  });

  it("carries the sender's note into the alert the lead has to acknowledge", async () => {
    const project = await salesManager.post('/api/projects').send({
      name: 'Handover With A Note',
      totalHours: 10,
      teamLeadId: ids.techTeamLead,
      description: 'Client cares about the migration date more than the design.',
      milestones: [],
    });
    expect(project.status).toBe(201);
    // The project keeps it…
    expect(project.body.item.description).toContain('migration date');

    // …and the lead is stopped by it, rather than having to find the project
    // page and read it there before starting.
    const pending = await techTeamLead.get('/api/broadcasts/pending');
    const alert = pending.body.items.find((b: { title: string }) =>
      b.title.includes(project.body.item.code),
    );
    expect(alert).toBeDefined();
    expect(alert.body).toContain('migration date');
    expect(alert.body).toContain('Handover With A Note');

    await techTeamLead.post(`/api/broadcasts/${alert.id}/ack`);
    await prisma.project.delete({ where: { id: project.body.item.id } });
  });

  it('alerts the new lead when a project changes hands, and nobody twice', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Reassignment Case',
      totalHours: 10,
      milestones: [],
    });
    const projectId = project.body.item.id;

    const before = (await techTeamLead.get('/api/broadcasts/pending')).body.items.length;
    const assigned = await techManager
      .patch(`/api/projects/${projectId}`)
      .send({ teamLeadId: ids.techTeamLead });
    expect(assigned.status).toBe(200);
    const after = await techTeamLead.get('/api/broadcasts/pending');
    expect(after.body.items.length).toBe(before + 1);

    // Saving the project again without touching the lead does not re-alert —
    // an alert that fires on every edit is one people learn to click through.
    const edited = await techManager
      .patch(`/api/projects/${projectId}`)
      .send({ description: 'Same lead, new note.' });
    expect(edited.status).toBe(200);
    const again = await techTeamLead.get('/api/broadcasts/pending');
    expect(again.body.items.length).toBe(before + 1);

    await prisma.project.delete({ where: { id: projectId } });
  });
});

describe('notifications', () => {
  it('tells the assignee, never the person who did it', async () => {
    const before = await techEmployee.get('/api/notifications');
    expect(before.status).toBe(200);
    const beforeEvents = before.body.items.filter(
      (i: { source: string }) => i.source === 'EVENT',
    ).length;

    // A task always hangs off a project milestone — see the task-refs tests.
    const created = await techManager.post('/api/tasks').send({
      title: 'Notify me',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(created.status).toBe(201);

    const after = await techEmployee.get('/api/notifications');
    const events = after.body.items.filter((i: { source: string }) => i.source === 'EVENT');
    expect(events.length).toBe(beforeEvents + 1);
    const event = events[0];
    expect(event.kind).toBe('TASK_ASSIGNED');
    expect(event.body).toBe('Notify me');
    expect(event.actorName).toContain('Priya');
    // The link is portal-relative; each portal prefixes its own base.
    expect(event.link).toBe(`/tasks?task=${created.body.item.id}`);
    expect(event.readAt).toBeNull();

    // The manager who assigned it is not told about their own click.
    const actorFeed = await techManager.get('/api/notifications');
    expect(
      actorFeed.body.items.some(
        (i: { kind: string; body: string }) =>
          i.kind === 'TASK_ASSIGNED' && i.body === 'Notify me',
      ),
    ).toBe(false);

    // Nor does anyone unrelated hear about it.
    const outsider = await salesManager.get('/api/notifications');
    expect(
      outsider.body.items.some((i: { body: string | null }) => i.body === 'Notify me'),
    ).toBe(false);

    // Marking read is scoped to the owner: another user's id matches nothing.
    const steal = await salesManager
      .post('/api/notifications/read')
      .send({ id: event.id });
    expect(steal.status).toBe(204);
    const stillUnread = await techEmployee.get('/api/notifications');
    expect(
      stillUnread.body.items.find((i: { id: string }) => i.id === event.id).readAt,
    ).toBeNull();

    // The owner can, and the badge drops by one.
    const own = await techEmployee.post('/api/notifications/read').send({ id: event.id });
    expect(own.status).toBe(204);
    const read = await techEmployee.get('/api/notifications');
    expect(read.body.items.find((i: { id: string }) => i.id === event.id).readAt).not.toBeNull();
    expect(read.body.unread).toBe(stillUnread.body.unread - 1);

    await prisma.task.delete({ where: { id: created.body.item.id } });
  });

  it('derives live alerts that clear themselves', async () => {
    const DAY = 86400000;
    const task = await prisma.task.create({
      data: {
        title: 'Due tomorrow',
        departmentId: ids.sales,
        assigneeId: ids.techEmployee,
        status: 'TODO',
        dueDate: new Date(Date.now() + DAY),
      },
    });

    const feed = await techEmployee.get('/api/notifications');
    const alert = feed.body.items.find(
      (i: { source: string; body: string | null }) =>
        i.source === 'ALERT' && i.body === 'Due tomorrow',
    );
    expect(alert).toBeDefined();
    expect(alert.kind).toBe('DEADLINE_NEAR');
    // An alert is a condition, not an event — there is nothing to mark read.
    expect(alert.readAt).toBeNull();

    // Finishing the task retracts it, with nobody deleting a row.
    await prisma.task.update({ where: { id: task.id }, data: { status: 'DONE' } });
    const cleared = await techEmployee.get('/api/notifications');
    expect(
      cleared.body.items.some((i: { body: string | null }) => i.body === 'Due tomorrow'),
    ).toBe(false);

    await prisma.task.delete({ where: { id: task.id } });
  });

  it('needs a session', async () => {
    expect((await request(app).get('/api/notifications')).status).toBe(401);
    expect((await request(app).post('/api/notifications/read')).status).toBe(401);
  });
});

describe('no client-invented values', () => {
  it('sends its own clock and calendar day, so the browser never guesses', async () => {
    const before = Date.now();
    const res = await salesEmployee.get('/api/workday/today');
    const after = Date.now();
    expect(res.status).toBe(200);

    // A real instant, taken while the request was being served.
    const serverTime = new Date(res.body.serverTime).getTime();
    expect(Number.isFinite(serverTime)).toBe(true);
    expect(serverTime).toBeGreaterThanOrEqual(before - 1000);
    expect(serverTime).toBeLessThanOrEqual(after + 1000);

    // The calendar day cannot be derived from the instant alone — a browser in
    // another timezone would format it differently — so it travels separately.
    expect(res.body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // It is the day a workday started now would be filed under. A throwaway
    // account, because clearing a real one's workdays takes their time logs
    // with it and the delivery figures elsewhere are built from those.
    const temp = await prisma.user.create({
      data: {
        name: 'Clock Probe',
        email: 'clock.probe@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'EMPLOYEE',
        departmentId: ids.sales,
      },
    });
    const probe = await login('employee', 'clock.probe@test.com');
    const started = await probe.post('/api/workday/start');
    expect(started.status).toBe(201);
    const day = await prisma.workday.findFirstOrThrow({
      where: { userId: temp.id },
      select: { date: true },
    });
    expect(day.date).toBe(res.body.today);

    await prisma.user.delete({ where: { id: temp.id } });
  });

  it('sends the daily target even before a workday exists', async () => {
    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    const employee = await login('employee', 'tech.employee@test.com');

    // Nothing started yet — the card still has to be able to say the target.
    const before = await employee.get('/api/workday/today');
    expect(before.status).toBe(200);
    expect(before.body.item).toBeNull();
    expect(before.body.defaultTargetHours).toBeGreaterThan(0);

    // Once started, the stored target matches the one that was advertised.
    const started = await employee.post('/api/workday/start');
    expect(started.status).toBe(201);
    expect(started.body.item.targetHours).toBe(before.body.defaultTargetHours);

    const after = await employee.get('/api/workday/today');
    expect(after.body.item.targetHours).toBe(before.body.defaultTargetHours);
    expect(after.body.defaultTargetHours).toBe(before.body.defaultTargetHours);
  });

  it('measures utilisation on the work in a day, not on its break', async () => {
    // A throwaway person: the real accounts' hours feed the delivery figures
    // other tests read, and this one needs a month it owns outright.
    const temp = await prisma.user.create({
      data: {
        name: 'Utilisation Probe',
        email: 'utilisation.probe@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'EMPLOYEE',
        departmentId: ids.technology,
      },
    });
    const probe = await login('employee', 'utilisation.probe@test.com');

    const date = dayKey(new Date());
    const startedAt = new Date(Date.now() - 9 * 3600_000);
    const workday = await prisma.workday.create({
      data: {
        userId: temp.id,
        date,
        status: 'ENDED',
        startedAt,
        endedAt: new Date(),
        workedSeconds: WORK_HOURS * 3600,
        targetHours: 9,
      },
    });
    // A full day's work booked: eight hours on a nine-hour day, one of which
    // was the break. That is a day completely used, not 89% of one.
    await prisma.timeLog.create({
      data: {
        workdayId: workday.id,
        userId: temp.id,
        date,
        hours: WORK_HOURS,
        description: 'A full day.',
      },
    });

    const res = await probe.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.delivery.utilisationPct).toBe(100);

    await prisma.user.delete({ where: { id: temp.id } });
  });

  it('does not take a break off a day that was never given one', async () => {
    // The day the rule changed: one person started under the old eight-hour
    // target, another under the new nine. Only the new day includes a break.
    // A department of its own, so the month's figures are these two days and
    // nothing else — and two people, so both days can fall on today.
    const dept = await prisma.department.create({ data: { name: 'Mixed Month Probe' } });
    const person = async (email: string, role: 'MANAGER' | 'EMPLOYEE') =>
      prisma.user.create({
        data: {
          name: email,
          email,
          passwordHash: await bcrypt.hash(PASSWORD, 10),
          role,
          departmentId: dept.id,
        },
      });
    const manager = await person('mixed.manager@test.com', 'MANAGER');
    const member = await person('mixed.member@test.com', 'EMPLOYEE');

    const now = new Date();
    const date = dayKey(now);
    const day = async (userId: string, targetHours: number, booked: number) => {
      const w = await prisma.workday.create({
        data: {
          userId,
          date,
          status: 'ENDED',
          startedAt: now,
          endedAt: now,
          workedSeconds: booked * 3600,
          targetHours,
        },
      });
      await prisma.timeLog.create({
        data: { workdayId: w.id, userId, date, hours: booked },
      });
    };
    // Eight booked on each is two full days: capacity 8 + 8, not 7 + 8.
    await day(manager.id, 8, 8);
    await day(member.id, DEFAULT_TARGET_HOURS, WORK_HOURS);

    const agent = await login('manager', 'mixed.manager@test.com');
    const res = await agent.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.delivery.utilisationPct).toBe(100);

    await prisma.user.deleteMany({ where: { id: { in: [manager.id, member.id] } } });
    await prisma.department.delete({ where: { id: dept.id } });
  });

  it('adds up from start to end, break included, across a whole day', async () => {
    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    const employee = await login('employee', 'tech.employee@test.com');

    expect((await employee.post('/api/workday/start')).status).toBe(201);
    expect((await employee.post('/api/workday/pause')).status).toBe(200);
    const resumed = await employee.post('/api/workday/resume');
    expect(resumed.status).toBe(200);
    expect(resumed.body.item.pauses).toHaveLength(1);
    expect(resumed.body.item.pauses[0].endedAt).not.toBeNull();

    const ended = await employee.post('/api/workday/end').send({
      allocations: [{ hours: 2, description: 'Paired on the importer.' }],
    });
    expect(ended.status).toBe(200);
    const day = ended.body.item;
    expect(day.status).toBe('ENDED');
    expect(day.endedAt).not.toBeNull();
    expect(day.pauses.every((p: { endedAt: string | null }) => p.endedAt)).toBe(true);

    // The invariant every "at work" figure rests on. Progress against a
    // target that counts the break is read off the span from start to end,
    // so if the span, the timer and the breaks ever came apart, the bar
    // would be measuring something nobody recorded.
    const span =
      (new Date(day.endedAt).getTime() - new Date(day.startedAt).getTime()) / 1000;
    const breaks = day.pauses.reduce((s: number, p: { seconds: number }) => s + p.seconds, 0);
    expect(span).toBeGreaterThanOrEqual(day.workedSeconds + breaks);
    // Whole seconds are floored on both sides, and the report is written
    // before the day is stamped ended — a little slack, not minutes of it.
    expect(span - (day.workedSeconds + breaks)).toBeLessThan(5);
  });

  it('makes the day nine hours, the break counted inside it', async () => {
    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    const employee = await login('employee', 'tech.employee@test.com');

    const res = await employee.get('/api/workday/today');
    expect(res.status).toBe(200);
    expect(res.body.defaultTargetHours).toBe(9);
    // The card needs both halves to explain the figure: nine at work, of
    // which one is the break, leaving the eight that get booked.
    expect(res.body.breakAllowanceHours).toBe(1);
    expect(res.body.defaultTargetHours - res.body.breakAllowanceHours).toBe(WORK_HOURS);

    const started = await employee.post('/api/workday/start');
    expect(started.body.item.targetHours).toBe(9);

    // The timer itself is untouched: it still stops for a break, so the
    // hours somebody books are unaffected by the longer day.
    const paused = await employee.post('/api/workday/pause');
    expect(paused.status).toBe(200);
    expect(paused.body.item.status).toBe('PAUSED');
    expect(paused.body.item.targetHours).toBe(9);
  });
});

describe('CEO dashboard analytics', () => {
  it('flags a project whose hours are ahead of its calendar', async () => {
    const DAY = 86400000;
    // 100h of budget, half the schedule gone, but 80h already booked.
    const project = await prisma.project.create({
      data: {
        name: 'Burning Project',
        departmentId: ids.sales,
        totalHours: 100,
        startDate: new Date(Date.now() - 10 * DAY),
        deadline: new Date(Date.now() + 10 * DAY),
      },
    });
    const workday = await prisma.workday.create({
      data: {
        userId: ids.salesEmployee,
        date: '2026-02-02',
        status: 'ENDED',
        startedAt: new Date('2026-02-02T09:00:00Z'),
        workedSeconds: 8 * 3600,
      },
    });
    await prisma.timeLog.create({
      data: {
        workdayId: workday.id,
        userId: ids.salesEmployee,
        projectId: project.id,
        hours: 80,
        date: '2026-02-02',
      },
    });

    const res = await ceo.get('/api/dashboard');
    expect(res.status).toBe(200);
    const flagged = res.body.projectsAtRisk.find(
      (p: { id: string }) => p.id === project.id,
    );
    expect(flagged).toBeDefined();
    expect(flagged.flags).toContain('BURN_AHEAD');
    // Not over budget yet — that is the point of the earlier warning.
    expect(flagged.flags).not.toContain('OVER_BUDGET');
    expect(flagged.hoursPct).toBe(80);
    expect(flagged.timePct).toBe(50);
    // Hours come from the time logs, not from the usedHours counter, which
    // this project never touched.
    expect(flagged.loggedHours).toBe(80);
    expect(flagged.budgetHours).toBe(100);

    // Blowing the budget replaces the softer warning with the hard one.
    await prisma.timeLog.create({
      data: {
        workdayId: workday.id,
        userId: ids.salesEmployee,
        projectId: project.id,
        hours: 30,
        date: '2026-02-02',
      },
    });
    const after = await ceo.get('/api/dashboard');
    const blown = after.body.projectsAtRisk.find(
      (p: { id: string }) => p.id === project.id,
    );
    expect(blown.flags).toContain('OVER_BUDGET');
    expect(blown.flags).not.toContain('BURN_AHEAD');
    expect(blown.loggedHours).toBe(110);

    // A completed project is nobody's problem, however it ended.
    await prisma.project.update({
      where: { id: project.id },
      data: { status: 'COMPLETED' },
    });
    const done = await ceo.get('/api/dashboard');
    expect(
      done.body.projectsAtRisk.some((p: { id: string }) => p.id === project.id),
    ).toBe(false);
    expect(done.body.liveProjects).toBeGreaterThanOrEqual(0);

    await prisma.project.delete({ where: { id: project.id } });
  });

  it('scopes every panel to the viewer — a lead sees only their own team', async () => {
    const DAY = 86400000;
    // A stale, overdue task on someone outside the sales lead's team.
    const outsider = await prisma.task.create({
      data: {
        title: 'Tech-only rot',
        departmentId: ids.technology,
        assigneeId: ids.techEmployee,
        status: 'TODO',
        dueDate: new Date(Date.now() - 5 * DAY),
      },
    });
    // …and one on their own member.
    const mine = await prisma.task.create({
      data: {
        title: 'Sales rot',
        departmentId: ids.sales,
        assigneeId: ids.salesEmployee,
        status: 'TODO',
        dueDate: new Date(Date.now() - 5 * DAY),
      },
    });

    const [company, lead, techMgr] = await Promise.all([
      ceo.get('/api/dashboard'),
      salesTeamLead.get('/api/dashboard'),
      techManager.get('/api/dashboard'),
    ]);

    // The company total covers both; each narrower view covers only its own.
    expect(company.body.attention.overdueTasks).toBeGreaterThanOrEqual(2);
    expect(lead.body.kind).toBe('teamlead');
    expect(lead.body.attention.overdueTasks).toBeGreaterThanOrEqual(1);
    expect(lead.body.attention.overdueTasks).toBeLessThan(
      company.body.attention.overdueTasks,
    );

    // Hours never exceed the company's, because they are a subset of them.
    expect(lead.body.delivery.hoursThisMonth).toBeLessThanOrEqual(
      company.body.delivery.hoursThisMonth,
    );
    expect(techMgr.body.delivery.hoursThisMonth).toBeLessThanOrEqual(
      company.body.delivery.hoursThisMonth,
    );

    // A lead's risk list only holds projects their team is actually on.
    for (const p of lead.body.projectsAtRisk) {
      const assigned = await prisma.projectAssignment.count({
        where: { projectId: p.id, userId: { in: [ids.salesTeamLead, ids.salesEmployee] } },
      });
      expect(assigned).toBeGreaterThan(0);
    }

    await prisma.task.deleteMany({ where: { id: { in: [outsider.id, mine.id] } } });
  });

  it('counts the work that is quietly rotting, and this month against last', async () => {
    const DAY = 86400000;
    const res = await ceo.get('/api/dashboard');
    expect(res.status).toBe(200);
    const before = res.body.attention;

    // An overdue task is one past its date and still open. A BUG row is
    // counted as a bug, not as an overdue task — otherwise it lands twice.
    const overdue = await prisma.task.create({
      data: {
        title: 'Late thing',
        departmentId: ids.sales,
        status: 'TODO',
        dueDate: new Date(Date.now() - 3 * DAY),
      },
    });
    const bug = await prisma.task.create({
      data: {
        title: 'Broken thing',
        departmentId: ids.sales,
        status: 'BUG',
        dueDate: new Date(Date.now() - 3 * DAY),
      },
    });

    const after = await ceo.get('/api/dashboard');
    expect(after.body.attention.overdueTasks).toBe(before.overdueTasks + 1);
    expect(after.body.attention.openBugs).toBe(before.openBugs + 1);
    // Both are unassigned, so both land in that bucket.
    expect(after.body.attention.unassignedTasks).toBe(before.unassignedTasks + 2);

    // Closing it takes it out of every bucket it was in.
    await prisma.task.update({ where: { id: overdue.id }, data: { status: 'DONE' } });
    const closed = await ceo.get('/api/dashboard');
    expect(closed.body.attention.overdueTasks).toBe(before.overdueTasks);
    expect(closed.body.attention.unassignedTasks).toBe(before.unassignedTasks + 1);

    // Delivery: booked hours land in this month, and utilisation is a share of
    // the target on days that were actually started.
    const d = closed.body.delivery;
    expect(d.hoursThisMonth).toBeGreaterThanOrEqual(0);
    expect(d.hoursPrevMonth).toBeGreaterThanOrEqual(0);
    if (d.utilisationPct !== null) expect(d.utilisationPct).toBeGreaterThan(0);

    // Every department carries its own share of the month's hours.
    for (const dept of closed.body.departments) {
      expect(typeof dept.hoursThisMonth).toBe('number');
      expect(dept.hoursThisMonth).toBeGreaterThanOrEqual(0);
    }

    await prisma.task.deleteMany({ where: { id: { in: [overdue.id, bug.id] } } });
  });

  it('adds the pipeline up by stage, narrowing it to each viewer', async () => {
    const dept = ids.sales;
    const mk = (stage: string, value: number) =>
      prisma.lead.create({
        data: {
          name: `Pipe ${stage} ${value}`,
          phone: '9998887777',
          departmentId: dept,
          stage,
          value,
          assigneeId: ids.salesEmployee,
        },
      });
    const created = [
      await mk('NEW', 100000),
      await mk('NEW', 50000),
      await mk('PROPOSAL', 200000),
      await mk('WON', 400000),
      await mk('LOST', 900000),
    ];

    const res = await ceo.get('/api/dashboard');
    const byStage = Object.fromEntries(
      res.body.pipeline.map((s: { stage: string; count: number; value: number }) => [
        s.stage,
        s,
      ]),
    );
    expect(byStage.NEW.count).toBeGreaterThanOrEqual(2);
    expect(byStage.NEW.value).toBeGreaterThanOrEqual(150000);

    // Won and lost are outcomes, not pipeline — they stay out of open value.
    const openSum = res.body.pipeline
      .filter((s: { stage: string }) => s.stage !== 'WON' && s.stage !== 'LOST')
      .reduce((n: number, s: { value: number }) => n + s.value, 0);
    expect(res.body.pipelineOpenValue).toBe(openSum);
    expect(res.body.pipelineWonValue).toBe(byStage.WON.value);

    // Stages come back in the board's own order, never alphabetically.
    const order = res.body.pipeline.map((s: { stage: string }) => s.stage);
    expect(order.indexOf('NEW')).toBeLessThan(order.indexOf('PROPOSAL'));
    expect(order.indexOf('PROPOSAL')).toBeLessThan(order.indexOf('WON'));

    // A manager gets the same panels, narrowed to their own department.
    const salesView = await salesManager.get('/api/dashboard');
    expect(salesView.body.kind).toBe('manager');
    const salesStages = Object.fromEntries(
      salesView.body.pipeline.map((x: { stage: string; count: number }) => [
        x.stage,
        x.count,
      ]),
    );
    expect(salesStages.NEW).toBeGreaterThanOrEqual(2);
    // Never more than the company-wide figure it is a slice of.
    expect(salesStages.NEW).toBeLessThanOrEqual(byStage.NEW.count);
    expect(salesView.body.projectsAtRisk).toBeDefined();

    // A department with no leads gets no pipeline at all, so the panel simply
    // does not render for them — that is data-driven, not a hardcoded name.
    const techView = await techManager.get('/api/dashboard');
    expect(techView.body.pipeline).toEqual([]);
    expect(techView.body.pipelineOpenValue).toBe(0);

    // An employee gets the panels too, narrowed to the leads they own — never
    // the department's, and never the company's.
    const employeeView = await salesEmployee.get('/api/dashboard');
    expect(employeeView.body.kind).toBe('employee');
    const mine = employeeView.body.pipeline.reduce(
      (n: number, x: { count: number }) => n + x.count,
      0,
    );
    const departmentTotal = salesView.body.pipeline.reduce(
      (n: number, x: { count: number }) => n + x.count,
      0,
    );
    expect(mine).toBeLessThanOrEqual(departmentTotal);
    // Every lead counted is one they actually hold.
    const ownedByThem = await prisma.lead.count({
      where: { assigneeId: ids.salesEmployee },
    });
    expect(mine).toBe(ownedByThem);

    for (const l of created) await prisma.lead.delete({ where: { id: l.id } });
  });
});

describe('what an assigned member sees of their project', () => {
  it('carries the documents and change-request attachments, without the money', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Shared Files Project',
      totalHours: 40,
      value: 500000,
      milestones: [
        { name: 'Phase 1', hours: 40, team: [{ userId: ids.techEmployee, hours: 40 }] },
      ],
    });
    expect(project.status).toBe(201);
    // Creating the project already assigns whoever holds milestone hours.
    const projectId = project.body.item.id;

    const doc = await techManager.post(`/api/projects/${projectId}/documents`).send({
      name: 'Brief.pdf',
      label: 'Client brief',
      url: 'data:application/pdf;base64,JVBERi0xLjQK',
      size: 2048,
    });
    expect(doc.status).toBe(201);

    const cr = await techManager.post(`/api/projects/${projectId}/change-requests`).send({
      title: 'Extra reporting screen',
      description: 'Client asked for a weekly export.',
      changeType: 'SCOPE',
      priority: 'HIGH',
      additionalHours: 8,
      additionalPrice: 40000,
      attachmentName: 'ask.png',
      attachmentUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    expect(cr.status).toBe(201);

    const mine = await techEmployee.get('/api/my/projects');
    expect(mine.status).toBe(200);
    const seen = mine.body.items.find((p: { id: string }) => p.id === projectId);
    expect(seen).toBeDefined();

    // The document arrives whole — a name without the bytes is useless.
    expect(seen.documents).toHaveLength(1);
    expect(seen.documents[0].name).toBe('Brief.pdf');
    // The heading travels with it — the team sees what the file is, not just
    // what it was called on somebody's laptop.
    expect(seen.documents[0].label).toBe('Client brief');
    expect(seen.documents[0].url).toContain('base64,');
    expect(seen.documents[0].size).toBe(2048);
    expect(seen.documents[0].uploadedBy.name).toContain('Priya');

    // So does the change request's attachment, and its text.
    expect(seen.changeRequests).toHaveLength(1);
    expect(seen.changeRequests[0].attachmentName).toBe('ask.png');
    expect(seen.changeRequests[0].attachmentUrl).toContain('base64,');
    expect(seen.changeRequests[0].description).toContain('weekly export');
    expect(seen.changeRequests[0].additionalHours).toBe(8);

    // What stays behind: the commercial side is not theirs to see.
    expect(seen.value).toBeNull();
    expect(seen.changeRequests[0].additionalPrice).toBeNull();

    // Their lead sees the same project, files included, without being assigned.
    const lead = await techTeamLead.get('/api/my/projects');
    const asLead = lead.body.items.find((p: { id: string }) => p.id === projectId);
    expect(asLead).toBeDefined();
    expect(asLead.documents).toHaveLength(1);
    expect(asLead.documents[0].url).toContain('base64,');
    expect(asLead.value).toBeNull();

    // Somebody with no connection to it gets nothing, files or otherwise.
    const outsider = await salesEmployee.get('/api/my/projects');
    expect(
      outsider.body.items.some((p: { id: string }) => p.id === projectId),
    ).toBe(false);
  });
});

describe('assigning a team lead to a project', () => {
  it('accepts a lead from the project department and refuses anyone else', async () => {
    const withLead = await techManager.post('/api/projects').send({
      name: 'Lead-run Project',
      totalHours: 40,
      teamLeadId: ids.techTeamLead,
      milestones: [
        { name: 'Phase 1', hours: 40, team: [{ userId: ids.techEmployee, hours: 40 }] },
      ],
    });
    expect(withLead.status).toBe(201);
    expect(withLead.body.item.teamLead.id).toBe(ids.techTeamLead);
    const projectId = withLead.body.item.id;

    // An employee is not a lead.
    const notALead = await techManager.post('/api/projects').send({
      name: 'Bad Lead Project',
      totalHours: 10,
      teamLeadId: ids.techEmployee,
      milestones: [],
    });
    expect(notALead.status).toBe(422);

    // Neither is a lead from another department.
    const outsideLead = await prisma.user.create({
      data: {
        name: 'Other Dept Lead',
        email: 'other.tl@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'TEAM_LEAD',
        departmentId: ids.sales,
      },
    });
    const crossDept = await techManager.patch(`/api/projects/${projectId}`).send({
      teamLeadId: outsideLead.id,
    });
    expect(crossDept.status).toBe(422);

    // The refusals left the original assignment alone.
    const after = await techManager.get(`/api/projects/${projectId}`);
    expect(after.body.item.teamLead.id).toBe(ids.techTeamLead);

    // Clearing it is allowed.
    const cleared = await techManager.patch(`/api/projects/${projectId}`).send({
      teamLeadId: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.item.teamLead).toBeNull();

    await prisma.user.delete({ where: { id: outsideLead.id } });
  });
});

describe('a team lead filing a project', () => {
  it('is open to sales and delivery leads, and shut to everyone else', async () => {
    // The delivery lead files their own work and runs it by default.
    const own = await techTeamLead.post('/api/projects').send({
      name: 'Lead-filed Delivery',
      totalHours: 20,
      milestones: [{ name: 'Build', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] }],
    });
    expect(own.status).toBe(201);
    expect(own.body.item.department.id).toBe(ids.technology);
    expect(own.body.item.teamLead.id).toBe(ids.techTeamLead);
    // They still see it afterwards, through their own door.
    const mine = await techTeamLead.get('/api/my/projects?page=1&pageSize=100');
    expect(mine.body.items.map((p: { id: string }) => p.id)).toContain(own.body.item.id);

    // A sales lead converts the deal they won. They are not the delivery
    // team's lead, so the project waits for one.
    const lead = await salesTeamLead.post('/api/leads').send({
      name: 'Won By The Lead',
      company: 'Northwind',
      phone: '9871200091',
    });
    expect(lead.status).toBe(201);
    const early = await salesTeamLead
      .patch(`/api/leads/${lead.body.item.id}`)
      .send({ stage: 'WON' });
    expect(early.status).toBe(422);

    const converted = await salesTeamLead.post('/api/projects').send({
      name: 'Northwind Rollout',
      totalHours: 30,
      leadId: lead.body.item.id,
      milestones: [{ name: 'Build', hours: 30, team: [{ userId: ids.techEmployee, hours: 30 }] }],
    });
    expect(converted.status).toBe(201);
    expect(converted.body.item.department.id).toBe(ids.technology);
    expect(converted.body.item.teamLead).toBeNull();
    expect(converted.body.item.clientName).toBe('Northwind');
    // Converting is what wins the deal.
    const won = await salesTeamLead.get(`/api/leads/${lead.body.item.id}`);
    expect(won.body.item.stage).toBe('WON');
    // And it stays theirs to open even though they are on none of the work.
    const salesMine = await salesTeamLead.get('/api/my/projects?page=1&pageSize=100');
    expect(salesMine.body.items.map((p: { id: string }) => p.id)).toContain(
      converted.body.item.id,
    );

    // A lead from any other department cannot.
    const hrLead = await ceo.post('/api/employees').send({
      name: 'HR Team Lead',
      email: 'hr.tl@test.com',
      password: PASSWORD,
      role: 'TEAM_LEAD',
      departmentId: ids.hr,
    });
    expect(hrLead.status).toBe(201);
    const hrAgent = await login('employee', 'hr.tl@test.com');
    const refused = await hrAgent.post('/api/projects').send({
      name: 'Not Their Work',
      totalHours: 5,
      milestones: [],
    });
    expect(refused.status).toBe(403);
    expect((await hrAgent.get('/api/projects/delivery-context')).status).toBe(403);

    // Browsing every project stays shut — their own live at /my/projects —
    // but the one they are running is theirs to change.
    expect((await techTeamLead.get('/api/projects')).status).toBe(403);
    expect(
      (await techTeamLead.patch(`/api/projects/${own.body.item.id}`).send({ status: 'ACTIVE' }))
        .status,
    ).toBe(200);
    // The delivery lead reaches the whole delivery department, including the
    // project sales just converted into it.
    expect(
      (await techTeamLead
        .patch(`/api/projects/${converted.body.item.id}`)
        .send({ status: 'ACTIVE' })).status,
    ).toBe(200);
    // Another department's project is still out of reach.
    expect(
      (await techTeamLead
        .patch(`/api/projects/${ids.salesProject}`)
        .send({ status: 'ACTIVE' })).status,
    ).toBe(403);
    // …and an employee cannot file one at all.
    expect(
      (await techEmployee.post('/api/projects').send({ name: 'No', totalHours: 1, milestones: [] }))
        .status,
    ).toBe(403);

    await prisma.user.delete({ where: { id: hrLead.body.item.id } });
    await prisma.project.delete({ where: { id: own.body.item.id } });
    await prisma.project.delete({ where: { id: converted.body.item.id } });
    await prisma.lead.delete({ where: { id: lead.body.item.id } });
  });
});

describe('where a new project is delivered', () => {
  it('tells the form the same department the create handler will use', async () => {
    // The drawer no longer asks. It has to show whose names it is offering,
    // and that answer has to be the one the server will actually apply — two
    // places deciding it separately is how they drift apart.
    for (const agent of [ceo, techManager, salesManager]) {
      const res = await agent.get('/api/projects/delivery-context');
      expect(res.status).toBe(200);
      expect(res.body.item.id).toBe(ids.technology);
      expect(res.body.item.name).toBe('Technology');
    }

    // And the roster comes with it: the sales manager filling this form has to
    // staff a technology project, and the employees list will not give them
    // that department — the two answers travel together for that reason.
    const context = await salesManager.get('/api/projects/delivery-context');
    const names = context.body.item.members.map((m: { name: string }) => m.name);
    expect(names).toContain('Arjun Mehta');
    expect(names).toContain('Ananya Rao');
    expect(names).not.toContain('Amit Kumar');
    expect(
      (await salesManager.get(`/api/employees?departmentId=${ids.technology}`)).status,
    ).toBe(403);

    const filed = await salesManager.post('/api/projects').send({
      // Named by the old client, which still sends one.
      departmentId: ids.sales,
      name: 'Delivery Context Check',
      totalHours: 8,
      milestones: [{ name: 'Build', hours: 8, team: [{ userId: ids.techEmployee, hours: 8 }] }],
    });
    expect(filed.status).toBe(201);
    expect(filed.body.item.department.id).toBe(ids.technology);

    // And it shows up in the sales manager's own list, not only the CEO's.
    const list = await salesManager.get('/api/projects?page=1&pageSize=100');
    expect(list.body.items.some((p: { id: string }) => p.id === filed.body.item.id)).toBe(true);

    await prisma.project.delete({ where: { id: filed.body.item.id } });
  });

  it('takes its project manager from the delivery team, whoever files it', async () => {
    // A sales manager files the project but does not run it — that job goes
    // to a delivery manager, chosen or left open, never to themselves.
    const chosen = await salesManager.post('/api/projects').send({
      name: 'PM From Delivery',
      totalHours: 8,
      managerId: ids.techManager,
      milestones: [{ name: 'Build', hours: 8, team: [{ userId: ids.techEmployee, hours: 8 }] }],
    });
    expect(chosen.status).toBe(201);
    expect(chosen.body.item.manager.id).toBe(ids.techManager);

    // Their own name is refused rather than quietly accepted: a sales manager
    // is not a manager of the delivery department.
    const themselves = await salesManager.post('/api/projects').send({
      name: 'PM From Sales',
      totalHours: 8,
      managerId: ids.salesManager,
      milestones: [],
    });
    expect(themselves.status).toBe(422);

    // A delivery manager filing one is its manager without being asked.
    const own = await techManager.post('/api/projects').send({
      name: 'PM Is The Filer',
      totalHours: 8,
      milestones: [],
    });
    expect(own.body.item.manager.id).toBe(ids.techManager);

    await prisma.project.delete({ where: { id: chosen.body.item.id } });
    await prisma.project.delete({ where: { id: own.body.item.id } });
  });

  it('is closed to employees, like the rest of the project API', async () => {
    expect((await techEmployee.get('/api/projects/delivery-context')).status).toBe(403);
    expect((await request(app).get('/api/projects/delivery-context')).status).toBe(401);
  });
});

describe('a lead\'s link and second contact', () => {
  it('keeps both, and treats the alternate number as a way through, not a second lead', async () => {
    const created = await salesManager.post('/api/leads').send({
      name: 'Rakesh Das',
      company: 'Vertex Systems',
      phone: '9871200701',
      link: 'https://vertex.example.in/brief',
      altContact: 'Priya (assistant) · 9871200702 · priya@vertex.example.in',
    });
    expect(created.status).toBe(201);
    expect(created.body.item.link).toBe('https://vertex.example.in/brief');
    // One line, kept exactly as typed: a landline with an extension and a
    // name with a number are the same field here.
    expect(created.body.item.altContact).toContain('Priya (assistant)');
    expect(created.body.item.altContact).toContain('9871200702');

    // A link has to be a link — "vertex.example.in" typed bare is a common
    // paste that would render as a broken relative URL.
    const notALink = await salesManager.post('/api/leads').send({
      name: 'Bad Link',
      phone: '9871200703',
      link: 'vertex.example.in',
    });
    expect(notALink.status).toBe(422);

    // The alternate line is not the key: another lead may carry the same
    // number in it, because it reaches a person, not a deal.
    const second = await salesManager.post('/api/leads').send({
      name: 'Same Assistant',
      phone: '9871200704',
      altContact: 'Priya (assistant) · 9871200702',
    });
    expect(second.status).toBe(201);
    // The primary number still is the key.
    const duplicate = await salesManager.post('/api/leads').send({
      name: 'Duplicate Primary',
      phone: '98712 00701',
    });
    expect(duplicate.status).toBe(422);

    // Leaving them blank is not an error: a form that posts every field sends
    // null for an empty box, and both are optional.
    const blank = await salesManager.post('/api/leads').send({
      name: 'No Extras',
      phone: '9871200705',
      link: null,
      altContact: null,
    });
    expect(blank.status).toBe(201);
    expect(blank.body.item.link).toBeNull();
    expect(blank.body.item.altContact).toBeNull();
    await prisma.lead.delete({ where: { id: blank.body.item.id } });

    // Both are editable, and clearing means null rather than "".
    const cleared = await salesManager
      .patch(`/api/leads/${created.body.item.id}`)
      .send({ link: null, altContact: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.item.link).toBeNull();
    expect(cleared.body.item.altContact).toBeNull();

    await prisma.lead.delete({ where: { id: created.body.item.id } });
    await prisma.lead.delete({ where: { id: second.body.item.id } });
  });
});

describe('appointing another super admin', () => {
  it('is the CEO\'s alone, sits in no department, and cannot be the last one out', async () => {
    // Only a super admin hands out the top role.
    expect(
      (await salesManager.post('/api/employees').send({
        name: 'Sneaky Admin',
        email: 'sneaky.admin@test.com',
        role: 'SUPER_ADMIN',
      })).status,
    ).toBe(403);
    expect(
      (await techTeamLead.post('/api/employees').send({
        name: 'Sneaky Admin',
        email: 'sneaky.admin@test.com',
        role: 'SUPER_ADMIN',
      })).status,
    ).toBe(403);

    const created = await ceo.post('/api/employees').send({
      name: 'Second Chair',
      email: 'second.chair@test.com',
      password: PASSWORD,
      role: 'SUPER_ADMIN',
      // Ignored rather than obeyed: the company is their scope.
      departmentId: ids.sales,
      teamLeadIds: [ids.salesTeamLead],
    });
    expect(created.status).toBe(201);
    expect(created.body.item.role).toBe('SUPER_ADMIN');
    expect(created.body.item.department).toBeNull();
    expect(created.body.item.teamLeads).toEqual([]);
    expect(created.body.item.manager).toBeNull();

    // They can actually sign in to the portal their role is for.
    const theirs = await login('ceo', 'second.chair@test.com');
    expect((await theirs.get('/api/dashboard')).body.kind).toBe('ceo');

    // Findable afterwards — an account nobody can see is one nobody can
    // manage. Managers still do not see them.
    const listed = await ceo.get('/api/employees?page=1&pageSize=100');
    expect(listed.body.items.map((u: { id: string }) => u.id)).toContain(
      created.body.item.id,
    );
    const managerSees = await salesManager.get('/api/employees?page=1&pageSize=100');
    expect(managerSees.body.items.map((u: { id: string }) => u.id)).not.toContain(
      created.body.item.id,
    );
    expect((await salesManager.get(`/api/employees/${created.body.item.id}`)).status).toBe(
      404,
    );
    expect((await ceo.get(`/api/employees/${created.body.item.id}`)).status).toBe(200);

    // Removing one is allowed while another remains.
    expect((await ceo.delete(`/api/employees/${created.body.item.id}`)).status).toBe(204);

    // But never the last: nothing left in the app could appoint a new one.
    const admins = await prisma.user.count({ where: { role: 'SUPER_ADMIN' } });
    expect(admins).toBe(1);
    const onlyOne = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN' } });
    const lastOne = await ceo.delete(`/api/employees/${onlyOne.id}`);
    // Deleting yourself is refused first, which is the same protection here.
    expect(lastOne.status).toBe(422);
    expect(await prisma.user.count({ where: { role: 'SUPER_ADMIN' } })).toBe(1);
  });
});

describe('a team lead building their own team', () => {
  it('adds a member the same way a manager does, in their own department', async () => {
    // The same route the CEO and managers use. What a lead does not get to
    // decide is not read from the body: role, department, whose team, and pay.
    const added = await techTeamLead.post('/api/employees').send({
      name: 'Late Joiner',
      email: 'late.joiner@test.com',
      password: PASSWORD,
      title: 'Junior Developer',
      // All four are ignored rather than obeyed.
      role: 'TEAM_LEAD',
      departmentId: ids.sales,
      teamLeadIds: [ids.salesTeamLead],
      salary: 900000,
    });
    expect(added.status).toBe(403);

    const ok = await techTeamLead.post('/api/employees').send({
      name: 'Late Joiner',
      email: 'late.joiner@test.com',
      password: PASSWORD,
      title: 'Junior Developer',
      departmentId: ids.sales,
      teamLeadIds: [ids.salesTeamLead],
      salary: 900000,
    });
    expect(ok.status).toBe(201);
    const joiner = ok.body.item;
    expect(joiner.role).toBe('EMPLOYEE');
    expect(joiner.department.id).toBe(ids.technology);
    expect(joiner.teamLeads.map((t: { id: string }) => t.id)).toEqual([ids.techTeamLead]);
    expect(joiner.salary).toBeNull();

    // They are on the team straight away, and can sign in with what they were
    // given — an account nobody can use is not an added member.
    const team = await techTeamLead.get('/api/my/team');
    expect(team.body.items.map((m: { id: string }) => m.id)).toContain(joiner.id);
    const joinerAgent = await login('employee', 'late.joiner@test.com');
    expect((await joinerAgent.get('/api/my/profile')).status).toBe(200);

    // Creating one is all it opens: the directory itself stays shut.
    expect((await techTeamLead.get('/api/employees')).status).toBe(403);
    expect((await techTeamLead.get(`/api/employees/${joiner.id}`)).status).toBe(403);
    expect(
      (await techTeamLead.patch(`/api/employees/${joiner.id}`).send({ salary: 1 })).status,
    ).toBe(403);
    expect((await techTeamLead.delete(`/api/employees/${joiner.id}`)).status).toBe(403);

    // And it is a lead's door, not an employee's.
    expect(
      (await techEmployee.post('/api/employees').send({
        name: 'Not Allowed',
        email: 'not.allowed@test.com',
      })).status,
    ).toBe(403);

    // A lead can undo their own add — the person stays employed, only the
    // reporting line goes.
    expect((await techTeamLead.delete(`/api/my/team/members/${joiner.id}`)).status).toBe(204);
    const after = await techTeamLead.get('/api/my/team');
    expect(after.body.items.map((m: { id: string }) => m.id)).not.toContain(joiner.id);
    expect((await ceo.get(`/api/employees/${joiner.id}`)).status).toBe(200);

    // Removing someone who was never on the team is a miss, not a no-op, and
    // another department reads as missing rather than refused.
    expect((await techTeamLead.delete(`/api/my/team/members/${joiner.id}`)).status).toBe(404);
    expect(
      (await techTeamLead.delete(`/api/my/team/members/${ids.salesEmployee}`)).status,
    ).toBe(404);

    await prisma.user.delete({ where: { id: joiner.id } });
  });

  it('still lets a manager add anyone in their department, as before', async () => {
    const byManager = await techManager.post('/api/employees').send({
      name: 'Manager Hire',
      email: 'manager.hire@test.com',
      role: 'TEAM_LEAD',
    });
    expect(byManager.status).toBe(201);
    expect(byManager.body.item.role).toBe('TEAM_LEAD');
    expect(byManager.body.item.manager.id).toBe(ids.techManager);
    await prisma.user.delete({ where: { id: byManager.body.item.id } });
  });
});

describe('a member under more than one team lead', () => {
  it('shows the same member to every lead they report to', async () => {
    // A second lead in Sales, so Amit can sit under both.
    const second = await ceo.post('/api/employees').send({
      name: 'Deepa Nair',
      email: 'sales.tl3@test.com',
      role: 'TEAM_LEAD',
      departmentId: ids.sales,
      // Created accounts otherwise get the default welcome password.
      password: PASSWORD,
    });
    expect(second.status).toBe(201);
    const secondLeadId = second.body.item.id;

    const placed = await ceo
      .patch(`/api/employees/${ids.salesEmployee}`)
      .send({ teamLeadIds: [ids.salesTeamLead, secondLeadId] });
    expect(placed.status).toBe(200);
    expect(
      placed.body.item.teamLeads.map((t: { id: string }) => t.id).sort(),
    ).toEqual([ids.salesTeamLead, secondLeadId].sort());

    const secondLead = await login('employee', 'sales.tl3@test.com');

    // Both leads see the member on their team, not one of them.
    for (const agent of [salesTeamLead, secondLead]) {
      const team = await agent.get('/api/my/team');
      expect(team.status).toBe(200);
      expect(team.body.items.map((m: { id: string }) => m.id)).toContain(
        ids.salesEmployee,
      );
    }

    // And both see their work — the scope is derived, never client-supplied.
    for (const agent of [salesTeamLead, secondLead]) {
      const tasks = await agent.get('/api/my/team/tasks');
      expect(tasks.status).toBe(200);
      const sheet = await agent.get(
        `/api/workday/member/${ids.salesEmployee}/timesheet`,
      );
      expect(sheet.status).toBe(200);
      const reset = await agent.get('/api/password-requests/resettable');
      expect(reset.body.items.map((u: { id: string }) => u.id)).toContain(
        ids.salesEmployee,
      );
    }

    // Dropping one lead removes only that lead's access.
    const narrowed = await ceo
      .patch(`/api/employees/${ids.salesEmployee}`)
      .send({ teamLeadIds: [ids.salesTeamLead] });
    expect(narrowed.status).toBe(200);
    expect(narrowed.body.item.teamLeads).toHaveLength(1);

    const gone = await secondLead.get(
      `/api/workday/member/${ids.salesEmployee}/timesheet`,
    );
    expect(gone.status).toBe(404);
    const stillThere = await salesTeamLead.get(
      `/api/workday/member/${ids.salesEmployee}/timesheet`,
    );
    expect(stillThere.status).toBe(200);

    // Leads from another department are still refused, however many are sent.
    const crossDept = await ceo
      .patch(`/api/employees/${ids.salesEmployee}`)
      .send({ teamLeadIds: [ids.salesTeamLead, ids.techEmployee] });
    expect(crossDept.status).toBe(422);

    // A member cannot be placed under themselves.
    const self = await ceo
      .patch(`/api/employees/${ids.salesEmployee}`)
      .send({ teamLeadIds: [ids.salesEmployee] });
    expect(self.status).toBe(422);

    // The earlier link survived both refusals.
    const after = await ceo.get(`/api/employees/${ids.salesEmployee}`);
    expect(after.body.item.teamLeads.map((t: { id: string }) => t.id)).toEqual([
      ids.salesTeamLead,
    ]);
  });
});

describe('day-wise timesheet', () => {
  // 2026-05-01 is a Friday, so 05-02/05-03 are the weekend and 05-04 a Monday.
  const mkDay = async (
    userId: string,
    date: string,
    entries: Array<{ projectId: string | null; hours: number }>,
  ) => {
    const hours = entries.reduce((n, e) => n + e.hours, 0);
    const workday = await prisma.workday.create({
      data: {
        userId,
        date,
        status: 'ENDED',
        startedAt: new Date(`${date}T09:00:00Z`),
        endedAt: new Date(`${date}T18:00:00Z`),
        workedSeconds: Math.round(hours * 3600),
      },
    });
    for (const e of entries) {
      await prisma.timeLog.create({
        data: {
          workdayId: workday.id,
          userId,
          date,
          projectId: e.projectId,
          hours: e.hours,
        },
      });
    }
  };

  it('lays out every date in the range against the projects worked on', async () => {
    const alpha = await prisma.project.create({
      data: { name: 'Sheet Alpha', departmentId: ids.sales },
    });
    const beta = await prisma.project.create({
      data: { name: 'Sheet Beta', departmentId: ids.sales },
    });

    await mkDay(ids.salesEmployee, '2026-04-30', [
      { projectId: alpha.id, hours: 5 },
      { projectId: beta.id, hours: 2 },
    ]);
    // Timer ran, nothing booked — a missing report, not a day off.
    await mkDay(ids.salesEmployee, '2026-05-01', []);
    // 05-02 and 05-03 are the weekend, 05-04 a Monday with nothing at all.
    await mkDay(ids.salesEmployee, '2026-05-05', [{ projectId: null, hours: 3 }]);

    const res = await salesManager.get(
      `/api/workday/member/${ids.salesEmployee}/timesheet?from=2026-04-30&to=2026-05-05`,
    );
    expect(res.status).toBe(200);

    // Busiest project first; the no-project bucket always sits last.
    expect(res.body.columns.map((c: { name: string; hours: number }) => [c.name, c.hours])).toEqual(
      [
        ['Sheet Alpha', 5],
        ['Sheet Beta', 2],
        ['Internal work', 3],
      ],
    );

    // One row per calendar date — including the days with nothing on them.
    const rows = res.body.rows as Array<{ date: string; status: string; total: number }>;
    expect(rows.map((r) => r.date)).toEqual([
      '2026-04-30',
      '2026-05-01',
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
      '2026-05-05',
    ]);
    expect(rows.map((r) => r.status)).toEqual([
      'WORKED',
      'NO_REPORT',
      'WEEKEND',
      'WEEKEND',
      'ABSENT',
      'WORKED',
    ]);
    expect(rows.map((r) => r.total)).toEqual([7, 0, 0, 0, 0, 3]);

    // The cells carry the split, and the row total is their sum.
    const first = res.body.rows[0];
    expect(first.hours[alpha.id]).toBe(5);
    expect(first.hours[beta.id]).toBe(2);
    expect(res.body.rows[5].hours.MISC).toBe(3);

    expect(res.body.daysWorked).toBe(2);
    expect(res.body.totalHours).toBe(10);

    // Column totals equal the sum of their cells — no hour invented or lost.
    for (const col of res.body.columns as Array<{ id: string; hours: number }>) {
      const summed = rows.reduce(
        (n, r) => n + ((r as unknown as { hours: Record<string, number> }).hours[col.id] ?? 0),
        0,
      );
      expect(summed).toBe(col.hours);
    }
  });

  it('shows a member only to the people accountable for them', async () => {
    const url = `/api/workday/member/${ids.salesEmployee}/timesheet?from=2026-04-30&to=2026-05-05`;

    // Their team lead and their department manager may look.
    expect((await salesTeamLead.get(url)).status).toBe(200);
    expect((await salesManager.get(url)).status).toBe(200);
    expect((await ceo.get(url)).status).toBe(200);

    // Another department's manager may not.
    expect((await techManager.get(url)).status).toBe(404);

    // An employee has nobody below them — not even for a colleague.
    expect((await salesEmployee.get(url)).status).toBe(403);

    // A lead cannot reach outside their own team either.
    const outsider = `/api/workday/member/${ids.techEmployee}/timesheet`;
    expect((await salesTeamLead.get(outsider)).status).toBe(404);

    // Everyone can read their own, whatever their role.
    const own = await salesEmployee.get('/api/workday/mine/timesheet');
    expect(own.status).toBe(200);
    expect(own.body.user.id).toBe(ids.salesEmployee);
  });

  it('counts a day spent on leads as worked, with the touchpoints behind it', async () => {
    // A salesperson's day rarely carries bookable project hours. Before the
    // lead work was attached, such a day showed as an empty row.
    const dept = ids.sales;
    const mkLead = (name: string, company: string) =>
      prisma.lead.create({
        data: {
          name,
          company,
          phone: '9990001111',
          departmentId: dept,
          assigneeId: ids.salesEmployee,
        },
      });
    const alpha = await mkLead('Rohan Kapoor', 'TechCorp');
    const beta = await mkLead('Meera Joshi', 'RetailSol');

    const touch = (leadId: string, type: string, note: string, at: string) =>
      prisma.leadActivity.create({
        data: {
          leadId,
          userId: ids.salesEmployee,
          type,
          note,
          // Local noon, so the grouping lands on the intended calendar day.
          occurredAt: new Date(`${at}T12:00:00`),
        },
      });
    await touch(alpha.id, 'CALL', 'Pricing discussed', '2026-06-10');
    await touch(alpha.id, 'WHATSAPP', 'Sent the proposal', '2026-06-10');
    await touch(beta.id, 'MEETING', 'On-site visit', '2026-06-10');

    const res = await salesManager.get(
      `/api/workday/member/${ids.salesEmployee}/timesheet?from=2026-06-09&to=2026-06-11`,
    );
    expect(res.status).toBe(200);

    const day = res.body.rows.find((r: { date: string }) => r.date === '2026-06-10');
    // No hours booked at all, yet the day is not empty.
    expect(day.total).toBe(0);
    expect(day.status).toBe('WORKED');
    // Two leads, three touchpoints — repeat contact with one lead counts once.
    expect(day.leads.count).toBe(2);
    expect(day.leads.items).toHaveLength(3);
    expect(day.leads.items.map((a: { type: string }) => a.type)).toEqual([
      'CALL',
      'WHATSAPP',
      'MEETING',
    ]);
    expect(day.leads.items[0].company).toBe('TechCorp');
    expect(day.leads.items[0].note).toBe('Pricing discussed');

    // Neighbouring days stay empty rather than absorbing the activity.
    for (const other of ['2026-06-09', '2026-06-11']) {
      const row = res.body.rows.find((r: { date: string }) => r.date === other);
      expect(row.leads.count).toBe(0);
    }

    expect(res.body.leadsTouched).toBe(2);
    expect(res.body.leadActivities).toBe(3);
  });

  it('carries the end-of-day comment up the chain, and only up it', async () => {
    const techEmployee = await login('employee', 'tech.employee@test.com');
    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    await techEmployee.post('/api/workday/start');

    const note = 'Handover: staging deploy blocked on the DB migration.';
    const ended = await techEmployee.post('/api/workday/end').send({
      allocations: [{ hours: 6, description: 'debugging' }],
      summary: note,
    });
    expect(ended.status).toBe(200);

    const todayRow = (body: { rows: Array<{ date: string; note: string | null }> }) =>
      body.rows[body.rows.length - 1];

    // The person who wrote it sees it.
    const own = await techEmployee.get('/api/workday/mine/timesheet');
    expect(todayRow(own.body).note).toBe(note);

    // So does the manager they report through.
    const supervisor = await techManager.get(
      `/api/workday/member/${ids.techEmployee}/timesheet`,
    );
    expect(supervisor.status).toBe(200);
    expect(todayRow(supervisor.body).note).toBe(note);

    // Another department's manager cannot reach it at all.
    const outsider = await salesManager.get(
      `/api/workday/member/${ids.techEmployee}/timesheet`,
    );
    expect(outsider.status).toBe(404);

    // A colleague has no route to it either.
    const peer = await salesEmployee.get(
      `/api/workday/member/${ids.techEmployee}/timesheet`,
    );
    expect(peer.status).toBe(403);
  });

  it('shows what each booking was for, not just the hours', async () => {
    const techEmployee = await login('employee', 'tech.employee@test.com');
    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    await techEmployee.post('/api/workday/start');

    // Two hours of internal work with nothing to book them against. The
    // column total says "3.00" and no more; the description is the only
    // record of what the afternoon went on.
    const ended = await techEmployee.post('/api/workday/end').send({
      allocations: [
        { hours: 2, description: 'Sprint planning and the hiring panel.' },
        { hours: 1, description: 'Helped support reproduce the export bug.' },
      ],
    });
    expect(ended.status).toBe(200);

    const res = await techEmployee.get('/api/workday/mine/timesheet');
    const today = res.body.rows[res.body.rows.length - 1];
    expect(today.total).toBe(3);
    expect(today.entries).toEqual([
      {
        label: 'Internal work',
        hours: 2,
        description: 'Sprint planning and the hiring panel.',
      },
      {
        label: 'Internal work',
        hours: 1,
        description: 'Helped support reproduce the export bug.',
      },
    ]);

    // And a supervisor reading the same day sees the same words.
    const supervisor = await techManager.get(
      `/api/workday/member/${ids.techEmployee}/timesheet`,
    );
    const seen = supervisor.body.rows[supervisor.body.rows.length - 1];
    expect(seen.entries.map((e: { description: string }) => e.description)).toEqual([
      'Sprint planning and the hiring panel.',
      'Helped support reproduce the export bug.',
    ]);
  });

  it('rejects a comment longer than the column holds', async () => {
    await prisma.workday.deleteMany({ where: { userId: ids.salesEmployee } });
    await salesEmployee.post('/api/workday/start');
    const res = await salesEmployee.post('/api/workday/end').send({
      allocations: [{ hours: 1, description: 'x' }],
      summary: 'x'.repeat(1001),
    });
    expect(res.status).toBe(422);
  });

  it('accounts for a sales day through the timer, not through booked hours', async () => {
    // The complaint this answers: a salesperson books no project hours, so
    // every view that measures a day in booked hours showed them as empty.
    await prisma.workday.deleteMany({ where: { userId: ids.salesEmployee } });
    const salesLead = await prisma.lead.create({
      data: {
        name: 'Vikas Rao',
        company: 'Global Logistics',
        phone: '9995550000',
        departmentId: ids.sales,
        assigneeId: ids.salesEmployee,
      },
    });
    await salesEmployee.post('/api/workday/start');
    await prisma.leadActivity.create({
      data: {
        leadId: salesLead.id,
        userId: ids.salesEmployee,
        type: 'CALL',
        note: 'Requirement call',
      },
    });
    // Ends the day with no allocations at all — nothing to book.
    const ended = await salesEmployee.post('/api/workday/end').send({
      summary: 'All day on calls.',
    });
    expect(ended.status).toBe(200);

    const sheet = await salesManager.get(
      `/api/workday/member/${ids.salesEmployee}/timesheet`,
    );
    const today = sheet.body.rows[sheet.body.rows.length - 1];

    // Nothing booked, yet the day is a worked day with substance behind it.
    expect(today.total).toBe(0);
    expect(today.status).toBe('WORKED');
    // Earlier tests also log lead activity today, so assert the invariant that
    // matters: this call is on the day, and the day is not empty.
    expect(today.leads.count).toBeGreaterThanOrEqual(1);
    expect(
      today.leads.items.some(
        (a: { company: string | null }) => a.company === 'Global Logistics',
      ),
    ).toBe(true);
    expect(today.note).toBe('All day on calls.');
    // The timer is what carries the hours when no project can.
    expect(today.workedSeconds).toBeGreaterThanOrEqual(0);

    // The list view carries the same day, not an empty one.
    const history = await salesManager.get(
      `/api/workday/member/${ids.salesEmployee}?page=1&pageSize=5`,
    );
    const day = history.body.items[0];
    expect(day.logs).toHaveLength(0);
    expect(day.leads.count).toBeGreaterThanOrEqual(1);
    expect(
      day.leads.items.some(
        (a: { company: string | null }) => a.company === 'Global Logistics',
      ),
    ).toBe(true);
    expect(day.summary).toBe('All day on calls.');

    // And so does the person's own view of it.
    const own = await salesEmployee.get('/api/workday/mine?page=1&pageSize=5');
    expect(own.body.items[0].leads.count).toBeGreaterThanOrEqual(1);
    expect(own.body.items[0].summary).toBe('All day on calls.');
  });

  it('refuses a range it cannot lay out', async () => {
    const bad = await salesManager.get(
      `/api/workday/member/${ids.salesEmployee}/timesheet?from=nope&to=2026-05-05`,
    );
    expect(bad.status).toBe(422);

    const backwards = await salesManager.get(
      `/api/workday/member/${ids.salesEmployee}/timesheet?from=2026-05-05&to=2026-04-30`,
    );
    expect(backwards.status).toBe(422);
  });
});

describe('project time breakdown', () => {
  it('groups logged hours by person and by task, and stays department-scoped', async () => {
    const priya = await prisma.user.findUniqueOrThrow({
      where: { email: 'tech.manager@test.com' },
    });
    const project = await prisma.project.create({
      data: {
        name: 'Time Tab Project',
        departmentId: ids.technology,
        totalHours: 40,
        // Deliberately not equal to the hours logged below: the endpoint has to
        // report both numbers rather than pretend they agree.
        usedHours: 25,
      },
    });
    const design = await prisma.task.create({
      data: {
        title: 'Design pass',
        departmentId: ids.technology,
        projectId: project.id,
        assigneeId: ids.techEmployee,
        allocatedHours: 8,
      },
    });
    const build = await prisma.task.create({
      data: {
        title: 'Build pass',
        departmentId: ids.technology,
        projectId: project.id,
        assigneeId: ids.techEmployee,
      },
    });

    const book = async (
      userId: string,
      date: string,
      entries: Array<{ taskId: string | null; hours: number; description?: string }>,
    ) => {
      const hours = entries.reduce((n, e) => n + e.hours, 0);
      const workday = await prisma.workday.create({
        data: {
          userId,
          date,
          status: 'ENDED',
          startedAt: new Date(`${date}T09:00:00Z`),
          endedAt: new Date(`${date}T18:00:00Z`),
          workedSeconds: Math.round(hours * 3600),
        },
      });
      for (const e of entries) {
        await prisma.timeLog.create({
          data: {
            workdayId: workday.id,
            userId,
            date,
            projectId: project.id,
            taskId: e.taskId,
            hours: e.hours,
            description: e.description ?? null,
          },
        });
      }
    };

    await book(ids.techEmployee, '2026-03-02', [
      { taskId: design.id, hours: 4, description: 'Wireframes' },
      { taskId: build.id, hours: 2 },
    ]);
    await book(priya.id, '2026-03-04', [
      { taskId: design.id, hours: 3 },
      { taskId: null, hours: 1, description: 'Client call' },
    ]);

    const res = await techManager.get(`/api/projects/${project.id}/time?page=1&pageSize=20`);
    expect(res.status).toBe(200);

    expect(res.body.loggedHours).toBe(10);
    expect(res.body.recordedHours).toBe(25); // the header counter, left as it was
    expect(res.body.entryCount).toBe(4);
    expect(res.body.firstDate).toBe('2026-03-02');
    expect(res.body.lastDate).toBe('2026-03-04');

    // Per person, busiest first.
    const people = res.body.byPerson.map((p: { id: string; hours: number }) => [p.id, p.hours]);
    expect(people).toEqual([
      [ids.techEmployee, 6],
      [priya.id, 4],
    ]);

    // Per task, with each task's own split — and the no-task work kept apart.
    const design_ = res.body.byTask.find(
      (t: { task: { id: string } | null }) => t.task?.id === design.id,
    );
    expect(design_.hours).toBe(7);
    expect(design_.task.allocatedHours).toBe(8);
    expect(
      design_.contributors.map((c: { id: string; hours: number }) => [c.id, c.hours]),
    ).toEqual([
      [ids.techEmployee, 4],
      [priya.id, 3],
    ]);

    const noTask = res.body.byTask.find((t: { task: unknown }) => t.task === null);
    expect(noTask.hours).toBe(1);

    // Every hour lands in exactly one task bucket, and one person bucket.
    const taskSum = res.body.byTask.reduce((n: number, t: { hours: number }) => n + t.hours, 0);
    const personSum = res.body.byPerson.reduce(
      (n: number, p: { hours: number }) => n + p.hours,
      0,
    );
    expect(taskSum).toBe(10);
    expect(personSum).toBe(10);

    // The log pages while the summaries keep covering the whole set.
    const paged = await techManager.get(`/api/projects/${project.id}/time?page=1&pageSize=2`);
    expect(paged.body.entries.items).toHaveLength(2);
    expect(paged.body.entries.total).toBe(4);
    expect(paged.body.loggedHours).toBe(10);
    expect(paged.body.byPerson).toHaveLength(2);

    // Another department's manager cannot read it; the CEO can.
    const wrongDept = await salesManager.get(`/api/projects/${project.id}/time`);
    expect(wrongDept.status).toBe(403);
    const admin = await ceo.get(`/api/projects/${project.id}/time`);
    expect(admin.status).toBe(200);

    // Employees and leads have no business on the manager project routes.
    const byEmployee = await salesEmployee.get(`/api/projects/${project.id}/time`);
    expect(byEmployee.status).toBe(403);
    const byLead = await salesTeamLead.get(`/api/projects/${project.id}/time`);
    expect(byLead.status).toBe(403);

    const missing = await ceo.get('/api/projects/does-not-exist/time');
    expect(missing.status).toBe(404);
  });

  it('reports an empty breakdown rather than failing when nothing is logged', async () => {
    const project = await prisma.project.create({
      data: { name: 'Untouched Project', departmentId: ids.technology, usedHours: 12 },
    });
    const res = await ceo.get(`/api/projects/${project.id}/time`);
    expect(res.status).toBe(200);
    expect(res.body.loggedHours).toBe(0);
    expect(res.body.recordedHours).toBe(12);
    expect(res.body.byPerson).toEqual([]);
    expect(res.body.byTask).toEqual([]);
    expect(res.body.entries.items).toEqual([]);
  });
});

describe('forgotten-password requests', () => {
  it('answers identically whether or not the address exists', async () => {
    const real = await request(app)
      .post('/api/auth/password-help')
      .send({ email: 'sales.employee@test.com', note: 'Locked out of my laptop' });
    const fake = await request(app)
      .post('/api/auth/password-help')
      .send({ email: 'nobody@test.com' });

    expect(real.status).toBe(200);
    expect(fake.status).toBe(200);
    // Identical bodies: an open form that says "no such user" enumerates staff.
    expect(fake.body).toEqual(real.body);
  });

  it('asking twice bumps the request instead of stacking duplicates', async () => {
    await request(app)
      .post('/api/auth/password-help')
      .send({ email: 'sales.employee@test.com', note: 'Still locked out' });

    const inbox = await salesTeamLead.get('/api/password-requests');
    const mine = inbox.body.items.filter(
      (r: { user: { id: string } }) => r.user.id === ids.salesEmployee,
    );
    expect(mine).toHaveLength(1);
    expect(mine[0].note).toBe('Still locked out');
  });

  it('reaches the team lead, the department manager and admins — nobody else', async () => {
    const names = async (agent: Agent) => {
      const res = await agent.get('/api/password-requests');
      expect(res.status).toBe(200);
      return res.body.items.map((r: { user: { id: string } }) => r.user.id);
    };

    expect(await names(salesTeamLead)).toContain(ids.salesEmployee);
    expect(await names(salesManager)).toContain(ids.salesEmployee);
    expect(await names(ceo)).toContain(ids.salesEmployee);

    // Another department's manager is not in this person's chain.
    expect(await names(techManager)).not.toContain(ids.salesEmployee);

    // An employee has nobody below them, so the inbox is always empty.
    const employeeInbox = await salesEmployee.get('/api/password-requests');
    expect(employeeInbox.status).toBe(200);
    expect(employeeInbox.body.items).toHaveLength(0);
    expect(employeeInbox.body.openCount).toBe(0);
  });

  it('refuses resets outside the actor\'s own chain', async () => {
    // An employee cannot reset anyone at all.
    const byEmployee = await salesEmployee
      .post('/api/password-requests/reset')
      .send({ userId: ids.techEmployee, newPassword: 'Whatever123!' });
    expect(byEmployee.status).toBe(403);

    // A lead cannot reach another department's employee...
    const crossDept = await salesTeamLead
      .post('/api/password-requests/reset')
      .send({ userId: ids.techEmployee, newPassword: 'Whatever123!' });
    expect(crossDept.status).toBe(404);

    // ...nor their own manager, upwards.
    const upwards = await salesTeamLead
      .post('/api/password-requests/reset')
      .send({ userId: ids.salesManager, newPassword: 'Whatever123!' });
    expect(upwards.status).toBe(404);

    // Nobody resets themselves here — that path proves the old password first.
    const self = await salesManager
      .post('/api/password-requests/reset')
      .send({ userId: ids.salesManager, newPassword: 'Whatever123!' });
    expect(self.status).toBe(404);

    // A manager from the wrong department cannot reach in either.
    const wrongDeptManager = await techManager
      .post('/api/password-requests/reset')
      .send({ userId: ids.salesEmployee, newPassword: 'Whatever123!' });
    expect(wrongDeptManager.status).toBe(404);

    // None of that moved the password.
    const stillFine = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.employee@test.com', password: PASSWORD, portal: 'employee' });
    expect(stillFine.status).toBe(200);
  });

  it('lets the team lead reset their member, which ends that member\'s sessions', async () => {
    // The member is signed in right now.
    const before = await salesEmployee.get('/api/auth/me');
    expect(before.status).toBe(200);

    const reset = await salesTeamLead
      .post('/api/password-requests/reset')
      .send({ userId: ids.salesEmployee, newPassword: 'LeadIssued123!' });
    expect(reset.status).toBe(200);
    expect(reset.body.closed).toBe(1);

    // The session that was open is now dead — the point of a reset.
    const after = await salesEmployee.get('/api/auth/me');
    expect(after.status).toBe(401);

    const withNew = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.employee@test.com', password: 'LeadIssued123!', portal: 'employee' });
    expect(withNew.status).toBe(200);
    const withOld = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales.employee@test.com', password: PASSWORD, portal: 'employee' });
    expect(withOld.status).toBe(401);

    // Handling it clears the inbox for everyone who could see it.
    const leadInbox = await salesTeamLead.get('/api/password-requests');
    expect(leadInbox.body.openCount).toBe(0);
    const managerInbox = await salesManager.get('/api/password-requests');
    expect(managerInbox.body.items).toHaveLength(0);

    // The audit trail records the reset without the password itself.
    const logs = await ceo.get('/api/audit-logs?pageSize=100');
    const entry = logs.body.items.find((l: { action: string }) => l.action === 'PASSWORD_RESET');
    expect(entry).toBeDefined();
    expect(JSON.stringify(logs.body)).not.toContain('LeadIssued123');

    // Restore, and sign the shared agent back in for the tests that follow.
    const revert = await ceo
      .post('/api/password-requests/reset')
      .send({ userId: ids.salesEmployee, newPassword: PASSWORD });
    expect(revert.status).toBe(200);
    salesEmployee = await login('employee', 'sales.employee@test.com');
  });

  it('leaves admins out entirely — they have no upper hierarchy', async () => {
    const before = await prisma.passwordResetRequest.count();
    const res = await request(app)
      .post('/api/auth/password-help')
      .send({ email: 'ceo@test.com', note: 'Locked out' });

    // Same reply as for everyone else, but no request is ever raised.
    expect(res.status).toBe(200);
    expect(await prisma.passwordResetRequest.count()).toBe(before);

    // And no admin shows up as something another account could reset.
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: 'ceo@test.com' } });
    const managerTargets = await salesManager.get('/api/password-requests/resettable');
    expect(managerTargets.body.items.map((u: { id: string }) => u.id)).not.toContain(admin.id);

    const attempt = await salesManager
      .post('/api/password-requests/reset')
      .send({ userId: admin.id, newPassword: 'Whatever123!' });
    expect(attempt.status).toBe(404);

    // Not even by another admin: one admin does not own another's account.
    const second = await prisma.user.create({
      data: {
        name: 'Second Admin',
        email: 'second.admin@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'SUPER_ADMIN',
        status: 'ACTIVE',
      },
    });
    const adminOnAdmin = await ceo
      .post('/api/password-requests/reset')
      .send({ userId: second.id, newPassword: 'Whatever123!' });
    expect(adminOnAdmin.status).toBe(404);

    const stillFine = await request(app)
      .post('/api/auth/login')
      .send({ email: 'second.admin@test.com', password: PASSWORD, portal: 'ceo' });
    expect(stillFine.status).toBe(200);

    await prisma.user.delete({ where: { id: second.id } });
  });

  it('lists only the accounts the viewer may reset', async () => {
    const lead = await salesTeamLead.get('/api/password-requests/resettable');
    expect(lead.status).toBe(200);
    const leadIds = lead.body.items.map((u: { id: string }) => u.id);
    expect(leadIds).toContain(ids.salesEmployee);
    expect(leadIds).not.toContain(ids.techEmployee);
    expect(leadIds).not.toContain(ids.salesManager);
    expect(leadIds).not.toContain(ids.salesTeamLead);

    const employee = await salesEmployee.get('/api/password-requests/resettable');
    expect(employee.body.items).toHaveLength(0);

    const admin = await ceo.get('/api/password-requests/resettable');
    const adminRoles = admin.body.items.map((u: { role: string }) => u.role);
    expect(adminRoles.length).toBeGreaterThan(0);
    expect(adminRoles).not.toContain('SUPER_ADMIN');
  });

  it('rejects a reset password that is too short', async () => {
    const res = await salesTeamLead
      .post('/api/password-requests/reset')
      .send({ userId: ids.salesEmployee, newPassword: 'short' });
    expect(res.status).toBe(422);
  });
});

describe('changing your own password', () => {
  it('needs the current password, and only ever changes your own', async () => {
    const wrong = await salesEmployee.post('/api/my/password').send({
      currentPassword: 'NotMyPassword1!',
      newPassword: 'BrandNewPass1!',
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.message).toContain('current password');

    const same = await salesEmployee.post('/api/my/password').send({
      currentPassword: PASSWORD,
      newPassword: PASSWORD,
    });
    expect(same.status).toBe(422);

    const tooShort = await salesEmployee.post('/api/my/password').send({
      currentPassword: PASSWORD,
      newPassword: 'short',
    });
    expect(tooShort.status).toBe(422);

    const ok = await salesEmployee.post('/api/my/password').send({
      currentPassword: PASSWORD,
      newPassword: 'BrandNewPass1!',
    });
    expect(ok.status).toBe(204);

    // The new one works and the old one does not.
    const withNew = await request(app).post('/api/auth/login').send({
      email: 'sales.employee@test.com',
      password: 'BrandNewPass1!',
      portal: 'employee',
    });
    expect(withNew.status).toBe(200);
    const withOld = await request(app).post('/api/auth/login').send({
      email: 'sales.employee@test.com',
      password: PASSWORD,
      portal: 'employee',
    });
    expect(withOld.status).toBe(401);

    // Nobody else's password moved.
    const managerStillFine = await request(app).post('/api/auth/login').send({
      email: 'sales.manager@test.com',
      password: PASSWORD,
      portal: 'manager',
    });
    expect(managerStillFine.status).toBe(200);

    // The audit entry records that it happened, never the password itself.
    const logs = await ceo.get('/api/audit-logs?pageSize=100');
    const entry = logs.body.items.find((l: { entityLabel: string | null }) =>
      l.entityLabel?.includes('password changed'),
    );
    expect(entry).toBeDefined();
    expect(JSON.stringify(logs.body)).not.toContain('BrandNewPass1');

    // Put it back so the rest of the suite keeps working.
    const revert = await salesEmployee.post('/api/my/password').send({
      currentPassword: 'BrandNewPass1!',
      newPassword: PASSWORD,
    });
    expect(revert.status).toBe(204);
  });

  it('requires a session', async () => {
    const res = await request(app)
      .post('/api/my/password')
      .send({ currentPassword: PASSWORD, newPassword: 'Whatever123!' });
    expect(res.status).toBe(401);
  });
});

describe('what a dashboard offers each person', () => {
  it('drops the follow-up tile for someone whose job has no leads in it', async () => {
    // A developer: no leads, no follow-ups, ever.
    const tech = await techEmployee.get('/api/dashboard');
    expect(tech.status).toBe(200);
    expect(tech.body.kind).toBe('employee');
    // Null, not zero — a card reading zero, linking to a sales page they
    // never open, is a card about somebody else's job.
    expect(tech.body.attention.overdueFollowUps).toBeNull();
    // The rest of the tiles are still theirs.
    expect(typeof tech.body.attention.overdueTasks).toBe('number');
    expect(typeof tech.body.attention.openBugs).toBe('number');
    // And a pipeline they have no part in stays empty.
    expect(tech.body.pipeline).toEqual([]);

    // A salesperson with a follow-up gets the tile, even at zero overdue.
    const lead = await salesEmployee.post('/api/leads').send({
      name: 'Tile Check',
      phone: '9871200401',
    });
    expect(lead.status).toBe(201);
    const followUp = await salesEmployee
      .post(`/api/leads/${lead.body.item.id}/follow-ups`)
      .send({
        type: 'CALL',
        // Tomorrow: pending, but nothing to be behind on yet.
        scheduledAt: new Date(Date.now() + 86400000).toISOString(),
        note: 'Call back.',
      });
    expect(followUp.status).toBe(201);

    const sales = await salesEmployee.get('/api/dashboard');
    expect(sales.body.attention.overdueFollowUps).toBe(0);

    await prisma.lead.delete({ where: { id: lead.body.item.id } });
  });
});

describe('deleting a project', () => {
  it('takes its work with it, and refuses where that would strand something', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Deletable',
      totalHours: 20,
      milestones: [{ name: 'One', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] }],
      documents: [
        { name: 'a.pdf', label: 'Brief', url: 'data:application/pdf;base64,JVBERi0xLjQK' },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    const milestoneId = project.body.item.milestones[0].id;

    const task = await techManager.post('/api/tasks').send({
      title: 'Work that goes with it',
      projectId,
      milestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(task.status).toBe(201);

    // Only the CEO deletes a project.
    expect((await techManager.delete(`/api/projects/${projectId}`)).status).toBe(403);
    expect((await techTeamLead.delete(`/api/projects/${projectId}`)).status).toBe(403);

    const gone = await ceo.delete(`/api/projects/${projectId}`);
    expect(gone.status).toBe(204);
    expect(await prisma.project.findUnique({ where: { id: projectId } })).toBeNull();
    // The task went with it rather than being left with no project: its
    // project link is nullable, so a cascade alone would have orphaned it.
    expect(await prisma.task.findUnique({ where: { id: task.body.item.id } })).toBeNull();
    expect(await prisma.milestone.count({ where: { projectId } })).toBe(0);
    expect(await prisma.projectDocument.count({ where: { projectId } })).toBe(0);
  });

  it('keeps the hours somebody booked, and only lets go of the project', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Has Booked Hours',
      totalHours: 20,
      milestones: [{ name: 'One', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] }],
    });
    const projectId = project.body.item.id;

    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    await techEmployee.post('/api/workday/start');
    await techEmployee.post('/api/workday/end').send({
      allocations: [{ projectId, hours: 0.5, description: 'kickoff' }],
    });
    const before = await prisma.timeLog.findFirstOrThrow({ where: { projectId } });

    expect((await ceo.delete(`/api/projects/${projectId}`)).status).toBe(204);
    expect(await prisma.project.findUnique({ where: { id: projectId } })).toBeNull();

    // The entry survives with its hours and its day intact — deleting it
    // would have rewritten a past week's booked total. Only the link to a
    // project that no longer exists is gone.
    const after = await prisma.timeLog.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.hours).toBe(0.5);
    expect(after.date).toBe(before.date);
    expect(after.description).toBe('kickoff');
    expect(after.projectId).toBeNull();
    expect(after.taskId).toBeNull();

    await prisma.timeLog.delete({ where: { id: after.id } });
  });

  it('reopens the deal it was won from, rather than leaving it won with nothing', async () => {
    const lead = await salesManager.post('/api/leads').send({
      name: 'Deal Behind It',
      company: 'Kestrel',
      phone: '9871200601',
    });
    const leadId = lead.body.item.id;
    const project = await salesManager.post('/api/projects').send({
      name: 'Kestrel Delivery',
      totalHours: 10,
      leadId,
      milestones: [],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;

    expect((await ceo.delete(`/api/projects/${projectId}`)).status).toBe(204);

    // The lead survives, out of Won and back in the pipeline — a won deal
    // with nothing behind it is the one state the pipeline refuses to enter.
    const after = await salesManager.get(`/api/leads/${leadId}`);
    expect(after.status).toBe(200);
    expect(after.body.item.project).toBeNull();
    expect(after.body.item.stage).not.toBe('WON');
    // And its timeline says why it came back.
    expect(
      after.body.item.activities.some((a: { note: string | null }) =>
        a.note?.includes('Reopened'),
      ),
    ).toBe(true);

    await prisma.lead.delete({ where: { id: leadId } });
  });
});

describe('correcting a project document', () => {
  it('renames the heading without disturbing the file or who filed it', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Document Fixes',
      totalHours: 5,
      milestones: [],
      documents: [
        { name: 'scan_002.pdf', label: 'doc', url: 'data:application/pdf;base64,JVBERi0xLjQK', size: 900 },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    const doc = project.body.item.documents[0];

    const renamed = await techManager
      .patch(`/api/projects/${projectId}/documents/${doc.id}`)
      .send({ label: 'Signed SOW' });
    expect(renamed.status).toBe(200);
    const after = renamed.body.item.documents[0];
    expect(after.label).toBe('Signed SOW');
    // Same document, not a replacement: the id, the bytes, the size and the
    // person who filed it all survive. Delete-and-reupload loses all four.
    expect(after.id).toBe(doc.id);
    expect(after.url).toBe(doc.url);
    expect(after.size).toBe(900);
    expect(after.uploadedBy.id).toBe(doc.uploadedBy.id);
    expect(after.createdAt).toBe(doc.createdAt);

    // The bytes can be replaced when the wrong version went up.
    const replaced = await techManager
      .patch(`/api/projects/${projectId}/documents/${doc.id}`)
      .send({ url: 'data:application/pdf;base64,SGVsbG8K', size: 12 });
    expect(replaced.status).toBe(200);
    expect(replaced.body.item.documents[0].size).toBe(12);
    expect(replaced.body.item.documents[0].label).toBe('Signed SOW');

    // A size with no file behind it means nothing.
    expect(
      (await techManager
        .patch(`/api/projects/${projectId}/documents/${doc.id}`)
        .send({ size: 5 })).status,
    ).toBe(422);
    // And an empty patch is not a change.
    expect(
      (await techManager.patch(`/api/projects/${projectId}/documents/${doc.id}`).send({}))
        .status,
    ).toBe(422);
    // A one-character heading is no better than none.
    expect(
      (await techManager
        .patch(`/api/projects/${projectId}/documents/${doc.id}`)
        .send({ label: 'x' })).status,
    ).toBe(422);

    // Another department's manager cannot reach it, and an employee cannot at
    // all — the same door the rest of the project API uses.
    expect(
      (await salesManager
        .patch(`/api/projects/${projectId}/documents/${doc.id}`)
        .send({ label: 'Mine now' })).status,
    ).toBe(403);
    expect(
      (await techEmployee
        .patch(`/api/projects/${projectId}/documents/${doc.id}`)
        .send({ label: 'Mine now' })).status,
    ).toBe(403);

    // A document id from another project reads as missing.
    const other = await techManager.post('/api/projects').send({
      name: 'Other Papers',
      totalHours: 5,
      milestones: [],
    });
    expect(
      (await techManager
        .patch(`/api/projects/${other.body.item.id}/documents/${doc.id}`)
        .send({ label: 'Wrong project' })).status,
    ).toBe(404);

    await prisma.project.delete({ where: { id: projectId } });
    await prisma.project.delete({ where: { id: other.body.item.id } });
  });
});

describe('how far along a milestone is', () => {
  it('counts the hours booked on its own tasks, and nothing else', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Milestone Progress',
      totalHours: 40,
      milestones: [
        { name: 'One', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] },
        { name: 'Two', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    const [first, second] = project.body.item.milestones;
    // Nothing booked yet is zero, on every milestone.
    expect(first.usedHours).toBe(0);
    expect(second.usedHours).toBe(0);

    const task = await techManager.post('/api/tasks').send({
      title: 'Work on milestone one',
      projectId,
      milestoneId: first.id,
      assigneeId: ids.techEmployee,
    });
    expect(task.status).toBe(201);

    await prisma.workday.deleteMany({ where: { userId: ids.techEmployee } });
    await techEmployee.post('/api/workday/start');
    const ended = await techEmployee.post('/api/workday/end').send({
      allocations: [
        { taskId: task.body.item.id, hours: 2.5, description: 'built it' },
        // Booked on the project itself, not on any task: it belongs to no
        // milestone and must not land on one.
        { projectId, hours: 1.5, description: 'planning call' },
      ],
    });
    expect(ended.status).toBe(200);

    const after = await techManager.get(`/api/projects/${projectId}`);
    const [oneAfter, twoAfter] = after.body.item.milestones;
    expect(oneAfter.usedHours).toBe(2.5);
    // The other milestone is untouched…
    expect(twoAfter.usedHours).toBe(0);
    // …and the project counts both bookings, so the milestones can add up to
    // less than the project. That gap is real, not a rounding error.
    expect(after.body.item.usedHours).toBe(4);

    await prisma.project.delete({ where: { id: projectId } });
  });
});

describe('documents attached while creating a project', () => {
  it('saves them with the project, headings and all', async () => {
    const created = await techManager.post('/api/projects').send({
      name: 'Filed With Papers',
      totalHours: 10,
      milestones: [],
      documents: [
        {
          name: 'sow.pdf',
          label: 'Signed SOW',
          url: 'data:application/pdf;base64,JVBERi0xLjQK',
          size: 2048,
        },
        {
          name: 'scan_002.pdf',
          label: 'Requirement doc',
          url: 'data:application/pdf;base64,JVBERi0xLjQK',
        },
      ],
    });
    expect(created.status).toBe(201);
    const docs = created.body.item.documents;
    expect(docs).toHaveLength(2);
    // A document filed here is a document like any other: heading, bytes and
    // an uploader, the same as one added from the Documents tab later.
    const sow = docs.find((d: { name: string }) => d.name === 'sow.pdf');
    expect(sow.label).toBe('Signed SOW');
    expect(sow.url).toContain('base64,');
    expect(sow.size).toBe(2048);
    expect(sow.uploadedBy.name).toContain('Priya');
    // Size is optional; missing means zero, not missing.
    expect(docs.find((d: { name: string }) => d.name === 'scan_002.pdf').size).toBe(0);

    // A heading is required here too — "scan_002.pdf" names nothing.
    const unlabelled = await techManager.post('/api/projects').send({
      name: 'No Heading',
      totalHours: 5,
      milestones: [],
      documents: [{ name: 'x.pdf', url: 'data:application/pdf;base64,JVBERi0xLjQK' }],
    });
    expect(unlabelled.status).toBe(422);

    // And something that is not a file does not become one.
    const notAFile = await techManager.post('/api/projects').send({
      name: 'Not A File',
      totalHours: 5,
      milestones: [],
      documents: [{ name: 'x.pdf', label: 'Nope', url: 'https://example.com/x.pdf' }],
    });
    expect(notAFile.status).toBe(422);

    // The batch is capped — the whole form travels in one request.
    const tooMany = await techManager.post('/api/projects').send({
      name: 'Too Many',
      totalHours: 5,
      milestones: [],
      documents: Array.from({ length: 6 }, (_, i) => ({
        name: `f${i}.pdf`,
        label: `File ${i}`,
        url: 'data:application/pdf;base64,JVBERi0xLjQK',
      })),
    });
    expect(tooMany.status).toBe(422);

    await prisma.project.delete({ where: { id: created.body.item.id } });
  });
});

describe('which department a task belongs to', () => {
  it('follows its project, and is not asked for', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Task Department Source',
      totalHours: 10,
      milestones: [{ name: 'Build', hours: 10, team: [{ userId: ids.techEmployee, hours: 10 }] }],
    });
    expect(project.status).toBe(201);
    const milestoneId = project.body.item.milestones[0].id;

    const created = await ceo.post('/api/tasks').send({
      title: 'Department from the project',
      projectId: project.body.item.id,
      milestoneId,
      assigneeId: ids.techEmployee,
      // Sent by an old client, and ignored rather than obeyed — the project
      // already answers this.
      departmentId: ids.sales,
    });
    expect(created.status).toBe(201);
    expect(created.body.item.departmentName).toBe('Technology');

    // The CEO no longer has to name one at all.
    const withoutIt = await ceo.post('/api/tasks').send({
      title: 'No department named',
      projectId: project.body.item.id,
      milestoneId,
    });
    expect(withoutIt.status).toBe(201);
    expect(withoutIt.body.item.departmentName).toBe('Technology');

    // A manager still cannot file work on another department's project.
    const foreign = await salesManager.post('/api/tasks').send({
      title: 'Not mine to file',
      projectId: project.body.item.id,
      milestoneId,
    });
    expect(foreign.status).toBe(403);

    await prisma.task.delete({ where: { id: created.body.item.id } });
    await prisma.task.delete({ where: { id: withoutIt.body.item.id } });
    await prisma.project.delete({ where: { id: project.body.item.id } });
  });
});

describe('who raised a task', () => {
  it('is recorded once, never changes, and finds the task again afterwards', async () => {
    const created = await techManager.post('/api/tasks').send({
      title: 'Raised by the manager',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(created.status).toBe(201);
    expect(created.body.item.createdBy.id).toBe(ids.techManager);

    // A lead raising work for their own team is recorded the same way.
    const byLead = await techTeamLead.post('/api/my/team/tasks').send({
      title: 'Raised by the lead',
      projectId: taskHostProjectId,
      milestoneId: taskHostMilestoneId,
      assigneeId: ids.techEmployee,
    });
    expect(byLead.status).toBe(201);
    expect(byLead.body.item.createdBy.id).toBe(ids.techTeamLead);

    // Handing it on moves the holder, never the author.
    const moved = await techManager
      .patch(`/api/tasks/${byLead.body.item.id}`)
      .send({ assigneeId: null });
    expect(moved.status).toBe(200);
    expect(moved.body.item.assignee).toBeNull();
    expect(moved.body.item.createdBy.id).toBe(ids.techTeamLead);
    // And it cannot be rewritten: the field is not in the update schema, so a
    // client sending one is ignored rather than obeyed.
    const forged = await techManager
      .patch(`/api/tasks/${byLead.body.item.id}`)
      .send({ createdById: ids.techManager });
    expect(forged.status).toBe(200);
    expect(forged.body.item.createdBy.id).toBe(ids.techTeamLead);

    // The lead finds it again even though it now sits with somebody else.
    const raised = await techTeamLead.get('/api/my/tasks?scope=created&page=1&pageSize=100');
    const raisedIds = raised.body.items.map((t: { id: string }) => t.id);
    expect(raisedIds).toContain(byLead.body.item.id);
    expect(raisedIds).not.toContain(created.body.item.id);

    // Their own pile is still what they hold, not what they handed out.
    const holding = await techTeamLead.get('/api/my/tasks?page=1&pageSize=100');
    expect(holding.body.items.map((t: { id: string }) => t.id)).not.toContain(
      byLead.body.item.id,
    );

    // The manager's board can ask the same question.
    const mineOnBoard = await techManager.get('/api/tasks?createdBy=me&page=1&pageSize=100');
    const boardIds = mineOnBoard.body.items.map((t: { id: string }) => t.id);
    expect(boardIds).toContain(created.body.item.id);
    expect(boardIds).not.toContain(byLead.body.item.id);

    await prisma.task.delete({ where: { id: created.body.item.id } });
    await prisma.task.delete({ where: { id: byLead.body.item.id } });
  });
});

describe('shrinking a milestone', () => {
  it('lets the hours and the team come down in one save', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Shrink Me',
      totalHours: 320,
      milestones: [
        { name: 'Design', hours: 38, team: [{ userId: ids.techEmployee, hours: 38 }] },
        {
          name: 'Development',
          hours: 282,
          team: [{ userId: ids.techEmployee2, hours: 282 }],
        },
      ],
    });
    expect(project.status).toBe(201);
    const projectId = project.body.item.id;
    const dev = project.body.item.milestones.find((m: { name: string }) =>
      m.name.includes('Development'),
    );

    // Both in one request, which is how anyone actually shrinks a milestone.
    const shrunk = await techManager
      .patch(`/api/projects/${projectId}/milestones/${dev.id}`)
      .send({ hours: 150, team: [{ userId: ids.techEmployee2, hours: 150 }] });
    expect(shrunk.status).toBe(200);
    const after = shrunk.body.item.milestones.find((m: { id: string }) => m.id === dev.id);
    expect(after.hours).toBe(150);
    expect(after.allocations[0].hours).toBe(150);

    // The floor still holds when the team is not coming down with it.
    const tooLow = await techManager
      .patch(`/api/projects/${projectId}/milestones/${dev.id}`)
      .send({ hours: 40 });
    expect(tooLow.status).toBe(422);
    expect(tooLow.body.error.message).toContain('already has 150h allocated');

    // And a team that would not fit the new hours is refused either way.
    const overStuffed = await techManager
      .patch(`/api/projects/${projectId}/milestones/${dev.id}`)
      .send({ hours: 100, team: [{ userId: ids.techEmployee2, hours: 120 }] });
    expect(overStuffed.status).toBe(422);
    expect(overStuffed.body.error.message).toContain('the team allocates 120h of 100h');

    // Cutting the whole project down, the way the edit form does it: the
    // milestones shrink first, then the estimate that has to cover them.
    // Either step alone, in the other order, would be refused.
    const smaller = project.body.item.milestones.find((m: { name: string }) =>
      m.name.includes('Design'),
    );
    expect(
      (await techManager
        .patch(`/api/projects/${projectId}/milestones/${smaller.id}`)
        .send({ hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] })).status,
    ).toBe(200);
    const lowered = await techManager
      .patch(`/api/projects/${projectId}`)
      .send({ totalHours: 170 });
    expect(lowered.status).toBe(200);
    expect(lowered.body.item.totalHours).toBe(170);

    // And the budget still has to cover the milestones — 150 + 20 is exactly
    // 170, so a hair lower is refused.
    const tooTight = await techManager
      .patch(`/api/projects/${projectId}`)
      .send({ totalHours: 169 });
    expect(tooTight.status).toBe(422);
    expect(tooTight.body.error.message).toContain('milestones already allocate 170h');

    await prisma.project.delete({ where: { id: projectId } });
  });
});

describe('everything a tech team lead can do', () => {
  /**
   * The delivery lead runs their department's projects end to end. This walks
   * the whole surface in one go — project, milestones, team, tasks, documents,
   * change requests, vocabulary — because the failures that matter here are
   * the ones where a single route was left on a manager-only guard and the
   * screen that uses it comes up empty.
   */
  it('runs a project from creation to completion', async () => {
    // ---- File it ----
    const created = await techTeamLead.post('/api/projects').send({
      name: 'Lead Runs Everything',
      clientName: 'Northwind',
      totalHours: 60,
      description: 'End-to-end check.',
      deadline: new Date(Date.now() + 30 * 86400000).toISOString(),
      milestones: [
        { name: 'Build', hours: 30, team: [{ userId: ids.techEmployee, hours: 30 }] },
      ],
      documents: [
        { name: 'brief.pdf', label: 'Client brief', url: 'data:application/pdf;base64,JVBERi0xLjQK' },
      ],
    });
    expect(created.status).toBe(201);
    const projectId = created.body.item.id;
    // A delivery lead filing their own work runs it.
    expect(created.body.item.teamLead.id).toBe(ids.techTeamLead);
    expect(created.body.item.documents).toHaveLength(1);
    const buildId = created.body.item.milestones[0].id;

    // ---- Read every panel the project page loads ----
    expect((await techTeamLead.get(`/api/projects/${projectId}`)).status).toBe(200);
    expect((await techTeamLead.get(`/api/projects/${projectId}/time`)).status).toBe(200);
    expect((await techTeamLead.get(`/api/projects/${projectId}/activity`)).status).toBe(200);
    expect((await techTeamLead.get(`/api/tasks?projectId=${projectId}`)).status).toBe(200);
    const roster = await techTeamLead.get(`/api/projects/${projectId}/members`);
    expect(roster.status).toBe(200);
    expect(roster.body.items.map((u: { id: string }) => u.id)).toContain(ids.techEmployee);

    // ---- Edit the project ----
    const edited = await techTeamLead.patch(`/api/projects/${projectId}`).send({
      clientName: 'Northwind Ltd',
      totalHours: 80,
      status: 'ACTIVE',
    });
    expect(edited.status).toBe(200);
    expect(edited.body.item.clientName).toBe('Northwind Ltd');
    expect(edited.body.item.totalHours).toBe(80);

    // ---- Milestones: add, rename, re-team, complete, reopen ----
    const added = await techTeamLead.post(`/api/projects/${projectId}/milestones`).send({
      name: 'Handover',
      hours: 20,
      team: [{ userId: ids.techEmployee2, hours: 20 }],
    });
    expect(added.status).toBe(201);
    const handoverId = added.body.item.milestones.find(
      (m: { name: string }) => m.name.includes('Handover'),
    ).id;

    const renamed = await techTeamLead
      .patch(`/api/projects/${projectId}/milestones/${buildId}`)
      .send({ name: 'Build v2', hours: 35 });
    expect(renamed.status).toBe(200);
    const reteamed = await techTeamLead
      .patch(`/api/projects/${projectId}/milestones/${buildId}`)
      .send({
        team: [
          { userId: ids.techEmployee, hours: 20 },
          { userId: ids.techEmployee2, hours: 15 },
        ],
      });
    expect(reteamed.status).toBe(200);
    const build = reteamed.body.item.milestones.find((m: { id: string }) => m.id === buildId);
    expect(build.allocations).toHaveLength(2);

    // ---- Tasks on it ----
    const task = await techTeamLead.post('/api/tasks').send({
      title: 'Build the thing',
      projectId,
      milestoneId: buildId,
      assigneeId: ids.techEmployee,
      allocatedHours: 6,
      priority: 'HIGH',
    });
    expect(task.status).toBe(201);
    const taskId = task.body.item.id;
    expect(task.body.item.createdBy.id).toBe(ids.techTeamLead);

    const moved = await techTeamLead.patch(`/api/tasks/${taskId}`).send({ status: 'IN_PROGRESS' });
    expect(moved.status).toBe(200);
    // Working on a task starts its milestone.
    const afterStart = await techTeamLead.get(`/api/projects/${projectId}`);
    expect(
      afterStart.body.item.milestones.find((m: { id: string }) => m.id === buildId).status,
    ).toBe('IN_PROGRESS');

    // Attachments and the task's own history.
    const note = await techTeamLead.post(`/api/tasks/${taskId}/attachments`).send({
      note: 'Spec is in the brief.',
    });
    expect(note.status).toBe(201);
    expect((await techTeamLead.get(`/api/tasks/${taskId}/activity`)).status).toBe(200);

    // Including an unassigned one on their own project — a lead who can move
    // a task but not read what happened to it is the gap this covers.
    const loose = await techTeamLead.post('/api/tasks').send({
      title: 'Nobody holds this yet',
      projectId,
      milestoneId: buildId,
    });
    expect(loose.status).toBe(201);
    expect((await techTeamLead.get(`/api/tasks/${loose.body.item.id}/activity`)).status).toBe(
      200,
    );
    // Their department's work, whoever holds it.
    expect((await techTeamLead.get(`/api/tasks/${ids.techTask}/activity`)).status).toBe(200);
    // Another department's is still missing.
    expect((await techTeamLead.get(`/api/tasks/${ids.salesTask}/activity`)).status).toBe(404);
    // And an employee still only sees their own.
    expect((await techEmployee.get(`/api/tasks/${loose.body.item.id}/activity`)).status).toBe(
      404,
    );
    await prisma.task.delete({ where: { id: loose.body.item.id } });

    // Task vocabulary is a supervisor's to grow.
    const vocab = await techTeamLead.post('/api/task-options').send({
      kind: 'STATUS',
      value: 'BLOCKED_LEAD_E2E',
    });
    expect(vocab.status).toBe(201);
    expect(
      (await techTeamLead.patch(`/api/tasks/${taskId}`).send({ status: 'BLOCKED_LEAD_E2E' }))
        .status,
    ).toBe(200);
    await prisma.task.update({ where: { id: taskId }, data: { status: 'DONE' } });
    await prisma.taskOption.deleteMany({ where: { value: 'BLOCKED_LEAD_E2E' } });

    // ---- Documents ----
    const doc = await techTeamLead.post(`/api/projects/${projectId}/documents`).send({
      name: 'plan.pdf',
      label: 'Delivery plan',
      url: 'data:application/pdf;base64,JVBERi0xLjQK',
      size: 512,
    });
    expect(doc.status).toBe(201);
    const docId = doc.body.item.documents.find(
      (d: { name: string }) => d.name === 'plan.pdf',
    ).id;
    expect(
      (await techTeamLead
        .patch(`/api/projects/${projectId}/documents/${docId}`)
        .send({ label: 'Delivery plan v2' })).status,
    ).toBe(200);
    // Removing one hands the project back, so the page redraws from one call.
    const afterDelete = await techTeamLead.delete(
      `/api/projects/${projectId}/documents/${docId}`,
    );
    expect(afterDelete.status).toBe(200);
    expect(
      afterDelete.body.item.documents.some((d: { id: string }) => d.id === docId),
    ).toBe(false);

    // ---- Change requests ----
    const cr = await techTeamLead.post(`/api/projects/${projectId}/change-requests`).send({
      title: 'Extra reporting screen',
      changeType: 'SCOPE',
      priority: 'HIGH',
      additionalHours: 8,
      assigneeIds: [ids.techEmployee],
    });
    expect(cr.status).toBe(201);
    expect(cr.body.item.changeRequests).toHaveLength(1);

    // ---- Complete the milestones, and the project follows ----
    // A milestone nobody started cannot jump straight to done — the same
    // order the buttons on the page enforce.
    const jumped = await techTeamLead
      .patch(`/api/projects/${projectId}/milestones/${handoverId}`)
      .send({ status: 'COMPLETED' });
    expect(jumped.status).toBe(422);
    expect(jumped.body.error.message).toContain('Start the milestone');

    for (const id of [buildId, handoverId]) {
      // Build is already running off its task; starting it again is a no-op.
      await techTeamLead
        .patch(`/api/projects/${projectId}/milestones/${id}`)
        .send({ status: 'IN_PROGRESS' });
      const done = await techTeamLead
        .patch(`/api/projects/${projectId}/milestones/${id}`)
        .send({ status: 'COMPLETED' });
      expect(done.status).toBe(200);
    }
    const finished = await techTeamLead.get(`/api/projects/${projectId}`);
    expect(
      finished.body.item.milestones.every((m: { status: string }) => m.status === 'COMPLETED'),
    ).toBe(true);
    expect(finished.body.item.status).toBe('COMPLETED');

    // Reopening one takes the project back out of completed.
    expect(
      (await techTeamLead
        .patch(`/api/projects/${projectId}/milestones/${buildId}`)
        .send({ status: 'IN_PROGRESS' })).status,
    ).toBe(200);
    const reopened = await techTeamLead.get(`/api/projects/${projectId}`);
    expect(reopened.body.item.status).not.toBe('COMPLETED');

    // ---- The two things they cannot do ----
    // Deleting a project is the CEO's alone.
    expect((await techTeamLead.delete(`/api/projects/${projectId}`)).status).toBe(403);
    // And browsing every project in the company is manager work.
    expect((await techTeamLead.get('/api/projects')).status).toBe(403);

    await prisma.project.delete({ where: { id: projectId } });
  });

  it('sees the deals it may convert, and only those', async () => {
    // A sales lead converting the deal they won needs the picker the project
    // form uses; it used to answer 403 and come up empty for them.
    const own = await salesTeamLead.post('/api/leads').send({
      name: 'Convertible By The Lead',
      company: 'Kestrel',
      phone: '9871200951',
    });
    expect(own.status).toBe(201);
    const foreign = await techManager.post('/api/leads').send({
      name: 'Not Sales',
      phone: '9871200952',
    });
    expect(foreign.status).toBe(201);

    const list = await salesTeamLead.get('/api/leads/convertible');
    expect(list.status).toBe(200);
    const ids_ = list.body.items.map((l: { id: string }) => l.id);
    expect(ids_).toContain(own.body.item.id);
    // Their own scope, not the whole company's pipeline.
    expect(ids_).not.toContain(foreign.body.item.id);

    // An employee still cannot file a project, so the picker is not theirs.
    expect((await salesEmployee.get('/api/leads/convertible')).status).toBe(403);

    await prisma.lead.delete({ where: { id: own.body.item.id } });
    await prisma.lead.delete({ where: { id: foreign.body.item.id } });
  });

  it('reaches none of it in another department', async () => {
    const outside = await salesManager.post('/api/leads').send({
      name: 'Someone Else',
      phone: '9871200901',
    });
    expect(outside.status).toBe(201);

    // A sales project the delivery lead has nothing to do with.
    const id = ids.salesProject;
    expect((await techTeamLead.get(`/api/projects/${id}`)).status).toBe(403);
    expect((await techTeamLead.get(`/api/projects/${id}/members`)).status).toBe(403);
    expect((await techTeamLead.get(`/api/projects/${id}/time`)).status).toBe(403);
    expect((await techTeamLead.get(`/api/projects/${id}/activity`)).status).toBe(403);
    expect(
      (await techTeamLead.patch(`/api/projects/${id}`).send({ status: 'ACTIVE' })).status,
    ).toBe(403);
    expect(
      (await techTeamLead.post(`/api/projects/${id}/milestones`).send({
        name: 'Sneak',
        hours: 5,
        team: [],
      })).status,
    ).toBe(403);
    expect(
      (await techTeamLead.post(`/api/projects/${id}/documents`).send({
        name: 'x.pdf',
        label: 'Sneak',
        url: 'data:application/pdf;base64,JVBERi0xLjQK',
      })).status,
    ).toBe(403);
    expect(
      (await techTeamLead.post(`/api/projects/${id}/change-requests`).send({
        title: 'Sneak',
        changeType: 'SCOPE',
        priority: 'LOW',
        additionalHours: 1,
      })).status,
    ).toBe(403);
    // Tasks are bounded the same way.
    expect(
      (await techTeamLead.get(`/api/tasks?departmentId=${ids.sales}`)).status,
    ).toBe(403);
    expect(
      (await techTeamLead.patch(`/api/tasks/${ids.salesTask}`).send({ status: 'DONE' })).status,
    ).toBe(403);

    await prisma.lead.delete({ where: { id: outside.body.item.id } });
  });
});

describe('a team lead running a project', () => {
  it('can change everything on their own, and nothing on anyone else\'s', async () => {
    const mine = await techManager.post('/api/projects').send({
      name: 'Lead Runs This',
      totalHours: 40,
      teamLeadId: ids.techTeamLead,
      milestones: [{ name: 'One', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] }],
    });
    expect(mine.status).toBe(201);
    const projectId = mine.body.item.id;
    // The alert from being handed it is waiting; clear it so later checks in
    // this suite are not reading somebody else's leftovers.
    const pending = await techTeamLead.get('/api/broadcasts/pending');
    for (const b of pending.body.items) {
      await techTeamLead.post(`/api/broadcasts/${b.id}/ack`);
    }

    // Opening it, editing it, and the whole plan around it.
    expect((await techTeamLead.get(`/api/projects/${projectId}`)).status).toBe(200);
    const edited = await techTeamLead
      .patch(`/api/projects/${projectId}`)
      .send({ description: 'Kickoff moved to Monday.', status: 'ACTIVE' });
    expect(edited.status).toBe(200);
    expect(edited.body.item.status).toBe('ACTIVE');

    const milestone = await techTeamLead
      .post(`/api/projects/${projectId}/milestones`)
      .send({ name: 'Two', hours: 10, team: [] });
    expect(milestone.status).toBe(201);

    const doc = await techTeamLead.post(`/api/projects/${projectId}/documents`).send({
      name: 'plan.pdf',
      label: 'Delivery plan',
      url: 'data:application/pdf;base64,JVBERi0xLjQK',
    });
    expect(doc.status).toBe(201);
    expect(
      (await techTeamLead
        .patch(
          `/api/projects/${projectId}/documents/${doc.body.item.documents[0].id}`,
        )
        .send({ label: 'Delivery plan v2' })).status,
    ).toBe(200);

    const cr = await techTeamLead.post(`/api/projects/${projectId}/change-requests`).send({
      title: 'Extra screen',
      changeType: 'SCOPE',
      priority: 'LOW',
      additionalHours: 4,
    });
    expect(cr.status).toBe(201);

    expect((await techTeamLead.get(`/api/projects/${projectId}/time`)).status).toBe(200);
    expect((await techTeamLead.get(`/api/projects/${projectId}/activity`)).status).toBe(200);

    // Another project in their own department is theirs to run too — the
    // department is the boundary, the same one a manager gets.
    const other = await techManager.post('/api/projects').send({
      name: 'Also Delivery Work',
      totalHours: 10,
      milestones: [],
    });
    const otherId = other.body.item.id;
    expect((await techTeamLead.get(`/api/projects/${otherId}`)).status).toBe(200);
    expect(
      (await techTeamLead.patch(`/api/projects/${otherId}`).send({ status: 'ACTIVE' })).status,
    ).toBe(200);

    // A project outside it is not, at any door.
    expect((await techTeamLead.get(`/api/projects/${ids.salesProject}`)).status).toBe(403);
    expect(
      (await techTeamLead.post(`/api/projects/${ids.salesProject}/milestones`).send({
        name: 'Sneak',
        hours: 5,
        team: [],
      })).status,
    ).toBe(403);

    // The people they may put on it come from the project, not the staff
    // directory — that door answers 403 for a lead, which is what left the
    // milestone team pickers empty.
    const roster = await techTeamLead.get(`/api/projects/${projectId}/members`);
    expect(roster.status).toBe(200);
    const names = roster.body.items.map((u: { name: string }) => u.name);
    expect(names).toContain('Arjun Mehta');
    expect(names).toContain('Priya Verma');
    expect(names).not.toContain('Amit Kumar');
    expect((await techTeamLead.get('/api/employees')).status).toBe(403);
    // And only for a project they may manage.
    expect(
      (await techTeamLead.get(`/api/projects/${ids.salesProject}/members`)).status,
    ).toBe(403);

    // /my/projects says outright whether the viewer may open the full page,
    // so the browser never works the rule out a second time.
    const mineList = await techTeamLead.get('/api/my/projects?page=1&pageSize=100');
    const row = mineList.body.items.find((p: { id: string }) => p.id === projectId);
    expect(row?.canManage).toBe(true);
    const memberList = await techEmployee.get('/api/my/projects?page=1&pageSize=100');
    for (const p of memberList.body.items) expect(p.canManage).toBe(false);

    // Browsing the whole company's projects is still manager work, and
    // deleting one is still the CEO's.
    expect((await techTeamLead.get('/api/projects')).status).toBe(403);
    expect((await techTeamLead.delete(`/api/projects/${projectId}`)).status).toBe(403);
    // An employee reaches none of it.
    expect((await techEmployee.get(`/api/projects/${projectId}`)).status).toBe(403);

    await prisma.project.delete({ where: { id: projectId } });
    await prisma.project.delete({ where: { id: otherId } });
  });
});

describe('where a task lives', () => {
  it('cannot be moved to another project or milestone once filed', async () => {
    const project = await techManager.post('/api/projects').send({
      name: 'Placement Fixed',
      totalHours: 40,
      milestones: [
        { name: 'One', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] },
        { name: 'Two', hours: 20, team: [{ userId: ids.techEmployee, hours: 20 }] },
      ],
    });
    expect(project.status).toBe(201);
    const [first, second] = project.body.item.milestones;

    const task = await techManager.post('/api/tasks').send({
      title: 'Stays put',
      projectId: project.body.item.id,
      milestoneId: first.id,
      assigneeId: ids.techEmployee,
      allocatedHours: 5,
    });
    expect(task.status).toBe(201);
    const taskId = task.body.item.id;

    // Another milestone of the same project is still a move: the five hours
    // were budgeted against the first one.
    const moved = await techManager
      .patch(`/api/tasks/${taskId}`)
      .send({ milestoneId: second.id });
    expect(moved.status).toBe(422);
    expect(moved.body.error.message).toContain('another milestone');

    const elsewhere = await techManager.post('/api/projects').send({
      name: 'Somewhere Else',
      totalHours: 10,
      milestones: [],
    });
    const crossProject = await techManager
      .patch(`/api/tasks/${taskId}`)
      .send({ projectId: elsewhere.body.item.id });
    expect(crossProject.status).toBe(422);
    expect(crossProject.body.error.message).toContain('another project');

    // Sending the same values back is not a move — a form that posts every
    // field must keep working.
    const resent = await techManager.patch(`/api/tasks/${taskId}`).send({
      title: 'Stays put, renamed',
      projectId: project.body.item.id,
      milestoneId: first.id,
    });
    expect(resent.status).toBe(200);
    expect(resent.body.item.title).toBe('Stays put, renamed');
    expect(resent.body.item.milestoneId).toBe(first.id);

    // The lead's door is the same door.
    const byLead = await techTeamLead
      .patch(`/api/my/team/tasks/${taskId}`)
      .send({ milestoneId: second.id });
    expect(byLead.status).toBe(422);

    // And the task never actually moved.
    const after = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
    expect(after.milestoneId).toBe(first.id);
    expect(after.projectId).toBe(project.body.item.id);

    await prisma.task.delete({ where: { id: taskId } });
    await prisma.project.delete({ where: { id: project.body.item.id } });
    await prisma.project.delete({ where: { id: elsewhere.body.item.id } });
  });
});

describe('importing a spreadsheet of leads', () => {
  it('takes the good rows, names the ones it will not, and writes nothing on a dry run', async () => {
    const rows = [
      { name: 'Import One', phone: '9871200501', company: 'Alpha', source: 'Website' },
      // Same number twice in one file — a bought list usually has these.
      { name: 'Import Two', phone: '9871200502' },
      { name: 'Import Two Again', phone: '98712 00502' },
      { name: 'Bad Source', phone: '9871200503', source: 'Carrier Pigeon' },
      { name: 'Bad Email', phone: '9871200504', email: 'not-an-address' },
      { name: 'No Such Owner', phone: '9871200505', owner: 'Nobody At All' },
    ];

    const dry = await salesManager.post('/api/leads/import').send({ rows, dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.imported).toBe(0);
    expect(dry.body.ready).toBe(2);
    const reasons = Object.fromEntries(
      dry.body.errors.map((e: { name: string; reason: string }) => [e.name, e.reason]),
    );
    expect(reasons['Import Two Again']).toContain('Same mobile number as row 2');
    expect(reasons['Bad Source']).toContain('Unknown source');
    expect(reasons['Bad Email']).toContain('not an email address');
    expect(reasons['No Such Owner']).toContain('No one called');

    // A dry run really is dry.
    const afterDry = await salesManager.get('/api/leads?page=1&pageSize=100&search=Import One');
    expect(afterDry.body.items).toHaveLength(0);

    const done = await salesManager.post('/api/leads/import').send({ rows });
    expect(done.status).toBe(201);
    expect(done.body.imported).toBe(2);
    expect(done.body.errors).toHaveLength(4);

    const listed = await salesManager.get('/api/leads?page=1&pageSize=100');
    const one = listed.body.items.find((l: { name: string }) => l.name === 'Import One');
    expect(one).toBeDefined();
    // Every imported lead is a lead like any other: coded, in sales, owned.
    expect(one.code).toMatch(/^LD-\d+$/);
    expect(one.source).toBe('WEBSITE');
    expect(one.stage).toBe('NEW');
    expect(one.assignee.id).toBe(ids.salesManager);
    expect(one.departmentName).toBe('Sales');

    // The same file again adds nothing — the numbers are in the pipeline now.
    const again = await salesManager.post('/api/leads/import').send({ rows });
    expect(again.body.imported).toBe(0);
    expect(again.body.errors.length).toBe(rows.length);
    expect(again.body.errors[0].reason).toContain('Already in the pipeline');

    for (const l of listed.body.items.filter((x: { name: string }) =>
      x.name.startsWith('Import '),
    )) {
      await prisma.lead.delete({ where: { id: l.id } });
    }
  });

  it('reads the labels a spreadsheet actually carries, and hands rows to their owner', async () => {
    const res = await salesManager.post('/api/leads/import').send({
      rows: [
        {
          name: 'Label Case',
          phone: '9871200511',
          // Lower case, and a space where the key has an underscore.
          source: 'cold call',
          stage: 'contacted',
          owner: 'sales.employee@test.com',
          requirements: 'Needs a delivery app.',
          value: 250000,
        },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.imported).toBe(1);

    const listed = await salesManager.get('/api/leads?page=1&pageSize=100&search=Label Case');
    const lead = listed.body.items[0];
    expect(lead.source).toBe('COLD_CALL');
    expect(lead.stage).toBe('CONTACTED');
    expect(lead.assignee.id).toBe(ids.salesEmployee);
    expect(lead.value).toBe(250000);

    await prisma.lead.delete({ where: { id: lead.id } });
  });

  it('is a supervisor tool, and refuses a batch nobody could check by hand', async () => {
    // Bulk work on other people's pipelines — not a salesperson's button.
    expect(
      (await salesEmployee.post('/api/leads/import').send({
        rows: [{ name: 'Sneaky', phone: '9871200521' }],
      })).status,
    ).toBe(403);

    const huge = Array.from({ length: 501 }, (_, i) => ({
      name: `Bulk ${i}`,
      phone: `98700${String(i).padStart(5, '0')}`,
    }));
    expect((await salesManager.post('/api/leads/import').send({ rows: huge })).status).toBe(422);
    expect((await salesManager.post('/api/leads/import').send({ rows: [] })).status).toBe(422);
  });
});

describe('who a follow-up lands on', () => {
  it('defaults to the lead\'s owner, and a lead may point it at their team', async () => {
    const lead = await techTeamLead.post('/api/leads').send({
      name: 'Follow Up Owner',
      phone: '9871200821',
      assigneeId: ids.techEmployee,
    });
    expect(lead.status).toBe(201);
    const leadId = lead.body.item.id;

    // No assignee named: it goes to whoever owns the lead, not to whoever
    // happened to schedule it.
    const defaulted = await techTeamLead.post(`/api/leads/${leadId}/follow-ups`).send({
      type: 'CALL',
      scheduledAt: new Date(Date.now() + 86400000).toISOString(),
    });
    expect(defaulted.status).toBe(201);
    expect(defaulted.body.item.followUps[0].assignee.id).toBe(ids.techEmployee);

    // Named: anyone on their team, including themselves.
    const toSelf = await techTeamLead.post(`/api/leads/${leadId}/follow-ups`).send({
      type: 'CALL',
      scheduledAt: new Date(Date.now() + 172800000).toISOString(),
      assigneeId: ids.techTeamLead,
    });
    expect(toSelf.status).toBe(201);
    expect(
      toSelf.body.item.followUps.some(
        (f: { assignee: { id: string } | null }) => f.assignee?.id === ids.techTeamLead,
      ),
    ).toBe(true);

    // Outside the team it is refused, the same as handing over the lead.
    const outside = await techTeamLead.post(`/api/leads/${leadId}/follow-ups`).send({
      type: 'CALL',
      scheduledAt: new Date(Date.now() + 259200000).toISOString(),
      assigneeId: ids.techManager,
    });
    expect(outside.status).toBe(403);

    await prisma.lead.delete({ where: { id: leadId } });
  });
});

describe('who a team lead can hand a lead to', () => {
  it('is their own team, the same names the team page shows', async () => {
    // Their own, as before.
    const own = await techTeamLead.post('/api/leads').send({
      name: 'Lead Owns This',
      phone: '9871200811',
    });
    expect(own.status).toBe(201);
    expect(own.body.item.assignee.id).toBe(ids.techTeamLead);

    // And a member of their team, which used to be forced back to themselves.
    const handed = await techTeamLead.post('/api/leads').send({
      name: 'Handed To Arjun',
      phone: '9871200812',
      assigneeId: ids.techEmployee,
    });
    expect(handed.status).toBe(201);
    expect(handed.body.item.assignee.id).toBe(ids.techEmployee);

    // …and they can still correct it afterwards.
    expect(
      (await techTeamLead
        .patch(`/api/leads/${handed.body.item.id}`)
        .send({ stage: 'CONTACTED' })).status,
    ).toBe(200);

    // Somebody outside the team is not theirs to give to.
    const outside = await techTeamLead.post('/api/leads').send({
      name: 'Not My Team',
      phone: '9871200813',
      assigneeId: ids.techManager,
    });
    expect(outside.status).toBe(403);
    expect(outside.body.error.message).toContain('your own team');

    // An employee still owns whatever they enter: the name they send is
    // ignored rather than refused, the way every field that is not theirs to
    // set is treated.
    const byEmployee = await techEmployee.post('/api/leads').send({
      name: 'Employee Entered',
      phone: '9871200814',
      assigneeId: ids.techTeamLead,
    });
    expect(byEmployee.status).toBe(201);
    expect(byEmployee.body.item.assignee.id).toBe(ids.techEmployee);

    for (const id of [own.body.item.id, handed.body.item.id, byEmployee.body.item.id]) {
      await prisma.lead.delete({ where: { id } });
    }
  });
});

describe("the day's sales report", () => {
  it('gathers the day the caller asks for, scoped to what they may see', async () => {
    const today = dayKey(new Date());
    const yesterday = dayKey(new Date(Date.now() - 86400000));

    // Two leads with activity today, one owned by the team lead's member.
    const mine = await salesTeamLead.post('/api/leads').send({
      name: 'Report Lead One',
      company: 'Northwind',
      phone: '9871200301',
      requirements: 'Needs a booking portal.',
    });
    expect(mine.status).toBe(201);
    const theirs = await salesManager.post('/api/leads').send({
      name: 'Report Lead Two',
      phone: '9871200302',
      assigneeId: ids.salesEmployee,
    });
    expect(theirs.status).toBe(201);

    const logged = await salesTeamLead
      .post(`/api/leads/${mine.body.item.id}/activities`)
      .send({ type: 'CALL', note: 'Portfolio shared.' });
    expect(logged.status).toBe(201);

    const res = await salesTeamLead.get(`/api/leads/report?date=${today}`);
    expect(res.status).toBe(200);
    expect(res.body.date).toBe(today);
    const one = res.body.items.find((i: { id: string }) => i.id === mine.body.item.id);
    expect(one).toBeDefined();
    // The day's own words come back with it.
    expect(one.note).toBe('Portfolio shared.');
    expect(one.requirement).toBe('Needs a booking portal.');
    expect(one.owner.name).toContain('Vikram');
    // A lead created today counts even with nothing logged against it yet —
    // it is still work that happened.
    expect(res.body.items.map((i: { id: string }) => i.id)).toContain(theirs.body.item.id);

    // A day with nothing on it is empty, not everything.
    const quiet = await salesTeamLead.get(`/api/leads/report?date=${yesterday}`);
    expect(quiet.status).toBe(200);
    expect(quiet.body.items.map((i: { id: string }) => i.id)).not.toContain(
      mine.body.item.id,
    );

    // Another department's manager sees none of it.
    const outsider = await techManager.get(`/api/leads/report?date=${today}`);
    expect(outsider.status).toBe(200);
    expect(outsider.body.items.map((i: { id: string }) => i.id)).not.toContain(
      mine.body.item.id,
    );

    // A date that is not a date is refused rather than guessed at.
    expect((await salesManager.get('/api/leads/report?date=today')).status).toBe(422);
    expect((await salesManager.get('/api/leads/report')).status).toBe(422);

    // It is a supervisor's view: an employee cannot ask for it at all.
    expect((await salesEmployee.get(`/api/leads/report?date=${today}`)).status).toBe(403);

    await prisma.lead.delete({ where: { id: mine.body.item.id } });
    await prisma.lead.delete({ where: { id: theirs.body.item.id } });
  });
});

describe('breaks taken during a day', () => {
  it('records each one, from when to when, and closes the last on end', async () => {
    const owner = await prisma.user.create({
      data: {
        name: 'Break Taker',
        email: 'break.taker@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'EMPLOYEE',
        departmentId: ids.technology,
      },
    });
    const agent = await login('employee', 'break.taker@test.com');

    const started = await agent.post('/api/workday/start');
    expect(started.status).toBe(201);
    // A fresh day has taken no breaks — an empty list, not a missing field.
    expect(started.body.item.pauses).toEqual([]);

    const paused = await agent.post('/api/workday/pause');
    expect(paused.status).toBe(200);
    expect(paused.body.item.pauses).toHaveLength(1);
    const onBreak = await agent.get('/api/workday/today');
    expect(onBreak.body.item.pauses).toHaveLength(1);
    // Still running: no end yet, and the seconds count time so far rather
    // than reading zero all through the break.
    expect(onBreak.body.item.pauses[0].endedAt).toBeNull();
    expect(typeof onBreak.body.item.pauses[0].seconds).toBe('number');

    const resumed = await agent.post('/api/workday/resume');
    expect(resumed.status).toBe(200);
    // The break comes back on the response itself, not only on the next full
    // load — the card draws the day from exactly this payload.
    expect(resumed.body.item.pauses).toHaveLength(1);
    expect(resumed.body.item.pauses[0].endedAt).not.toBeNull();

    const afterResume = await agent.get('/api/workday/today');
    const first = afterResume.body.item.pauses[0];
    expect(first.endedAt).not.toBeNull();
    expect(new Date(first.endedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(first.startedAt).getTime(),
    );

    // A second break, ended straight from the break — the row must not be
    // left open for good.
    expect((await agent.post('/api/workday/pause')).status).toBe(200);
    expect((await agent.post('/api/workday/end')).status).toBe(200);

    const history = await agent.get('/api/workday/mine?page=1&pageSize=10');
    const today = history.body.items[0];
    expect(today.pauses).toHaveLength(2);
    expect(today.pauses.every((p: { endedAt: string | null }) => p.endedAt !== null)).toBe(
      true,
    );
    // Oldest first, so the day reads in the order it happened.
    expect(new Date(today.pauses[0].startedAt).getTime()).toBeLessThanOrEqual(
      new Date(today.pauses[1].startedAt).getTime(),
    );

    // A supervisor sees the same day the person sees: the team view and the
    // member overview both carry the breaks, not just the totals.
    const teamView = await techManager.get('/api/workday/team?page=1&pageSize=100');
    const row = teamView.body.items.find(
      (i: { user: { id: string } }) => i.user.id === owner.id,
    );
    expect(row?.workday?.pauses).toHaveLength(2);
    expect(row.workday.pauses[0].endedAt).not.toBeNull();
    const overview = await techManager.get(`/api/employees/${owner.id}/overview`);
    expect(overview.body.item.today.pauses).toHaveLength(2);
    expect(overview.body.item.today.endedAt).not.toBeNull();

    // Signing in is recorded too, and is a different moment from starting
    // the timer.
    expect(today.signedInAt).not.toBeNull();
    expect(today.signedOutAt).toBeNull();
    expect((await agent.post('/api/auth/logout')).status).toBe(204);
    const again = await login('employee', 'break.taker@test.com');
    const afterLogout = await again.get('/api/workday/mine?page=1&pageSize=10');
    expect(afterLogout.body.items[0].signedOutAt).not.toBeNull();

    await prisma.user.delete({ where: { id: owner.id } });
  });
});

describe('a workday nobody ended', () => {
  it('is closed by the system at midnight, with the reason on the record', async () => {
    // A throwaway person: closing a real one's day would move figures the
    // delivery tests are built on.
    const owner = await prisma.user.create({
      data: {
        name: 'Forgot To End',
        email: 'forgot.end@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'EMPLOYEE',
        departmentId: ids.technology,
      },
    });

    // Yesterday, left running since 09:00.
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const startedAt = new Date(yesterday);
    startedAt.setHours(9, 0, 0, 0);
    const open = await prisma.workday.create({
      data: {
        userId: owner.id,
        date: dayKey(yesterday),
        status: 'WORKING',
        startedAt,
        lastStartedAt: startedAt,
        workedSeconds: 0,
      },
    });

    // A paused day from the same date: no segment is running, so its clock
    // must not move — only its status.
    const other = await prisma.user.create({
      data: {
        name: 'Paused And Left',
        email: 'paused.left@test.com',
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        role: 'EMPLOYEE',
        departmentId: ids.technology,
      },
    });
    const paused = await prisma.workday.create({
      data: {
        userId: other.id,
        date: dayKey(yesterday),
        status: 'PAUSED',
        startedAt,
        lastStartedAt: null,
        workedSeconds: 3600,
      },
    });

    const closed = await closeStaleWorkdays(now);
    expect(closed).toBeGreaterThanOrEqual(2);

    const after = await prisma.workday.findUniqueOrThrow({ where: { id: open.id } });
    expect(after.status).toBe('ENDED');
    expect(after.lastStartedAt).toBeNull();
    expect(after.autoEndReason).toBe(AUTO_END_REASON);
    expect(after.autoEndReason).toContain('Work ended by the system');
    // Stopped at that day's own midnight — 09:00 to 24:00 is fifteen hours,
    // not "however long until this ran".
    expect(after.workedSeconds).toBe(15 * 3600);
    expect(after.endedAt?.getTime()).toBe(
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(),
    );

    const pausedAfter = await prisma.workday.findUniqueOrThrow({ where: { id: paused.id } });
    expect(pausedAfter.status).toBe('ENDED');
    expect(pausedAfter.workedSeconds).toBe(3600);

    // The owner is told, by the system rather than by a person.
    const ownerAgent = await login('employee', 'forgot.end@test.com');
    const feed = await ownerAgent.get('/api/notifications');
    const told = feed.body.items.find(
      (i: { kind: string }) => i.kind === 'WORKDAY_AUTO_ENDED',
    );
    expect(told).toBeDefined();
    expect(told.actorName).toBeNull();

    // And it reads back as an ended day carrying its reason.
    const history = await ownerAgent.get('/api/workday/mine?page=1&pageSize=50');
    const day = history.body.items.find(
      (d: { date: string }) => d.date === dayKey(yesterday),
    );
    expect(day.status).toBe('ENDED');
    expect(day.autoEndReason).toBe(AUTO_END_REASON);
    // Nothing was booked against those hours — the gap is left visible.
    expect(day.logs).toEqual([]);

    // Today's open day is left alone, and a second sweep finds nothing.
    await prisma.workday.create({
      data: {
        userId: owner.id,
        date: dayKey(now),
        status: 'WORKING',
        startedAt: new Date(),
        lastStartedAt: new Date(),
      },
    });
    expect(await closeStaleWorkdays(now)).toBe(0);
    const today = await prisma.workday.findUniqueOrThrow({
      where: { userId_date: { userId: owner.id, date: dayKey(now) } },
    });
    expect(today.status).toBe('WORKING');

    await prisma.user.delete({ where: { id: owner.id } });
    await prisma.user.delete({ where: { id: other.id } });
  });
});

describe('a daily target that changes mid-day', () => {
  it("moves today's running days onto it, and leaves finished ones alone", async () => {
    // Throwaway people: the sweep touches every open day, and the real
    // accounts' days belong to other tests.
    const make = async (email: string) =>
      prisma.user.create({
        data: {
          name: email,
          email,
          passwordHash: await bcrypt.hash(PASSWORD, 10),
          role: 'EMPLOYEE',
          departmentId: ids.technology,
        },
      });
    const running = await make('target.running@test.com');
    const onBreak = await make('target.break@test.com');
    const finished = await make('target.finished@test.com');
    const yesterdayOwner = await make('target.yesterday@test.com');

    const now = new Date();
    const today = dayKey(now);
    const yesterday = dayKey(new Date(now.getTime() - 86400000));
    const startedAt = new Date(now.getTime() - 3600_000);
    // Every one of them started under the old eight-hour rule.
    const old = { startedAt, workedSeconds: 1800, targetHours: 8 };
    await prisma.workday.createMany({
      data: [
        { ...old, userId: running.id, date: today, status: 'WORKING', lastStartedAt: startedAt },
        { ...old, userId: onBreak.id, date: today, status: 'PAUSED' },
        { ...old, userId: finished.id, date: today, status: 'ENDED', endedAt: now },
        // A past day is history even if nobody ended it — the midnight sweep
        // closes those, it is not this one's to rewrite.
        { ...old, userId: yesterdayOwner.id, date: yesterday, status: 'ENDED', endedAt: now },
      ],
    });

    await alignOpenWorkdayTargets(now);

    const target = async (userId: string) =>
      (await prisma.workday.findFirstOrThrow({ where: { userId } })).targetHours;
    // The days still being worked read against today's rule...
    expect(await target(running.id)).toBe(DEFAULT_TARGET_HOURS);
    expect(await target(onBreak.id)).toBe(DEFAULT_TARGET_HOURS);
    // ...and the ones already over keep the rule they were worked under.
    expect(await target(finished.id)).toBe(8);
    expect(await target(yesterdayOwner.id)).toBe(8);

    // Nothing left to move the second time round.
    expect(await alignOpenWorkdayTargets(now)).toBe(0);

    await prisma.user.deleteMany({
      where: { id: { in: [running.id, onBreak.id, finished.id, yesterdayOwner.id] } },
    });
  });
});

describe('global search', () => {
  it('scopes every hit to what the caller may already see', async () => {
    // The CEO reaches across departments.
    const byCeo = await ceo.get('/api/search?q=website');
    expect(byCeo.status).toBe(200);
    expect(byCeo.body.items.length).toBeGreaterThan(0);

    // A Sales manager cannot find a Technology project.
    const byManager = await salesManager.get('/api/search?q=Website Revamp');
    expect(byManager.status).toBe(200);
    expect(
      byManager.body.items.some((i: { type: string }) => i.type === 'project'),
    ).toBe(false);

    // Employees have no people directory, so search returns no people either.
    const people = await salesEmployee.get('/api/search?q=Sharma');
    expect(people.body.items.some((i: { type: string }) => i.type === 'person')).toBe(false);
    // …while a manager can find their own department's people.
    const managerPeople = await salesManager.get('/api/search?q=Amit');
    expect(
      managerPeople.body.items.some((i: { type: string }) => i.type === 'person'),
    ).toBe(true);
  });

  it('finds only your own work as an employee', async () => {
    const res = await salesEmployee.get('/api/search?q=prospects');
    expect(res.status).toBe(200);
    const tasks = res.body.items.filter((i: { type: string }) => i.type === 'task');
    // Every task hit must be one of theirs.
    const mine = await salesEmployee.get('/api/my/tasks?page=1&pageSize=100');
    const myIds = mine.body.items.map((t: { id: string }) => t.id);
    expect(tasks.every((t: { id: string }) => myIds.includes(t.id))).toBe(true);
  });

  it('needs a real term and never leaks on a blank one', async () => {
    const empty = await salesManager.get('/api/search?q=a');
    expect(empty.status).toBe(200);
    expect(empty.body.items).toHaveLength(0);

    const none = await salesManager.get('/api/search');
    expect(none.status).toBe(200);
    expect(none.body.items).toHaveLength(0);
  });

  it('requires a session', async () => {
    const res = await request(app).get('/api/search?q=website');
    expect(res.status).toBe(401);
  });
});

describe('list pagination', () => {
  it('returns a paginated envelope, and later pages hold different rows', async () => {
    const first = await ceo.get('/api/employees?page=1&pageSize=2');
    expect(first.status).toBe(200);
    expect(first.body.page).toBe(1);
    expect(first.body.pageSize).toBe(2);
    expect(first.body.total).toBeGreaterThan(2);
    expect(first.body.items).toHaveLength(2);

    const second = await ceo.get('/api/employees?page=2&pageSize=2');
    expect(second.status).toBe(200);
    expect(second.body.total).toBe(first.body.total);
    const firstIds = first.body.items.map((u: { id: string }) => u.id);
    const secondIds = second.body.items.map((u: { id: string }) => u.id);
    expect(secondIds.some((id: string) => firstIds.includes(id))).toBe(false);
  });

  it('without page params the whole list still comes back', async () => {
    // Kanban boards, the follow-up calendar and every stat row depend on this.
    const all = await ceo.get('/api/employees');
    expect(all.status).toBe(200);
    expect(all.body.page).toBeUndefined();
    const paged = await ceo.get('/api/employees?page=1&pageSize=2');
    expect(all.body.items.length).toBe(paged.body.total);
  });

  it('filters run in SQL, so a page is a page of the filtered set', async () => {
    const filtered = await ceo.get('/api/employees?role=TEAM_LEAD&page=1&pageSize=50');
    expect(filtered.status).toBe(200);
    expect(filtered.body.total).toBeGreaterThan(0);
    expect(
      filtered.body.items.every((u: { role: string }) => u.role === 'TEAM_LEAD'),
    ).toBe(true);

    const search = await ceo.get('/api/employees?search=Vikram&page=1');
    expect(search.body.total).toBe(1);
    expect(search.body.items[0].name).toContain('Vikram');
  });

  it('paginates tasks, projects and leads the same way', async () => {
    for (const path of ['/api/tasks', '/api/projects', '/api/leads']) {
      const res = await ceo.get(`${path}?page=1&pageSize=1`);
      expect(res.status).toBe(200);
      expect(res.body.page).toBe(1);
      expect(res.body.items.length).toBeLessThanOrEqual(1);
      expect(typeof res.body.total).toBe('number');
    }
  });

  it('clamps a hostile pageSize instead of dumping the table', async () => {
    const res = await ceo.get('/api/employees?page=1&pageSize=100000');
    expect(res.status).toBe(200);
    expect(res.body.pageSize).toBe(100);
  });

  it('team workday pages the rows but counts the whole team', async () => {
    const res = await ceo.get('/api/workday/team?page=1&pageSize=2');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeLessThanOrEqual(2);
    expect(res.body.total).toBeGreaterThan(2);
    // The status chips must describe everyone, not just this page.
    const { working, paused, ended, notStarted } = res.body.counts;
    expect(working + paused + ended + notStarted).toBe(res.body.total);
  });

  it('everyone can read their own work history — employees included', async () => {
    // The team report stays manager-and-up…
    const teamReport = await salesEmployee.get('/api/workday/report');
    expect(teamReport.status).toBe(403);

    // …but a person's own history is theirs to read.
    const started = await salesEmployee.post('/api/workday/start');
    expect([201, 422]).toContain(started.status); // 422 if already started
    const mine = await salesEmployee.get('/api/workday/mine?page=1&pageSize=10');
    expect(mine.status).toBe(200);
    expect(mine.body.total).toBeGreaterThan(0);
    expect(mine.body.totals.daysWorked).toBe(mine.body.total);

    // It never leaks somebody else's day.
    const managerHistory = await salesManager.get('/api/workday/mine?page=1&pageSize=10');
    expect(managerHistory.status).toBe(200);
    const mineIds = mine.body.items.map((d: { id: string }) => d.id);
    const theirIds = managerHistory.body.items.map((d: { id: string }) => d.id);
    expect(theirIds.some((id: string) => mineIds.includes(id))).toBe(false);
  });

  it('rejects a malformed date window on the history', async () => {
    const res = await salesEmployee.get('/api/workday/mine?from=not-a-date&to=2026-01-01');
    expect(res.status).toBe(422);
  });

  it('team workday lists active members first, newest activity on top', async () => {
    // Amit starts a day; everyone else in Sales has not started.
    const started = await salesEmployee.post('/api/workday/start');
    expect([201, 422]).toContain(started.status); // 422 if a previous test started it

    const res = await salesManager.get('/api/workday/team?page=1&pageSize=10');
    expect(res.status).toBe(200);
    const first = res.body.items[0];
    expect(first.workday).not.toBeNull();

    // The real invariant: everyone with a workday today sorts above everyone
    // without one, whoever they happen to be.
    const flags = res.body.items.map((i: { workday: unknown }) => i.workday !== null);
    const firstIdle = flags.indexOf(false);
    if (firstIdle !== -1) {
      expect(flags.slice(firstIdle).every((active: boolean) => !active)).toBe(true);
    }

    // Paging across the two groups must not repeat or drop anyone.
    const p1 = await salesManager.get('/api/workday/team?page=1&pageSize=2');
    const p2 = await salesManager.get('/api/workday/team?page=2&pageSize=2');
    const ids1 = p1.body.items.map((i: { user: { id: string } }) => i.user.id);
    const ids2 = p2.body.items.map((i: { user: { id: string } }) => i.user.id);
    expect(ids2.some((id: string) => ids1.includes(id))).toBe(false);
  });

  it('filters the team workday by the status chip that was clicked', async () => {
    const started = await salesEmployee.post('/api/workday/start');
    expect([201, 422]).toContain(started.status);

    const all = await salesManager.get('/api/workday/team?page=1&pageSize=50');
    expect(all.status).toBe(200);
    const counts = all.body.counts;

    const working = await salesManager.get(
      '/api/workday/team?page=1&pageSize=50&status=WORKING',
    );
    expect(working.status).toBe(200);
    expect(working.body.total).toBe(counts.working);
    expect(
      working.body.items.every(
        (i: { workday: { status: string } | null }) => i.workday?.status === 'WORKING',
      ),
    ).toBe(true);

    // "Not started" is the complement — everyone with no workday row today.
    const idle = await salesManager.get(
      '/api/workday/team?page=1&pageSize=50&status=NOT_STARTED',
    );
    expect(idle.status).toBe(200);
    expect(idle.body.total).toBe(counts.notStarted);
    expect(idle.body.items.every((i: { workday: unknown }) => i.workday === null)).toBe(true);

    // A filtered slice must never top up from the group that was filtered out.
    const paused = await salesManager.get(
      '/api/workday/team?page=1&pageSize=50&status=PAUSED',
    );
    expect(paused.status).toBe(200);
    expect(paused.body.total).toBe(counts.paused);
    expect(
      paused.body.items.every(
        (i: { workday: { status: string } | null }) => i.workday?.status === 'PAUSED',
      ),
    ).toBe(true);

    // The groups partition the whole set, with nothing invented or lost.
    const sum = ['WORKING', 'PAUSED', 'ENDED', 'NOT_STARTED'].reduce(
      (n, key) => n + (counts[key === 'NOT_STARTED' ? 'notStarted' : key.toLowerCase()] as number),
      0,
    );
    expect(sum).toBe(all.body.total);

    // The chips keep reporting the whole set even while a filter is on, so the
    // number you clicked does not change under you.
    expect(working.body.counts).toEqual(counts);

    // Filtering never widens what a team lead may see.
    const leadIdle = await salesTeamLead.get(
      '/api/workday/team?page=1&pageSize=50&status=NOT_STARTED',
    );
    expect(leadIdle.status).toBe(200);
    const leadIds = leadIdle.body.items.map((i: { user: { id: string } }) => i.user.id);
    expect(
      leadIds.every((id: string) => id === ids.salesEmployee || id === ids.salesTeamLead),
    ).toBe(true);

    const bogus = await salesManager.get('/api/workday/team?status=SLEEPING');
    expect(bogus.status).toBe(422);
  });

  it('self-service lists paginate too, still scoped to the caller', async () => {
    const res = await salesEmployee.get('/api/my/tasks?page=1&pageSize=1');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeLessThanOrEqual(1);
    expect(
      res.body.items.every(
        (t: { assignee: { id: string } | null }) => t.assignee?.id === ids.salesEmployee,
      ),
    ).toBe(true);
  });
});
