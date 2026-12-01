import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";

export const SIDEBAR_DATE_MODE_KEY = "t3code:custom-shell:sidebar-date-mode";
export const SIDEBAR_WORKING_TOP_EXPANDED_KEY = "t3code:custom-shell:working-top-expanded";
export const SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY = "t3code:custom-shell:collapsed-date-buckets";
export const SIDEBAR_EXPANDED_BRANCHES_KEY = "t3code:custom-shell:expanded-branches";

export const DEFAULT_SIDEBAR_DATE_MODE = true;
export const DEFAULT_SIDEBAR_WORKING_TOP_EXPANDED = true;
export const MAX_EXPANDED_SUBAGENT_BRANCHES = 50;

const StringArraySchema = Schema.Array(Schema.String);
const EMPTY_STRING_ARRAY: ReadonlyArray<string> = [];

/**
 * Deduplicates thread keys while keeping the most recent occurrence at the end,
 * then caps the list to the latest `maxEntries` (LRU eviction from the front).
 */
export function normalizeExpandedBranches(
  keys: ReadonlyArray<string>,
  maxEntries: number = MAX_EXPANDED_SUBAGENT_BRANCHES,
): ReadonlyArray<string> {
  if (maxEntries <= 0 || keys.length === 0) {
    return EMPTY_STRING_ARRAY;
  }

  const seen = new Set<string>();
  const reversedUnique: Array<string> = [];

  for (let index = keys.length - 1; index >= 0; index -= 1) {
    const key = keys[index];
    if (key === undefined || key.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    reversedUnique.push(key);
    if (reversedUnique.length >= maxEntries) {
      break;
    }
  }

  reversedUnique.reverse();
  return reversedUnique;
}

export function toggleExpandedBranchInList(
  current: ReadonlyArray<string>,
  threadKey: string,
  maxEntries: number = MAX_EXPANDED_SUBAGENT_BRANCHES,
): ReadonlyArray<string> {
  if (threadKey.length === 0) {
    return normalizeExpandedBranches(current, maxEntries);
  }
  const normalized = normalizeExpandedBranches(current, maxEntries);
  if (normalized.includes(threadKey)) {
    return normalized.filter((entry) => entry !== threadKey);
  }
  return normalizeExpandedBranches([...normalized, threadKey], maxEntries);
}

export function setExpandedBranchInList(
  current: ReadonlyArray<string>,
  threadKey: string,
  expanded: boolean,
  maxEntries: number = MAX_EXPANDED_SUBAGENT_BRANCHES,
): ReadonlyArray<string> {
  if (threadKey.length === 0) {
    return normalizeExpandedBranches(current, maxEntries);
  }
  const withoutKey = current.filter((entry) => entry !== threadKey);
  if (!expanded) {
    return normalizeExpandedBranches(withoutKey, maxEntries);
  }
  return normalizeExpandedBranches([...withoutKey, threadKey], maxEntries);
}

export function toggleCollapsedBucketInList(
  current: ReadonlyArray<string>,
  bucketId: string,
): ReadonlyArray<string> {
  if (bucketId.length === 0) {
    return current;
  }
  if (current.includes(bucketId)) {
    return current.filter((entry) => entry !== bucketId);
  }
  return [...current, bucketId];
}

export function readSidebarDateMode(): boolean {
  return readLocalStorageValue(SIDEBAR_DATE_MODE_KEY, DEFAULT_SIDEBAR_DATE_MODE, Schema.Boolean);
}

export function writeSidebarDateMode(value: boolean | ((current: boolean) => boolean)): void {
  writeLocalStorageValue(SIDEBAR_DATE_MODE_KEY, value, DEFAULT_SIDEBAR_DATE_MODE, Schema.Boolean);
}

export function readSidebarWorkingTopExpanded(): boolean {
  return readLocalStorageValue(
    SIDEBAR_WORKING_TOP_EXPANDED_KEY,
    DEFAULT_SIDEBAR_WORKING_TOP_EXPANDED,
    Schema.Boolean,
  );
}

export function writeSidebarWorkingTopExpanded(
  value: boolean | ((current: boolean) => boolean),
): void {
  writeLocalStorageValue(
    SIDEBAR_WORKING_TOP_EXPANDED_KEY,
    value,
    DEFAULT_SIDEBAR_WORKING_TOP_EXPANDED,
    Schema.Boolean,
  );
}

export function readCollapsedDateBuckets(): ReadonlyArray<string> {
  return readLocalStorageValue(
    SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY,
    EMPTY_STRING_ARRAY,
    StringArraySchema,
  );
}

export function writeCollapsedDateBuckets(
  value: ReadonlyArray<string> | ((current: ReadonlyArray<string>) => ReadonlyArray<string>),
): void {
  writeLocalStorageValue(
    SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY,
    value,
    EMPTY_STRING_ARRAY,
    StringArraySchema,
  );
}

export function readExpandedSubagentBranches(): ReadonlyArray<string> {
  const stored = readLocalStorageValue(
    SIDEBAR_EXPANDED_BRANCHES_KEY,
    EMPTY_STRING_ARRAY,
    StringArraySchema,
  );
  return normalizeExpandedBranches(stored);
}

export function writeExpandedSubagentBranches(
  value: ReadonlyArray<string> | ((current: ReadonlyArray<string>) => ReadonlyArray<string>),
): void {
  writeLocalStorageValue(
    SIDEBAR_EXPANDED_BRANCHES_KEY,
    (current) => {
      const next = typeof value === "function" ? value(normalizeExpandedBranches(current)) : value;
      return normalizeExpandedBranches(next);
    },
    EMPTY_STRING_ARRAY,
    StringArraySchema,
  );
}

export function useSidebarDateMode(): [
  boolean,
  (value: boolean | ((val: boolean) => boolean)) => void,
] {
  return useLocalStorage(SIDEBAR_DATE_MODE_KEY, DEFAULT_SIDEBAR_DATE_MODE, Schema.Boolean);
}

export function useSidebarWorkingTopExpanded(): [
  boolean,
  (value: boolean | ((val: boolean) => boolean)) => void,
] {
  return useLocalStorage(
    SIDEBAR_WORKING_TOP_EXPANDED_KEY,
    DEFAULT_SIDEBAR_WORKING_TOP_EXPANDED,
    Schema.Boolean,
  );
}

export interface CollapsedDateBucketsState {
  readonly collapsedBucketIds: ReadonlyArray<string>;
  readonly isCollapsed: (bucketId: string) => boolean;
  readonly toggleBucket: (bucketId: string) => void;
  readonly setBucketCollapsed: (bucketId: string, collapsed: boolean) => void;
  readonly setCollapsedBucketIds: (
    value: ReadonlyArray<string> | ((current: ReadonlyArray<string>) => ReadonlyArray<string>),
  ) => void;
}

export function useCollapsedDateBuckets(): CollapsedDateBucketsState {
  const [collapsedBucketIds, setCollapsedBucketIds] = useLocalStorage(
    SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY,
    EMPTY_STRING_ARRAY,
    StringArraySchema,
  );

  const collapsedSet = new Set(collapsedBucketIds);

  const isCollapsed = (bucketId: string) => collapsedSet.has(bucketId);

  const toggleBucket = (bucketId: string) => {
    setCollapsedBucketIds((current) => toggleCollapsedBucketInList(current, bucketId));
  };

  const setBucketCollapsed = (bucketId: string, collapsed: boolean) => {
    if (bucketId.length === 0) return;
    setCollapsedBucketIds((current) => {
      const exists = current.includes(bucketId);
      if (collapsed) {
        return exists ? current : [...current, bucketId];
      }
      return exists ? current.filter((entry) => entry !== bucketId) : current;
    });
  };

  return {
    collapsedBucketIds,
    isCollapsed,
    toggleBucket,
    setBucketCollapsed,
    setCollapsedBucketIds,
  };
}

export interface ExpandedSubagentBranchesState {
  readonly expandedBranchKeys: ReadonlyArray<string>;
  readonly isExpanded: (threadKey: string) => boolean;
  readonly toggleBranch: (threadKey: string) => void;
  readonly setBranchExpanded: (threadKey: string, expanded: boolean) => void;
  readonly setExpandedBranchKeys: (
    value: ReadonlyArray<string> | ((current: ReadonlyArray<string>) => ReadonlyArray<string>),
  ) => void;
}

export function useExpandedSubagentBranches(): ExpandedSubagentBranchesState {
  const [rawExpandedKeys, setRawExpandedKeys] = useLocalStorage(
    SIDEBAR_EXPANDED_BRANCHES_KEY,
    EMPTY_STRING_ARRAY,
    StringArraySchema,
  );

  const expandedBranchKeys = normalizeExpandedBranches(rawExpandedKeys);
  const expandedSet = new Set(expandedBranchKeys);

  const isExpanded = (threadKey: string) => expandedSet.has(threadKey);

  const setExpandedBranchKeys = (
    value: ReadonlyArray<string> | ((current: ReadonlyArray<string>) => ReadonlyArray<string>),
  ) => {
    setRawExpandedKeys((current) => {
      const normalizedCurrent = normalizeExpandedBranches(current);
      const next = typeof value === "function" ? value(normalizedCurrent) : value;
      return normalizeExpandedBranches(next);
    });
  };

  const toggleBranch = (threadKey: string) => {
    setRawExpandedKeys((current) => toggleExpandedBranchInList(current, threadKey));
  };

  const setBranchExpanded = (threadKey: string, expanded: boolean) => {
    setRawExpandedKeys((current) => setExpandedBranchInList(current, threadKey, expanded));
  };

  return {
    expandedBranchKeys,
    isExpanded,
    toggleBranch,
    setBranchExpanded,
    setExpandedBranchKeys,
  };
}
