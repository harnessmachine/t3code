import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { render } from "../../../test/render";
import { SidebarDateGroups, SidebarWorkingTopSection } from "./SidebarDateGroups";

interface FixtureThread {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
}

function resetLocalStorage(): Disposable {
  localStorage.clear();
  return {
    [Symbol.dispose]() {
      localStorage.clear();
    },
  };
}

function localIso(year: number, monthIndex: number, day: number, hour = 12): string {
  return new Date(year, monthIndex, day, hour, 0, 0).toISOString();
}

function localMs(year: number, monthIndex: number, day: number, hour = 15): number {
  return new Date(year, monthIndex, day, hour, 0, 0).getTime();
}

function renderFixtureRow(thread: FixtureThread, context: { readonly parentRowId: string }) {
  return (
    <li key={thread.id} className="list-none">
      <button
        type="button"
        data-sidebar-row={`thread:${thread.id}`}
        data-sidebar-parent={context.parentRowId}
        data-testid={`row-${thread.id}`}
      >
        {thread.title}
      </button>
    </li>
  );
}

describe("SidebarDateGroups and SidebarWorkingTopSection", () => {
  it("renders Working on top, expanded by default, and toggles collapse state", async () => {
    using _storage = resetLocalStorage();
    const workingThreads: FixtureThread[] = [
      { id: "w1", title: "Working Agent 1", createdAt: localIso(2026, 11, 10, 14) },
      { id: "w2", title: "Working Agent 2", createdAt: localIso(2026, 11, 10, 13) },
    ];

    await using screen = await render(
      <SidebarWorkingTopSection threads={workingThreads} renderRow={renderFixtureRow} />,
    );

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="working-top-header"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(toggle?.textContent).toContain("Working");
    expect(toggle?.textContent).toContain("2");

    const firstRow = screen.container.querySelector<HTMLButtonElement>('[data-testid="row-w1"]');
    expect(firstRow?.getAttribute("data-sidebar-parent")).toBe("working-top-header");

    await userEvent.click(toggle!);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector('[data-testid="row-w1"]')).toBeNull();

    await userEvent.click(toggle!);
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.container.querySelector('[data-testid="row-w1"]')).not.toBeNull();
  });

  it("renders nothing for SidebarWorkingTopSection when there are no working threads", async () => {
    using _storage = resetLocalStorage();
    await using screen = await render(
      <SidebarWorkingTopSection threads={[]} renderRow={renderFixtureRow} />,
    );

    expect(
      screen.container.querySelector('[data-testid="sidebar-working-top-section"]'),
    ).toBeNull();
  });

  it("renders date groups with sidebar tree attributes and collapses/expands buckets", async () => {
    using _storage = resetLocalStorage();
    const nowMs = localMs(2026, 11, 10, 15);
    const threads: FixtureThread[] = [
      { id: "t-today", title: "Today Thread", createdAt: localIso(2026, 11, 10, 10) },
      { id: "t-yesterday", title: "Yesterday Thread", createdAt: localIso(2026, 11, 9, 10) },
      { id: "t-earlier", title: "Earlier Thread", createdAt: localIso(2026, 11, 8, 10) },
    ];

    await using screen = await render(
      <div ref={attachSidebarTree}>
        <SidebarDateGroups threads={threads} nowMs={nowMs} renderRow={renderFixtureRow} />
      </div>,
    );

    const todayHeader = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="date-group:today"]',
    );
    const yesterdayHeader = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="date-group:yesterday"]',
    );
    const earlierHeader = screen.container.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="date-group:earlier"]',
    );

    expect(todayHeader?.getAttribute("aria-expanded")).toBe("true");
    expect(yesterdayHeader?.getAttribute("aria-expanded")).toBe("true");
    expect(earlierHeader?.getAttribute("aria-expanded")).toBe("true");

    const todayRow = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="row-t-today"]',
    );
    expect(todayRow?.getAttribute("data-sidebar-parent")).toBe("date-group:today");

    await userEvent.click(todayHeader!);
    expect(todayHeader?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector('[data-testid="row-t-today"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="row-t-yesterday"]')).not.toBeNull();

    // Keyboard ArrowRight on collapsed header expands it via sidebarTree.
    todayHeader!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(todayHeader?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.container.querySelector('[data-testid="row-t-today"]')).not.toBeNull();
  });

  it("shows Show older (N) escape hatch, reveals older threads in place, and resets on scope change", async () => {
    using _storage = resetLocalStorage();
    const nowMs = localMs(2026, 11, 10, 15);
    const threads: FixtureThread[] = [
      { id: "old-1", title: "Old Thread 1", createdAt: localIso(2026, 11, 2, 10) },
      { id: "old-2", title: "Old Thread 2", createdAt: localIso(2026, 11, 1, 10) },
    ];

    await using screen = await render(
      <SidebarDateGroups
        threads={threads}
        nowMs={nowMs}
        resetScopeKey="scope-a"
        renderRow={renderFixtureRow}
      />,
    );

    // Even when all 4-day buckets are empty, the escape hatch button is visible.
    expect(screen.container.querySelector('[data-testid="row-old-1"]')).toBeNull();
    const showOlderButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-date-groups-show-older"]',
    );
    expect(showOlderButton).not.toBeNull();
    expect(showOlderButton?.textContent).toContain("Show older (2)");

    await userEvent.click(showOlderButton!);
    expect(screen.container.querySelector('[data-testid="row-old-1"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-testid="row-old-2"]')).not.toBeNull();
    expect(showOlderButton?.textContent).toContain("Show less");

    // Changing resetScopeKey collapses older threads again.
    await screen.rerender(
      <SidebarDateGroups
        threads={threads}
        nowMs={nowMs}
        resetScopeKey="scope-b"
        renderRow={renderFixtureRow}
      />,
    );
    expect(screen.container.querySelector('[data-testid="row-old-1"]')).toBeNull();
    expect(showOlderButton?.textContent).toContain("Show older (2)");
  });

  it("keeps an active older thread in the DOM when the Earlier bucket is collapsed", async () => {
    using _storage = resetLocalStorage();
    const nowMs = localMs(2026, 11, 10, 15);
    const threads: FixtureThread[] = [
      { id: "recent-earlier", title: "Recent Earlier", createdAt: localIso(2026, 11, 8, 10) },
      { id: "old-active", title: "Old Active Thread", createdAt: localIso(2026, 10, 1, 10) },
    ];

    await using screen = await render(
      <SidebarDateGroups
        threads={threads}
        nowMs={nowMs}
        activeThreadKey="old-active"
        renderRow={renderFixtureRow}
      />,
    );

    const earlierToggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-date-group-toggle-earlier"]',
    )!;
    expect(screen.container.querySelector('[data-testid="row-recent-earlier"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-testid="row-old-active"]')).not.toBeNull();

    await userEvent.click(earlierToggle);
    expect(earlierToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector('[data-testid="row-recent-earlier"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="row-old-active"]')).not.toBeNull();
  });

  it("automatically expands a collapsed Earlier bucket when Show older is clicked", async () => {
    using _storage = resetLocalStorage();
    const nowMs = localMs(2026, 11, 10, 15);
    const threads: FixtureThread[] = [
      { id: "recent-earlier", title: "Recent Earlier", createdAt: localIso(2026, 11, 8, 10) },
      { id: "older-hidden", title: "Older Hidden", createdAt: localIso(2026, 10, 20, 10) },
    ];

    await using screen = await render(
      <SidebarDateGroups threads={threads} nowMs={nowMs} renderRow={renderFixtureRow} />,
    );

    const earlierToggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-date-group-toggle-earlier"]',
    )!;
    const showOlderButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-date-groups-show-older"]',
    )!;

    // Collapse the Earlier bucket first.
    await userEvent.click(earlierToggle);
    expect(earlierToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector('[data-testid="row-recent-earlier"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="row-older-hidden"]')).toBeNull();

    // Clicking Show older automatically expands Earlier and reveals older threads.
    await userEvent.click(showOlderButton);
    expect(earlierToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.container.querySelector('[data-testid="row-recent-earlier"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-testid="row-older-hidden"]')).not.toBeNull();
    expect(showOlderButton.textContent).toContain("Show less");
  });
});
