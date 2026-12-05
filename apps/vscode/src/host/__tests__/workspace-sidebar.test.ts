/**
 * The workspace sidebar's host side: message validation and subscription life.
 *
 * What the drawing cases cannot reach:
 *
 * - the provider subscribes exactly once to the agent/scope selection, and that
 *   subscription is released on dispose rather than leaking with the window;
 * - a message the family does not carry is dropped with a log code instead of
 *   throwing, because a webview message is a browser door;
 * - a click resolves through the command layer's entry to the editor command,
 *   and an unavailable entry never runs anything.
 *
 * The runtime, selection and status are plain fakes. The provider is supposed to
 * be usable with exactly those three seams, so a test that needed a child or a
 * controller would be testing the wrong module.
 *
 * @vitest-environment node
 */

import { describe, expect, it } from "vitest";

import {
  WORKSPACE_SIDEBAR_COMMAND,
  WORKSPACE_SIDEBAR_READY,
  WORKSPACE_SIDEBAR_RECEIPT,
  type WorkspaceSidebarCopy,
  type WorkspaceSidebarPageEntry,
  type WorkspaceSidebarState,
} from "../../shared/workspace-sidebar.js";
import {
  WORKSPACE_SIDEBAR_COMMAND_FAILED,
  WORKSPACE_SIDEBAR_ENTRY_UNAVAILABLE,
  WORKSPACE_SIDEBAR_ENTRY_UNKNOWN,
  WORKSPACE_SIDEBAR_MESSAGE_DROPPED,
  WORKSPACE_SIDEBAR_PERMISSION_UNBOUND,
  WORKSPACE_SIDEBAR_PERMISSION_SCOPE_MISSING,
  WORKSPACE_SIDEBAR_SWITCH_UNBOUND,
  WORKSPACE_SIDEBAR_COMMAND_DROPPED,
  createWorkspaceSidebarProvider,
  type WorkspaceSidebarAgentFact,
  type WorkspaceSidebarProvider,
  type WorkspaceSidebarRuntime,
  type WorkspaceSidebarSelection,
  type WorkspaceSidebarSelectionReading,
  type WorkspaceSidebarStatusReading,
  type WorkspaceSidebarStatusSource,
  type WorkspaceSidebarViewLike,
} from "../workspace-sidebar.js";
import type { WorkspaceConnection } from "../controller-contract.js";

/** The copy a shell would resolve for English. */
const COPY: WorkspaceSidebarCopy = {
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
  permissionReadOnly: "This build cannot change the permission tier here.",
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

/** The sentences the catalogue keys stand for. */
const SENTENCES: Readonly<Record<string, string>> = {
  "page.conversation.title": "Conversation",
  "page.context.title": "Context",
  "page.search.title": "Search",
  "page.schedule.title": "Schedule",
  "page.settings.title": "Settings",
  "page.memory.title": "Memory folder",
  "page.topic.title": "Topics",
  "page.dream.title": "Dream",
  "page.search.unavailable": "Search is not available in this build.",
  "page.schedule.unavailable": "Scheduling is not available in this build.",
  "page.memory.unavailable": "The memory folder opens in the desktop shell.",
  "page.permission.readOnly": "This build cannot change the permission tier here.",
  "page.permission.noConnection":
    "The engine is not connected, so permissions cannot be shown or changed here.",
};

/** A translator over the fixture table; an unknown key is its own sentence. */
function translate(key: string): string {
  return SENTENCES[key] ?? key;
}

/** The entries the command layer publishes for this build. */
function entries(): readonly WorkspaceSidebarPageEntry[] {
  return [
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
      availability: { status: "available" },
      command: { command: "haruyuki.openPage", arguments: ["search"] },
    },
    {
      id: "schedule",
      titleKey: "page.schedule.title",
      availability: { status: "available" },
      command: { command: "haruyuki.openPage", arguments: ["schedule"] },
    },
    {
      id: "memory",
      titleKey: "page.memory.title",
      availability: { status: "available" },
      command: { command: "haruyuki.openPage", arguments: ["memory"] },
    },
    {
      id: "topics",
      titleKey: "page.topic.title",
      availability: { status: "available" },
      command: { command: "haruyuki.openPage", arguments: ["topics"] },
    },
    {
      id: "dream",
      titleKey: "page.dream.title",
      availability: { status: "available" },
      command: { command: "haruyuki.openPage", arguments: ["dream"] },
    },
  ];
}

/** The one row this build used to keep without a body; the refusal path stays tested. */
function unavailableEntries(): readonly WorkspaceSidebarPageEntry[] {
  return [
    {
      id: "search",
      titleKey: "page.search.title",
      availability: {
        status: "unavailable",
        reasonKey: "page.search.unavailable",
        reasonCode: "PAGE_SEARCH_UNAVAILABLE",
      },
    },
  ];
}

/** A connection the sidebar can draw. */
function connection(phase: WorkspaceConnection["phase"], detail?: string): WorkspaceConnection {
  return { home: "/home", generation: 1, phase, ...(detail === undefined ? {} : { detail }) };
}

/** A selection that can be changed and fired by the test. */
interface SelectionHarness {
  readonly source: WorkspaceSidebarSelection;
  set(reading: WorkspaceSidebarSelectionReading): void;
  fire(): void;
  subscriptions(): number;
  stops(): number;
}

/** @returns a controllable selection */
function selectionHarness(initial: WorkspaceSidebarSelectionReading): SelectionHarness {
  let reading = initial;
  let listener: (() => void) | null = null;
  let subscriptions = 0;
  let stops = 0;

  return {
    source: {
      current: () => reading,
      subscribe(callback: (next: WorkspaceSidebarSelectionReading) => void): () => void {
        subscriptions += 1;
        listener = () => {
          callback(reading);
        };

        return () => {
          stops += 1;
          listener = null;
        };
      },
    },
    set(next: WorkspaceSidebarSelectionReading): void {
      reading = next;
    },
    fire(): void {
      listener?.();
    },
    subscriptions: () => subscriptions,
    stops: () => stops,
  };
}

/** A runtime whose connection can be moved by the test. */
interface RuntimeHarness {
  readonly source: WorkspaceSidebarRuntime;
  set(connection: WorkspaceConnection): void;
  fire(): void;
  connects(): boolean[];
  stops(): number;
}

/** @returns a controllable runtime */
function runtimeHarness(initial: WorkspaceConnection): RuntimeHarness {
  let current = initial;
  let listener: (() => void) | null = null;
  const connects: boolean[] = [];
  let stops = 0;

  return {
    source: {
      connection: () => current,
      connect: (retry?: boolean) => {
        connects.push(retry === true);

        return Promise.resolve(current);
      },
      onConnectionChanged(callback: () => void): () => void {
        listener = callback;

        return () => {
          stops += 1;
          listener = null;
        };
      },
    },
    set(next: WorkspaceConnection): void {
      current = next;
    },
    fire(): void {
      listener?.();
    },
    connects: () => connects,
    stops: () => stops,
  };
}

/** A status source whose reading can be changed and fired by the test. */
interface StatusHarness {
  readonly source: WorkspaceSidebarStatusSource;
  set(reading: WorkspaceSidebarStatusReading): void;
  fire(): void;
  stops(): number;
}

/** @returns a controllable status source */
function statusHarness(initial: WorkspaceSidebarStatusReading): StatusHarness {
  let reading = initial;
  let listener: (() => void) | null = null;
  let stops = 0;

  return {
    source: {
      read: () => reading,
      subscribe(callback: () => void): () => void {
        listener = callback;

        return () => {
          stops += 1;
          listener = null;
        };
      },
    },
    set(next: WorkspaceSidebarStatusReading): void {
      reading = next;
    },
    fire(): void {
      listener?.();
    },
    stops: () => stops,
  };
}

/** A resolved webview view that records what the provider posts. */
interface ViewHarness {
  readonly view: WorkspaceSidebarViewLike;
  posted(): unknown[];
  states(): WorkspaceSidebarState[];
  send(raw: unknown): void;
  listening(): boolean;
  /** How many times the listener's disposable ran. */
  listenerStops(): number;
}

/** @returns a controllable view */
function viewHarness(): ViewHarness {
  const messages: unknown[] = [];
  let listener: ((raw: unknown) => void) | null = null;
  let stops = 0;

  return {
    view: {
      webview: {
        postMessage(message: unknown): boolean {
          messages.push(message);

          return true;
        },
        onDidReceiveMessage(callback: (raw: unknown) => void): { dispose(): void } {
          listener = callback;

          return {
            dispose(): void {
              stops += 1;
              listener = null;
            },
          };
        },
      },
    },
    posted: () => messages,
    states: () =>
      messages.filter(
        (message) => (message as { readonly kind?: unknown }).kind === "workspace.sidebar.state",
      ) as WorkspaceSidebarState[],
    send(raw: unknown): void {
      listener?.(raw);
    },
    listening: () => listener !== null,
    listenerStops: () => stops,
  };
}

/** Everything one provider test drives. */
interface Harness {
  readonly provider: WorkspaceSidebarProvider;
  readonly view: ViewHarness;
  readonly selection: SelectionHarness;
  readonly runtime: RuntimeHarness;
  readonly status: StatusHarness;
  readonly executed: { command: string; args: readonly unknown[] }[];
  readonly logs: string[];
}

/** The agent the first state draws. */
function agent(name: string, description: string | null): WorkspaceSidebarAgentFact {
  return { id: "agent-1", name, description };
}

/**
 * @param agent the chosen agent, or `null` for an empty engine
 * @returns the selection reading that projects the state
 */
function selectionOf(agent: WorkspaceSidebarAgentFact | null): WorkspaceSidebarSelectionReading {
  return {
    agent,
    agentId: agent?.id ?? null,
    conversationId: agent === null ? null : "conversation-1",
    phase: agent === null ? "empty" : "ready",
  };
}

/**
 * Build a provider and attach one view.
 *
 * @param overrides optional changes to the seams
 * @returns the harness
 */
function harness(overrides?: {
  readonly phase?: WorkspaceConnection["phase"];
  readonly agent?: WorkspaceSidebarAgentFact | null;
  readonly switchAgent?: () => unknown;
  readonly permissionWritable?: boolean;
  readonly permissionReasonKey?: string | null;
  readonly openPermission?: (scope: {
    readonly home: string;
    readonly agentId: string;
    readonly conversationId: string;
  }) => unknown;
  readonly pages?: () => readonly WorkspaceSidebarPageEntry[];
}): Harness {
  const selection = selectionHarness(
    selectionOf(
      overrides?.agent === undefined ? agent("Alpha", "A careful agent") : overrides.agent,
    ),
  );
  const runtime = runtimeHarness(connection(overrides?.phase ?? "connected"));
  const status = statusHarness({
    permissionMode: "standard",
    permissionWritable: overrides?.permissionWritable ?? true,
    permissionReasonKey: overrides?.permissionReasonKey ?? null,
    context: {
      tokens: 84_000,
      limit: 128_000,
      source: "agent-config",
      percentage: 65.6,
      parts: null,
      estimated: false,
    },
    pendingApprovals: 2,
    concurrency: 1,
  });
  const executed: { command: string; args: readonly unknown[] }[] = [];
  const logs: string[] = [];
  const view = viewHarness();

  const provider = createWorkspaceSidebarProvider({
    runtime: runtime.source,
    selection: selection.source,
    status: status.source,
    pages: overrides?.pages ?? entries,
    translate,
    copy: COPY,
    locale: "en",
    executeCommand: (command, args) => {
      executed.push({ command, args });

      return true;
    },
    ...(overrides?.switchAgent === undefined ? {} : { switchAgent: overrides.switchAgent }),
    ...(overrides?.openPermission === undefined
      ? {}
      : { openPermission: overrides.openPermission }),
    log: (code) => {
      logs.push(code);
    },
  });

  provider.attach(view.view);

  return { provider, view, selection, runtime, status, executed, logs };
}

describe("the sidebar provider's state", () => {
  it("answers the ready announcement with one state built from the injected facts", () => {
    const test = harness();

    expect(test.view.posted()).toHaveLength(0);

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const states = test.view.states();

    expect(states).toHaveLength(1);

    const state = states[0];

    expect(state?.kind).toBe("workspace.sidebar.state");
    expect(state?.phase).toBe("ready");
    expect(state?.agent).toEqual({ name: "Alpha", description: "A careful agent" });
    expect(state?.band).toMatchObject({
      permissionMode: "standard",
      permissionWritable: true,
      permissionReason: null,
      pendingApprovals: 2,
      concurrency: 1,
    });
    // Every row is a page row, in the presentation's reading order; memory is no
    // longer split out as a desktop-shell action, so there is no external row.
    expect(state?.pages.map((page) => page.id)).toEqual([
      "conversation",
      "context",
      "search",
      "schedule",
      "settings",
      "memory",
      "topics",
      "dream",
    ]);
    expect(state?.pages.map((page) => page.title)).toEqual([
      "Conversation",
      "Context",
      "Search",
      "Schedule",
      "Settings",
      "Memory folder",
      "Topics",
      "Dream",
    ]);
    expect(state?.external).toBeNull();
    expect(state?.pages.find((page) => page.id === "memory")?.available).toBe(true);
    expect(state?.pages.find((page) => page.id === "search")?.available).toBe(true);
    expect(state?.pages.find((page) => page.id === "search")?.reason).toBeNull();
  });

  it("maps the connection phases to the four layouts", () => {
    const failed = harness({ phase: "failed" });
    failed.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(failed.view.states()[0]?.phase).toBe("error");
    expect(failed.view.states()[0]?.band.permissionMode).toBeNull();

    const starting = harness({ phase: "starting" });
    starting.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(starting.view.states()[0]?.phase).toBe("loading");

    const noAgent = harness({ agent: null });
    noAgent.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(noAgent.view.states()[0]?.phase).toBe("empty");
    expect(noAgent.view.states()[0]?.agent).toBeNull();
  });

  it("carries a disconnection reason for an unknown tier and keeps the ready fallback", () => {
    const failed = harness({
      phase: "failed",
      permissionWritable: false,
      permissionReasonKey: "page.permission.noConnection",
    });

    failed.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const state = failed.view.states()[0];

    // The tier is unknown because the engine is gone; the cell still explains
    // why there is no control, instead of leaving that to the header alone.
    expect(state?.band.permissionMode).toBeNull();
    expect(state?.band.permissionWritable).toBe(false);
    expect(state?.band.permissionReason).toBe(
      "The engine is not connected, so permissions cannot be shown or changed here.",
    );

    const ready = harness({ permissionWritable: false });

    ready.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    // A reported tier with no focused conversation keeps the existing sentence.
    expect(ready.view.states()[0]?.band.permissionReason).toBe(COPY.permissionReadOnly);
  });

  it("keeps a lost connection and a listing failure on separate failure arms", () => {
    const lost = harness({ phase: "failed" });
    const listingFailure: WorkspaceSidebarSelectionReading = {
      agent: null,
      agentId: null,
      conversationId: null,
      phase: "error",
      detail: "the agent listing failed",
      recovery: "retry",
    };

    // The selection still remembers a listing failure, but the connection is the
    // newer fact: the state names the connection's detail and asks to reconnect.
    lost.selection.set(listingFailure);
    lost.runtime.set(connection("failed", "the pipe closed"));
    lost.selection.fire();
    lost.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const lostState = lost.view.states().at(-1);

    expect(lostState?.error).toBe("the pipe closed");
    expect(lostState?.recovery).toBe("reconnect");

    const listing = harness();

    listing.selection.set(listingFailure);
    listing.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    // A connected engine whose listing failed keeps the selection's own arm:
    // its sentence, and a retry rather than a reconnect.
    expect(listing.view.states().at(-1)?.error).toBe("the agent listing failed");
    expect(listing.view.states().at(-1)?.recovery).toBe("retry");
  });

  it("stays loading while the agent listing resolves, even on a connected engine", () => {
    const resolving = harness();

    resolving.selection.set({
      agent: null,
      agentId: null,
      conversationId: null,
      phase: "loading",
    });
    resolving.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(resolving.view.states()[0]?.phase).toBe("loading");
    expect(resolving.view.states()[0]?.agent).toBeNull();

    resolving.selection.set({
      agent: null,
      agentId: null,
      conversationId: null,
      phase: "error",
      detail: "the agent listing failed",
      recovery: "retry",
    });
    resolving.selection.fire();

    expect(resolving.view.states().at(-1)?.phase).toBe("error");
    expect(resolving.view.states().at(-1)?.error).toBe("the agent listing failed");
    expect(resolving.view.states().at(-1)?.recovery).toBe("retry");
  });

  it("posts a moved reading once and does not post the same facts twice", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });
    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    // A repeated announcement is a reloaded document, not a new fact: the
    // second one still gets a state because the document needs one, but a plain
    // refresh with the same facts must not.
    expect(test.view.states()).toHaveLength(2);

    const before = test.view.states().length;

    test.provider.refresh();

    expect(test.view.states()).toHaveLength(before);

    test.selection.set(selectionOf(agent("Beta", null)));
    test.selection.fire();

    expect(test.view.states()).toHaveLength(before + 1);
    expect(test.view.states().at(-1)?.agent).toEqual({ name: "Beta", description: null });
    expect(test.view.states().at(-1)?.revision).toBeGreaterThan(
      test.view.states()[0]?.revision ?? 0,
    );
  });
});

describe("the sidebar provider's subscriptions", () => {
  it("subscribes once to the selection and releases every subscription on dispose", () => {
    const test = harness();

    expect(test.selection.subscriptions()).toBe(1);

    test.provider.dispose();

    expect(test.selection.stops()).toBe(1);
    expect(test.runtime.stops()).toBe(1);
    expect(test.status.stops()).toBe(1);
    expect(test.view.listenerStops()).toBe(1);
    expect(test.view.listening()).toBe(false);

    const posted = test.view.states().length;

    test.selection.fire();
    test.runtime.fire();
    test.status.fire();

    expect(test.view.states()).toHaveLength(posted);

    // A second dispose is a no-op, not a second teardown.
    expect(() => {
      test.provider.dispose();
    }).not.toThrow();
    expect(test.selection.stops()).toBe(1);
  });

  it("stops posting once the view's attachment is released", () => {
    const test = harness();
    const attachment = test.provider.attach(test.view.view);

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const posted = test.view.states().length;

    attachment.dispose();
    test.selection.fire();

    expect(test.view.states()).toHaveLength(posted);
  });
});

describe("the sidebar provider's message validation", () => {
  it("drops an unknown message with a log code and never throws", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const posted = test.view.states().length;

    expect(test.provider.receive({ kind: "another.family" })).toBe(false);
    expect(() => {
      test.provider.receive(null);
    }).not.toThrow();
    expect(test.provider.receive("not a message")).toBe(false);

    expect(test.view.states()).toHaveLength(posted);
    expect(test.logs).toContain(WORKSPACE_SIDEBAR_MESSAGE_DROPPED);
  });

  it("drops a known family with a malformed body under its own code", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(test.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND })).toBe(false);
    expect(
      test.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "activate-entry" }),
    ).toBe(false);

    expect(test.logs).toContain(WORKSPACE_SIDEBAR_COMMAND_DROPPED);
  });
});

describe("the sidebar provider's commands", () => {
  it("runs the command layer's command for an available entry", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(
      test.provider.receive({
        kind: WORKSPACE_SIDEBAR_COMMAND,
        command: "activate-entry",
        entryId: "context",
      }),
    ).toBe(true);

    expect(test.executed).toEqual([{ command: "haruyuki.openPage", args: ["context"] }]);
  });

  it("opens the memory, topics and dream page rows by their page ids", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    for (const entryId of ["memory", "topics", "dream"]) {
      test.provider.receive({
        kind: WORKSPACE_SIDEBAR_COMMAND,
        command: "activate-entry",
        entryId,
      });
    }

    // One command and one page id per row: the sidebar names the page the panel
    // registers, so a click cannot open the folder action this build used to run.
    expect(test.executed).toEqual([
      { command: "haruyuki.openPage", args: ["memory"] },
      { command: "haruyuki.openPage", args: ["topics"] },
      { command: "haruyuki.openPage", args: ["dream"] },
    ]);
  });

  it("refuses an unavailable entry and an entry the state does not hold", () => {
    const test = harness({ pages: unavailableEntries });

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(
      test.provider.receive({
        kind: WORKSPACE_SIDEBAR_COMMAND,
        command: "activate-entry",
        entryId: "search",
      }),
    ).toBe(true);
    expect(
      test.provider.receive({
        kind: WORKSPACE_SIDEBAR_COMMAND,
        command: "activate-entry",
        entryId: "missing",
      }),
    ).toBe(true);

    expect(test.executed).toEqual([]);
    expect(test.logs).toContain(WORKSPACE_SIDEBAR_ENTRY_UNAVAILABLE);
    expect(test.logs).toContain(WORKSPACE_SIDEBAR_ENTRY_UNKNOWN);
  });

  it("calls the injected switcher, and logs when this build has none", () => {
    let switches = 0;
    const bound = harness({
      switchAgent: () => {
        switches += 1;
      },
    });

    bound.view.send({ kind: WORKSPACE_SIDEBAR_READY });
    bound.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "switch-agent" });

    expect(switches).toBe(1);

    const unbound = harness();

    unbound.view.send({ kind: WORKSPACE_SIDEBAR_READY });
    unbound.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "switch-agent" });

    expect(unbound.logs).toContain(WORKSPACE_SIDEBAR_SWITCH_UNBOUND);
  });

  it("opens the permission settings for the host's own selected scope", () => {
    const scopes: {
      readonly home: string;
      readonly agentId: string;
      readonly conversationId: string;
    }[] = [];
    const test = harness({
      openPermission: (scope) => {
        scopes.push(scope);
      },
    });

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });
    test.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "open-permission" });

    // The document names no target: the scope is the runtime's home and the
    // selection's own pair.
    expect(scopes).toEqual([
      { home: "/home", agentId: "agent-1", conversationId: "conversation-1" },
    ]);
    expect(test.view.posted()).toContainEqual({
      kind: WORKSPACE_SIDEBAR_RECEIPT,
      command: "open-permission",
      status: "opened",
      reason: null,
    });
  });

  it("keeps an unwritable tier distinct from an unknown one", () => {
    const test = harness({
      permissionWritable: false,
      permissionReasonKey: "page.permission.readOnly",
    });

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const state = test.view.states()[0];

    expect(state?.band.permissionMode).toBe("standard");
    expect(state?.band.permissionWritable).toBe(false);
    expect(state?.band.permissionReason).toBe("This build cannot change the permission tier here.");

    const unknownTier = harness();

    unknownTier.status.set({
      ...unknownTier.status.source.read(),
      permissionMode: null,
    });
    unknownTier.provider.refresh();
    unknownTier.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(unknownTier.view.states().at(-1)?.band.permissionMode).toBeNull();
    expect(unknownTier.view.states().at(-1)?.band.permissionWritable).toBe(true);
  });

  it("logs rather than throwing when no permission opener is bound", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });
    test.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "open-permission" });

    expect(test.logs).toContain(WORKSPACE_SIDEBAR_PERMISSION_UNBOUND);
    expect(test.view.posted()).toContainEqual({
      kind: WORKSPACE_SIDEBAR_RECEIPT,
      command: "open-permission",
      status: "unavailable",
      reason: COPY.permissionReadOnly,
    });
  });

  it("logs a missing host scope instead of opening another agent's settings", () => {
    const test = harness({
      agent: null,
      openPermission: () => undefined,
    });

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });
    test.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "open-permission" });

    expect(test.logs).toContain(WORKSPACE_SIDEBAR_PERMISSION_SCOPE_MISSING);
  });

  it("asks the runtime to connect again on retry", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });
    test.provider.receive({ kind: WORKSPACE_SIDEBAR_COMMAND, command: "retry" });

    expect(test.runtime.connects()).toEqual([true]);
  });

  it("reports a command the executor threw instead of taking the host down", () => {
    const test = harness();

    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    const failing = createWorkspaceSidebarProvider({
      runtime: test.runtime.source,
      selection: test.selection.source,
      status: test.status.source,
      pages: entries,
      translate,
      copy: COPY,
      locale: "en",
      executeCommand: () => {
        throw new Error("the editor refused");
      },
      log: (code) => {
        test.logs.push(code);
      },
    });

    failing.attach(test.view.view);
    test.view.send({ kind: WORKSPACE_SIDEBAR_READY });

    expect(() => {
      failing.receive({
        kind: WORKSPACE_SIDEBAR_COMMAND,
        command: "activate-entry",
        entryId: "conversation",
      });
    }).not.toThrow();
    expect(test.logs).toContain(WORKSPACE_SIDEBAR_COMMAND_FAILED);
  });
});
