import type { OrchestrationV2PlanStep } from "@t3tools/contracts";
import { ChevronDownIcon, CircleCheckIcon, CircleIcon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import type { findLatestTaskList } from "../../session-logic";
import { LoaderGrid } from "./LoaderGrid";

const STATUS_LABEL = {
  pending: msg("Pending", { $context: "task step that has not started" }),
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], ReturnType<typeof msg>>;

const expandedByThreadKey = new Map<string, boolean>();

function StepStatusIcon({ status }: { readonly status: OrchestrationV2PlanStep["status"] }) {
  if (status === "running") {
    return <LoaderGrid variant="dots" />;
  }
  if (status === "completed") {
    return <CircleCheckIcon className="size-3.5 text-success/80" />;
  }
  return <CircleIcon className="size-3.5 text-muted-foreground/45" strokeWidth={1.75} />;
}

export function DockedSessionTodoCard({
  plan,
  threadKey,
}: {
  readonly plan: ReturnType<typeof findLatestTaskList>;
  readonly threadKey: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [localState, setLocalState] = useState<{
    readonly threadKey: string;
    readonly expanded: boolean;
  }>(() => ({
    threadKey,
    expanded: expandedByThreadKey.get(threadKey) ?? true,
  }));

  if (!plan || plan.steps.length === 0) {
    return null;
  }

  const expanded =
    localState.threadKey === threadKey
      ? localState.expanded
      : (expandedByThreadKey.get(threadKey) ?? true);
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const total = plan.steps.length;
  const current =
    plan.steps.find((step) => step.status === "running") ??
    plan.steps.find((step) => step.status === "pending");

  const toggleExpanded = () => {
    const next = !expanded;
    expandedByThreadKey.set(threadKey, next);
    setLocalState({ threadKey, expanded: next });
  };

  const count = (
    <span
      className={cn(
        "shrink-0 text-2xs font-medium tabular-nums",
        done === total ? "text-success/80" : "text-muted-foreground",
      )}
    >
      {done}/{total}
    </span>
  );

  return (
    <section
      aria-label={gt("Tasks")}
      data-docked-session-todo-card="true"
      data-expanded={expanded ? "true" : "false"}
      className="mb-2 rounded-xl border border-border/70 bg-card/90 px-3 py-2 text-xs shadow-xs backdrop-blur-sm"
    >
      <div className={cn("flex gap-2", expanded ? "items-start" : "items-center")}>
        {expanded ? (
          <ul
            data-docked-todo-list="true"
            className="flex max-h-44 min-w-0 flex-1 flex-col gap-1.5 overflow-y-auto"
          >
            {plan.steps.map((step) => (
              <li
                key={step.id}
                data-todo-step-status={step.status}
                className="flex min-w-0 items-center gap-2 leading-4"
              >
                <span
                  aria-hidden="true"
                  className="flex size-4 shrink-0 items-center justify-center"
                >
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
                              ? "text-muted-foreground/60"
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
        ) : null}
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt("Collapse tasks, {done} of {total} completed", { done, total })
              : gt("Expand tasks, {done} of {total} completed", { done, total })
          }
          onClick={toggleExpanded}
          className={cn(
            "cursor-pointer rounded focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
            expanded
              ? "inline-flex h-4 shrink-0 items-center gap-1 px-1 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              : "flex w-full min-w-0 items-center gap-2 text-left leading-4",
          )}
        >
          {!expanded ? (
            <>
              <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
                <StepStatusIcon status={current?.status ?? "completed"} />
              </span>
              {current ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate",
                          current.status === "running"
                            ? "font-medium text-foreground"
                            : "text-foreground/85",
                        )}
                      />
                    }
                  >
                    <span className="sr-only">{m(STATUS_LABEL[current.status])}: </span>
                    {current.text}
                  </TooltipTrigger>
                  <TooltipPopup side="top" align="start">
                    {current.text}
                  </TooltipPopup>
                </Tooltip>
              ) : (
                <span className="min-w-0 flex-1 truncate text-muted-foreground/60">
                  {gt("All done")}
                </span>
              )}
            </>
          ) : null}
          {count}
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 transition-transform",
              !expanded && "-rotate-90 text-muted-foreground",
            )}
          />
        </button>
      </div>
    </section>
  );
}
