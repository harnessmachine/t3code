import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { useCollapsedDateBuckets, useSidebarWorkingTopExpanded } from "../storage";
import {
  groupThreadsByCreatedDate,
  resolveDateBucketVisibleThreads,
  SIDEBAR_DATE_WINDOW_DAYS,
  type DateBucketId,
  type DateGroupedThreads,
} from "./dateGrouping";

export interface SidebarDateGroupRowContext {
  readonly parentRowId: string;
}

export interface SidebarWorkingTopSectionProps<T extends { id: string }> {
  readonly threads: readonly T[];
  readonly activeThreadKey?: string | null | undefined;
  readonly getThreadKey?: ((thread: T) => string) | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggleExpanded?: (() => void) | undefined;
  readonly renderRow: (thread: T, context: SidebarDateGroupRowContext) => ReactNode;
  readonly className?: string | undefined;
}

export interface SidebarDateGroupsProps<T extends { id: string; createdAt: string }> {
  readonly threads: readonly T[];
  readonly nowMs: number;
  readonly activeThreadKey?: string | null | undefined;
  readonly getThreadKey?: ((thread: T) => string) | undefined;
  readonly renderRow: (thread: T, context: SidebarDateGroupRowContext) => ReactNode;
  readonly windowDays?: number | undefined;
  readonly resetScopeKey?: string | undefined;
  readonly grouped?: DateGroupedThreads<T> | undefined;
  readonly showOlder?: boolean | undefined;
  readonly onToggleShowOlder?: (() => void) | undefined;
  readonly collapsedBuckets?: ReadonlySet<string> | undefined;
  readonly onToggleBucket?: ((bucketId: DateBucketId) => void) | undefined;
  readonly className?: string | undefined;
}

const WORKING_TOP_HEADER_ROW_ID = "working-top-header";

const SECTION_HEADER_BUTTON_CLASS_NAME =
  "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

export function SidebarWorkingTopSection<T extends { id: string }>({
  threads,
  activeThreadKey = null,
  getThreadKey,
  expanded: controlledExpanded,
  onToggleExpanded,
  renderRow,
  className,
}: SidebarWorkingTopSectionProps<T>) {
  const gt = useGT();
  const [storedExpanded, setStoredExpanded] = useSidebarWorkingTopExpanded();
  const expanded = controlledExpanded ?? storedExpanded;
  const toggleExpanded = onToggleExpanded ?? (() => setStoredExpanded((current) => !current));

  if (threads.length === 0) {
    return null;
  }

  const visibleThreads = resolveDateBucketVisibleThreads({
    threads,
    collapsed: !expanded,
    activeThreadKey,
    getThreadKey,
  });

  return (
    <div
      data-testid="sidebar-working-top-section"
      className={cn("mb-2 flex flex-col gap-0.5", className)}
    >
      <button
        type="button"
        data-sidebar-row={WORKING_TOP_HEADER_ROW_ID}
        data-testid="sidebar-working-top-toggle"
        aria-expanded={expanded}
        onClick={toggleExpanded}
        className={SECTION_HEADER_BUTTON_CLASS_NAME}
      >
        <span className="truncate font-medium">
          {gt("Working", { $context: "sidebar section" })}
        </span>
        <span className="tabular-nums text-muted-foreground/80">{threads.length}</span>
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
        />
      </button>
      {visibleThreads.length > 0 ? (
        <ul className="flex flex-col gap-0.5" data-testid="sidebar-working-top-list">
          {visibleThreads.map((thread) =>
            renderRow(thread, { parentRowId: WORKING_TOP_HEADER_ROW_ID }),
          )}
        </ul>
      ) : null}
    </div>
  );
}

export function SidebarDateGroups<T extends { id: string; createdAt: string }>({
  threads,
  nowMs,
  activeThreadKey = null,
  getThreadKey,
  renderRow,
  windowDays = SIDEBAR_DATE_WINDOW_DAYS,
  resetScopeKey,
  grouped: providedGrouped,
  showOlder: controlledShowOlder,
  onToggleShowOlder,
  collapsedBuckets: controlledCollapsedBuckets,
  onToggleBucket,
  className,
}: SidebarDateGroupsProps<T>) {
  const gt = useGT();
  const storedCollapsed = useCollapsedDateBuckets();
  const [internalShowOlder, setInternalShowOlder] = useState(false);
  const [previousResetScopeKey, setPreviousResetScopeKey] = useState(resetScopeKey);

  if (controlledShowOlder === undefined && previousResetScopeKey !== resetScopeKey) {
    setPreviousResetScopeKey(resetScopeKey);
    if (internalShowOlder) {
      setInternalShowOlder(false);
    }
  }

  const showOlder = controlledShowOlder ?? internalShowOlder;
  const toggleShowOlder = onToggleShowOlder ?? (() => setInternalShowOlder((current) => !current));
  const isBucketCollapsed = (bucketId: DateBucketId): boolean =>
    controlledCollapsedBuckets !== undefined
      ? controlledCollapsedBuckets.has(bucketId)
      : storedCollapsed.isCollapsed(bucketId);
  const toggleBucket = onToggleBucket ?? storedCollapsed.toggleBucket;
  const handleToggleShowOlder = () => {
    if (!showOlder && isBucketCollapsed("earlier")) {
      toggleBucket("earlier");
    }
    toggleShowOlder();
  };

  const grouped =
    providedGrouped ??
    groupThreadsByCreatedDate({
      threads,
      nowMs,
      windowDays,
      activeThreadKey,
      getThreadKey,
      showOlder,
      collapsedBuckets: controlledCollapsedBuckets,
    });

  const hiddenOlderCount = grouped.hiddenOlderCount;

  if (grouped.buckets.length === 0 && hiddenOlderCount === 0) {
    return null;
  }

  const bucketLabel = (bucketId: DateBucketId): string => {
    switch (bucketId) {
      case "today":
        return gt("Today", { $context: "sidebar date group" });
      case "yesterday":
        return gt("Yesterday", { $context: "sidebar date group" });
      case "earlier":
        return gt("Earlier", { $context: "sidebar date group" });
    }
  };

  return (
    <div data-testid="sidebar-date-groups" className={cn("flex flex-col gap-2", className)}>
      {grouped.buckets.map((bucket) => {
        const rowId = `date-group:${bucket.id}`;
        const collapsed = isBucketCollapsed(bucket.id);
        const visibleBucketThreads = resolveDateBucketVisibleThreads({
          threads: bucket.threads,
          collapsed,
          activeThreadKey,
          getThreadKey,
        });
        return (
          <div
            key={bucket.id}
            data-testid={`sidebar-date-group-${bucket.id}`}
            className="flex flex-col gap-0.5"
          >
            <button
              type="button"
              data-sidebar-row={rowId}
              data-testid={`sidebar-date-group-toggle-${bucket.id}`}
              aria-expanded={!collapsed}
              onClick={() => toggleBucket(bucket.id)}
              className={SECTION_HEADER_BUTTON_CLASS_NAME}
            >
              <span className="truncate">{bucketLabel(bucket.id)}</span>
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
              />
            </button>
            {visibleBucketThreads.length > 0 ? (
              <ul
                className="flex flex-col gap-0.5"
                data-testid={`sidebar-date-group-list-${bucket.id}`}
              >
                {visibleBucketThreads.map((thread) => renderRow(thread, { parentRowId: rowId }))}
              </ul>
            ) : null}
          </div>
        );
      })}
      {hiddenOlderCount > 0 ? (
        <button
          type="button"
          data-sidebar-row="date-group:show-older"
          data-testid="sidebar-date-groups-show-older"
          onClick={handleToggleShowOlder}
          className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", showOlder && "rotate-180")}
          />
          <span>
            {showOlder ? gt("Show less") : gt("Show older ({count})", { count: hiddenOlderCount })}
          </span>
        </button>
      ) : null}
    </div>
  );
}
