import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { OrchestrationV2ThreadShell, ScopedThreadRef } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useRef, useState } from "react";

import type { SidebarThreadBranchControl } from "../../components/sidebar/SidebarThreadRow";
import { m } from "../../i18n/messages";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useExpandedSubagentBranches } from "../storage";
import {
  MAX_SUBAGENT_DEPTH,
  buildSubagentIndex,
  buildSubagentTree,
  familyThreadToSubagentLike,
  type SidebarSubagentThreadLike,
  type SubagentBranchNode,
} from "./subagentBranches";

const DEFAULT_HOVER_PROBE_DEBOUNCE_MS = 250;
const DEFAULT_MAX_CONCURRENT_PROBES = 2;

export interface SubagentBranchLoadState {
  readonly loading: boolean;
  readonly error: string | null;
  readonly loaded: boolean;
}

export interface UseSubagentBranchesOptions {
  readonly fetchThreadFamily?:
    | ((threadRef: ScopedThreadRef) => Promise<ReadonlyArray<OrchestrationV2ThreadShell>>)
    | undefined;
  readonly hoverDebounceMs?: number | undefined;
  readonly maxConcurrentProbes?: number | undefined;
  readonly shellGenerationKey?: string | undefined;
  readonly maxDepth?: number | undefined;
}

export interface UseSubagentBranchesResult {
  readonly index: ReadonlyMap<string, ReadonlyArray<SidebarSubagentThreadLike>>;
  readonly isExpanded: (threadKey: string) => boolean;
  readonly hasChildren: (threadKey: string) => boolean;
  readonly getBranchNodes: (parentKey: string) => ReadonlyArray<SubagentBranchNode>;
  readonly getBranchLoadState: (threadKey: string) => SubagentBranchLoadState;
  readonly toggleBranch: (threadRef: ScopedThreadRef) => void;
  readonly retryBranch: (threadRef: ScopedThreadRef) => void;
  readonly scheduleHoverProbe: (
    threadRef: ScopedThreadRef,
    options: { readonly eligible: boolean },
  ) => void;
  readonly cancelHoverProbe: (threadRef: ScopedThreadRef) => void;
  readonly getBranchControl: (
    threadRef: ScopedThreadRef,
    options?: { readonly hoverProbeEligible?: boolean },
  ) => SidebarThreadBranchControl;
}

const IDLE_LOAD_STATE: SubagentBranchLoadState = {
  loading: false,
  error: null,
  loaded: false,
};

function formatFetchError(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return m(msg("Failed to load subagents"));
}

export function useSubagentBranches(
  allThreads: ReadonlyArray<SidebarSubagentThreadLike>,
  options: UseSubagentBranchesOptions = {},
): UseSubagentBranchesResult {
  const hoverDebounceMs = options.hoverDebounceMs ?? DEFAULT_HOVER_PROBE_DEBOUNCE_MS;
  const maxConcurrentProbes = options.maxConcurrentProbes ?? DEFAULT_MAX_CONCURRENT_PROBES;
  const maxDepth = options.maxDepth ?? MAX_SUBAGENT_DEPTH;
  const shellGenerationKey = options.shellGenerationKey ?? "";

  const expandedBranches = useExpandedSubagentBranches();
  const runThreadFamilyQuery = useAtomQueryRunner(orchestrationEnvironment.threadFamily, {
    reportFailure: false,
    refresh: false,
  });

  const [familyThreadsByKey, setFamilyThreadsByKey] = useState<
    Readonly<Record<string, ReadonlyArray<SidebarSubagentThreadLike>>>
  >({});
  const [loadStateByKey, setLoadStateByKey] = useState<
    Readonly<Record<string, SubagentBranchLoadState>>
  >({});

  const mountedRef = useRef(true);
  const generationRef = useRef(shellGenerationKey);
  const loadedKeysRef = useRef(new Set<string>());
  const probedKeysRef = useRef(new Set<string>());
  const inFlightKeysRef = useRef(new Set<string>());
  const inFlightProbeKeysRef = useRef(new Set<string>());
  const probeTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const probeQueueRef = useRef<Array<{ readonly key: string; readonly ref: ScopedThreadRef }>>([]);

  const syncGeneration = (): void => {
    if (generationRef.current !== shellGenerationKey) {
      generationRef.current = shellGenerationKey;
      probedKeysRef.current.clear();
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending hover probe timers and blocks stale state updates after unmount
  useEffect(() => {
    mountedRef.current = true;
    const timers = probeTimersRef.current;
    const queue = probeQueueRef.current;
    return () => {
      mountedRef.current = false;
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      queue.length = 0;
    };
  }, []);

  const fetchFamily = async (
    threadRef: ScopedThreadRef,
  ): Promise<ReadonlyArray<OrchestrationV2ThreadShell>> => {
    if (options.fetchThreadFamily !== undefined) {
      return options.fetchThreadFamily(threadRef);
    }
    const result = await runThreadFamilyQuery({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (result._tag === "Failure") {
      throw new Error(formatEnvironmentQueryError(result.cause));
    }
    return result.value.threads;
  };

  const loadFamily = (
    threadRef: ScopedThreadRef,
    mode: "expand" | "probe",
    forceRetry = false,
  ): void => {
    syncGeneration();
    const key = scopedThreadKey(threadRef);
    if (!forceRetry && loadedKeysRef.current.has(key)) {
      return;
    }
    if (inFlightKeysRef.current.has(key)) {
      return;
    }
    inFlightKeysRef.current.add(key);

    if (mode === "expand") {
      setLoadStateByKey((current) => ({
        ...current,
        [key]: { loading: true, error: null, loaded: current[key]?.loaded ?? false },
      }));
    } else {
      inFlightProbeKeysRef.current.add(key);
      probedKeysRef.current.add(key);
    }

    void fetchFamily(threadRef)
      .then((threads) => {
        loadedKeysRef.current.add(key);
        probedKeysRef.current.add(key);
        if (!mountedRef.current) return;
        const normalized = threads.map((shell) =>
          familyThreadToSubagentLike(threadRef.environmentId, shell),
        );
        setFamilyThreadsByKey((current) => ({
          ...current,
          [key]: normalized,
        }));
        setLoadStateByKey((current) => ({
          ...current,
          [key]: { loading: false, error: null, loaded: true },
        }));
      })
      .catch((error: unknown) => {
        if (!mountedRef.current) return;
        if (mode === "expand") {
          setLoadStateByKey((current) => ({
            ...current,
            [key]: {
              loading: false,
              error: formatFetchError(error),
              loaded: current[key]?.loaded ?? false,
            },
          }));
        }
      })
      .finally(() => {
        inFlightKeysRef.current.delete(key);
        if (mode === "probe") {
          inFlightProbeKeysRef.current.delete(key);
          drainProbeQueue();
        }
      });
  };

  const drainProbeQueue = (): void => {
    if (!mountedRef.current) return;
    while (inFlightProbeKeysRef.current.size < maxConcurrentProbes) {
      const next = probeQueueRef.current.shift();
      if (next === undefined) break;
      if (
        probedKeysRef.current.has(next.key) ||
        loadedKeysRef.current.has(next.key) ||
        inFlightKeysRef.current.has(next.key)
      ) {
        continue;
      }
      loadFamily(next.ref, "probe");
    }
  };

  const mergedThreads: SidebarSubagentThreadLike[] = [...allThreads];
  for (const familyThreads of Object.values(familyThreadsByKey)) {
    for (const thread of familyThreads) {
      mergedThreads.push(thread);
    }
  }
  const index = buildSubagentIndex(mergedThreads);

  const hasChildren = (threadKey: string): boolean => (index.get(threadKey)?.length ?? 0) > 0;

  const getBranchNodes = (parentKey: string): ReadonlyArray<SubagentBranchNode> =>
    buildSubagentTree(parentKey, index, maxDepth);

  const getBranchLoadState = (threadKey: string): SubagentBranchLoadState =>
    loadStateByKey[threadKey] ?? IDLE_LOAD_STATE;

  const cancelHoverProbe = (threadRef: ScopedThreadRef): void => {
    const key = scopedThreadKey(threadRef);
    const timer = probeTimersRef.current.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      probeTimersRef.current.delete(key);
    }
    const queueIndex = probeQueueRef.current.findIndex((entry) => entry.key === key);
    if (queueIndex !== -1) {
      probeQueueRef.current.splice(queueIndex, 1);
    }
  };

  const scheduleHoverProbe = (
    threadRef: ScopedThreadRef,
    probeOptions: { readonly eligible: boolean },
  ): void => {
    if (!probeOptions.eligible) {
      return;
    }
    syncGeneration();
    const key = scopedThreadKey(threadRef);
    if (
      probedKeysRef.current.has(key) ||
      loadedKeysRef.current.has(key) ||
      inFlightKeysRef.current.has(key) ||
      probeTimersRef.current.has(key) ||
      probeQueueRef.current.some((entry) => entry.key === key)
    ) {
      return;
    }

    const timer = setTimeout(() => {
      probeTimersRef.current.delete(key);
      if (!mountedRef.current) return;
      if (
        probedKeysRef.current.has(key) ||
        loadedKeysRef.current.has(key) ||
        inFlightKeysRef.current.has(key)
      ) {
        return;
      }
      if (inFlightProbeKeysRef.current.size < maxConcurrentProbes) {
        loadFamily(threadRef, "probe");
      } else {
        probeQueueRef.current.push({ key, ref: threadRef });
      }
    }, hoverDebounceMs);

    probeTimersRef.current.set(key, timer);
  };

  const toggleBranch = (threadRef: ScopedThreadRef): void => {
    const key = scopedThreadKey(threadRef);
    const willExpand = !expandedBranches.isExpanded(key);
    expandedBranches.toggleBranch(key);
    if (willExpand) {
      cancelHoverProbe(threadRef);
      loadFamily(threadRef, "expand");
    }
  };

  const retryBranch = (threadRef: ScopedThreadRef): void => {
    cancelHoverProbe(threadRef);
    loadFamily(threadRef, "expand", true);
  };

  const getBranchControl = (
    threadRef: ScopedThreadRef,
    controlOptions?: { readonly hoverProbeEligible?: boolean },
  ): SidebarThreadBranchControl => {
    const key = scopedThreadKey(threadRef);
    const eligible = controlOptions?.hoverProbeEligible ?? false;
    return {
      hasChildren: hasChildren(key),
      expanded: expandedBranches.isExpanded(key),
      onToggle: () => toggleBranch(threadRef),
      ...(eligible
        ? {
            onHoverStart: () => scheduleHoverProbe(threadRef, { eligible: true }),
            onHoverEnd: () => cancelHoverProbe(threadRef),
          }
        : {}),
    };
  };

  return {
    index,
    isExpanded: expandedBranches.isExpanded,
    hasChildren,
    getBranchNodes,
    getBranchLoadState,
    toggleBranch,
    retryBranch,
    scheduleHoverProbe,
    cancelHoverProbe,
    getBranchControl,
  };
}
