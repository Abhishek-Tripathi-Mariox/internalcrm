import { Link } from "react-router-dom";
import type {
  DashboardInsightsDto,
  ProjectRiskFlag,
} from "../../../types/src/index";
import {
  formatDate,
  formatHours,
  formatINRCompact,
} from "../../../utils/src/index";
import { usePortal } from "../auth";
import { Icon, type IconName } from "../icons";

const ATTENTION_ITEMS: Array<{
  key: keyof DashboardInsightsDto["attention"];
  label: string;
  path: string;
  icon: IconName;
}> = [
  // Each tile lands on exactly its own rows, not on the whole page.
  {
    key: "overdueFollowUps",
    label: "Overdue follow-ups",
    path: "sales/follow-ups?overdue=1",
    icon: "clock",
  },
  {
    key: "overdueTasks",
    label: "Overdue tasks",
    path: "tasks?due=overdue",
    icon: "warning",
  },
  {
    key: "unassignedTasks",
    label: "Unassigned tasks",
    path: "tasks?unassigned=1",
    icon: "user",
  },
  {
    key: "staleTasks",
    label: "Untouched 14d+",
    path: "tasks?stale=1",
    icon: "pause",
  },
  { key: "openBugs", label: "Open bugs", path: "tasks?view=bugs", icon: "bug" },
];

const RISK_LABEL: Record<ProjectRiskFlag, string> = {
  OVER_BUDGET: "Over budget",
  OVERDUE: "Overdue",
  BURN_AHEAD: "Burning fast",
};

const RISK_TONE: Record<ProjectRiskFlag, string> = {
  OVER_BUDGET: "mc-bad-solid",
  OVERDUE: "mc-bad",
  BURN_AHEAD: "mc-warn",
};

/** "NDA_SLA" → "Nda sla". Custom stages arrive as typed. */
const stageLabel = (stage: string) =>
  stage.charAt(0) + stage.slice(1).toLowerCase().replace(/_/g, " ");

/**
 * The analytical half of every dashboard: what needs attention, which projects
 * are slipping, the pipeline, and this month's delivery.
 *
 * The payload has the same shape for every role and differs only in scope, so
 * one component serves the CEO, a manager and a team lead — and a fix lands
 * for all three at once. The sales panel renders only when the viewer's scope
 * actually holds leads, which is why a tech manager never sees it.
 */
export function DashboardInsights({
  data,
  /** Where a project row goes. Portals without a detail route pass the list. */
  projectHref,
  /**
   * Tiles to leave out. Showing someone a number they cannot act on is noise —
   * an employee cannot assign work, so unassigned work is not their tile.
   */
  hideTiles = [],
}: {
  data: DashboardInsightsDto;
  projectHref?: (id: string) => string;
  hideTiles?: Array<keyof DashboardInsightsDto["attention"]>;
}) {
  const { basePath } = usePortal();
  const hrefFor = projectHref ?? ((id: string) => `${basePath}/projects/${id}`);

  const maxStageValue = Math.max(1, ...data.pipeline.map((s) => s.value));

  /**
   * What the stage bars do not say: how much of this pipeline actually closes.
   *
   * All of it comes off the stage counts already on screen — no second call,
   * and no number here can disagree with the bars beside it.
   */
  const deal = (() => {
    const countOf = (stage: string) =>
      data.pipeline.find((s) => s.stage === stage)?.count ?? 0;
    const total = data.pipeline.reduce((n, s) => n + s.count, 0);
    const won = countOf("WON");
    const lost = countOf("LOST");
    const closed = won + lost;
    const open = total - closed;
    return {
      total,
      won,
      lost,
      open,
      // Null, not zero: nothing closed yet is not a 0% win rate.
      winRate: closed > 0 ? Math.round((won / closed) * 100) : null,
      avgOpen: open > 0 ? data.pipelineOpenValue / open : null,
    };
  })();
  // No previous month to compare against is not a 100% jump.
  const monthDelta =
    data.delivery.hoursPrevMonth > 0
      ? Math.round(
          ((data.delivery.hoursThisMonth - data.delivery.hoursPrevMonth) /
            data.delivery.hoursPrevMonth) *
            100,
        )
      : null;

  return (
    <>
      {/* Zero is worth showing too — it is the difference between "clean" and
          "not measured". */}
      <div className="card attention-card">
        <div className="card-title" style={{ marginBottom: 12 }}>
          <span className="row" style={{ gap: 8 }}>
            <Icon name="inbox" size={17} /> Needs attention
          </span>
        </div>
        <div className="attention-row">
          {ATTENTION_ITEMS.filter((i) => !hideTiles.includes(i.key)).map(
            ({ key, label, path, icon }) => {
              const n = data.attention[key];
              // Null means the server says this is not the viewer's work at
              // all. A zero is still shown — that is "clean", which is worth
              // knowing; null is "not yours", which is not a tile.
              if (n === null) return null;
              return (
                <Link
                  key={key}
                  to={`${basePath}/${path}`}
                  className={`attn${n > 0 ? " hot" : ""}`}
                >
                  <Icon name={icon} size={15} />
                  <span className="attn-n">{n}</span>
                  <span className="attn-l">{label}</span>
                </Link>
              );
            },
          )}
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <div className="card-title">
            <span className="row" style={{ gap: 8 }}>
              <Icon name="warning" size={17} /> Projects needing attention
            </span>
          </div>
          {data.projectsAtRisk.length === 0 ? (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              {data.liveProjects === 0
                ? "No live projects right now."
                : `All ${data.liveProjects} live projects are inside their hours and their deadline.`}
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {data.projectsAtRisk.map((p) => (
                <Link key={p.id} to={hrefFor(p.id)} className="risk-row">
                  <div className="row spread" style={{ gap: 10 }}>
                    <span style={{ minWidth: 0 }}>
                      <span className="cell-main">{p.name}</span>
                      <span className="cell-sub">
                        {p.departmentName}
                        {p.code ? ` · ${p.code}` : ""}
                      </span>
                    </span>
                    <span className="row" style={{ gap: 5, flexWrap: "wrap" }}>
                      {p.flags.map((f) => (
                        <span key={f} className={`mini-chip ${RISK_TONE[f]}`}>
                          {RISK_LABEL[f]}
                          {f === "OVERDUE" && p.daysLate
                            ? ` ${p.daysLate}d`
                            : ""}
                        </span>
                      ))}
                    </span>
                  </div>
                  {/* Hours spent against time elapsed — the gap is the story,
                      so the two bars have to line up exactly. */}
                  <div className="risk-bars">
                    <span className="rb-label">Hours</span>
                    <span
                      className={`progress${p.hoursPct > 100 ? " over" : ""}`}
                    >
                      <span
                        style={{ width: `${Math.min(100, p.hoursPct)}%` }}
                      />
                    </span>
                    <span className="rb-num">{p.hoursPct}%</span>
                  </div>
                  <div className="risk-bars">
                    <span className="rb-label">Time</span>
                    <span className="progress">
                      <span style={{ width: `${p.timePct ?? 0}%` }} />
                    </span>
                    <span className="rb-num">
                      {p.timePct === null ? "—" : `${p.timePct}%`}
                    </span>
                  </div>
                  <div className="cell-sub">
                    {formatHours(p.loggedHours)}h booked of {p.budgetHours}h
                    {p.deadline ? ` · due ${formatDate(p.deadline)}` : ""}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-title">
            <span className="row" style={{ gap: 8 }}>
              <Icon name="clock" size={17} /> Delivery this month
            </span>
          </div>
          <div className="summary-boxes">
            <div className="summary-box">
              <div className="sb-value">
                {formatHours(data.delivery.hoursThisMonth)}h
              </div>
              <div className="sb-label">Hours booked</div>
            </div>
            <div className="summary-box">
              <div className="sb-value">
                {data.delivery.utilisationPct === null
                  ? "—"
                  : `${data.delivery.utilisationPct}%`}
              </div>
              <div className="sb-label">Target filled</div>
            </div>
            <div className="summary-box">
              <div className="sb-value">
                {monthDelta === null
                  ? "—"
                  : `${monthDelta > 0 ? "+" : ""}${monthDelta}%`}
              </div>
              <div className="sb-label">vs last month</div>
            </div>
          </div>
          <div className="cell-sub">
            Last month: {formatHours(data.delivery.hoursPrevMonth)}h
            {data.delivery.scopeAddedHours > 0 && (
              <>
                {" · change requests have added "}
                {data.delivery.scopeAddedHours}h
                {data.delivery.scopeAddedValue > 0
                  ? ` and ${formatINRCompact(data.delivery.scopeAddedValue)}`
                  : ""}
                {" to live scope."}
              </>
            )}
          </div>
        </div>
      </div>

      {/* No leads in scope means sales is not this person's job. */}
      {data.pipeline.length > 0 && (
        <div className="two-col">
          <div className="card">
            <div className="row spread" style={{ marginBottom: 12 }}>
              <div className="card-title" style={{ marginBottom: 0 }}>
                <span className="row" style={{ gap: 8 }}>
                  <Icon name="trending" size={17} /> Sales pipeline
                </span>
              </div>
              <Link to={`${basePath}/sales`}>Open →</Link>
            </div>
            <div className="summary-boxes">
              <div className="summary-box">
                <div className="sb-value">
                  {formatINRCompact(data.pipelineOpenValue)}
                </div>
                <div className="sb-label">Open value</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">
                  {formatINRCompact(data.pipelineWonValue)}
                </div>
                <div className="sb-label">Won</div>
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              {data.pipeline.map((s) => (
                <div key={s.stage}>
                  <div className="row spread" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 13 }}>
                      {stageLabel(s.stage)}{" "}
                      <span className="muted">· {s.count}</span>
                    </span>
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                      {formatINRCompact(s.value)}
                    </span>
                  </div>
                  <div className="progress">
                    <span
                      style={{
                        width: `${Math.round((s.value / maxStageValue) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-title">
              <span className="row" style={{ gap: 8 }}>
                <Icon name="chart" size={17} /> Deal flow
              </span>
            </div>
            <div className="summary-boxes">
              <div className="summary-box">
                <div className="sb-value">{deal.open}</div>
                <div className="sb-label">Open deals</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">
                  {deal.winRate === null ? "—" : `${deal.winRate}%`}
                </div>
                <div className="sb-label">
                  {deal.winRate === null ? "Nothing closed yet" : "Win rate"}
                </div>
              </div>
            </div>
            <dl className="kv-grid" style={{ marginTop: 12 }}>
              <dt>Leads in scope</dt>
              <dd>{deal.total}</dd>
              <dt>Won · lost</dt>
              <dd>
                {deal.won} · {deal.lost}
              </dd>
              <dt>Average open deal</dt>
              <dd>
                {deal.avgOpen === null ? (
                  <span className="muted">—</span>
                ) : (
                  formatINRCompact(deal.avgOpen)
                )}
              </dd>
            </dl>
            <span className="hint">
              {/* Say what the rate is out of, so nobody reads it as a share of
                  the whole pipeline. */}
              {deal.winRate === null
                ? "The rate appears once a deal is won or lost."
                : `Won out of the ${deal.won + deal.lost} deals that closed.`}
            </span>
          </div>
        </div>
      )}
    </>
  );
}
