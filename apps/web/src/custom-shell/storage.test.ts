import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_SIDEBAR_DATE_MODE,
  DEFAULT_SIDEBAR_WORKING_TOP_EXPANDED,
  MAX_EXPANDED_SUBAGENT_BRANCHES,
  SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY,
  SIDEBAR_DATE_MODE_KEY,
  SIDEBAR_EXPANDED_BRANCHES_KEY,
  SIDEBAR_WORKING_TOP_EXPANDED_KEY,
  normalizeExpandedBranches,
  readCollapsedDateBuckets,
  readExpandedSubagentBranches,
  readSidebarDateMode,
  readSidebarWorkingTopExpanded,
  setExpandedBranchInList,
  toggleCollapsedBucketInList,
  toggleExpandedBranchInList,
  useCollapsedDateBuckets,
  useExpandedSubagentBranches,
  useSidebarDateMode,
  useSidebarWorkingTopExpanded,
  writeCollapsedDateBuckets,
  writeExpandedSubagentBranches,
  writeSidebarDateMode,
  writeSidebarWorkingTopExpanded,
} from "./storage";

function createStorage(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("custom-shell storage", () => {
  let storage: Storage;

  beforeEach(() => {
    storage = createStorage();
    vi.stubGlobal("window", {
      localStorage: storage,
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses expected defaults when storage is empty", () => {
    expect(readSidebarDateMode()).toBe(DEFAULT_SIDEBAR_DATE_MODE);
    expect(readSidebarDateMode()).toBe(true);
    expect(readSidebarWorkingTopExpanded()).toBe(DEFAULT_SIDEBAR_WORKING_TOP_EXPANDED);
    expect(readSidebarWorkingTopExpanded()).toBe(true);
    expect(readCollapsedDateBuckets()).toEqual([]);
    expect(readExpandedSubagentBranches()).toEqual([]);
  });

  it("persists boolean and collapsed date bucket preferences under custom-shell keys", () => {
    writeSidebarDateMode(false);
    writeSidebarWorkingTopExpanded(false);
    writeCollapsedDateBuckets(["today", "older"]);

    expect(storage.getItem(SIDEBAR_DATE_MODE_KEY)).toBe("false");
    expect(storage.getItem(SIDEBAR_WORKING_TOP_EXPANDED_KEY)).toBe("false");
    expect(storage.getItem(SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY)).toBe('["today","older"]');

    expect(readSidebarDateMode()).toBe(false);
    expect(readSidebarWorkingTopExpanded()).toBe(false);
    expect(readCollapsedDateBuckets()).toEqual(["today", "older"]);

    expect(toggleCollapsedBucketInList(["today"], "today")).toEqual([]);
    expect(toggleCollapsedBucketInList(["today"], "yesterday")).toEqual(["today", "yesterday"]);
  });

  it("enforces an LRU cap of 50 keys for expanded subagent branches", () => {
    expect(MAX_EXPANDED_SUBAGENT_BRANCHES).toBe(50);

    let keys: ReadonlyArray<string> = [];
    for (let index = 1; index <= 55; index += 1) {
      keys = toggleExpandedBranchInList(keys, `thread-${index}`);
    }

    expect(keys).toHaveLength(50);
    expect(keys[0]).toBe("thread-6");
    expect(keys[49]).toBe("thread-55");

    // Re-expanding an existing key promotes it to the most recent slot without duplicating.
    const promoted = setExpandedBranchInList(keys, "thread-6", true);
    expect(promoted).toHaveLength(50);
    expect(promoted[0]).toBe("thread-7");
    expect(promoted[49]).toBe("thread-6");

    // Toggling an already-expanded key removes it.
    const collapsed = toggleExpandedBranchInList(promoted, "thread-6");
    expect(collapsed).toHaveLength(49);
    expect(collapsed).not.toContain("thread-6");
  });

  it("deduplicates and truncates persisted expanded branch lists to 50 entries", () => {
    const oversized = Array.from({ length: 60 }, (_, index) => `t-${index + 1}`);
    oversized.push("t-1"); // duplicate of oldest should move to newest

    const normalized = normalizeExpandedBranches(oversized);
    expect(normalized).toHaveLength(50);
    expect(normalized[49]).toBe("t-1");
    expect(normalized[0]).toBe("t-12");

    writeExpandedSubagentBranches(oversized);
    expect(readExpandedSubagentBranches()).toEqual(normalized);
    expect(JSON.parse(storage.getItem(SIDEBAR_EXPANDED_BRANCHES_KEY) ?? "[]")).toHaveLength(50);
  });

  it("exports React hooks for all custom-shell storage preferences", () => {
    expect(typeof useSidebarDateMode).toBe("function");
    expect(typeof useSidebarWorkingTopExpanded).toBe("function");
    expect(typeof useCollapsedDateBuckets).toBe("function");
    expect(typeof useExpandedSubagentBranches).toBe("function");
  });
});
