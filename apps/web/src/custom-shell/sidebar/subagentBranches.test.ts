import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  MAX_SUBAGENT_DEPTH,
  buildSubagentIndex,
  buildSubagentTree,
  type SidebarSubagentThreadLike,
} from "./subagentBranches";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function threadKeyOf(id: string, environmentId: EnvironmentId = ENV_A): string {
  return scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));
}

function makeThread(
  overrides: Partial<Omit<SidebarSubagentThreadLike, "id">> & { readonly id: string },
): SidebarSubagentThreadLike {
  const { id, ...rest } = overrides;
  return {
    environmentId: ENV_A,
    id: ThreadId.make(id),
    title: `Title ${id}`,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
    },
    delegatedFrom: null,
    createdAt: "2026-04-01T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    status: "idle",
    activityRunStatus: null,
    ...rest,
  };
}

describe("subagentBranches", () => {
  it("indexes subagents by parent, filters deleted/archived/non-subagents, and sorts live first then createdAt DESC then id ASC", () => {
    const parent = makeThread({ id: "parent" });
    const olderDone = makeThread({
      id: "sub-older",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      createdAt: "2026-04-01T09:00:00.000Z",
      status: "completed",
    });
    const newerDoneB = makeThread({
      id: "sub-b",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      createdAt: "2026-04-01T11:00:00.000Z",
      status: "completed",
    });
    const newerDoneA = makeThread({
      id: "sub-a",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      createdAt: "2026-04-01T11:00:00.000Z",
      status: "completed",
    });
    const liveOlder = makeThread({
      id: "sub-live",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      createdAt: "2026-04-01T08:00:00.000Z",
      activityRunStatus: "running",
    });
    const delegatedRemote = makeThread({
      id: "sub-remote",
      environmentId: ENV_B,
      lineage: { parentThreadId: null, relationshipToParent: null },
      delegatedFrom: { environmentId: ENV_A, threadId: ThreadId.make("parent") },
      createdAt: "2026-04-01T12:00:00.000Z",
      status: "completed",
    });
    const deletedSub = makeThread({
      id: "sub-deleted",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      deletedAt: "2026-04-01T12:00:00.000Z",
    });
    const archivedSub = makeThread({
      id: "sub-archived",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      archivedAt: "2026-04-01T12:00:00.000Z",
    });
    const forkChild = makeThread({
      id: "fork-1",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "fork" },
    });
    const sideChatChild = makeThread({
      id: "side-1",
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent",
        sideChat: true,
      },
    });
    const duplicateStale = makeThread({
      id: "sub-live",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      createdAt: "2026-04-01T08:00:00.000Z",
      status: "completed",
      activityRunStatus: null,
    });

    const index = buildSubagentIndex([
      parent,
      olderDone,
      newerDoneB,
      newerDoneA,
      liveOlder,
      delegatedRemote,
      deletedSub,
      archivedSub,
      forkChild,
      sideChatChild,
      duplicateStale,
    ]);

    const children = index.get(threadKeyOf("parent"));
    expect(children?.map((item) => item.id)).toEqual([
      "sub-live",
      "sub-remote",
      "sub-a",
      "sub-b",
      "sub-older",
    ]);
  });

  it("caps nesting depth at MAX_SUBAGENT_DEPTH = 2 and flattens deeper descendants to level 2", () => {
    expect(MAX_SUBAGENT_DEPTH).toBe(2);

    const threads: SidebarSubagentThreadLike[] = [
      makeThread({ id: "root" }),
      makeThread({
        id: "d1",
        lineage: { parentThreadId: ThreadId.make("root"), relationshipToParent: "subagent" },
      }),
      makeThread({
        id: "d2",
        lineage: { parentThreadId: ThreadId.make("d1"), relationshipToParent: "subagent" },
      }),
      makeThread({
        id: "d3",
        lineage: { parentThreadId: ThreadId.make("d2"), relationshipToParent: "subagent" },
      }),
      makeThread({
        id: "d4",
        lineage: { parentThreadId: ThreadId.make("d3"), relationshipToParent: "subagent" },
      }),
    ];

    const index = buildSubagentIndex(threads);
    const tree = buildSubagentTree(threadKeyOf("root"), index);

    expect(tree).toHaveLength(1);
    expect(tree[0]!.thread.id).toBe("d1");
    expect(tree[0]!.depth).toBe(1);
    expect(tree[0]!.children.map((node) => ({ id: node.thread.id, depth: node.depth }))).toEqual([
      { id: "d2", depth: 2 },
      { id: "d3", depth: 2 },
      { id: "d4", depth: 2 },
    ]);
    for (const child of tree[0]!.children) {
      expect(child.children).toEqual([]);
    }
  });

  it("prevents infinite recursion on cyclic parent links (A -> B -> A)", () => {
    const threads: SidebarSubagentThreadLike[] = [
      makeThread({
        id: "a",
        lineage: { parentThreadId: ThreadId.make("b"), relationshipToParent: "subagent" },
      }),
      makeThread({
        id: "b",
        lineage: { parentThreadId: ThreadId.make("a"), relationshipToParent: "subagent" },
      }),
      makeThread({
        id: "c",
        lineage: { parentThreadId: ThreadId.make("b"), relationshipToParent: "subagent" },
      }),
    ];

    const index = buildSubagentIndex(threads);
    const tree = buildSubagentTree(threadKeyOf("a"), index);

    expect(tree).toHaveLength(1);
    expect(tree[0]!.thread.id).toBe("b");
    expect(tree[0]!.depth).toBe(1);
    expect(tree[0]!.children.map((node) => node.thread.id)).toEqual(["c"]);
  });

  it("never resurrects an archived or deleted shell subagent from a stale cached family copy", () => {
    const parent = makeThread({ id: "parent" });
    const archivedInShell = makeThread({
      id: "sub-archived",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      archivedAt: "2026-04-01T12:00:00.000Z",
    });
    const staleCachedActive = makeThread({
      id: "sub-archived",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      archivedAt: null,
      deletedAt: null,
      snapshotSequence: 5,
    });
    const deletedInShell = makeThread({
      id: "sub-deleted",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      deletedAt: "2026-04-01T12:05:00.000Z",
    });
    const staleCachedDeleted = makeThread({
      id: "sub-deleted",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      deletedAt: null,
      snapshotSequence: 5,
    });
    const removedCached = makeThread({
      id: "sub-removed",
      lineage: { parentThreadId: ThreadId.make("parent"), relationshipToParent: "subagent" },
      snapshotSequence: 5,
    });

    // Shell before cached family
    const indexShellFirst = buildSubagentIndex(
      [
        parent,
        archivedInShell,
        deletedInShell,
        staleCachedActive,
        staleCachedDeleted,
        removedCached,
      ],
      { removedAtByKey: new Map([[threadKeyOf("sub-removed"), 8]]) },
    );
    expect(indexShellFirst.get(threadKeyOf("parent"))).toBeUndefined();

    // Even if cached family appears before shell, authoritative shell still wins
    const indexCacheFirst = buildSubagentIndex([
      parent,
      staleCachedActive,
      staleCachedDeleted,
      archivedInShell,
      deletedInShell,
    ]);
    expect(indexCacheFirst.get(threadKeyOf("parent"))).toBeUndefined();
  });
});
