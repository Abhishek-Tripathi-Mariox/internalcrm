import type { Request } from 'express';

export interface PageParams {
  page: number;
  pageSize: number;
  skip: number;
  take: number;
}

const DEFAULT_SIZE = 10;
const MAX_SIZE = 100;

/**
 * Reads `?page` / `?pageSize` off a list request.
 *
 * Returns `null` when the caller asked for neither — those callers still get
 * the complete list. That matters: kanban boards, the follow-up calendar and
 * every stat row are computed across ALL rows, so they must not be silently
 * truncated to the first page.
 */
export function readPageParams(
  req: Request,
  defaultSize = DEFAULT_SIZE,
  maxSize = MAX_SIZE,
): PageParams | null {
  if (req.query.page === undefined && req.query.pageSize === undefined) return null;
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(maxSize, Math.max(1, Number(req.query.pageSize) || defaultSize));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

/**
 * One envelope for both modes: a paginated caller gets the totals it needs to
 * render a pager, everyone else gets the shape they always got.
 */
export function pageResponse<T>(items: T[], total: number, params: PageParams | null) {
  return params
    ? { items, page: params.page, pageSize: params.pageSize, total }
    : { items };
}

/** `{ skip, take }` for Prisma, or `{}` when the caller wants everything. */
export function pageArgs(params: PageParams | null): { skip?: number; take?: number } {
  return params ? { skip: params.skip, take: params.take } : {};
}

/** Case-insensitive "contains" across several columns, for a search box. */
export function searchFilter(term: string | undefined, fields: string[]) {
  const q = term?.trim();
  if (!q) return undefined;
  return {
    OR: fields.map((field) => ({
      [field]: { contains: q, mode: 'insensitive' as const },
    })),
  };
}
