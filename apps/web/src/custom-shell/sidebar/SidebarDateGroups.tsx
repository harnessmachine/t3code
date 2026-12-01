import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { useCollapsedDateBuckets, useSidebarWorkingTopExpanded } from "../storage";
import {
  groupThreadsByCreatedDate,
  SIDEBAR_DATE_WINDOW_DAYS,
  type DateBucketId,
} from "./dateGrouping";

export interface SidebarDateGroupRowContext {
  readonly parentRowId: string;
}

export interface SidebarWorkingTopSectionProps<T> {
  readonly threads: readonly T[];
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
  readonly className?: string | undefined;
}

const WORKING_TOP_HEADER_ROW_ID = "working-top-header";

const SECTION_HEADER_BUTTON_CLASS_NAME =
  "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

export function SidebarWorkingTopSection<T>({
  threads,
  renderRow,
  className,
}: SidebarWorkingTopSectionProps<T>) {
  const gt = useGT();
  const [expanded, setExpanded] = useSidebarWorkingTopExpanded();

  if (threads.length === 0) {
    return null;
  }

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
        onClick={() => setExpanded((current) => !current)}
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
      {expanded ? (
        <ul className="flex flex-col gap-0.5" data-testid="sidebar-working-top-list">
          {threads.map((thread) => renderRow(thread, { parentRowId: WORKING_TOP_HEADER_ROW_ID }))}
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
  className,
}: SidebarDateGroupsProps<T>) {
  const gt = useGT();
  const { isCollapsed, toggleBucket } = useCollapsedDateBuckets();
  const [showOlder, setShowOlder] = useState(false);
  const [previousResetScopeKey, setPreviousResetScopeKey] = useState(resetScopeKey);

  if (previousResetScopeKey !== resetScopeKey) {
    setPreviousResetScopeKey(resetScopeKey);
    if (showOlder) {
      setShowOlder(false);
    }
  }

  const baseGrouped = groupThreadsByCreatedDate({
    threads,
    nowMs,
    windowDays,
    activeThreadKey,
    getThreadKey,
    showOlder: false,
  });

  const grouped = showOlder
    ? groupThreadsByCreatedDate({
        threads,
        nowMs,
        windowDays,
        activeThreadKey,
        getThreadKey,
        showOlder: true,
      })
    : baseGrouped;

  const hiddenOlderCount = baseGrouped.hiddenOlderThreads.length;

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
        const collapsed = isCollapsed(bucket.id);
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
            {!collapsed ? (
              <ul
                className="flex flex-col gap-0.5"
                data-testid={`sidebar-date-group-list-${bucket.id}`}
              >
                {bucket.threads.map((thread) => renderRow(thread, { parentRowId: rowId }))}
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
          onClick={() => setShowOlder((current) => !current)}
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
