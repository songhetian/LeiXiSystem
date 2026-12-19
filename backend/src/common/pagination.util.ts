export interface PaginationOptions {
  maxPageSize?: number;
  defaultPageSize?: number;
}

export interface PaginationResult {
  page: number;
  pageSize: number;
}

const DEFAULT_MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

export function parsePagination(
  params: { page?: string | number; pageSize?: string | number },
  options: PaginationOptions = {},
): PaginationResult {
  const maxPageSize = options.maxPageSize ?? DEFAULT_MAX_PAGE_SIZE;
  const defaultPageSize = options.defaultPageSize ?? DEFAULT_PAGE_SIZE;

  const normalize = (raw: string | number | undefined, fallback: number): number => {
    const parsed = typeof raw === 'number' ? raw : parseInt(raw ?? '', 10);
    // 非有限值（NaN / Infinity）或 <1 一律回退默认，避免把 Infinity / 小数传给数据库
    if (!Number.isFinite(parsed) || parsed < 1) return fallback;
    return Math.floor(parsed);
  };

  const page = normalize(params.page, 1);
  let pageSize = normalize(params.pageSize, defaultPageSize);
  if (pageSize > maxPageSize) pageSize = maxPageSize;

  return { page, pageSize };
}
