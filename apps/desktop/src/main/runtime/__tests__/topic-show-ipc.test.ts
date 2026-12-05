/**
 * The main process's renderer route for one topic preview.
 *
 * Four layers are pinned here, each at the seam it owns: an untrusted payload
 * becomes a request or a refusal; a presented claim is re-resolved to the pair
 * the pane was verified for; a settled action becomes a reading or one
 * classified failure; and an answer that outlived its claim becomes `stale`
 * instead of being delivered. The action is a fake, so no Electron process, no
 * engine and no command layer is involved.
 *
 * Two facts get their own tests because a reader cannot check them by eye:
 *
 * - The pair the action receives is the verified claim's, never a field the page
 *   stated. A preview can rebuild another conversation's transcript otherwise.
 * - The reading is forwarded as the same object the data plane answered. Its
 *   marker number, its byte counts and its truncation flag are the numbers the
 *   list beside it draws, so a route that re-derived any of them could disagree
 *   with the row the reader clicked.
 */

import { describe, expect, it, vi } from "vitest";

import {
  TOPIC_LIST_IPC_CHANNEL,
  createTopicListRoute,
  type TopicAction,
  type TopicIpcDeps,
  type TopicListActionOutcome,
  type TopicListActionRequest,
  type TopicListIpcReply,
} from "../topic-ipc.js";
import {
  TOPIC_SHOW_IPC_CHANNEL,
  createTopicShowRoute,
  readTopicShowRequest,
  registerTopicShowIpc,
  type TopicShowAction,
  type TopicShowActionOutcome,
  type TopicShowActionRequest,
  type TopicExportIpcReply,
  type TopicShowIpcDeps,
  type TopicShowIpcReply,
} from "../topic-show-ipc.js";
import type { TopicExporter } from "../topic-export.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** One claim a pane presents. */
const CLAIM = {
  token: "claim-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
} as const;

/**
 * One rebuilt preview, as the data plane assembles it.
 *
 * The marker number is the conversation's write-order number, and the byte
 * counts are measured over the two texts; the route must carry all of them
 * unchanged.
 */
const SHOW_READING = {
  target: {
    conversationId: PANE.conversationId,
    markerId: "marker-3",
    markerNumber: 3,
    title: "Setup",
    createdBy: "user",
    createdAt: "2026-12-01T09:00:00.000Z",
    anchorMessageId: "message-2",
    evicted: false,
    previousAnchorMessageId: null,
    previousCreatedBy: null,
  },
  header: "## Setup",
  body: "1. user: start the build",
  text: "## Setup\n\n1. user: start the build",
  completeText: "## Setup\n\n1. user: start the build\n2. assistant: done",
  messageCount: 2,
  shownMessageCount: 1,
  omittedMessageCount: 1,
  chars: 33,
  bytes: 33,
  completeChars: 66,
  completeBytes: 66,
  budgetBytes: 8000,
  truncated: true,
} as const;

/**
 * One context list reading, with the markers a surface draws `#n` from.
 *
 * Used by the passthrough test below: the list route beside the preview is what
 * paints a marker row, and the engine's write-order numbers must survive the
 * route layer intact.
 */
const LIST_MARKERS_READING = {
  mode: "context",
  conversationId: PANE.conversationId,
  contextMessageCount: 4,
  markers: [
    {
      number: 1,
      id: "marker-1",
      title: "Start",
      createdBy: "user",
      anchorMessageId: "message-2",
      anchorIndex: 2,
      createdAt: "2026-11-20T09:00:00.000Z",
    },
    {
      number: 2,
      id: "marker-2",
      title: "Next",
      createdBy: "agent",
      anchorMessageId: null,
      anchorIndex: null,
      createdAt: "2026-11-21T10:00:00.000Z",
    },
  ],
} as const;

/** One page payload for the preview route, with the fields a test wants changed. */
function showPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId: PANE.conversationId,
    selector: "#3",
    claim: { ...CLAIM },
    ...overrides,
  };
}

/** What one harness holds. */
interface Harness {
  readonly deps: TopicShowIpcDeps;
  readonly showCalls: readonly TopicShowActionRequest[];
  readonly show: ReturnType<typeof vi.fn>;
  readonly exportCalls: readonly unknown[];
  send(body: unknown, event?: unknown): Promise<TopicShowIpcReply | TopicExportIpcReply>;
}

/**
 * Build the preview route over fakes.
 *
 * `binding` is the pair the claim registry answers with; `duringShow` replaces
 * it while the fake action is running, which is how a pane move is staged
 * without a timer.
 */
function harnessOf(
  options: {
    readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly showOutcome?: TopicShowActionOutcome;
    readonly duringShow?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly duringExport?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly senderKey?: string | null;
    readonly throwOnShow?: boolean;
    readonly ipc?: TopicShowIpcDeps["ipc"];
    readonly exporter?: TopicExporter;
  } = {},
): Harness {
  const showCalls: TopicShowActionRequest[] = [];
  let binding: { readonly agentId: string; readonly conversationId: string } | null =
    options.binding === undefined ? PANE : options.binding;

  const show = vi.fn(async (request: TopicShowActionRequest): Promise<TopicShowActionOutcome> => {
    showCalls.push(request);

    if (options.duringShow !== undefined) binding = options.duringShow;

    if (options.throwOnShow === true) throw new Error("the action is broken");

    return options.showOutcome ?? { ok: true, value: SHOW_READING };
  });

  const action: TopicShowAction = { show };
  const exportCalls: unknown[] = [];
  const exporter: TopicExporter | undefined =
    options.exporter === undefined
      ? undefined
      : async (request) => {
          exportCalls.push(request);

          if (options.duringExport !== undefined) binding = options.duringExport;

          return options.exporter?.(request) ?? { ok: false, code: "cancelled", detail: "none" };
        };

  const deps: TopicShowIpcDeps = {
    ipc: options.ipc ?? { handle: () => undefined, removeHandler: () => undefined },
    bindings: { resolve: () => binding },
    ledger: {
      keyOf: () => (options.senderKey === undefined ? "win-1" : options.senderKey),
      generationOf: () => 1,
    },
    topic: action,
    ...(exporter === undefined ? {} : { exporter }),
  };

  const route = createTopicShowRoute(deps);

  return {
    deps,
    showCalls,
    show,
    exportCalls,
    send: (body, event = { sender: {} }) => route(event, body),
  };
}

/** Build the list route beside the preview, so its marker passthrough is pinned. */
function listRouteWith(reading: unknown): {
  readonly calls: readonly TopicListActionRequest[];
  send(body: unknown): Promise<TopicListIpcReply>;
} {
  const calls: TopicListActionRequest[] = [];

  const topic: TopicAction = {
    list: async (request): Promise<TopicListActionOutcome> => {
      calls.push(request);

      return { ok: true, value: reading };
    },
    mark: async () => ({ ok: false, failure: { code: "refused", message: "not used here" } }),
  };

  const deps: TopicIpcDeps = {
    ipc: { handle: () => undefined, removeHandler: () => undefined },
    bindings: { resolve: () => PANE },
    ledger: { keyOf: () => "win-1", generationOf: () => 1 },
    topic,
  };

  const route = createTopicListRoute(deps);

  return { calls, send: (body) => route({ sender: {} }, body) };
}

describe("the preview channel", () => {
  it("answers on its own named channel", () => {
    expect(TOPIC_SHOW_IPC_CHANNEL).toBe("bridge:control.topic.show");
  });

  it("does not reuse the list route's channel", () => {
    expect(TOPIC_SHOW_IPC_CHANNEL).not.toBe(TOPIC_LIST_IPC_CHANNEL);
  });
});

describe("readTopicShowRequest", () => {
  it("reads the claim, the conversation and the selector", () => {
    expect(readTopicShowRequest(showPayload())).toEqual({
      claim: CLAIM,
      conversationId: PANE.conversationId,
      selector: "#3",
      full: false,
      operation: "show",
    });
  });

  it("ignores a member it does not read, so a page can grow one", () => {
    const request = readTopicShowRequest(
      showPayload({ agentId: "agent-b", transcriptBefore: "message-9" }),
    );

    expect(request).not.toBeNull();
    expect(request).not.toHaveProperty("agentId");
    expect(request).not.toHaveProperty("transcriptBefore");
  });

  it("forwards the selector exactly as sent; the data plane resolves it", () => {
    expect(readTopicShowRequest(showPayload({ selector: "  #3  " }))?.selector).toBe("  #3  ");
    expect(readTopicShowRequest(showPayload({ selector: "Setup" }))?.selector).toBe("Setup");
  });

  it("refuses a selector that is not usable text", () => {
    expect(readTopicShowRequest(showPayload({ selector: "" }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ selector: "   " }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ selector: 3 }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ selector: "x".repeat(513) }))).toBeNull();
  });

  it("refuses a conversation that is not usable text", () => {
    expect(readTopicShowRequest(showPayload({ conversationId: "" }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ conversationId: "  " }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ conversationId: 7 }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ conversationId: "x".repeat(513) }))).toBeNull();
  });

  it("refuses a payload with no readable claim", () => {
    expect(readTopicShowRequest(showPayload({ claim: undefined }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ claim: { ...CLAIM, token: "" } }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ claim: { token: "claim-1" } }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ claim: { ...CLAIM, agentId: 7 } }))).toBeNull();
    expect(readTopicShowRequest(null)).toBeNull();
    expect(readTopicShowRequest([])).toBeNull();
  });
});

describe("the preview route", () => {
  it("answers with the reading the data plane built, as the same object", async () => {
    const harness = harnessOf();

    const reply = await harness.send(showPayload());

    expect(reply.ok).toBe(true);

    if (reply.ok && "reading" in reply) {
      // Identity, not equality: the route forwards the reading rather than
      // rebuilding it, so the marker number and the byte counts cannot drift.
      expect(reply.reading).toBe(SHOW_READING);
    }

    expect(harness.show).toHaveBeenCalledTimes(1);
  });

  it("sends the claim's pair and the page's selector untouched", async () => {
    const harness = harnessOf();

    await harness.send(showPayload({ selector: "Setup" }));

    expect(harness.showCalls[0]).toEqual({
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
      selector: "Setup",
    });
  });

  it("asks the data plane for the wider tier only when the request states it", async () => {
    const wide = harnessOf();
    const ordinary = harnessOf();

    await wide.send(showPayload({ full: true }));
    await ordinary.send(showPayload());

    expect(wide.showCalls[0]).toMatchObject({ full: true });
    expect(ordinary.showCalls[0]).not.toHaveProperty("full");
  });

  it("keeps the marker number and the size facts the page draws", async () => {
    const harness = harnessOf();

    const reply = await harness.send(showPayload());

    expect(reply).toEqual({ ok: true, reading: SHOW_READING });

    if (reply.ok && "reading" in reply) {
      expect(reply.reading).toMatchObject({
        target: { markerNumber: 3 },
        text: SHOW_READING.text,
        completeText: SHOW_READING.completeText,
        bytes: SHOW_READING.bytes,
        budgetBytes: SHOW_READING.budgetBytes,
        completeBytes: SHOW_READING.completeBytes,
        truncated: true,
        messageCount: 2,
        shownMessageCount: 1,
      });
    }
  });

  it("refuses a payload it cannot decode before the action is called", async () => {
    const harness = harnessOf();

    await expect(harness.send(null)).resolves.toEqual({
      ok: false,
      code: "invalid-request",
      detail: "the request is not a topic preview request with a readable claim",
      engineText: null,
    });

    expect(harness.show).not.toHaveBeenCalled();
  });

  it("keeps the engine's own sentence when it refused the preview", async () => {
    const sentence = "conversation conv-1 is hidden and cannot be read";
    const harness = harnessOf({
      showOutcome: { ok: false, failure: { code: "REJECTED", message: sentence } },
    });

    await expect(harness.send(showPayload())).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the topic preview",
      engineText: sentence,
    });
  });

  it("classifies a timeout as its own outcome", async () => {
    const harness = harnessOf({
      showOutcome: {
        ok: false,
        failure: { code: "TIMEOUT", message: "timeout after 10000 ms waiting for topic.show" },
      },
    });

    await expect(harness.send(showPayload())).resolves.toEqual({
      ok: false,
      code: "timeout",
      detail: "timeout after 10000 ms waiting for topic.show",
      engineText: null,
    });
  });

  it("classifies a closed link as disconnected", async () => {
    for (const code of ["NOT_CONNECTED", "SEND_FAILED"]) {
      const harness = harnessOf({
        showOutcome: { ok: false, failure: { code, message: "the link is closed" } },
      });

      await expect(harness.send(showPayload())).resolves.toEqual({
        ok: false,
        code: "disconnected",
        detail: "the link is closed",
        engineText: null,
      });
    }
  });

  it("classifies a selector that addresses nothing with the data plane's sentence", async () => {
    for (const code of ["no-such-marker", "no-topic-match", "ambiguous", "stale-index"]) {
      const sentence = `the selector did not resolve (${code})`;
      const harness = harnessOf({
        showOutcome: { ok: false, failure: { code, message: sentence } },
      });

      await expect(harness.send(showPayload())).resolves.toEqual({
        ok: false,
        code: "invalid-request",
        detail: sentence,
        engineText: null,
      });
    }
  });

  it("classifies a transcript it could not page as unavailable", async () => {
    for (const code of ["unreadable-transcript", "transcript-too-long", "SOMETHING_NEW"]) {
      const harness = harnessOf({
        showOutcome: { ok: false, failure: { code, message: "the transcript could not be read" } },
      });

      await expect(harness.send(showPayload())).resolves.toEqual({
        ok: false,
        code: "unavailable",
        detail: "the transcript could not be read",
        engineText: null,
      });
    }
  });

  it("classifies a throwing action as a transport failure", async () => {
    const harness = harnessOf({ throwOnShow: true });

    await expect(harness.send(showPayload())).resolves.toEqual({
      ok: false,
      code: "transport-failed",
      detail: "the topic preview action failed before it could answer",
      engineText: null,
    });

    expect(harness.show).toHaveBeenCalledTimes(1);
  });

  it("refuses an answer that is not a preview reading", async () => {
    for (const value of [
      null,
      [],
      { mode: "context", markers: [] },
      { ...SHOW_READING, completeText: 7 },
      { ...SHOW_READING, bytes: "33" },
      { ...SHOW_READING, truncated: "yes" },
      { ...SHOW_READING, target: { title: "no number" } },
    ]) {
      const harness = harnessOf({ showOutcome: { ok: true, value } });

      await expect(harness.send(showPayload())).resolves.toEqual({
        ok: false,
        code: "unreadable-answer",
        detail: expect.any(String),
        engineText: null,
      });
    }
  });
});

describe("the preview route's claim", () => {
  it("refuses a window this process does not track", async () => {
    const harness = harnessOf({ senderKey: null });

    await expect(harness.send(showPayload())).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: "the topic preview presents no current pane claim",
      engineText: null,
    });

    expect(harness.show).not.toHaveBeenCalled();
  });

  it("refuses a claim the registry no longer resolves", async () => {
    const harness = harnessOf({ binding: null });

    await expect(harness.send(showPayload())).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: "the topic preview presents no current pane claim",
      engineText: null,
    });

    expect(harness.show).not.toHaveBeenCalled();
  });

  it("refuses a claim that resolves to another pair", async () => {
    const harness = harnessOf({ binding: { agentId: "agent-a", conversationId: "conv-9" } });

    await expect(harness.send(showPayload())).resolves.toEqual({
      ok: false,
      code: "claim-mismatch",
      detail: "the claim does not name the conversation it was issued for",
      engineText: null,
    });

    expect(harness.show).not.toHaveBeenCalled();
  });

  it("refuses a page that names a conversation its claim was not issued for", async () => {
    const harness = harnessOf();

    await expect(harness.send(showPayload({ conversationId: "conv-2" }))).resolves.toEqual({
      ok: false,
      code: "claim-mismatch",
      detail: "the topic preview names a conversation the claim was not issued for",
      engineText: null,
    });

    expect(harness.show).not.toHaveBeenCalled();
  });
});

describe("a preview that outlives its claim", () => {
  it("drops the reading when the pane moved to another conversation", async () => {
    const harness = harnessOf({
      duringShow: { agentId: PANE.agentId, conversationId: "conv-2" },
    });

    await expect(harness.send(showPayload())).resolves.toEqual({
      ok: false,
      code: "stale",
      detail: "the conversation changed while the topic preview was out",
      engineText: null,
    });
  });

  it("drops the reading when the pane re-bound to another agent", async () => {
    const harness = harnessOf({
      duringShow: { agentId: "agent-b", conversationId: PANE.conversationId },
    });

    const reply = await harness.send(showPayload());

    expect(reply).toEqual({
      ok: false,
      code: "stale",
      detail: "the conversation changed while the topic preview was out",
      engineText: null,
    });
    expect(reply).not.toHaveProperty("reading");
  });

  it("drops the reading when the claim was revoked", async () => {
    const harness = harnessOf({ duringShow: null });

    await expect(harness.send(showPayload())).resolves.toMatchObject({ code: "stale" });
  });

  it("drops a late refusal too, so it is not attributed to the new pane", async () => {
    const harness = harnessOf({
      showOutcome: { ok: false, failure: { code: "REJECTED", message: "the engine said no" } },
      duringShow: { agentId: "agent-b", conversationId: "conv-2" },
    });

    const reply = await harness.send(showPayload());

    expect(reply).toMatchObject({ code: "stale" });
    expect(reply).not.toHaveProperty("engineText", "the engine said no");
  });
});

describe("registerTopicShowIpc", () => {
  it("registers the show channel and removes it once", async () => {
    const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
    const ipc: TopicShowIpcDeps["ipc"] = {
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
      removeHandler: (channel) => {
        handlers.delete(channel);
      },
    };

    const harness = harnessOf({ ipc });
    const dispose = registerTopicShowIpc(harness.deps);

    expect(handlers.has(TOPIC_SHOW_IPC_CHANNEL)).toBe(true);
    expect(handlers.has(TOPIC_LIST_IPC_CHANNEL)).toBe(false);

    const handler = handlers.get(TOPIC_SHOW_IPC_CHANNEL);

    await expect(handler?.({ sender: {} }, showPayload())).resolves.toEqual({
      ok: true,
      reading: SHOW_READING,
    });

    dispose();
    dispose();

    expect(handlers.has(TOPIC_SHOW_IPC_CHANNEL)).toBe(false);
  });
});

describe("the list route beside the preview", () => {
  it("forwards the engine's markers untouched, so #n stays the engine's numbering", async () => {
    const list = listRouteWith(LIST_MARKERS_READING);

    const reply = await list.send({ claim: { ...CLAIM }, mode: "context" });

    expect(reply.ok).toBe(true);

    if (reply.ok) {
      // Identity, not equality: the route forwards the data plane's reading, and
      // a route that renumbered or re-sorted markers here would let a preview's
      // marker number disagree with the row that opened it.
      expect(reply.reading).toBe(LIST_MARKERS_READING);
    }

    expect(reply).toEqual({ ok: true, reading: LIST_MARKERS_READING });
    expect(list.calls[0]).toEqual({
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
      mode: "context",
    });
  });
});

describe("the export operation on the preview channel", () => {
  /** One exporter answer that reports a measured file. */
  const written = {
    ok: true as const,
    path: "C:\\tmp\\topic-3-setup.md",
    bytes: 66,
    overwritten: false,
  };

  it("reads the operation, and refuses one it does not know", () => {
    expect(readTopicShowRequest(showPayload({ operation: "export" }))?.operation).toBe("export");
    expect(readTopicShowRequest(showPayload({ operation: "show" }))?.operation).toBe("show");
    expect(readTopicShowRequest(showPayload({ operation: "write" }))).toBeNull();
  });

  it("reads the one breadth parameter, and refuses a value that is not a boolean", () => {
    expect(readTopicShowRequest(showPayload({ full: true }))?.full).toBe(true);
    expect(readTopicShowRequest(showPayload({ full: false }))?.full).toBe(false);
    expect(readTopicShowRequest(showPayload())?.full).toBe(false);
    expect(readTopicShowRequest(showPayload({ full: "yes" }))).toBeNull();
  });

  it("writes the complete text the action rebuilt, not a string the page sent", async () => {
    const harness = harnessOf({ exporter: async () => written });

    const reply = await harness.send(showPayload({ operation: "export" }));

    expect(reply).toEqual({
      ok: true,
      receipt: { path: written.path, bytes: written.bytes, overwritten: written.overwritten },
    });
    // The file's content is the reading's own assembly; the page never names it.
    expect(harness.exportCalls[0]).toEqual({
      completeText: SHOW_READING.completeText,
      title: SHOW_READING.target.title,
      markerNumber: SHOW_READING.target.markerNumber,
      conversationId: PANE.conversationId,
      // The write itself carries the guard the exporter runs before writing.
      guard: expect.any(Function),
    });
    // One rebuild per export: the preview and the file come from one reading.
    expect(harness.show).toHaveBeenCalledTimes(1);
  });

  it("answers a cancelled export as an outcome, not as an error", async () => {
    const harness = harnessOf({
      exporter: async () => ({
        ok: false,
        code: "cancelled",
        detail: "the reader declined the write.",
      }),
    });

    await expect(harness.send(showPayload({ operation: "export" }))).resolves.toEqual({
      ok: false,
      code: "cancelled",
      detail: "the reader declined the write.",
      engineText: null,
    });
  });

  it("refuses an export when this build mounts no writer", async () => {
    const harness = harnessOf();

    await expect(harness.send(showPayload({ operation: "export" }))).resolves.toEqual({
      ok: false,
      code: "unavailable",
      detail: "this build has no file writer for a topic export",
      engineText: null,
    });
    expect(harness.exportCalls).toHaveLength(0);
  });

  it("classifies a throwing exporter as a transport failure", async () => {
    const harness = harnessOf({
      exporter: async () => {
        throw new Error("the dialogs are gone");
      },
    });

    await expect(harness.send(showPayload({ operation: "export" }))).resolves.toEqual({
      ok: false,
      code: "transport-failed",
      detail: "the topic export failed before it could answer",
      engineText: null,
    });
  });

  it("drops an export whose pane moved while the rebuild was out", async () => {
    const harness = harnessOf({
      exporter: async () => written,
      duringShow: { agentId: "agent-a", conversationId: "conv-2" },
    });

    await expect(harness.send(showPayload({ operation: "export" }))).resolves.toMatchObject({
      ok: false,
      code: "stale",
    });
    expect(harness.exportCalls).toHaveLength(0);
  });
});

describe("an export the caller pointed at a file", () => {
  /** One exporter answer that reports the file it was pointed at. */
  const written = {
    ok: true as const,
    path: "C:\\tmp\\named.md",
    bytes: 66,
    overwritten: false,
  };

  it("carries the named target to the exporter through the same operation", async () => {
    const harness = harnessOf({ exporter: async () => written });

    const reply = await harness.send(
      showPayload({ operation: "export", target: "C:\\tmp\\named.md" }),
    );

    // The named target is forwarded untouched: resolving it belongs to the host's
    // exporter, which refuses a relative one instead of guessing a base.
    expect(harness.exportCalls[0]).toMatchObject({ target: "C:\\tmp\\named.md" });
    expect(reply).toEqual({
      ok: true,
      receipt: { path: written.path, bytes: written.bytes, overwritten: written.overwritten },
    });
  });

  it("drops a target on a preview, which writes nothing", () => {
    const request = readTopicShowRequest(showPayload({ target: "C:\\tmp\\named.md" }));

    expect(request).not.toBeNull();
    expect(request).not.toHaveProperty("target");
  });

  it("refuses a target that is not usable text", () => {
    expect(readTopicShowRequest(showPayload({ operation: "export", target: "" }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ operation: "export", target: "   " }))).toBeNull();
    expect(readTopicShowRequest(showPayload({ operation: "export", target: 7 }))).toBeNull();
    expect(
      readTopicShowRequest(showPayload({ operation: "export", target: "x".repeat(4097) })),
    ).toBeNull();
  });

  it("hands the exporter a guard that answers for the claim", async () => {
    let firstGuard: string | null | undefined;
    const harness = harnessOf({
      exporter: async (request) => {
        firstGuard = request.guard?.() ?? null;

        return written;
      },
    });

    await harness.send(showPayload({ operation: "export", target: "C:\\tmp\\named.md" }));

    // Nothing moved, so the write may proceed.
    expect(firstGuard).toBeNull();
  });

  it("answers the stale sentence when the pane moves while the reader confirms", async () => {
    const harness = harnessOf({
      duringExport: { agentId: "agent-a", conversationId: "conv-2" },
      exporter: async (request) => {
        const moved = request.guard?.() ?? null;

        return moved === null
          ? written
          : { ok: false as const, code: "stale" as const, detail: moved };
      },
    });

    const reply = await harness.send(
      showPayload({ operation: "export", target: "C:\\tmp\\named.md" }),
    );

    expect(reply).toMatchObject({ ok: false, code: "stale" });
    expect((reply as { readonly detail: string }).detail).toContain("the conversation changed");
  });
});
