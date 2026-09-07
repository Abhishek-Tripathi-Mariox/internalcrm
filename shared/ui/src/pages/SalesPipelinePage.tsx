import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
} from "react";
import { useSearchParams } from "react-router-dom";
import {
  LEAD_STAGE_ORDER,
  type DepartmentDto,
  type LeadActivityFilter,
  type LeadDto,
  type LeadOptionsDto,
  type LeadSource,
  type Priority,
  type TeamMemberDto,
  type UserDto,
} from "../../../types/src/index";
import {
  downloadCsv,
  firstName,
  formatDate,
  formatDateTime,
  formatINR,
  formatINRCompact,
  formatRelativeDateTime,
  initials,
  stampedFilename,
  toCsv,
} from "../../../utils/src/index";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { AttachmentField } from "../components/AttachmentField";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CopyButton } from "../components/CopyButton";
import { Drawer } from "../components/Drawer";
import { LeadImportDialog } from "../components/LeadImportDialog";
import { PageHeader } from "../components/PageHeader";
import { Pagination, usePagination } from "../components/Pagination";
import { SalesReportDialog } from "../components/SalesReportDialog";
import { StatCard } from "../components/StatCard";
import { EmptyState, ErrorState, LoadingBlock } from "../components/States";
import {
  LeadStageChip,
  leadStageChip,
  PriorityMiniChip,
  Tag,
} from "../components/chips";
import { useToast } from "../components/Toast";
import { Icon } from "../icons";
import { LeadDetailDrawer } from "./LeadDetailDrawer";
import { ACTIVITY_TYPE_LABEL, activitySummary } from "./LogActivityDrawer";
import { memberOptionLabel } from "../components/memberOption";
import { NewProjectDrawer } from "./NewProjectDrawer";

const ADD_OPTION = "__add__";

/** Shipped with the product — shown as plain tags, and never removable. */
const BUILT_IN_SOURCES = new Set([
  "WEBSITE",
  "REFERRAL",
  "COLD_CALL",
  "SOCIAL",
  "EVENT",
  "OTHER",
]);
const BUILT_IN_STAGES = new Set<string>(LEAD_STAGE_ORDER);

const SOURCE_LABEL: Record<LeadSource, string> = {
  WEBSITE: "Website",
  REFERRAL: "Referral",
  COLD_CALL: "Cold Call",
  SOCIAL: "Social",
  EVENT: "Event",
  OTHER: "Other",
};

function followUpOverdue(l: LeadDto): boolean {
  return (
    !!l.nextFollowUp &&
    l.stage !== "WON" &&
    l.stage !== "LOST" &&
    new Date(l.nextFollowUp).getTime() < Date.now()
  );
}

/** Where the board/list choice is remembered, per browser. */
const VIEW_KEY = "mariox.sales.view";

interface LeadForm {
  name: string;
  company: string;
  dealTitle: string;
  email: string;
  phone: string;
  link: string;
  altContact: string;
  source: string;
  stage: string;
  priority: Priority;
  value: string;
  assigneeId: string;
  departmentId: string;
  nextFollowUp: string;
  nextFollowUpTime: string;
  requirements: string;
  lostReason: string;
  notes: string;
  attachmentName: string;
  attachmentUrl: string;
}

const emptyForm: LeadForm = {
  name: "",
  company: "",
  dealTitle: "",
  email: "",
  phone: "",
  link: "",
  altContact: "",
  source: "WEBSITE",
  stage: "NEW",
  priority: "MEDIUM",
  value: "",
  assigneeId: "",
  departmentId: "",
  nextFollowUp: "",
  nextFollowUpTime: "",
  requirements: "",
  lostReason: "",
  notes: "",
  attachmentName: "",
  attachmentUrl: "",
};

function sourceLabel(source: string): string {
  return SOURCE_LABEL[source as LeadSource] ?? source;
}

/** ISO → local {date, time} for the split follow-up inputs. */
function splitLocal(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/**
 * "Last activity" buckets — the same windows the API applies in SQL
 * (?lastActivity=…), evaluated here because this page loads every lead for
 * the board and the stat row.
 */
function matchesActivity(
  lead: LeadDto,
  bucket: Exclude<LeadActivityFilter, "">,
): boolean {
  const at = lead.lastActivityAt
    ? new Date(lead.lastActivityAt).getTime()
    : null;
  if (bucket === "none") return at === null;
  if (at === null) return bucket === "stale";
  const now = new Date();
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const DAY = 86400000;
  switch (bucket) {
    case "today":
      return at >= today;
    case "week":
      return at >= today - ((new Date(today).getDay() + 6) % 7) * DAY;
    case "month":
      return at >= new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    case "stale":
      // Going cold: nothing logged in a fortnight.
      return at < now.getTime() - 14 * DAY;
  }
}

type DateRange = "" | "today" | "yesterday" | "week" | "month" | "range";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Was the lead created inside the selected range? Week starts on Monday. */
function inDateRange(
  iso: string,
  range: Exclude<DateRange, "" | "range">,
): boolean {
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (range) {
    case "today":
      return d >= today;
    case "yesterday": {
      const y = new Date(today.getTime() - 86400000);
      return d >= y && d < today;
    }
    case "week": {
      const monday = new Date(
        today.getTime() - ((today.getDay() + 6) % 7) * 86400000,
      );
      return d >= monday;
    }
    case "month":
      return (
        d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()
      );
  }
}

/**
 * Sales Overview (reference): stat row with pipeline value, search/owner/date
 * filters + a "My Leads" quick filter, Board|List toggle, and the stage
 * kanban — columns show stage chip, count and column value; cards show
 * company, priority, deal and owner.
 */
export function SalesPipelinePage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isCeo = user?.role === "SUPER_ADMIN";
  const isEmployee = user?.role === "EMPLOYEE";
  /**
   * Winning a deal creates the project, so only someone who may file one can
   * do it — managers and the CEO always, and a team lead from a department
   * that files projects.
   *
   * Asked rather than assumed: which departments those are is a server rule,
   * and the delivery-context route answers with the same permission the
   * create route applies. A button that appears is a button that works.
   */
  const [canCreateProject, setCanCreateProject] = useState(
    user?.role === "SUPER_ADMIN" || user?.role === "MANAGER",
  );
  useEffect(() => {
    if (user?.role !== "TEAM_LEAD") return;
    api
      .get("/projects/delivery-context")
      .then(() => setCanCreateProject(true))
      .catch(() => setCanCreateProject(false));
  }, [user?.role]);
  // Deleting a lead is supervisory — everyone except a plain employee.
  const canDelete = !!user && user.role !== "EMPLOYEE";
  // Managers, team leads and the CEO grow the pipeline vocabulary; employees
  // pick from it. The server enforces the same rule.
  const canManageOptions = !!user && user.role !== "EMPLOYEE";

  const [leads, setLeads] = useState<LeadDto[] | null>(null);
  const [options, setOptions] = useState<LeadOptionsDto | null>(null);
  const [departments, setDepartments] = useState<DepartmentDto[]>([]);
  const [error, setError] = useState<string | null>(null);

  /**
   * Board or list, remembered across reloads.
   *
   * Whichever one someone works in, they work in all day; snapping back to
   * the board on every refresh is a switch they never asked for. Only an
   * explicit click changes it.
   *
   * Wrapped because storage throws outright in some privacy modes, and a
   * remembered preference is not worth taking the page down for.
   */
  const [view, setView] = useState<"board" | "list">(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board";
    } catch {
      return "board";
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // Not remembering is a smaller failure than not rendering.
    }
  }, [view]);
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState("");
  const [fDate, setFDate] = useState<DateRange>("");
  const [fFrom, setFFrom] = useState("");
  const [fTo, setFTo] = useState("");
  const [myLeads, setMyLeads] = useState(false);
  const [fActivity, setFActivity] = useState<LeadActivityFilter>("");
  const [fStage, setFStage] = useState("");
  const [fSource, setFSource] = useState("");

  // The lead being converted; drives the project drawer.
  const [winning, setWinning] = useState<LeadDto | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);

  // Standalone "Pipeline Options" drawer, reachable from the Sales header —
  // the inline "+ Add …" inside the lead form stays as a shortcut.
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [newSource, setNewSource] = useState("");
  const [newStage, setNewStage] = useState("");
  const [optBusy, setOptBusy] = useState<null | "SOURCE" | "STAGE">(null);
  const [optError, setOptError] = useState<string | null>(null);
  // Inline rename of a custom value. Built-ins have no id, so they never
  // reach this state.
  const [editingOpt, setEditingOpt] = useState<{
    id: string;
    value: string;
  } | null>(null);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);

  const renameOption = async () => {
    if (!editingOpt || editingOpt.value.trim().length < 2) return;
    setOptError(null);
    setRowBusyId(editingOpt.id);
    try {
      const res = await api.patch<LeadOptionsDto>(
        `/leads/options/${editingOpt.id}`,
        {
          value: editingOpt.value.trim(),
        },
      );
      setOptions(res);
      // A rename moves every lead sitting on the old value, so re-pull them.
      await load();
      setEditingOpt(null);
      toast("success", "Renamed.");
    } catch (err) {
      setOptError(err instanceof ApiError ? err.message : "Could not rename.");
    } finally {
      setRowBusyId(null);
    }
  };

  const removeOption = async (id: string, value: string) => {
    setOptError(null);
    setRowBusyId(id);
    try {
      const res = await api.delete<LeadOptionsDto>(`/leads/options/${id}`);
      setOptions(res);
      toast("success", `"${value}" removed.`);
    } catch (err) {
      // The server refuses while leads still sit on the value, and says how many.
      setOptError(err instanceof ApiError ? err.message : "Could not remove.");
    } finally {
      setRowBusyId(null);
    }
  };

  /** Editable rows for the custom values of one kind. */
  const customRows = (kind: "SOURCE" | "STAGE") => {
    const rows = (options?.custom ?? []).filter((o) => o.kind === kind);
    if (rows.length === 0) {
      return (
        <p className="muted" style={{ fontSize: 12.5, margin: "0 0 10px" }}>
          Nothing added yet — the list above is what ships with the product.
        </p>
      );
    }
    return rows.map((o) =>
      editingOpt?.id === o.id ? (
        <div
          key={o.id}
          className="row"
          style={{ gap: 8, marginBottom: 6, flexWrap: "nowrap" }}
        >
          <input
            className="input"
            style={{ flex: 1 }}
            autoFocus
            value={editingOpt.value}
            onChange={(e) => setEditingOpt({ id: o.id, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                renameOption();
              }
              if (e.key === "Escape") setEditingOpt(null);
            }}
            aria-label={`Rename ${o.value}`}
          />
          <button
            type="button"
            className="icon-btn"
            title="Save"
            disabled={rowBusyId === o.id}
            onClick={renameOption}
          >
            <Icon name="check" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Cancel"
            onClick={() => setEditingOpt(null)}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      ) : (
        <div key={o.id} className="list-row" style={{ padding: "8px 0" }}>
          <span style={{ flex: 1, minWidth: 0 }}>
            {kind === "STAGE" ? leadStageChip(o.value).label : o.value}
          </span>
          <button
            type="button"
            className="icon-btn"
            title="Rename"
            aria-label={`Rename ${o.value}`}
            disabled={rowBusyId === o.id}
            onClick={() => setEditingOpt({ id: o.id, value: o.value })}
          >
            <Icon name="edit" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Remove"
            aria-label={`Remove ${o.value}`}
            disabled={rowBusyId === o.id}
            onClick={() => removeOption(o.id, o.value)}
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
      ),
    );
  };

  const addOption = async (kind: "SOURCE" | "STAGE", value: string) => {
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      setOptError("Give it at least two characters.");
      return;
    }
    setOptError(null);
    setOptBusy(kind);
    try {
      const res = await api.post<LeadOptionsDto>("/leads/options", {
        kind,
        value: trimmed,
      });
      setOptions(res);
      if (kind === "SOURCE") setNewSource("");
      else setNewStage("");
      toast(
        "success",
        `${kind === "SOURCE" ? "Source" : "Stage"} "${trimmed}" added.`,
      );
    } catch (err) {
      setOptError(
        err instanceof ApiError ? err.message : "Could not add the option.",
      );
    } finally {
      setOptBusy(null);
    }
  };

  const [addingOpt, setAddingOpt] = useState<null | "SOURCE" | "STAGE">(null);
  const [addOptValue, setAddOptValue] = useState("");
  const [addOptBusy, setAddOptBusy] = useState(false);

  const [lostMove, setLostMove] = useState<LeadDto | null>(null);
  const [lostReasonText, setLostReasonText] = useState("");
  const [lostBusy, setLostBusy] = useState(false);

  const confirmLostMove = async () => {
    if (!lostMove || lostReasonText.trim().length < 2) return;
    setLostBusy(true);
    try {
      const res = await api.patch<{ item: LeadDto }>(`/leads/${lostMove.id}`, {
        stage: "LOST",
        lostReason: lostReasonText.trim(),
      });
      setLeads(
        (prev) =>
          prev?.map((l) => (l.id === res.item.id ? res.item : l)) ?? null,
      );
      toast("success", `${lostMove.company ?? lostMove.name} marked as Lost.`);
      setLostMove(null);
    } catch (err) {
      toast(
        "error",
        err instanceof ApiError
          ? err.message
          : "Could not mark the lead as Lost.",
      );
    } finally {
      setLostBusy(false);
    }
  };

  const [detail, setDetail] = useState<LeadDto | null>(null);
  const [drawer, setDrawer] = useState<{
    open: boolean;
    editing: LeadDto | null;
  }>({
    open: false,
    editing: null,
  });
  const [form, setForm] = useState<LeadForm>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<LeadDto | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [optionMembers, setOptionMembers] = useState<UserDto[]>([]);

  const load = async () => {
    setError(null);
    try {
      const [res, opts] = await Promise.all([
        api.get<{ items: LeadDto[] }>("/leads"),
        api.get<LeadOptionsDto>("/leads/options"),
      ]);
      setLeads(res.items);
      setOptions(opts);
      if (isCeo) {
        const d = await api.get<{ items: DepartmentDto[] }>("/departments");
        setDepartments(d.items);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load leads.");
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Global search links here with ?lead=<id>; open that record, then drop
  // the param so a refresh does not reopen it.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const id = searchParams.get("lead");
    if (!id || !leads) return;
    const hit = leads.find((x) => x.id === id);
    if (hit) setDetail(hit);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, leads]);

  // Assignee options for the drawer (managers pick from their department,
  // the CEO after choosing one; employees always own their leads).
  // Owner candidates come from the department the server says a new lead will
  // land in — the form no longer asks, so it must not guess either.
  const optionsDept = drawer.open
    ? (drawer.editing?.departmentId ?? options?.departmentId ?? "")
    : "";
  useEffect(() => {
    if (!drawer.open || isEmployee) return;
    if (!optionsDept) {
      setOptionMembers([]);
      return;
    }
    // A team lead hands leads out inside their own team, so their names come
    // from /my/team — the staff directory is a manager's door, and asking it
    // as a lead is a 403 and an empty dropdown with only themselves in it.
    if (user?.role === "TEAM_LEAD") {
      api
        .get<{ items: TeamMemberDto[] }>("/my/team")
        .then((r) =>
          setOptionMembers([
            // Themselves first: the common case is "I took this call".
            ...(user ? [user] : []),
            ...r.items.map(
              (m) => ({ id: m.id, name: m.name, title: m.title }) as UserDto,
            ),
          ]),
        )
        .catch(() => setOptionMembers(user ? [user] : []));
      return;
    }
    api
      .get<{ items: UserDto[] }>(
        `/employees${isCeo ? `?departmentId=${optionsDept}` : ""}`,
      )
      .then((r) => setOptionMembers(r.items))
      .catch(() => setOptionMembers([]));
  }, [drawer.open, optionsDept, isCeo, isEmployee, user]);

  const owners = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of leads ?? [])
      if (l.assignee) map.set(l.assignee.id, l.assignee.name);
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [leads]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (leads ?? []).filter((l) => {
      if (myLeads && l.assignee?.id !== user?.id) return false;
      if (fActivity && !matchesActivity(l, fActivity)) return false;
      if (owner && l.assignee?.id !== owner) return false;
      if (fStage && l.stage !== fStage) return false;
      if (fSource && l.source !== fSource) return false;
      if (fDate === "range") {
        const t = new Date(l.createdAt).getTime();
        if (fFrom && t < new Date(fFrom).getTime()) return false;
        if (fTo && t >= new Date(fTo).getTime() + DAY_MS) return false;
      } else if (fDate && !inDateRange(l.createdAt, fDate)) {
        return false;
      }
      if (
        q &&
        ![
          l.name,
          l.company ?? "",
          l.dealTitle ?? "",
          l.email ?? "",
          l.assignee?.name ?? "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [
    leads,
    search,
    owner,
    fDate,
    fFrom,
    fTo,
    myLeads,
    fActivity,
    fStage,
    fSource,
    user?.id,
  ]);

  /**
   * The leads on screen, as a spreadsheet.
   *
   * `filtered`, not everything loaded: the count on the button is the count in
   * the file, so a filtered view exports what it shows rather than quietly
   * handing over the whole pipeline.
   */
  const exportLeads = () => {
    const csv = toCsv(filtered, [
      { header: "code", value: (l) => l.code ?? "" },
      { header: "name", value: (l) => l.name },
      { header: "company", value: (l) => l.company ?? "" },
      { header: "email", value: (l) => l.email ?? "" },
      // As text: a spreadsheet reads 9812345678 as a number and drops the
      // leading zero, and 91-98… becomes a subtraction.
      { header: "phone", value: (l) => (l.phone ? `${l.phone}` : "") },
      { header: "source", value: (l) => sourceLabel(l.source) },
      { header: "status", value: (l) => leadStageChip(l.stage).label },
      { header: "requirement", value: (l) => l.requirements ?? "" },
      { header: "priority", value: (l) => l.priority },
      { header: "value", value: (l) => l.value },
      { header: "owner", value: (l) => l.assignee?.name ?? "" },
      { header: "created by", value: (l) => l.createdBy?.name ?? "" },
      { header: "created", value: (l) => l.createdAt.slice(0, 10) },
      {
        header: "next follow-up",
        value: (l) => l.nextFollowUp?.slice(0, 10) ?? "",
      },
    ]);
    downloadCsv(stampedFilename("leads"), csv);
    toast("success", `Exported ${filtered.length} lead${filtered.length === 1 ? "" : "s"}.`);
  };

  // List view pages through the same filtered set the board renders.
  const listPage = usePagination(
    filtered,
    10,
    `${search}|${owner}|${fDate}|${fFrom}|${fTo}|${myLeads}|${fActivity}|${fStage}|${fSource}|${view}`,
  );

  /**
   * The cards count what is on screen, not everything that exists.
   *
   * They sit directly above the filters and the board, so a pipeline value
   * that ignored the filters would be answering a question nobody asked —
   * "filter to Neha's leads" and then reading the whole company's total is
   * how a number gets quoted in a meeting wrongly. The line under them says
   * how much of the whole set is being counted, so the total is never lost.
   */
  const stats = useMemo(() => {
    const open = filtered.filter((l) => l.stage !== "WON" && l.stage !== "LOST");
    return {
      total: filtered.length,
      newLeads: filtered.filter((l) => l.stage === "NEW").length,
      contacted: filtered.filter((l) => l.stage === "CONTACTED").length,
      qualified: filtered.filter((l) => l.stage === "QUALIFIED").length,
      openOpps: open.length,
      pipelineValue: open.reduce((s, l) => s + l.value, 0),
    };
  }, [filtered]);

  const allStages = options?.stages ?? LEAD_STAGE_ORDER;
  // Filtering by stage on a board means showing that column — leaving the
  // others in place, empty, would say the pipeline had emptied out.
  const stageList = fStage ? allStages.filter((s) => s === fStage) : allStages;
  const sourceList = options?.sources ?? Object.keys(SOURCE_LABEL);

  const byStage = useMemo(() => {
    const map = new Map<string, LeadDto[]>(stageList.map((s) => [s, []]));
    for (const l of filtered) {
      if (!map.has(l.stage)) map.set(l.stage, []);
      map.get(l.stage)!.push(l);
    }
    return map;
  }, [filtered, stageList]);

  // Managers/CEO can grow the vocabulary straight from the dropdowns.
  const saveOption = async (kind: "SOURCE" | "STAGE") => {
    const value = addOptValue.trim();
    if (value.length < 2) return;
    setAddOptBusy(true);
    try {
      const res = await api.post<LeadOptionsDto>("/leads/options", {
        kind,
        value,
      });
      setOptions(res);
      setForm((f) =>
        kind === "SOURCE" ? { ...f, source: value } : { ...f, stage: value },
      );
      toast(
        "success",
        `${kind === "SOURCE" ? "Source" : "Stage"} "${value}" added.`,
      );
      setAddingOpt(null);
      setAddOptValue("");
    } catch (err) {
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not add the option.",
      );
    } finally {
      setAddOptBusy(false);
    }
  };

  const moveLead = async (lead: LeadDto, stage: string) => {
    if (lead.stage === stage) return;
    // Moving to Lost always requires a reason first.
    if (stage === "LOST") {
      setLostMove(lead);
      setLostReasonText("");
      return;
    }
    // Won means there is a project to deliver, so the move opens the project
    // form instead of quietly changing a label. Already-converted leads (a
    // reopened one being put back) just move.
    if (stage === "WON" && !lead.project) {
      if (!canCreateProject) {
        toast(
          "error",
          "Winning a deal creates its project — ask your manager or a delivery lead to convert it.",
        );
        return;
      }
      setWinning(lead);
      return;
    }
    const previous = lead.stage;
    setLeads(
      (prev) =>
        prev?.map((l) => (l.id === lead.id ? { ...l, stage } : l)) ?? null,
    );
    try {
      await api.patch(`/leads/${lead.id}`, { stage });
      toast(
        "success",
        `${lead.company ?? lead.name} moved to ${leadStageChip(stage).label}.`,
      );
    } catch (err) {
      setLeads(
        (prev) =>
          prev?.map((l) =>
            l.id === lead.id ? { ...l, stage: previous } : l,
          ) ?? null,
      );
      toast(
        "error",
        err instanceof ApiError ? err.message : "Could not move the lead.",
      );
    }
  };

  const openCreate = () => {
    setForm({
      ...emptyForm,
      departmentId: "",
      // Whoever is filling the form owns it unless they say otherwise — the
      // usual case is "I took this call". The CEO sits outside the pipeline,
      // so theirs starts unassigned rather than pointing at someone who is
      // not in it.
      assigneeId: isCeo ? "" : (user?.id ?? ""),
    });
    setFormError(null);
    setAddingOpt(null);
    setDrawer({ open: true, editing: null });
  };

  const openEdit = (lead: LeadDto) => {
    setForm({
      name: lead.name,
      company: lead.company ?? "",
      dealTitle: lead.dealTitle ?? "",
      email: lead.email ?? "",
      phone: lead.phone ?? "",
      link: lead.link ?? "",
      altContact: lead.altContact ?? "",
      source: lead.source,
      stage: lead.stage,
      priority: lead.priority,
      value: lead.value > 0 ? String(lead.value) : "",
      assigneeId: lead.assignee?.id ?? "",
      departmentId: lead.departmentId,
      nextFollowUp: lead.nextFollowUp ? splitLocal(lead.nextFollowUp).date : "",
      nextFollowUpTime: lead.nextFollowUp
        ? splitLocal(lead.nextFollowUp).time
        : "",
      requirements: lead.requirements ?? "",
      lostReason: lead.lostReason ?? "",
      notes: lead.notes ?? "",
      attachmentName: lead.attachmentName ?? "",
      attachmentUrl: lead.attachmentUrl ?? "",
    });
    setFormError(null);
    setAddingOpt(null);
    setDrawer({ open: true, editing: lead });
  };

  const closeDrawer = () => setDrawer({ open: false, editing: null });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const nextFollowUpIso = form.nextFollowUp
        ? new Date(
            `${form.nextFollowUp}T${form.nextFollowUpTime || "09:00"}`,
          ).toISOString()
        : null;
      const shared = {
        name: form.name,
        company: form.company || null,
        dealTitle: form.dealTitle || null,
        email: form.email || null,
        phone: form.phone,
        link: form.link.trim() || null,
        altContact: form.altContact.trim() || null,
        source: form.source,
        stage: form.stage,
        priority: form.priority,
        value: parseInt(form.value, 10) || 0,
        nextFollowUp: nextFollowUpIso,
        requirements: form.requirements || null,
        lostReason: form.lostReason || null,
        notes: form.notes || null,
        attachmentName: form.attachmentName || null,
        attachmentUrl: form.attachmentUrl || null,
        assigneeId: form.assigneeId || null,
      };
      if (drawer.editing) {
        const res = await api.patch<{ item: LeadDto }>(
          `/leads/${drawer.editing.id}`,
          shared,
        );
        setLeads(
          (prev) =>
            prev?.map((l) => (l.id === res.item.id ? res.item : l)) ?? null,
        );
        toast("success", `${form.name} updated.`);
      } else {
        const res = await api.post<{ item: LeadDto }>("/leads", {
          ...shared,
          // Create takes "absent", not "null", for everything optional — the
          // shared payload above is shaped for the update route, which uses
          // null to mean "clear it".
          link: form.link.trim() || undefined,
          altContact: form.altContact.trim() || undefined,
          company: form.company || undefined,
          dealTitle: form.dealTitle || undefined,
          email: form.email || undefined,
          phone: form.phone,
          nextFollowUp: nextFollowUpIso ?? undefined,
          requirements: form.requirements || undefined,
          lostReason: form.lostReason || undefined,
          notes: form.notes || undefined,
          attachmentName: form.attachmentName || undefined,
          attachmentUrl: form.attachmentUrl || undefined,
          assigneeId: form.assigneeId || undefined,
        });
        setLeads((prev) => [res.item, ...(prev ?? [])]);
        toast("success", `Lead "${form.name}" created.`);
      }
      closeDrawer();
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : "Could not save the lead.",
      );
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api.delete(`/leads/${deleting.id}`);
      setLeads((prev) => prev?.filter((l) => l.id !== deleting.id) ?? null);
      toast("success", `${deleting.name} deleted.`);
      setDeleting(null);
      closeDrawer();
    } catch (err) {
      toast("error", err instanceof ApiError ? err.message : "Delete failed.");
    } finally {
      setDeleteBusy(false);
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!leads) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="Sales Overview"
        subtitle="Manage leads, opportunities and your sales pipeline."
        actions={
          <>
            {canManageOptions && (
              <button
                type="button"
                className="btn"
                onClick={() => setOptionsOpen(true)}
              >
                <Icon name="settings" size={16} />
                Pipeline Options
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={openCreate}
            >
              <Icon name="plus" size={16} />
              New Lead
            </button>
          </>
        }
      />

      <div
        className="grid-cards"
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}
      >
        <StatCard label="Total leads" value={stats.total} icon="users" />
        <StatCard
          label="New leads"
          value={stats.newLeads}
          icon="plus"
          tint="blue"
        />
        <StatCard label="Contacted" value={stats.contacted} icon="bell" />
        <StatCard label="Qualified" value={stats.qualified} icon="check" />
        <StatCard
          label="Open opps"
          value={stats.openOpps}
          icon="briefcase"
          tint="warm"
        />
        <StatCard
          label="Pipeline value"
          value={formatINRCompact(stats.pipelineValue)}
          icon="trending"
          tint="blue"
        />
      </div>

      {/* Only when a filter is on: the cards are counting a slice, and the
          whole-set total has to stay visible or the slice reads as the
          company's whole pipeline. */}
      {filtered.length !== (leads?.length ?? 0) && (
        <p className="cell-sub" style={{ margin: "8px 0 0" }}>
          Counting {filtered.length} of {leads?.length ?? 0} leads — the cards above
          follow the filters.
        </p>
      )}

      <div className="table-toolbar page-level">
        <div className="search-box">
          <Icon name="search" size={18} />
          <input
            type="search"
            placeholder="Search leads…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search leads"
          />
        </div>
        {!isEmployee && (
          <select
            className="select"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            aria-label="Filter by owner"
          >
            <option value="">All Owners</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        )}
        <select
          className="select"
          value={fDate}
          onChange={(e) => setFDate(e.target.value as DateRange)}
          aria-label="Filter by created date"
        >
          <option value="">Date (All)</option>
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="week">This Week</option>
          <option value="month">This Month</option>
          <option value="range">Date Range…</option>
        </select>
        {fDate === "range" && (
          <>
            <input
              className="input"
              type="date"
              style={{ width: 150 }}
              value={fFrom}
              onChange={(e) => setFFrom(e.target.value)}
              aria-label="From date"
            />
            <span className="muted">to</span>
            <input
              className="input"
              type="date"
              style={{ width: 150 }}
              value={fTo}
              onChange={(e) => setFTo(e.target.value)}
              aria-label="To date"
            />
          </>
        )}
        {/* Stage and source come from the pipeline vocabulary, so a value a
            manager added appears here without any further change. */}
        <select
          className="select"
          value={fStage}
          onChange={(e) => setFStage(e.target.value)}
          aria-label="Filter by stage"
        >
          <option value="">Stage (All)</option>
          {allStages.map((st) => (
            <option key={st} value={st}>
              {leadStageChip(st).label}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={fSource}
          onChange={(e) => setFSource(e.target.value)}
          aria-label="Filter by source"
        >
          <option value="">Source (All)</option>
          {(options?.sources ?? []).map((src) => (
            <option key={src} value={src}>
              {sourceLabel(src)}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={fActivity}
          onChange={(e) => setFActivity(e.target.value as LeadActivityFilter)}
          aria-label="Filter by last activity"
        >
          <option value="">Activity (All)</option>
          <option value="today">Active today</option>
          <option value="week">Active this week</option>
          <option value="month">Active this month</option>
          <option value="stale">No activity in 14 days</option>
          <option value="none">Never contacted</option>
        </select>
        <button
          type="button"
          className={`btn${myLeads ? " btn-primary" : ""}`}
          aria-pressed={myLeads}
          onClick={() => {
            setMyLeads((v) => !v);
            setOwner("");
          }}
        >
          <Icon name="user" size={15} /> My Leads
        </button>
        <button
          type="button"
          className="btn"
          onClick={exportLeads}
          disabled={filtered.length === 0}
          title="Download the leads below as a CSV"
        >
          <Icon name="download" size={15} /> Export
          {filtered.length > 0 && ` (${filtered.length})`}
        </button>
        {/* Bulk work on other people's pipelines, like the report — one bad
            file can bury a team, so it stays with the hierarchy. */}
        {!isEmployee && (
          <button
            type="button"
            className="btn"
            onClick={() => setImportOpen(true)}
            title="Load leads from a spreadsheet"
          >
            <Icon name="plus" size={15} /> Import
          </button>
        )}
        {/* A report across other people's work — a supervisor's view, not a
            salesperson's. Hidden rather than refused: an option that answers
            403 is worse than one that was never offered. */}
        {!isEmployee && (
          <button
            type="button"
            className="btn"
            onClick={() => setReportOpen(true)}
            title="Generate the day's sales report"
          >
            <Icon name="file" size={15} /> Report
          </button>
        )}
        {(search || owner || fDate || myLeads || fActivity || fStage || fSource) && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setSearch("");
              setOwner("");
              setFDate("");
              setFFrom("");
              setFTo("");
              setMyLeads(false);
              setFActivity("");
              setFStage("");
              setFSource("");
            }}
          >
            Clear All
          </button>
        )}
        <div
          className="view-toggle"
          style={{ marginLeft: "auto" }}
          role="tablist"
          aria-label="Pipeline view"
        >
          <button
            type="button"
            className={view === "board" ? "active" : ""}
            onClick={() => setView("board")}
          >
            <Icon name="board" size={15} /> Board
          </button>
          <button
            type="button"
            className={view === "list" ? "active" : ""}
            onClick={() => setView("list")}
          >
            <Icon name="list" size={15} /> List
          </button>
        </div>
      </div>

      {view === "board" ? (
        <div className="kanban-wrap">
          <div
            className="kanban"
            style={
              { ["--kanban-cols" as string]: stageList.length } as CSSProperties
            }
          >
            {stageList.map((stage) => {
              const items = byStage.get(stage) ?? [];
              const total = items.reduce((s, l) => s + l.value, 0);
              return (
                <div
                  key={stage}
                  className={`kanban-col${overCol === stage ? " drag-over" : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (overCol !== stage) setOverCol(stage);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setOverCol((c) => (c === stage ? null : c));
                    }
                  }}
                  onDrop={(e: DragEvent) => {
                    e.preventDefault();
                    const id = e.dataTransfer.getData("text/plain");
                    setOverCol(null);
                    setDragId(null);
                    const lead = filtered.find((l) => l.id === id);
                    if (lead) moveLead(lead, stage);
                  }}
                >
                  <div
                    className="kanban-col-head"
                    title={`Column value: ${formatINR(total)}`}
                  >
                    {leadStageChip(stage).label}
                    <span className="count">{items.length}</span>
                  </div>
                  <div className="kanban-col-body">
                    {items.length === 0 && (
                      <div className="kanban-empty">No leads</div>
                    )}
                    {items.map((l) => {
                      const lastActivityAt =
                        l.activities[0]?.createdAt ?? l.lastContactedAt;
                      const overdue = followUpOverdue(l);
                      return (
                        <div
                          key={l.id}
                          className={`kanban-card${dragId === l.id ? " dragging" : ""}`}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", l.id);
                            e.dataTransfer.effectAllowed = "move";
                            setDragId(l.id);
                          }}
                          onDragEnd={() => {
                            setDragId(null);
                            setOverCol(null);
                          }}
                          onClick={() => setDetail(l)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") setDetail(l);
                          }}
                        >
                          <div
                            className="row spread"
                            style={{ gap: 8, flexWrap: "nowrap" }}
                          >
                            <div className="kc-title">
                              {l.company ?? l.name}
                            </div>
                            <PriorityMiniChip priority={l.priority} />
                          </div>
                          <div className="cell-sub" style={{ marginTop: 2 }}>
                            {l.name}
                            {l.code && (
                              <span className="muted"> · {l.code}</span>
                            )}
                          </div>
                          <div
                            className="row spread"
                            style={{ marginTop: 10, flexWrap: "nowrap" }}
                          >
                            <strong
                              style={{
                                fontVariantNumeric: "tabular-nums",
                                fontSize: 14.5,
                              }}
                            >
                              {formatINR(l.value)}
                            </strong>
                            {l.assignee && (
                              <span
                                className="kc-assignee"
                                title={l.assignee.name}
                              >
                                <span
                                  className="avatar sm"
                                  style={{
                                    width: 24,
                                    height: 24,
                                    fontSize: 9,
                                    borderRadius: 12,
                                  }}
                                >
                                  {initials(l.assignee.name)}
                                </span>
                                <span className="txt">
                                  {firstName(l.assignee.name)}
                                </span>
                              </span>
                            )}
                          </div>
                          {(l.phone || l.email) && (
                            /* On the card too: calling and mailing is the
                               whole job here, and opening the drawer first
                               just to copy a number is a step for nothing. */
                            <div className="lead-contact">
                              {l.phone && (
                                <span title={l.phone}>
                                  <Icon name="phone" size={12} />
                                  <span className="txt">{l.phone}</span>
                                  <CopyButton
                                    value={l.phone}
                                    label="phone number"
                                    className="icon-btn xs"
                                  />
                                </span>
                              )}
                              {l.email && (
                                <span title={l.email}>
                                  <Icon name="mail" size={12} />
                                  <span className="txt">{l.email}</span>
                                  <CopyButton
                                    value={l.email}
                                    label="email"
                                    className="icon-btn xs"
                                  />
                                </span>
                              )}
                            </div>
                          )}
                          {/* The last thing anybody wrote on it. Two lines
                              at most: the card is scanned, and a five-line
                              note would push the follow-up date off it. */}
                          {l.lastNote && (
                            <div className="kc-note" title={l.lastNote.text}>
                              <Icon name="chat" size={12} />
                              <span>{l.lastNote.text}</span>
                            </div>
                          )}
                          <div className="lead-info">
                            <span>
                              {lastActivityAt
                                ? `Last activity: ${formatRelativeDateTime(lastActivityAt)}`
                                : "No activity yet"}
                            </span>
                            {l.nextFollowUp ? (
                              <span className={overdue ? "overdue-line" : ""}>
                                Next Follow-up:{" "}
                                {formatRelativeDateTime(l.nextFollowUp)}
                              </span>
                            ) : (
                              <span>No follow-up scheduled</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="table-card">
          {filtered.length === 0 ? (
            <EmptyState
              icon="trending"
              title="No leads found"
              message={
                leads.length === 0
                  ? "Create your first lead to start building the pipeline."
                  : "No leads match the current filters."
              }
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Owner</th>
                      <th>Lead</th>
                      <th>Contact</th>
                      <th>Source</th>
                      <th>Stage</th>
                      <th style={{ minWidth: 220 }}>Last note</th>
                      <th>Last log</th>
                      <th>Follow-up</th>
                      {canDelete && <th style={{ width: 60 }}>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {listPage.pageItems.map((l) => (
                      <tr
                        key={l.id}
                        className="clickable"
                        onClick={() => setDetail(l)}
                      >
                        <td>
                          {l.assignee ? (
                            <div className="cell-person">
                              <div className="avatar sm">
                                {initials(l.assignee.name)}
                              </div>
                              <span>{l.assignee.name}</span>
                            </div>
                          ) : (
                            <span className="muted">Unassigned</span>
                          )}
                        </td>
                        <td>
                          <div className="cell-main">{l.company ?? l.name}</div>
                          <div className="cell-sub">
                            {l.code ? `${l.code} · ` : ""}
                            {l.dealTitle ?? l.name}
                            {/* Value rides with the lead rather than holding a
                                column: it is read alongside the name, not
                                scanned down the page. */}
                            {l.value > 0 && ` · ${formatINR(l.value)}`}
                          </div>
                        </td>
                        <td>
                          {/* Copy sits on the value, not in a row menu: the
                              job here is to paste an address into a mail
                              client, and that should be one click. */}
                          <div className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                            <span>{l.email ?? <span className="muted">—</span>}</span>
                            {l.email && <CopyButton value={l.email} label="email" />}
                          </div>
                          {l.phone && (
                            <div className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                              <span className="cell-sub">{l.phone}</span>
                              <CopyButton value={l.phone} label="phone number" />
                            </div>
                          )}
                        </td>
                        <td>
                          <Tag>{sourceLabel(l.source)}</Tag>
                        </td>
                        <td>
                          <LeadStageChip stage={l.stage} />
                        </td>
                        <td>
                          {l.lastNote ? (
                            <div style={{ minWidth: 0 }}>
                              <div
                                className="cell-main lead-note"
                                title={l.lastNote.text}
                              >
                                {l.lastNote.text}
                              </div>
                              <div className="cell-sub">
                                {l.lastNote.userName ?? "Lead notes"}
                              </div>
                            </div>
                          ) : (
                            <span className="muted">No notes yet</span>
                          )}
                        </td>
                        <td>
                          {/* The last touchpoint of any kind — a call with no
                              note written is still contact, and the note
                              column beside this one would show nothing. */}
                          {l.activities[0] ? (
                            <div style={{ minWidth: 0 }}>
                              <div className="cell-main" style={{ fontWeight: 500 }}>
                                {ACTIVITY_TYPE_LABEL[l.activities[0].type]}
                              </div>
                              <div className="cell-sub">
                                {formatRelativeDateTime(l.activities[0].createdAt)}
                              </div>
                            </div>
                          ) : l.lastContactedAt ? (
                            <span className="cell-sub">
                              {formatRelativeDateTime(l.lastContactedAt)}
                            </span>
                          ) : (
                            <span className="muted">No activity</span>
                          )}
                        </td>
                        <td>
                          {l.nextFollowUp ? (
                            <span
                              className={`deadline-cell${followUpOverdue(l) ? " overdue" : ""}`}
                            >
                              <Icon
                                name={
                                  followUpOverdue(l) ? "warning" : "calendar"
                                }
                                size={13}
                              />
                              {formatDate(l.nextFollowUp)}
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        {canDelete && (
                          <td onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              className="icon-btn"
                              title="Delete lead"
                              aria-label={`Delete ${l.company ?? l.name}`}
                              onClick={() => setDeleting(l)}
                            >
                              <Icon name="trash" size={17} />
                            </button>
                          </td>
                        )}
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
                onPageSize={listPage.setPageSize}
                noun="leads"
              />
            </>
          )}
        </div>
      )}

      <Drawer
        open={drawer.open}
        title={drawer.editing ? "Lead Details" : "New Lead"}
        onClose={closeDrawer}
        footer={
          <>
            {drawer.editing && canDelete && (
              <button
                type="button"
                className="btn btn-danger"
                style={{ marginRight: "auto" }}
                onClick={() => setDeleting(drawer.editing)}
                disabled={saving}
              >
                Delete
              </button>
            )}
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
              form="lead-form"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? "Saving…" : drawer.editing ? "Save" : "Create Lead"}
            </button>
          </>
        }
      >
        <form id="lead-form" onSubmit={submit}>
          {formError && (
            <div className="form-error" role="alert">
              {formError}
            </div>
          )}
          {drawer.editing && (
            <div className="row spread" style={{ marginBottom: 16 }}>
              <span className="project-code">{drawer.editing.code ?? ""}</span>
            </div>
          )}
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="l-company">Company</label>
              <input
                id="l-company"
                className="input"
                placeholder="e.g. TechCorp India"
                value={form.company}
                onChange={(e) => setForm({ ...form, company: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="l-name">Contact person *</label>
              <input
                id="l-name"
                className="input"
                required
                minLength={2}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="l-deal">Deal / opportunity</label>
            <input
              id="l-deal"
              className="input"
              placeholder="e.g. Enterprise SaaS License"
              value={form.dealTitle}
              onChange={(e) => setForm({ ...form, dealTitle: e.target.value })}
            />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="l-email">Email</label>
              <input
                id="l-email"
                className="input"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="l-phone">Phone *</label>
              <input
                id="l-phone"
                className="input"
                type="tel"
                required
                minLength={5}
                placeholder="e.g. +91 98100 11111"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
              <span className="hint">
                One mobile, one lead — this is the number that has to be unique.
              </span>
            </div>
          </div>

          <div className="field">
            <label htmlFor="l-link">Link (optional)</label>
            <input
              id="l-link"
              className="input"
              type="url"
              placeholder="https://… their site, a shared doc, a profile"
              value={form.link}
              onChange={(e) => setForm({ ...form, link: e.target.value })}
            />
          </div>

          <div className="field">
            <label htmlFor="l-alt">Alternate contact (optional)</label>
            <input
              id="l-alt"
              className="input"
              maxLength={200}
              placeholder="e.g. Priya (assistant) · 98765 43210 · priya@vertex.in"
              value={form.altContact}
              onChange={(e) => setForm({ ...form, altContact: e.target.value })}
            />
            <span className="hint">
              {/* One box, because what people have varies — a name and a
                  number, a second email, a landline with an extension. And it
                  is not a second lead: the rule above is about the primary
                  number only. */}
              Another way through to the same deal. Not a second lead.
            </span>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="l-source">Source</label>
              <select
                id="l-source"
                className="select"
                value={form.source}
                onChange={(e) => {
                  if (e.target.value === ADD_OPTION) {
                    setAddingOpt("SOURCE");
                    setAddOptValue("");
                    return;
                  }
                  setForm({ ...form, source: e.target.value });
                }}
              >
                {sourceList.map((s) => (
                  <option key={s} value={s}>
                    {sourceLabel(s)}
                  </option>
                ))}
                {canManageOptions && (
                  <option value={ADD_OPTION}>+ Add source…</option>
                )}
              </select>
              {addingOpt === "SOURCE" && (
                <div className="row" style={{ marginTop: 8 }}>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    autoFocus
                    placeholder="New source name"
                    value={addOptValue}
                    onChange={(e) => setAddOptValue(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={addOptBusy || addOptValue.trim().length < 2}
                    onClick={() => saveOption("SOURCE")}
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Cancel"
                    onClick={() => setAddingOpt(null)}
                  >
                    <Icon name="close" size={15} />
                  </button>
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="l-value">Deal value (₹)</label>
              <input
                id="l-value"
                className="input"
                type="number"
                min={0}
                placeholder="e.g. 450000"
                value={form.value}
                onChange={(e) => setForm({ ...form, value: e.target.value })}
              />
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="l-stage">Stage</label>
              <select
                id="l-stage"
                className="select"
                value={form.stage}
                onChange={(e) => {
                  if (e.target.value === ADD_OPTION) {
                    setAddingOpt("STAGE");
                    setAddOptValue("");
                    return;
                  }
                  setForm({ ...form, stage: e.target.value });
                }}
              >
                {allStages
                  // Winning happens by converting, so it is not one of the
                  // values this form can save. Editing an already-won lead
                  // keeps showing it.
                  .filter((s) => s !== "WON" || drawer.editing?.stage === "WON")
                  .map((s) => (
                  <option key={s} value={s}>
                    {leadStageChip(s).label}
                  </option>
                ))}
                {canManageOptions && (
                  <option value={ADD_OPTION}>+ Add stage…</option>
                )}
              </select>
              {form.stage === "LOST" && (
                <div style={{ marginTop: 8 }}>
                  <textarea
                    className="textarea"
                    rows={2}
                    required
                    placeholder="Lost reason (required) — why was this lead lost?"
                    value={form.lostReason}
                    onChange={(e) =>
                      setForm({ ...form, lostReason: e.target.value })
                    }
                  />
                </div>
              )}
              {addingOpt === "STAGE" && (
                <div className="row" style={{ marginTop: 8 }}>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    autoFocus
                    placeholder="New stage name"
                    value={addOptValue}
                    onChange={(e) => setAddOptValue(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={addOptBusy || addOptValue.trim().length < 2}
                    onClick={() => saveOption("STAGE")}
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Cancel"
                    onClick={() => setAddingOpt(null)}
                  >
                    <Icon name="close" size={15} />
                  </button>
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="l-priority">Priority</label>
              <select
                id="l-priority"
                className="select"
                value={form.priority}
                onChange={(e) =>
                  setForm({ ...form, priority: e.target.value as Priority })
                }
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="l-owner">Owner</label>
              {isEmployee ? (
                <input className="input" value={user?.name ?? ""} disabled />
              ) : (
                <select
                  id="l-owner"
                  className="select"
                  value={form.assigneeId}
                  onChange={(e) =>
                    setForm({ ...form, assigneeId: e.target.value })
                  }
                >
                  <option value="">Unassigned</option>
                  {optionMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {memberOptionLabel(m)}
                    </option>
                  ))}
                </select>
              )}
              <span className="hint">
                Defaults to you. Hand it to anyone in the pipeline.
              </span>
            </div>
            {/* Ownership can change hands; who brought the lead in cannot. */}
            <div className="field">
              <label htmlFor="l-creator">Created by</label>
              <input
                id="l-creator"
                className="input"
                value={
                  drawer.editing
                    ? (drawer.editing.createdBy?.name ?? "—")
                    : (user?.name ?? "")
                }
                disabled
              />
              <span className="hint">Recorded once and never changes.</span>
            </div>
            <div className="form-grid-2" style={{ gap: "0 10px" }}>
              <div className="field">
                <label htmlFor="l-next">Next follow-up date</label>
                <input
                  id="l-next"
                  className="input"
                  type="date"
                  value={form.nextFollowUp}
                  onChange={(e) =>
                    setForm({ ...form, nextFollowUp: e.target.value })
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="l-next-time">Time</label>
                <input
                  id="l-next-time"
                  className="input"
                  type="time"
                  value={form.nextFollowUpTime}
                  onChange={(e) =>
                    setForm({ ...form, nextFollowUpTime: e.target.value })
                  }
                  disabled={!form.nextFollowUp}
                />
              </div>
            </div>
          </div>
          <div className="field">
            <label htmlFor="l-req">Requirements</label>
            <textarea
              id="l-req"
              className="textarea"
              rows={3}
              placeholder="What does this lead need? e.g. 50-seat license, on-prem deployment…"
              value={form.requirements}
              onChange={(e) =>
                setForm({ ...form, requirements: e.target.value })
              }
            />
          </div>
          <div className="field">
            <label htmlFor="l-notes">Notes</label>
            <textarea
              id="l-notes"
              className="textarea"
              rows={3}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>
          <AttachmentField
            name={form.attachmentName}
            url={form.attachmentUrl}
            onChange={(name, url) =>
              setForm({ ...form, attachmentName: name, attachmentUrl: url })
            }
            hint="Doc, PDF, mail, image — any type, max 10 MB"
          />

          {drawer.editing && drawer.editing.activities.length > 0 && (
            <>
              <div className="divider" />
              <h3 className="drawer-section-title">Timeline</h3>
              {drawer.editing.activities.map((a) => {
                const summary = activitySummary(a);
                return (
                  <div
                    key={a.id}
                    className="list-row"
                    style={{ alignItems: "flex-start" }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: summary ? 600 : 400,
                        }}
                      >
                        {summary ?? a.note}
                      </div>
                      {summary && a.note && (
                        <div className="muted" style={{ fontSize: 12.5 }}>
                          {a.note}
                        </div>
                      )}
                      <div className="cell-sub">
                        {a.userName} · {formatDateTime(a.createdAt)}
                      </div>
                      {a.attachmentUrl && (
                        <a
                          href={a.attachmentUrl}
                          download={a.attachmentName ?? "attachment"}
                          style={{
                            fontSize: 12,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            marginTop: 3,
                          }}
                        >
                          <Icon name="inbox" size={13} />{" "}
                          {a.attachmentName ?? "Attachment"}
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </form>
      </Drawer>

      {/* ---- Pipeline options (sources & stages) ---- */}
      <Drawer
        open={optionsOpen}
        title="Pipeline Options"
        onClose={() => setOptionsOpen(false)}
        footer={
          <button
            type="button"
            className="btn"
            onClick={() => setOptionsOpen(false)}
          >
            Close
          </button>
        }
      >
        <p className="muted" style={{ margin: "0 0 16px", fontSize: 13.5 }}>
          Add the sources and stages your team actually uses. Built-in ones ship
          with the product and stay; anything you add here shows up in every
          lead form and on the board straight away.
        </p>
        {optError && (
          <div className="form-error" role="alert">
            {optError}
          </div>
        )}

        <div className="section-label">Sources</div>
        <span className="hint" style={{ marginBottom: 6 }}>
          Built-in — always available:
        </span>
        <div
          className="row"
          style={{ gap: 6, flexWrap: "wrap", marginBottom: 12 }}
        >
          {sourceList
            .filter((sv) => BUILT_IN_SOURCES.has(sv))
            .map((sv) => (
              <span key={sv} className="tag">
                {sourceLabel(sv)}
              </span>
            ))}
        </div>
        <span className="hint" style={{ marginBottom: 6 }}>
          Added by your team — rename or remove:
        </span>
        {customRows("SOURCE")}
        <div
          className="row"
          style={{ gap: 8, flexWrap: "nowrap", marginBottom: 20 }}
        >
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="e.g. Partner Referral"
            value={newSource}
            onChange={(e) => setNewSource(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addOption("SOURCE", newSource);
              }
            }}
            aria-label="New source"
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={optBusy !== null || newSource.trim().length < 2}
            onClick={() => addOption("SOURCE", newSource)}
          >
            {optBusy === "SOURCE" ? "Adding…" : "Add Source"}
          </button>
        </div>

        <div className="divider" />

        <div className="section-label">Stages</div>
        <span className="hint" style={{ marginBottom: 6 }}>
          Built-in — always available:
        </span>
        <div
          className="row"
          style={{ gap: 6, flexWrap: "wrap", marginBottom: 12 }}
        >
          {stageList
            .filter((sv) => BUILT_IN_STAGES.has(sv))
            .map((sv) => (
              <span key={sv} className="tag">
                {leadStageChip(sv).label}
              </span>
            ))}
        </div>
        <span className="hint" style={{ marginBottom: 6 }}>
          Added by your team — rename or remove:
        </span>
        {customRows("STAGE")}
        <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="e.g. Negotiation"
            value={newStage}
            onChange={(e) => setNewStage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addOption("STAGE", newStage);
              }
            }}
            aria-label="New stage"
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={optBusy !== null || newStage.trim().length < 2}
            onClick={() => addOption("STAGE", newStage)}
          >
            {optBusy === "STAGE" ? "Adding…" : "Add Stage"}
          </button>
        </div>
        <span className="hint" style={{ marginTop: 8 }}>
          New stages sit before Won and Lost on the board. Built-in values are
          fixed; your own can be renamed any time — leads move with the name —
          and removed once no lead is using them.
        </span>
      </Drawer>

      <ConfirmDialog
        open={!!deleting}
        title={`Delete ${deleting?.name ?? ""}?`}
        message="This permanently removes the lead and its follow-up history."
        confirmLabel="Delete"
        danger
        busy={deleteBusy}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />

      <LeadDetailDrawer
        lead={detail}
        onClose={() => setDetail(null)}
        onUpdated={(item) => {
          setLeads(
            (prev) => prev?.map((l) => (l.id === item.id ? item : l)) ?? null,
          );
          setDetail(item);
        }}
        onEdit={(l) => {
          setDetail(null);
          openEdit(l);
        }}
        onWin={
          canCreateProject
            ? (l) => {
                setDetail(null);
                setWinning(l);
              }
            : undefined
        }
      />

      <Drawer
        open={!!lostMove}
        title={`Mark ${lostMove?.company ?? lostMove?.name ?? ""} as Lost`}
        onClose={() => setLostMove(null)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => setLostMove(null)}
              disabled={lostBusy}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={confirmLostMove}
              disabled={lostBusy || lostReasonText.trim().length < 2}
            >
              {lostBusy ? "Saving…" : "Mark as Lost"}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="lost-reason">Lost reason *</label>
          <textarea
            id="lost-reason"
            className="textarea"
            rows={4}
            autoFocus
            placeholder="Why was this lead lost? e.g. Went with a competitor, budget dropped…"
            value={lostReasonText}
            onChange={(e) => setLostReasonText(e.target.value)}
          />
          <span className="hint">
            Required — this lands in the lead's timeline.
          </span>
        </div>
      </Drawer>
      <LeadImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(n) => {
          toast("success", `Imported ${n} lead${n === 1 ? "" : "s"}.`);
          void load();
        }}
      />

      <SalesReportDialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        sourceLabel={sourceLabel}
      />

      {/* Winning a deal opens the project it becomes. */}
      <NewProjectDrawer
        open={!!winning}
        lead={winning}
        onClose={() => setWinning(null)}
        onCreated={() => {
          setWinning(null);
          void load();
        }}
      />

    </>
  );
}
