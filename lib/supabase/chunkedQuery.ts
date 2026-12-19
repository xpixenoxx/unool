export interface ChunkedQueryError {
  message?: string;
  code?: string;
}

export interface ChunkedQueryResult<TRow> {
  data: TRow[];
  error: ChunkedQueryError | null;
}

export interface QueryInChunksOptions {
  concurrency?: number;
}

export interface PlatformPostLike {
  last_synced_at?: string | null;
  created_at?: string | null;
  engagement?: Record<string, unknown> | null;
}

/**
 * Deduplicates items (preserving first-seen order) and splits them into
 * bounded chunks so PostgREST GET `.in(...)` query strings stay well below
 * gateway/Cloudflare URL length limits.
 */
export function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const seen = new Set<T>();
  const unique: T[] = [];

  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      unique.push(item);
    }
  }

  const chunks: T[][] = [];
  for (let i = 0; i < unique.length; i += safeSize) {
    chunks.push(unique.slice(i, i + safeSize));
  }
  return chunks;
}

/**
 * Runs a batched PostgREST `.in(...)` fetcher with bounded concurrency so
 * Cloudflare Workers stays safely under its 6-concurrent-fetch limit.
 * Preserves all rows returned from successful chunks and surfaces the first error.
 */
export async function queryInChunks<TId, TRow>(
  ids: readonly TId[],
  chunkSize: number,
  fetcher: (
    chunk: TId[]
  ) => PromiseLike<{ data: TRow[] | null; error: ChunkedQueryError | null }>,
  options: QueryInChunksOptions = {}
): Promise<ChunkedQueryResult<TRow>> {
  const chunks = chunkArray(ids, chunkSize);
  if (chunks.length === 0) {
    return { data: [], error: null };
  }

  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 3));
  const data: TRow[] = [];
  let firstError: ChunkedQueryError | null = null;

  for (let i = 0; i < chunks.length; i += concurrency) {
    const batch = chunks.slice(i, i + concurrency);
    const results = await Promise.all(batch.map((chunk) => fetcher(chunk)));

    for (const res of results) {
      if (res.error && !firstError) {
        firstError = res.error;
      }
      if (Array.isArray(res.data) && res.data.length > 0) {
        data.push(...res.data);
      }
    }
  }

  return { data, error: firstError };
}

function parseIsoMs(value: unknown): number {
  if (typeof value !== 'string' || value.trim().length === 0) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function getPlatformPostSyncTimestamp(row: PlatformPostLike): number {
  const engagement = row.engagement && typeof row.engagement === 'object' ? row.engagement : null;
  const candidate = row.last_synced_at ?? engagement?._lastSyncedAt ?? engagement?.syncedAt;
  return parseIsoMs(candidate);
}

function hasEngagementKeys(row: PlatformPostLike): boolean {
  if (!row.engagement || typeof row.engagement !== 'object') return false;
  return Object.keys(row.engagement).length > 0;
}

/**
 * Selects the best `platform_posts` row when a variant has duplicate records.
 * Prefers the latest valid sync timestamp, then non-empty engagement, then newest `created_at`.
 */
export function selectPrimaryPlatformPost<T extends PlatformPostLike>(
  rows: readonly T[]
): T | undefined {
  if (rows.length === 0) return undefined;
  if (rows.length === 1) return rows[0];

  let best = rows[0];
  let bestSyncedMs = getPlatformPostSyncTimestamp(best);
  let bestHasEng = hasEngagementKeys(best);
  let bestCreatedMs = parseIsoMs(best.created_at);

  for (let i = 1; i < rows.length; i++) {
    const candidate = rows[i];
    const candSyncedMs = getPlatformPostSyncTimestamp(candidate);
    const candHasEng = hasEngagementKeys(candidate);
    const candCreatedMs = parseIsoMs(candidate.created_at);

    const isBetter =
      candSyncedMs > bestSyncedMs ||
      (candSyncedMs === bestSyncedMs && candHasEng && !bestHasEng) ||
      (candSyncedMs === bestSyncedMs &&
        candHasEng === bestHasEng &&
        candCreatedMs > bestCreatedMs);

    if (isBetter) {
      best = candidate;
      bestSyncedMs = candSyncedMs;
      bestHasEng = candHasEng;
      bestCreatedMs = candCreatedMs;
    }
  }

  return best;
}
