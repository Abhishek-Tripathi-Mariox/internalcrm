import { useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  DepartmentDto,
  Role,
  UserDto,
  UserStatus,
} from "../../../types/src/index";
import { formatDate } from "../../../utils/src/index";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Drawer } from "../components/Drawer";
import { MemberDetailDrawer } from "../components/MemberDetailDrawer";
import { MemberTimesheetDrawer } from "../components/MemberTimesheetDrawer";
import {
  PasswordResetDrawer,
  type ResetTarget,
} from "../components/PasswordResetDrawer";
import { PageHeader } from "../components/PageHeader";
import { Pagination, usePagination } from "../components/Pagination";
import { StatCard } from "../components/StatCard";
import { EmptyState, ErrorState, LoadingBlock } from "../components/States";
import { RoleChip, Tag, UserStatusChip } from "../components/chips";
import { useToast } from "../components/Toast";
import { Icon } from "../icons";

const PAGE_SIZE = 10;
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

interface MemberForm {
  name: string;
  email: string;
  phone: string;
  title: string;
  role: Role;
  departmentId: string;
  /** Only meaningful for EMPLOYEE rows — which team lead they report to. */
  teamLeadIds: string[];
  /** Only meaningful for TEAM_LEAD rows — which manager they report to. */
  managerId: string;
  status: UserStatus;
  password: string;
  joiningDate: string;
  salary: string;
  skills: string;
  notes: string;
  avatarUrl: string;
}

const emptyForm: MemberForm = {
  name: "",
  email: "",
  phone: "",
  title: "",
  role: "EMPLOYEE",
  departmentId: "",
  teamLeadIds: [],
  managerId: "",
  status: "ACTIVE",
  password: "",
  joiningDate: "",
  salary: "",
  skills: "",
  notes: "",
  avatarUrl: "",
};

interface DeptForm {
  name: string;
  headId: string;
  description: string;
}

/** Downscales a picked photo to a small center-cropped JPEG data URL. */
function processPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const SIZE = 128;
      const canvas = document.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("Canvas unavailable"));
      const side = Math.min(img.width, img.height);
      const sx = (img.width - side) / 2;
      const sy = (img.height - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, 0, 0, SIZE, SIZE);
      resolve(canvas.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read the image"));
    };
    img.src = url;
  });
}

/**
 * Team management (MarioX OS "Team" reference): stat row, department cards
 * with inline add/edit (CEO), filterable member table, and the sectioned
 * "Add New Team Member" drawer with photo upload.
 */
export function TeamPage({
  mode,
  fixedRole,
  title = "Team",
  subtitle = "Manage departments and team members.",
}: {
  mode: "ceo" | "manager";
  /** Preset role filter, e.g. MANAGER for the CEO "Managers" page. */
  fixedRole?: Role;
  title?: string;
  subtitle?: string;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const photoInput = useRef<HTMLInputElement>(null);

  const [members, setMembers] = useState<UserDto[] | null>(null);
  const [departments, setDepartments] = useState<DepartmentDto[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [deptFilter, setDeptFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [titleFilter, setTitleFilter] = useState("");
  const [skillFilter, setSkillFilter] = useState("");
  const [joinedFilter, setJoinedFilter] = useState<"" | "30" | "90">("");

  const [viewing, setViewing] = useState<string | null>(null);
  const [resetting, setResetting] = useState<ResetTarget | null>(null);
  const [sheetFor, setSheetFor] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [drawer, setDrawer] = useState<{
    open: boolean;
    editing: UserDto | null;
  }>({
    open: false,
    editing: null,
  });
  const [form, setForm] = useState<MemberForm>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<UserDto | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [deptDrawer, setDeptDrawer] = useState<{
    open: boolean;
    editing: DepartmentDto | null;
  }>({
    open: false,
    editing: null,
  });
  const [deptForm, setDeptForm] = useState<DeptForm>({
    name: "",
    headId: "",
    description: "",
  });
  const [deptFormError, setDeptFormError] = useState<string | null>(null);
  const [deptSaving, setDeptSaving] = useState(false);
  const [deletingDept, setDeletingDept] = useState<DepartmentDto | null>(null);
  const [deptDeleteBusy, setDeptDeleteBusy] = useState(false);

  const load = async () => {
    setError(null);
    try {
      const [m, d] = await Promise.all([
        api.get<{ items: UserDto[] }>(
          `/employees${fixedRole ? `?role=${fixedRole}` : ""}`,
        ),
        api.get<{ items: DepartmentDto[] }>("/departments"),
      ]);
      setMembers(m.items);
      setDepartments(d.items);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load team data.",
      );
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedRole]);

  // Global search links here with ?member=<id>; open that record, then drop
  // the param so a refresh does not reopen it.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const id = searchParams.get("member");
    if (!id || !members) return;
    const hit = members.find((x) => x.id === id);
    if (hit) openEdit(hit);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, members]);

  // Distinct designations across the loaded members.
  const titleOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members ?? []) {
      const t = (m.title ?? "").trim();
      if (t) map.set(t.toLowerCase(), t);
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b));
  }, [members]);

  // Distinct skills across the loaded members, for the skill dropdown.
  const skillOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members ?? []) {
      for (const raw of (m.skills ?? "").split(",")) {
        const s = raw.trim();
        if (s) map.set(s.toLowerCase(), s);
      }
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b));
  }, [members]);

  // Leads available for the department currently selected in the drawer.
  const teamLeadOptions = useMemo(
    () =>
      (members ?? []).filter(
        (m) =>
          m.role === "TEAM_LEAD" &&
          m.status === "ACTIVE" &&
          // In manager mode every loaded member is already department-scoped
          // by the API, so an empty form department means "my department".
          (!form.departmentId || m.department?.id === form.departmentId) &&
          m.id !== drawer.editing?.id,
      ),
    [members, form.departmentId, drawer.editing?.id],
  );

  // Managers available for the department currently selected in the drawer.
  const managerOptions = useMemo(
    () =>
      (members ?? []).filter(
        (m) =>
          m.role === "MANAGER" &&
          m.status === "ACTIVE" &&
          (!form.departmentId || m.department?.id === form.departmentId) &&
          m.id !== drawer.editing?.id,
      ),
    [members, form.departmentId, drawer.editing?.id],
  );

  const filtered = useMemo(() => {
    if (!members) return [];
    const q = search.trim().toLowerCase();
    return members.filter((m) => {
      if (deptFilter && m.department?.id !== deptFilter) return false;
      if (statusFilter && m.status !== statusFilter) return false;
      if (roleFilter && m.role !== roleFilter) return false;
      if (
        titleFilter &&
        (m.title ?? "").trim().toLowerCase() !== titleFilter.toLowerCase()
      ) {
        return false;
      }
      if (
        skillFilter &&
        !(m.skills ?? "")
          .toLowerCase()
          .split(",")
          .some((s) => s.trim() === skillFilter.toLowerCase())
      ) {
        return false;
      }
      if (joinedFilter) {
        const joined = new Date(m.joinedAt ?? m.createdAt).getTime();
        if (Date.now() - joined > Number(joinedFilter) * 24 * 60 * 60 * 1000)
          return false;
      }
      if (
        q &&
        !m.name.toLowerCase().includes(q) &&
        !m.email.toLowerCase().includes(q) &&
        !(m.title ?? "").toLowerCase().includes(q) &&
        !(m.skills ?? "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [
    members,
    search,
    deptFilter,
    statusFilter,
    roleFilter,
    titleFilter,
    skillFilter,
    joinedFilter,
  ]);

  const listPage = usePagination(
    filtered,
    PAGE_SIZE,
    `${search}|${deptFilter}|${statusFilter}|${roleFilter}|${titleFilter}|${skillFilter}|${joinedFilter}`,
  );

  const stats = useMemo(() => {
    const all = members ?? [];
    return {
      total: all.length,
      departments: departments.length,
      active: all.filter((m) => m.status === "ACTIVE").length,
      newJoiners: all.filter(
        (m) =>
          Date.now() - new Date(m.joinedAt ?? m.createdAt).getTime() <
          THIRTY_DAYS,
      ).length,
    };
  }, [members, departments]);

  // ----- Member drawer -----

  const openCreate = () => {
    setForm({
      ...emptyForm,
      role: fixedRole ?? "EMPLOYEE",
      departmentId: mode === "manager" ? (user?.department?.id ?? "") : "",
      teamLeadIds: [],
      managerId: "",
    });
    setFormError(null);
    setDrawer({ open: true, editing: null });
  };

  const openEdit = (member: UserDto) => {
    setForm({
      name: member.name,
      email: member.email,
      phone: member.phone ?? "",
      title: member.title ?? "",
      role: member.role,
      departmentId: member.department?.id ?? "",
      teamLeadIds: member.teamLeads.map((t) => t.id),
      managerId: member.manager?.id ?? "",
      status: member.status,
      password: "",
      joiningDate: member.joinedAt ? member.joinedAt.slice(0, 10) : "",
      salary: member.salary != null ? String(member.salary) : "",
      skills: member.skills ?? "",
      notes: member.notes ?? "",
      avatarUrl: member.avatarUrl ?? "",
    });
    setFormError(null);
    setDrawer({ open: true, editing: member });
  };

  const closeDrawer = () => setDrawer({ open: false, editing: null });

  const onPhotoPick = async (file: File | undefined) => {
    if (!file) return;
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setFormError("Photo must be a JPG or PNG image.");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setFormError("Photo must be smaller than 2MB.");
      return;
    }
    try {
      const dataUrl = await processPhoto(file);
      setForm((f) => ({ ...f, avatarUrl: dataUrl }));
      setFormError(null);
    } catch {
      setFormError("Could not process the photo. Try a different image.");
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const shared: Record<string, unknown> = {
        name: form.name,
        title: form.title || null,
        // Only employees report to a lead; the server clears it for any
        // other role anyway.
        teamLeadIds: form.role === "EMPLOYEE" ? form.teamLeadIds : [],
        // …and only team leads report to a manager.
        managerId: form.role === "TEAM_LEAD" ? form.managerId || null : null,
        phone: form.phone || null,
        joiningDate: form.joiningDate
          ? new Date(form.joiningDate).toISOString()
          : null,
        salary: form.salary ? parseInt(form.salary, 10) : null,
        skills: form.skills || null,
        notes: form.notes || null,
        avatarUrl: form.avatarUrl || null,
      };
      if (drawer.editing) {
        const body: Record<string, unknown> = {
          ...shared,
          status: form.status,
        };
        if (mode === "ceo") {
          body.role = form.role;
          body.departmentId = form.departmentId;
        }
        await api.patch(`/employees/${drawer.editing.id}`, body);
        toast("success", `${form.name} updated.`);
      } else {
        const body: Record<string, unknown> = {
          ...shared,
          email: form.email,
          title: form.title || undefined,
          phone: form.phone || undefined,
          joiningDate: form.joiningDate
            ? new Date(form.joiningDate).toISOString()
            : undefined,
          salary: form.salary ? parseInt(form.salary, 10) : undefined,
          skills: form.skills || undefined,
          notes: form.notes || undefined,
          avatarUrl: form.avatarUrl || undefined,
        };
        if (form.password) body.password = form.password;
        // Managers may create employees and team leads; only the CEO also
        // picks the department (a manager's is derived server-side).
        body.role = form.role;
        if (mode === "ceo" && form.role !== "SUPER_ADMIN") {
          body.departmentId = form.departmentId;
        }
        await api.post("/employees", body);
        toast("success", `${form.name} added to the team.`);
      }
      closeDrawer();
      await load();
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : "Could not save. Please try again.",
      );
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api.delete(`/employees/${deleting.id}`);
      toast("success", `${deleting.name} removed.`);
      setDeleting(null);
      await load();
    } catch (err) {
      toast("error", err instanceof ApiError ? err.message : "Delete failed.");
    } finally {
      setDeleteBusy(false);
    }
  };

  // ----- Department drawer (CEO) -----

  const openDeptCreate = () => {
    setDeptForm({ name: "", headId: "", description: "" });
    setDeptFormError(null);
    setDeptDrawer({ open: true, editing: null });
  };

  const openDeptEdit = (d: DepartmentDto) => {
    setDeptForm({
      name: d.name,
      headId: d.head?.id ?? "",
      description: d.description ?? "",
    });
    setDeptFormError(null);
    setDeptDrawer({ open: true, editing: d });
  };

  const closeDeptDrawer = () => setDeptDrawer({ open: false, editing: null });

  const submitDept = async (e: FormEvent) => {
    e.preventDefault();
    setDeptFormError(null);
    setDeptSaving(true);
    try {
      if (deptDrawer.editing) {
        await api.patch(`/departments/${deptDrawer.editing.id}`, {
          name: deptForm.name,
          description: deptForm.description || null,
          headId: deptForm.headId || null,
        });
        toast("success", `${deptForm.name} updated.`);
      } else {
        await api.post("/departments", {
          name: deptForm.name,
          description: deptForm.description || undefined,
          headId: deptForm.headId || undefined,
        });
        toast("success", `${deptForm.name} department created.`);
      }
      closeDeptDrawer();
      await load();
    } catch (err) {
      setDeptFormError(
        err instanceof ApiError
          ? err.message
          : "Could not save the department.",
      );
    } finally {
      setDeptSaving(false);
    }
  };

  const confirmDeleteDept = async () => {
    if (!deletingDept) return;
    setDeptDeleteBusy(true);
    try {
      await api.delete(`/departments/${deletingDept.id}`);
      toast("success", `${deletingDept.name} deleted.`);
      setDeletingDept(null);
      await load();
    } catch (err) {
      toast("error", err instanceof ApiError ? err.message : "Delete failed.");
    } finally {
      setDeptDeleteBusy(false);
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!members) return <LoadingBlock />;

  /**
   * What this page calls the people on it.
   *
   * One map rather than a chain of `fixedRole === …` checks scattered through
   * the markup: a fourth role would otherwise be four separate places to
   * remember, and the page would go on saying "team member" in the one that
   * was missed.
   */
  const nouns = {
    MANAGER: { plural: "managers", one: "Manager" },
    SUPER_ADMIN: { plural: "super admins", one: "Super Admin" },
    TEAM_LEAD: { plural: "team leads", one: "Team Lead" },
    EMPLOYEE: { plural: "members", one: "Team Member" },
  }[fixedRole ?? "EMPLOYEE"];
  const memberNoun = fixedRole ? nouns.plural : "members";
  const isTopRole = fixedRole === "SUPER_ADMIN";
  const isCeoTeam = mode === "ceo" && !fixedRole;
  // Managers can create departments too; edit/delete stay CEO-only.
  const canAddDept = isCeoTeam || mode === "manager";

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        actions={
          <>
            {canAddDept && (
              <button type="button" className="btn" onClick={openDeptCreate}>
                <Icon name="building" size={16} />
                Add Department
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={openCreate}
            >
              <Icon name="plus" size={16} />
              Add {fixedRole ? nouns.one : "Team Member"}
            </button>
          </>
        }
      />

      <div className="grid-cards">
        <StatCard
          label={`Total ${memberNoun}`}
          value={stats.total}
          icon="users"
          tint="blue"
        />
        {/* Departments mean nothing on this page: a super admin belongs to
            none, so neither the count nor the list below is about them. */}
        {!isTopRole && (
          <StatCard
            label="Departments"
            value={stats.departments}
            icon="building"
          />
        )}
        <StatCard
          label={`Active ${memberNoun}`}
          value={stats.active}
          icon="check"
          tint="blue"
        />
        <StatCard
          label="New joiners"
          value={stats.newJoiners}
          icon="user"
          tint="warm"
        />
      </div>

      {!isTopRole && departments.length > 0 && (
        <>
          <div className="section-head">
            <h2>Departments</h2>
          </div>
          <div className="dept-cards">
            {departments.map((d) => (
              <div
                key={d.id}
                className={`dept-card${deptFilter === d.id ? " active-dept" : ""}`}
                role="button"
                tabIndex={0}
                onClick={() => setDeptFilter(deptFilter === d.id ? "" : d.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter")
                    setDeptFilter(deptFilter === d.id ? "" : d.id);
                }}
                style={{ cursor: "pointer" }}
              >
                <div className="row spread">
                  <div className="dept-icon">
                    <Icon name="building" />
                  </div>
                  {isCeoTeam && (
                    <div className="row" style={{ gap: 0 }}>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Edit ${d.name}`}
                        title="Edit department"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDeptEdit(d);
                        }}
                      >
                        <Icon name="edit" size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Delete ${d.name}`}
                        title="Delete department"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingDept(d);
                        }}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </div>
                  )}
                </div>
                <div>
                  <div className="dept-name">{d.name}</div>
                  <div className="dept-meta">
                    {d.managerCount + d.teamLeadCount + d.employeeCount} Member
                    {d.managerCount + d.teamLeadCount + d.employeeCount === 1
                      ? ""
                      : "s"}
                    {d.head && ` · Head: ${d.head.name}`}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="table-card">
        <div className="table-toolbar">
          <div className="search-box">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder={`Search ${memberNoun}…`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={`Search ${memberNoun}`}
            />
          </div>
          {mode === "ceo" && !isTopRole && (
            <select
              className="select"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              aria-label="Filter by department"
            >
              <option value="">Department: All</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
          <select
            className="select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="">Status: All</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
          {!fixedRole && (
            <select
              className="select"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Filter by role"
            >
              <option value="">Role (All)</option>
              <option value="MANAGER">Manager</option>
              <option value="TEAM_LEAD">Team Lead</option>
              <option value="EMPLOYEE">Employee</option>
            </select>
          )}
          {titleOptions.length > 0 && (
            <select
              className="select"
              value={titleFilter}
              onChange={(e) => setTitleFilter(e.target.value)}
              aria-label="Filter by designation"
            >
              <option value="">Designation (All)</option>
              {titleOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}
          {skillOptions.length > 0 && (
            <select
              className="select"
              value={skillFilter}
              onChange={(e) => setSkillFilter(e.target.value)}
              aria-label="Filter by skill"
            >
              <option value="">Skill (All)</option>
              {skillOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
          <select
            className="select"
            value={joinedFilter}
            onChange={(e) =>
              setJoinedFilter(e.target.value as "" | "30" | "90")
            }
            aria-label="Filter by joining date"
          >
            <option value="">Joined (All)</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </select>
          {(search ||
            deptFilter ||
            statusFilter ||
            roleFilter ||
            titleFilter ||
            skillFilter ||
            joinedFilter) && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setSearch("");
                setDeptFilter("");
                setStatusFilter("");
                setRoleFilter("");
                setTitleFilter("");
                setSkillFilter("");
                setJoinedFilter("");
              }}
            >
              Clear All
            </button>
          )}
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            title={`No ${memberNoun} found`}
            message={
              members.length === 0
                ? `Nobody here yet. Add your first ${fixedRole ? nouns.one.toLowerCase() : "team member"} to get started.`
                : "No results match the current filters."
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name &amp; designation</th>
                    <th>Role</th>
                    {/* A super admin reports to nobody and sits in no
                        department — two columns of dashes say nothing. */}
                    {!isTopRole && <th>Reports to</th>}
                    {!isTopRole && <th>Department</th>}
                    <th>Joined date</th>
                    <th>Status</th>
                    <th style={{ width: 90 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {listPage.pageItems.map((m) => (
                    <tr
                      key={m.id}
                      className="clickable"
                      tabIndex={0}
                      onClick={() => setViewing(m.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setViewing(m.id);
                      }}
                    >
                      <td>
                        <div className="cell-person">
                          <Avatar name={m.name} src={m.avatarUrl} size={34} />
                          <div style={{ minWidth: 0 }}>
                            <div className="cell-main">{m.name}</div>
                            <div className="cell-sub">{m.title ?? m.email}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <RoleChip role={m.role} />
                      </td>
                      {!isTopRole && (
                      <td>
                        {/* One level up the chain: employees show their team
                            lead, leads show their manager, managers show none. */}
                        {m.teamLeads.length > 0 ? (
                          <div className="cell-person">
                            <Avatar name={m.teamLeads[0].name} size={26} />
                            <div style={{ minWidth: 0 }}>
                              <div
                                className="cell-main"
                                style={{ fontWeight: 500 }}
                              >
                                {m.teamLeads[0].name}
                                {m.teamLeads.length > 1 && (
                                  <span
                                    className="mini-chip mc-neutral"
                                    style={{ marginLeft: 6 }}
                                    title={m.teamLeads
                                      .map((t) => t.name)
                                      .join(", ")}
                                  >
                                    +{m.teamLeads.length - 1}
                                  </span>
                                )}
                              </div>
                              <div className="cell-sub">
                                {m.teamLeads.length > 1
                                  ? "Team Leads"
                                  : "Team Lead"}
                              </div>
                            </div>
                          </div>
                        ) : m.manager ? (
                          <div className="cell-person">
                            <Avatar name={m.manager.name} size={26} />
                            <div style={{ minWidth: 0 }}>
                              <div
                                className="cell-main"
                                style={{ fontWeight: 500 }}
                              >
                                {m.manager.name}
                              </div>
                              <div className="cell-sub">Manager</div>
                            </div>
                          </div>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      )}
                      {!isTopRole && (
                      <td>
                        {m.department ? (
                          <Tag>{m.department.name}</Tag>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      )}
                      <td>{formatDate(m.joinedAt ?? m.createdAt)}</td>
                      <td>
                        <UserStatusChip status={m.status} />
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div
                          className="row"
                          style={{ gap: 2, flexWrap: "nowrap" }}
                        >
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => setViewing(m.id)}
                            aria-label={`View ${m.name}`}
                            title="View details"
                          >
                            <Icon name="eye" size={17} />
                          </button>
                          {/* Day-wise record: what this person booked, day
                              by day, against each project. Not offered for a
                              super admin — they book no project hours, so the
                              sheet would open empty every time. */}
                          {!isTopRole && (
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() =>
                                setSheetFor({ id: m.id, name: m.name })
                              }
                              aria-label={`Day-wise record for ${m.name}`}
                              title="Day-wise record"
                            >
                              <Icon name="calendar" size={17} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => openEdit(m)}
                            aria-label={`Edit ${m.name}`}
                            title="Edit"
                          >
                            <Icon name="edit" size={17} />
                          </button>
                          {/* Managers unlock their own department; admins
                              unlock anyone. Never yourself — your own password
                              goes through Profile, which asks for the old one. */}
                          {m.id !== user?.id &&
                            (mode === "ceo" || m.role !== "MANAGER") && (
                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() =>
                                  setResetting({
                                    id: m.id,
                                    name: m.name,
                                    email: m.email,
                                    role: m.role,
                                  })
                                }
                                aria-label={`Reset password for ${m.name}`}
                                title="Reset password"
                              >
                                <Icon name="lock" size={17} />
                              </button>
                            )}
                          {mode === "ceo" && (
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() => setDeleting(m)}
                              aria-label={`Delete ${m.name}`}
                              title="Delete"
                            >
                              <Icon name="trash" size={17} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={listPage.page}
              pageSize={listPage.pageSize}
              total={listPage.total}
              onPage={listPage.setPage}
              noun="members"
            />
          </>
        )}
      </div>

      {/* ---- Add / edit team member (sectioned, per reference) ---- */}
      <Drawer
        open={drawer.open}
        title={
          drawer.editing
            ? `Edit ${drawer.editing.name}`
            : `Add New ${fixedRole ? nouns.one : "Team Member"}`
        }
        onClose={closeDrawer}
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={closeDrawer}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="member-form"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving
                ? "Saving…"
                : drawer.editing
                  ? "Save Changes"
                  : "Create Profile"}
            </button>
          </>
        }
      >
        <form id="member-form" onSubmit={submit}>
          {formError && (
            <div className="form-error" role="alert">
              {formError}
            </div>
          )}

          <div className="section-label">Personal Information</div>
          <div className="upload-box">
            <button
              type="button"
              className="upload-tile"
              onClick={() => photoInput.current?.click()}
              aria-label="Upload photo"
            >
              {form.avatarUrl ? (
                <img src={form.avatarUrl} alt="Selected profile" />
              ) : (
                <Icon name="camera" size={20} />
              )}
            </button>
            <div className="upload-meta">
              <div className="t1">Upload Photo</div>
              <div className="t2">JPG or PNG, max 2MB.</div>
            </div>
            <input
              ref={photoInput}
              type="file"
              accept="image/png,image/jpeg"
              style={{ display: "none" }}
              onChange={(e) => {
                onPhotoPick(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="m-name">Full Name *</label>
              <input
                id="m-name"
                className="input"
                required
                minLength={2}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="m-email">Email Address *</label>
              <input
                id="m-email"
                className="input"
                type="email"
                required
                disabled={!!drawer.editing}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="m-phone">Phone Number</label>
              <input
                id="m-phone"
                className="input"
                type="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
            {!drawer.editing && (
              <div className="field">
                <label htmlFor="m-password">Temporary Password</label>
                <input
                  id="m-password"
                  className="input"
                  type="text"
                  minLength={8}
                  placeholder="Defaults to Welcome123!"
                  value={form.password}
                  onChange={(e) =>
                    setForm({ ...form, password: e.target.value })
                  }
                />
              </div>
            )}
          </div>

          <div className="section-label">Job Details</div>
          <div className="form-grid-2">
            {/* A super admin has no department: the company is their scope,
                and a department here would be a boundary that does not apply
                to them. The server ignores one either way. */}
            {form.role === "SUPER_ADMIN" ? (
              <div className="field">
                <label>Department</label>
                <input className="input" value="Company-wide" disabled />
              </div>
            ) : (
            <div className="field">
              <label htmlFor="m-dept">Department *</label>
              {mode === "ceo" ? (
                <select
                  id="m-dept"
                  className="select"
                  required
                  value={form.departmentId}
                  onChange={(e) =>
                    setForm({ ...form, departmentId: e.target.value })
                  }
                >
                  <option value="" disabled>
                    Select Department
                  </option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="input"
                  value={user?.department?.name ?? ""}
                  disabled
                />
              )}
            </div>
            )}
            <div className="field">
              <label htmlFor="m-title">Designation *</label>
              <input
                id="m-title"
                className="input"
                required
                placeholder="e.g. Senior Developer"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </div>
          </div>
          {!fixedRole && (mode === "ceo" || !drawer.editing) && (
            <div className="field">
              <label htmlFor="m-role">Role</label>
              <select
                id="m-role"
                className="select"
                value={form.role}
                onChange={(e) =>
                  setForm({
                    ...form,
                    role: e.target.value as Role,
                    // Each role keeps only the reporting link that applies.
                    teamLeadIds:
                      e.target.value === "EMPLOYEE" ? form.teamLeadIds : [],
                    managerId:
                      e.target.value === "TEAM_LEAD" ? form.managerId : "",
                  })
                }
              >
                <option value="EMPLOYEE">Employee</option>
                <option value="TEAM_LEAD">Team Lead</option>
                {/* Only the CEO can appoint a department manager. Super
                    admins are handed out from their own page, which is the
                    only place that role is offered. */}
                {mode === "ceo" && <option value="MANAGER">Manager</option>}
              </select>
              <span className="hint">
                {form.role === "SUPER_ADMIN"
                  ? "Full access to every department, and to this directory. They belong to no department and report to nobody."
                  : "A team lead sees their own work plus the work of everyone reporting to them."}
              </span>
            </div>
          )}

          {form.role === "TEAM_LEAD" && (
            <div className="field">
              <label htmlFor="m-manager">Reports to (Manager)</label>
              <select
                id="m-manager"
                className="select"
                value={form.managerId}
                onChange={(e) =>
                  setForm({ ...form, managerId: e.target.value })
                }
                disabled={mode === "ceo" && !form.departmentId}
              >
                <option value="">No manager</option>
                {managerOptions.map((mg) => (
                  <option key={mg.id} value={mg.id}>
                    {mg.name}
                    {mg.title ? ` — ${mg.title}` : ""}
                  </option>
                ))}
              </select>
              <span className="hint">
                {mode === "ceo" && !form.departmentId
                  ? "Pick a department first."
                  : managerOptions.length === 0
                    ? "No manager in this department yet."
                    : "The department manager this lead reports to."}
              </span>
            </div>
          )}

          {form.role === "EMPLOYEE" && (
            <div className="field">
              <label>Reports to (Team Leads)</label>
              {mode === "ceo" && !form.departmentId ? (
                <span className="hint">Pick a department first.</span>
              ) : teamLeadOptions.length === 0 ? (
                <span className="hint">
                  No team lead in this department yet — create one with the Role
                  dropdown above.
                </span>
              ) : (
                <>
                  {/* Checkboxes, not a multi-select: a member can sit under
                      several leads and every one of them must be visible at a
                      glance, including when none are ticked. */}
                  <div className="lead-picker">
                    {teamLeadOptions.map((tl) => {
                      const on = form.teamLeadIds.includes(tl.id);
                      return (
                        <label key={tl.id} className={`lead-opt${on ? " on" : ""}`}>
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() =>
                              setForm({
                                ...form,
                                teamLeadIds: on
                                  ? form.teamLeadIds.filter((id) => id !== tl.id)
                                  : [...form.teamLeadIds, tl.id],
                              })
                            }
                          />
                          <span>
                            <span className="lead-opt-name">{tl.name}</span>
                            {tl.title && (
                              <span className="lead-opt-title">{tl.title}</span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  <span className="hint">
                    {form.teamLeadIds.length === 0
                      ? "No team lead — this member will not appear on any lead's dashboard."
                      : `This member's work shows up for ${form.teamLeadIds.length === 1 ? "that lead" : `all ${form.teamLeadIds.length} leads`}.`}
                  </span>
                </>
              )}
            </div>
          )}
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="m-joined">Joining Date</label>
              <input
                id="m-joined"
                className="input"
                type="date"
                value={form.joiningDate}
                onChange={(e) =>
                  setForm({ ...form, joiningDate: e.target.value })
                }
              />
            </div>
            <div className="field">
              <label htmlFor="m-status">Status</label>
              <select
                id="m-status"
                className="select"
                value={form.status}
                onChange={(e) =>
                  setForm({ ...form, status: e.target.value as UserStatus })
                }
              >
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>
          </div>

          <div className="comp-box">
            <div className="section-label" style={{ margin: "0 0 12px" }}>
              <Icon name="lock" size={13} /> Compensation
              <span className="private-badge">Private</span>
            </div>
            <div className="field">
              <label htmlFor="m-salary">Monthly Salary (₹)</label>
              <input
                id="m-salary"
                className="input"
                type="number"
                min={0}
                placeholder="0.00"
                value={form.salary}
                onChange={(e) => setForm({ ...form, salary: e.target.value })}
              />
            </div>
          </div>

          <div className="section-label">Additional Information</div>
          <div className="field">
            <label htmlFor="m-skills">Skills (Comma separated)</label>
            <input
              id="m-skills"
              className="input"
              placeholder="e.g. React, Node.js, Project Management"
              value={form.skills}
              onChange={(e) => setForm({ ...form, skills: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="m-notes">Notes</label>
            <textarea
              id="m-notes"
              className="textarea"
              rows={3}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>
        </form>
      </Drawer>

      {/* ---- Add / edit department (per reference) ---- */}
      <MemberDetailDrawer
        memberId={viewing}
        onClose={() => setViewing(null)}
        onEdit={(id) => {
          const member = members?.find((x) => x.id === id);
          setViewing(null);
          if (member) openEdit(member);
        }}
      />

      <MemberTimesheetDrawer
        member={sheetFor}
        onClose={() => setSheetFor(null)}
      />

      <PasswordResetDrawer
        target={resetting}
        onClose={() => setResetting(null)}
      />

      <Drawer
        open={deptDrawer.open}
        title={
          deptDrawer.editing
            ? `Edit ${deptDrawer.editing.name}`
            : "Add Department"
        }
        onClose={closeDeptDrawer}
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={closeDeptDrawer}
              disabled={deptSaving}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="dept-form"
              className="btn btn-primary"
              disabled={deptSaving}
            >
              {deptSaving ? "Saving…" : "Save Department"}
            </button>
          </>
        }
      >
        <form id="dept-form" onSubmit={submitDept}>
          {deptFormError && (
            <div className="form-error" role="alert">
              {deptFormError}
            </div>
          )}
          <div className="field">
            <label htmlFor="d-name">Department Name *</label>
            <input
              id="d-name"
              className="input"
              required
              minLength={2}
              placeholder="e.g. Human Resources"
              value={deptForm.name}
              onChange={(e) =>
                setDeptForm({ ...deptForm, name: e.target.value })
              }
            />
          </div>
          <div className="field">
            <label htmlFor="d-head">Department Head</label>
            <select
              id="d-head"
              className="select"
              value={deptForm.headId}
              onChange={(e) =>
                setDeptForm({ ...deptForm, headId: e.target.value })
              }
            >
              <option value="">Select an existing member</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.title ? ` — ${m.title}` : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="d-desc">Description</label>
            <textarea
              id="d-desc"
              className="textarea"
              rows={4}
              placeholder="Brief description of the department's role…"
              value={deptForm.description}
              onChange={(e) =>
                setDeptForm({ ...deptForm, description: e.target.value })
              }
            />
          </div>
        </form>
      </Drawer>

      <ConfirmDialog
        open={!!deleting}
        title={`Delete ${deleting?.name ?? ""}?`}
        message="This permanently removes the account and unassigns their work. This action cannot be undone."
        confirmLabel="Delete"
        danger
        busy={deleteBusy}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />

      <ConfirmDialog
        open={!!deletingDept}
        title={`Delete ${deletingDept?.name ?? ""}?`}
        message="Departments can only be deleted when they have no members. This action cannot be undone."
        confirmLabel="Delete"
        danger
        busy={deptDeleteBusy}
        onConfirm={confirmDeleteDept}
        onCancel={() => setDeletingDept(null)}
      />
    </>
  );
}
