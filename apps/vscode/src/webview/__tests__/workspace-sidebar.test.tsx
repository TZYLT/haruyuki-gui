// @vitest-environment jsdom
/**
 * The mixed sidebar's drawing, and the seam that feeds it.
 *
 * The drawing cases assert the four layouts and the two kinds of entry: a page
 * this build can open is a button with an accessible name, while a page it keeps
 * but cannot open is a readable row carrying the command layer's reason. That is
 * the distinction the requirement asks for, and it is a keyboard distinction too
 * -- Tab must reach the first and must not land on the second.
 *
 * The last case crosses the seam on purpose: it builds the real host provider
 * with plain fakes, lets it post a state, and renders the component from that
 * exact message. A component test with a hand-written state would prove the
 * drawing; only the seam proves that the facts the provider read are the words
 * the reader sees, with no second fixture in between.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { LocaleProvider } from "@haruyuki/ui";

import {
  WORKSPACE_SIDEBAR_COMMAND,
  WORKSPACE_SIDEBAR_READY,
  type WorkspaceSidebarCommandMessage,
  type WorkspaceSidebarCopy,
  type WorkspaceSidebarPageView,
  type WorkspaceSidebarPermissionReceipt,
  type WorkspaceSidebarState,
} from "../../shared/workspace-sidebar.js";
import { WorkspaceSidebar } from "../workspace-sidebar/WorkspaceSidebar.js";
import {
  createWorkspaceSidebarProvider,
  type WorkspaceSidebarViewLike,
} from "../../host/workspace-sidebar.js";
import type { WorkspaceSidebarPageEntry } from "../../shared/workspace-sidebar.js";

/** The copy the host would resolve for English. */ const COPY: WorkspaceSidebarCopy = {
  navigationLabel: "Workspace",
  agentLabel: "Agent",
  statusLabel: "Status",
  permissionLabel: "Permission",
  contextLabel: "Context",
  approvalsLabel: "Approvals",
  concurrencyLabel: "Concurrency",
  pagesLabel: "Pages",
  externalLabel: "External",
  switchAgent: "Switch agent",
  permissionAction: "Change permission tier",
  permissionReadOnly: "Permission changes are not available here.",
  permissionNoConnection:
    "The engine is not connected, so permissions cannot be shown or changed here.",
  unknown: "Unknown",
  loading: "Loading",
  empty: "No agent",
  errorTitle: "The sidebar could not load",
  reconnectTitle: "Could not reconnect to Haruyuki. Open the conversation panel for details.",
  reconnectAction: "Reconnect",
  unavailable: "Unavailable",
};

/**
 * One render per test.
 *
 * The shared setup cleans the document too, but this file mounts more than one
 * tree in the seam case; an explicit cleanup keeps a query from finding the
 * previous tree when that case fails halfway.
 */
afterEach(() => {
  cleanup();
});

/** The five entries, in drawing order. */
const PAGES: readonly WorkspaceSidebarPageView[] = [
  {
    id: "conversation",
    title: "Conversation",
    icon: "info",
    available: true,
    reason: null,
  },
  {
    id: "context",
    title: "Context",
    icon: "info",
    available: true,
    reason: null,
  },
  {
    id: "search",
    title: "Search",
    icon: "search",
    available: false,
    reason: "Search is not available in this build.",
  },
  {
    id: "schedule",
    title: "Schedule",
    icon: "calendar",
    available: false,
    reason: "Scheduling is not available in this build.",
  },
  {
    id: "settings",
    title: "Settings",
    icon: "settings",
    available: true,
    reason: null,
  },
];

/** The memory-folder action, which is not a page. */
const EXTERNAL: WorkspaceSidebarPageView = {
  id: "memory",
  title: "Memory folder",
  icon: "file",
  available: false,
  reason: "The memory folder opens in the desktop shell.",
};

/** The context reading the ready state draws. */
const CONTEXT = {
  tokens: 84_000,
  limit: 128_000,
  source: "agent-config" as const,
  percentage: 65.6,
  parts: null,
  estimated: false,
};

/**
 * @param overrides fields that differ from the ready state
 * @returns a complete state
 */
function readyState(overrides: Partial<WorkspaceSidebarState> = {}): WorkspaceSidebarState {
  return {
    kind: "workspace.sidebar.state",
    revision: 1,
    phase: "ready",
    locale: "en",
    copy: COPY,
    agent: { name: "Alpha", description: "A careful agent" },
    band: {
      permissionMode: "standard",
      permissionWritable: true,
      permissionReason: null,
      context: CONTEXT,
      pendingApprovals: 2,
      concurrency: 1,
    },
    pages: PAGES,
    external: EXTERNAL,
    error: null,
    recovery: null,
    ...overrides,
  };
}

/** Commands a render captured. */
function capture(): {
  readonly commands: WorkspaceSidebarCommandMessage[];
  readonly onCommand: (command: WorkspaceSidebarCommandMessage) => void;
} {
  const commands: WorkspaceSidebarCommandMessage[] = [];

  return {
    commands,
    onCommand: (command: WorkspaceSidebarCommandMessage): void => {
      commands.push(command);
    },
  };
}

/**
 * Render one state.
 *
 * @param state the state to draw
 * @returns the captured commands and the render result
 */
function draw(
  state: WorkspaceSidebarState,
  receipt?: WorkspaceSidebarPermissionReceipt | null,
): ReturnType<typeof render> & {
  readonly commands: WorkspaceSidebarCommandMessage[];
} {
  const sink = capture();
  const result = render(
    <LocaleProvider locale="en">
      <WorkspaceSidebar
        state={state}
        onCommand={sink.onCommand}
        {...(receipt === undefined ? {} : { receipt })}
      />
    </LocaleProvider>,
  );

  return Object.assign(result, { commands: sink.commands });
}

describe("the mixed sidebar's ready layout", () => {
  it("draws the agent, the four band figures and the five page entries", () => {
    draw(readyState());

    expect(screen.getByRole("heading", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByText("A careful agent")).toBeTruthy();

    expect(screen.getByRole("button", { name: "Change permission tier: standard" })).toBeTruthy();
    expect(screen.getByText("84k/128k(65.6%)")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();

    expect(screen.getByRole("button", { name: "Conversation" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Context" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Pages" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "External" })).toBeTruthy();
  });

  it("writes Unknown when a reported context reading carries no figure", () => {
    // A reading with a stated window but no measured usage is a real state: the
    // store publishes it as soon as it knows a limit. The band must say Unknown
    // rather than leave the cell empty, and must not print a zero it never read.
    for (const tokens of [null, 0]) {
      const { container, unmount } = draw(
        readyState({
          band: {
            permissionMode: "standard",
            permissionWritable: true,
            permissionReason: null,
            context: { ...CONTEXT, tokens },
            pendingApprovals: 2,
            concurrency: 1,
          },
        }),
      );

      const cell = container.querySelector('dl[aria-label="Status"]')?.querySelectorAll("dd")[1];

      expect(cell?.textContent).toBe("Unknown");
      expect(container.querySelector(".ui-context-chip")).toBeNull();

      unmount();
    }
  });

  it("makes unavailable entries in-place disclosures rather than destinations", async () => {
    const user = userEvent.setup();
    const drawn = draw(readyState());

    const search = screen.getByRole("button", { name: /Search/ });

    expect(search.getAttribute("aria-expanded")).toBe("false");
    expect(search.getAttribute("aria-describedby")).not.toBeNull();

    const describedBy = search.getAttribute("aria-describedby") ?? "";

    expect(document.getElementById(describedBy)?.textContent).toBe(
      "Search is not available in this build.",
    );
    expect(document.getElementById(describedBy)?.hasAttribute("hidden")).toBe(true);

    // Pressing it opens the sentence where it is; it never sends a command, so
    // the click cannot open a page or an external window.
    await user.click(search);

    expect(search.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(describedBy)?.hasAttribute("hidden")).toBe(false);
    expect(drawn.commands).toEqual([]);

    expect(screen.getByText("Scheduling is not available in this build.")).toBeTruthy();
    expect(screen.getByText("The memory folder opens in the desktop shell.")).toBeTruthy();
    expect(screen.getAllByText("Unavailable")).toHaveLength(3);
  });

  it("posts the entry's id and the permission request without a target", async () => {
    const user = userEvent.setup();
    const drawn = draw(readyState());

    await user.click(screen.getByRole("button", { name: "Context" }));
    await user.click(screen.getByRole("button", { name: "Change permission tier: standard" }));

    expect(drawn.commands).toEqual([
      { kind: WORKSPACE_SIDEBAR_COMMAND, command: "activate-entry", entryId: "context" },
      { kind: WORKSPACE_SIDEBAR_COMMAND, command: "open-permission" },
    ]);
  });

  it("keeps the agent switch reachable by its accessible name", async () => {
    const user = userEvent.setup();
    const drawn = draw(readyState());

    await user.click(screen.getByRole("button", { name: "Switch agent" }));

    expect(drawn.commands).toEqual([{ kind: WORKSPACE_SIDEBAR_COMMAND, command: "switch-agent" }]);
  });

  it("reaches the controls in reading order with Tab", async () => {
    const user = userEvent.setup();
    draw(readyState());

    await user.tab();

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Switch agent" }));

    await user.tab();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Change permission tier: standard" }),
    );
  });

  it("keeps the narrow layout from widening the surface", () => {
    const local = path.resolve(process.cwd(), "src/webview/workspace-sidebar/sidebar.css");
    const fromRoot = path.resolve(
      process.cwd(),
      "apps/vscode/src/webview/workspace-sidebar/sidebar.css",
    );
    const css = readFileSync(existsSync(local) ? local : fromRoot, "utf8");

    // Long headings and expanded reasons remain inside the sidebar.
    expect(css).toContain("overflow-wrap: anywhere");
    expect(css).toContain("text-overflow: ellipsis");
    expect(css).toContain("@media (max-width: 15rem)");
  });

  it("draws an unwritable tier with its reason instead of a dead control", () => {
    draw(
      readyState({
        band: {
          permissionMode: "standard",
          permissionWritable: false,
          permissionReason: "Permission changes are not available here.",
          context: CONTEXT,
          pendingApprovals: 2,
          concurrency: 1,
        },
      }),
    );

    expect(screen.queryByRole("button", { name: /Change permission tier/ })).toBeNull();
    expect(screen.getByText("standard")).toBeTruthy();
    expect(screen.getByTitle("Permission changes are not available here.").textContent).toBe(
      "standard",
    );
  });

  it("shows the unwritable tier's reason as text and describes the tier with it", () => {
    draw(
      readyState({
        band: {
          permissionMode: "standard",
          permissionWritable: false,
          permissionReason: "Permission changes are not available here.",
          context: CONTEXT,
          pendingApprovals: 2,
          concurrency: 1,
        },
      }),
    );

    const tier = screen.getByTitle("Permission changes are not available here.");
    const describedBy = tier.getAttribute("aria-describedby") ?? "";

    // The explanation is visible text, not only a hover title, and the tier is
    // described by it for assistive technology. The visible tier stays the name.
    expect(screen.getByText("Permission changes are not available here.")).toBeTruthy();
    expect(describedBy).not.toBe("");
    expect(document.getElementById(describedBy)?.textContent).toBe(
      "Permission changes are not available here.",
    );
    expect(tier.textContent).toBe("standard");
  });

  it("draws the host's permission receipt when the target did not open", () => {
    draw(readyState(), {
      kind: "workspace.sidebar.receipt",
      command: "open-permission",
      status: "unavailable",
      reason: "The settings target closed before it could open.",
    });

    expect(screen.getByText("The settings target closed before it could open.")).toBeTruthy();
  });
});

describe("the mixed sidebar's other layouts", () => {
  it("draws skeletons while loading and carries no stale figures", () => {
    const { container } = draw(
      readyState({
        phase: "loading",
        agent: null,
        band: {
          permissionMode: null,
          permissionWritable: false,
          permissionReason: null,
          context: null,
          pendingApprovals: null,
          concurrency: null,
        },
      }),
    );

    expect(screen.getByTestId("workspace-sidebar-band-loading")).toBeTruthy();
    expect(container.querySelector(".ui-skeleton")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Change permission tier/ })).toBeNull();
    expect(screen.getByTestId("workspace-sidebar").getAttribute("aria-busy")).toBe("true");
  });

  it("draws the empty sentence and four unknowns", () => {
    draw(
      readyState({
        phase: "empty",
        agent: null,
        band: {
          permissionMode: null,
          permissionWritable: false,
          permissionReason: null,
          context: null,
          pendingApprovals: null,
          concurrency: null,
        },
      }),
    );

    expect(screen.getByText("No agent")).toBeTruthy();
    expect(screen.getAllByText("Unknown")).toHaveLength(4);
    // The navigation is a host fact and stays reachable while there is no agent.
    expect(screen.getByRole("button", { name: "Conversation" })).toBeTruthy();
  });

  it("draws the failure and its retry control", async () => {
    const user = userEvent.setup();
    const drawn = draw(
      readyState({
        phase: "error",
        agent: null,
        band: {
          permissionMode: null,
          permissionWritable: false,
          permissionReason: null,
          context: null,
          pendingApprovals: null,
          concurrency: null,
        },
        error: "The engine could not start.",
      }),
    );

    expect(screen.getByText("The sidebar could not load")).toBeTruthy();
    expect(screen.getByText("The engine could not start.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(drawn.commands).toEqual([{ kind: WORKSPACE_SIDEBAR_COMMAND, command: "retry" }]);
  });

  it("explains an unknown tier with the host's disconnection reason", () => {
    draw(
      readyState({
        phase: "error",
        agent: null,
        band: {
          permissionMode: null,
          permissionWritable: false,
          permissionReason: COPY.permissionNoConnection,
          context: null,
          pendingApprovals: null,
          concurrency: null,
        },
      }),
    );

    expect(screen.getAllByText("Unknown")).toHaveLength(4);
    expect(screen.getByText(COPY.permissionNoConnection)).toBeTruthy();
  });

  it("draws a reconnectable failure with the reconnect words and action", async () => {
    const user = userEvent.setup();
    const drawn = draw(
      readyState({
        phase: "error",
        agent: null,
        band: {
          permissionMode: null,
          permissionWritable: false,
          permissionReason: null,
          context: null,
          pendingApprovals: null,
          concurrency: null,
        },
        error: "the pipe closed",
        recovery: "reconnect",
      }),
    );

    // A lost connection is not a failed agent listing: the heading names the
    // connection and the one control asks for a reconnection, not another read.
    expect(screen.getByText(COPY.reconnectTitle)).toBeTruthy();
    expect(screen.getByText("the pipe closed")).toBeTruthy();
    expect(screen.queryByText(COPY.errorTitle)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    await user.click(screen.getByRole("button", { name: COPY.reconnectAction }));

    // The host's retry verb is what reconnects: it calls connect(true), pinned
    // by the host suite. The document names the action, not the wire spelling.
    expect(drawn.commands).toEqual([{ kind: WORKSPACE_SIDEBAR_COMMAND, command: "retry" }]);
  });

  it("keeps an agent loading failure on the retry words and control", () => {
    draw(
      readyState({
        phase: "error",
        agent: null,
        band: {
          permissionMode: null,
          permissionWritable: false,
          permissionReason: null,
          context: null,
          pendingApprovals: null,
          concurrency: null,
        },
        error: "the agent listing failed",
        recovery: "retry",
      }),
    );

    expect(screen.getByText(COPY.errorTitle)).toBeTruthy();
    expect(screen.getByText("the agent listing failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(COPY.reconnectTitle)).toBeNull();
  });
});

/* ---------------------------------------------------------- the seam ------ */

/** The sentences the fake catalogue resolves. */
const SENTENCES: Readonly<Record<string, string>> = {
  "page.conversation.title": "Conversation",
  "page.context.title": "Context",
  "page.search.title": "Search",
  "page.schedule.title": "Schedule",
  "page.settings.title": "Settings",
  "page.memory.title": "Memory folder",
  "page.search.unavailable": "Search is not available in this build.",
  "page.schedule.unavailable": "Scheduling is not available in this build.",
  "page.memory.unavailable": "The memory folder opens in the desktop shell.",
};

/** The command layer's rows, in the shape the command module publishes. */
const ENTRIES: readonly WorkspaceSidebarPageEntry[] = [
  {
    id: "conversation",
    titleKey: "page.conversation.title",
    availability: { status: "available" },
    command: { command: "haruyuki.openPanel" },
  },
  {
    id: "context",
    titleKey: "page.context.title",
    availability: { status: "available" },
    command: { command: "haruyuki.openPage", arguments: ["context"] },
  },
  {
    id: "settings",
    titleKey: "page.settings.title",
    availability: { status: "available" },
    command: { command: "haruyuki.openSettings" },
  },
  {
    id: "search",
    titleKey: "page.search.title",
    availability: {
      status: "unavailable",
      reasonKey: "page.search.unavailable",
      reasonCode: "PAGE_SEARCH_UNAVAILABLE",
    },
  },
  {
    id: "schedule",
    titleKey: "page.schedule.title",
    availability: {
      status: "unavailable",
      reasonKey: "page.schedule.unavailable",
      reasonCode: "PAGE_SCHEDULE_UNAVAILABLE",
    },
  },
  {
    id: "memory",
    titleKey: "page.memory.title",
    availability: {
      status: "unavailable",
      reasonKey: "page.memory.unavailable",
      reasonCode: "PAGE_MEMORY_UNAVAILABLE",
    },
  },
];

/** One fake view; the provider only needs these two members. */
function fakeView(): {
  readonly view: WorkspaceSidebarViewLike;
  readonly states: WorkspaceSidebarState[];
  send(raw: unknown): void;
} {
  const states: WorkspaceSidebarState[] = [];
  let listener: ((raw: unknown) => void) | null = null;

  return {
    view: {
      webview: {
        postMessage(message: unknown): boolean {
          states.push(message as WorkspaceSidebarState);

          return true;
        },
        onDidReceiveMessage(callback: (raw: unknown) => void): { dispose(): void } {
          listener = callback;

          return { dispose: (): void => undefined };
        },
      },
    },
    states,
    send(raw: unknown): void {
      listener?.(raw);
    },
  };
}

describe("the provider to component seam", () => {
  it("renders the same facts the provider read, then the moved ones", () => {
    let agent: { id: string; name: string | null; description: string | null } = {
      id: "agent-1",
      name: "Alpha",
      description: "A careful agent",
    };
    let listener: () => void = () => undefined;
    let status = {
      permissionMode: "standard",
      permissionWritable: true,
      permissionReasonKey: null,
      context: CONTEXT,
      pendingApprovals: 2,
      concurrency: 1,
    };

    const view = fakeView();
    const provider = createWorkspaceSidebarProvider({
      runtime: {
        connection: () => ({ home: "/home", generation: 1, phase: "connected" }),
        connect: () => Promise.resolve({ home: "/home", generation: 1, phase: "connected" }),
        onConnectionChanged: () => (): void => undefined,
      },
      selection: {
        current: () => ({
          agent,
          agentId: agent.id,
          conversationId: "conversation-1",
          phase: "ready",
        }),
        subscribe: (callback) => {
          listener = () => {
            callback({
              agent,
              agentId: agent.id,
              conversationId: "conversation-1",
              phase: "ready",
            });
          };

          return (): void => undefined;
        },
      },
      status: {
        read: () => status,
      },
      pages: () => ENTRIES,
      translate: (key) => SENTENCES[key] ?? key,
      copy: COPY,
      locale: "en",
      executeCommand: () => true,
    });

    provider.attach(view.view);
    view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const first = view.states[0];

    expect(first).toBeDefined();

    if (first === undefined) return;

    const firstRender = draw(first);

    expect(screen.getByRole("heading", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change permission tier: standard" })).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();

    firstRender.unmount();

    agent = { id: "agent-1", name: "Beta", description: null };
    status = { ...status, pendingApprovals: 5, permissionReasonKey: null };
    listener();
    provider.refresh();

    const moved = view.states.at(-1);

    expect(moved).toBeDefined();

    if (moved === undefined) return;

    draw(moved);

    expect(screen.getByRole("heading", { name: "Beta" })).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.getByText("5")).toBeTruthy();

    provider.dispose();
  });
});
