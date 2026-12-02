import type { LegendListRef } from "@legendapp/list/react";
import { EnvironmentId, MessageId, NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts";
import { type ComponentProps, createRef } from "react";
import { expect, it } from "vite-plus/test";

import { MessagesTimeline } from "../../components/chat/MessagesTimeline";
import type { TaskListPlan } from "../../session-logic";
import { render } from "../../../test/render";
import { DockedSessionTodoCard } from "./DockedSessionTodoCard";
import { LoaderGrid } from "./LoaderGrid";
import loaderGridCss from "./loaderGrid.css?raw";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

function makePlan(steps: TaskListPlan["steps"]): TaskListPlan {
  return {
    id: PlanId.make("plan-1"),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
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
    latestRun: null,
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
  await using screen = await render(<DockedSessionTodoCard plan={SAMPLE_PLAN} isWorking />, {
    router: false,
  });

  const card = screen.container.querySelector("[data-docked-session-todo-card='true']");
  expect(card).not.toBeNull();
  expect(card?.querySelector("button")).toBeNull();

  const items = screen.container.querySelectorAll("[data-docked-todo-list='true'] > li");
  expect(items).toHaveLength(3);

  // Completed step has checkmark SVG, muted strikethrough text, and sr-only status
  const completedItem = items[0];
  expect(completedItem?.getAttribute("data-todo-step-status")).toBe("completed");
  expect(completedItem?.querySelector("svg")).not.toBeNull();
  expect(completedItem?.querySelector("[data-loader-grid]")).toBeNull();
  expect(completedItem?.textContent).toContain("Completed:");
  expect(completedItem?.textContent).toContain("Completed step");
  expect(completedItem?.querySelector(".line-through")).not.toBeNull();

  // Running step has LoaderGrid with exactly 9 cells and zero text/timer inside
  const runningItem = items[1];
  expect(runningItem?.getAttribute("data-todo-step-status")).toBe("running");
  const loader = runningItem?.querySelector("[data-loader-grid='dots']");
  expect(loader).not.toBeNull();
  expect(loader?.querySelectorAll(":scope > span")).toHaveLength(9);
  expect(loader?.textContent).toBe("");
  expect(runningItem?.textContent).toContain("Running:");
  expect(runningItem?.textContent).toContain("Currently running step");

  // Pending step has thin CircleIcon SVG and sr-only status
  const pendingItem = items[2];
  expect(pendingItem?.getAttribute("data-todo-step-status")).toBe("pending");
  expect(pendingItem?.querySelector("svg")).not.toBeNull();
  expect(pendingItem?.querySelector("[data-loader-grid]")).toBeNull();
  expect(pendingItem?.textContent).toContain("Pending:");
  expect(pendingItem?.textContent).toContain("Pending follow-up step");
});

it("returns null when not working, when plan is null, or when steps are empty", async () => {
  await using idleScreen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} isWorking={false} />,
    { router: false },
  );
  expect(idleScreen.container.firstElementChild).toBeNull();

  await using nullScreen = await render(<DockedSessionTodoCard plan={null} isWorking />, {
    router: false,
  });
  expect(nullScreen.container.firstElementChild).toBeNull();

  await using emptyScreen = await render(<DockedSessionTodoCard plan={makePlan([])} isWorking />, {
    router: false,
  });
  expect(emptyScreen.container.firstElementChild).toBeNull();
});

it("updates live step statuses while working and disappears once the turn finishes", async () => {
  await using screen = await render(<DockedSessionTodoCard plan={SAMPLE_PLAN} isWorking />, {
    router: false,
  });

  expect(screen.container.querySelector("[data-docked-session-todo-card='true']")).not.toBeNull();

  const updatedPlan = makePlan([
    { id: "step-1", text: "Completed step", status: "completed" },
    { id: "step-2", text: "Currently running step", status: "completed" },
    { id: "step-3", text: "Pending follow-up step", status: "running" },
  ]);
  await screen.rerender(<DockedSessionTodoCard plan={updatedPlan} isWorking />);

  const items = screen.container.querySelectorAll("[data-docked-todo-list='true'] > li");
  expect(items[1]?.getAttribute("data-todo-step-status")).toBe("completed");
  expect(items[2]?.getAttribute("data-todo-step-status")).toBe("running");
  expect(items[2]?.querySelector("[data-loader-grid='dots']")).not.toBeNull();

  // Turn finishes -> card automatically disappears
  await screen.rerender(<DockedSessionTodoCard plan={updatedPlan} isWorking={false} />);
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

it("renders inside MessagesTimeline below the live working/thinking activity and hides when idle", async () => {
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

  // Todo card appears below the working header and thinking/activity row
  expect(todoCard!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    workingRow!.getBoundingClientRect().bottom - 1,
  );
  expect(todoCard!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    thinkingRow!.getBoundingClientRect().bottom - 1,
  );

  // When the agent finishes working, the todo card automatically disappears
  await screen.rerender(
    <div style={{ height: "640px", width: "760px" }}>
      <MessagesTimeline {...props} isWorking={false} />
    </div>,
  );

  await expect
    .poll(() => screen.container.querySelector("[data-docked-session-todo-card='true']"))
    .toBeNull();
});
