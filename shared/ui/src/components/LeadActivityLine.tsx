import type { TimesheetLeadActivityDto } from '../../../types/src/index';

const ACTIVITY_LABEL: Record<string, string> = {
  CALL: 'Call',
  MEETING: 'Meeting',
  EMAIL: 'Email',
  WHATSAPP: 'WhatsApp',
  NOTE: 'Note',
  OTHER: 'Other',
  SYSTEM: 'Update',
};

const pretty = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ');

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * One touchpoint on a lead. Shared by the day-wise grid a supervisor reads and
 * the end-of-day drawer the salesperson fills in, so both describe the same
 * event the same way.
 */
export function LeadActivityLine({ activity }: { activity: TimesheetLeadActivityDto }) {
  const facts = [
    activity.status ? pretty(activity.status) : null,
    activity.outcome ? pretty(activity.outcome) : null,
    activity.durationMins ? `${activity.durationMins} min` : null,
  ].filter(Boolean);

  return (
    <div className="ts-lead">
      <span className="ts-lead-time">{timeOf(activity.at)}</span>
      <span className="ts-lead-kind">
        {ACTIVITY_LABEL[activity.type] ?? activity.type}
      </span>
      <span className="ts-lead-body">
        <strong>{activity.company ?? activity.leadName}</strong>
        {activity.company && <span className="muted"> · {activity.leadName}</span>}
        {facts.length > 0 && <span className="muted"> — {facts.join(' · ')}</span>}
        {activity.note && <div className="ts-lead-note">{activity.note}</div>}
      </span>
    </div>
  );
}
