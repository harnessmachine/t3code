import type { OrchestrationV2PlanStep, RunId } from "@t3tools/contracts";
import { CheckIcon, CircleIcon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import type { TimelineLatestRun } from "../../components/chat/MessagesTimeline.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import type { TaskListPlan, findLatestTaskList } from "../../session-logic";
import { LoaderGrid } from "./LoaderGrid";

export const TODO_HIDE_HOLD_MS = 1000;
export const TODO_HIDE_FADE_MS = 300;

const ACTIVE_RUN_STATUSES = new Set<TimelineLatestRun["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const STATUS_LABEL = {
  pending: msg("Pending", { $context: "task step that has not started" }),
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], ReturnType<typeof msg>>;

type TodoCardPhase = "hidden" | "visible" | "holding" | "fading";

interface TodoCardLifecycleState {
  readonly threadKey: string;
  readonly phase: TodoCardPhase;
  readonly displayPlan: TaskListPlan | null;
}

function resolveTodoActiveRunId(
  runningRunId: RunId | null | undefined,
  latestRun: TimelineLatestRun | null | undefined,
): RunId | null {
  if (runningRunId != null) {
    return runningRunId;
  }
  if (latestRun != null && ACTIVE_RUN_STATUSES.has(latestRun.status)) {
    return latestRun.runId;
  }
  return null;
}

function isPlanFullyCompleted(plan: TaskListPlan): boolean {
  return plan.steps.length > 0 && plan.steps.every((step) => step.status === "completed");
}

function shouldShowLiveTodoPlan(input: {
  readonly plan: TaskListPlan | null;
  readonly isWorking: boolean;
  readonly activeRunId: RunId | null;
}): boolean {
  const { plan, isWorking, activeRunId } = input;
  if (!isWorking || plan === null || plan.steps.length === 0) {
    return false;
  }
  if (isPlanFullyCompleted(plan) && plan.runId !== activeRunId) {
    return false;
  }
  return true;
}

function deriveNextLifecycleState(
  prev: TodoCardLifecycleState,
  input: {
    readonly threadKey: string;
    readonly plan: TaskListPlan | null;
    readonly isWorking: boolean;
    readonly activeRunId: RunId | null;
  },
): TodoCardLifecycleState {
  const { threadKey, plan, isWorking, activeRunId } = input;
  const live = shouldShowLiveTodoPlan({ plan, isWorking, activeRunId });

  if (prev.threadKey !== threadKey) {
    return live && plan !== null
      ? { threadKey, phase: "visible", displayPlan: plan }
      : { threadKey, phase: "hidden", displayPlan: null };
  }

  if (live && plan !== null) {
    if (prev.phase === "visible" && prev.displayPlan === plan) {
      return prev;
    }
    return { threadKey, phase: "visible", displayPlan: plan };
  }

  // A new active turn without an eligible live plan cancels any lingering hold/fade immediately
  // so a previous run's completed list never flashes beneath the new turn's activity.
  if (isWorking) {
    if (prev.phase === "hidden" && prev.displayPlan === null) {
      return prev;
    }
    return { threadKey, phase: "hidden", displayPlan: null };
  }

  if (prev.phase === "visible" && prev.displayPlan !== null) {
    const snapshot =
      plan !== null && plan.steps.length > 0 && plan.runId === prev.displayPlan.runId
        ? plan
        : prev.displayPlan;
    return { threadKey, phase: "holding", displayPlan: snapshot };
  }

  if (prev.phase === "holding" || prev.phase === "fading") {
    if (
      prev.displayPlan !== null &&
      plan !== null &&
      plan.steps.length > 0 &&
      plan.runId === prev.displayPlan.runId &&
      plan !== prev.displayPlan
    ) {
      return { ...prev, displayPlan: plan };
    }
    return prev;
  }

  return prev;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function StepStatusIcon({ status }: { readonly status: OrchestrationV2PlanStep["status"] }) {
  if (status === "running") {
    return <LoaderGrid variant="dots" />;
  }
  if (status === "completed") {
    return <CheckIcon className="size-4 text-success/80" strokeWidth={2.2} />;
  }
  return <CircleIcon className="size-4.5 text-muted-foreground/55" strokeWidth={1.5} />;
}

interface DockedSessionTodoCardProps {
  readonly plan: ReturnType<typeof findLatestTaskList>;
  readonly isWorking: boolean;
  readonly activeRunId?: RunId | null;
  readonly threadKey?: string;
  readonly wrapInTimelineFrame?: boolean;
}

export function DockedSessionTodoCard({
  plan,
  isWorking,
  activeRunId = null,
  threadKey = "",
  wrapInTimelineFrame = false,
}: DockedSessionTodoCardProps) {
  const gt = useGT();
  const m = useMessages();

  const [state, setState] = useState<TodoCardLifecycleState>(() => {
    const live = shouldShowLiveTodoPlan({ plan, isWorking, activeRunId });
    return live && plan !== null
      ? { threadKey, phase: "visible", displayPlan: plan }
      : { threadKey, phase: "hidden", displayPlan: null };
  });

  const nextState = deriveNextLifecycleState(state, {
    threadKey,
    plan,
    isWorking,
    activeRunId,
  });
  if (nextState !== state) {
    setState(nextState);
  }

  const currentState = nextState;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives post-turn hold delay and fade-out unmount timers
  useEffect(() => {
    if (currentState.phase === "holding") {
      const timer = window.setTimeout(() => {
        setState((current) => {
          if (current.phase !== "holding" || current.threadKey !== threadKey) {
            return current;
          }
          if (prefersReducedMotion()) {
            return { threadKey, phase: "hidden", displayPlan: null };
          }
          return { ...current, phase: "fading" };
        });
      }, TODO_HIDE_HOLD_MS);
      return () => window.clearTimeout(timer);
    }

    if (currentState.phase === "fading") {
      const fadeMs = prefersReducedMotion() ? 0 : TODO_HIDE_FADE_MS;
      const timer = window.setTimeout(() => {
        setState((current) => {
          if (current.phase !== "fading" || current.threadKey !== threadKey) {
            return current;
          }
          return { threadKey, phase: "hidden", displayPlan: null };
        });
      }, fadeMs);
      return () => window.clearTimeout(timer);
    }

    return undefined;
  }, [currentState.phase, threadKey]);

  if (currentState.phase === "hidden" || currentState.displayPlan === null) {
    return null;
  }

  const isFading = currentState.phase === "fading";
  const card = (
    <section
      aria-label={gt("Tasks")}
      aria-hidden={isFading ? true : undefined}
      data-docked-session-todo-card="true"
      data-todo-visibility={currentState.phase}
      className={cn(
        "mt-2 mb-3 rounded-2xl border border-border/80 bg-card/75 px-4 py-3.5 backdrop-blur-sm transition-[opacity,transform] duration-300 ease-out starting:opacity-0 motion-reduce:translate-y-0 motion-reduce:transition-none",
        isFading ? "pointer-events-none -translate-y-1 opacity-0" : "translate-y-0 opacity-100",
      )}
    >
      <ul data-docked-todo-list="true" className="flex min-w-0 flex-col gap-2.5">
        {currentState.displayPlan.steps.map((step) => (
          <li
            key={step.id}
            data-todo-step-status={step.status}
            className="flex min-w-0 items-center gap-3 text-sm leading-6"
          >
            <span aria-hidden="true" className="flex size-4.5 shrink-0 items-center justify-center">
              <StepStatusIcon status={step.status} />
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      step.status === "running"
                        ? "font-medium text-foreground"
                        : step.status === "completed"
                          ? "text-muted-foreground/65 line-through decoration-muted-foreground/45"
                          : "text-foreground/85",
                    )}
                  />
                }
              >
                <span className="sr-only">{m(STATUS_LABEL[step.status])}: </span>
                {step.text}
              </TooltipTrigger>
              <TooltipPopup side="top" align="start">
                {step.text}
              </TooltipPopup>
            </Tooltip>
          </li>
        ))}
      </ul>
    </section>
  );

  if (!wrapInTimelineFrame) {
    return card;
  }

  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane overflow-x-clip">{card}</div>
    </div>
  );
}

export function TimelineSessionTodoCard({
  plan,
  isWorking,
  runningRunId,
  latestRun,
  threadKey,
}: {
  readonly plan: ReturnType<typeof findLatestTaskList>;
  readonly isWorking: boolean;
  readonly runningRunId: RunId | null;
  readonly latestRun: TimelineLatestRun | null;
  readonly threadKey: string;
}) {
  return (
    <DockedSessionTodoCard
      plan={plan}
      isWorking={isWorking}
      activeRunId={resolveTodoActiveRunId(runningRunId, latestRun)}
      threadKey={threadKey}
      wrapInTimelineFrame
    />
  );
}
