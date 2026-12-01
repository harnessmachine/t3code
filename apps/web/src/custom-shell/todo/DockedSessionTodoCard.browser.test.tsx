import { NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import type { TaskListPlan } from "../../session-logic";
import { render } from "../../../test/render";
import { DockedSessionTodoCard } from "./DockedSessionTodoCard";
import { LoaderGrid } from "./LoaderGrid";
import loaderGridCss from "./loaderGrid.css?raw";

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

it("renders expanded by default with all steps and status icons", async () => {
  await using screen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} threadKey="thread-default-expanded" />,
    { router: false },
  );

  const card = screen.container.querySelector("[data-docked-session-todo-card='true']");
  expect(card?.getAttribute("data-expanded")).toBe("true");

  const items = screen.container.querySelectorAll("[data-docked-todo-list='true'] > li");
  expect(items).toHaveLength(3);

  // Completed step has CircleCheckIcon SVG and sr-only status
  const completedItem = items[0];
  expect(completedItem?.getAttribute("data-todo-step-status")).toBe("completed");
  expect(completedItem?.querySelector("svg")).not.toBeNull();
  expect(completedItem?.querySelector("[data-loader-grid]")).toBeNull();
  expect(completedItem?.textContent).toContain("Completed:");
  expect(completedItem?.textContent).toContain("Completed step");

  // Running step has LoaderGrid with exactly 9 cells and zero text/timer inside
  const runningItem = items[1];
  expect(runningItem?.getAttribute("data-todo-step-status")).toBe("running");
  const loader = runningItem?.querySelector("[data-loader-grid='dots']");
  expect(loader).not.toBeNull();
  expect(loader?.querySelectorAll(":scope > span")).toHaveLength(9);
  expect(loader?.textContent).toBe("");
  expect(runningItem?.textContent).toContain("Running:");
  expect(runningItem?.textContent).toContain("Currently running step");

  // Pending step has CircleIcon SVG and sr-only status
  const pendingItem = items[2];
  expect(pendingItem?.getAttribute("data-todo-step-status")).toBe("pending");
  expect(pendingItem?.querySelector("svg")).not.toBeNull();
  expect(pendingItem?.querySelector("[data-loader-grid]")).toBeNull();
  expect(pendingItem?.textContent).toContain("Pending:");
  expect(pendingItem?.textContent).toContain("Pending follow-up step");
});

it("returns null when plan is null or has no steps", async () => {
  await using nullScreen = await render(
    <DockedSessionTodoCard plan={null} threadKey="thread-null-plan" />,
    { router: false },
  );
  expect(nullScreen.container.firstElementChild).toBeNull();

  await using emptyScreen = await render(
    <DockedSessionTodoCard plan={makePlan([])} threadKey="thread-empty-plan" />,
    { router: false },
  );
  expect(emptyScreen.container.firstElementChild).toBeNull();
});

it("collapses to a single line on click and expands back on a second click", async () => {
  await using screen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} threadKey="thread-toggle" />,
    { router: false },
  );

  const collapseButton = screen.getByRole("button", {
    name: "Collapse tasks, 1 of 3 completed",
  });
  await collapseButton.click();

  const card = screen.container.querySelector("[data-docked-session-todo-card='true']");
  expect(card?.getAttribute("data-expanded")).toBe("false");
  expect(screen.container.querySelector("[data-docked-todo-list='true']")).toBeNull();

  const expandButton = screen.getByRole("button", {
    name: "Expand tasks, 1 of 3 completed",
  });
  await expect.element(expandButton).toBeVisible();
  expect(expandButton.element().textContent).toContain("Currently running step");
  expect(expandButton.element().textContent).toContain("1/3");
  expect(expandButton.element().querySelector("[data-loader-grid='dots']")).not.toBeNull();

  await expandButton.click();

  expect(card?.getAttribute("data-expanded")).toBe("true");
  expect(screen.container.querySelectorAll("[data-docked-todo-list='true'] > li")).toHaveLength(3);
});

it("shows All done in collapsed state when every step is completed", async () => {
  const donePlan = makePlan([
    { id: "done-1", text: "First done", status: "completed" },
    { id: "done-2", text: "Second done", status: "completed" },
  ]);

  await using screen = await render(
    <DockedSessionTodoCard plan={donePlan} threadKey="thread-all-done" />,
    { router: false },
  );

  await screen.getByRole("button", { name: "Collapse tasks, 2 of 2 completed" }).click();

  const expandButton = screen.getByRole("button", {
    name: "Expand tasks, 2 of 2 completed",
  });
  expect(expandButton.element().textContent).toContain("All done");
  expect(expandButton.element().textContent).toContain("2/2");
  expect(expandButton.element().querySelector("[data-loader-grid]")).toBeNull();
});

it("persists expanded state per threadKey and opens a new thread expanded", async () => {
  await using screen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} threadKey="thread-alpha" />,
    { router: false },
  );

  await screen.getByRole("button", { name: "Collapse tasks, 1 of 3 completed" }).click();
  expect(
    screen.container
      .querySelector("[data-docked-session-todo-card='true']")
      ?.getAttribute("data-expanded"),
  ).toBe("false");

  // Switching to a fresh thread opens expanded by default
  await screen.rerender(<DockedSessionTodoCard plan={SAMPLE_PLAN} threadKey="thread-beta" />);
  expect(
    screen.container
      .querySelector("[data-docked-session-todo-card='true']")
      ?.getAttribute("data-expanded"),
  ).toBe("true");

  // Switching back restores thread-alpha's collapsed state
  await screen.rerender(<DockedSessionTodoCard plan={SAMPLE_PLAN} threadKey="thread-alpha" />);
  expect(
    screen.container
      .querySelector("[data-docked-session-todo-card='true']")
      ?.getAttribute("data-expanded"),
  ).toBe("false");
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

it("keeps keyboard focus on the same toggle button element across collapse and expand", async () => {
  await using screen = await render(
    <DockedSessionTodoCard plan={SAMPLE_PLAN} threadKey="thread-focus-stability" />,
    { router: false },
  );

  const toggleButton = screen.getByRole("button", {
    name: "Collapse tasks, 1 of 3 completed",
  });
  const buttonEl = toggleButton.element() as HTMLButtonElement;
  buttonEl.focus();
  expect(document.activeElement).toBe(buttonEl);

  await toggleButton.click();
  expect(document.activeElement).toBe(buttonEl);
  expect(buttonEl.getAttribute("aria-expanded")).toBe("false");

  const expandButton = screen.getByRole("button", {
    name: "Expand tasks, 1 of 3 completed",
  });
  expect(expandButton.element()).toBe(buttonEl);
  await expandButton.click();
  expect(document.activeElement).toBe(buttonEl);
  expect(buttonEl.getAttribute("aria-expanded")).toBe("true");
});

it("grows the parent composer stack container height when the docked todo card appears", async () => {
  await using screen = await render(
    <div data-chat-composer-stack="true" style={{ width: "420px" }}>
      <DockedSessionTodoCard plan={null} threadKey="thread-composer-height" />
      <div style={{ height: "64px" }}>Composer body</div>
    </div>,
    { router: false },
  );

  const stackEl = screen.container.querySelector<HTMLElement>("[data-chat-composer-stack='true']")!;
  const heightWithoutCard = stackEl.getBoundingClientRect().height;

  await screen.rerender(
    <div data-chat-composer-stack="true" style={{ width: "420px" }}>
      <DockedSessionTodoCard plan={SAMPLE_PLAN} threadKey="thread-composer-height" />
      <div style={{ height: "64px" }}>Composer body</div>
    </div>,
  );

  const heightWithCard = stackEl.getBoundingClientRect().height;
  expect(heightWithCard).toBeGreaterThan(heightWithoutCard);
});
