/**
 * @vitest-environment jsdom
 *
 * The settings family a conversation document is answered on.
 *
 * These cases mount the composition against a conversation-link double and a
 * settings-backend double: a write is one text request to the child and one
 * correlated answer back, so the assertions are about which pair and generation
 * the request was fenced with and which reading the document heard. No real
 * webview and no engine are involved.
 */

import { describe, expect, it, vi } from "vitest";

import type { PanelLink } from "../panel.js";
import type { ShellLog } from "../log.js";
import type { SettingsPanelMessage } from "../../shared/settings-panel.js";
import {
  conversationSettingsScope,
  withConversationSettings,
} from "../conversation-settings-link.js";
import { canonicalHomeKey } from "../settings-first-tier.js";
import type { SettingsOriginPane } from "../settings-origin.js";
import type { SettingsPanelDeps } from "../settings-panel.js";

/** The pair the panel host resolved for this document. */
const PAIR = { agentId: "agent-a", conversationId: "conv-a" } as const;

/** The sentence the host uses for a request stamped with a context it no longer has. */
const STALE = "This settings page is showing an older connection. Read it again.";

const logLines: string[] = [];

const log: ShellLog = {
  write: (line: string) => logLines.push(line),
  event: (code: string) => logLines.push(code),
  failure: (code: string) => logLines.push(code),
  show: () => undefined,
  droppedLines: 0,
};

/** Every action answer the settings link posted into the document, in order. */
function actionAnswers(h: Harness): unknown[] {
  return h.posted.filter((message) => {
    const kind = (message as { readonly kind?: unknown }).kind;

    return kind === "settings.action.result" || kind === "settings.action.failed";
  });
}

/** Wait for the link's promise chain to settle one answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** One document double: what the page received and what the page sent. */
interface Harness {
  /** The composed link the panel host would install. */
  readonly link: PanelLink;
  /** The injected record the link reads its engine port and home verbs from. */
  readonly deps: SettingsPanelDeps;
  /** Payloads the settings link forwarded to the child. */
  readonly requests: string[];
  /** Messages the settings link posted back into the document. */
  readonly posted: unknown[];
  /** Messages the conversation link received instead. */
  readonly pageMessages: unknown[];
  /** How many times the conversation link was disposed. */
  readonly disposed: number;
  /** Deliver one child answer to the link, as the frame filter would. */
  reply(message: SettingsPanelMessage): void;
}

/**
 * Build one composed link over doubles.
 *
 * @param options the context and readiness the host would report
 * @returns the link and the doubles it wrote through
 */
function harness(
  options: {
    readonly scope?: typeof PAIR | null;
    readonly generation?: number;
    readonly ready?: boolean;
  } = {},
): Harness {
  const posted: unknown[] = [];
  const requests: string[] = [];
  const pageMessages: unknown[] = [];
  const state = {
    listener: null as ((message: SettingsPanelMessage) => void) | null,
    disposed: 0,
  };

  const deps: SettingsPanelDeps = {
    actions: {
      inspectHomes: async () => {
        throw new Error("not read by these cases");
      },
      selectHome: async () => {
        throw new Error("not read by these cases");
      },
    },
    settings: {
      request: (payload: string) => {
        requests.push(payload);

        return true;
      },
      onReply: (listener: (message: SettingsPanelMessage) => void) => {
        state.listener = listener;

        return () => {
          state.listener = null;
        };
      },
      ready: async () => options.ready ?? true,
      context: () => ({
        scope: options.scope === undefined ? PAIR : options.scope,
        generation: options.generation ?? 4,
      }),
      openComposer: () => undefined,
    },
    log,
  };

  const conversation: PanelLink = {
    receive: (raw: unknown) => pageMessages.push(raw),
    dispose: () => {
      state.disposed += 1;
    },
  };
  const concrete = {
    webview: {
      postMessage: (message: unknown) => posted.push(message),
    },
  } as never;

  return {
    link: withConversationSettings(conversation, deps, concrete),
    deps,
    requests,
    posted,
    pageMessages,
    get disposed() {
      return state.disposed;
    },
    reply: (message: SettingsPanelMessage) => state.listener?.(message),
  };
}

describe("the conversation document's settings family", () => {
  it("answers a context read with the host's pair and generation", async () => {
    const h = harness();

    h.link.receive({ kind: "settings.context.read", requestId: "ctx-1" });
    await until(() => h.posted.length > 0);

    expect(h.posted).toEqual([
      {
        kind: "settings.context",
        requestId: "ctx-1",
        scope: PAIR,
        generation: 4,
      },
    ]);
    expect(h.pageMessages).toEqual([]);
  });

  it("hands a page's own message to the conversation link unchanged", () => {
    const h = harness();
    const message = { kind: "panel.command", callId: "call-1", path: "cd" };

    h.link.receive(message);

    expect(h.pageMessages).toEqual([message]);
    expect(h.posted).toEqual([]);
  });

  it("forwards a bound working-directory write and answers with the engine's reading", async () => {
    const h = harness();
    const reading = {
      scope: PAIR,
      generation: 4,
      permissionMode: null,
      rules: { state: "none" },
      cwd: "C:/working dir",
      cwdRevision: 7,
      toolsets: { state: "absent" },
      toolsetPreference: null,
    };

    h.link.receive({
      kind: "settings.action",
      requestId: "act-1",
      action: "writeCwd",
      params: { scope: PAIR, generation: 4, cwd: "C:/working dir" },
    });
    await until(() => h.requests.length === 1);

    // The path keeps its spaces: the write is one string, not a divided line.
    expect(JSON.parse(h.requests[0] ?? "{}")).toMatchObject({
      kind: "settings.action",
      requestId: "act-1",
      action: "writeCwd",
      params: { scope: PAIR, generation: 4, cwd: "C:/working dir" },
    });

    h.reply({
      kind: "settings.action.result",
      requestId: "act-1",
      value: { ok: true, value: reading },
    });
    await until(() => actionAnswers(h).length === 1);

    // The link also restates the live context before running the action, so the
    // document can correct a generation it read earlier.
    expect(h.posted[0]).toEqual({
      kind: "settings.context",
      requestId: "act-1-context",
      scope: PAIR,
      generation: 4,
    });
    // The value the document hears is the engine's confirmed reading, not the
    // directory the page typed: that is the read-back the command reports.
    expect(actionAnswers(h)).toEqual([
      { kind: "settings.action.result", requestId: "act-1", value: { ok: true, value: reading } },
    ]);
  });

  it.each([
    [
      "another conversation",
      { scope: { agentId: "agent-a", conversationId: "conv-b" }, generation: 4 },
    ],
    ["an older generation", { scope: PAIR, generation: 3 }],
  ])("refuses a write stamped with %s without sending it", async (_case, stamp) => {
    const h = harness();

    h.link.receive({
      kind: "settings.action",
      requestId: "act-stale",
      action: "writeCwd",
      params: { ...stamp, cwd: "C:/elsewhere" },
    });
    await until(() => actionAnswers(h).length > 0);

    expect(h.requests).toEqual([]);
    expect(actionAnswers(h)).toEqual([
      { kind: "settings.action.failed", requestId: "act-stale", message: STALE },
    ]);
  });

  it("refuses a write before the engine is ready instead of reporting one", async () => {
    const h = harness({ ready: false });

    h.link.receive({
      kind: "settings.action",
      requestId: "act-early",
      action: "writeCwd",
      params: { scope: PAIR, generation: 4, cwd: "C:/working dir" },
    });
    await until(() => h.posted.length > 0);

    expect(h.requests).toEqual([]);
    expect(h.posted[0]).toMatchObject({
      kind: "settings.action.failed",
      requestId: "act-early",
    });
  });

  it("states the live context a caller should fence a write with", () => {
    const h = harness({ generation: 9 });

    expect(conversationSettingsScope(h.deps)).toEqual({ scope: PAIR, generation: 9 });
  });

  it("releases both answer paths together", () => {
    const h = harness();

    h.link.dispose();
    h.link.dispose();
    h.link.receive({ kind: "settings.context.read", requestId: "ctx-late" });

    expect(h.posted).toEqual([]);
    expect(h.disposed).toBe(1);
  });
});

/**
 * The pane one conversation document belongs to.
 *
 * A restored window and two open tabs are one problem seen twice: the
 * window-level pair names whichever conversation settled first, while the
 * document in front is another pane. The settings family is composed per
 * document, so these cases build two documents over one shared window cell --
 * what the controller really wires -- and check that each answers its own pane.
 */
const PANE_HOME = "C:/Engine/Home";
/** The canonical form the live connection reports for the same directory. */
const LIVE_HOME = canonicalHomeKey(PANE_HOME);
const WINDOW_PAIR = { agentId: "agent-window", conversationId: "default" } as const;
const PANE_A = { home: PANE_HOME, agentId: "agent-a", conversationId: "conv-a" } as const;
const PANE_B = { home: PANE_HOME, agentId: "agent-b", conversationId: "conv-b" } as const;

/** One composed document and the answers it received. */
interface PaneDocument {
  /** The composed link the panel host would install for this document. */
  readonly link: PanelLink;
  /** Messages this document received. */
  readonly posted: unknown[];
}

/** The window-level cell every document of one window shares. */
interface WindowCell {
  /** The record the controller builds once and hands to every document. */
  readonly deps: SettingsPanelDeps;
  /** Payloads forwarded to the child, in order. */
  readonly requests: string[];
  /** Panes a document asked the window to follow before an action. */
  readonly follows: SettingsOriginPane[];
  /** Move the live connection the host reports. */
  move(next: {
    readonly home?: string;
    readonly generation?: number;
    readonly phase?: string;
  }): void;
  /** Run every registered context listener, as a real push would. */
  notify(): void;
}

/**
 * Build the one deps record every document of a window shares.
 *
 * The window-level context deliberately names another pair: that is the state a
 * restored non-default conversation or a second tab leaves behind.
 *
 * @returns the cell, its deps record and the two ledgers
 */
function windowCell(): WindowCell {
  let live = { home: LIVE_HOME, generation: 4, phase: "connected" };
  const listeners = new Set<() => void>();
  const requests: string[] = [];
  const follows: SettingsOriginPane[] = [];
  const settings = {
    request: (payload: string) => {
      requests.push(payload);

      return true;
    },
    onReply: () => () => undefined,
    ready: async () => true,
    context: () => ({ scope: WINDOW_PAIR, generation: live.generation }),
    compactionScope: () =>
      live.phase === "connected" ? { home: live.home, generation: live.generation } : null,
    onContextChange: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    openComposer: () => undefined,
    followPane: (pane: SettingsOriginPane) => {
      follows.push(pane);
    },
  };
  const deps: SettingsPanelDeps = {
    actions: {
      inspectHomes: async () => {
        throw new Error("not read by these cases");
      },
      selectHome: async () => {
        throw new Error("not read by these cases");
      },
    },
    settings,
    log,
  };

  return {
    deps,
    requests,
    follows,
    move(next) {
      live = { ...live, ...next };
    },
    notify() {
      for (const listener of [...listeners]) listener();
    },
  };
}

/**
 * Compose one conversation document's settings family.
 *
 * @param cell the window cell its deps come from
 * @param pane the pane its panel was opened on, or `null` when it follows the window
 * @returns the document's link and its own inbox
 */
function documentOn(cell: WindowCell, pane: SettingsOriginPane | null): PaneDocument {
  const posted: unknown[] = [];
  const conversation: PanelLink = { receive: () => undefined, dispose: () => undefined };
  const concrete = {
    webview: { postMessage: (message: unknown) => posted.push(message) },
  } as never;

  return {
    link: withConversationSettings(conversation, cell.deps, concrete, undefined, pane),
    posted,
  };
}

/**
 * Ask one document for its context and answer the message it posted.
 *
 * @param document the composed document
 * @param requestId the id this read carries
 * @returns the context message it answered
 */
async function contextOf(
  document: PaneDocument,
  requestId: string,
): Promise<Record<string, unknown>> {
  document.link.receive({ kind: "settings.context.read", requestId });

  await until(() =>
    document.posted.some(
      (message) => (message as { readonly requestId?: unknown }).requestId === requestId,
    ),
  );

  return document.posted.find(
    (message) => (message as { readonly requestId?: unknown }).requestId === requestId,
  ) as Record<string, unknown>;
}

describe("the pane a conversation document answers for", () => {
  it("answers a restored non-default conversation with its own pair", async () => {
    const cell = windowCell();
    const restored = documentOn(cell, PANE_A);

    const message = await contextOf(restored, "ctx-restored");

    // The window cell still names another pair; the restored document is the
    // pane the reader had in front, and that is what `/cd` must be fenced with.
    expect(message).toMatchObject({
      kind: "settings.context",
      scope: { agentId: "agent-a", conversationId: "conv-a" },
      generation: 4,
    });
  });

  it("keeps two open conversations on their own panes when the reader switches back", async () => {
    const cell = windowCell();
    const first = documentOn(cell, PANE_A);
    const second = documentOn(cell, PANE_B);

    expect((await contextOf(first, "ctx-a")).scope).toEqual({
      agentId: "agent-a",
      conversationId: "conv-a",
    });
    expect((await contextOf(second, "ctx-b")).scope).toEqual({
      agentId: "agent-b",
      conversationId: "conv-b",
    });

    // Switching back to the first tab: its document asked once, at mount, and
    // the answer must not have been replaced by the second pane's pair.
    expect((await contextOf(first, "ctx-a-again")).scope).toEqual({
      agentId: "agent-a",
      conversationId: "conv-a",
    });
  });

  it("leaves a document that follows the window on the window's pair", async () => {
    const cell = windowCell();
    const follower = documentOn(cell, null);

    expect((await contextOf(follower, "ctx-window")).scope).toEqual(WINDOW_PAIR);
  });

  it("answers a pane captured before the persisted home was read", async () => {
    const cell = windowCell();
    const early = documentOn(cell, { agentId: "agent-a", conversationId: "conv-a" });

    expect((await contextOf(early, "ctx-early")).scope).toEqual({
      agentId: "agent-a",
      conversationId: "conv-a",
    });
  });

  it("refuses a pane left over from another home", async () => {
    const cell = windowCell();
    const old = documentOn(cell, PANE_A);

    cell.move({ home: canonicalHomeKey("C:/engine/other") });

    expect((await contextOf(old, "ctx-old-home")).scope).toBeNull();
  });

  it("answers nothing while the engine is away and the pane again when it returns", async () => {
    const cell = windowCell();
    const document = documentOn(cell, PANE_A);

    cell.move({ phase: "starting" });
    expect((await contextOf(document, "ctx-away")).scope).toBeNull();

    cell.move({ phase: "connected" });
    expect((await contextOf(document, "ctx-back")).scope).toEqual({
      agentId: "agent-a",
      conversationId: "conv-a",
    });
  });

  it("refuses a pane captured after a generation the connection no longer serves", async () => {
    const cell = windowCell();
    const document = documentOn(cell, PANE_A);

    // A result stamped by an older activation must not answer for the pane.
    cell.move({ generation: 3 });

    expect((await contextOf(document, "ctx-late")).scope).toBeNull();
  });

  it("forwards a directory write stamped with the document's own pane", async () => {
    const cell = windowCell();
    const document = documentOn(cell, PANE_A);

    document.link.receive({
      kind: "settings.action",
      requestId: "act-cd",
      action: "writeCwd",
      params: {
        scope: { agentId: "agent-a", conversationId: "conv-a" },
        generation: 4,
        cwd: "C:/working dir",
      },
    });
    await until(() => cell.requests.length > 0);

    // The window's own pair is another conversation; the write must still go,
    // fenced with the pane this document draws and pinned before the request.
    expect(cell.requests).toHaveLength(1);
    expect(cell.follows).toEqual([PANE_A]);
    expect(JSON.parse(cell.requests[0] ?? "{}")).toMatchObject({
      kind: "settings.action",
      action: "writeCwd",
      params: {
        scope: { agentId: "agent-a", conversationId: "conv-a" },
        generation: 4,
        cwd: "C:/working dir",
      },
    });
  });

  it("refuses a write stamped with another pane without following that pane", async () => {
    const cell = windowCell();
    const document = documentOn(cell, PANE_A);

    document.link.receive({
      kind: "settings.action",
      requestId: "act-other",
      action: "writeCwd",
      params: {
        scope: { agentId: "agent-b", conversationId: "conv-b" },
        generation: 4,
        cwd: "C:/elsewhere",
      },
    });
    await until(() => document.posted.length > 0);

    expect(cell.requests).toEqual([]);
    // The document's own pane is the only pair it may move the window to.
    expect(cell.follows).toEqual([PANE_A]);
    expect(document.posted.at(-1)).toMatchObject({
      kind: "settings.action.failed",
      requestId: "act-other",
    });
  });

  it("pushes this document's own context, not the window's other pair", async () => {
    const cell = windowCell();
    const document = documentOn(cell, PANE_A);

    await contextOf(document, "ctx-mount");
    const settled = document.posted.length;

    // A push says what this document draws, never the pair the window settled
    // on for its own conversation.
    cell.notify();
    await until(() => document.posted.length > settled);
    expect(document.posted.at(-1)).toMatchObject({
      kind: "settings.context",
      scope: { agentId: "agent-a", conversationId: "conv-a" },
      generation: 4,
    });

    cell.move({ generation: 5 });
    cell.notify();
    await until(
      () => (document.posted.at(-1) as { readonly generation?: unknown } | null)?.generation === 5,
    );

    expect(document.posted.at(-1)).toMatchObject({
      kind: "settings.context",
      scope: { agentId: "agent-a", conversationId: "conv-a" },
      generation: 5,
    });
  });
});
