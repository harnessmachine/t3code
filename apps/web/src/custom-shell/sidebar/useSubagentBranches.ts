import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type {
  EnvironmentId,
  OrchestrationV2ThreadFamily,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "../../state/query";
import { environmentShell } from "../../state/shell";
import { threadFamilies } from "../../state/threads";
import { useExpandedSubagentBranches } from "../storage";
import {
  MAX_SUBAGENT_DEPTH,
  buildSubagentIndex,
  buildSubagentTree,
  familyThreadToSubagentLike,
  isAvailableSubagentThread,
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
    | ((
        threadRef: ScopedThreadRef,
      ) => Promise<ReadonlyArray<OrchestrationV2ThreadShell> | OrchestrationV2ThreadFamily>)
    | undefined;
  readonly removedAtByKey?: ReadonlyMap<string, number> | undefined;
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
  readonly handleBranchHoverStart: (threadRef: ScopedThreadRef) => void;
  readonly handleBranchHoverEnd: (threadRef: ScopedThreadRef) => void;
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

function normalizeFetchedFamily(
  environmentId: EnvironmentId,
  payload: ReadonlyArray<OrchestrationV2ThreadShell> | OrchestrationV2ThreadFamily,
): ReadonlyArray<SidebarSubagentThreadLike> {
  if (Array.isArray(payload)) {
    return payload.map((shell) => familyThreadToSubagentLike(environmentId, shell, 0));
  }
  const family = payload as OrchestrationV2ThreadFamily;
  return family.threads.map((shell) =>
    familyThreadToSubagentLike(environmentId, shell, family.snapshotSequence),
  );
}

interface CachedFamilyEntry {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly threads: ReadonlyArray<SidebarSubagentThreadLike>;
}

function readEnvironmentGeneration(environmentId: EnvironmentId): number {
  return appAtomRegistry.get(environmentShell.stateValueAtom(environmentId)).generation;
}

function collectRemovedAtByKey(
  allThreads: ReadonlyArray<SidebarSubagentThreadLike>,
  activeFamilyEntries: ReadonlyArray<CachedFamilyEntry>,
  explicitRemovedAtByKey: ReadonlyMap<string, number> | undefined,
  useAtomStore: boolean,
): ReadonlyMap<string, number> | undefined {
  if (!useAtomStore) {
    return explicitRemovedAtByKey;
  }

  const environmentIds = new Set<EnvironmentId>();
  for (const thread of allThreads) {
    environmentIds.add(thread.environmentId);
  }
  for (const entry of activeFamilyEntries) {
    environmentIds.add(entry.environmentId);
    for (const thread of entry.threads) {
      environmentIds.add(thread.environmentId);
    }
  }

  let merged: Map<string, number> | undefined =
    explicitRemovedAtByKey !== undefined ? new Map(explicitRemovedAtByKey) : undefined;

  for (const environmentId of environmentIds) {
    const removedAt = appAtomRegistry.get(environmentShell.stateValueAtom(environmentId)).removedAt;
    if (removedAt.size === 0) continue;
    merged ??= new Map<string, number>();
    for (const [threadId, sequence] of removedAt) {
      merged.set(scopedThreadKey(scopeThreadRef(environmentId, threadId)), sequence);
    }
  }

  return merged;
}

export function useSubagentBranches(
  allThreads: ReadonlyArray<SidebarSubagentThreadLike>,
  options: UseSubagentBranchesOptions = {},
): UseSubagentBranchesResult {
  const hoverDebounceMs = options.hoverDebounceMs ?? DEFAULT_HOVER_PROBE_DEBOUNCE_MS;
  const maxConcurrentProbes = options.maxConcurrentProbes ?? DEFAULT_MAX_CONCURRENT_PROBES;
  const maxDepth = options.maxDepth ?? MAX_SUBAGENT_DEPTH;
  const shellGenerationKey = options.shellGenerationKey ?? "";
  const useAtomStore = options.fetchThreadFamily === undefined;

  const expandedBranches = useExpandedSubagentBranches();

  const [familyThreadsByKey, setFamilyThreadsByKey] = useState<
    Readonly<Record<string, CachedFamilyEntry>>
  >({});
  const [loadStateByKey, setLoadStateByKey] = useState<
    Readonly<Record<string, SubagentBranchLoadState>>
  >({});

  const mountedRef = useRef(true);
  const generationKeyRef = useRef(shellGenerationKey);
  const lastSeenGenerationByEnvRef = useRef(new Map<EnvironmentId, number>());
  const loadedGenerationByKeyRef = useRef(new Map<string, number>());
  const probedGenerationByKeyRef = useRef(new Map<string, number>());
  const inFlightKeysRef = useRef(new Set<string>());
  const inFlightProbeKeysRef = useRef(new Set<string>());
  const probeTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const probeQueueRef = useRef<Array<{ readonly key: string; readonly ref: ScopedThreadRef }>>([]);
  const probeUnsubscribesRef = useRef(new Map<string, () => void>());
  const familyReleasesRef = useRef(new Map<string, () => void>());
  const familyUnsubscribesRef = useRef(new Map<string, () => void>());

  const syncGeneration = (): void => {
    if (generationKeyRef.current !== shellGenerationKey) {
      generationKeyRef.current = shellGenerationKey;
      probedGenerationByKeyRef.current.clear();
    }
  };

  const currentGenerationFor = (environmentId: EnvironmentId): number =>
    useAtomStore ? readEnvironmentGeneration(environmentId) : 1;

  const syncEnvironmentGeneration = (environmentId: EnvironmentId): number => {
    const generation = currentGenerationFor(environmentId);
    if (!useAtomStore) return generation;
    const previous = lastSeenGenerationByEnvRef.current.get(environmentId);
    if (previous !== undefined && previous !== generation) {
      const envPrefix = `${environmentId}:`;
      for (const key of probedGenerationByKeyRef.current.keys()) {
        if (key.startsWith(envPrefix)) {
          probedGenerationByKeyRef.current.delete(key);
        }
      }
      for (const key of loadedGenerationByKeyRef.current.keys()) {
        if (key.startsWith(envPrefix)) {
          loadedGenerationByKeyRef.current.delete(key);
        }
      }
    }
    lastSeenGenerationByEnvRef.current.set(environmentId, generation);
    return generation;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending hover probe timers and releases mounted threadFamilies handles on unmount
  useEffect(() => {
    mountedRef.current = true;
    const timers = probeTimersRef.current;
    const queue = probeQueueRef.current;
    const unsubscribes = familyUnsubscribesRef.current;
    const probeUnsubscribes = probeUnsubscribesRef.current;
    const releases = familyReleasesRef.current;
    const inFlight = inFlightKeysRef.current;
    const inFlightProbes = inFlightProbeKeysRef.current;
    return () => {
      mountedRef.current = false;
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      queue.length = 0;
      for (const unsubscribe of unsubscribes.values()) {
        unsubscribe();
      }
      unsubscribes.clear();
      for (const unsubscribe of probeUnsubscribes.values()) unsubscribe();
      probeUnsubscribes.clear();
      for (const release of releases.values()) {
        release();
      }
      releases.clear();
      inFlight.clear();
      inFlightProbes.clear();
    };
  }, []);

  const releaseFamilySubscription = (key: string): void => {
    const unsubscribe = familyUnsubscribesRef.current.get(key);
    if (unsubscribe !== undefined) {
      unsubscribe();
      familyUnsubscribesRef.current.delete(key);
    }
    const release = familyReleasesRef.current.get(key);
    if (release !== undefined) {
      release();
      familyReleasesRef.current.delete(key);
    }
    inFlightKeysRef.current.delete(key);
    setLoadStateByKey((current) => {
      const existing = current[key];
      if (existing === undefined || !existing.loading) return current;
      return {
        ...current,
        [key]: { ...existing, loading: false },
      };
    });
  };

  const finishInFlight = (key: string, mode: "expand" | "probe"): void => {
    if (mode === "expand") inFlightKeysRef.current.delete(key);
    if (mode === "probe") {
      inFlightProbeKeysRef.current.delete(key);
      drainProbeQueue();
    }
  };

  const loadFamilyViaAtomStore = (
    threadRef: ScopedThreadRef,
    key: string,
    mode: "expand" | "probe",
    forceRetry: boolean,
  ): void => {
    const generation = syncEnvironmentGeneration(threadRef.environmentId);
    if (generation === 0) {
      // Authoritative shell has not landed yet; do not consume a probe slot.
      if (mode === "probe") {
        return;
      }
    } else if (
      !forceRetry &&
      loadedGenerationByKeyRef.current.get(key) === generation &&
      (mode === "probe" ||
        (familyUnsubscribesRef.current.has(key) && familyReleasesRef.current.has(key)))
    ) {
      return;
    }

    if (mode === "expand" && inFlightKeysRef.current.has(key)) return;
    if (
      mode === "probe" &&
      (inFlightKeysRef.current.has(key) || inFlightProbeKeysRef.current.has(key))
    )
      return;
    if (mode === "expand") inFlightKeysRef.current.add(key);

    if (mode === "expand") {
      if (!familyReleasesRef.current.has(key)) {
        familyReleasesRef.current.set(
          key,
          threadFamilies.mount(appAtomRegistry, threadRef.environmentId, threadRef.threadId),
        );
      }
      if (forceRetry) {
        threadFamilies.refresh(appAtomRegistry, threadRef.environmentId, threadRef.threadId);
      }
    } else {
      inFlightProbeKeysRef.current.add(key);
      probedGenerationByKeyRef.current.set(key, generation);
    }

    const subscriptions =
      mode === "expand" ? familyUnsubscribesRef.current : probeUnsubscribesRef.current;
    const previousUnsubscribe = subscriptions.get(key);
    if (previousUnsubscribe !== undefined) {
      previousUnsubscribe();
      subscriptions.delete(key);
    }

    const familyAtom = threadFamilies.familyAtom(threadRef.environmentId, threadRef.threadId);
    let settledThisLoad = false;
    let subscriptionActive = true;

    const handleResult = (
      result: AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>,
    ): void => {
      if (!mountedRef.current || !subscriptionActive) return;
      const readState = threadFamilyRead(result);

      if (readState === "pending") {
        if (mode === "expand") {
          setLoadStateByKey((current) => ({
            ...current,
            [key]: { loading: true, error: null, loaded: current[key]?.loaded ?? false },
          }));
        }
        return;
      }

      if (readState === "settled" && AsyncResult.isSuccess(result)) {
        const currentGen = syncEnvironmentGeneration(threadRef.environmentId);
        loadedGenerationByKeyRef.current.set(key, currentGen);
        probedGenerationByKeyRef.current.set(key, currentGen);
        const normalized = normalizeFetchedFamily(threadRef.environmentId, result.value);
        setFamilyThreadsByKey((current) => ({
          ...current,
          [key]: {
            environmentId: threadRef.environmentId,
            generation: currentGen,
            threads: normalized,
          },
        }));
        setLoadStateByKey((current) => ({
          ...current,
          [key]: { loading: false, error: null, loaded: true },
        }));
      } else if (readState === "failed" && AsyncResult.isFailure(result)) {
        if (mode === "expand") {
          setLoadStateByKey((current) => ({
            ...current,
            [key]: {
              loading: false,
              error: formatEnvironmentQueryError(result.cause),
              loaded: current[key]?.loaded ?? false,
            },
          }));
        }
      }

      if (!settledThisLoad) {
        settledThisLoad = true;
        if (mode === "probe") {
          const unsubscribe = probeUnsubscribesRef.current.get(key);
          if (unsubscribe !== undefined) {
            unsubscribe();
            probeUnsubscribesRef.current.delete(key);
          }
        }
        finishInFlight(key, mode);
      }
    };

    const rawUnsubscribe = appAtomRegistry.subscribe(familyAtom, handleResult, { immediate: true });
    const unsubscribe = () => {
      subscriptionActive = false;
      rawUnsubscribe();
    };
    if (settledThisLoad && mode === "probe") {
      unsubscribe();
    } else {
      subscriptions.set(key, unsubscribe);
    }
  };

  const loadFamily = (
    threadRef: ScopedThreadRef,
    mode: "expand" | "probe",
    forceRetry = false,
  ): void => {
    syncGeneration();
    const key = scopedThreadKey(threadRef);

    if (useAtomStore) {
      loadFamilyViaAtomStore(threadRef, key, mode, forceRetry);
      return;
    }

    const generation = currentGenerationFor(threadRef.environmentId);
    if (!forceRetry && loadedGenerationByKeyRef.current.get(key) === generation) {
      return;
    }
    if (inFlightKeysRef.current.has(key) || inFlightProbeKeysRef.current.has(key)) {
      return;
    }
    if (mode === "expand") inFlightKeysRef.current.add(key);

    if (mode === "expand") {
      setLoadStateByKey((current) => ({
        ...current,
        [key]: { loading: true, error: null, loaded: current[key]?.loaded ?? false },
      }));
    } else {
      inFlightProbeKeysRef.current.add(key);
      probedGenerationByKeyRef.current.set(key, generation);
    }

    void options.fetchThreadFamily!(threadRef)
      .then((payload) => {
        loadedGenerationByKeyRef.current.set(key, generation);
        probedGenerationByKeyRef.current.set(key, generation);
        if (!mountedRef.current) return;
        const normalized = normalizeFetchedFamily(threadRef.environmentId, payload);
        setFamilyThreadsByKey((current) => ({
          ...current,
          [key]: {
            environmentId: threadRef.environmentId,
            generation,
            threads: normalized,
          },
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
        finishInFlight(key, mode);
      });
  };

  const drainProbeQueue = (): void => {
    if (!mountedRef.current) return;
    while (inFlightProbeKeysRef.current.size < maxConcurrentProbes) {
      const next = probeQueueRef.current.shift();
      if (next === undefined) break;
      const generation = syncEnvironmentGeneration(next.ref.environmentId);
      if (
        (useAtomStore && generation === 0) ||
        probedGenerationByKeyRef.current.get(next.key) === generation ||
        loadedGenerationByKeyRef.current.get(next.key) === generation ||
        inFlightKeysRef.current.has(next.key) ||
        inFlightProbeKeysRef.current.has(next.key)
      ) {
        continue;
      }
      loadFamily(next.ref, "probe");
    }
  };

  const mergedThreads: SidebarSubagentThreadLike[] = [...allThreads];
  const activeFamilyEntries: CachedFamilyEntry[] = [];
  for (const entry of Object.values(familyThreadsByKey)) {
    if (useAtomStore && entry.generation !== readEnvironmentGeneration(entry.environmentId)) {
      continue;
    }
    activeFamilyEntries.push(entry);
    for (const thread of entry.threads) {
      mergedThreads.push(thread);
    }
  }
  const removedAtByKey = collectRemovedAtByKey(
    allThreads,
    activeFamilyEntries,
    options.removedAtByKey,
    useAtomStore,
  );
  const index = buildSubagentIndex(mergedThreads, { removedAtByKey });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize external family subscriptions with persisted expansion state and available threads
  useEffect(() => {
    if (!useAtomStore) return;
    const expanded = new Set(expandedBranches.expandedBranchKeys);
    const available = new Map(
      allThreads
        .filter((thread) => isAvailableSubagentThread(thread, removedAtByKey))
        .map((thread) => {
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          return [scopedThreadKey(ref), ref] as const;
        }),
    );
    for (const key of familyReleasesRef.current.keys()) {
      if (!expanded.has(key) || !available.has(key)) releaseFamilySubscription(key);
    }
    for (const key of expanded) {
      const ref = available.get(key);
      if (ref && (!useAtomStore || !familyUnsubscribesRef.current.has(key))) {
        loadFamily(ref, "expand");
      }
    }
  });

  const hasChildren = (threadKey: string): boolean => (index.get(threadKey)?.length ?? 0) > 0;

  const getBranchNodes = (parentKey: string): ReadonlyArray<SubagentBranchNode> =>
    buildSubagentTree(parentKey, index, maxDepth);

  const getBranchLoadState = (threadKey: string): SubagentBranchLoadState => {
    const state = loadStateByKey[threadKey] ?? IDLE_LOAD_STATE;
    if (!useAtomStore) return state;
    const cached = familyThreadsByKey[threadKey];
    if (
      cached !== undefined &&
      cached.generation !== readEnvironmentGeneration(cached.environmentId)
    ) {
      return state.loaded ? { ...state, loaded: false } : state;
    }
    return state;
  };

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

  const scheduleHoverProbe = (threadRef: ScopedThreadRef): void => {
    syncGeneration();
    const key = scopedThreadKey(threadRef);
    const generation = syncEnvironmentGeneration(threadRef.environmentId);
    if (
      (useAtomStore && generation === 0) ||
      probedGenerationByKeyRef.current.get(key) === generation ||
      loadedGenerationByKeyRef.current.get(key) === generation ||
      inFlightKeysRef.current.has(key) ||
      inFlightProbeKeysRef.current.has(key) ||
      probeTimersRef.current.has(key) ||
      probeQueueRef.current.some((entry) => entry.key === key)
    ) {
      return;
    }

    const timer = setTimeout(() => {
      probeTimersRef.current.delete(key);
      if (!mountedRef.current) return;
      const latestGeneration = syncEnvironmentGeneration(threadRef.environmentId);
      if (
        (useAtomStore && latestGeneration === 0) ||
        probedGenerationByKeyRef.current.get(key) === latestGeneration ||
        loadedGenerationByKeyRef.current.get(key) === latestGeneration ||
        inFlightKeysRef.current.has(key) ||
        inFlightProbeKeysRef.current.has(key)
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

  const toggleBranch = useStableCallback((threadRef: ScopedThreadRef): void => {
    const key = scopedThreadKey(threadRef);
    const willExpand = !expandedBranches.isExpanded(key);
    expandedBranches.toggleBranch(key);
    if (willExpand) {
      cancelHoverProbe(threadRef);
      loadFamily(threadRef, "expand");
    } else if (useAtomStore) {
      releaseFamilySubscription(key);
    }
  });

  const retryBranch = useStableCallback((threadRef: ScopedThreadRef): void => {
    cancelHoverProbe(threadRef);
    loadFamily(threadRef, "expand", true);
  });

  const handleBranchHoverStart = useStableCallback((threadRef: ScopedThreadRef): void => {
    scheduleHoverProbe(threadRef);
  });

  const handleBranchHoverEnd = useStableCallback((threadRef: ScopedThreadRef): void => {
    cancelHoverProbe(threadRef);
  });

  return {
    index,
    isExpanded: expandedBranches.isExpanded,
    hasChildren,
    getBranchNodes,
    getBranchLoadState,
    toggleBranch,
    retryBranch,
    handleBranchHoverStart,
    handleBranchHoverEnd,
  };
}
