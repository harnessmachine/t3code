import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import Sidebar from "../../components/Sidebar";
import { SidebarProvider } from "../../components/ui/sidebar";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { makeThreadFixture } from "../../test-fixtures";
import type { Project } from "../../types";
import {
  SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY,
  SIDEBAR_DATE_MODE_KEY,
  SIDEBAR_EXPANDED_BRANCHES_KEY,
  SIDEBAR_WORKING_TOP_EXPANDED_KEY,
} from "../storage";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useNowMinute", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/terminalSessions", { spy: true });
vi.mock("../../components/sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const ENV_ID = EnvironmentId.make("local");
const PROJECT_ID = ProjectId.make("proj-custom");
const NOW_MINUTE = "2026-12-01T15:00";

function makeProject(): Project {
  return {
    id: PROJECT_ID,
    environmentId: ENV_ID,
    title: "Custom Shell",
    workspaceRoot: "/projects/custom-shell",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function makeShell(
  id: string,
  title: string,
  createdAt: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    ...makeThreadFixture({
      id: ThreadId.make(id),
      environmentId: ENV_ID,
      projectId: PROJECT_ID,
      title,
      createdAt,
      updatedAt: createdAt,
    }),
    ...overrides,
  };
}

function makeTestRouter(initialEntry: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const threadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$environmentId/$threadId",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, threadRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

function resetCustomShellStorage(stack: DisposableStack) {
  const keys = [
    SIDEBAR_DATE_MODE_KEY,
    SIDEBAR_WORKING_TOP_EXPANDED_KEY,
    SIDEBAR_COLLAPSED_DATE_BUCKETS_KEY,
    SIDEBAR_EXPANDED_BRANCHES_KEY,
  ];
  const previous = new Map<string, string | null>();
  for (const key of keys) {
    previous.set(key, window.localStorage.getItem(key));
    window.localStorage.removeItem(key);
  }
  stack.defer(() => {
    for (const [key, value] of previous) {
      if (value === null) {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(key, value);
      }
    }
  });
}

function setupSidebarEnvironment(
  stack: DisposableStack,
  threads: readonly EnvironmentThreadShell[],
  activeThreadId: ThreadId,
) {
  resetCustomShellStorage(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: false,
    sidebarWorkingShelfEnabled: false,
  });

  const project = makeProject();
  const activeRef = scopeThreadRef(ENV_ID, activeThreadId);
  const serverConfig = {
    environment: {
      id: ENV_ID,
      label: "Local",
      capabilities: {},
    },
    settings: {},
  } as unknown as EnvironmentServerConfig;

  vi.mocked(useNowMinute).mockReturnValue(NOW_MINUTE);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV_ID]);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([]);
  vi.mocked(useServerConfigs).mockReturnValue(new Map([[ENV_ID, serverConfig]]));
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(readEnvironmentScope).mockReturnValue(true);
  vi.mocked(useThreadRunningTerminalIds).mockReturnValue([]);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: activeRef });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: scopeProjectRef(ENV_ID, PROJECT_ID),
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn(),
    routeDraftId: null,
    routeThreadRef: activeRef,
  });
}

describe("Sidebar custom-shell integration", () => {
  it("renders Working on top above Today, Yesterday, and Earlier in createdAt DESC order and toggles date mode", async () => {
    using stack = new DisposableStack();
    const workingThread = makeShell("thread-working", "Working Task", "2026-12-01T14:00:00.000Z", {
      runtime: {
        status: "running",
        providerName: "codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        updatedAt: "2026-12-01T14:00:00.000Z",
        activeRunId: null,
        lastError: null,
      },
    });
    const todayOlder = makeShell("thread-today-1", "Today Earlier", "2026-12-01T09:00:00.000Z");
    const todayNewer = makeShell("thread-today-2", "Today Newer", "2026-12-01T13:00:00.000Z");
    const yesterdayThread = makeShell(
      "thread-yesterday",
      "Yesterday Task",
      "2026-11-30T12:00:00.000Z",
    );
    const earlierThread = makeShell("thread-earlier", "Earlier Task", "2026-11-29T12:00:00.000Z");

    setupSidebarEnvironment(
      stack,
      [todayOlder, earlierThread, workingThread, yesterdayThread, todayNewer],
      todayNewer.id,
    );

    const router = makeTestRouter(`/${ENV_ID}/${todayNewer.id}`);
    await router.load();
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    const workingSection = screen.getByTestId("sidebar-working-top-section").element();
    const dateGroups = screen.getByTestId("sidebar-date-groups").element();
    expect(
      Boolean(
        workingSection.compareDocumentPosition(dateGroups) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    // Working is shown on top and not duplicated as a bottom shelf.
    await expect
      .element(screen.getByTestId("sidebar-working-top-list").getByText("Working Task"))
      .toBeVisible();
    expect(document.querySelector('[data-sidebar-row="shelf:working"]')).toBeNull();

    // Today bucket sorts by createdAt DESC (Today Newer before Today Earlier).
    const todayList = screen.getByTestId("sidebar-date-group-list-today").element();
    const todayText = todayList.textContent ?? "";
    expect(todayText.indexOf("Today Newer")).toBeGreaterThanOrEqual(0);
    expect(todayText.indexOf("Today Earlier")).toBeGreaterThan(todayText.indexOf("Today Newer"));

    // Yesterday and Earlier buckets are visible below Today.
    await expect.element(screen.getByTestId("sidebar-date-group-yesterday")).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-date-group-earlier")).toBeVisible();

    // Toggling Group by date switches back to upstream flat layout.
    const toggle = screen.getByTestId("sidebar-date-mode-toggle");
    expect(toggle.element().getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(toggle);

    expect(toggle.element().getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector('[data-testid="sidebar-date-groups"]')).toBeNull();
    expect(document.querySelector('[data-testid="sidebar-working-top-section"]')).toBeNull();
    await expect.element(screen.getByText("Today Newer")).toBeVisible();
    await expect.element(screen.getByText("Working Task")).toBeVisible();

    // Toggling again restores date-grouped mode.
    await userEvent.click(toggle);
    await expect.element(screen.getByTestId("sidebar-date-groups")).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-working-top-section")).toBeVisible();
  });

  it("expands a subagent branch without switching main thread and opens the subagent in the side panel", async () => {
    using stack = new DisposableStack();
    const mainThread = makeShell("thread-main", "Main Thread", "2026-12-01T14:00:00.000Z");
    const parentThread = makeShell("thread-parent", "Parent Thread", "2026-12-01T13:00:00.000Z");
    const subagentThread = makeShell(
      "thread-sub-1",
      "Researcher Agent",
      "2026-12-01T13:05:00.000Z",
      {
        lineage: {
          rootThreadId: parentThread.id,
          parentThreadId: parentThread.id,
          relationshipToParent: "subagent",
          sideChat: false,
          workflowStep: false,
        },
        runtime: {
          status: "running",
          providerName: "codex",
          providerInstanceId: ProviderInstanceId.make("codex"),
          updatedAt: "2026-12-01T13:05:00.000Z",
          activeRunId: null,
          lastError: null,
        },
      },
    );

    setupSidebarEnvironment(stack, [mainThread, parentThread, subagentThread], mainThread.id);
    const mainRef = scopeThreadRef(ENV_ID, mainThread.id);
    const parentKey = scopedThreadKey(scopeThreadRef(ENV_ID, parentThread.id));
    const subagentKey = scopedThreadKey(scopeThreadRef(ENV_ID, subagentThread.id));
    stack.defer(() => useRightPanelStore.getState().removeThread(mainRef));

    const router = makeTestRouter(`/${ENV_ID}/${mainThread.id}`);
    await router.load();
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    // Subagent is not shown as a top-level row; parent has the expand chevron.
    const parentRow = document.querySelector<HTMLElement>(
      `[data-sidebar-row="${CSS.escape(parentKey)}"]`,
    );
    expect(parentRow).not.toBeNull();
    const chevron = parentRow?.querySelector<HTMLButtonElement>(
      '[data-sidebar-branch-toggle="true"]',
    );
    expect(chevron).not.toBeNull();

    // Expanding the branch does NOT navigate away from mainThread.
    await userEvent.click(chevron!);
    expect(router.history.location.pathname).toBe(`/${ENV_ID}/${mainThread.id}`);

    const subagentRow = document.querySelector<HTMLButtonElement>(
      `[data-subagent-thread-key="${CSS.escape(subagentKey)}"]`,
    );
    expect(subagentRow).not.toBeNull();
    await expect.element(screen.getByText("Researcher Agent")).toBeVisible();

    // Clicking the subagent opens it in the active thread's right panel without changing main route.
    await userEvent.click(subagentRow!);
    expect(router.history.location.pathname).toBe(`/${ENV_ID}/${mainThread.id}`);
    const rightPanel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(mainRef)];
    expect(rightPanel?.isOpen).toBe(true);
    expect(rightPanel?.activeSurfaceId).toBe(`thread:${subagentThread.id}`);
  });
});
