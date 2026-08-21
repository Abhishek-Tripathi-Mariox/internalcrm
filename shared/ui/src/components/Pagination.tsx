import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../icons';

/**
 * Client-side paging for a list that is already fully loaded.
 *
 * - `resetKey` should carry the active filters/search: when they change the
 *   view jumps back to page 1, so you never land on an empty later page.
 * - The page is also clamped when the list shrinks (a delete, a narrower
 *   filter), which keeps the table from rendering blank.
 */
export function usePagination<T>(items: T[], pageSize = 10, resetKey?: unknown) {
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, pageCount);

  useEffect(() => {
    if (current !== page) setPage(current);
  }, [current, page]);

  const pageItems = useMemo(
    () => items.slice((current - 1) * pageSize, current * pageSize),
    [items, current, pageSize],
  );

  return { page: current, setPage, pageItems, total: items.length, pageSize };
}

/** "Showing X to Y of Z entries" footer with numbered pages. */
export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  noun = 'entries',
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  noun?: string;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  const pages: number[] = [];
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  for (let p = start; p <= Math.min(pageCount, start + 4); p++) pages.push(p);

  return (
    <div className="table-footer">
      <span className="showing">
        Showing {from} to {to} of {total} {noun}
      </span>
      <div className="pager">
        <button
          type="button"
          className="page-btn"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          aria-label="Previous page"
        >
          <Icon name="chevron-left" size={16} />
        </button>
        {pages.map((p) => (
          <button
            key={p}
            type="button"
            className={`page-btn${p === page ? ' current' : ''}`}
            onClick={() => onPage(p)}
          >
            {p}
          </button>
        ))}
        <button
          type="button"
          className="page-btn"
          disabled={page >= pageCount}
          onClick={() => onPage(page + 1)}
          aria-label="Next page"
        >
          <Icon name="chevron-right" size={16} />
        </button>
      </div>
    </div>
  );
}
