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
