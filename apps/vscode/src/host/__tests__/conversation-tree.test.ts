/**
 * The conversation tree: what it lists, what one row says, and what a click or
 * a menu entry does to it.
 *
 * The editor is a double, not a running window. The view's whole input from the
 * editor is a quick pick answer, an input box value, a warning answer and the
 * successful command reports the fake records; everything else -- the listing,
 * the navigation, the paging cursor and the write verbs -- is the real host
 * code driven by the shared engine fixtures, so the cases run through the same
 * read paths production does.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The editor side this file installs in place of `vscode`.
 *
 * Module-scoped and hoisted so the `vi.mock` factory can reach it before the
 * module under test is imported from it.
 */
const editor = vi.hoisted(() => {
  const state = {
    /** Command id -> handler, as `registerCommand` wired them. */
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    /** Every `executeCommand`, in order: the commands a row or menu entry issued. */
    executions: [] as { id: string; args: readonly unknown[] }[],
    /** What the next input box answers; `undefined` means the reader dismissed it. */
    input: undefined as string | undefined,
    info: [] as string[],
    warnings: [] as string[],
    errors: [] as { message: string; items: readonly string[] }[],
    /** What the next warning answers; `undefined` means dismissed. */
    warningAnswer: undefined as string | undefined,
    /** What the next error message answers. */
    errorAnswer: undefined as string | undefined,
    /** What the next quick pick answers; `undefined` means dismissed. */
    pickAnswer: undefined as unknown,
    picks: [] as { items: readonly unknown[]; options: unknown }[],
    /** The provider the tree view was created with. */
    provider: undefined as unknown,
    visible: true,
    visibilityListeners: new Set<() => void>(),
    groups: [{ viewColumn: 1, activeTab: { label: "First" } }],
    activeColumn: 1,
    reset(): void {
      state.handlers.clear();
      state.executions.length = 0;
      state.input = undefined;
      state.info.length = 0;
      state.warnings.length = 0;
      state.errors.length = 0;
      state.warningAnswer = undefined;
      state.errorAnswer = undefined;
      state.pickAnswer = undefined;
      state.picks.length = 0;
      state.provider = undefined;
      state.visible = true;
      state.visibilityListeners.clear();
      state.groups = [{ viewColumn: 1, activeTab: { label: "First" } }];
      state.activeColumn = 1;
    },
  };

  return state;
});

vi.mock("vscode", () => {
  class TreeItem {
    id?: string;
    label: unknown;
    description?: string;
    tooltip?: unknown;
    contextValue?: string;
    command?: unknown;
    iconPath?: unknown;
    collapsibleState: number;

    constructor(label: unknown, collapsibleState: number) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }

  class ThemeIcon {
    constructor(readonly id: string) {}
  }

  class EventEmitter<T> {
    private readonly listeners = new Set<(value: T) => void>();

    readonly event = (listener: (value: T) => void): { dispose: () => void } => {
      this.listeners.add(listener);

      return {
        dispose: () => {
          this.listeners.delete(listener);
        },
      };
    };

    fire(value: T): void {
      for (const listener of [...this.listeners]) listener(value);
    }

    dispose(): void {
      this.listeners.clear();
    }
  }

  return {
    TreeItem,
    ThemeIcon,
    EventEmitter,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ViewColumn: { Beside: -2 },
    env: { language: "en" },
    commands: {
      registerCommand(id: string, handler: (...args: unknown[]) => unknown) {
        editor.handlers.set(id, handler);

        return {
          dispose: () => {
            if (editor.handlers.get(id) === handler) editor.handlers.delete(id);
          },
        };
      },
      async executeCommand(id: string, ...args: unknown[]) {
        editor.executions.push({ id, args });

        return undefined;
      },
    },
    window: {
      createTreeView(id: string, options: { treeDataProvider: unknown }) {
        editor.provider = options.treeDataProvider;

        return {
          get visible() {
            return editor.visible;
          },
          onDidChangeVisibility(listener: () => void) {
            editor.visibilityListeners.add(listener);

            return {
              dispose: () => {
                editor.visibilityListeners.delete(listener);
              },
            };
          },
          dispose() {
            editor.visibilityListeners.clear();
          },
        };
      },
      async showInputBox() {
        return editor.input;
      },
      async showQuickPick(items: readonly unknown[], options?: unknown) {
        editor.picks.push({ items, options });

        return editor.pickAnswer;
      },
      async showInformationMessage(message: string) {
        editor.info.push(message);

        return undefined;
      },
      async showWarningMessage(message: string, ...rest: unknown[]) {
        void rest;
        editor.warnings.push(message);

        return editor.warningAnswer;
      },
      async showErrorMessage(message: string, ...items: unknown[]) {
        editor.errors.push({
          message,
          items: items.filter((item): item is string => typeof item === "string"),
        });

        return editor.errorAnswer;
      },
      tabGroups: {
        get all() {
          return editor.groups;
        },
        get activeTabGroup() {
          return { viewColumn: editor.activeColumn };
        },
      },
    },
  };
});

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  COMMAND_DELETE_CONVERSATION,
  COMMAND_FORK_CONVERSATION,
  COMMAND_OPEN_CONVERSATION,
  COMMAND_OPEN_CONVERSATION_IN_GROUP,
  COMMAND_PIN_CONVERSATION,
  COMMAND_RECONNECT,
  COMMAND_RENAME_CONVERSATION,
  COMMAND_UNPIN_CONVERSATION,
} from "../../shared/channels.js";
import {
  createConversationTree,
  type ConversationLiveRow,
  type ConversationTree,
} from "../conversation-tree.js";
import { createConversationActions } from "../workspace-conversation-actions.js";
import {
  createConversationTreeCommands,
  type ConversationAvailabilityScope,
} from "../workspace-conversation-tree-commands.js";
import { createWorkspaceAgentSelection } from "../workspace-agent-selection.js";
import { createWorkspaceConversationNavigation } from "../workspace-conversation-navigation.js";
import {
  createConversationRowReader,
  createWorkspaceConversationPins,
} from "../workspace-conversation-pins.js";
import {
  AGENT_A_ID,
  AGENT_B_ID,
  answered,
  conversationGetReply,
  conversationUpdateReply,
  createEngine,
  createWorld,
  engineInstant,
  refused,
  smallWorld,
  overflowWorld,
  type FixtureConversationRow,
  type FixtureEngine,
  type FixtureWorld,
} from "./support/workspace-fixtures.js";

/** The fixed instant every relative time is computed from. */
const NOW = Date.parse("2026-03-01T00:00:00.000Z");

/**
 * The slice of an editor tree item this suite reads.
 *
 * Declared here rather than imported from the editor's typings: the editor is a
 * double in this file, so the shape the cases assert is the shape the double
 * renders, and the suite stays runnable without the editor's module on disk.
 */
interface EditorTreeItem {
  readonly id?: string;
  readonly label?: string | { readonly label: string };
  readonly description?: string;
  readonly tooltip?: unknown;
  readonly contextValue?: string;
  readonly command?: {
    readonly command: string;
    readonly title: string;
    readonly arguments?: readonly unknown[];
  };
  readonly iconPath?: unknown;
}

/** A world with three agent-A conversations, newest first: 0003, 0002, 0001. */
const THREE = [3] as const;

/** The monitor that lets a case wait for the real async chain to settle. */
async function settle(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1)
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
}

/** A pin store that keeps the document in memory. */
function pinStorage(): { load: () => unknown; save: (state: unknown) => void } {
  let saved: unknown = undefined;

  return {
    load: () => saved,
    save: (state: unknown) => {
      saved = state;
    },
  };
}

/** A live source a case can push rows into. */
function createLiveControl(): {
  source: {
    rows: () => readonly ConversationLiveRow[];
    subscribe: (listener: () => void) => () => void;
  };
  set: (rows: readonly ConversationLiveRow[]) => void;
} {
  let rows: readonly ConversationLiveRow[] = [];
  const listeners = new Set<() => void>();

  return {
    source: {
      rows: () => rows,
      subscribe: (listener: () => void) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    set: (next: readonly ConversationLiveRow[]) => {
      rows = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** The reply shape a fork answer carries: the child, wrapped. */
function forkReply(child: FixtureConversationRow): CommandReply {
  return answered({ conversation: child });
}

/**
 * An engine with one capability the shared fixture does not model.
 *
 * The fork cases need a child row that a later listing carries, and the
 * stubborn-hide case needs an update the engine acknowledges without changing
 * the record; both are overlays on the fixture world, not a second engine.
 */
function createOverlayEngine(settings: HarnessSettings, base: FixtureEngine): FixtureEngine {
  const extra: FixtureConversationRow[] = [];
  const intercepted: CommandCall[] = [];

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    if (settings.forking === true && call.capability === "conversation.fork") {
      const parentId = call.body["conversation_id"];
      const parent = base.world().conversations.find((row) => row.id === parentId);

      if (parent === undefined) return refused("REJECTED", "the engine has no such conversation");

      const at = engineInstant(900 + extra.length);
      const child: FixtureConversationRow = {
        ...parent,
        id: `fork-${String(extra.length + 1)}`,
        summary: `Fork of ${parent.summary ?? parent.id}`,
        created_at: at,
        updated_at: at,
        last_message_at: at,
      };

      extra.push(child);
      intercepted.push(call);

      return forkReply(child);
    }

    if (call.capability === "conversation.get") {
      const id = call.body["conversation_id"];
      const found = extra.find((row) => row.id === id);

      if (found !== undefined) {
        intercepted.push(call);

        return conversationGetReply(found);
      }

      // A record the engine no longer has is a refused read, not an empty one:
      // that the difference is what lets a delete prove absence.
      if (!base.world().conversations.some((row) => row.id === id)) {
        intercepted.push(call);

        return refused("REJECTED", "the engine has no conversation " + String(id));
      }

      return base.invoke(call);
    }

    if (settings.stubbornHide === true && call.capability === "conversation.update") {
      const changes = call.body["body"];
      const hidden =
        typeof changes === "object" && changes !== null
          ? (changes as { hidden?: unknown }).hidden
          : undefined;

      if (hidden === true) {
        const id = call.body["conversation_id"];
        const row = base.world().conversations.find((item) => item.id === id) ?? null;

        intercepted.push(call);

        return conversationUpdateReply(row === null ? null : { ...row, hidden: false });
      }
    }

    if (settings.forking === true && call.capability === "conversation.list") {
      const reply = await base.invoke(call);

      if (!reply.ok || reply.completion !== "answered") return reply;

      const query = call.body["query"];
      const agentId =
        typeof query === "object" && query !== null
          ? (query as { agent_id?: unknown }).agent_id
          : undefined;
      const after =
        typeof query === "object" && query !== null
          ? (query as { after?: unknown }).after
          : undefined;
      const fresh =
        after === undefined || after === null
          ? extra.filter((row) => row.agent_id === agentId)
          : [];

      if (fresh.length === 0) return reply;

      const data = reply.data;
      const listed =
        typeof data === "object" && data !== null
          ? (data as { conversations?: unknown }).conversations
          : undefined;

      return answered({
        conversations: [...fresh, ...(Array.isArray(listed) ? listed : [])],
      });
    }

    return base.invoke(call);
  };

  return {
    invoke,
    get calls() {
      return [...base.calls, ...intercepted];
    },
    world: () => base.world(),
  };
}

/** One harness's construction options. */
interface HarnessSettings {
  readonly world?: FixtureWorld;
  readonly forking?: boolean;
  readonly stubbornHide?: boolean;
  readonly live?: boolean;
}

/** The collaborators one case drives, all real except the injected port. */
interface Harness {
  readonly engine: FixtureEngine;
  readonly selection: ReturnType<typeof createWorkspaceAgentSelection>;
  readonly navigation: ReturnType<typeof createWorkspaceConversationNavigation>;
  readonly pins: ReturnType<typeof createWorkspaceConversationPins>;
  readonly tree: ConversationTree;
  readonly live?: ReturnType<typeof createLiveControl>;
  readonly events: (EditorTreeItem | undefined)[];
  readonly unavailable: { scope: ConversationAvailabilityScope; detail: string }[];
  items(): EditorTreeItem[];
  conversations(): EditorTreeItem[];
  notices(): EditorTreeItem[];
  load(): Promise<void>;
  switchAgent(agentId: string): Promise<void>;
  dropConnection(): Promise<void>;
  press(commandId: string, argument?: unknown): Promise<void>;
  dispose(): void;
}

/** The harnesses a case built, disposed after it. */
const built: Harness[] = [];

/**
 * Build one harness over a world.
 *
 * @param settings the world and the capabilities the case needs
 * @returns the collaborators, and the drivers a case uses to act on them
 */
function createHarness(settings: HarnessSettings = {}): Harness {
  const base = createEngine(settings.world ?? createWorld(THREE[0]));
  const engine = createOverlayEngine(settings, base);
  const connection: {
    home: string;
    generation: number;
    phase: string;
    detail?: string;
  } = {
    home: "/engine/home",
    generation: 1,
    phase: "connected",
  };
  const connectionListeners = new Set<() => void>();

  const runtime = {
    connection: () => connection,
    invoke: (_home: string, call: CommandCall) => engine.invoke(call),
    onConnectionChanged: (listener: () => void) => {
      connectionListeners.add(listener);

      return () => {
        connectionListeners.delete(listener);
      };
    },
  };

  const selection = createWorkspaceAgentSelection({ source: runtime, initialAgentId: AGENT_A_ID });
  const navigation = createWorkspaceConversationNavigation({
    runtime,
    searchReasonKey: "page.search.unavailable",
  });
  const pins = createWorkspaceConversationPins({ storage: pinStorage() });
  const actions = createConversationActions({ runtime });
  const read = createConversationRowReader({
    runtime,
    readPrimary: (_home, target) =>
      Promise.resolve({
        kind: "found" as const,
        row: { agentId: target.agentId, conversationId: target.conversationId, title: null },
      }),
  });
  const live = settings.live === true ? createLiveControl() : undefined;
  const unavailable: { scope: ConversationAvailabilityScope; detail: string }[] = [];

  const tree = createConversationTree({
    navigation,
    selection,
    pins,
    read,
    connection: () => connection,
    onConnectionChanged: (listener: () => void) => {
      connectionListeners.add(listener);

      return () => {
        connectionListeners.delete(listener);
      };
    },
    locale: "en",
    now: () => NOW,
    ...(live === undefined ? {} : { live: live.source }),
  });

  createConversationTreeCommands({
    tree,
    pins,
    actions,
    navigation,
    connection: () => connection,
    locale: "en",
    onConversationUnavailable: (scope, detail) => {
      unavailable.push({ scope, detail });
    },
  });

  const events: (EditorTreeItem | undefined)[] = [];

  tree.provider.onDidChangeTreeData?.((element) => {
    events.push(element as EditorTreeItem | undefined);
  });

  const harness: Harness = {
    engine,
    selection,
    navigation,
    pins,
    tree,
    ...(live === undefined ? {} : { live }),
    events,
    unavailable,
    items(): EditorTreeItem[] {
      const provider = tree.provider;
      const result = provider.getChildren?.(undefined) as unknown;

      return Array.isArray(result) ? (result as EditorTreeItem[]) : [];
    },
    conversations(): EditorTreeItem[] {
      return harness
        .items()
        .filter((item) => typeof item.id === "string" && item.id.startsWith("conversation:"));
    },
    notices(): EditorTreeItem[] {
      return harness
        .items()
        .filter((item) => typeof item.id === "string" && item.id.startsWith("notice:"));
    },
    async load(): Promise<void> {
      await navigation.enter({ home: connection.home, agentId: AGENT_A_ID });
      await settle();
    },
    async switchAgent(agentId: string): Promise<void> {
      await selection.choose(agentId);
      await navigation.enter({ home: connection.home, agentId });
      await settle();
    },
    async dropConnection(): Promise<void> {
      connection.phase = "disconnected";
      connection.detail = "the engine channel closed";
      for (const listener of [...connectionListeners]) listener();
      await settle(3);
    },
    async press(commandId: string, argument?: unknown): Promise<void> {
      const handler = editor.handlers.get(commandId);

      if (handler === undefined) throw new Error(`the command was not registered: ${commandId}`);

      await handler(argument);
      await settle();
    },
    dispose(): void {
      for (const disposable of tree.disposables) disposable.dispose();

      navigation.dispose();
      pins.dispose();
      selection.dispose();
    },
  };

  built.push(harness);

  return harness;
}

/** @param item a tree item @returns the sentence it draws */
function labelOf(item: EditorTreeItem): string {
  if (typeof item.label === "string") return item.label;

  return item.label?.label ?? "";
}

/** @param harness the harness @returns the conversation labels in view order */
function labels(harness: Harness): string[] {
  return harness.conversations().map(labelOf);
}

/** @param harness the harness @param label a row's label @returns the row, or `undefined` */
function row(harness: Harness, label: string): EditorTreeItem | undefined {
  return harness.conversations().find((item) => labelOf(item) === label);
}

/** @param harness the harness @param id a notice element id @returns the notice, or `undefined` */
function notice(harness: Harness, id: string): EditorTreeItem | undefined {
  return harness.notices().find((item) => item.id === id);
}

/** The command arguments a row's click carries. */
function openArguments(item: EditorTreeItem): Record<string, unknown> | undefined {
  const command = item.command;

  if (command === undefined) return undefined;

  const argument = command.arguments?.[0];

  return typeof argument === "object" && argument !== null
    ? (argument as Record<string, unknown>)
    : undefined;
}

beforeEach(() => {
  editor.reset();
});

afterEach(() => {
  for (const harness of built) harness.dispose();

  built.length = 0;
});

describe("the conversation tree", () => {
  it("lists the active agent's conversations in the engine's order", async () => {
    const harness = createHarness();

    await harness.load();

    expect(labels(harness)).toEqual([
      "Conversation 0003",
      "Conversation 0002",
      "Conversation 0001",
    ]);
    expect(harness.conversations()[0]?.id).toContain(AGENT_A_ID);
  });

  it("pages through a 200-row list and stops offering more at the end", async () => {
    const harness = createHarness({ world: smallWorld() });

    await harness.load();

    expect(harness.conversations()).toHaveLength(50);

    for (let index = 0; index < 12; index += 1) {
      if (notice(harness, "notice:more") === undefined) break;

      await harness.press("haruyuki.loadConversations", "more");
    }

    expect(harness.conversations()).toHaveLength(200);
    expect(notice(harness, "notice:more")).toBeUndefined();
    expect(notice(harness, "notice:search")).toBeUndefined();
  });

  it("stops at 500 rows and offers search instead of another page", async () => {
    const harness = createHarness({ world: overflowWorld() });

    await harness.load();

    for (let index = 0; index < 14; index += 1) {
      if (notice(harness, "notice:search") !== undefined) break;

      await harness.press("haruyuki.loadConversations", "more");
    }

    expect(harness.conversations()).toHaveLength(500);
    expect(notice(harness, "notice:more")).toBeUndefined();
    expect(labelOf(notice(harness, "notice:search") ?? ({} as EditorTreeItem))).toBe(
      "Search actions",
    );

    const listCalls = harness.engine.calls.filter(
      (call) => call.capability === "conversation.list",
    ).length;

    await harness.press("haruyuki.loadConversations", "more");

    expect(
      harness.engine.calls.filter((call) => call.capability === "conversation.list"),
    ).toHaveLength(listCalls);
  });

  it("lifts a pinned conversation and restores the engine order when unpinned", async () => {
    const harness = createHarness();

    await harness.load();

    const pinned = row(harness, "Conversation 0001");

    await harness.press(COMMAND_PIN_CONVERSATION, pinned);

    expect(labels(harness)).toEqual([
      "Conversation 0001",
      "Conversation 0003",
      "Conversation 0002",
    ]);
    expect(pinned?.contextValue).toBe("haruyuki.conversation.pinned");

    await harness.press(COMMAND_UNPIN_CONVERSATION, pinned);

    expect(labels(harness)).toEqual([
      "Conversation 0003",
      "Conversation 0002",
      "Conversation 0001",
    ]);
    expect(row(harness, "Conversation 0001")?.contextValue).toBe("haruyuki.conversation");
  });

  it("keeps each agent's rows separate and refuses the previous agent's row", async () => {
    const harness = createHarness();

    await harness.load();

    const stale = row(harness, "Conversation 0003");

    await harness.switchAgent(AGENT_B_ID);

    expect(labels(harness)).toEqual(["Other agent's conversation"]);
    expect(harness.conversations()[0]?.id).toContain(AGENT_B_ID);

    const updates = harness.engine.calls.filter(
      (call) => call.capability === "conversation.update",
    ).length;

    await harness.press(COMMAND_RENAME_CONVERSATION, stale);

    expect(editor.input).toBeUndefined();
    expect(editor.info).toHaveLength(0);
    expect(
      harness.engine.calls.filter((call) => call.capability === "conversation.update"),
    ).toHaveLength(updates);
  });

  it("updates one row for a live mark without rebuilding the tree", async () => {
    const harness = createHarness({ live: true });

    await harness.load();
    harness.events.length = 0;

    harness.live?.set([
      { agentId: AGENT_A_ID, conversationId: "conversation-0003", streaming: true },
    ]);
    await settle(3);

    const item = row(harness, "Conversation 0003");

    expect(harness.events.length).toBeGreaterThan(0);
    expect(harness.events.every((element) => element !== undefined)).toBe(true);
    expect(item?.description).toContain("Responding");
    expect(item?.description).not.toContain("unread");
    expect((item?.iconPath as { id?: string } | undefined)?.id).toBe("sync~spin");

    harness.events.length = 0;
    harness.live?.set([
      { agentId: AGENT_A_ID, conversationId: "conversation-0003", streaming: false },
    ]);
    await settle(3);

    expect(harness.events.every((element) => element !== undefined)).toBe(true);
    expect(item?.description).not.toContain("Responding");
    expect(item?.description).not.toContain("unread");
  });

  it("opens a row through the shared command with the home it was read in", async () => {
    const harness = createHarness();

    await harness.load();

    const item = row(harness, "Conversation 0002");
    const command = item?.command;

    expect(command?.command).toBe(COMMAND_OPEN_CONVERSATION);
    expect(openArguments(item as EditorTreeItem)).toEqual({
      home: "/engine/home",
      agentId: AGENT_A_ID,
      conversationId: "conversation-0002",
      title: "Conversation 0002",
    });
  });

  it("renames a row and shows the title the engine read back", async () => {
    const harness = createHarness();

    await harness.load();
    editor.input = "Renamed conversation";

    await harness.press(COMMAND_RENAME_CONVERSATION, row(harness, "Conversation 0002"));

    expect(labels(harness)).toEqual([
      "Conversation 0003",
      "Renamed conversation",
      "Conversation 0001",
    ]);
    expect(
      harness.engine.calls.some(
        (call) =>
          call.capability === "conversation.update" &&
          (call.body["body"] as { summary?: string } | undefined)?.summary ===
            "Renamed conversation",
      ),
    ).toBe(true);

    await harness.navigation.refresh();
    await settle();

    expect(labels(harness)).toContain("Renamed conversation");
  });

  it("forks a row and re-reads the list the new conversation joins", async () => {
    const harness = createHarness({ forking: true });

    await harness.load();

    await harness.press(COMMAND_FORK_CONVERSATION, row(harness, "Conversation 0003"));

    expect(labels(harness)[0]).toBe("Fork of Conversation 0003");
    expect(harness.engine.calls.some((call) => call.capability === "conversation.fork")).toBe(true);
  });

  it("deletes a row, forgets its pin and reports it unavailable", async () => {
    const harness = createHarness();

    await harness.load();
    editor.warningAnswer = "Delete";

    await harness.press(COMMAND_DELETE_CONVERSATION, row(harness, "Conversation 0002"));

    expect(labels(harness)).toEqual(["Conversation 0003", "Conversation 0001"]);
    expect(harness.unavailable).toEqual([
      {
        scope: {
          home: "/engine/home",
          agentId: AGENT_A_ID,
          conversationId: "conversation-0002",
        },
        detail: "DELETED",
      },
    ]);
    expect(harness.engine.calls.some((call) => call.capability === "conversation.delete")).toBe(
      true,
    );
  });

  it("offers the typed retry of a delete whose hide the engine did not confirm", async () => {
    const harness = createHarness({ stubbornHide: true });

    await harness.load();
    editor.warningAnswer = "Delete";

    await harness.press(COMMAND_DELETE_CONVERSATION, row(harness, "Conversation 0002"));

    expect(editor.errors).toHaveLength(1);
    expect(editor.errors[0]?.items).toContain("Retry");
    expect(harness.unavailable).toHaveLength(0);
    expect(harness.engine.calls.some((call) => call.capability === "conversation.delete")).toBe(
      false,
    );
  });

  it("explains a dropped connection and keeps the rows it read", async () => {
    const harness = createHarness();

    await harness.load();
    await harness.dropConnection();

    const connection = notice(harness, "notice:connection");

    expect(labelOf(connection ?? ({} as EditorTreeItem))).toBe("Unavailable");
    expect(connection?.command?.command).toBe(COMMAND_RECONNECT);
    expect(harness.conversations()).toHaveLength(3);
  });

  it("opens an explicit editor group only when the row's menu asks for one", async () => {
    const harness = createHarness();

    await harness.load();
    editor.pickAnswer = { label: "Column 2", column: 2 };

    await harness.press(COMMAND_OPEN_CONVERSATION_IN_GROUP, row(harness, "Conversation 0002"));

    expect(editor.executions[0]?.id).toBe(COMMAND_OPEN_CONVERSATION);
    expect(editor.executions[0]?.args[0]).toMatchObject({
      home: "/engine/home",
      agentId: AGENT_A_ID,
      conversationId: "conversation-0002",
      column: 2,
    });

    editor.executions.length = 0;
    editor.pickAnswer = { label: "New column to the right", column: -2 };
    editor.activeColumn = 3;

    await harness.press(COMMAND_OPEN_CONVERSATION_IN_GROUP, row(harness, "Conversation 0001"));

    expect(editor.executions[0]?.id).toBe("workbench.action.newGroupRight");
    expect(editor.executions[1]?.id).toBe(COMMAND_OPEN_CONVERSATION);
    expect(editor.executions[1]?.args[0]).toMatchObject({ column: 3 });
  });

  it("names the primary conversation and only explains its write verbs", async () => {
    const harness = createHarness();

    harness.pins.setPinned({ home: "/engine/home", agentId: AGENT_A_ID }, "default", true);
    await harness.load();

    expect(labels(harness)[0]).toBe("Primary conversation");
    expect(harness.conversations()[0]?.tooltip).toContain("primary conversation");

    const primary = row(harness, "Primary conversation");

    await harness.press(COMMAND_RENAME_CONVERSATION, primary);

    expect(editor.input).toBeUndefined();
    expect(editor.info).toHaveLength(1);

    await harness.press(COMMAND_DELETE_CONVERSATION, primary);

    expect(editor.info).toHaveLength(2);
    expect(editor.warnings).toHaveLength(0);
    expect(
      harness.engine.calls.some(
        (call) =>
          call.capability === "conversation.delete" || call.capability === "conversation.update",
      ),
    ).toBe(false);
  });
});
