import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2AppThreadLineage,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const MAX_SUBAGENT_DEPTH = 2;

const LIVE_SUBAGENT_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "starting",
  "queued",
  "pending",
  "running",
  "in_progress",
  "waiting",
]);

export interface SidebarSubagentThreadLike {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly lineage: Pick<
    OrchestrationV2AppThreadLineage,
    "parentThreadId" | "relationshipToParent" | "sideChat" | "workflowStep"
  >;
  readonly delegatedFrom?:
    | Pick<OrchestrationV2DelegatedFrom, "environmentId" | "threadId">
    | null
    | undefined;
  readonly createdAt: string | DateTime.Utc;
  readonly archivedAt: string | DateTime.Utc | null;
  readonly deletedAt: string | DateTime.Utc | null;
  readonly status?: string | null | undefined;
  readonly activityRunStatus?: string | null | undefined;
  readonly runtime?: { readonly status?: string | null | undefined } | null | undefined;
  readonly latestRun?: { readonly status?: string | null | undefined } | null | undefined;
  readonly source?: Pick<OrchestrationV2ThreadShell, "status" | "activityRunStatus"> | undefined;
  readonly remoteWorking?: boolean | undefined;
  /** Present on cached `getThreadFamily` rows; omitted on authoritative live shell rows. */
  readonly snapshotSequence?: number | undefined;
}

export interface BuildSubagentIndexOptions {
  readonly removedAtByKey?: ReadonlyMap<string, number> | undefined;
}

export function isAvailableSubagentThread(
  thread: SidebarSubagentThreadLike,
  removedAtByKey?: ReadonlyMap<string, number>,
): boolean {
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  return (
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    (thread.snapshotSequence === undefined ||
      (removedAtByKey?.get(key) ?? -1) <= thread.snapshotSequence)
  );
}

export interface SubagentBranchNode<
  T extends SidebarSubagentThreadLike = SidebarSubagentThreadLike,
> {
  readonly threadKey: string;
  readonly thread: T;
  readonly depth: number;
  readonly children: ReadonlyArray<SubagentBranchNode<T>>;
  readonly isLive: boolean;
}

export function familyThreadToSubagentLike(
  environmentId: EnvironmentId,
  shell: OrchestrationV2ThreadShell,
  snapshotSequence?: number,
): SidebarSubagentThreadLike {
  return {
    environmentId,
    id: shell.id,
    title: shell.title,
    lineage: shell.lineage,
    delegatedFrom: shell.delegatedFrom ?? null,
    createdAt: shell.createdAt,
    archivedAt: shell.archivedAt,
    deletedAt: shell.deletedAt,
    status: shell.status,
    activityRunStatus: shell.activityRunStatus ?? null,
    source: shell,
    ...(snapshotSequence === undefined ? {} : { snapshotSequence }),
  };
}

export function resolveSubagentStatus(thread: SidebarSubagentThreadLike): string | null {
  return (
    thread.activityRunStatus ??
    thread.source?.activityRunStatus ??
    thread.runtime?.status ??
    thread.status ??
    thread.source?.status ??
    thread.latestRun?.status ??
    null
  );
}

function isSubagentThreadLive(thread: SidebarSubagentThreadLike): boolean {
  if (thread.remoteWorking === true) return true;
  const status = resolveSubagentStatus(thread);
  if (status === null) return false;
  return LIVE_SUBAGENT_STATUSES.has(status);
}

function createdAtEpochMillis(value: string | DateTime.Utc): number {
  if (DateTime.isDateTime(value)) {
    const millis = DateTime.toEpochMillis(value);
    return Number.isFinite(millis) ? millis : Number.NEGATIVE_INFINITY;
  }
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? millis : Number.NEGATIVE_INFINITY;
}

function compareSubagentThreads(
  left: SidebarSubagentThreadLike,
  right: SidebarSubagentThreadLike,
): number {
  const leftLive = isSubagentThreadLive(left);
  const rightLive = isSubagentThreadLive(right);
  if (leftLive !== rightLive) {
    return leftLive ? -1 : 1;
  }
  const leftCreatedAt = createdAtEpochMillis(left.createdAt);
  const rightCreatedAt = createdAtEpochMillis(right.createdAt);
  if (leftCreatedAt !== rightCreatedAt) {
    return rightCreatedAt - leftCreatedAt;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function resolveSubagentParentKey(thread: SidebarSubagentThreadLike): string | null {
  if (thread.lineage.workflowStep === true || thread.lineage.sideChat === true) {
    return null;
  }
  if (
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId !== null
  ) {
    return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId));
  }
  if (thread.delegatedFrom != null) {
    return scopedThreadKey(
      scopeThreadRef(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId),
    );
  }
  return null;
}

export function buildSubagentIndex<T extends SidebarSubagentThreadLike>(
  allThreads: ReadonlyArray<T>,
  options: BuildSubagentIndexOptions = {},
): ReadonlyMap<string, ReadonlyArray<T>> {
  const dedupedByThreadKey = new Map<string, T>();

  // Deduplicate FIRST so an authoritative shell record (including deleted/archived)
  // shadows any stale cached family copy for the same threadKey.
  for (const thread of allThreads) {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const existing = dedupedByThreadKey.get(threadKey);
    if (existing === undefined) {
      dedupedByThreadKey.set(threadKey, thread);
      continue;
    }
    if (
      existing.snapshotSequence !== undefined &&
      (thread.snapshotSequence === undefined || thread.snapshotSequence > existing.snapshotSequence)
    ) {
      dedupedByThreadKey.set(threadKey, thread);
    }
  }

  const removedAtByKey = options.removedAtByKey;
  const childrenByParentKey = new Map<string, T[]>();

  for (const [threadKey, thread] of dedupedByThreadKey) {
    if (!isAvailableSubagentThread(thread, removedAtByKey)) continue;

    const parentKey = resolveSubagentParentKey(thread);
    if (parentKey === null || parentKey === threadKey) {
      continue;
    }

    const bucket = childrenByParentKey.get(parentKey);
    if (bucket === undefined) {
      childrenByParentKey.set(parentKey, [thread]);
    } else {
      bucket.push(thread);
    }
  }

  for (const children of childrenByParentKey.values()) {
    children.sort(compareSubagentThreads);
  }

  return childrenByParentKey;
}

export function buildSubagentTree<T extends SidebarSubagentThreadLike>(
  parentKey: string,
  index: ReadonlyMap<string, ReadonlyArray<T>>,
  maxDepth: number = MAX_SUBAGENT_DEPTH,
): ReadonlyArray<SubagentBranchNode<T>> {
  if (maxDepth < 1) {
    return [];
  }

  const visited = new Set<string>([parentKey]);

  const collectFlattened = (
    ownerKey: string,
    cappedDepth: number,
    target: SubagentBranchNode<T>[],
  ): void => {
    const directChildren = index.get(ownerKey);
    if (directChildren === undefined || directChildren.length === 0) {
      return;
    }
    for (const child of directChildren) {
      const childKey = scopedThreadKey(scopeThreadRef(child.environmentId, child.id));
      if (visited.has(childKey)) {
        continue;
      }
      visited.add(childKey);
      target.push({
        threadKey: childKey,
        thread: child,
        depth: cappedDepth,
        children: [],
        isLive: isSubagentThreadLive(child),
      });
      collectFlattened(childKey, cappedDepth, target);
    }
  };

  const buildLevel = (
    ownerKey: string,
    nextDepth: number,
  ): ReadonlyArray<SubagentBranchNode<T>> => {
    const directChildren = index.get(ownerKey);
    if (directChildren === undefined || directChildren.length === 0) {
      return [];
    }

    const nodes: SubagentBranchNode<T>[] = [];
    for (const child of directChildren) {
      const childKey = scopedThreadKey(scopeThreadRef(child.environmentId, child.id));
      if (visited.has(childKey)) {
        continue;
      }
      visited.add(childKey);

      if (nextDepth < maxDepth) {
        nodes.push({
          threadKey: childKey,
          thread: child,
          depth: nextDepth,
          children: buildLevel(childKey, nextDepth + 1),
          isLive: isSubagentThreadLive(child),
        });
      } else {
        nodes.push({
          threadKey: childKey,
          thread: child,
          depth: maxDepth,
          children: [],
          isLive: isSubagentThreadLive(child),
        });
        collectFlattened(childKey, maxDepth, nodes);
      }
    }
    return nodes;
  };

  return buildLevel(parentKey, 1);
}
