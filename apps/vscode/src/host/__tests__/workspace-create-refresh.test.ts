/**
 * The native conversation tree and a conversation the engine really created.
 *
 * What this file is for
 *   A create is a write: the engine answers with the row it made, and the list
 *   the tree draws was read before that row existed. This suite presses the
 *   real `haruyuki.newConversation` command over the real first-conversation
 *   entry and the real navigation, then reads the real tree provider. Nothing in
 *   the path is doubled except the editor and the engine's create capability,
 *   so the case answers one question: does the row the engine confirmed reach
 *   the tree without the reader toggling the view or reloading it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The editor side this file installs in place of `vscode`. */
const editor = vi.hoisted(() => {
  const state = {
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    provider: undefined as unknown,
    visibilityListeners: new Set<() => void>(),
    visible: true,
    reset(): void {
      state.handlers.clear();
      state.provider = undefined;
      state.visibilityListeners.clear();
      state.visible = true;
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
        dispose: (): void => {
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
          dispose: (): void => {
            if (editor.handlers.get(id) === handler) editor.handlers.delete(id);
          },
        };
      },
      async executeCommand(): Promise<undefined> {
        return undefined;
      },
    },
    window: {
      createTreeView(_id: string, options: { treeDataProvider: unknown }) {
        editor.provider = options.treeDataProvider;

        return {
          get visible(): boolean {
            return editor.visible;
          },
          onDidChangeVisibility(listener: () => void) {
            editor.visibilityListeners.add(listener);

            return {
              dispose: (): void => {
                editor.visibilityListeners.delete(listener);
              },
            };
          },
          dispose(): void {
            editor.visibilityListeners.clear();
          },
        };
      },
      async showInformationMessage(): Promise<undefined> {
        return undefined;
      },
      async showQuickPick(): Promise<undefined> {
        return undefined;
      },
    },
  };
});

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { COMMAND_NEW_CONVERSATION } from "../../shared/channels.js";
import { createConversationTree } from "../conversation-tree.js";
import { createWorkspaceAgentSelection } from "../workspace-agent-selection.js";
import { createWorkspaceConversationNavigation } from "../workspace-conversation-navigation.js";
import {
  createConversationRowReader,
  createWorkspaceConversationPins,
} from "../workspace-conversation-pins.js";
import { createWorkspaceCommands } from "../workspace-commands.js";
import { createWorkspaceFirstConversation } from "../workspace-first-conversation.js";
import {
  AGENT_A_ID,
  answered,
  conversationListReply,
  createEngine,
  createWorld,
  engineInstant,
  type FixtureConversationRow,
  type FixtureEngine,
} from "./support/workspace-fixtures.js";

/** The home every read in this suite belongs to. */
const HOME = "/engine/home";

/** The id the engine's create capability answers with. */
const CREATED_CONVERSATION_ID = "conversation-created";

/** Wait for the real async read chain to settle. */
async function settle(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1)
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
}

/**
 * An engine whose create capability really adds a row to the listing.
 *
 * The shared fixture models reads over a fixed world; this overlay adds the one
 * write this suite needs, using the engine's own event shape and the same
 * timestamp ladder the fixture uses.
 *
 * @param base the shared fixture engine
 * @returns the engine, with the rows it created visible to later listings
 */
function createCreatingEngine(base: FixtureEngine): FixtureEngine {
  const created: FixtureConversationRow[] = [];
  const intercepted: CommandCall[] = [];

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    if (call.capability === "conversation.create") {
      intercepted.push(call);

      const agentId = call.body["agent_id"];
      const at = engineInstant(5_000 + created.length);
      const row: FixtureConversationRow = {
        id: CREATED_CONVERSATION_ID,
        agent_id: typeof agentId === "string" ? agentId : AGENT_A_ID,
        summary: "Created conversation",
        created_at: at,
        updated_at: at,
        last_message_at: at,
      };

      created.push(row);

      return answered({ conversation: row });
    }

    if (call.capability === "conversation.list") {
      const reply = await base.invoke(call);

      if (!reply.ok || reply.completion !== "answered") return reply;

      const query = call.body["query"];
      const after =
        typeof query === "object" && query !== null
          ? (query as { after?: unknown }).after
          : undefined;

      if (after !== undefined && after !== null) return reply;

      const data = reply.data;
      const listed =
        typeof data === "object" && data !== null
          ? (data as { conversations?: unknown }).conversations
          : undefined;

      return conversationListReply([
        ...created,
        ...(Array.isArray(listed) ? (listed as FixtureConversationRow[]) : []),
      ]);
    }

    return base.invoke(call);
  };

  return {
    invoke,
    get calls() {
      return [...base.calls, ...intercepted];
    },
    world: base.world,
  };
}

/** The collaborators one case drives, all real except the editor and the write. */
interface Harness {
  readonly navigation: ReturnType<typeof createWorkspaceConversationNavigation>;
  readonly tree: ReturnType<typeof createConversationTree>;
  readonly engine: FixtureEngine;
  readonly opened: { readonly conversationId: string }[];
  /** The conversation ids the tree currently draws, in view order. */
  conversations(): string[];
  /** Press the command the palette registers. */
  newConversation(): Promise<unknown>;
  dispose(): void;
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

/**
 * Build the assembly the extension builds, narrowed to this one question.
 *
 * @returns the navigation, the real tree and the driver the case presses
 */
function createHarness(): Harness {
  const base = createEngine(createWorld(2));
  const engine = createCreatingEngine(base);
  const connection = { home: HOME, generation: 1, phase: "connected" };
  const connectionListeners = new Set<() => void>();

  const runtime = {
    connection: () => connection,
    async invoke(targetHome: string, call: CommandCall): Promise<CommandReply> {
      if (targetHome !== connection.home) return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

      return engine.invoke(call);
    },
    onConnectionChanged: (listener: () => void) => {
      connectionListeners.add(listener);

      return () => {
        connectionListeners.delete(listener);
      };
    },
  };

  const selection = createWorkspaceAgentSelection({
    source: runtime,
    initialAgentId: AGENT_A_ID,
  });
  const navigation = createWorkspaceConversationNavigation({
    runtime,
    searchReasonKey: "page.search.unavailable",
  });
  const pins = createWorkspaceConversationPins({ storage: pinStorage() });
  const read = createConversationRowReader({
    runtime,
    readPrimary: (_home, target) =>
      Promise.resolve({
        kind: "found" as const,
        row: { agentId: target.agentId, conversationId: target.conversationId, title: null },
      }),
  });
  const first = createWorkspaceFirstConversation({ selection, runtime });
  const opened: { conversationId: string }[] = [];

  const tree = createConversationTree({
    navigation,
    selection,
    pins,
    read,
    connection: runtime.connection,
  });

  const panel = {
    open(): void {
      // This suite asks only about the tree, not about the document.
    },
    openInstance(_pageId: unknown, params: Readonly<Record<string, unknown>>): void {
      const conversationId = params["conversationId"];

      opened.push({ conversationId: typeof conversationId === "string" ? conversationId : "" });
    },
    activeConversation: () => undefined,
  };

  const commands = createWorkspaceCommands({
    locale: "en",
    panel: () => panel,
    connection: runtime.connection,
    conversations: {
      async create() {
        const result = await first.prepare();

        if (result.status === "needs-setup") return { kind: "handled" };

        if (result.status === "ready") {
          const { scope, agentId, conversationId } = result.conversation.target;

          return {
            kind: "created" as const,
            target: { home: scope.home, agentId, conversationId },
          };
        }

        return {
          kind: "unavailable" as const,
          reason: { code: result.code, reasonKey: "page.workspace.createFailed" },
        };
      },
      async reconnect() {
        return { kind: "connected" as const };
      },
      // The shell refreshes the scope's list only after the engine confirmed a
      // conversation; this is the wiring the production composition root supplies.
      async created() {
        await navigation.refresh();
      },
    },
  });

  return {
    navigation,
    tree,
    engine,
    opened,
    conversations(): string[] {
      const provider = editor.provider as
        { getChildren(element?: unknown): { id?: string }[] } | undefined;

      if (provider === undefined) return [];

      return (provider.getChildren() ?? []).flatMap((item) => {
        const id = item.id;

        if (typeof id !== "string" || !id.startsWith("conversation:")) return [];

        const parsed: unknown = JSON.parse(id.slice("conversation:".length));

        return Array.isArray(parsed) && typeof parsed[2] === "string" ? [parsed[2]] : [];
      });
    },
    async newConversation() {
      const handler = editor.handlers.get(COMMAND_NEW_CONVERSATION);

      if (handler === undefined) throw new Error("the command was not registered");

      return await handler();
    },
    dispose(): void {
      commands.disposables.forEach((disposable) => disposable.dispose());
      tree.disposables.forEach((disposable) => disposable.dispose());
      pins.dispose();
      navigation.dispose();
      selection.dispose();
    },
  };
}

beforeEach(() => {
  editor.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a conversation the engine created", () => {
  it("reaches the native tree without the reader toggling the view", async () => {
    const harness = createHarness();

    // The tree is built before the scope is entered, as the extension builds it.
    await harness.navigation.enter({ home: HOME, agentId: AGENT_A_ID });
    await settle();

    const before = harness.conversations();

    expect(before.length).toBeGreaterThan(0);
    expect(before).not.toContain(CREATED_CONVERSATION_ID);

    const outcome = await harness.newConversation();

    expect(outcome).toEqual({
      kind: "opened",
      target: expect.objectContaining({ conversationId: CREATED_CONVERSATION_ID }),
    });
    expect(harness.engine.calls.some((call) => call.capability === "conversation.create")).toBe(
      true,
    );
    expect(harness.opened).toEqual([{ conversationId: CREATED_CONVERSATION_ID }]);

    // No visibility toggle and no reload: the confirmed row is already drawn.
    expect(harness.conversations()).toContain(CREATED_CONVERSATION_ID);

    harness.dispose();
  });
});
