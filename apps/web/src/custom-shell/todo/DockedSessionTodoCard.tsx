import type { OrchestrationV2PlanStep } from "@t3tools/contracts";
import { CheckIcon, CircleIcon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import type { findLatestTaskList } from "../../session-logic";
import { LoaderGrid } from "./LoaderGrid";

const STATUS_LABEL = {
  pending: msg("Pending", { $context: "task step that has not started" }),
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], ReturnType<typeof msg>>;

function StepStatusIcon({ status }: { readonly status: OrchestrationV2PlanStep["status"] }) {
  if (status === "running") {
    return <LoaderGrid variant="dots" />;
  }
  if (status === "completed") {
    return <CheckIcon className="size-4 text-success/80" strokeWidth={2.2} />;
  }
  return <CircleIcon className="size-4.5 text-muted-foreground/55" strokeWidth={1.5} />;
}

export function DockedSessionTodoCard({
  plan,
  isWorking,
}: {
  readonly plan: ReturnType<typeof findLatestTaskList>;
  readonly isWorking: boolean;
}) {
  const gt = useGT();
  const m = useMessages();

  if (!isWorking || !plan || plan.steps.length === 0) {
    return null;
  }

  return (
    <section
      aria-label={gt("Tasks")}
      data-docked-session-todo-card="true"
      className="mt-2 mb-3 rounded-2xl border border-border/80 bg-card/75 px-4 py-3.5 backdrop-blur-sm transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none"
    >
      <ul data-docked-todo-list="true" className="flex min-w-0 flex-col gap-2.5">
        {plan.steps.map((step) => (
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
}
