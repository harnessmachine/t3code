import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";

import { openSideThread } from "../../lib/sideChatPane";
import { useRightPanelStore } from "../../rightPanelStore";
import { useCollapsedDateBuckets, useSidebarWorkingTopExpanded } from "../storage";
import {
  groupThreadsByCreatedDate,
  isWithinDateWindow,
  resolveDateBucketVisibleThreads,
  type DateBucketId,
  type DateGroupedThreads,
} from "./dateGrouping";
import type { SidebarSubagentThreadLike } from "./subagentBranches";

export interface SidebarCustomShellDateState<T extends { id: string; createdAt: string }> {
  readonly nowMinuteMs: number;
  readonly grouped: DateGroupedThreads<T> | null;
  readonly showOlder: boolean;
  readonly toggleShowOlder: () => void;
  readonly collapsedBuckets: ReadonlySet<string>;
  readonly toggleBucket: (bucketId: DateBucketId) => void;
  readonly workingTopExpanded: boolean;
  readonly toggleWorkingTopExpanded: () => void;
  readonly visibleWorkingTopThreads: readonly T[];
  readonly visibleActiveThreads: readonly T[];
}

export function isSidebarHoverProbeEligible(
  section: "pinned" | "active" | "working" | "snoozed" | "settled",
  createdAt: string,
  nowMs: number,
): boolean {
  if (section === "snoozed" || section === "settled") {
    return false;
  }
  return isWithinDateWindow(createdAt, nowMs);
}

export function useSidebarCustomShellDateState<
  T extends { id: string; createdAt: string; updatedAt?: string | null | undefined },
>(input: {
  readonly enabled: boolean;
  readonly activeThreads: readonly T[];
  readonly workingThreads: readonly T[];
  readonly nowMinute: string;
  readonly activeThreadKey: string | null;
  readonly getThreadKey: (thread: T) => string;
  readonly getTimestamp?: ((thread: T) => string | null | undefined) | undefined;
  readonly resetScopeKey: string;
}): SidebarCustomShellDateState<T> {
  const {
    enabled,
    activeThreads,
    workingThreads,
    nowMinute,
    activeThreadKey,
    getThreadKey,
    getTimestamp,
    resetScopeKey,
  } = input;

  const { collapsedBucketIds, toggleBucket } = useCollapsedDateBuckets();
  const [workingTopExpanded, setWorkingTopExpanded] = useSidebarWorkingTopExpanded();
  const [showOlder, setShowOlder] = useState(false);
  const [previousResetScopeKey, setPreviousResetScopeKey] = useState(resetScopeKey);

  if (previousResetScopeKey !== resetScopeKey) {
    setPreviousResetScopeKey(resetScopeKey);
    if (showOlder) {
      setShowOlder(false);
    }
  }

  const nowMinuteMs = Date.parse(`${nowMinute}:00.000Z`);
  const collapsedBuckets = new Set<string>(collapsedBucketIds);

  const grouped = enabled
    ? groupThreadsByCreatedDate({
        threads: activeThreads,
        nowMs: nowMinuteMs,
        activeThreadKey,
        getThreadKey,
        getTimestamp,
        showOlder,
        collapsedBuckets,
      })
    : null;

  const visibleWorkingTopThreads = enabled
    ? resolveDateBucketVisibleThreads({
        threads: workingThreads,
        collapsed: !workingTopExpanded,
        activeThreadKey,
        getThreadKey,
      })
    : [];

  return {
    nowMinuteMs,
    grouped,
    showOlder,
    toggleShowOlder: () => setShowOlder((current) => !current),
    collapsedBuckets,
    toggleBucket,
    workingTopExpanded,
    toggleWorkingTopExpanded: () => setWorkingTopExpanded((current) => !current),
    visibleWorkingTopThreads,
    visibleActiveThreads: grouped?.visibleThreads ?? activeThreads,
  };
}

export function useActiveSideThreadKey(routeThreadRef: ScopedThreadRef | null): string | null {
  return useRightPanelStore((store) => {
    if (routeThreadRef === null) return null;
    const panelState = store.byThreadKey[scopedThreadKey(routeThreadRef)];
    if (!panelState?.isOpen || panelState.activeSurfaceId === null) return null;
    const activeSurface = panelState.surfaces.find(
      (surface) => surface.id === panelState.activeSurfaceId,
    );
    if (activeSurface?.kind !== "thread") return null;
    return scopedThreadKey(scopeThreadRef(routeThreadRef.environmentId, activeSurface.threadId));
  });
}

export function openSubagentSideThread(input: {
  readonly subagentThread: SidebarSubagentThreadLike;
  readonly routeThreadRef: ScopedThreadRef | null;
  readonly navigate: (targetRef: ScopedThreadRef) => void;
  readonly closeMobile?: (() => void) | undefined;
}): void {
  openSideThread({
    threadRef: scopeThreadRef(input.subagentThread.environmentId, input.subagentThread.id),
    panelRef: input.routeThreadRef,
    intent: "primary",
    navigate: input.navigate,
  });
  input.closeMobile?.();
}
