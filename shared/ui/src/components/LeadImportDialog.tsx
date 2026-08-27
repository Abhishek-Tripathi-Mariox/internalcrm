import { useRef, useState } from 'react';
import type { LeadImportResultDto, LeadImportRowInput } from '../../../types/src/index';
import { downloadText, parseCsv, toCsv } from '../../../utils/src/index';
import { ApiError, api } from '../api';
import { Icon } from '../icons';

/**
 * Which spreadsheet column feeds which field.
 *
 * Several spellings each, because the file usually comes from somewhere else:
 * "mobile" and "contact no" are the same column as "phone", and the export
 * this app writes calls the stage "status".
 */
const FIELDS: Array<{ key: keyof LeadImportRowInput; headers: string[] }> = [
  { key: 'name', headers: ['name', 'contact', 'contact person', 'contact name', 'lead name'] },
  { key: 'company', headers: ['company', 'organisation', 'organization', 'firm'] },
  { key: 'email', headers: ['email', 'email id', 'e-mail', 'mail'] },
  { key: 'phone', headers: ['phone', 'mobile', 'mobile no', 'contact no', 'number', 'phone number'] },
  { key: 'source', headers: ['source', 'lead source'] },
  { key: 'stage', headers: ['status', 'stage', 'lead status'] },
  { key: 'priority', headers: ['priority'] },
  { key: 'value', headers: ['value', 'deal value', 'amount', 'budget'] },
  { key: 'requirements', headers: ['requirement', 'requirements', 'need', 'description'] },
  { key: 'notes', headers: ['note', 'notes', 'remark', 'remarks'] },
  { key: 'owner', headers: ['owner', 'assigned to', 'assignee', 'sales person'] },
];

const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

interface ParsedFile {
  rows: LeadImportRowInput[];
  /** Rows the file itself cannot supply — no name or no phone. */
  unusable: Array<{ row: number; reason: string }>;
  /** Headers we did not recognise, so nobody wonders where a column went. */
  ignored: string[];
  matched: string[];
}

function readFile(text: string): ParsedFile {
  const table = parseCsv(text);
  if (table.length === 0) {
    return { rows: [], unusable: [], ignored: [], matched: [] };
  }
  const headers = table[0].map((h) => h.trim().toLowerCase());
  const index = new Map<keyof LeadImportRowInput, number>();
  const matched: string[] = [];
  for (const field of FIELDS) {
    const at = headers.findIndex((h) => field.headers.includes(h));
    if (at >= 0) {
      index.set(field.key, at);
      matched.push(table[0][at]);
    }
  }
  const ignored = table[0].filter((_, i) => ![...index.values()].includes(i));

  const rows: LeadImportRowInput[] = [];
  const unusable: Array<{ row: number; reason: string }> = [];
  const cell = (r: string[], key: keyof LeadImportRowInput) => {
    const at = index.get(key);
    return at === undefined ? '' : (r[at] ?? '').trim();
  };

  for (let i = 1; i < table.length; i++) {
    const r = table[i];
    const name = cell(r, 'name');
    const phone = cell(r, 'phone');
    if (!name && !phone) continue; // A blank line, not a broken row.
    if (name.length < 2) {
      unusable.push({ row: i, reason: 'No contact name.' });
      continue;
    }
    if (phone.replace(/\D/g, '').length < 5) {
      unusable.push({ row: i, reason: 'No usable phone number.' });
      continue;
    }
    const priority = cell(r, 'priority').toUpperCase();
    const value = Number(cell(r, 'value').replace(/[^\d.]/g, ''));
    rows.push({
      name,
      phone,
      company: cell(r, 'company') || undefined,
      email: cell(r, 'email') || undefined,
      source: cell(r, 'source') || undefined,
      stage: cell(r, 'stage') || undefined,
      priority: PRIORITIES.includes(priority)
        ? (priority as LeadImportRowInput['priority'])
        : undefined,
      value: Number.isFinite(value) && value > 0 ? Math.round(value) : undefined,
      requirements: cell(r, 'requirements') || undefined,
      notes: cell(r, 'notes') || undefined,
      owner: cell(r, 'owner') || undefined,
    });
  }
  return { rows, unusable, ignored, matched };
}

/**
 * Loads a spreadsheet of leads.
 *
 * Checked before it is written: the file is sent once as a dry run, and what
 * comes back is what would happen. Importing five hundred rows and finding out
 * afterwards which forty collided is not a thing anyone can undo.
 */
export function LeadImportDialog({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (count: number) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [check, setCheck] = useState<LeadImportResultDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const reset = () => {
    setFile(null);
    setParsed(null);
    setCheck(null);
    setError(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setCheck(null);
    const text = await f.text();
    const result = readFile(text);
    setFile(f.name);
    setParsed(result);
    if (result.rows.length === 0) {
      setError('No rows in that file that have both a name and a phone number.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<LeadImportResultDto>('/leads/import', {
        rows: result.rows,
        dryRun: true,
      });
      setCheck(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read that file.');
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    if (!parsed) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<LeadImportResultDto>('/leads/import', {
        rows: parsed.rows,
      });
      onImported(res.imported);
      reset();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The import failed.');
    } finally {
      setBusy(false);
    }
  };

  /** A file with the right headers, so nobody has to guess the format. */
  const downloadTemplate = () => {
    const csv = toCsv(
      [
        {
          name: 'Rakesh Das',
          company: 'Vertex Systems',
          email: 'rakesh@vertex.in',
          phone: '9832389581',
          source: 'PPC',
          status: 'New',
          requirement: 'Wants an ecommerce app.',
          priority: 'HIGH',
          value: '250000',
          owner: '',
        },
      ],
      [
        { header: 'name', value: (r) => r.name },
        { header: 'company', value: (r) => r.company },
        { header: 'email', value: (r) => r.email },
        { header: 'phone', value: (r) => r.phone },
        { header: 'source', value: (r) => r.source },
        { header: 'status', value: (r) => r.status },
        { header: 'requirement', value: (r) => r.requirement },
        { header: 'priority', value: (r) => r.priority },
        { header: 'value', value: (r) => r.value },
        { header: 'owner', value: (r) => r.owner },
      ],
    );
    downloadText('lead-import-template.csv', '﻿' + csv, 'text/csv');
  };

  const skipped = (check?.errors.length ?? 0) + (parsed?.unusable.length ?? 0);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog dialog-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Import leads"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row spread" style={{ marginBottom: 4 }}>
          <h2 style={{ margin: 0 }}>Import leads</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>

        <p className="cell-sub" style={{ margin: '4px 0 12px' }}>
          A CSV with a header row. Name and phone are required; everything else
          is optional. One mobile number is one lead, so anything already in the
          pipeline is left alone.
        </p>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="row" style={{ gap: 8, marginBottom: 12 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
          >
            <Icon name="file" size={15} /> {file ? 'Choose another file' : 'Choose CSV file'}
          </button>
          <button type="button" className="btn" onClick={downloadTemplate}>
            <Icon name="download" size={15} /> Template
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(e) => void pick(e.target.files?.[0])}
          />
        </div>

        {file && parsed && (
          <>
            <div className="summary-boxes">
              <div className="summary-box">
                <div className="sb-value">{check ? check.ready : parsed.rows.length}</div>
                <div className="sb-label">Will be added</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">{skipped}</div>
                <div className="sb-label">Skipped</div>
              </div>
              <div className="summary-box">
                <div className="sb-value">{parsed.matched.length}</div>
                <div className="sb-label">Columns read</div>
              </div>
            </div>

            <p className="cell-sub" style={{ marginTop: -4 }}>
              {file} · read: {parsed.matched.join(', ') || 'nothing'}
              {parsed.ignored.length > 0 && ` · ignored: ${parsed.ignored.join(', ')}`}
            </p>

            {(parsed.unusable.length > 0 || (check && check.errors.length > 0)) && (
              <>
                <div className="section-label">Skipped rows</div>
                <div className="report-text" style={{ maxHeight: '28vh' }}>
                  {parsed.unusable.map((u) => (
                    <div key={`u${u.row}`}>
                      Row {u.row}: {u.reason}
                    </div>
                  ))}
                  {check?.errors.map((e) => (
                    <div key={`e${e.row}`}>
                      Row {e.row} ({e.name}): {e.reason}
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void runImport()}
            disabled={busy || !check || check.ready === 0}
          >
            {busy
              ? 'Working…'
              : check
                ? `Import ${check.ready} lead${check.ready === 1 ? '' : 's'}`
                : 'Import'}
          </button>
        </div>
      </div>
    </div>
  );
}
