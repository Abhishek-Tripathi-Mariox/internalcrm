import { useState } from 'react';
import type { TimesheetDto, TimesheetDayStatus } from '../../../types/src/index';
import { Icon } from '../icons';
import { LeadActivityLine } from './LeadActivityLine';

const DAY_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** One colour per project column, so the eye can follow a column across. */
const COLUMN_DOTS = ['#2563eb', '#7c3aed', '#0891b2', '#ea580c', '#16a34a', '#db2777'];

/** DD/MM/YYYY + weekday, straight from the key — no timezone round-trip. */
function parts(key: string): { text: string; day: string } {
  const [y, m, d] = key.split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    text: `${pad(d)}/${pad(m)}/${y}`,
    day: DAY_LABEL[new Date(y, m - 1, d).getDay()],
  };
}

function todayKey(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const STATUS_LABEL: Record<TimesheetDayStatus, string> = {
  WORKED: '',
  // The timer ran but nothing was booked against it — that is a missing
  // report, not a day off, and the two must not look the same.
  NO_REPORT: 'Not reported',
  ABSENT: 'No workday',
  WEEKEND: 'Weekend',
};

/** An empty cell, quiet enough that the filled ones carry the page. */
const Nil = () => <span className="ts-nil">·</span>;

/**
 * A person's month at a glance: one row per calendar date, one column per
 * project they booked to. Days with nothing on them still get a row — the
 * gaps are half the information.
 *
 * Sales days rarely carry bookable hours, so lead touchpoints and the
 * end-of-day comment hang off the row and open on click.
 */
export function TimesheetGrid({ data }: { data: TimesheetDto }) {
  const [open, setOpen] = useState<string | null>(null);
  const today = todayKey();

  const anyLeads = data.rows.some((r) => r.leads.count > 0);
  // A salesperson books no project hours at all, so a column of dashes headed
  // "Total Hours" would be the widest thing on their sheet and say nothing.
  const anyBooked = data.columns.length > 0;

  if (!anyBooked && !anyLeads) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        Nothing was recorded in this period, so there is no day-wise record to show.
      </p>
    );
  }

  const spanAll =
    2 + data.columns.length + (anyLeads ? 1 : 0) + (anyBooked ? 1 : 0) + 1;

  return (
    <>
      <div className="table-wrap timesheet-wrap">
        <table className="table timesheet">
          <thead>
            <tr>
              <th className="ts-date-col">Date</th>
              {data.columns.map((c, i) => (
                <th key={c.id} className="ts-num">
                  <span
                    className="ts-col-dot"
                    style={{ background: COLUMN_DOTS[i % COLUMN_DOTS.length] }}
                  />
                  {c.name}
                </th>
              ))}
              {anyLeads && <th className="ts-num">Leads</th>}
              {anyBooked && <th className="ts-num ts-sum-col">Booked</th>}
              {/* The timer, always — it is what accounts for a day that had
                  no bookable hours to put anywhere. */}
              <th className="ts-num ts-sum-col">Tracked</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => {
              const { text, day } = parts(r.date);
              const expandable = r.entries.length > 0 || r.leads.items.length > 0 || !!r.note;
              const isOpen = open === r.date;
              const cls = [
                `ts-${r.status.toLowerCase()}`,
                expandable ? 'ts-clickable' : '',
                isOpen ? 'ts-open' : '',
                r.date === today ? 'ts-today' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return [
                <tr
                  key={r.date}
                  className={cls}
                  onClick={expandable ? () => setOpen(isOpen ? null : r.date) : undefined}
                >
                  <td className="ts-date-col">
                    <span className="ts-caret">
                      {expandable && (
                        <span className={`ts-chev${isOpen ? ' open' : ''}`}>
                          <Icon name="chevron-right" size={13} />
                        </span>
                      )}
                    </span>
                    <span className="ts-date">{text}</span>
                    <span className="ts-day">{day}</span>
                    {r.date === today && <span className="ts-today-tag">Today</span>}
                  </td>
                  {data.columns.map((c) => (
                    <td key={c.id} className="ts-num">
                      {r.hours[c.id] !== undefined ? (
                        <span className="ts-hrs">{r.hours[c.id].toFixed(2)}</span>
                      ) : (
                        <Nil />
                      )}
                    </td>
                  ))}
                  {anyLeads && (
                    <td className="ts-num">
                      {r.leads.count > 0 ? (
                        <span className="ts-lead-chip">{r.leads.count}</span>
                      ) : (
                        <Nil />
                      )}
                    </td>
                  )}
                  {anyBooked && (
                    <td className="ts-num ts-sum-col">
                      {r.total > 0 ? <strong>{r.total.toFixed(2)}</strong> : <Nil />}
                    </td>
                  )}
                  <td className="ts-num ts-sum-col">
                    {r.workedSeconds > 0 ? (
                      <strong>{(r.workedSeconds / 3600).toFixed(2)}</strong>
                    ) : (
                      <Nil />
                    )}
                  </td>
                  <td className="ts-note">
                    {r.note ? (
                      <span className="ts-note-chip">
                        <Icon name="chat" size={12} />
                        {r.note}
                      </span>
                    ) : (
                      STATUS_LABEL[r.status] && (
                        <span className={`ts-pill ts-pill-${r.status.toLowerCase()}`}>
                          {STATUS_LABEL[r.status]}
                        </span>
                      )
                    )}
                  </td>
                </tr>,
                expandable && isOpen ? (
                  <tr key={`${r.date}-detail`} className="ts-detail-row">
                    <td colSpan={spanAll}>
                      {/* The bookings themselves. The columns say a day had
                          three hours of miscellaneous work; only these say
                          what that work was. */}
                      {r.entries.length > 0 && (
                        <div className="ts-entries">
                          {r.entries.map((e, i) => (
                            <div key={i} className="ts-entry">
                              <span className="ts-entry-hours">{e.hours.toFixed(2)}h</span>
                              <span className="ts-entry-label">{e.label}</span>
                              {e.description && (
                                <span className="ts-entry-desc">{e.description}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {r.note && (
                        <div className="ts-daynote">
                          <Icon name="chat" size={13} />
                          <span>{r.note}</span>
                        </div>
                      )}
                      {r.leads.items.length > 0 && (
                        <div className="ts-leads">
                          <div className="ts-leads-head">
                            {r.leads.count} lead{r.leads.count === 1 ? '' : 's'} ·{' '}
                            {r.leads.items.length} touchpoint
                            {r.leads.items.length === 1 ? '' : 's'}
                          </div>
                          {r.leads.items.map((a) => (
                            <LeadActivityLine key={a.id} activity={a} />
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ) : null,
              ];
            })}
          </tbody>
        </table>
      </div>
      <div className="ts-legend">
        <span>
          <i className="ts-swatch ts-sw-weekend" /> Weekend
        </span>
        <span>
          <i className="ts-swatch ts-sw-absent" /> No workday started
        </span>
        <span>
          <i className="ts-swatch ts-sw-noreport" /> Timer ran, nothing booked
        </span>
        {anyLeads && <span>Click a day to see the lead work behind it.</span>}
      </div>
    </>
  );
}
