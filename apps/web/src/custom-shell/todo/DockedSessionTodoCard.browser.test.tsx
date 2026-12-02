import type { LegendListRef } from "@legendapp/list/react";
import { EnvironmentId, MessageId, NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts";
import { type ComponentProps, createRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { MessagesTimeline } from "../../components/chat/MessagesTimeline";
import type { TaskListPlan } from "../../session-logic";
import { act, fakeTimers, render } from "../../../test/render";
import {
  DockedSessionTodoCard,
  TODO_HIDE_FADE_MS,
  TODO_HIDE_HOLD_MS,
} from "./DockedSessionTodoCard";
import { LoaderGrid } from "./LoaderGrid";
import loaderGridCss from "./loaderGrid.css?raw";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";
const RUN_1 = RunId.make("run-1");
const RUN_2 = RunId.make("run-2");

function makePlan(steps: TaskListPlan["steps"], runId: RunId | null = RUN_1): TaskListPlan {
  return {
    id: PlanId.make(`plan-${runId ?? "runless"}`),
    threadId: ThreadId.make("thread-1"),
    runId,
    nodeId: NodeId.make("node-1"),
    kind: "todo_list",
    status: "active",
    steps,
  };
}

const SAMPLE_PLAN = makePlan([
  { id: "step-1", text: "Completed step", status: "completed" },
  { id: "step-2", text: "Currently running step", status: "running" },
  { id: "step-3", text: "Pending follow-up step", status: "pending" },
]);

const COMPLETED_PLAN_RUN_1 = makePlan(
  [
    { id: "step-1", text: "Completed step", status: "completed" },
    { id: "step-2", text: "Second completed step", status: "completed" },
    { id: "step-3", text: "Final completed step", status: "completed" },
  ],
  RUN_1,
);

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type TimelineEntryItem = TimelineProps["timelineEntries"][number];

function makeTimelineProps(overrides: Partial<TimelineProps> = {}): TimelineProps {
  const userMessage: TimelineEntryItem = {
    id: "entry-message-1",
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make("message-1"),
      role: "user",
      text: "Implement the fix",
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
    },
  };

  return {
    isWorking: true,
    activeTaskList: SAMPLE_PLAN,
    activeTurnStartedAt: CREATED_AT,
    listRef: createRef<LegendListRef | null>(),
    timelineEntries: [userMessage],
    latestRun: {
      runId: RUN_1,
      status: "running",
      startedAt: CREATED_AT,
      completedAt: null,
      turnEnded: false,
    },
    runningRunId: RUN_1,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "dark",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
    ...overrides,
  };
}

it("renders all steps cleanly without a collapse button while working", async () => {
  await using screen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} isWorking activeRunId={RUN_1} threadKey="thread-1" />,
    { router: false },
  );

  const card = screen.container.querySelector("[data-docked-session-todo-card='true']");
  expect(card).not.toBeNull();
  expect(card?.getAttribute("data-todo-visibility")).toBe("visible");
  expect(card?.querySelector("button")).toBeNull();

  const items = screen.container.querySelectorAll("[data-docked-todo-list='true'] > li");
  expect(items).toHaveLength(3);

  const completedItem = items[0];
  expect(completedItem?.getAttribute("data-todo-step-status")).toBe("completed");
  expect(completedItem?.querySelector("svg")).not.toBeNull();
  expect(completedItem?.querySelector("[data-loader-grid]")).toBeNull();
  expect(completedItem?.textContent).toContain("Completed:");
  expect(completedItem?.textContent).toContain("Completed step");
  expect(completedItem?.querySelector(".line-through")).not.toBeNull();

  const runningItem = items[1];
  expect(runningItem?.getAttribute("data-todo-step-status")).toBe("running");
  const loader = runningItem?.querySelector("[data-loader-grid='dots']");
  expect(loader).not.toBeNull();
  expect(loader?.querySelectorAll(":scope > span")).toHaveLength(9);
  expect(loader?.textContent).toBe("");
  expect(runningItem?.textContent).toContain("Running:");
  expect(runningItem?.textContent).toContain("Currently running step");

  const pendingItem = items[2];
  expect(pendingItem?.getAttribute("data-todo-step-status")).toBe("pending");
  expect(pendingItem?.querySelector("svg")).not.toBeNull();
  expect(pendingItem?.querySelector("[data-loader-grid]")).toBeNull();
  expect(pendingItem?.textContent).toContain("Pending:");
  expect(pendingItem?.textContent).toContain("Pending follow-up step");
});

it("returns null when not working, when plan is null, or when steps are empty", async () => {
  await using idleScreen = await render(
    <DockedSessionTodoCard
      plan={SAMPLE_PLAN}
      isWorking={false}
      activeRunId={null}
      threadKey="thread-1"
    />,
    { router: false },
  );
  expect(idleScreen.container.firstElementChild).toBeNull();

  await using nullScreen = await render(
    <DockedSessionTodoCard plan={null} isWorking activeRunId={RUN_1} threadKey="thread-1" />,
    { router: false },
  );
  expect(nullScreen.container.firstElementChild).toBeNull();

  await using emptyScreen = await render(
    <DockedSessionTodoCard
      plan={makePlan([])}
      isWorking
      activeRunId={RUN_1}
      threadKey="thread-1"
    />,
    { router: false },
  );
  expect(emptyScreen.container.firstElementChild).toBeNull();
});

it("never resurrects an all-completed plan from a previous run when a new turn starts", async () => {
  await using screen = await render(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking
      activeRunId={RUN_2}
      threadKey="thread-1"
    />,
    { router: false },
  );
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();

  // Also stays hidden during local send dispatch before the new runId arrives (activeRunId === null).
  await screen.rerender(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking
      activeRunId={null}
      threadKey="thread-1"
    />,
  );
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();

  // Still visible if the completed plan belongs to the active run itself.
  await screen.rerender(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking
      activeRunId={RUN_1}
      threadKey="thread-1"
    />,
  );
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).not.toBeNull();
});

it("keeps showing an incomplete plan from a previous run when work continues on a new run", async () => {
  await using screen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} isWorking activeRunId={RUN_2} threadKey="thread-1" />,
    { router: false },
  );

  const card = screen.container.querySelector("[data-docked-session-todo-card='true']");
  expect(card).not.toBeNull();
  expect(card?.getAttribute("data-todo-visibility")).toBe("visible");
  expect(screen.container.querySelectorAll("[data-docked-todo-list='true'] > li")).toHaveLength(3);
});

it("holds briefly, fades out smoothly, and unmounts after isWorking transitions true to false", async () => {
  using _timers = fakeTimers();

  await using screen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} isWorking activeRunId={RUN_1} threadKey="thread-1" />,
    { router: false },
  );

  expect(
    screen.container
      .querySelector("[data-docked-session-todo-card='true']")
      ?.getAttribute("data-todo-visibility"),
  ).toBe("visible");

  // Turn completes and final completed steps arrive together.
  await screen.rerender(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking={false}
      activeRunId={null}
      threadKey="thread-1"
    />,
  );

  // During hold delay, card remains mounted with updated completed steps and full opacity.
  const holdingCard = screen.container.querySelector("[data-docked-session-todo-card='true']");
  expect(holdingCard).not.toBeNull();
  expect(holdingCard?.getAttribute("data-todo-visibility")).toBe("holding");
  expect(holdingCard?.className).toContain("opacity-100");
  expect(holdingCard?.querySelectorAll("[data-todo-step-status='completed']").length).toBe(3);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(TODO_HIDE_HOLD_MS - 50);
  });
  expect(
    screen.container
      .querySelector("[data-docked-session-todo-card='true']")
      ?.getAttribute("data-todo-visibility"),
  ).toBe("holding");

  // Once hold delay elapses, card transitions into fading state with opacity-0 and translate-y.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  const fadingCard = screen.container.querySelector("[data-docked-session-todo-card='true']");
  expect(fadingCard).not.toBeNull();
  expect(fadingCard?.getAttribute("data-todo-visibility")).toBe("fading");
  expect(fadingCard?.className).toContain("opacity-0");
  expect(fadingCard?.className).toContain("-translate-y-1");
  expect(fadingCard?.className).toContain("motion-reduce:transition-none");

  // After fade-out completes, card unmounts completely.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(TODO_HIDE_FADE_MS);
  });
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();
});

it("immediately hides and does not flash if a new turn starts during the dismissal delay", async () => {
  using _timers = fakeTimers();

  await using screen = await render(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking
      activeRunId={RUN_1}
      threadKey="thread-1"
    />,
    { router: false },
  );

  // Turn 1 finishes -> enters holding phase.
  await screen.rerender(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking={false}
      activeRunId={null}
      threadKey="thread-1"
    />,
  );
  expect(
    screen.container
      .querySelector("[data-docked-session-todo-card='true']")
      ?.getAttribute("data-todo-visibility"),
  ).toBe("holding");

  // Halfway through the hold delay, Turn 2 starts without creating a new todo list.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  await screen.rerender(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking
      activeRunId={RUN_2}
      threadKey="thread-1"
    />,
  );
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();

  // Advancing past old timers never resurrects the card.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(TODO_HIDE_HOLD_MS + TODO_HIDE_FADE_MS);
  });
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();
});

it("resets hold and fade timers cleanly when switching threads", async () => {
  using _timers = fakeTimers();

  await using screen = await render(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking
      activeRunId={RUN_1}
      threadKey="thread-a"
    />,
    { router: false },
  );

  // Thread A finishes -> enters holding phase.
  await screen.rerender(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking={false}
      activeRunId={null}
      threadKey="thread-a"
    />,
  );
  expect(
    screen.container
      .querySelector("[data-docked-session-todo-card='true']")
      ?.getAttribute("data-todo-visibility"),
  ).toBe("holding");

  // Switch to idle Thread B -> immediately unmounted with no stale hold/fade bleed-through.
  await screen.rerender(
    <DockedSessionTodoCard
      plan={COMPLETED_PLAN_RUN_1}
      isWorking={false}
      activeRunId={null}
      threadKey="thread-b"
    />,
  );
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(TODO_HIDE_HOLD_MS + TODO_HIDE_FADE_MS);
  });
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();
});

it("supports dots, drive, and orbit LoaderGrid variants and reduced-motion CSS", async () => {
  await using screen = await render(
    <div>
      <LoaderGrid variant="dots" />
      <LoaderGrid variant="drive" />
      <LoaderGrid variant="orbit" />
    </div>,
    { router: false },
  );

  for (const variant of ["dots", "drive", "orbit"] as const) {
    const grid = screen.container.querySelector(`[data-loader-grid='${variant}']`);
    expect(grid).not.toBeNull();
    expect(grid?.textContent).toBe("");
    const cells = grid?.querySelectorAll(":scope > span") ?? [];
    expect(cells).toHaveLength(9);

    if (variant === "dots") {
      expect(cells[0]?.className).toContain("rounded-full");
    } else {
      expect(cells[0]?.className).not.toContain("rounded-full");
      expect(getComputedStyle(cells[0] as HTMLElement).borderRadius).toBe("1px");
    }

    if (variant === "orbit") {
      expect((cells[4] as HTMLElement | undefined)?.style.animation).toBe("");
      expect((cells[0] as HTMLElement | undefined)?.style.animation).toContain(
        "t3-custom-pixel-on",
      );
    }
  }

  expect(loaderGridCss).toContain("prefers-reduced-motion: reduce");
  expect(loaderGridCss).toContain("t3-custom-pixel-on");
});

it("renders inside MessagesTimeline below live activity, fades out on finish, and does not resurrect completed plan on next run", async () => {
  const props = makeTimelineProps();
  await using screen = await render(
    <div style={{ height: "640px", width: "760px" }}>
      <MessagesTimeline {...props} />
    </div>,
  );

  await expect
    .poll(() => screen.container.querySelector("[data-docked-session-todo-card='true']"))
    .not.toBeNull();

  const workingRow = screen.container.querySelector<HTMLElement>(
    "[data-timeline-row-kind='working']",
  );
  const thinkingRow = screen.container.querySelector<HTMLElement>(
    "[data-timeline-row-kind='thinking']",
  );
  const todoCard = screen.container.querySelector<HTMLElement>(
    "[data-docked-session-todo-card='true']",
  );

  expect(workingRow).not.toBeNull();
  expect(thinkingRow).not.toBeNull();
  expect(todoCard).not.toBeNull();

  expect(todoCard!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    workingRow!.getBoundingClientRect().bottom - 1,
  );
  expect(todoCard!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    thinkingRow!.getBoundingClientRect().bottom - 1,
  );

  // Turn 1 finishes with all steps completed -> holds briefly then fades out and unmounts.
  {
    using _timers = fakeTimers();
    await screen.rerender(
      <div style={{ height: "640px", width: "760px" }}>
        <MessagesTimeline
          {...props}
          activeTaskList={COMPLETED_PLAN_RUN_1}
          isWorking={false}
          runningRunId={null}
          latestRun={{
            runId: RUN_1,
            status: "completed",
            startedAt: CREATED_AT,
            completedAt: CREATED_AT,
            turnEnded: true,
          }}
        />
      </div>,
    );

    expect(
      screen.container
        .querySelector("[data-docked-session-todo-card='true']")
        ?.getAttribute("data-todo-visibility"),
    ).toBe("holding");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TODO_HIDE_HOLD_MS);
    });
    expect(
      screen.container
        .querySelector("[data-docked-session-todo-card='true']")
        ?.getAttribute("data-todo-visibility"),
    ).toBe("fading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TODO_HIDE_FADE_MS);
    });
    expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();
  }

  // Turn 2 starts without a new task list -> old all-completed list from run-1 stays hidden.
  await screen.rerender(
    <div style={{ height: "640px", width: "760px" }}>
      <MessagesTimeline
        {...props}
        activeTaskList={COMPLETED_PLAN_RUN_1}
        isWorking
        runningRunId={RUN_2}
        latestRun={{
          runId: RUN_2,
          status: "running",
          startedAt: CREATED_AT,
          completedAt: null,
          turnEnded: false,
        }}
      />
    </div>,
  );

  await expect
    .poll(() => screen.container.querySelector("[data-timeline-row-kind='working']"))
    .not.toBeNull();
  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).toBeNull();
});
