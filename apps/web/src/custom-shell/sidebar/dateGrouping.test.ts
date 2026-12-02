import { describe, expect, it } from "vite-plus/test";

import {
  groupThreadsByCreatedDate,
  isWithinDateWindow,
  SIDEBAR_DATE_WINDOW_DAYS,
  type DateBucketId,
  type DateGroupedThreads,
} from "./dateGrouping";

interface TestThread {
  readonly id: string;
  readonly key?: string;
  readonly createdAt: string;
}

function localIso(
  year: number,
  monthIndex: number,
  day: number,
  hour = 12,
  minute = 0,
  second = 0,
): string {
  return new Date(year, monthIndex, day, hour, minute, second).toISOString();
}

function localMs(
  year: number,
  monthIndex: number,
  day: number,
  hour = 12,
  minute = 0,
  second = 0,
): number {
  return new Date(year, monthIndex, day, hour, minute, second).getTime();
}

function bucketIds<T>(result: DateGroupedThreads<T>): DateBucketId[] {
  return result.buckets.map((bucket) => bucket.id);
}

describe("groupThreadsByCreatedDate", () => {
  it("uses a 4-day default window", () => {
    expect(SIDEBAR_DATE_WINDOW_DAYS).toBe(4);
  });

  it("groups threads into today, yesterday, earlier (days 2..3) and hides day >= 4", () => {
    const nowMs = localMs(2026, 11, 10, 15, 0, 0);
    const threads: TestThread[] = [
      { id: "day-4", createdAt: localIso(2026, 11, 6, 23, 59, 59) },
      { id: "day-3", createdAt: localIso(2026, 11, 7, 0, 0, 1) },
      { id: "day-2", createdAt: localIso(2026, 11, 8, 9, 30, 0) },
      { id: "day-1", createdAt: localIso(2026, 11, 9, 18, 0, 0) },
      { id: "day-0", createdAt: localIso(2026, 11, 10, 8, 0, 0) },
      { id: "day-10", createdAt: localIso(2026, 10, 30, 12, 0, 0) },
    ];

    const result = groupThreadsByCreatedDate({ threads, nowMs });

    expect(bucketIds(result)).toEqual(["today", "yesterday", "earlier"]);
    expect(result.buckets[0]?.threads.map((t) => t.id)).toEqual(["day-0"]);
    expect(result.buckets[1]?.threads.map((t) => t.id)).toEqual(["day-1"]);
    expect(result.buckets[2]?.threads.map((t) => t.id)).toEqual(["day-2", "day-3"]);
    expect(result.hiddenOlderThreads.map((t) => t.id)).toEqual(["day-4", "day-10"]);
  });

  it("respects local midnight boundaries even when timestamps are 2 seconds apart", () => {
    const nowMs = localMs(2026, 5, 15, 0, 0, 1);
    const threads: TestThread[] = [
      { id: "after-midnight", createdAt: localIso(2026, 5, 15, 0, 0, 0) },
      { id: "before-midnight", createdAt: localIso(2026, 5, 14, 23, 59, 59) },
    ];

    const result = groupThreadsByCreatedDate({ threads, nowMs });

    expect(bucketIds(result)).toEqual(["today", "yesterday"]);
    expect(result.buckets[0]?.threads.map((t) => t.id)).toEqual(["after-midnight"]);
    expect(result.buckets[1]?.threads.map((t) => t.id)).toEqual(["before-midnight"]);
  });

  it("handles spring-forward and fall-back DST calendar transitions accurately", () => {
    // Spring DST window (March)
    const springNowMs = localMs(2026, 2, 10, 0, 30, 0);
    const springResult = groupThreadsByCreatedDate({
      nowMs: springNowMs,
      threads: [
        { id: "spring-today", createdAt: localIso(2026, 2, 10, 0, 10, 0) },
        { id: "spring-yesterday", createdAt: localIso(2026, 2, 9, 0, 10, 0) },
        { id: "spring-day2", createdAt: localIso(2026, 2, 8, 0, 10, 0) },
        { id: "spring-day3", createdAt: localIso(2026, 2, 7, 23, 50, 0) },
        { id: "spring-day4", createdAt: localIso(2026, 2, 6, 23, 50, 0) },
      ],
    });

    expect(bucketIds(springResult)).toEqual(["today", "yesterday", "earlier"]);
    expect(springResult.buckets[0]?.threads.map((t) => t.id)).toEqual(["spring-today"]);
    expect(springResult.buckets[1]?.threads.map((t) => t.id)).toEqual(["spring-yesterday"]);
    expect(springResult.buckets[2]?.threads.map((t) => t.id)).toEqual([
      "spring-day2",
      "spring-day3",
    ]);
    expect(springResult.hiddenOlderThreads.map((t) => t.id)).toEqual(["spring-day4"]);

    // Fall DST window (November)
    const fallNowMs = localMs(2026, 10, 3, 0, 30, 0);
    const fallResult = groupThreadsByCreatedDate({
      nowMs: fallNowMs,
      threads: [
        { id: "fall-today", createdAt: localIso(2026, 10, 3, 0, 15, 0) },
        { id: "fall-yesterday", createdAt: localIso(2026, 10, 2, 0, 15, 0) },
        { id: "fall-day2", createdAt: localIso(2026, 10, 1, 0, 15, 0) },
        { id: "fall-day3", createdAt: localIso(2026, 9, 31, 23, 55, 0) },
        { id: "fall-day4", createdAt: localIso(2026, 9, 30, 23, 55, 0) },
      ],
    });

    expect(bucketIds(fallResult)).toEqual(["today", "yesterday", "earlier"]);
    expect(fallResult.buckets[2]?.threads.map((t) => t.id)).toEqual(["fall-day2", "fall-day3"]);
    expect(fallResult.hiddenOlderThreads.map((t) => t.id)).toEqual(["fall-day4"]);
  });

  it("clamps future timestamps into today", () => {
    const nowMs = localMs(2026, 11, 10, 12, 0, 0);
    const threads: TestThread[] = [
      { id: "future", createdAt: localIso(2026, 11, 12, 12, 0, 0) },
      { id: "now", createdAt: localIso(2026, 11, 10, 11, 0, 0) },
    ];

    const result = groupThreadsByCreatedDate({ threads, nowMs });

    expect(bucketIds(result)).toEqual(["today"]);
    expect(result.buckets[0]?.threads.map((t) => t.id)).toEqual(["future", "now"]);
  });

  it("treats invalid createdAt timestamps as epoch 0 and hides them unless showOlder", () => {
    const nowMs = localMs(2026, 11, 10, 12, 0, 0);
    const threads: TestThread[] = [
      { id: "valid-today", createdAt: localIso(2026, 11, 10, 10, 0, 0) },
      { id: "invalid-a", createdAt: "not-a-timestamp" },
      { id: "invalid-b", createdAt: "" },
    ];

    const collapsed = groupThreadsByCreatedDate({ threads, nowMs });
    expect(bucketIds(collapsed)).toEqual(["today"]);
    expect(collapsed.hiddenOlderThreads.map((t) => t.id)).toEqual(["invalid-b", "invalid-a"]);

    const expanded = groupThreadsByCreatedDate({ threads, nowMs, showOlder: true });
    expect(bucketIds(expanded)).toEqual(["today", "earlier"]);
    expect(expanded.buckets[1]?.threads.map((t) => t.id)).toEqual(["invalid-b", "invalid-a"]);
    expect(expanded.hiddenOlderThreads).toEqual([]);
  });

  it("sorts strictly by createdAt DESC with a deterministic id DESC tie-breaker", () => {
    const nowMs = localMs(2026, 11, 10, 18, 0, 0);
    const sameTime = localIso(2026, 11, 10, 12, 0, 0);
    const threads: TestThread[] = [
      { id: "thread-a", createdAt: sameTime },
      { id: "thread-c", createdAt: sameTime },
      { id: "thread-b", createdAt: sameTime },
      { id: "thread-newer", createdAt: localIso(2026, 11, 10, 14, 0, 0) },
      { id: "thread-older", createdAt: localIso(2026, 11, 10, 9, 0, 0) },
    ];

    const result = groupThreadsByCreatedDate({ threads, nowMs });

    expect(result.buckets[0]?.threads.map((t) => t.id)).toEqual([
      "thread-newer",
      "thread-c",
      "thread-b",
      "thread-a",
      "thread-older",
    ]);
  });

  it("keeps activeThreadKey visible in earlier even when older than windowDays", () => {
    const nowMs = localMs(2026, 11, 10, 12, 0, 0);
    const threads: TestThread[] = [
      { id: "recent-earlier", key: "env:recent-earlier", createdAt: localIso(2026, 11, 8, 12, 0) },
      { id: "old-active", key: "env:old-active", createdAt: localIso(2026, 10, 1, 12, 0) },
      { id: "old-hidden", key: "env:old-hidden", createdAt: localIso(2026, 10, 5, 12, 0) },
    ];

    const result = groupThreadsByCreatedDate({
      threads,
      nowMs,
      activeThreadKey: "env:old-active",
      getThreadKey: (thread) => thread.key ?? thread.id,
    });

    expect(bucketIds(result)).toEqual(["earlier"]);
    expect(result.buckets[0]?.threads.map((t) => t.id)).toEqual(["recent-earlier", "old-active"]);
    expect(result.hiddenOlderThreads.map((t) => t.id)).toEqual(["old-hidden"]);
  });

  it("places all older threads into earlier in createdAt DESC order when showOlder is true", () => {
    const nowMs = localMs(2026, 11, 10, 12, 0, 0);
    const threads: TestThread[] = [
      { id: "today-1", createdAt: localIso(2026, 11, 10, 9, 0) },
      { id: "earlier-1", createdAt: localIso(2026, 11, 8, 9, 0) },
      { id: "old-1", createdAt: localIso(2026, 11, 1, 9, 0) },
      { id: "old-2", createdAt: localIso(2026, 11, 5, 9, 0) },
    ];

    const result = groupThreadsByCreatedDate({ threads, nowMs, showOlder: true });

    expect(bucketIds(result)).toEqual(["today", "earlier"]);
    expect(result.buckets[1]?.threads.map((t) => t.id)).toEqual(["earlier-1", "old-2", "old-1"]);
    expect(result.hiddenOlderThreads).toEqual([]);
  });

  it("omits empty buckets when only older hidden threads exist", () => {
    const nowMs = localMs(2026, 11, 10, 12, 0, 0);
    const threads: TestThread[] = [
      { id: "old-1", createdAt: localIso(2026, 10, 1, 9, 0) },
      { id: "old-2", createdAt: localIso(2026, 10, 2, 9, 0) },
    ];

    const result = groupThreadsByCreatedDate({ threads, nowMs });

    expect(result.buckets).toEqual([]);
    expect(result.hiddenOlderThreads.map((t) => t.id)).toEqual(["old-2", "old-1"]);
    expect(result.hiddenOlderCount).toBe(2);
    expect(result.visibleThreads).toEqual([]);
  });

  it("returns hiddenOlderCount and visibleThreads respecting collapsedBuckets while preserving activeThreadKey", () => {
    const nowMs = localMs(2026, 11, 10, 12, 0, 0);
    const threads: TestThread[] = [
      { id: "today-1", createdAt: localIso(2026, 11, 10, 9, 0) },
      { id: "earlier-1", createdAt: localIso(2026, 11, 8, 9, 0) },
      { id: "old-active", createdAt: localIso(2026, 10, 1, 9, 0) },
      { id: "old-hidden", createdAt: localIso(2026, 10, 5, 9, 0) },
    ];

    const collapsedResult = groupThreadsByCreatedDate({
      threads,
      nowMs,
      activeThreadKey: "old-active",
      collapsedBuckets: new Set(["earlier"]),
    });

    expect(collapsedResult.hiddenOlderCount).toBe(1);
    expect(collapsedResult.visibleThreads.map((t) => t.id)).toEqual(["today-1", "old-active"]);

    const showOlderResult = groupThreadsByCreatedDate({
      threads,
      nowMs,
      activeThreadKey: "old-active",
      showOlder: true,
    });
    expect(showOlderResult.hiddenOlderCount).toBe(1);
    expect(showOlderResult.hiddenOlderThreads).toEqual([]);
    expect(showOlderResult.visibleThreads.map((t) => t.id)).toEqual([
      "today-1",
      "earlier-1",
      "old-hidden",
      "old-active",
    ]);
  });

  it("matches calendar day window in isWithinDateWindow across midnight and DST boundaries", () => {
    const nowMs = localMs(2026, 11, 10, 15, 0, 0);
    expect(isWithinDateWindow(localIso(2026, 11, 10, 0, 0, 1), nowMs)).toBe(true);
    expect(isWithinDateWindow(localIso(2026, 11, 7, 0, 0, 1), nowMs)).toBe(true);
    expect(isWithinDateWindow(localIso(2026, 11, 6, 23, 59, 59), nowMs)).toBe(false);
    expect(isWithinDateWindow("not-a-timestamp", nowMs)).toBe(false);
    expect(isWithinDateWindow(localIso(2026, 11, 12, 12, 0, 0), nowMs)).toBe(true);
  });

  it("sorts and buckets by latest activity timestamp when updatedAt or getTimestamp is provided", () => {
    const nowMs = localMs(2026, 11, 10, 18, 55, 0);
    const threads = [
      {
        id: "created-newer-idle",
        createdAt: localIso(2026, 11, 10, 18, 0, 0),
        updatedAt: localIso(2026, 11, 10, 18, 10, 0),
      },
      {
        id: "created-older-just-finished",
        createdAt: localIso(2026, 11, 9, 10, 0, 0),
        updatedAt: localIso(2026, 11, 10, 18, 54, 0),
      },
    ];

    const result = groupThreadsByCreatedDate({ threads, nowMs });

    expect(bucketIds(result)).toEqual(["today"]);
    expect(result.buckets[0]?.threads.map((t) => t.id)).toEqual([
      "created-older-just-finished",
      "created-newer-idle",
    ]);

    const viaCustomGetter = groupThreadsByCreatedDate({
      threads,
      nowMs,
      getTimestamp: (t) =>
        t.id === "created-newer-idle" ? localIso(2026, 11, 10, 18, 55, 0) : t.updatedAt,
    });
    expect(viaCustomGetter.buckets[0]?.threads.map((t) => t.id)).toEqual([
      "created-newer-idle",
      "created-older-just-finished",
    ]);
  });
});
