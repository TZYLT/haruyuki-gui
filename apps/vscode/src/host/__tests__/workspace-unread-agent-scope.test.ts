/**
 * The VS Code tree's unread, end to end through the production chain:
 *
 *   real session store -> view.nav value -> real workspace status source
 *   -> its live rows -> real conversation tree row description.
 *
 * The store, the source and the tree are the shipped modules; only the child
 * pipe and the editor API are fakes. The claim is the one the shell can reach:
 * two agents' same-named primary conversation must not share a badge, and the
 * live row must be filed under the owner the row names.
 */
import { describe, expect, it, vi } from "vitest";

const vscode = vi.hoisted(() => {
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

  class EventEmitter<T> {
    readonly listeners = new Set<(value: T) => void>();
    readonly event = (listener: (value: T) => void) => {
      this.listeners.add(listener);

      return () => {
        this.listeners.delete(listener);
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
    EventEmitter,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class {
      constructor(readonly id: string) {}
    },
    commands: { registerCommand: () => ({ dispose: () => undefined }) },
    window: {
      createTreeView: () => ({
        visible: true,
        onDidChangeVisibility: () => ({ dispose: () => undefined }),
        dispose: () => undefined,
      }),
    },
    env: { language: "en" },
  };
});

vi.mock("vscode", () => vscode);

import type { MergerChange } from "@haruyuki/core";
import { createSessionStore } from "@haruyuki/core";
import type { SelectResult } from "@haruyuki/protocol";
import {
  createWorkspaceStatusSource,
  type WorkspaceFrameRuntime,
} from "../workspace-status-source.js";
import { createConversationTree, type ConversationLiveSource } from "../conversation-tree.js";

const HOME = "C:/home";
const A = "agent-a";
const B = "agent-b";
const DEFAULT_ID = "default";
const NOW = Date.parse("2026-01-01T00:00:10.000Z");

let at = 0;

function opened(conversationId: string, agentId: string, runId: string): MergerChange {
  at += 1;

  return {
    kind: "message.delta",
    conversationId,
    at,
    subagentId: null,
    messageId: `m-${runId}`,
    runId,
    runSeq: 1,
    text: "hello",
    parts: [],
    first: true,
    authorAgentId: agentId,
    runtimeAgentId: agentId,
  } as MergerChange;
}

function stopped(conversationId: string, agentId: string, runId: string): MergerChange {
  at += 1;

  return {
    kind: "turn.stopped",
    conversationId,
    at,
    subagentId: null,
    runId,
    turnId: null,
    stopReason: "end_turn",
    authorAgentId: agentId,
    runtimeAgentId: agentId,
  } as MergerChange;
}

function closeTurn(
  store: ReturnType<typeof createSessionStore>,
  conversationId: string,
  agentId: string,
  runId: string,
): void {
  store.ingest(opened(conversationId, agentId, runId));
  store.ingest(stopped(conversationId, agentId, runId));
}

/** Fetch one agent's listing page, as the shell does when the selection moves. */
function list(store: ReturnType<typeof createSessionStore>, agentId: string): void {
  store.ingestConversations(
    [{ id: DEFAULT_ID, agent_id: agentId, last_message_at: "2026-01-01T00:00:00.000Z" }],
    { hasMore: false },
  );
}

function navValue(store: ReturnType<typeof createSessionStore>, agentId: string): unknown {
  const result = store.select({
    instanceId: `nav-${agentId}`,
    selector: "view.nav",
    params: { agentId, pinned: [], hasMore: false },
  }) as SelectResult;

  return result.value;
}

/** The child pipe: records requests, delivers whatever the test chooses. */
function pipe() {
  const sent: { selector: string; instanceId: string; params: Record<string, unknown> }[] = [];
  let listener:
    | ((frame: unknown, connection: { home: string; generation: number; phase: string }) => void)
    | null = null;

  const runtime: WorkspaceFrameRuntime = {
    sessionRequest: (_home, payload) => {
      const parsed = JSON.parse(payload) as {
        t?: string;
        body?: { selector?: string; instanceId?: string; params?: unknown };
      };

      if (parsed.t === "session.subscribe") {
        sent.push({
          selector: String(parsed.body?.selector ?? ""),
          instanceId: String(parsed.body?.instanceId ?? ""),
          params: (parsed.body?.params ?? {}) as Record<string, unknown>,
        });
      }

      return true;
    },
    onFrame: (next) => {
      listener = next as typeof listener;

      return () => {
        listener = null;
      };
    },
  };

  const connection = { home: HOME, generation: 1, phase: "connected" };

  return {
    runtime,
    instanceFor(selector: string): string {
      return [...sent].reverse().find((entry) => entry.selector === selector)?.instanceId ?? "";
    },
    deliver(selector: string, value: unknown): void {
      listener?.(
        {
          kind: "frame",
          channel: "control",
          payload: JSON.stringify({
            t: "session.view",
            body: {
              instanceId: this.instanceFor(selector),
              selector,
              params: {},
              epoch: 1,
              revision: 1,
              value,
            },
          }),
        },
        connection,
      );
    },
  };
}

function selection(agentId: string) {
  const listeners = new Set<() => void>();
  let current = agentId;

  return {
    set(next: string): void {
      current = next;

      for (const listener of [...listeners]) listener();
    },
    snapshot: () => ({ scope: { agentId: current } }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Only what the tree reads: state, subscribe, two page verbs. */
function navigation(agentId: string) {
  const listeners = new Set<() => void>();
  const row = (agent: string) => ({
    agentId: agent,
    conversationId: DEFAULT_ID,
    title: null as string | null,
  });
  const state = {
    scope: { home: HOME, agentId },
    generation: 1,
    status: "ready" as const,
    rows: [row(agentId)],
    next: null,
    hasMore: false,
    searchRequired: false,
    searchReasonKey: null,
    error: null,
  };

  return {
    setAgent(next: string): void {
      state.scope = { home: HOME, agentId: next };
      state.rows = [row(next)];

      for (const listener of [...listeners]) listener();
    },
    state: () => ({ ...state, rows: [...state.rows] }),
    subscribe: (listener: (value: unknown) => void) => {
      listeners.add(listener as () => void);

      return () => {
        listeners.delete(listener as () => void);
      };
    },
    refresh: async () => ({ kind: "loaded" as const, added: 1 }),
    loadMore: async () => ({ kind: "exhausted" as const }),
    enter: async () => ({ kind: "loaded" as const, added: 1 }),
    setScope: () => true,
    dispose: () => undefined,
  };
}

function treeFor(
  agent: string,
  live: ConversationLiveSource,
  select: ReturnType<typeof selection>,
) {
  const nav = navigation(agent);

  const tree = createConversationTree({
    // The fake answers only the members the tree reads; the cast lets it stand
    // in for the navigation store without restating its whole surface.
    navigation: nav as unknown as Parameters<typeof createConversationTree>[0]["navigation"],
    selection: select,
    pins: {
      ids: () => [] as readonly string[],
      subscribe: () => () => undefined,
      isPinned: () => false,
      pin: () => false,
      unpin: () => false,
      toggle: () => false,
      forget: () => undefined,
      state: () => ({ home: HOME, agentId: null, ids: [] }),
      ready: Promise.resolve(),
    } as unknown as Parameters<typeof createConversationTree>[0]["pins"],
    read: async () => ({ kind: "missing" as const, reason: "not read" }),
    connection: () => ({ home: HOME, generation: 1, phase: "connected" }),
    live,
    locale: "en",
    now: () => NOW,
  });

  return Object.assign(tree, { nav });
}

function descriptionOf(tree: ReturnType<typeof treeFor>): string | undefined {
  const items = tree.provider.getChildren() as {
    id?: string;
    description?: string;
  }[];

  return items.find((item) => String(item.id).includes(DEFAULT_ID))?.description;
}

describe("the tree's unread through the production chain", () => {
  it("shows each agent's own count on its own default row", () => {
    const store = createSessionStore();

    store.ingestAgents([
      { id: A, name: "Agent A" },
      { id: B, name: "Agent B" },
    ]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, A, "a-1");
    closeTurn(store, DEFAULT_ID, A, "a-2");

    const child = pipe();
    const source = createWorkspaceStatusSource({ runtime: child.runtime });
    const selectA = selection(A);
    const treeA = treeFor(A, source.live, selectA);

    source.read({ scope: { home: HOME, agentId: A, conversationId: null }, generation: 1 });
    child.deliver("view.nav", navValue(store, A));

    expect(descriptionOf(treeA)).toBe("2 unread");

    // The reader switches to Agent B, whose primary conversation is also
    // `default` and whose own turn closes while nothing is on screen.
    list(store, B);
    closeTurn(store, DEFAULT_ID, B, "b-1");

    const selectB = selection(B);
    const treeB = treeFor(B, source.live, selectB);

    source.read({ scope: { home: HOME, agentId: B, conversationId: null }, generation: 1 });
    child.deliver("view.nav", navValue(store, B));
    selectB.set(B);
    treeB.nav.setAgent(B);

    // B's row draws B's one close, not A's two on top of it.
    expect(descriptionOf(treeB)).toBe("1 unread");

    // And the source filed the row under the owner it names.
    const live = source.live.rows().find((row) => row.conversationId === DEFAULT_ID);

    expect(live?.agentId).toBe(B);
    expect(live?.unread).toBe(1);

    // The reader comes back to Agent A on the same home: the source re-reads
    // A's page and the tree draws A's own two, not B's one beside it.
    list(store, A);
    source.read({ scope: { home: HOME, agentId: A, conversationId: null }, generation: 2 });
    child.deliver("view.nav", navValue(store, A));
    selectA.set(A);
    treeA.nav.setAgent(A);

    expect(descriptionOf(treeA)).toBe("2 unread");
  });

  it("does not draw a row whose stated owner is another agent", () => {
    const child = pipe();
    const source = createWorkspaceStatusSource({ runtime: child.runtime });
    const select = selection(A);
    const tree = treeFor(A, source.live, select);

    source.read({ scope: { home: HOME, agentId: A, conversationId: null }, generation: 1 });
    child.deliver("view.nav", {
      rows: [
        {
          conversationId: DEFAULT_ID,
          agentId: B,
          badge: 5,
          unread: 5,
          streaming: false,
        },
      ],
      hasMore: false,
    });

    // The tree is Agent A's, and the row says it belongs to B: no mark is drawn
    // under A. The owner on the wire is what makes that possible.
    expect(descriptionOf(tree)).toBeUndefined();
  });
});
