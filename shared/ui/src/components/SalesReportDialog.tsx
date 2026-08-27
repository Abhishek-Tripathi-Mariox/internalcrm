import { useEffect, useState } from 'react';
import type { SalesReportDto } from '../../../types/src/index';
import {
  buildSalesReport,
  downloadText,
  reportDateLabel,
  type SalesReportRow,
} from '../../../utils/src/index';
import { ApiError, api } from '../api';
import { Icon } from '../icons';
import { leadStageChip } from './chips';
import { useToast } from './Toast';

/** Today, server-local as the date input reads it. */
function todayValue(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The day's sales report: pick a date, read the block, send it on.
 *
 * Two steps in one dialog rather than a page: the report is something you
 * generate, copy and forget, and a route for it would be a screen nobody ever
 * navigates to on purpose.
 */
export function SalesReportDialog({
  open,
  onClose,
  sourceLabel,
}: {
  open: boolean;
  onClose: () => void;
  /**
   * Passed in rather than imported: the page already turns a source key into
   * its label using the pipeline vocabulary, and a second copy here is a
   * second thing to keep in step.
   */
  sourceLabel: (key: string) => string;
}) {
  const { toast } = useToast();
  const [date, setDate] = useState(todayValue());
  const [report, setReport] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDate(todayValue());
    setReport(null);
    setError(null);
    setCopied(false);
  }, [open]);

  if (!open) return null;

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.get<SalesReportDto>(`/leads/report?date=${date}`);
      const rows: SalesReportRow[] = res.items.map((l) => ({
        name: l.name,
        company: l.company,
        // Labelled here, with the same helpers the board uses — the report
        // must not call a stage something the columns do not.
        status: leadStageChip(l.stage).label,
        source: sourceLabel(l.source),
        requirement: l.requirement,
        note: l.note,
        ownerName: l.owner?.name ?? 'Unassigned',
        priority: l.priority,
        nextFollowUp: l.nextFollowUp,
        open: l.stage !== 'WON' && l.stage !== 'LOST',
      }));
      setReport(buildSalesReport(res.date, rows));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build the report.');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!report) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
      } else {
        const ta = document.createElement('textarea');
        ta.value = report;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast('error', 'Could not copy — select the text and copy it by hand.');
    }
  };

  const download = () => {
    if (!report) return;
    downloadText(`sales-report-${date}.txt`, report);
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className={`dialog${report ? ' dialog-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Sales report"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row spread" style={{ marginBottom: 4 }}>
          <h2 style={{ margin: 0 }}>
            <span style={{ marginRight: 8 }}>📅</span>
            Sales Report
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        {report === null ? (
          <>
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="sr-date">Report date</label>
              <input
                id="sr-date"
                className="input"
                type="date"
                value={date}
                max={todayValue()}
                onChange={(e) => setDate(e.target.value)}
              />
              <span className="hint">
                Choose the day whose lead activity you want in the report.
              </span>
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void generate()}
                disabled={busy || !date}
              >
                <Icon name="file" size={15} />
                {busy ? 'Generating…' : 'Generate'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="cell-sub" style={{ margin: '4px 0 10px' }}>
              {reportDateLabel(date)} · copy it straight into a chat or a mail.
            </p>
            {/* Selectable on purpose: copy may be blocked, and the text is
                still right there to take by hand. */}
            <pre className="report-text">{report}</pre>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setReport(null)}>
                Another date
              </button>
              <button type="button" className="btn" onClick={download}>
                <Icon name="download" size={15} /> Download
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void copy()}>
                <Icon name={copied ? 'check' : 'copy'} size={15} />
                {copied ? 'Copied' : 'Copy report'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
