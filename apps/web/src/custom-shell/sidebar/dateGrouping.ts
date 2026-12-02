export const SIDEBAR_DATE_WINDOW_DAYS = 4;

export type DateBucketId = "today" | "yesterday" | "earlier";

export interface DateGroupedThreads<T> {
  buckets: Array<{ id: DateBucketId; threads: T[] }>;
  hiddenOlderThreads: T[];
  hiddenOlderCount: number;
  visibleThreads: T[];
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

function normalizeWindowDays(windowDays: number): number {
  return Number.isFinite(windowDays)
    ? Math.max(1, Math.floor(windowDays))
    : SIDEBAR_DATE_WINDOW_DAYS;
}

function resolveCalendarDayOffset(createdAtMs: number, nowDay: number): number {
  const rawDayOffset = nowDay - localCalendarDayNumber(createdAtMs);
  return rawDayOffset < 0 ? 0 : rawDayOffset;
}

export function isWithinDateWindow(
  createdAt: string,
  nowMs: number,
  windowDays: number = SIDEBAR_DATE_WINDOW_DAYS,
): boolean {
  const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : 0;
  const effectiveWindowDays = normalizeWindowDays(windowDays);
  const nowDay = localCalendarDayNumber(effectiveNowMs);
  const dayOffset = resolveCalendarDayOffset(parseCreatedAtMs(createdAt), nowDay);
  return dayOffset < effectiveWindowDays;
}

export function resolveDateBucketVisibleThreads<T extends { id: string }>(options: {
  readonly threads: readonly T[];
  readonly collapsed: boolean;
  readonly activeThreadKey?: string | null | undefined;
  readonly getThreadKey?: ((thread: T) => string) | undefined;
}): readonly T[] {
  const { threads, collapsed, activeThreadKey = null, getThreadKey } = options;
  if (!collapsed) {
    return threads;
  }
  if (activeThreadKey === null) {
    return [];
  }
  const activeThread = threads.find(
    (thread) => (getThreadKey ? getThreadKey(thread) : thread.id) === activeThreadKey,
  );
  return activeThread === undefined ? [] : [activeThread];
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

export function groupThreadsByCreatedDate<
  T extends { id: string; createdAt: string; updatedAt?: string | null | undefined },
>(options: {
  readonly threads: readonly T[];
  readonly nowMs: number;
  readonly windowDays?: number | undefined;
  readonly activeThreadKey?: string | null | undefined;
  readonly getThreadKey?: ((thread: T) => string) | undefined;
  readonly getTimestamp?: ((thread: T) => string | null | undefined) | undefined;
  readonly showOlder?: boolean | undefined;
  readonly collapsedBuckets?: ReadonlySet<string> | undefined;
}): DateGroupedThreads<T> {
  const {
    threads,
    nowMs,
    windowDays = SIDEBAR_DATE_WINDOW_DAYS,
    activeThreadKey = null,
    getThreadKey,
    getTimestamp,
    showOlder = false,
    collapsedBuckets,
  } = options;

  const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : 0;
  const effectiveWindowDays = normalizeWindowDays(windowDays);
  const nowDay = localCalendarDayNumber(effectiveNowMs);

  const sortedEntries = threads
    .map((thread) => {
      const effectiveTimestamp = getTimestamp?.(thread) ?? thread.updatedAt ?? thread.createdAt;
      return {
        thread,
        createdAtMs: parseCreatedAtMs(effectiveTimestamp),
      };
    })
    .toSorted(compareThreadsCreatedDesc);

  const groupedByBucket: Record<DateBucketId, T[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  };
  const hiddenOlderThreads: T[] = [];
  let hiddenOlderCount = 0;

  for (const { thread, createdAtMs } of sortedEntries) {
    const dayOffset = resolveCalendarDayOffset(createdAtMs, nowDay);

    if (dayOffset >= effectiveWindowDays) {
      const threadKey = getThreadKey ? getThreadKey(thread) : thread.id;
      const isActive = activeThreadKey !== null && threadKey === activeThreadKey;
      if (isActive) {
        groupedByBucket.earlier.push(thread);
      } else {
        hiddenOlderCount += 1;
        if (showOlder) {
          groupedByBucket.earlier.push(thread);
        } else {
          hiddenOlderThreads.push(thread);
        }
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
  const visibleThreads: T[] = [];
  for (const id of BUCKET_ORDER) {
    const bucketThreads = groupedByBucket[id];
    if (bucketThreads.length > 0) {
      buckets.push({ id, threads: bucketThreads });
      const rendered = resolveDateBucketVisibleThreads({
        threads: bucketThreads,
        collapsed: collapsedBuckets?.has(id) ?? false,
        activeThreadKey,
        getThreadKey,
      });
      for (const thread of rendered) {
        visibleThreads.push(thread);
      }
    }
  }

  return {
    buckets,
    hiddenOlderThreads,
    hiddenOlderCount,
    visibleThreads,
  };
}
