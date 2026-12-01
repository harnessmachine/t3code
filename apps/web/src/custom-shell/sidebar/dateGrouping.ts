export const SIDEBAR_DATE_WINDOW_DAYS = 4;

export type DateBucketId = "today" | "yesterday" | "earlier";

export interface DateGroupedThreads<T> {
  buckets: Array<{ id: DateBucketId; threads: T[] }>;
  hiddenOlderThreads: T[];
}

const MS_PER_DAY = 86_400_000;
const BUCKET_ORDER: readonly DateBucketId[] = ["today", "yesterday", "earlier"];

function parseCreatedAtMs(createdAt: string): number {
  const parsed = Date.parse(createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Maps a timestamp to an integer local calendar day index using Date.UTC(y, m, d).
 * Using UTC midnight for the local Y/M/D eliminates ±1 day errors across DST transitions.
 */
function localCalendarDayNumber(timestampMs: number): number {
  const date = new Date(timestampMs);
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY);
}

function compareThreadsCreatedDesc<T extends { id: string; createdAt: string }>(
  left: { readonly thread: T; readonly createdAtMs: number },
  right: { readonly thread: T; readonly createdAtMs: number },
): number {
  if (right.createdAtMs !== left.createdAtMs) {
    return right.createdAtMs - left.createdAtMs;
  }
  const localeOrder = right.thread.id.localeCompare(left.thread.id);
  if (localeOrder !== 0) {
    return localeOrder;
  }
  if (left.thread.id < right.thread.id) return 1;
  if (left.thread.id > right.thread.id) return -1;
  return 0;
}

export function groupThreadsByCreatedDate<T extends { id: string; createdAt: string }>(options: {
  readonly threads: readonly T[];
  readonly nowMs: number;
  readonly windowDays?: number | undefined;
  readonly activeThreadKey?: string | null | undefined;
  readonly getThreadKey?: ((thread: T) => string) | undefined;
  readonly showOlder?: boolean | undefined;
}): DateGroupedThreads<T> {
  const {
    threads,
    nowMs,
    windowDays = SIDEBAR_DATE_WINDOW_DAYS,
    activeThreadKey = null,
    getThreadKey,
    showOlder = false,
  } = options;

  const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : 0;
  const effectiveWindowDays = Number.isFinite(windowDays)
    ? Math.max(1, Math.floor(windowDays))
    : SIDEBAR_DATE_WINDOW_DAYS;
  const nowDay = localCalendarDayNumber(effectiveNowMs);

  const sortedEntries = threads
    .map((thread) => ({
      thread,
      createdAtMs: parseCreatedAtMs(thread.createdAt),
    }))
    .toSorted(compareThreadsCreatedDesc);

  const groupedByBucket: Record<DateBucketId, T[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  };
  const hiddenOlderThreads: T[] = [];

  for (const { thread, createdAtMs } of sortedEntries) {
    const rawDayOffset = nowDay - localCalendarDayNumber(createdAtMs);
    const dayOffset = rawDayOffset < 0 ? 0 : rawDayOffset;

    if (dayOffset >= effectiveWindowDays) {
      const threadKey = getThreadKey ? getThreadKey(thread) : thread.id;
      const isActive = activeThreadKey !== null && threadKey === activeThreadKey;
      if (showOlder || isActive) {
        groupedByBucket.earlier.push(thread);
      } else {
        hiddenOlderThreads.push(thread);
      }
      continue;
    }

    if (dayOffset === 0) {
      groupedByBucket.today.push(thread);
    } else if (dayOffset === 1) {
      groupedByBucket.yesterday.push(thread);
    } else {
      groupedByBucket.earlier.push(thread);
    }
  }

  const buckets: Array<{ id: DateBucketId; threads: T[] }> = [];
  for (const id of BUCKET_ORDER) {
    const bucketThreads = groupedByBucket[id];
    if (bucketThreads.length > 0) {
      buckets.push({ id, threads: bucketThreads });
    }
  }

  return {
    buckets,
    hiddenOlderThreads,
  };
}
