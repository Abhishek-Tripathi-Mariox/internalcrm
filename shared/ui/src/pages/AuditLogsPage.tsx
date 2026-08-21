import { Fragment, useEffect, useState } from 'react';
import type { AuditLogDto, Paginated } from '../../../types/src/index';
import { formatDateTime, initials } from '../../../utils/src/index';
import { api, ApiError } from '../api';
import { PageHeader } from '../components/PageHeader';
import { Pagination } from '../components/Pagination';
import { EmptyState, ErrorState, LoadingBlock } from '../components/States';
import { Tag } from '../components/chips';

const PAGE_SIZE = 15;

function actionClass(action: string): string {
  if (action === 'DELETE' || action === 'LOGIN_DENIED') return 'status-bad';
  if (action === 'CREATE' || action === 'LOGIN') return 'status-good';
  if (action === 'ROLE_CHANGE' || action === 'DEPARTMENT_CHANGE') return 'status-warn';
  return 'status-accent';
}

/** Compact old→new diff of the changed keys only. */
function ChangeSummary({ log }: { log: AuditLogDto }) {
  const oldV = log.oldValue ?? {};
  const newV = log.newValue ?? {};
  const keys = Array.from(new Set([...Object.keys(oldV), ...Object.keys(newV)])).filter(
    (k) => JSON.stringify(oldV[k]) !== JSON.stringify(newV[k]),
  );
  if (keys.length === 0) return <span className="muted">—</span>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12.5 }}>
      {keys.slice(0, 4).map((k) => (
        <span key={k}>
          <span className="muted">{k}: </span>
          {k in oldV && (
            <span className="diff-old">{String(oldV[k] ?? '—')}</span>
          )}
          {k in oldV && k in newV && ' → '}
          {k in newV && <span className="diff-new">{String(newV[k] ?? '—')}</span>}
        </span>
      ))}
      {keys.length > 4 && <span className="muted">+{keys.length - 4} more</span>}
    </div>
  );
}

/** CEO-only: server-generated audit trail of every important mutation. */
export function AuditLogsPage() {
  const [data, setData] = useState<Paginated<AuditLogDto> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  const load = async (p: number) => {
    setError(null);
    try {
      const res = await api.get<Paginated<AuditLogDto>>(
        `/audit-logs?page=${p}&pageSize=${PAGE_SIZE}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load audit logs.');
    }
  };

  useEffect(() => {
    load(page);
  }, [page]);

  if (error) return <ErrorState message={error} onRetry={() => load(page)} />;
  if (!data) return <LoadingBlock />;

  return (
    <>
      <PageHeader
        title="Audit Logs"
        subtitle="Server-generated trail of logins and data changes across the company."
      />
      <div className="table-card">
        {data.items.length === 0 ? (
          <EmptyState icon="shield" title="No audit entries yet" />
        ) : (
          <Fragment>
            <div className="table-wrap">
              <table className="table" style={{ minWidth: 860 }}>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Who</th>
                    <th>Action</th>
                    <th>Entity</th>
                    <th>Department</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((log) => (
                    <tr key={log.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(log.createdAt)}</td>
                      <td>
                        <div className="cell-person">
                          <div className="avatar sm">{initials(log.userName)}</div>
                          <div>
                            <div className="cell-main">{log.userName}</div>
                            <div className="cell-sub">{log.userRole}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className={`status-chip ${actionClass(log.action)}`}>
                          {log.action.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td>
                        <div className="cell-main" style={{ fontWeight: 500 }}>
                          {log.entityType}
                        </div>
                        {log.entityLabel && <div className="cell-sub">{log.entityLabel}</div>}
                      </td>
                      <td>
                        {log.departmentName ? (
                          <Tag>{log.departmentName}</Tag>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <ChangeSummary log={log} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              onPage={setPage}
            />
          </Fragment>
        )}
      </div>
    </>
  );
}
