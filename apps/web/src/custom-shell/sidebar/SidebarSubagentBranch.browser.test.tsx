import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_SIDEBAR_ROW_LAYOUT } from "@t3tools/client-runtime/thread-row-layout";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { SidebarThreadRow } from "../../components/sidebar/SidebarThreadRow";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentShell } from "../../state/shell";
import { threadFamilies } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import { act, fakeTimers, render } from "../../../test/render";
import { SIDEBAR_EXPANDED_BRANCHES_KEY } from "../storage";
import { SidebarSubagentBranch } from "./SidebarSubagentBranch";
import { isSidebarHoverProbeEligible } from "./sidebarCustomShellState";
import { type SidebarSubagentThreadLike } from "./subagentBranches";
import { useSubagentBranches } from "./useSubagentBranches";

const ENV_ID = EnvironmentId.make("env-local");

function makeTestThread(input: {
  readonly id: string;
  readonly title: string;
  readonly parentThreadId?: string | null;
  readonly relationshipToParent?: "subagent" | "fork" | null;
  readonly createdAt?: string;
  readonly status?: OrchestrationV2ThreadShell["status"];
  readonly activityRunStatus?: OrchestrationV2ThreadShell["activityRunStatus"];
}) {
  const id = ThreadId.make(input.id);
  const parentId = input.parentThreadId ? ThreadId.make(input.parentThreadId) : null;
  const base = makeThreadFixture({
    environmentId: ENV_ID,
    id,
    title: input.title,
    createdAt: input.createdAt ?? "2026-04-01T10:00:00.000Z",
    lineage: {
      rootThreadId: parentId ?? id,
      parentThreadId: parentId,
      relationshipToParent: input.relationshipToParent ?? null,
    },
  });
  return {
    ...base,
    source: {
      ...base.source,
      status: input.status ?? "idle",
      activityRunStatus: input.activityRunStatus ?? null,
    },
  };
}

interface HarnessProps {
  readonly parents: ReadonlyArray<ReturnType<typeof makeTestThread>>;
  readonly allThreads: ReadonlyArray<ReturnType<typeof makeTestThread>>;
  readonly hoverProbeEligibleById?: Readonly<Record<string, boolean>>;
  readonly activeThreadKey?: string | null;
  readonly activeSideThreadKey?: string | null;
  readonly fetchThreadFamily?: (
    ref: ScopedThreadRef,
  ) => Promise<ReadonlyArray<OrchestrationV2ThreadShell>>;
  readonly onThreadClick?: (ref: ScopedThreadRef) => void;
  readonly onThreadActivate?: (ref: ScopedThreadRef) => void;
  readonly onOpenSide?: (thread: SidebarSubagentThreadLike) => void;
  readonly onOpenMain?: (thread: SidebarSubagentThreadLike) => void;
}

function SidebarBranchHarness(props: HarnessProps) {
  const branches = useSubagentBranches(props.allThreads, {
    fetchThreadFamily: props.fetchThreadFamily,
  });

  return (
    <SharedTooltipProvider>
      <ul ref={attachSidebarTree} className="m-0 list-none p-2">
        {props.parents.map((parent) => {
          const ref = scopeThreadRef(parent.environmentId, parent.id);
          const key = scopedThreadKey(ref);
          const expanded = branches.isExpanded(key);
          const loadState = branches.getBranchLoadState(key);
          return (
            <div key={key} data-branch-loading={String(loadState.loading)}>
              <SidebarThreadRow
                thread={parent}
                variant="slim"
                layout={DEFAULT_SIDEBAR_ROW_LAYOUT}
                variantAction="settle"
                settlementSupported={false}
                snoozeSupported={false}
                pinningSupported={false}
                isPinned={false}
                dropVerb={null}
                dragOverPinned={false}
                sweepAction={null}
                snoozeWakeLabelText={null}
                wokeAt={null}
                isActive={props.activeThreadKey === key}
                isRouteThread={props.activeThreadKey === key}
                readOpensPullRequestsInRightPanel={() => false}
                jumpLabel={null}
                environmentLabel={null}
                environmentMachine="laptop"
                project={null}
                projectDisplayName={null}
                providerEntryByInstanceId={new Map()}
                timestampFormat="locale"
                onThreadClick={(_event, threadRef) => props.onThreadClick?.(threadRef)}
                onThreadActivate={(threadRef) => props.onThreadActivate?.(threadRef)}
                onStartRename={() => {}}
                onRenameTitleChange={() => {}}
                onCommitRename={() => {}}
                onCancelRename={() => {}}
                isRenaming={false}
                renamingTitle=""
                onContextMenu={() => {}}
                onSettle={() => {}}
                onActionSweepStart={() => {}}
                onUnsettle={() => {}}
                onSnooze={() => {}}
                onUnsnooze={() => {}}
                onUnpin={() => {}}
                onAcknowledgeWoke={() => {}}
                hasBranchChildren={branches.hasChildren(key)}
                branchExpanded={expanded}
                branchHoverProbeEligible={props.hoverProbeEligibleById?.[parent.id] ?? false}
                onBranchToggle={branches.toggleBranch}
                onBranchHoverStart={branches.handleBranchHoverStart}
                onBranchHoverEnd={branches.handleBranchHoverEnd}
                preview
              />
              {expanded ? (
                <SidebarSubagentBranch
                  parentRowId={key}
                  nodes={branches.getBranchNodes(key)}
                  activeThreadKey={props.activeThreadKey}
                  activeSideThreadKey={props.activeSideThreadKey}
                  loading={loadState.loading}
                  error={loadState.error}
                  onRetry={() => branches.retryBranch(ref)}
                  onOpenSide={(thread) => props.onOpenSide?.(thread)}
                  onOpenMain={(thread) => props.onOpenMain?.(thread)}
                />
              ) : null}
            </div>
          );
        })}
      </ul>
    </SharedTooltipProvider>
  );
}

function clearStorageGuard(): Disposable {
  localStorage.clear();
  return { [Symbol.dispose]: () => localStorage.clear() };
}

describe("SidebarSubagentBranch and useSubagentBranches", () => {
  it("performs 0 RPC on mount, 1 RPC on expand, and clicking the chevron does not navigate", async () => {
    using _storage = clearStorageGuard();
    const parent = makeTestThread({ id: "parent-1", title: "Parent thread" });
    const liveChild = makeTestThread({
      id: "sub-live",
      title: "Subagent: Live worker",
      parentThreadId: "parent-1",
      relationshipToParent: "subagent",
      activityRunStatus: "running",
    });
    const idleChild = makeTestThread({
      id: "sub-idle",
      title: "Subagent: Historical worker",
      parentThreadId: "parent-1",
      relationshipToParent: "subagent",
      status: "completed",
    });

    const fetchThreadFamily = vi.fn(async () => [idleChild.source]);
    const onThreadClick = vi.fn();
    const onOpenSide = vi.fn();
    const onOpenMain = vi.fn();

    await using screen = await render(
      <SidebarBranchHarness
        parents={[parent]}
        allThreads={[parent, liveChild]}
        fetchThreadFamily={fetchThreadFamily}
        onThreadClick={onThreadClick}
        onOpenSide={onOpenSide}
        onOpenMain={onOpenMain}
      />,
    );

    expect(fetchThreadFamily).toHaveBeenCalledTimes(0);

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(toggle!);

    expect(onThreadClick).toHaveBeenCalledTimes(0);
    expect(fetchThreadFamily).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Live worker");
      expect(screen.container.textContent).toContain("Historical worker");
    });

    // Collapsing and re-expanding reuses the loaded family without another RPC.
    await userEvent.click(toggle!);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle!);
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(fetchThreadFamily).toHaveBeenCalledTimes(1);

    const historicalRow = screen.container.querySelector<HTMLButtonElement>(
      `[data-subagent-thread-key="${scopedThreadKey(scopeThreadRef(ENV_ID, idleChild.id))}"]`,
    );
    expect(historicalRow).not.toBeNull();

    // Regular click opens in main view.
    await userEvent.click(historicalRow!);
    expect(onOpenMain).toHaveBeenCalledTimes(1);
    expect(onOpenMain.mock.calls[0]?.[0]?.id).toBe("sub-idle");
    expect(onOpenSide).toHaveBeenCalledTimes(0);

    // Cmd/Ctrl-click opens side chat.
    await act(() => {
      historicalRow!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }),
      );
    });
    expect(onOpenSide).toHaveBeenCalledTimes(1);
    expect(onOpenSide.mock.calls[0]?.[0]?.id).toBe("sub-idle");

    // Middle-click also opens side chat.
    await act(() => {
      historicalRow!.dispatchEvent(
        new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
      );
    });
    expect(onOpenSide).toHaveBeenCalledTimes(2);
    expect(onOpenSide.mock.calls[1]?.[0]?.id).toBe("sub-idle");

    // Enter opens in main view.
    historicalRow!.focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpenMain).toHaveBeenCalledTimes(2);
    expect(onOpenMain.mock.calls[1]?.[0]?.id).toBe("sub-idle");
  });

  it("handles ArrowRight/ArrowLeft on SidebarThreadRow without navigating and moves focus between parent and child", async () => {
    using _storage = clearStorageGuard();
    const parent = makeTestThread({ id: "parent-kbd", title: "Keyboard parent" });
    const child = makeTestThread({
      id: "sub-kbd",
      title: "Subagent: Keyboard child",
      parentThreadId: "parent-kbd",
      relationshipToParent: "subagent",
      activityRunStatus: "running",
    });

    const fetchThreadFamily = vi.fn(async () => []);
    const onThreadClick = vi.fn();
    const onThreadActivate = vi.fn();

    await using screen = await render(
      <SidebarBranchHarness
        parents={[parent]}
        allThreads={[parent, child]}
        fetchThreadFamily={fetchThreadFamily}
        onThreadClick={onThreadClick}
        onThreadActivate={onThreadActivate}
      />,
    );

    const parentKey = scopedThreadKey(scopeThreadRef(ENV_ID, parent.id));
    const childKey = scopedThreadKey(scopeThreadRef(ENV_ID, child.id));
    const parentRow = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${parentKey}"]`,
    )!;

    // Root row must not have aria-expanded so sidebarTree.ts never synthesizes row.click().
    expect(parentRow.hasAttribute("aria-expanded")).toBe(false);

    parentRow.focus();
    await userEvent.keyboard("{ArrowRight}");

    await vi.waitFor(() => {
      expect(
        screen.container.querySelector(`[data-sidebar-row="subagent:${childKey}"]`),
      ).not.toBeNull();
    });
    expect(onThreadClick).toHaveBeenCalledTimes(0);
    expect(onThreadActivate).toHaveBeenCalledTimes(0);

    // Pressing ArrowRight again on the expanded parent moves focus into the child row.
    await userEvent.keyboard("{ArrowRight}");
    const childRow = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="subagent:${childKey}"]`,
    )!;
    expect(document.activeElement).toBe(childRow);

    // Pressing ArrowLeft on the child returns focus to the parent row.
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(parentRow);

    // Pressing ArrowLeft on the expanded parent collapses the branch without navigating.
    await userEvent.keyboard("{ArrowLeft}");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector(`[data-sidebar-row="subagent:${childKey}"]`),
      ).toBeNull();
    });
    expect(onThreadClick).toHaveBeenCalledTimes(0);
    expect(onThreadActivate).toHaveBeenCalledTimes(0);
  });

  it("keeps live subagents visible on fetch error and retries when Retry is clicked", async () => {
    using _storage = clearStorageGuard();
    const parent = makeTestThread({ id: "parent-err", title: "Error parent" });
    const liveChild = makeTestThread({
      id: "sub-live-err",
      title: "Subagent: Still alive",
      parentThreadId: "parent-err",
      relationshipToParent: "subagent",
      activityRunStatus: "running",
    });
    const recoveredChild = makeTestThread({
      id: "sub-recovered",
      title: "Subagent: Recovered child",
      parentThreadId: "parent-err",
      relationshipToParent: "subagent",
      status: "completed",
    });

    let shouldFail = true;
    const fetchThreadFamily = vi.fn(async () => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("network down");
      }
      return [recoveredChild.source];
    });

    await using screen = await render(
      <SidebarBranchHarness
        parents={[parent]}
        allThreads={[parent, liveChild]}
        fetchThreadFamily={fetchThreadFamily}
      />,
    );

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    )!;
    await userEvent.click(toggle);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Still alive");
      expect(screen.container.querySelector('[data-subagent-branch-error="true"]')).not.toBeNull();
    });

    const retryButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-subagent-branch-retry="true"]',
    )!;
    await userEvent.click(retryButton);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Recovered child");
      expect(screen.container.querySelector('[data-subagent-branch-error="true"]')).toBeNull();
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(2);
  });

  it("enforces 250ms debounce, cancellation on leave, settled exclusion, and max 2 concurrent hover probes", async () => {
    using _storage = clearStorageGuard();
    using _timers = fakeTimers();

    const p1 = makeTestThread({ id: "probe-1", title: "Probe 1" });
    const p2 = makeTestThread({ id: "probe-2", title: "Probe 2" });
    const p3 = makeTestThread({ id: "probe-3", title: "Probe 3" });
    const settled = makeTestThread({ id: "probe-settled", title: "Settled thread" });
    const cancelled = makeTestThread({ id: "probe-cancel", title: "Cancelled hover" });

    const pendingResolvers = new Map<
      string,
      (threads: ReadonlyArray<OrchestrationV2ThreadShell>) => void
    >();
    let activeRequests = 0;
    let maxObservedConcurrent = 0;

    const fetchThreadFamily = vi.fn(
      (ref: ScopedThreadRef) =>
        new Promise<ReadonlyArray<OrchestrationV2ThreadShell>>((resolve) => {
          activeRequests += 1;
          maxObservedConcurrent = Math.max(maxObservedConcurrent, activeRequests);
          pendingResolvers.set(ref.threadId, (threads) => {
            activeRequests -= 1;
            resolve(threads);
          });
        }),
    );

    await using screen = await render(
      <SidebarBranchHarness
        parents={[p1, p2, p3, settled, cancelled]}
        allThreads={[p1, p2, p3, settled, cancelled]}
        hoverProbeEligibleById={{
          "probe-1": true,
          "probe-2": true,
          "probe-3": true,
          "probe-settled": false,
          "probe-cancel": true,
        }}
        fetchThreadFamily={fetchThreadFamily}
      />,
    );

    const rowFor = (thread: ReturnType<typeof makeTestThread>) =>
      screen.container.querySelector<HTMLElement>(
        `[data-sidebar-row="${scopedThreadKey(scopeThreadRef(ENV_ID, thread.id))}"]`,
      )!;

    // Hovering a settled (ineligible) row never triggers a probe.
    await act(() => {
      rowFor(settled).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(0);

    // Hovering and leaving before 250ms cancels the probe.
    await act(() => {
      rowFor(cancelled).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    await act(() => {
      rowFor(cancelled).dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(0);

    // Trigger 3 eligible probes at once: only 2 run concurrently until one finishes.
    await act(() => {
      rowFor(p1).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      rowFor(p2).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      rowFor(p3).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(2);
    expect(maxObservedConcurrent).toBe(2);

    // Resolve the first probe; the 3rd queued probe starts immediately.
    await act(async () => {
      pendingResolvers.get("probe-1")?.([]);
      await Promise.resolve();
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(3);
    expect(maxObservedConcurrent).toBe(2);

    await act(async () => {
      pendingResolvers.get("probe-2")?.([]);
      pendingResolvers.get("probe-3")?.([]);
      await Promise.resolve();
    });
  });

  it("blocks hover probes outside the 4-day calendar window and cancels a pending probe on row unmount", async () => {
    using _storage = clearStorageGuard();
    using _timers = fakeTimers();

    const nowMs = new Date(2026, 11, 10, 15, 0, 0).getTime();
    const recentParent = makeTestThread({
      id: "probe-recent",
      title: "Recent thread",
      createdAt: new Date(2026, 11, 8, 12, 0, 0).toISOString(),
    });
    const oldParent = makeTestThread({
      id: "probe-old",
      title: "Old thread",
      createdAt: new Date(2026, 11, 5, 23, 59, 0).toISOString(),
    });

    expect(isSidebarHoverProbeEligible("active", recentParent.createdAt, nowMs)).toBe(true);
    expect(isSidebarHoverProbeEligible("active", oldParent.createdAt, nowMs)).toBe(false);
    expect(isSidebarHoverProbeEligible("working", oldParent.createdAt, nowMs)).toBe(false);
    expect(isSidebarHoverProbeEligible("pinned", oldParent.createdAt, nowMs)).toBe(false);
    expect(isSidebarHoverProbeEligible("settled", recentParent.createdAt, nowMs)).toBe(false);

    const fetchThreadFamily = vi.fn(async () => []);

    await using screen = await render(
      <SidebarBranchHarness
        parents={[recentParent, oldParent]}
        allThreads={[recentParent, oldParent]}
        hoverProbeEligibleById={{
          "probe-recent": isSidebarHoverProbeEligible("active", recentParent.createdAt, nowMs),
          "probe-old": isSidebarHoverProbeEligible("active", oldParent.createdAt, nowMs),
        }}
        fetchThreadFamily={fetchThreadFamily}
      />,
    );

    const rowFor = (thread: ReturnType<typeof makeTestThread>) =>
      screen.container.querySelector<HTMLElement>(
        `[data-sidebar-row="${scopedThreadKey(scopeThreadRef(ENV_ID, thread.id))}"]`,
      )!;

    // Hovering outside the 4-day window never triggers a probe.
    await act(() => {
      rowFor(oldParent).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(0);

    // Hovering an eligible row and unmounting it before 250ms cancels the pending probe timer.
    await act(() => {
      rowFor(recentParent).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    await screen.rerender(
      <SidebarBranchHarness
        parents={[oldParent]}
        allThreads={[oldParent]}
        hoverProbeEligibleById={{ "probe-old": false }}
        fetchThreadFamily={fetchThreadFamily}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(fetchThreadFamily).toHaveBeenCalledTimes(0);
  });

  it("does not resurrect an archived subagent from cached family once the fresh shell marks it archived", async () => {
    using _storage = clearStorageGuard();
    const parent = makeTestThread({ id: "parent-archive", title: "Archive parent" });
    const cachedChild = makeTestThread({
      id: "sub-will-archive",
      title: "Subagent: Will archive",
      parentThreadId: "parent-archive",
      relationshipToParent: "subagent",
      status: "completed",
    });

    const fetchThreadFamily = vi.fn(async () => [cachedChild.source]);

    await using screen = await render(
      <SidebarBranchHarness
        parents={[parent]}
        allThreads={[parent, cachedChild]}
        fetchThreadFamily={fetchThreadFamily}
      />,
    );

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    )!;
    await userEvent.click(toggle);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Will archive");
    });

    // Fresh shell now marks the child archived; cached family must not resurrect it.
    const archivedInShell = {
      ...cachedChild,
      archivedAt: "2026-04-02T12:00:00.000Z",
    };
    await screen.rerender(
      <SidebarBranchHarness
        parents={[parent]}
        allThreads={[parent, archivedInShell]}
        fetchThreadFamily={fetchThreadFamily}
      />,
    );

    expect(screen.container.textContent).not.toContain("Will archive");
  });

  it("drops cached family entries from a previous snapshot generation when generation increments", async () => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());

    const parent = makeTestThread({ id: "parent-gen", title: "Generation parent" });
    const staleChild = makeTestThread({
      id: "sub-stale-gen",
      title: "Subagent: Stale from gen 1",
      parentThreadId: "parent-gen",
      relationshipToParent: "subagent",
      status: "completed",
    });

    const shellStateAtom = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const familyResultAtom = Atom.make<
      AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>
    >(
      AsyncResult.success({
        snapshotSequence: 1,
        threads: [staleChild.source],
      } as OrchestrationV2ThreadFamily),
    );

    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shellStateAtom as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockReturnValue(() => {});
    const familyAtomSpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(familyResultAtom as ReturnType<typeof threadFamilies.familyAtom>);
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familyAtomSpy.mockRestore();
    });

    await using screen = await render(
      <SidebarBranchHarness parents={[parent]} allThreads={[parent, staleChild]} />,
    );

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    )!;
    await userEvent.click(toggle);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Stale from gen 1");
    });

    // Collapse the branch so its live subscription is released, leaving the gen-1 cache entry behind.
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // Authoritative snapshot lands with generation: 2, cleared removedAt, and the subagent deleted.
    appAtomRegistry.set(shellStateAtom, {
      generation: 2,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    appAtomRegistry.set(
      familyResultAtom,
      AsyncResult.success({
        snapshotSequence: 1,
        threads: [],
      } as OrchestrationV2ThreadFamily),
    );

    await screen.rerender(<SidebarBranchHarness parents={[parent]} allThreads={[parent]} />);

    // Cached gen-1 subagent must not appear in the index or keep the branch chevron alive.
    expect(screen.container.querySelector('[data-sidebar-branch-toggle="true"]')).toBeNull();
    expect(screen.container.textContent).not.toContain("Stale from gen 1");
  });

  it("allows re-expanding a branch after collapsing while the first getThreadFamily request is still pending", async () => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());

    const parent = makeTestThread({ id: "parent-cancel", title: "Cancel-in-flight parent" });
    const liveChild = makeTestThread({
      id: "sub-live-cancel",
      title: "Subagent: Live trigger",
      parentThreadId: "parent-cancel",
      relationshipToParent: "subagent",
      activityRunStatus: "running",
    });
    const historicalChild = makeTestThread({
      id: "sub-hist-cancel",
      title: "Subagent: Loaded on re-expand",
      parentThreadId: "parent-cancel",
      relationshipToParent: "subagent",
      status: "completed",
    });

    const shellStateAtom = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const familyResultAtom = Atom.make<
      AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>
    >(AsyncResult.initial(true));

    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shellStateAtom as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockReturnValue(() => {});
    const familyAtomSpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(familyResultAtom as ReturnType<typeof threadFamilies.familyAtom>);
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familyAtomSpy.mockRestore();
    });

    await using screen = await render(
      <SidebarBranchHarness parents={[parent]} allThreads={[parent, liveChild]} />,
    );

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    )!;
    const branchWrapper = screen.container.querySelector<HTMLElement>("[data-branch-loading]")!;

    // 1. Expand while familyAtom is still pending.
    await userEvent.click(toggle);
    await vi.waitFor(() => {
      expect(branchWrapper.getAttribute("data-branch-loading")).toBe("true");
    });
    expect(mountSpy).toHaveBeenCalledTimes(1);

    // 2. Collapse BEFORE the first getThreadFamily resolves: loading resets and in-flight key clears.
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => {
      expect(branchWrapper.getAttribute("data-branch-loading")).toBe("false");
    });

    // 3. Re-expand: must not be stuck in inFlightKeysRef; must mount/subscribe again.
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => {
      expect(branchWrapper.getAttribute("data-branch-loading")).toBe("true");
    });
    expect(mountSpy).toHaveBeenCalledTimes(2);

    // 4. Resolve getThreadFamily: loading clears and historical subagent renders.
    await act(() => {
      appAtomRegistry.set(
        familyResultAtom,
        AsyncResult.success({
          snapshotSequence: 1,
          threads: [liveChild.source, historicalChild.source],
        } as OrchestrationV2ThreadFamily),
      );
    });

    await vi.waitFor(() => {
      expect(branchWrapper.getAttribute("data-branch-loading")).toBe("false");
      expect(screen.container.textContent).toContain("Loaded on re-expand");
    });
  });

  it("restores live family subscription on re-expand so subsequent snapshot generation updates refresh history", async () => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());

    const parent = makeTestThread({ id: "parent-reexpand-gen", title: "Re-expand gen parent" });
    const gen1Child = makeTestThread({
      id: "sub-gen1-live",
      title: "Subagent: Gen 1 child",
      parentThreadId: "parent-reexpand-gen",
      relationshipToParent: "subagent",
      activityRunStatus: "running",
    });
    const gen2Child = makeTestThread({
      id: "sub-gen2-hist",
      title: "Subagent: Fresh from gen 2",
      parentThreadId: "parent-reexpand-gen",
      relationshipToParent: "subagent",
      status: "completed",
    });

    const shellStateAtom = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const familyResultAtom = Atom.make<
      AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>
    >(
      AsyncResult.success({
        snapshotSequence: 1,
        threads: [gen1Child.source],
      } as OrchestrationV2ThreadFamily),
    );

    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shellStateAtom as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockReturnValue(() => {});
    const familyAtomSpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(familyResultAtom as ReturnType<typeof threadFamilies.familyAtom>);
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familyAtomSpy.mockRestore();
    });

    await using screen = await render(
      <SidebarBranchHarness parents={[parent]} allThreads={[parent, gen1Child]} />,
    );

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    )!;

    // 1. Expand at generation 1.
    await userEvent.click(toggle);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Gen 1 child");
    });

    // 2. Collapse (releases subscription) and immediately re-expand at generation 1.
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(mountSpy).toHaveBeenCalledTimes(2);

    // 3. Authoritative snapshot bumps to generation 2 with updated family history.
    await act(() => {
      appAtomRegistry.set(shellStateAtom, {
        generation: 2,
        removedAt: new Map<ThreadId, number>(),
      } as unknown as EnvironmentShellState);
      appAtomRegistry.set(
        familyResultAtom,
        AsyncResult.success({
          snapshotSequence: 1,
          threads: [gen1Child.source, gen2Child.source],
        } as OrchestrationV2ThreadFamily),
      );
    });

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Fresh from gen 2");
    });
  });
  it("keeps the expanded subscription after an in-flight hover probe settles", async () => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());
    using _timers = fakeTimers();
    const parent = makeTestThread({ id: "probe-expand", title: "Probe parent" });
    const child = makeTestThread({
      id: "probe-live",
      title: "Subagent: Live",
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    });
    const fresh = makeTestThread({
      id: "probe-fresh",
      title: "Subagent: Fresh history",
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    });
    const shell = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const family = Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(
      AsyncResult.initial(true),
    );
    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shell as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockReturnValue(() => {});
    const familySpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(family as ReturnType<typeof threadFamilies.familyAtom>);
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familySpy.mockRestore();
    });
    await using screen = await render(
      <SidebarBranchHarness
        parents={[parent]}
        allThreads={[parent, child]}
        hoverProbeEligibleById={{ [parent.id]: true }}
      />,
    );
    const row = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${scopedThreadKey(scopeThreadRef(ENV_ID, parent.id))}"]`,
    )!;
    await act(() => row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(familySpy).toHaveBeenCalledTimes(1);
    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    )!;
    await act(() => toggle.click());
    expect(mountSpy).toHaveBeenCalledTimes(1);
    await act(() =>
      appAtomRegistry.set(
        family,
        AsyncResult.success({
          snapshotSequence: 1,
          threads: [child.source],
        } as OrchestrationV2ThreadFamily),
      ),
    );
    await act(() => {
      appAtomRegistry.set(shell, {
        generation: 2,
        removedAt: new Map<ThreadId, number>(),
      } as unknown as EnvironmentShellState);
      appAtomRegistry.set(
        family,
        AsyncResult.success({
          snapshotSequence: 2,
          threads: [child.source, fresh.source],
        } as OrchestrationV2ThreadFamily),
      );
    });
    expect(screen.container.textContent).toContain("Fresh history");
  });

  it("loads a persisted expanded branch when its history is absent from the shell", async () => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());
    const parent = makeTestThread({ id: "persisted-parent", title: "Persisted parent" });
    const child = makeTestThread({
      id: "persisted-child",
      title: "Subagent: Restored history",
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    });
    localStorage.setItem(
      SIDEBAR_EXPANDED_BRANCHES_KEY,
      JSON.stringify([scopedThreadKey(scopeThreadRef(ENV_ID, parent.id))]),
    );
    const shell = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const family = Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(
      AsyncResult.success({
        snapshotSequence: 1,
        threads: [child.source],
      } as OrchestrationV2ThreadFamily),
    );
    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shell as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockReturnValue(() => {});
    const familySpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(family as ReturnType<typeof threadFamilies.familyAtom>);
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familySpy.mockRestore();
    });
    await using screen = await render(
      <SidebarBranchHarness parents={[parent]} allThreads={[parent]} />,
    );
    await vi.waitFor(() => expect(screen.container.textContent).toContain("Restored history"));
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it("releases a removed parent's cached family subscription", async () => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());
    const parent = makeTestThread({ id: "removed-parent", title: "Removed parent" });
    const child = makeTestThread({
      id: "removed-child",
      title: "Worker",
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    });
    const key = scopedThreadKey(scopeThreadRef(ENV_ID, parent.id));
    localStorage.setItem(SIDEBAR_EXPANDED_BRANCHES_KEY, JSON.stringify([key]));
    const shell = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const family = Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(
      AsyncResult.success({
        snapshotSequence: 1,
        threads: [parent.source, child.source],
      } as OrchestrationV2ThreadFamily),
    );
    const release = vi.fn();
    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shell as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockReturnValue(release);
    const familySpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(family as ReturnType<typeof threadFamilies.familyAtom>);
    const originalSubscribe = appAtomRegistry.subscribe.bind(appAtomRegistry);
    const unsubscribe = vi.fn();
    const subscribeSpy = vi
      .spyOn(appAtomRegistry, "subscribe")
      .mockImplementation((atom, callback, options) => {
        const stop = originalSubscribe(atom, callback, options);
        return atom === family
          ? () => {
              unsubscribe();
              stop();
            }
          : stop;
      });
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familySpy.mockRestore();
      subscribeSpy.mockRestore();
    });
    await using screen = await render(
      <SidebarBranchHarness parents={[parent]} allThreads={[parent, child]} />,
    );
    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).toContain("Worker");
    await act(() =>
      appAtomRegistry.set(shell, {
        generation: 1,
        removedAt: new Map([[parent.id, 2]]),
      } as unknown as EnvironmentShellState),
    );
    await screen.rerender(<SidebarBranchHarness parents={[]} allThreads={[]} />);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).not.toContain("Removed parent");
  });

  it.each(["click", "keyboard"])("collapses an empty persisted branch with %s", async (method) => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());
    const parent = makeTestThread({ id: `empty-${method}`, title: "Empty parent" });
    const key = scopedThreadKey(scopeThreadRef(ENV_ID, parent.id));
    localStorage.setItem(SIDEBAR_EXPANDED_BRANCHES_KEY, JSON.stringify([key]));
    const shell = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const family = Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(
      AsyncResult.success({
        snapshotSequence: 1,
        threads: [],
      } as unknown as OrchestrationV2ThreadFamily),
    );
    const release = vi.fn();
    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shell as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockReturnValue(release);
    const familySpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(family as ReturnType<typeof threadFamilies.familyAtom>);
    const originalSubscribe = appAtomRegistry.subscribe.bind(appAtomRegistry);
    const unsubscribe = vi.fn();
    const subscribeSpy = vi
      .spyOn(appAtomRegistry, "subscribe")
      .mockImplementation((atom, callback, options) => {
        const stop = originalSubscribe(atom, callback, options);
        return atom === family
          ? () => {
              unsubscribe();
              stop();
            }
          : stop;
      });
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familySpy.mockRestore();
      subscribeSpy.mockRestore();
    });
    await using screen = await render(
      <SidebarBranchHarness parents={[parent]} allThreads={[parent]} />,
    );
    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    );
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(mountSpy).toHaveBeenCalledTimes(1);
    if (method === "click") await userEvent.click(toggle!);
    else {
      screen.container.querySelector<HTMLElement>(`[data-sidebar-row="${key}"]`)!.focus();
      await userEvent.keyboard("{ArrowLeft}");
    }
    expect(JSON.parse(localStorage.getItem(SIDEBAR_EXPANDED_BRANCHES_KEY) ?? "[]")).not.toContain(
      key,
    );
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases the oldest family subscription when expanding the 51st branch", async () => {
    using stack = new DisposableStack();
    stack.use(clearStorageGuard());
    const parents = Array.from({ length: 51 }, (_, i) =>
      makeTestThread({ id: `lru-${i}`, title: `Parent ${i}` }),
    );
    const children = parents.map((parent, i) =>
      makeTestThread({
        id: `lru-child-${i}`,
        title: `Subagent: Child ${i}`,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      }),
    );
    localStorage.setItem(
      SIDEBAR_EXPANDED_BRANCHES_KEY,
      JSON.stringify(
        parents.slice(0, 50).map((parent) => scopedThreadKey(scopeThreadRef(ENV_ID, parent.id))),
      ),
    );
    const shell = Atom.make({
      generation: 1,
      removedAt: new Map<ThreadId, number>(),
    } as unknown as EnvironmentShellState);
    const family = Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(
      AsyncResult.success({
        snapshotSequence: 1,
        threads: [],
      } as unknown as OrchestrationV2ThreadFamily),
    );
    const releases = new Map<string, ReturnType<typeof vi.fn>>();
    const stateSpy = vi
      .spyOn(environmentShell, "stateValueAtom")
      .mockReturnValue(shell as ReturnType<typeof environmentShell.stateValueAtom>);
    const mountSpy = vi.spyOn(threadFamilies, "mount").mockImplementation((_registry, _env, id) => {
      const release = vi.fn();
      releases.set(id, release);
      return release;
    });
    const familySpy = vi
      .spyOn(threadFamilies, "familyAtom")
      .mockReturnValue(family as ReturnType<typeof threadFamilies.familyAtom>);
    stack.defer(() => {
      stateSpy.mockRestore();
      mountSpy.mockRestore();
      familySpy.mockRestore();
    });
    await using screen = await render(
      <SidebarBranchHarness parents={parents} allThreads={[...parents, ...children]} />,
    );
    expect(releases.size).toBe(50);
    const toggles = screen.container.querySelectorAll<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    );
    await userEvent.click(toggles[50]!);
    await vi.waitFor(() => expect(releases.get("lru-0")).toHaveBeenCalledTimes(1));
    expect(releases.get("lru-1")).not.toHaveBeenCalled();
    expect(releases.has("lru-50")).toBe(true);
  });
});
