# MarioX OS

Enterprise management platform: three role-specific web portals backed by one shared API, with role- and department-scoped authorization enforced on the server and a full audit trail.

## Architecture

```
                 Shared Backend  (Express + Prisma + PostgreSQL, :4000)
                      │
        ┌─────────────┼─────────────┐
        ▼             ▼             ▼
   CEO Portal    Manager Portal  Employee Portal
   (:5176)        (:5174)         (:5175)
   /ceo/login     /manager/login  /employee/login
```

```
/apps
  /ceo-portal       React + Vite (routes under /ceo)
  /manager-portal   React + Vite (routes under /manager)
  /employee-portal  React + Vite (routes under /employee)
/backend
  /api              Express + Prisma + Zod + JWT (HTTP-only cookie)
/shared
  /types            API contracts shared by backend and portals
  /utils            Formatting helpers
  /ui               Design system, components and pages shared by all portals
```

The three portals differ only in navigation, dashboards and which shared pages they mount. Users, roles, departments, authentication, authorization, audit logs and the database are all shared.

**Roles and reporting line.** `SUPER_ADMIN` (CEO portal) → `MANAGER` (manager portal) → `TEAM_LEAD` → `EMPLOYEE` (both employee portal). A team lead is an employee with reports: they use the employee portal and see everything an employee sees, plus a read-only **My Team** view of the people reporting to them.

The chain is stored one level per role, and every link is validated against the department server-side:

| Role        | Reports to via   | Picked from                       |
| ----------- | ---------------- | --------------------------------- |
| `EMPLOYEE`  | `teamLeadId`     | `TEAM_LEAD`s of the same department |
| `TEAM_LEAD` | `managerId`      | `MANAGER`s of the same department   |

Both links are set by a manager or the CEO on the Team page — never claimed by the client. A cross-department pick is rejected with 403, and changing someone's role clears the link that no longer applies.

## Stack

- **Backend:** Node.js, Express 4, Prisma 6 (PostgreSQL), Zod validation, JWT in an HTTP-only cookie, bcrypt password hashing, express-rate-limit on login, CORS locked to the portal origins.
- **Frontend:** React 18, React Router 6, Vite 6. No UI framework — a hand-rolled "MarioX OS" design system (Inter, corporate blue `#2563EB`, white surfaces on `#F8F9FA`) shared via `shared/ui`.
- **Seed cleanup:** `npm run db:clean:projects --workspace @mariox/api` lists the demo projects the seed created and what hangs off each; add `--yes` to delete them and `--with-time-logs` to include projects that already have hours booked against them. Dry run by default.
- **Tests:** Vitest + Supertest, 186 API-level authorization and pagination tests against an isolated `mariox_test` Postgres schema (connection details are derived from `backend/api/.env`), plus 17 unit tests over the shared CSV and sales-report helpers. `npm test` runs both.

## Getting started

Prerequisites: Node 20+, PostgreSQL running on `localhost:5432` (database `marioxos` is created automatically).

```bash
npm install            # install all workspaces
npm run db:setup       # prisma db push + seed (the DB_SYNC=true equivalent)
npm run dev            # start API + all three portals
```

| App             | URL                            |
| --------------- | ------------------------------ |
| Backend API     | http://localhost:4000/api      |
| CEO portal      | http://localhost:5176/ceo      |
| Manager portal  | http://localhost:5174/manager  |
| Employee portal | http://localhost:5175/employee |

The CEO portal uses 5176 (not Vite's default 5173) because 5173 is often taken by other Vite projects on this machine.

Environment lives in `backend/api/.env` (see `.env.example`): `DB_*` credentials, `DATABASE_URL`, `JWT_SECRET`, `PORT`, `CORS_ORIGINS`, `SEED_PASSWORD`.

## Development credentials

All seeded accounts use the password `Password123!` (configurable via `SEED_PASSWORD`, development only).

| Portal   | Email                      | Who                          |
| -------- | -------------------------- | ---------------------------- |
| CEO      | ceo@example.com            | Sarah Chen (Super Admin)     |
| Manager  | sales.manager@example.com  | Rahul Sharma (Sales)         |
| Manager  | tech.manager@example.com   | Priya Verma (Technology)     |
| Manager  | hr.manager@example.com     | Sneha Iyer (HR)              |
| Employee | sales.tl@example.com       | Vikram Joshi (Sales TL)      |
| Employee | tech.tl@example.com        | Ananya Rao (Technology TL)   |
| Employee | sales.employee@example.com | Amit Kumar (Sales)           |
| Employee | tech.employee@example.com  | Arjun Mehta (Technology)     |

Team leads sign in at the **employee** portal. Amit and Neha report to Vikram, who reports to Rahul; Arjun and Karan report to Ananya, who reports to Priya.

Also seeded: Neha (Sales), Karan (Technology), Pooja & Riya (HR), the Finance/Marketing/Operations departments, and sample projects/tasks per department.

## Security model

- **Portal access is decided by the server.** Login requires the account's real role to match the portal (`/ceo` ⇢ SUPER_ADMIN, `/manager` ⇢ MANAGER, `/employee` ⇢ EMPLOYEE); mismatches get 403 and an audit entry. Every request re-loads the user from the DB, so role/department changes and deactivation apply immediately.
- **Department scoping is derived, never trusted.** Managers and employees operate on their own department only; explicitly requesting another department (query param, body field, hand-edited request) returns 403. Self-scoped data uses `/api/my/*`, where the subject is always the session user.
- **A team lead's write access is a separate, narrower door.** Leads never get
  the manager task API (`/api/tasks` stays SUPER_ADMIN|MANAGER, which would hand
  them edit and delete over the whole department). Creating, editing and
  re-staging their own people's work goes through `/api/my/team/tasks`, where
  the assignee must be the lead or one of their reports and the project must sit
  in their department. Their reach is their team's tasks plus unassigned work on
  the projects that team is on.
- **Own data vs team data are separate endpoints.** `/api/workday/mine` is a
  person's own day-by-day history (any role, including employees, with the time
  they booked against each day); `/api/workday/report` is the team roll-up and
  `/api/workday/member/:id` the entries behind one person's totals — both
  manager-and-up, scoped to a department or a lead's direct reports.
- **Vocabularies are data, not enums.** Lead sources/stages and task
  statuses/priorities are built-in constants merged with team-added values
  (`/api/leads/options`, `/api/task-options`). Supervisors — CEO, managers and
  team leads — add, rename and remove the custom ones; a rename carries every
  record across, and a value still in use cannot be removed. Built-ins have no
  row behind them, so they can never be edited or deleted.
- **Global search is scoped, not filtered.** `/api/search` runs the same scope
  rules the dedicated pages use — CEO everything, manager their department, team
  lead their team, employee only their own work (and no people directory at
  all). A hit carries a type and an id; the portal turns that into a route, and
  where a screen has no detail page the link opens the matching drawer.
- **Lists paginate and filter in SQL.** Every list endpoint accepts `?page` &
  `?pageSize` (default 10, hard-capped at 100) plus its own filters — `search`,
  `role`, `status`, `stage`, `priority`, `assigneeId`, date windows. Filtering
  happens in the database, so page 2 is page 2 *of the filtered set*. Omitting
  the page params returns the complete list unchanged, which is what the kanban
  boards, the follow-up calendar and the stat rows rely on.
- **Payloads are scoped, not just filtered in the UI.** `/api/my/projects` strips the commercial side of a project (value, change-request prices) and narrows hour allocations to the viewer — plus their reports, for a team lead. A lead's project list also covers the projects their team is assigned to, so a lead who is not personally assigned still sees the work they are accountable for.
- **Team scoping is derived too.** A team lead's reach is `teamScopeIds()` — themselves plus their active direct reports, re-read from the database on every request. A member can report to several leads (a shared resource, someone split across two squads); every one of those leads sees their whole workload. It widens reads only: a lead can *see* a team member's tasks, leads and attendance, but writing still requires owning the record, so `PATCH` on a member's lead answers 404 exactly as it would for any other employee.
- **Authorization lives in middleware:** `authenticate` → `requireRole(...)` → `resolveDepartmentScope(...)` → handler. Frontend route guards are a convenience only.
- **Elapsed time is measured against the server's clock.** `/api/workday/today` returns `serverTime` and `today` alongside the workday; the browser records the offset once and ticks from there. A laptop running twenty minutes fast would otherwise display twenty minutes of work nobody did, and one in another timezone would ask for the wrong calendar day — which is why the day travels separately rather than being derived from the instant. The workday's own totals are computed on the server regardless; only the second-by-second display is local, and now it is corrected.
- **A due date is a day, and moving one needs a reason.** Task due dates are pinned to the start of the day on write: stored with a time, the same day saved twice reads as a change — the form sends local midnight while an older row carries 08:41 — and the history fills with edits nobody made. A change that does land on a different day requires `dueDateReason`, recorded beside the change it explains; a deadline that slips without a stated reason is the one nobody can account for later. The comparison is by calendar day on both sides, so re-saving a task never interrogates its owner.
- **A task carries its own history, built from the audit trail.** `GET /api/tasks/:id/activity` replays every recorded change — what moved, who moved it, when — and computes how long the task sat in the status it just left by walking the entries forwards before reversing them for display. It is derived from `AuditLog` rather than a second history table, so it can never disagree with the record on the Audit Logs page. The route is mounted on `/api/tasks` *before* `tasksRouter`, which is manager-and-up as a whole: the person doing the work has to be able to see what happened to their own task, so the scope check lives in the route — assignee, their lead, their department's manager, the CEO. Anyone else gets the same 404 a missing task would give.
- **Project files come in two kinds.** *Original documents* are what arrived with the deal — the lead's own attachment and anything attached while working it. They are read through the lead relation, never copied: a copy would drift the moment somebody replaced the file on the lead, and there would be no telling which of the two the client actually signed. *Project documents* are what the team uploads, and each one carries a required heading saying what it is — "scan_002.pdf" names nothing, so the filename is shown second and the heading leads.
- **A project names the lead it came from.** The New Project form's client field is a lead picker, not a free-text box — typing a client is how one client becomes two records. `/api/leads/convertible` lists open, unconverted leads and is deliberately *not* department-scoped: sales wins the deal and whoever builds it delivers, so a technology manager creating the project has to be able to name a sales lead. It is limited to the roles that can create a project and carries only what the picker needs. "No lead — internal project" is an explicit choice rather than a blank that could mean either, and then the client name is typed as before.
- **A deal is won by delivering something, not by moving a card.** `PATCH /api/leads/:id { stage: 'WON' }` is refused while the lead has no project; winning happens by converting it, which creates the project and marks the lead won in one act. The client's name, contact, phone and email are copied from the lead and a `clientName` in the body is ignored — retyping a client is how one client becomes two records. `Project.leadId` is unique, so a deal cannot be converted twice and counted twice. The copies are stored rather than read through the relation, so they survive the lead being deleted.
- **One mobile number, one lead.** `Lead.phoneKey` holds the number reduced to digits, last ten when longer, so "+91 98100 11111", "098100 11111" and "9810011111" are recognised as the same person rather than three leads for the same company. A second lead on a taken number is refused with the code and company of the one that already holds it — being told "already exists" without being told *where* just moves the search to somebody else. It is enforced in the API rather than by a unique constraint: rows created before the rule may already collide, and a migration that fails to apply is a worse answer than a clear message at the door.
- **A lead's department is not a question.** Leads are sales-pipeline work by definition, so the create form does not ask: anyone inside a department files in their own, and the CEO — who belongs to none — files in the one named Sales. `departmentId` in the request body is ignored rather than obeyed, so an old client cannot file a lead elsewhere. `/api/leads/options` returns the department the caller's next lead will land in, which is what the form uses to offer owner names — one rule, used by the form and the handler alike. The owner defaults to whoever is filling the form and can be handed to anyone in that pipeline; `createdBy` is stamped once from the session and is not in any update schema.
- **Looking at someone is not the same as editing them.** Clicking a name in a listing opens a read-only overview — profile, today's timer, open and overdue tasks, projects, hours this month against last — with Edit one deliberate click further. It used to be that the only way to see a member's details was the edit form, which puts every field one stray keystroke from a change for what is usually just a look. Managers reach it through the employee directory and team leads through their own team route; both call the same builder, so a lead never sees a different version of a person than their manager does.
- **An announcement keeps ringing until it is acknowledged.** The chime repeats every four seconds while one is open and stops the moment the acknowledgement is recorded — not when the button is clicked, so a failed request keeps sounding. One chime alone is missed by anyone who stepped away, which defeats an alert meant to stop work. Browser audio needs care: a fresh `AudioContext` starts suspended, its clock does not advance while suspended (so notes scheduled from it land in the past), and browsers cap concurrent contexts. `shared/ui/src/chime.ts` holds one shared context, unlocks it on the first click anywhere in the app, and resumes before scheduling.
- **Announcements are pushed, not polled.** `/api/broadcasts/stream` is a server-sent-events channel: the moment one is sent, every online recipient is told to re-read. The event carries no payload — it only says "re-read", so the payload rules stay in one place. A 30-second poll and a re-check on tab focus stay as the fallback for a dropped stream. The connection map is in memory, which is fine for one API process; a second instance would need a shared bus, and until then the poll covers it. nginx needs `proxy_buffering off` on `/api/` or it holds the events until the response ends — which for a stream is never.
- **An announcement is not a notification.** The CEO can broadcast a message that blurs the portal and blocks it until each recipient acknowledges — one person, a role, a department or everyone. Recipients are resolved when it is sent, not looked up live: somebody who joins tomorrow should not be stopped by yesterday's "office closed at 5pm", and the read receipt has to name a fixed set of people to be worth reading. The sender is never in their own audience, and acknowledging is always about yourself — the id in the URL is the announcement, never a person.
- **Notifications are two different things, on purpose.** Stored *events* record something that happened to you (work assigned, a task moved under you, scope changed on your project) and carry a read state. Live *alerts* — a follow-up due, a deadline close, someone locked out — are derived on every read instead: a stored row would need a scheduler to create it, another to retract it when the date moves, and would be wrong in between. Deriving them means they are right by construction and disappear when the condition clears. The actor is never notified of their own action.
- **Passwords are changed by their owner, or reset down the chain.** Everyone changes their own from Profile, which proves the current password first. When someone is locked out, the login page's *Forgot password?* raises a request — no emailed reset token — that appears in the notification bell of the people already allowed to set that account's password: their team lead, their department manager, and admins. Admins are outside this flow in both directions — nothing sits above them to ask, and one admin does not own another's account, so a locked-out admin is recovered from the database directly. The same predicate (`resetScopeWhere`) decides both what the inbox shows and what a reset may touch, so an entry can never be acted on out of scope. The response to a help request is identical for a real and an unknown address, so the form cannot be used to enumerate staff emails.
- **A password change ends the other sessions.** `User.sessionsValidFrom` moves on every change or reset, and `authenticate` refuses tokens issued before it — so resetting an account actually signs out whoever was in it. The tab that performed a self-change gets a fresh cookie and stays signed in.
- **Audit logging is server-generated** (actor, IP, user agent, old/new values) for LOGIN, LOGIN_DENIED, LOGOUT, CREATE, UPDATE, DELETE, ROLE_CHANGE, DEPARTMENT_CHANGE, PASSWORD_CHANGE, PASSWORD_RESET. Values are sanitized — passwords/hashes never reach the log.
- Errors are consistent: 401 unauthenticated, 403 forbidden, 404 not found, 422 validation.

## Scripts

| Command                  | What it does                                   |
| ------------------------ | ---------------------------------------------- |
| `npm run dev`            | API + all three portals concurrently           |
| `npm run dev:api` / `dev:ceo` / `dev:manager` / `dev:employee` | Individual apps |
| `npm run db:push`        | Sync Prisma schema to Postgres                 |
| `npm run db:seed`        | Reset and seed development data                |
| `npm run test`           | API authorization test suite                   |
| `npm run typecheck`      | TypeScript across all workspaces               |
| `npm run build`          | Production builds of the three portals         |

## Phase 2 (planned, per the reference UI)

Project management (clients, codes, milestones, deadlines, progress/hours), project details screen (tabs, milestone timeline, team workload, change requests, documents, activity), task board, time log, global topbar search, notifications, photo avatars, leave status, granular permissions (`employees.read`, `projects.update`, …), reports. The schema and permission model were built to extend into these without rework.
